-- =====================================================
-- cancel_pair_memo_paid_classify.sql  (읽기 전용, 2026-12-21)
-- 상계 메모가 있는데 입금이 붙은 + 계산서 9장을 둘로 나눈다:
--   A 재발행분(메모만 잘못 붙음) — 같은 거래처 · 같은 금액의 다른 + 계산서가 90일 안에 있고, 그쪽은 입금이 없다(그쪽이 진짜 취소된 원 계산서) → 메모만 지우면 됨
--   B 확인 필요 — 그런 다른 + 계산서가 없다. 이 계산서가 진짜 취소된 원 계산서인데 입금이 붙어 있는 것(입금을 재발행분 · 다른 계산서로 옮겨야 할 수 있음) → 손대지 않고 사람이 본다
-- 같은 거래처 기준: vendor_id(없으면 사업자번호)
-- =====================================================
WITH paid AS (SELECT tax_invoice_id, SUM(amount) AS paid FROM tax_invoice_payments WHERE amount > 0 GROUP BY tax_invoice_id),
t AS (
  SELECT x.*, COALESCE(x.vendor_id::text, x.counterparty_biz_number) AS g FROM tax_invoices x
  JOIN paid p ON p.tax_invoice_id = x.id
  WHERE x.total_amount > 0 AND x.payment_memo LIKE '취소발행 상계%'
),
sib AS (
  SELECT t.id AS tid, s.id, s.issue_date, s.payment_status, s.payment_memo, COALESCE(p.paid, 0) AS spaid
  FROM t JOIN tax_invoices s ON s.direction = t.direction AND COALESCE(s.vendor_id::text, s.counterparty_biz_number) = t.g
    AND s.total_amount = t.total_amount AND s.id <> t.id AND abs(s.issue_date - t.issue_date) <= 90
  LEFT JOIN paid p ON p.tax_invoice_id = s.id
),
neg AS (
  SELECT t.id AS tid, string_agg(n.issue_date::text, ', ') AS negs
  FROM t JOIN tax_invoices n ON n.direction = t.direction AND COALESCE(n.vendor_id::text, n.counterparty_biz_number) = t.g
    AND n.total_amount = -t.total_amount AND abs(n.issue_date - t.issue_date) <= 90
  GROUP BY t.id
)
SELECT
  CASE WHEN EXISTS (SELECT 1 FROM sib WHERE sib.tid = t.id AND sib.spaid = 0) THEN 'A 재발행분 — 메모만 지움' ELSE 'B 확인 필요 — 손대지 않음' END AS 분류,
  t.issue_date, t.counterparty_name, t.total_amount, t.payment_memo,
  (SELECT negs FROM neg WHERE neg.tid = t.id) AS 취소계산서_발행일,
  (SELECT string_agg(sib.issue_date::text || CASE WHEN sib.spaid = 0 THEN '(입금 없음)' ELSE '(입금 ' || sib.spaid || ')' END || COALESCE(' ' || sib.payment_memo, ''), ' / ') FROM sib WHERE sib.tid = t.id) AS 같은금액_다른계산서,
  t.id
FROM t ORDER BY 1, t.issue_date;
