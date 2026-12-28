-- =====================================================
-- 124_vendor_merge_relabel.sql
-- 매출처 합치기 — 흡수되는 쪽 주문 · 상담일지의 업체 · 지점 표기를 남는 쪽으로 바꾸기
-- 사용자 결정 2026-12-22 ("권장안으로 진행하고 상담일지 글자 변경도 포함해줘. 지난 보고서 소급적용은 감수할게.")
--
-- 배경: 합치기는 주문의 매출처 연결(vendor_id)만 옮기고, 주문에 저장된 업체 · 지점 글자(bank_name · branch_name)는
--   입력 당시 그대로 둔다. '개인 전소희'를 '한림대의료원지부'에 합쳐도 주문내역에는 '개인'으로 남아,
--   직원이 주문마다 수정 화면에 들어가 저장만 다시 눌러 글자를 맞추고 있었다.
-- 방식: 합치기 때 선택(기본 꺼짐)하거나, 이미 합친 건은 병합 이력에서 '표기 맞추기'로 실행한다.
--   - 대상 = 그 병합 때 옮겨 온 건(119 기록의 건별 목록) 중 지금도 남은 매출처에 있는 것.
--     주문은 ERP에서 직접 입력한 것 · 취소 안 된 것만, 상담일지는 삭제 안 된 것만.
--   - 바꾸는 것 = 주문의 업체 · 지점 글자 2칸 + 주문 표기(customer_alias_id), 상담일지의 업체 · 지점 글자 + 업체 연결.
--     금액 · 품목 · 결제 · 선결제 원장은 건드리지 않는다(수정 저장과 달리 품목 대사 · 미수 재계산을 하지 않는다).
--   - 옛 표기는 건별로 vendor_merge_relabels 에 남긴다 → 병합 취소 때 그대로 되돌리고, 목록 검색은 옛 표기로도 찾는다.
--   - 주문에는 변경 이력(erp_order_edit_logs '주문처')도 남긴다.
-- 원칙과의 관계: 2026-12-17 "저장된 주문 표기는 그대로 둔다"의 예외 — 합치기에 한해 사용자가 승인.
--   지난 기간의 보고서 · 엑셀을 다시 뽑으면 새 표기로 나온다(사용자 감수).
-- 화면: 매출처 상세 › 다른 매출처와 합치기 · 병합 이력. 호출: lib/vendor-merge-relabel.ts
-- 미적용이면: 합치기 · 병합 취소는 전과 같이 동작하고 표기 바꾸기 선택 칸만 잠긴다.
-- =====================================================

-- ── 1) 옛 표기 기록 ───────────────────────────────────
CREATE TABLE IF NOT EXISTS vendor_merge_relabels (
  id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  snapshot_id     UUID NOT NULL REFERENCES vendor_merge_snapshots(id) ON DELETE CASCADE,
  target          TEXT NOT NULL CHECK (target IN ('order', 'consultation')),
  row_id          UUID NOT NULL,              -- erp_orders.id 또는 erp_consultations.id
  old_bank_name   TEXT,
  old_branch_name TEXT,
  old_alias_id    UUID,                       -- 주문만: 바꾸기 전 주문 표기
  old_alias_name  TEXT,                       -- 주문만: 그 표기의 글자 (표기가 지워졌을 때 되살릴 근거)
  old_group_id    UUID,                       -- 상담일지만: 바꾸기 전 업체 연결
  new_bank_name   TEXT,
  new_branch_name TEXT,
  new_alias_id    UUID,
  new_group_id    UUID,
  actor           TEXT,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  restored_at     TIMESTAMPTZ,                -- 병합 취소로 옛 표기를 되돌린 시각
  restored_by     TEXT,
  UNIQUE (snapshot_id, target, row_id)
);
CREATE INDEX IF NOT EXISTS idx_vmr_row ON vendor_merge_relabels(target, row_id) WHERE restored_at IS NULL;
ALTER TABLE vendor_merge_relabels ENABLE ROW LEVEL SECURITY;
COMMENT ON TABLE vendor_merge_relabels IS
  '매출처 합치기로 바꾼 주문 · 상담일지 표기의 옛 값 (124) — 병합 취소 때 복원 · 옛 표기 검색의 근거.';

