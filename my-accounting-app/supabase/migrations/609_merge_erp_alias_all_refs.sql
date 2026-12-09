-- 609: 별칭 병합(merge_erp_alias)이 나중에 생긴 별칭 연결 칸도 옮기도록 (2026-12-09, 재고 관리 트랙에서 발견 — docs/purchase-hub-track.md)
--
-- 문제: 055 의 merge_erp_alias 는 erp_orders · erp_order_items · erp_prepayments 만 옮긴다.
--   그 뒤에 생긴 칸은 흡수된 별칭에 남아 있었다:
--     erp_products.purchase_alias_id        (500 — 품목 관리 기본 매입처)
--     erp_purchase_orders.purchase_alias_id (507 — 발주서. 발주서 수정본 판정이 별칭 id 로 주문 품목과 대조 → 병합 뒤 어긋남)
--     erp_purchase_settlements.purchase_alias_id (019 — 매입처 월 정산, 별칭 · 월 유일)
--   화면: 매입처 관리 · 거래처 중복 정리의 별칭 병합(/api/vendor-master/merge, kind erp_alias)이 이 함수를 쓴다.
-- 조치: 함수를 다시 만들어 세 칸도 옮긴다. 매입처 월 정산이 두 별칭에 같은 달로 있으면 돈 기록을 임의로 합치지 않고 병합을 막는다(사유 안내).
-- 기존 동작(옮기는 칸 · 병합 표시 · 이력)은 그대로, 이력 moved_refs 에 세 칸 건수가 추가된다.
-- 병합 기록 로그(erp_prepayment_logs.alias_id)는 이력이라 옮기지 않는다.
-- 이미 병합된 별칭에 남은 연결은 아래 [점검] 쿼리로 확인 (2026-12-09 GB컴퍼 건은 수동 SQL 로 이미 정리).

CREATE OR REPLACE FUNCTION merge_erp_alias(p_from UUID, p_into UUID, p_actor TEXT DEFAULT NULL)
RETURNS JSONB
LANGUAGE plpgsql
AS $$
DECLARE
  v_from erp_vendor_aliases%ROWTYPE;
  v_into erp_vendor_aliases%ROWTYPE;
  n_orders INT; n_items INT; n_prepay INT; n_products INT; n_pos INT; n_settle INT;
  v_month TEXT;
  refs JSONB;
BEGIN
  IF p_from = p_into THEN RAISE EXCEPTION '같은 별칭입니다'; END IF;
  SELECT * INTO v_from FROM erp_vendor_aliases WHERE id = p_from;
  SELECT * INTO v_into FROM erp_vendor_aliases WHERE id = p_into;
  IF v_from.id IS NULL OR v_into.id IS NULL THEN RAISE EXCEPTION '별칭을 찾을 수 없습니다'; END IF;
  IF v_from.alias_type <> v_into.alias_type THEN RAISE EXCEPTION '별칭 유형이 다릅니다(매출처/매입처)'; END IF;
  IF v_into.merged_into_alias_id IS NOT NULL THEN RAISE EXCEPTION '대표가 이미 병합된 별칭입니다'; END IF;

  -- 매입처 월 정산: 같은 달이 양쪽에 있으면 막는다 (결제 기록을 임의로 합치지 않음)
  SELECT a.settlement_month INTO v_month
    FROM erp_purchase_settlements a JOIN erp_purchase_settlements b USING (settlement_month)
   WHERE a.purchase_alias_id = p_from AND b.purchase_alias_id = p_into
   LIMIT 1;
  IF v_month IS NOT NULL THEN
    RAISE EXCEPTION '두 별칭에 같은 달(%) 매입처 월 정산이 있어 병합할 수 없습니다 — 한쪽 정산을 정리한 뒤 다시 병합하세요', v_month;
  END IF;

  UPDATE erp_orders               SET customer_alias_id = p_into WHERE customer_alias_id = p_from;  GET DIAGNOSTICS n_orders = ROW_COUNT;
  UPDATE erp_order_items          SET purchase_alias_id = p_into WHERE purchase_alias_id = p_from;  GET DIAGNOSTICS n_items = ROW_COUNT;
  UPDATE erp_prepayments          SET alias_id = p_into          WHERE alias_id = p_from;           GET DIAGNOSTICS n_prepay = ROW_COUNT;
  UPDATE erp_products             SET purchase_alias_id = p_into WHERE purchase_alias_id = p_from;  GET DIAGNOSTICS n_products = ROW_COUNT;
  UPDATE erp_purchase_orders      SET purchase_alias_id = p_into WHERE purchase_alias_id = p_from;  GET DIAGNOSTICS n_pos = ROW_COUNT;
  UPDATE erp_purchase_settlements SET purchase_alias_id = p_into WHERE purchase_alias_id = p_from;  GET DIAGNOSTICS n_settle = ROW_COUNT;

  -- 흡수 별칭 보존 + 포인터 (이후 같은 이름이 오면 대표로 자동 연결)
  UPDATE erp_vendor_aliases SET merged_into_alias_id = p_into, vendor_id = v_into.vendor_id
   WHERE id = p_from;

  refs := jsonb_build_object('erp_orders', n_orders, 'erp_order_items', n_items, 'erp_prepayments', n_prepay,
                             'erp_products', n_products, 'erp_purchase_orders', n_pos, 'erp_purchase_settlements', n_settle);
  INSERT INTO vendor_merge_logs(actor, kind, from_id, from_name, into_id, into_name, moved_refs)
  VALUES (p_actor, 'erp_alias', p_from, v_from.erp_name, p_into, v_into.erp_name, refs);
  RETURN refs;
END;
$$;

-- [점검] 이미 병합된 별칭에 남아 있는 연결 (0 이 아니면 알려 주세요 — 옮기는 SQL 을 따로 드림)
-- SELECT a.erp_name, m.erp_name AS merged_into,
--   (SELECT count(*) FROM erp_products p WHERE p.purchase_alias_id = a.id) AS products,
--   (SELECT count(*) FROM erp_purchase_orders o WHERE o.purchase_alias_id = a.id) AS purchase_orders,
--   (SELECT count(*) FROM erp_purchase_settlements s WHERE s.purchase_alias_id = a.id) AS settlements
-- FROM erp_vendor_aliases a JOIN erp_vendor_aliases m ON m.id = a.merged_into_alias_id
-- WHERE EXISTS (SELECT 1 FROM erp_products p WHERE p.purchase_alias_id = a.id)
--    OR EXISTS (SELECT 1 FROM erp_purchase_orders o WHERE o.purchase_alias_id = a.id)
--    OR EXISTS (SELECT 1 FROM erp_purchase_settlements s WHERE s.purchase_alias_id = a.id);
