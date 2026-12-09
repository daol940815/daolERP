-- 매입처 별칭 정리: 'GB컴퍼' → 'GB컴퍼니' (2026-12-09 1차 = 이름 변경 → GB컴퍼니가 이미 있어 중단(변경 없음) → 2차 = 병합)
-- 원래 제목: 매입처 별칭 이름 변경 (2026-12-09 사용자 승인 — docs/inventory-track.md "매입처 표기 차이")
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

-- 1-1b. 두 별칭에 붙은 연결 건수 (병합하면 GB컴퍼 쪽이 GB컴퍼니로 옮겨감)
SELECT a.erp_name,
  (SELECT count(*) FROM erp_order_items i WHERE i.purchase_alias_id = a.id) AS order_items,
  (SELECT count(*) FROM erp_products p WHERE p.purchase_alias_id = a.id) AS products,
  (SELECT count(*) FROM erp_purchase_orders o WHERE o.purchase_alias_id = a.id) AS purchase_orders,
  (SELECT count(*) FROM erp_purchase_settlements t WHERE t.purchase_alias_id = a.id) AS settlements
FROM erp_vendor_aliases a WHERE a.alias_type = 'purchase' AND a.erp_name IN ('GB컴퍼', 'GB컴퍼니');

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
-- 2. 실행 — 병합판 (1차 이름 변경판은 'GB컴퍼니가 이미 있습니다'로 중단 · 변경 없음, 2026-12-09)
--    'GB컴퍼'를 이미 있는 'GB컴퍼니'에 병합: 기존 병합 함수 merge_erp_alias(055)를 그대로 쓴다
--    → 주문 품목 · 주문 · 선결제의 별칭 연결을 GB컴퍼니로 옮기고, GB컴퍼는 병합 표시로 남아(옛 글자 안전망) 병합 기록(vendor_merge_logs)도 남는다.
--    멈추는 경우: GB컴퍼니가 다른 별칭에 이미 병합됨 / GB컴퍼니가 다른 매입처에 연결됨 (그때는 결과를 알려 주세요)
--    GB컴퍼니가 매입처 미연결이면 GB컴퍼의 매입처((주)지비컴퍼니)로 먼저 연결한다.
-- ============================================================
DO $$
DECLARE
  v_from UUID; v_from_vendor UUID;
  v_into UUID; v_into_vendor UUID; v_into_merged UUID;
  refs JSONB; n_prod INT; n_item INT; n_pa INT; n_po INT; n_set INT;