-- ── 2) 표기 바꾸기 (p_dry = true 면 건수만) ───────────
-- 새 글자 · 새 주문 표기 · 새 업체는 앱이 정해서 넘긴다(이름 규칙은 lib/orders-portal.ts resolveVendorNames 한 곳).
-- p_alias 가 NULL 이면 주문 표기는 그대로 두고 글자만 바꾼다.
CREATE OR REPLACE FUNCTION vendor_merge_relabel(
  p_snapshot UUID, p_bank TEXT, p_branch TEXT, p_alias UUID DEFAULT NULL, p_group UUID DEFAULT NULL,
  p_actor TEXT DEFAULT NULL, p_employee UUID DEFAULT NULL, p_dry BOOLEAN DEFAULT false)
RETURNS JSONB
LANGUAGE plpgsql AS $$
DECLARE
  s vendor_merge_snapshots%ROWTYPE;
  v_orders UUID[]; v_cons UUID[];
  v_labels JSONB; n_o INT := 0; n_c INT := 0;
  v_new TEXT := NULLIF(concat_ws(' ', NULLIF(p_bank, ''), NULLIF(p_branch, '')), '');
BEGIN
  SELECT * INTO s FROM vendor_merge_snapshots WHERE id = p_snapshot FOR UPDATE;
  IF s.id IS NULL THEN RAISE EXCEPTION '병합 기록을 찾을 수 없습니다.'; END IF;
  IF s.completed_at IS NULL THEN RAISE EXCEPTION '끝까지 마치지 못한 병합입니다.'; END IF;
  IF s.undone_at IS NOT NULL THEN RAISE EXCEPTION '이미 취소된 병합입니다.'; END IF;
  IF COALESCE(p_bank, '') = '' THEN RAISE EXCEPTION '바꿀 업체 표기가 비어 있습니다.'; END IF;
  IF p_alias IS NOT NULL AND NOT EXISTS (
       SELECT 1 FROM erp_vendor_aliases a WHERE a.id = p_alias AND a.vendor_id = s.into_id) THEN
    RAISE EXCEPTION '바꿀 주문 표기가 남은 매출처의 것이 아닙니다.';
  END IF;

  -- 대상: 병합 때 옮겨 온 건 중 지금도 남은 매출처에 있고, 표기가 다른 것
  SELECT COALESCE(array_agg(o.id), '{}'::uuid[]) INTO v_orders
    FROM erp_orders o
   WHERE o.id = ANY (ARRAY(SELECT jsonb_array_elements_text(COALESCE(s.snapshot->'rows'->'erp_orders', '[]'::jsonb)))::uuid[])
     AND o.vendor_id = s.into_id
     AND o.canceled_at IS NULL
     AND COALESCE(o.source, 'upload') = 'direct'
     AND (COALESCE(o.bank_name, '') <> COALESCE(p_bank, '') OR COALESCE(o.branch_name, '') <> COALESCE(p_branch, ''));
  SELECT COALESCE(array_agg(c.id), '{}'::uuid[]) INTO v_cons
    FROM erp_consultations c
   WHERE c.id = ANY (ARRAY(SELECT jsonb_array_elements_text(COALESCE(s.snapshot->'rows'->'erp_consultations', '[]'::jsonb)))::uuid[])
     AND c.vendor_id = s.into_id
     AND c.deleted_at IS NULL
     AND (COALESCE(c.bank_name, '') <> COALESCE(p_bank, '') OR COALESCE(c.branch_name, '') <> COALESCE(p_branch, ''));
  n_o := COALESCE(array_length(v_orders, 1), 0);
  n_c := COALESCE(array_length(v_cons, 1), 0);

  -- 지금 표기별 건수 (미리보기 · 결과 안내)
  SELECT COALESCE(jsonb_agg(jsonb_build_object('label', label, 'orders', orders, 'consultations', consultations) ORDER BY orders + consultations DESC, label), '[]'::jsonb)
    INTO v_labels
    FROM (
      SELECT label, SUM(o)::int AS orders, SUM(c)::int AS consultations FROM (
        SELECT COALESCE(NULLIF(concat_ws(' ', NULLIF(bank_name, ''), NULLIF(branch_name, '')), ''), '(비어 있음)') AS label, 1 AS o, 0 AS c
          FROM erp_orders WHERE id = ANY (v_orders)
        UNION ALL
        SELECT COALESCE(NULLIF(concat_ws(' ', NULLIF(bank_name, ''), NULLIF(branch_name, '')), ''), '(비어 있음)'), 0, 1
          FROM erp_consultations WHERE id = ANY (v_cons)
      ) x GROUP BY label
    ) y;

  IF p_dry OR (n_o = 0 AND n_c = 0) THEN
    RETURN jsonb_build_object('dry', p_dry, 'orders', n_o, 'consultations', n_c, 'labels', v_labels, 'to_label', v_new);
  END IF;

  -- 옛 값 기록 (같은 건을 다시 바꾸면 처음의 옛 값을 지킨다)
  INSERT INTO vendor_merge_relabels
    (snapshot_id, target, row_id, old_bank_name, old_branch_name, old_alias_id, old_alias_name,
     new_bank_name, new_branch_name, new_alias_id, actor)
  SELECT s.id, 'order', o.id, o.bank_name, o.branch_name, o.customer_alias_id,
         (SELECT a.erp_name FROM erp_vendor_aliases a WHERE a.id = o.customer_alias_id),
         p_bank, NULLIF(p_branch, ''), COALESCE(p_alias, o.customer_alias_id), p_actor
    FROM erp_orders o WHERE o.id = ANY (v_orders)
  ON CONFLICT (snapshot_id, target, row_id) DO UPDATE
    SET new_bank_name = EXCLUDED.new_bank_name, new_branch_name = EXCLUDED.new_branch_name,
        new_alias_id = EXCLUDED.new_alias_id, restored_at = NULL, restored_by = NULL;
  INSERT INTO vendor_merge_relabels
    (snapshot_id, target, row_id, old_bank_name, old_branch_name, old_group_id,
     new_bank_name, new_branch_name, new_group_id, actor)
  SELECT s.id, 'consultation', c.id, c.bank_name, c.branch_name, c.vendor_group_id,
         p_bank, NULLIF(p_branch, ''), COALESCE(p_group, c.vendor_group_id), p_actor
    FROM erp_consultations c WHERE c.id = ANY (v_cons)
  ON CONFLICT (snapshot_id, target, row_id) DO UPDATE
    SET new_bank_name = EXCLUDED.new_bank_name, new_branch_name = EXCLUDED.new_branch_name,
        new_group_id = EXCLUDED.new_group_id, restored_at = NULL, restored_by = NULL;

  -- 주문 변경 이력
  INSERT INTO erp_order_edit_logs (order_id, employee_id, employee_name, field_label, before_text, after_text)
  SELECT o.id, p_employee, p_actor, '주문처',
         NULLIF(concat_ws(' ', NULLIF(o.bank_name, ''), NULLIF(o.branch_name, '')), ''), v_new
    FROM erp_orders o WHERE o.id = ANY (v_orders);

  UPDATE erp_orders
     SET bank_name = p_bank, branch_name = NULLIF(p_branch, ''),
         customer_alias_id = COALESCE(p_alias, customer_alias_id)
   WHERE id = ANY (v_orders);
  UPDATE erp_consultations
     SET bank_name = p_bank, branch_name = NULLIF(p_branch, ''),
         vendor_group_id = COALESCE(p_group, vendor_group_id)
   WHERE id = ANY (v_cons);

  RETURN jsonb_build_object('dry', false, 'orders', n_o, 'consultations', n_c, 'labels', v_labels, 'to_label', v_new);
