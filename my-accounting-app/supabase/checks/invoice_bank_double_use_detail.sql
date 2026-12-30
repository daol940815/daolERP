-- 계산서 · 통장 매칭 점검 ①② 상세 (2026-12-30) — 조회만, 한 문장.
-- 같은 통장 입금이 계산서(직접)와 주문 수금(직접)에 함께 붙었거나, 쓴 금액 합이 실제 금액을 넘는 내역을 줄마다 보여 준다.
-- 판정: 그 입금에 붙은 계산서와 주문이 서로 연결(erp_order_invoices)돼 있으면 '같은 돈'(같은 수금을 양쪽에 적은 것 — 돈이 두 번 쓰인 것은 아님),
--       연결이 없으면 '다른 곳에 이중 사용'(한 입금이 서로 다른 계산서 · 주문을 함께 갚은 것으로 적힘 — 확인 필요).
WITH ip AS (SELECT transaction_id, tax_invoice_id, amount FROM tax_invoice_payments WHERE NOT COALESCE(from_order_sync, false)),
om AS (SELECT source_id AS transaction_id, order_id, amount FROM erp_payment_matches WHERE source_type = 'bank' AND from_invoice_id IS NULL),
rc AS (SELECT transaction_id, sum(abs(amount)) AS v FROM cash_receipt_payments GROUP BY 1),
st AS (SELECT source_id AS transaction_id, sum(amount) AS v FROM payment_source_settlements WHERE source_type = 'bank' AND released_at IS NULL GROUP BY 1),
s AS (
  SELECT t.id, t.tx_date, t.counterparty_name, t.description,
    GREATEST(COALESCE(t.amount_in, 0), COALESCE(t.amount_out, 0)) AS amt,
    COALESCE((SELECT sum(amount) FROM ip WHERE ip.transaction_id = t.id), 0) AS inv_v,
    COALESCE((SELECT sum(amount) FROM om WHERE om.transaction_id = t.id), 0) AS ord_v,
    COALESCE((SELECT v FROM rc WHERE rc.transaction_id = t.id), 0) AS rc_v,
    COALESCE((SELECT v FROM st WHERE st.transaction_id = t.id), 0) AS st_v
  FROM transactions t
  WHERE t.id IN (SELECT transaction_id FROM ip UNION SELECT transaction_id FROM om UNION SELECT transaction_id FROM rc UNION SELECT transaction_id FROM st)
)
SELECT s.tx_date AS 입금일, COALESCE(s.counterparty_name, s.description) AS 입금자, s.amt AS 금액,
  s.inv_v AS 계산서에_쓴, s.ord_v AS 주문수금에_쓴, s.rc_v AS 현금영수증에_쓴, s.st_v AS 이전처리,
  s.inv_v + s.ord_v + s.rc_v + s.st_v - s.amt AS 넘친_금액,
  (SELECT string_agg(i.issue_date::text || ' ' || COALESCE(i.counterparty_name, '') || ' ' || ip.amount, ' / ')
     FROM ip JOIN tax_invoices i ON i.id = ip.tax_invoice_id WHERE ip.transaction_id = s.id) AS 계산서,
  (SELECT string_agg(COALESCE(o.order_no, '') || ' ' || COALESCE(o.bank_name, '') || ' ' || COALESCE(o.branch_name, '') || ' ' || om.amount, ' / ')
     FROM om JOIN erp_orders o ON o.id = om.order_id WHERE om.transaction_id = s.id) AS 주문,
  CASE
    WHEN s.inv_v > 0 AND s.ord_v > 0 AND EXISTS (
      SELECT 1 FROM ip JOIN om ON om.transaction_id = ip.transaction_id
      JOIN erp_order_invoices l ON l.order_id = om.order_id AND l.tax_invoice_id = ip.tax_invoice_id
      WHERE ip.transaction_id = s.id) THEN '같은 돈 — 주문 · 계산서 연결됨'
    WHEN s.inv_v > 0 AND s.ord_v > 0 THEN '다른 곳에 이중 사용 — 확인 필요'
    ELSE '합이 넘침(계산서 · 주문 겹침 아님)'
  END AS 판정
FROM s
WHERE (s.inv_v > 0 AND s.ord_v > 0) OR s.inv_v + s.ord_v + s.rc_v + s.st_v > s.amt
ORDER BY s.tx_date;