BEGIN
  SELECT id, vendor_id INTO v_from, v_from_vendor FROM erp_vendor_aliases
   WHERE alias_type = 'purchase' AND erp_name = 'GB컴퍼';
  SELECT id, vendor_id, merged_into_alias_id INTO v_into, v_into_vendor, v_into_merged FROM erp_vendor_aliases
   WHERE alias_type = 'purchase' AND erp_name = 'GB컴퍼니';
  IF v_from IS NULL OR v_into IS NULL THEN RAISE EXCEPTION '매입 별칭 GB컴퍼 또는 GB컴퍼니를 찾지 못했습니다'; END IF;
  IF v_from_vendor IS NULL THEN RAISE EXCEPTION 'GB컴퍼가 매입처에 연결돼 있지 않습니다 — 확인 필요'; END IF;
  IF v_into_merged IS NOT NULL THEN RAISE EXCEPTION 'GB컴퍼니가 이미 다른 별칭에 병합돼 있습니다 — 확인 필요(실행 중단)'; END IF;
  IF v_into_vendor IS NOT NULL AND v_into_vendor <> v_from_vendor THEN
    RAISE EXCEPTION 'GB컴퍼니가 다른 매입처에 연결돼 있습니다 — 확인 필요(실행 중단)';
  END IF;

  IF v_into_vendor IS NULL THEN
    UPDATE erp_vendor_aliases SET vendor_id = v_from_vendor WHERE id = v_into;
  END IF;
  -- 매입 정산(월별 1행) 이 두 별칭에 같은 달로 있으면 합칠 수 없으니 멈춘다
  IF EXISTS (SELECT 1 FROM erp_purchase_settlements a JOIN erp_purchase_settlements b USING (settlement_month)
              WHERE a.purchase_alias_id = v_from AND b.purchase_alias_id = v_into) THEN
    RAISE EXCEPTION '두 별칭에 같은 달 매입 정산이 있습니다 — 확인 필요(실행 중단)';
  END IF;
  refs := merge_erp_alias(v_from, v_into, '재고 트랙 2026-12-09 GB컴퍼 → GB컴퍼니');
  -- merge_erp_alias(055) 이후에 생긴 별칭 연결도 옮긴다 (함수가 모르는 칸)
  UPDATE erp_products              SET purchase_alias_id = v_into WHERE purchase_alias_id = v_from;  GET DIAGNOSTICS n_pa = ROW_COUNT;
  UPDATE erp_purchase_orders       SET purchase_alias_id = v_into WHERE purchase_alias_id = v_from;  GET DIAGNOSTICS n_po = ROW_COUNT;
  UPDATE erp_purchase_settlements  SET purchase_alias_id = v_into WHERE purchase_alias_id = v_from;  GET DIAGNOSTICS n_set = ROW_COUNT;

  -- 표기 글자 맞추기 (연결은 위 병합으로 이미 GB컴퍼니)
  UPDATE erp_products SET purchase_vendor_name = 'GB컴퍼니' WHERE purchase_vendor_name = 'GB컴퍼';
  GET DIAGNOSTICS n_prod = ROW_COUNT;
  UPDATE erp_order_items SET purchase_vendor_name = 'GB컴퍼니' WHERE purchase_alias_id = v_into AND purchase_vendor_name = 'GB컴퍼';
  GET DIAGNOSTICS n_item = ROW_COUNT;

  RAISE NOTICE '완료 — 병합 이전 % / 품목 관리 연결 % · 발주서 연결 % · 매입 정산 % / 품목 관리 표기 %행 · 주문 품목 표기 %행', refs, n_pa, n_po, n_set, n_prod, n_item;
END $$;

-- ============================================================
-- 3. 검증
-- ============================================================
-- 3-1. 별칭: GB컴퍼니(대표, merged_into 비어 있음) + GB컴퍼(merged_into = GB컴퍼니), 둘 다 (주)지비컴퍼니
SELECT a.erp_name, v.name AS vendor_name, m.erp_name AS merged_into
FROM erp_vendor_aliases a
LEFT JOIN vendors v ON v.id = a.vendor_id
LEFT JOIN erp_vendor_aliases m ON m.id = a.merged_into_alias_id
WHERE a.alias_type = 'purchase' AND a.erp_name IN ('GB컴퍼', 'GB컴퍼니');

-- 3-2. 0 이어야 하는 것: GB컴퍼에 남은 주문 품목 연결 / 옛 글자가 남은 품목 관리 · 연결된 주문 품목
SELECT 'items_on_old_alias' AS t, count(*) FROM erp_order_items i
  JOIN erp_vendor_aliases a ON a.id = i.purchase_alias_id WHERE a.alias_type = 'purchase' AND a.erp_name = 'GB컴퍼'
UNION ALL
SELECT 'products_old_text', count(*) FROM erp_products WHERE purchase_vendor_name = 'GB컴퍼'
UNION ALL
SELECT 'items_old_text', count(*) FROM erp_order_items WHERE purchase_vendor_name = 'GB컴퍼' AND purchase_alias_id IS NOT NULL
UNION ALL
SELECT 'products_on_old_alias', count(*) FROM erp_products p JOIN erp_vendor_aliases a ON a.id = p.purchase_alias_id WHERE a.alias_type = 'purchase' AND a.erp_name = 'GB컴퍼'
UNION ALL
SELECT 'pos_on_old_alias', count(*) FROM erp_purchase_orders o JOIN erp_vendor_aliases a ON a.id = o.purchase_alias_id WHERE a.alias_type = 'purchase' AND a.erp_name = 'GB컴퍼';

-- 3-3. 병합 기록
SELECT merged_at, kind, from_name, into_name, moved_refs FROM vendor_merge_logs
WHERE kind = 'erp_alias' AND from_name = 'GB컴퍼' ORDER BY merged_at DESC LIMIT 1;