END;
$$;

-- ── 3) 옛 표기로 되돌리기 (병합 취소 뒤) ──────────────
-- 되돌리는 것 = 병합 취소로 원래 매출처에 돌아간 건 중, 표기가 합치기 때 바꾼 그대로인 것.
-- 그 뒤에 사람이 다시 고친 건 · 돌아가지 않은 건은 건드리지 않는다(건수로 알려 준다).
CREATE OR REPLACE FUNCTION vendor_merge_relabel_restore(p_snapshot UUID, p_actor TEXT DEFAULT NULL, p_employee UUID DEFAULT NULL)
RETURNS JSONB
LANGUAGE plpgsql AS $$
DECLARE
  s vendor_merge_snapshots%ROWTYPE;
  v_orders UUID[]; v_cons UUID[];
  n_o INT := 0; n_c INT := 0; n_keep_o INT := 0; n_keep_c INT := 0;
BEGIN
  SELECT * INTO s FROM vendor_merge_snapshots WHERE id = p_snapshot FOR UPDATE;
  IF s.id IS NULL THEN RAISE EXCEPTION '병합 기록을 찾을 수 없습니다.'; END IF;
  IF s.undone_at IS NULL THEN RAISE EXCEPTION '취소되지 않은 병합입니다 — 표기는 병합을 취소할 때 되돌립니다.'; END IF;

  SELECT COALESCE(array_agg(o.id), '{}'::uuid[]) INTO v_orders
    FROM vendor_merge_relabels r JOIN erp_orders o ON o.id = r.row_id
   WHERE r.snapshot_id = s.id AND r.target = 'order' AND r.restored_at IS NULL
     AND o.vendor_id = s.from_id
     AND COALESCE(o.bank_name, '') = COALESCE(r.new_bank_name, '')
     AND COALESCE(o.branch_name, '') = COALESCE(r.new_branch_name, '');
  SELECT COALESCE(array_agg(c.id), '{}'::uuid[]) INTO v_cons
    FROM vendor_merge_relabels r JOIN erp_consultations c ON c.id = r.row_id
   WHERE r.snapshot_id = s.id AND r.target = 'consultation' AND r.restored_at IS NULL
     AND c.vendor_id = s.from_id
     AND COALESCE(c.bank_name, '') = COALESCE(r.new_bank_name, '')
     AND COALESCE(c.branch_name, '') = COALESCE(r.new_branch_name, '');
  n_o := COALESCE(array_length(v_orders, 1), 0);
  n_c := COALESCE(array_length(v_cons, 1), 0);
  SELECT COUNT(*) FILTER (WHERE target = 'order') - n_o, COUNT(*) FILTER (WHERE target = 'consultation') - n_c
    INTO n_keep_o, n_keep_c
    FROM vendor_merge_relabels WHERE snapshot_id = s.id AND restored_at IS NULL;

  -- 옛 주문 표기가 그 사이 지워졌으면 같은 글자로 되살린다(되살아난 매출처에 붙여서)
  INSERT INTO erp_vendor_aliases (alias_type, erp_name, vendor_id)
  SELECT DISTINCT 'customer', r.old_alias_name, s.from_id
    FROM vendor_merge_relabels r
   WHERE r.snapshot_id = s.id AND r.target = 'order' AND r.restored_at IS NULL
     AND EXISTS (SELECT 1 FROM erp_orders o WHERE o.id = r.row_id AND o.vendor_id = s.from_id)
     AND r.old_alias_name IS NOT NULL AND r.old_alias_name <> ''
     AND NOT EXISTS (SELECT 1 FROM erp_vendor_aliases a WHERE a.id = r.old_alias_id)
  ON CONFLICT (alias_type, erp_name) DO NOTHING;

  INSERT INTO erp_order_edit_logs (order_id, employee_id, employee_name, field_label, before_text, after_text)
  SELECT o.id, p_employee, p_actor, '주문처',
         NULLIF(concat_ws(' ', NULLIF(o.bank_name, ''), NULLIF(o.branch_name, '')), ''),
         NULLIF(concat_ws(' ', NULLIF(r.old_bank_name, ''), NULLIF(r.old_branch_name, '')), '')
    FROM erp_orders o JOIN vendor_merge_relabels r ON r.row_id = o.id AND r.snapshot_id = s.id AND r.target = 'order'
   WHERE o.id = ANY (v_orders);

  UPDATE erp_orders o
     SET bank_name = r.old_bank_name, branch_name = r.old_branch_name,
         customer_alias_id = COALESCE(
           (SELECT a.id FROM erp_vendor_aliases a WHERE a.id = r.old_alias_id),
           (SELECT a.id FROM erp_vendor_aliases a WHERE a.alias_type = 'customer' AND a.erp_name = r.old_alias_name),
           o.customer_alias_id)
    FROM vendor_merge_relabels r
   WHERE r.snapshot_id = s.id AND r.target = 'order' AND r.row_id = o.id AND o.id = ANY (v_orders);
  UPDATE erp_consultations c
     SET bank_name = r.old_bank_name, branch_name = r.old_branch_name,
         vendor_group_id = CASE WHEN r.old_group_id IS NULL OR EXISTS (SELECT 1 FROM vendor_groups g WHERE g.id = r.old_group_id)
                                THEN r.old_group_id ELSE c.vendor_group_id END
    FROM vendor_merge_relabels r
   WHERE r.snapshot_id = s.id AND r.target = 'consultation' AND r.row_id = c.id AND c.id = ANY (v_cons);

  -- 그 뒤에 사람이 글자를 다시 고친 주문: 글자는 그대로 두되, 주문 표기 연결은 원래 것으로 돌려놓는다
  -- (주문처는 되살아난 매출처인데 주문 표기는 남은 매출처 것이면 매출 집계 · 선결제가 어긋난다)
  UPDATE erp_orders o
     SET customer_alias_id = COALESCE(
           (SELECT a.id FROM erp_vendor_aliases a WHERE a.id = r.old_alias_id),
           (SELECT a.id FROM erp_vendor_aliases a WHERE a.alias_type = 'customer' AND a.erp_name = r.old_alias_name),
           o.customer_alias_id)
    FROM vendor_merge_relabels r
   WHERE r.snapshot_id = s.id AND r.target = 'order' AND r.restored_at IS NULL AND r.row_id = o.id
     AND o.vendor_id = s.from_id AND NOT (o.id = ANY (v_orders))
     AND o.customer_alias_id IS NOT DISTINCT FROM r.new_alias_id
     AND r.old_alias_id IS DISTINCT FROM r.new_alias_id;

  UPDATE vendor_merge_relabels
     SET restored_at = now(), restored_by = p_actor
   WHERE snapshot_id = s.id AND restored_at IS NULL
     AND ((target = 'order' AND row_id = ANY (v_orders)) OR (target = 'consultation' AND row_id = ANY (v_cons)));

  RETURN jsonb_build_object('orders', n_o, 'consultations', n_c, 'orders_kept', n_keep_o, 'consultations_kept', n_keep_c);
