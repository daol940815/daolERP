-- =====================================================
-- cancel_pair_memo_paid_fix_run.sql  (실행 — 2026-12-21, 분류 결과를 한 장씩 본 뒤 대상을 id로 고정)
-- 재발행분에 잘못 붙은 상계 메모를 지우고, 상태를 붙은 입금 기준으로 맞춘다(4장). 원본 칸(금액 · 날짜 · 거래처)은 건드리지 않는다.
--  · 컴플릿링크 2025-02-03 215,000 — 같은 날 입금 없는 + 계산서가 원 계산서
--  · 하나은행현대모터 2025-12-19 948,000 — 같은 날 입금 없는 + 계산서가 원 계산서(취소 12-22)
--  · 삼성화재해상보험 2026-11-27 6,545,000 — 11-26 입금 없는 + 계산서가 원 계산서
--  · 하나은행현대모터 2026-12-14 1,050,000 — 12-09 입금 없는 + 계산서가 원 계산서(취소 12-15)
-- 나머지 5장(하나 부산연산 · 현대모터 100,000 두 장 · 중소기업은행 · 에스원 고양)은 원 계산서에 입금이 붙어 있을 수 있어 손대지 않는다(사람 확인).
-- 다시 실행해도 같다(메모가 이미 지워졌으면 0).
-- =====================================================
WITH paid AS (
  SELECT tax_invoice_id, SUM(amount) AS paid FROM tax_invoice_payments WHERE amount > 0 GROUP BY tax_invoice_id
), tgt AS (
  SELECT t.id, CASE WHEN p.paid >= t.total_amount OR t.payment_manual THEN 'matched' ELSE 'partial' END AS st
  FROM tax_invoices t JOIN paid p ON p.tax_invoice_id = t.id
  WHERE t.payment_memo LIKE '취소발행 상계%' AND t.total_amount > 0
    AND t.id IN ('d0c785fd-8fc4-446c-a1dd-b08cb6033cdf', '580cba0b-1d3b-47d2-90cd-dc92e6c81172',
                 'ebe181fc-dfb5-491e-82e1-1bccbbe25f51', '2dc1f182-e13d-414b-9074-3cdc7cc27607')
), up AS (
  UPDATE tax_invoices t SET payment_memo = NULL, payment_status = tgt.st FROM tgt WHERE t.id = tgt.id RETURNING t.id
)
SELECT (SELECT count(*) FROM up) AS 고친_계산서수_기대4;
