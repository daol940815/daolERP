-- 계산서 · 통장 매칭 건강 점검 (2026-12-30) — 조회만. 한 문장이라 SQL 편집기에서 결과가 한 표로 나온다.
-- 같은 통장 입금 · 출금이 여러 곳(계산서 · 주문 수금 · 현금영수증 · 이전 처리분)에 쓰인 금액의 합이 실제 금액을 넘는지,
-- 방향이 틀린 연결(매출 계산서 ↔ 출금)이 있는지, 학습 키워드가 여러 거래처에 겹치는지 본다.
-- 넘어온 행(주문 → 계산서 from_order_sync, 계산서 → 주문 from_invoice_id)은 원래 붙인 쪽에서만 센다(이중 집계 방지).
WITH tx AS (
  SELECT id, tx_date, GREATEST(COALESCE(amount_in, 0), COALESCE(amount_out, 0)) AS amt, COALESCE(amount_in, 0) > 0 AS is_in
  FROM transactions
),
inv AS (SELECT transaction_id AS id, sum(amount) AS v FROM tax_invoice_payments WHERE NOT COALESCE(from_order_sync, false) GROUP BY 1),
ord AS (SELECT source_id AS id, sum(amount) AS v FROM erp_payment_matches WHERE source_type = 'bank' AND from_invoice_id IS NULL GROUP BY 1),
rc  AS (SELECT transaction_id AS id, sum(abs(amount)) AS v FROM cash_receipt_payments GROUP BY 1),
st  AS (SELECT source_id AS id, sum(amount) AS v FROM payment_source_settlements WHERE source_type = 'bank' AND released_at IS NULL GROUP BY 1),
use AS (
  SELECT tx.id, tx.amt, COALESCE(inv.v, 0) AS inv_v, COALESCE(ord.v, 0) AS ord_v, COALESCE(rc.v, 0) AS rc_v, COALESCE(st.v, 0) AS st_v
  FROM tx LEFT JOIN inv ON inv.id = tx.id LEFT JOIN ord ON ord.id = tx.id LEFT JOIN rc ON rc.id = tx.id LEFT JOIN st ON st.id = tx.id
  WHERE inv.v IS NOT NULL OR ord.v IS NOT NULL OR rc.v IS NOT NULL OR st.v IS NOT NULL
),
kw AS (
  SELECT k, count(DISTINCT v.id) AS n FROM vendors v, LATERAL unnest(COALESCE(v.bank_keywords, '{}'::text[])) AS k
  WHERE COALESCE(v.status, 'active') = 'active' GROUP BY k HAVING count(DISTINCT v.id) > 1
)
SELECT * FROM (
  SELECT '① 쓴 금액 합이 실제 금액을 넘는 통장 내역' AS 점검, count(*) AS 건수, COALESCE(sum(inv_v + ord_v + rc_v + st_v - amt), 0) AS 넘친_금액
  FROM use WHERE inv_v + ord_v + rc_v + st_v > amt
  UNION ALL
  SELECT '② 계산서(직접) + 주문 수금(직접)에 함께 쓰인 내역', count(*), COALESCE(sum(LEAST(inv_v, ord_v)), 0) FROM use WHERE inv_v > 0 AND ord_v > 0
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
  WHERE char_length(k) <= 2 OR k ~ '(이체|입금|송금|인터넷|모바일|CMS|펌뱅킹|타행|당행|대체|결제)'
  UNION ALL
  SELECT '⑦ 미확인 · 부분 계산서(매출 · 매입)', count(*), COALESCE(sum(total_amount), 0)
  FROM tax_invoices WHERE payment_status IN ('unmatched', 'partial') AND total_amount > 0
) t;

-- ① 이 0이 아니면 아래 문장만 선택해 실행하면 목록이 나온다
-- SELECT t.id, t.tx_date, t.counterparty_name, GREATEST(COALESCE(t.amount_in,0), COALESCE(t.amount_out,0)) AS 금액,
--   (SELECT COALESCE(sum(amount),0) FROM tax_invoice_payments p WHERE p.transaction_id = t.id AND NOT COALESCE(p.from_order_sync,false)) AS 계산서,
--   (SELECT COALESCE(sum(amount),0) FROM erp_payment_matches m WHERE m.source_type='bank' AND m.source_id = t.id AND m.from_invoice_id IS NULL) AS 주문수금,
--   (SELECT COALESCE(sum(abs(amount)),0) FROM cash_receipt_payments r WHERE r.transaction_id = t.id) AS 현금영수증,
--   (SELECT COALESCE(sum(amount),0) FROM payment_source_settlements s WHERE s.source_type='bank' AND s.source_id = t.id AND s.released_at IS NULL) AS 이전처리
-- FROM transactions t ORDER BY t.tx_date DESC LIMIT 5000;   -- 결과에서 네 칸 합 > 금액 인 줄을 본다