END;
$$;

-- ── 4) 병합 취소 + 표기 되돌리기를 한 번에 (한 트랜잭션) ─
-- 병합 취소(119 unmerge_vendor)만 되고 표기 복원이 실패하면 주문처와 주문 표기가 어긋난 채 남으므로 한 함수로 묶는다.
CREATE OR REPLACE FUNCTION unmerge_vendor_relabel(p_snapshot UUID, p_actor TEXT DEFAULT NULL, p_employee UUID DEFAULT NULL)
RETURNS JSONB
LANGUAGE plpgsql AS $$
DECLARE
  res JSONB; rl JSONB;
BEGIN
  res := unmerge_vendor(p_snapshot, p_actor);
  rl := vendor_merge_relabel_restore(p_snapshot, p_actor, p_employee);
  res := res || jsonb_build_object('relabel_restored', rl);
  UPDATE vendor_merge_snapshots SET undo_result = res WHERE id = p_snapshot;
  RETURN res;
END;
$$;

-- 검증 (실행 뒤 확인용)
-- SELECT to_regclass('public.vendor_merge_relabels') AS tbl,
--        (SELECT COUNT(*) FROM pg_proc WHERE proname IN ('vendor_merge_relabel', 'vendor_merge_relabel_restore', 'unmerge_vendor_relabel')) AS fns;
-- 기대: tbl = vendor_merge_relabels, fns = 3
