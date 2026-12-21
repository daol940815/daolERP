-- =====================================================
-- cancel_pair_memo_paid_fix.sql  (드라이런 — 읽기 전용, 2026-12-21)
-- 상계 메모('취소발행 상계…')가 붙어 있는데 입금이 붙은 + 계산서 — 취소된 계산서가 아니라 재발행분에 메모가 잘못 붙은 것
-- (예: 삼성화재해상보험 11-26 +6,545,000 발행 → 11-27 −6,545,000 취소 + 11-27 +6,545,000 재발행 · 입금. 예전 [취소쌍 상계]가 '가장 가까운 날짜'로 11-27 + 를 짝으로 잡았다)
-- 실행 SQL: cancel_pair_memo_paid_fix_run.sql — 이 목록의 메모만 지우고 상태를 입금 기준으로 다시 맞춘다
-- =====================================================
WITH paid AS (
  SELECT tax_invoice_id, SUM(amount) AS paid FROM tax_invoice_payments WHERE amount > 0 GROUP BY tax_invoice_id
)
SELECT t.issue_date, t.counterparty_name, t.total_amount, t.payment_status, t.payment_memo, p.paid AS 붙은_입금,
       CASE WHEN p.paid >= t.total_amount THEN 'matched' ELSE 'partial' END AS 바꿀_상태, t.id
FROM tax_invoices t JOIN paid p ON p.tax_invoice_id = t.id
WHERE t.total_amount > 0 AND t.payment_memo LIKE '취소발행 상계%'
ORDER BY t.issue_date;
