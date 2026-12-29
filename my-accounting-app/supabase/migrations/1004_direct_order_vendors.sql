-- 1004: 꽃피는날N · 대신원예 품목 전부 '발주서 없이 주문'으로 (2026-12-24 사용자 확인)
--
-- 사용자 확인: 두 매입처는 모든 품목이 발주서 없이 주문하는 곳.
-- 조회 결과 품목의 반(꽃피는날N 8/16, 대신원예 48/96)만 direct, 나머지는 기본값 po.
-- 매입처 구분을 '별도 구매처'(retail)로 바꾸지 않는 이유: retail 은 '온라인 구매'로 분류되고
-- 매입처 관리 미지급 잔액 · 경영 현황 미지급 합계에서 빠진다(즉시 결제 전제). 두 곳은 거래처(partner)로 둔다.
-- 바꾸는 것: erp_products.order_method 만(po → direct). 다른 칸 · 비활성 품목 · 주문 품목 줄은 건드리지 않는다.
--
-- 순서: 1) 드라이런 → 2) 실행 → 3) 검증

-- 1) 드라이런 — 바뀔 품목 (꽃피는날N 8 · 대신원예 48 예상)
SELECT v.name AS vendor, p.id, p.item_code, p.item_name, p.order_method
FROM erp_products p
JOIN erp_vendor_aliases a ON a.id = p.purchase_alias_id AND a.alias_type = 'purchase'
JOIN vendors v ON v.id = a.vendor_id
WHERE v.name IN ('꽃피는날N', '농업회사법인 대신원예(주)')
  AND p.is_active
  AND p.order_method = 'po'
ORDER BY v.name, p.item_name;

-- 2) 실행
-- UPDATE erp_products p SET order_method = 'direct'
-- FROM erp_vendor_aliases a, vendors v
-- WHERE a.id = p.purchase_alias_id AND a.alias_type = 'purchase'
--   AND v.id = a.vendor_id
--   AND v.name IN ('꽃피는날N', '농업회사법인 대신원예(주)')
--   AND p.is_active
--   AND p.order_method = 'po';

-- 3) 검증 — m_po 0, m_direct = products 여야 한다(꽃피는날N 16 · 대신원예 96)
-- SELECT v.name,
--        count(p.id) AS products,
--        count(p.id) FILTER (WHERE p.order_method = 'po')     AS m_po,
--        count(p.id) FILTER (WHERE p.order_method = 'direct') AS m_direct
-- FROM vendors v
-- JOIN erp_vendor_aliases a ON a.vendor_id = v.id AND a.alias_type = 'purchase'
-- JOIN erp_products p ON p.purchase_alias_id = a.id AND p.is_active
-- WHERE v.name IN ('꽃피는날N', '농업회사법인 대신원예(주)')
-- GROUP BY v.name;
