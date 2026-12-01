-- =====================================================
-- prepay_seorin_snapshot_run.sql  (실행 — prepay_seorin_rollback_run.sql 실행 뒤, 2026-12-01 사용자 제공 원장)
-- 하나은행 서린지점 11월 이전 내역 스냅샷 1줄: 2026-10-31 기준 잔액 −684,500(사용 초과 — 매출처가 갚을 돈) → 'deduction' 684,500.
-- 원장(사용자 제공 21줄) 검산: 이월 334,900 + 선결제 3,034,200(6-08) − 사용 4,053,600(3-09 ~ 10-21, 19줄) = −684,500. 단가 × 수량 · 잔액 흐름 모두 맞음.
-- 대상 별칭 = 11월 주문 D261104-019(선결제 3,234,300 자동 적립)의 매출처 별칭. 11월 이후는 사용자가 직접 입력.
-- source_key 고유 — 다시 실행해도 두 번 들어가지 않는다.
-- =====================================================
INSERT INTO erp_prepayments (direction, alias_id, entry_date, entry_type, amount, source_key, memo)
SELECT 'customer', o.customer_alias_id, DATE '2026-10-31', 'deduction', 684500, 'legacy:seorin:snapshot:20261031',
       '11월 이전 내역 스냅샷 — 2026-10-31 기준 잔액 −684,500(사용 초과). 이월 334,900 + 선결제 3,034,200(6-08) − 사용 4,053,600(3-09 ~ 10-21, 19줄). 출처: 사용자 제공 원장(2026-12-01, 21줄)'
FROM erp_orders o WHERE o.order_no = 'D261104-019' AND o.customer_alias_id IS NOT NULL
ON CONFLICT (source_key) DO NOTHING;

-- 검증 — 기대: 스냅샷 줄 1 · 서린지점 전체 잔액 = 남은 ERP 줄 합 − 684,500
--   (11월 ERP 줄이 D261104-019 적립 3,234,300 · D261105-013 차감 380,000 두 줄뿐이면 2,169,800)
WITH a AS (
  SELECT al.id FROM erp_vendor_aliases al LEFT JOIN vendors v ON v.id = al.vendor_id
  WHERE al.erp_name ILIKE '%서린%' OR v.name ILIKE '%하나은행%서린%'
)
SELECT
  (SELECT count(*) FROM erp_prepayments WHERE source_key = 'legacy:seorin:snapshot:20261031') AS 스냅샷_줄_기대1,
  (SELECT count(*) FROM erp_prepayments p JOIN a ON a.id = p.alias_id WHERE p.direction = 'customer') AS 원장_줄,
  (SELECT SUM(CASE WHEN p.entry_type = 'deposit' THEN p.amount ELSE -p.amount END) FROM erp_prepayments p JOIN a ON a.id = p.alias_id WHERE p.direction = 'customer') AS 서린_잔액_기대2169800;
