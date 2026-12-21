-- =====================================================
-- cancel_pair_memo_paid_fix_run.sql  (실행 — 드라이런 확인 후, 2026-12-21)
-- 입금이 붙은 + 계산서에서 잘못 붙은 상계 메모를 지우고, 상태를 붙은 입금 기준(확인됨 · 부분 확인)으로 맞춘다. 수동 확인(payment_manual)이면 확인됨 유지.
-- 원본 계산서 칸(금액 · 날짜 · 거래처)은 건드리지 않는다. 다시 실행해도 같다.
-- =====================================================
WITH paid AS (
  SELECT tax_invoice_id, SUM(amount) AS paid FROM tax_invoice_payments WHERE amount > 0 GROUP BY tax_invoice_id
), tgt AS (
  SELECT t.id, CASE WHEN p.paid >= t.total_amount OR t.payment_manual THEN 'matched' ELSE 'partial' END AS st
  FROM tax_invoices t JOIN paid p ON p.tax_invoice_id = t.id
  WHERE t.total_amount > 0 AND t.payment_memo LIKE '취소발행 상계%'
), up AS (
  UPDATE tax_invoices t SET payment_memo = NULL, payment_status = tgt.st FROM tgt WHERE t.id = tgt.id RETURNING t.id
)
SELECT (SELECT count(*) FROM up) AS 고친_계산서수_드라이런과_같아야_함,
       (SELECT count(*) FROM tax_invoices t WHERE t.total_amount > 0 AND t.payment_memo LIKE '취소발행 상계%'
          AND EXISTS (SELECT 1 FROM tax_invoice_payments x WHERE x.tax_invoice_id = t.id AND x.amount > 0)) AS 남은_대상_기대0;
