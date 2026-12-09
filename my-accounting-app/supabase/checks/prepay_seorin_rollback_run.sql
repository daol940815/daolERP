-- =====================================================
-- prepay_seorin_rollback_run.sql  (실행 — 드라이런 결과 확인 후, 2026-12-01 사용자 요청)
-- 하나은행 서린지점 원장에서 ERP 직접 입력(주문에서 생긴 줄)을 뺀 나머지를 지운다(426 이월 · 적재분 포함).
-- 다시 실행해도 지울 것이 없으면 0건. 실행 뒤 스냅샷(그 이전 내역)은 따로 넣는다.
-- =====================================================
WITH a AS (
  SELECT al.id FROM erp_vendor_aliases al
  LEFT JOIN vendors v ON v.id = al.vendor_id
  WHERE al.erp_name ILIKE '%서린%' OR v.name ILIKE '%하나은행%서린%'
)
DELETE FROM erp_prepayments pp
USING a
WHERE pp.alias_id = a.id AND pp.direction = 'customer'
  AND NOT (pp.order_id IS NOT NULL OR COALESCE(pp.source_key, '') LIKE 'pre:direct:%');

-- 검증 — 기대: 남은 비-ERP 줄 0 · 남은 원장 줄과 잔액은 드라이런 "지운 뒤"와 같음
WITH a AS (
  SELECT al.id FROM erp_vendor_aliases al LEFT JOIN vendors v ON v.id = al.vendor_id
  WHERE al.erp_name ILIKE '%서린%' OR v.name ILIKE '%하나은행%서린%'
)
SELECT
  (SELECT count(*) FROM erp_prepayments p JOIN a ON a.id = p.alias_id WHERE p.direction = 'customer' AND NOT (p.order_id IS NOT NULL OR COALESCE(p.source_key, '') LIKE 'pre:direct:%')) AS 남은_비ERP_줄_기대0,
  (SELECT count(*) FROM erp_prepayments p JOIN a ON a.id = p.alias_id WHERE p.direction = 'customer') AS 남은_원장_줄,
  (SELECT SUM(CASE WHEN p.entry_type = 'deposit' THEN p.amount ELSE -p.amount END) FROM erp_prepayments p JOIN a ON a.id = p.alias_id WHERE p.direction = 'customer') AS 남은_잔액;
