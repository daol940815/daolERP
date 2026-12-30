-- 계산서 · 통장 매칭 건강 점검 (2026-12-30, 같은 날 고침) — 조회만. 한 문장이라 SQL 편집기에서 결과가 한 표로 나온다.
-- 같은 통장 입금 · 출금이 여러 곳(계산서 · 주문 수금 · 현금영수증 · 이전 처리분)에 쓰인 금액의 합이 실제 금액을 넘는지,
-- 방향이 틀린 연결(매출 계산서 ↔ 출금)이 있는지, 학습 키워드가 여러 거래처에 겹치는지 본다.
-- 넘어온 행(주문 → 계산서 from_order_sync, 계산서 → 주문 from_invoice_id)은 원래 붙인 쪽에서만 센다(이중 집계 방지).
-- 고침(제안 5): 같은 입금이 계산서와 주문 수금에 따로 붙었어도 그 주문 · 계산서가 서로 연결돼 있으면 같은 돈 — 주문 쪽 금액을 넘침에 세지 않는다.
-- 쓴 금액 규칙은 앱의 lib/tx-used.server.ts 와 같다(주문 수금 · 현금영수증은 절댓값).
WITH tx AS (
  SELECT id, tx_date, GREATEST(COALESCE(amount_in, 0), COALESCE(amount_out, 0)) AS amt, COALESCE(amount_in, 0) > 0 AS is_in
  FROM transactions
),
ip AS (SELECT transaction_id, tax_invoice_id, amount FROM tax_invoice_payments WHERE NOT COALESCE(from_order_sync, false)),
om AS (SELECT source_id AS transaction_id, order_id, abs(amount) AS amount FROM erp_payment_matches WHERE source_type = 'bank' AND from_invoice_id IS NULL),
-- 같은 입금에 붙은 계산서와 연결된 주문 = 같은 돈
om_same AS (
  SELECT DISTINCT om.transaction_id, om.order_id FROM om
  JOIN ip ON ip.transaction_id = om.transaction_id
  JOIN erp_order_invoices l ON l.order_id = om.order_id AND l.tax_invoice_id = ip.tax_invoice_id
),
inv AS (SELECT transaction_id AS id, sum(amount) AS v FROM ip GROUP BY 1),
ord AS (
  SELECT om.transaction_id AS id,
    sum(om.amount) FILTER (WHERE s.order_id IS NULL) AS v,
    sum(om.amount) FILTER (WHERE s.order_id IS NOT NULL) AS same_v
  FROM om LEFT JOIN om_same s ON s.transaction_id = om.transaction_id AND s.order_id = om.order_id GROUP BY 1
),
rc  AS (SELECT transaction_id AS id, sum(abs(amount)) AS v FROM cash_receipt_payments GROUP BY 1),
st  AS (SELECT source_id AS id, sum(amount) AS v FROM payment_source_settlements WHERE source_type = 'bank' AND released_at IS NULL GROUP BY 1),
use AS (
  SELECT tx.id, tx.amt, COALESCE(inv.v, 0) AS inv_v, COALESCE(ord.v, 0) AS ord_v, COALESCE(ord.same_v, 0) AS same_v, COALESCE(rc.v, 0) AS rc_v, COALESCE(st.v, 0) AS st_v
  FROM tx LEFT JOIN inv ON inv.id = tx.id LEFT JOIN ord ON ord.id = tx.id LEFT JOIN rc ON rc.id = tx.id LEFT JOIN st ON st.id = tx.id
  WHERE inv.v IS NOT NULL OR ord.id IS NOT NULL OR rc.v IS NOT NULL OR st.v IS NOT NULL
),
kw AS (
  SELECT k, count(DISTINCT v.id) AS n FROM vendors v, LATERAL unnest(COALESCE(v.bank_keywords, '{}'::text[])) AS k
  WHERE COALESCE(v.status, 'active') = 'active' GROUP BY k HAVING count(DISTINCT v.id) > 1
)
SELECT * FROM (
  SELECT '① 쓴 금액 합이 실제 금액을 넘는 통장 내역(같은 돈 제외)' AS 점검, count(*) AS 건수, COALESCE(sum(inv_v + ord_v + rc_v + st_v - amt), 0) AS 넘친_금액
  FROM use WHERE inv_v + ord_v + rc_v + st_v > amt
  UNION ALL
  SELECT '②-1 계산서 + 주문 수금에 함께 — 주문 · 계산서 연결됨(같은 돈, 정상)', count(*), COALESCE(sum(same_v), 0) FROM use WHERE inv_v > 0 AND same_v > 0
  UNION ALL
  SELECT '②-2 계산서 + 주문 수금에 함께 — 연결 안 됨(주문 상세 › 계산서 연결 필요)', count(*), COALESCE(sum(LEAST(inv_v, ord_v)), 0) FROM use WHERE inv_v > 0 AND ord_v > 0
  UNION ALL
  SELECT '③ 계산서 + 현금영수증에 함께 쓰인 내역', count(*), COALESCE(sum(LEAST(inv_v, rc_v)), 0) FROM use WHERE inv_v > 0 AND rc_v > 0
  UNION ALL
  SELECT '④ 방향이 틀린 연결(매출 계산서 ↔ 출금 · 매입 계산서 ↔ 입금)', count(*), COALESCE(sum(abs(p.amount)), 0)
  FROM tax_invoice_payments p JOIN tax_invoices i ON i.id = p.tax_invoice_id JOIN tx ON tx.id = p.transaction_id
  WHERE (i.direction = 'sales' AND NOT tx.is_in) OR (i.direction = 'purchase' AND tx.is_in)
  UNION ALL
  SELECT '⑤ 여러 거래처에 겹친 통장 키워드(개수)', count(*), COALESCE(sum(n), 0) FROM kw
  UNION ALL
  SELECT '⑥ 통장 키워드가 2글자 이하이거나 흔한 말인 것(개수)', count(*), 0
  FROM vendors v, LATERAL unnest(COALESCE(v.bank_keywords, '{}'::text[])) AS k
  WHERE char_length(k) <= 2 OR k IN ('이체', '입금', '송금', '대체', '타행', '타행이체', '계좌이체', '인터넷', '모바일', '인터넷뱅킹', '모바일뱅킹', 'CMS', 'cms', '펌뱅킹', '창구', '현금')
  UNION ALL
  SELECT '⑦ 미확인 · 부분 계산서(매출 · 매입)', count(*), COALESCE(sum(total_amount), 0)
  FROM tax_invoices WHERE payment_status IN ('unmatched', 'partial') AND total_amount > 0
) t;

-- 줄마다 보기: supabase/checks/invoice_bank_double_use_detail.sql · 키워드 목록: supabase/checks/bank_keyword_overlap_detail.sql
