-- 매입처 별칭 이름 변경: 'GB컴퍼' → 'GB컴퍼니' (2026-12-09 사용자 승인 — docs/inventory-track.md "매입처 표기 차이")
-- 매입처 마스터: (주)지비컴퍼니(GB Company). 별칭 id 는 그대로 두므로 주문 · 발주서 · 미지급 연결(purchase_alias_id)은 바뀌지 않는다.
--
-- 바꾸는 것
--   1) erp_vendor_aliases.erp_name            'GB컴퍼' → 'GB컴퍼니' (같은 행, id 유지)
--   2) 안전망 별칭 'GB컴퍼' 새로 1행           → 'GB컴퍼니'에 병합(merged_into_alias_id) · 같은 매입처
--      옛 글자 'GB컴퍼'가 다시 들어와도(원가표 업로드 · 상담일지 품목 · 옛 ERP 자료) 저장 때 대표 별칭으로 붙는다.
--      이게 없으면 'GB컴퍼' 별칭이 매입처 연결 없이 새로 생겨 발주 메일 · 미지급이 끊긴다.
--   3) erp_products.purchase_vendor_name      'GB컴퍼' → 'GB컴퍼니' (품목 관리 기본 매입처 — 새 주문의 기본값)
--   4) erp_order_items.purchase_vendor_name   이 별칭에 연결된 행의 표기 'GB컴퍼' → 'GB컴퍼니'
--      (표기만 — 선매입 문서 수정 때 줄 대조가 매입처 글자를 쓰므로 맞춰 둔다)
-- 바꾸지 않는 것
--   - erp_purchase_orders.vendor_name (발주 시점 보존 칸 — 이미 만든 발주서는 그때 이름 그대로)
--   - erp_consultation_items (상담 품목 — 주문 전환 때 2)의 안전망으로 같은 매입처에 붙음)
--
-- 순서: [1. 드라이런] 결과를 확인 → [2. 실행] → [3. 검증] 결과를 알려 주세요.

-- ============================================================
-- 1. 드라이런 (조회만)
-- ============================================================
-- 1-1. 대상 별칭 · 같은 이름 별칭이 이미 있는지 (GB컴퍼니 행이 이미 있으면 실행이 멈춘다 — 그때는 병합으로 바꿔야 함)
SELECT a.id, a.alias_type, a.erp_name, a.vendor_id, v.name AS vendor_name, a.merged_into_alias_id
FROM erp_vendor_aliases a LEFT JOIN vendors v ON v.id = a.vendor_id
WHERE a.erp_name IN ('GB컴퍼', 'GB컴퍼니');

-- 1-2. 바뀔 건수
SELECT 'products' AS t, count(*) FROM erp_products WHERE purchase_vendor_name = 'GB컴퍼'
UNION ALL
SELECT 'order_items', count(*) FROM erp_order_items i
  JOIN erp_vendor_aliases a ON a.id = i.purchase_alias_id AND a.alias_type = 'purchase' AND a.erp_name = 'GB컴퍼'
  WHERE i.purchase_vendor_name = 'GB컴퍼'
UNION ALL
SELECT 'order_items_text_only(연결 없음 — 안 바꿈)', count(*) FROM erp_order_items
  WHERE purchase_vendor_name = 'GB컴퍼' AND purchase_alias_id IS NULL
UNION ALL
SELECT 'purchase_orders(안 바꿈)', count(*) FROM erp_purchase_orders WHERE vendor_name = 'GB컴퍼';

-- ============================================================
-- 2. 실행 (한 번에 — 중간에 실패하면 전부 취소됨)
-- ============================================================
DO $$
DECLARE
  v_id     UUID;
  v_vendor UUID;
  n_prod   INT;
  n_item   INT;
BEGIN
  SELECT id, vendor_id INTO v_id, v_vendor FROM erp_vendor_aliases
   WHERE alias_type = 'purchase' AND erp_name = 'GB컴퍼' AND merged_into_alias_id IS NULL;
  IF v_id IS NULL THEN RAISE EXCEPTION '매입 별칭 GB컴퍼(병합 안 된 행)를 찾지 못했습니다'; END IF;
  IF v_vendor IS NULL THEN RAISE EXCEPTION 'GB컴퍼 별칭이 매입처에 연결돼 있지 않습니다 — 확인 필요'; END IF;
  IF EXISTS (SELECT 1 FROM erp_vendor_aliases WHERE alias_type = 'purchase' AND erp_name = 'GB컴퍼니') THEN
    RAISE EXCEPTION '매입 별칭 GB컴퍼니가 이미 있습니다 — 이름 변경 대신 병합이 필요합니다(실행 중단)';
  END IF;

  -- 1) 이름 변경 (id 유지)
  UPDATE erp_vendor_aliases SET erp_name = 'GB컴퍼니' WHERE id = v_id;
  -- 2) 안전망: 옛 글자 → 대표 별칭
  INSERT INTO erp_vendor_aliases (alias_type, erp_name, vendor_id, merged_into_alias_id)
  VALUES ('purchase', 'GB컴퍼', v_vendor, v_id);
  -- 3) 품목 관리 기본 매입처
  UPDATE erp_products SET purchase_vendor_name = 'GB컴퍼니' WHERE purchase_vendor_name = 'GB컴퍼';
  GET DIAGNOSTICS n_prod = ROW_COUNT;
  -- 4) 연결된 주문 품목 행 표기
  UPDATE erp_order_items SET purchase_vendor_name = 'GB컴퍼니'
   WHERE purchase_alias_id = v_id AND purchase_vendor_name = 'GB컴퍼';
  GET DIAGNOSTICS n_item = ROW_COUNT;

  RAISE NOTICE '완료 — 별칭 %, 품목 관리 %행, 주문 품목 %행', v_id, n_prod, n_item;
END $$;

-- ============================================================
-- 3. 검증
-- ============================================================
-- 3-1. 별칭: GB컴퍼니(대표, 병합 없음) 1행 + GB컴퍼(병합 → GB컴퍼니) 1행, 둘 다 같은 매입처
SELECT a.erp_name, a.vendor_id, v.name AS vendor_name, m.erp_name AS merged_into
FROM erp_vendor_aliases a
LEFT JOIN vendors v ON v.id = a.vendor_id
LEFT JOIN erp_vendor_aliases m ON m.id = a.merged_into_alias_id
WHERE a.alias_type = 'purchase' AND a.erp_name IN ('GB컴퍼', 'GB컴퍼니');

-- 3-2. 남은 옛 글자 (products · 연결된 order_items 는 0 이어야 함)
SELECT 'products' AS t, count(*) FROM erp_products WHERE purchase_vendor_name = 'GB컴퍼'
UNION ALL
SELECT 'order_items(연결)', count(*) FROM erp_order_items i
  JOIN erp_vendor_aliases a ON a.id = i.purchase_alias_id AND a.erp_name = 'GB컴퍼니'
  WHERE i.purchase_vendor_name = 'GB컴퍼';
