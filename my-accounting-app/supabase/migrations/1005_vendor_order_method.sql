-- 1005: 매입처 기본 주문 방법 (품목관리 트랙, 2026-12-24 사용자 승인 "시안대로 구현")
-- 시안 docs/mockups/매입처_기본주문방법_시안.html · 기록 docs/product-master-track.md 미결 18
--
-- 1) vendors.order_method — NULL = 자동(지금 규칙), 값이 있으면 그 매입처 품목의 기본 주문 방법
-- 2) erp_products.order_method — NULL 허용 · 기본값 NULL('매입처 기본값'). 기존 'po'는 '정하지 않음'이었으므로 NULL로.
--    매입처가 모두 '자동'으로 시작하므로 이 단계에서 기존 주문의 판정은 바뀌지 않는다.
-- 3) 꽃피는날N · 대신원예 = '발주서 없이 주문' + 두 곳 품목의 direct 를 NULL('매입처 기본값')로 — 결과 같음(1004와 같은 판정)
--
-- 2)의 po → NULL 은 처음 한 번만 한다(다시 실행하면 나중에 직접 고른 '발주서'가 지워지므로 칸이 이미 있으면 건너뜀).
-- 순서: 코드 배포 → 1) 드라이런 → 2) 실행 → 3) 검증. 실행 전에도 앱은 지금처럼 동작한다.

-- 1) 드라이런 — 품목 주문 방법 현황 (실행 뒤 비교용)
SELECT COALESCE(order_method, '(매입처 기본값)') AS order_method, count(*) FROM erp_products GROUP BY 1 ORDER BY 1;

-- 2) 실행 (아래 블록 전체를 한 번에)
/*
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM information_schema.columns
             WHERE table_schema = 'public' AND table_name = 'vendors' AND column_name = 'order_method') THEN
    RAISE NOTICE '1005는 이미 적용되었습니다 — 건너뜀';
    RETURN;
  END IF;

  ALTER TABLE vendors ADD COLUMN order_method TEXT
    CONSTRAINT chk_vendors_order_method CHECK (order_method IN ('po', 'online', 'direct', 'none'));
  COMMENT ON COLUMN vendors.order_method IS
    '기본 주문 방법: NULL 자동(매입처명 온라인 · 매입처 구분 규칙) · po · online · direct · none (1005, lib/order-method.ts)';

  ALTER TABLE erp_products ALTER COLUMN order_method DROP NOT NULL;
  ALTER TABLE erp_products ALTER COLUMN order_method DROP DEFAULT;
  COMMENT ON COLUMN erp_products.order_method IS
    '주문 방법: NULL 매입처 기본값 · po 발주서 · online 온라인 구매 · direct 발주서 없이 주문 · none 발주 없음 (1000 · 1005)';
  UPDATE erp_products SET order_method = NULL WHERE order_method = 'po';

  UPDATE vendors SET order_method = 'direct'
  WHERE id IN ('45514605-de97-4ba3-bd6b-2b4bbbdb0c86',   -- 꽃피는날N
               'c131fa13-e942-48da-be85-15310c394e43');  -- 농업회사법인 대신원예(주)
  UPDATE erp_products p SET order_method = NULL
  FROM erp_vendor_aliases a
  WHERE a.id = p.purchase_alias_id AND a.alias_type = 'purchase' AND p.order_method = 'direct'
    AND a.vendor_id IN ('45514605-de97-4ba3-bd6b-2b4bbbdb0c86', 'c131fa13-e942-48da-be85-15310c394e43');
END $$;

NOTIFY pgrst, 'reload schema';
*/

-- 3) 검증 — ① 두 매입처 direct · 품목 전부 매입처 기본값 ② 품목 현황에 po 없음
-- SELECT v.name, v.order_method, count(p.id) AS products, count(p.id) FILTER (WHERE p.order_method IS NULL) AS follow_vendor
-- FROM vendors v
-- LEFT JOIN erp_vendor_aliases a ON a.vendor_id = v.id AND a.alias_type = 'purchase'
-- LEFT JOIN erp_products p ON p.purchase_alias_id = a.id AND p.is_active
-- WHERE v.order_method IS NOT NULL
-- GROUP BY v.name, v.order_method;
