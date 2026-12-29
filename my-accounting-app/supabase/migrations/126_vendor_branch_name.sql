-- =====================================================
-- 126_vendor_branch_name.sql
-- 매출처 이름을 업체명 · 지점명 두 칸으로 저장 + 이름을 바꾸면 주문 · 상담일지 글자도 따라가기
-- 사용자 결정 2026-12-29 ("업체(은행)명, 부서(지점)명으로 구분해서 저장하고 관리 … 매출처관리에서 변경하면
--   기존에 연결되어있던 주문내역, 상담일지에도 기재내용이 변경되게 해야해" → 권고안 보고 뒤 "업데이트 진행해줘")
--
-- 지금까지: 업체명은 업체 목록(vendor_groups, 505)에 따로 있고, 지점명은 저장하지 않고 매출처 이름('업체명 지점명')에서
--   업체명을 잘라 내 그때마다 만들었다. 주문 · 상담일지는 저장 순간의 글자(bank_name · branch_name)를 갖고 있어
--   매출처 이름을 고쳐도 그대로였다(예외는 합치기 표기 변경 124).
-- 이 파일이 하는 일:
--   1) vendors.branch_name — 지점(부서)명을 따로 저장한다. 이름 · 소속 업체가 바뀌면 DB가 자동으로 다시 채운다(트리거).
--      전체 이름(vendors.name = 업체명 + 지점명)은 그대로 둔다 — 계산서 · 통장 자동 연결, 회계, 검색이 전체 이름을 쓴다.
--      규칙은 주문에 찍는 글자와 같다(lib/orders-portal.ts resolveVendorNames):
--        업체 없음(단일 업체) → 지점명 없음 / 개인 고객 매출처 → 없음 / 업체명 + 법인 표기뿐('NH농협생명보험') → 없음
--        이름이 업체명으로 시작 → 나머지 / 시작하지 않음(업체 불일치) → 이름 전체
--   2) vendor_rename_relabels + vendor_rename_relabel() — 매출처 이름 · 소속 업체가 바뀌면 그 매출처에 연결된
--      주문 · 상담일지의 업체 · 지점 글자를 지금 이름으로 맞춘다. 옛 글자는 건별로 남긴다(옛 표기 검색 · 변경 근거).
--      대상: 주문 = ERP에서 직접 입력 · 취소 안 된 것, 상담일지 = 삭제 안 된 것, 글자가 다른 것만.
--      바꾸는 것: 주문의 업체 · 지점 글자 2칸 + 주문 표기(customer_alias_id), 상담일지의 업체 · 지점 글자 + 업체 연결.
--      금액 · 품목 · 결제 · 선결제 원장은 건드리지 않는다. 주문에는 변경 이력(erp_order_edit_logs '주문처')을 남긴다.
-- 원칙과의 관계: 2026-12-17 "저장된 주문 표기는 그대로 둔다"를 사용자가 바꿨다 — 주문 · 상담일지의 업체 · 지점 글자는
--   매출처의 지금 이름을 따라간다. 지난 기간의 보고서 · 엑셀을 다시 뽑으면 새 이름으로 나온다. 이미 나간 서류는 바뀌지 않는다.
-- 화면: 매출처 상세 › 정보 수정(업체 / 지점명 두 칸) · 소속 업체 변경 · 합치기. 호출: lib/vendor-relabel.ts
-- 미적용이면: 이름 변경은 전과 같이 되고, 주문 · 상담일지 글자만 따라가지 않는다(화면이 알려 준다).
-- 필요: 505(업체) · 115(개인 고객) · 506(상담일지) · 511(주문 취소 표시) — 모두 적용돼 있다.
--
-- 실행 순서 (SQL 편집기):
--   ① 아래 "드라이런" 두 덩어리를 먼저 실행해 숫자와 목록을 확인 (데이터 변경 없음 — 함수 하나만 만든다)
--   ② 전체 실행 (여러 번 실행해도 같다)
--   ③ 맨 아래 "검증" 결과 확인
-- =====================================================

-- ── 0) 지점명 계산 규칙 (드라이런에도 쓰이므로 먼저) ─────
CREATE OR REPLACE FUNCTION vendor_branch_of(p_name TEXT, p_group TEXT, p_individual BOOLEAN DEFAULT false)
RETURNS TEXT
LANGUAGE plpgsql IMMUTABLE AS $$
DECLARE
  v_name TEXT := regexp_replace(COALESCE(p_name, ''), '^\s+|\s+$', '', 'g');
  v_rest TEXT;
BEGIN
  IF COALESCE(p_group, '') = '' OR p_individual OR v_name = '' THEN RETURN NULL; END IF;
  IF left(v_name, length(p_group)) <> p_group THEN RETURN v_name; END IF;           -- 업체명으로 시작하지 않는 이름
  v_rest := regexp_replace(substr(v_name, length(p_group) + 1), '^\s+|\s+$', '', 'g');
  IF v_rest = '' THEN RETURN NULL; END IF;
  IF regexp_replace(v_rest, '\s+', '', 'g') ~ '^(보험|주식회사|\(주\)|㈜)+$' THEN RETURN NULL; END IF;   -- 법인 본체
  RETURN v_rest;
END;
$$;

-- ── 드라이런 [1] 갈래별 건수 (이 덩어리만 따로 실행) ─────
-- SELECT CASE
--          WHEN v.group_id IS NULL THEN '1 업체 없음(단일 업체) — 지점명 없음'
--          WHEN v.individual_contact_id IS NOT NULL THEN '2 개인 고객 — 지점명 없음'
--          WHEN left(v.name, length(g.name)) <> g.name THEN '5 이름이 업체명으로 시작하지 않음 — 이름 전체가 지점명(확인 필요)'
--          WHEN vendor_branch_of(v.name, g.name, false) IS NULL THEN '3 업체 본체(법인) — 지점명 없음'
--          ELSE '4 업체명 + 지점명'
--        END AS 갈래,
--        COUNT(*) AS 매출처수, COUNT(*) FILTER (WHERE v.is_active IS NOT FALSE) AS 그중_사용중
--   FROM vendors v LEFT JOIN vendor_groups g ON g.id = v.group_id
--  WHERE COALESCE(v.status, 'active') <> 'merged'
--  GROUP BY 1 ORDER BY 1;

-- ── 드라이런 [2] 확인이 필요한 곳 — 이름이 업체명으로 시작하지 않는 매출처 ─────
-- SELECT g.name AS 업체, v.name AS 매출처_이름, CASE WHEN v.is_active IS FALSE THEN '비활성' ELSE '사용 중' END AS 상태, v.type AS 구분
--   FROM vendors v JOIN vendor_groups g ON g.id = v.group_id
--  WHERE COALESCE(v.status, 'active') <> 'merged' AND v.individual_contact_id IS NULL
--    AND left(v.name, length(g.name)) <> g.name
--  ORDER BY (v.is_active IS FALSE), g.name, v.name;

-- ── 1) 지점명 칸 + 자동 채움 ──────────────────────────
ALTER TABLE vendors ADD COLUMN IF NOT EXISTS branch_name TEXT;
COMMENT ON COLUMN vendors.branch_name IS
  '지점(부서)명 (126) — 이름(name)과 소속 업체(group_id)에서 DB가 자동으로 채운다. 업체명은 vendor_groups.name. 직접 고치지 말고 이름을 바꿀 것.';

CREATE OR REPLACE FUNCTION trg_vendors_branch_name() RETURNS TRIGGER
LANGUAGE plpgsql AS $$
BEGIN
  NEW.branch_name := vendor_branch_of(
    NEW.name,
    (SELECT g.name FROM vendor_groups g WHERE g.id = NEW.group_id),
    NEW.individual_contact_id IS NOT NULL);
  RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS trg_vendors_branch_name ON vendors;
CREATE TRIGGER trg_vendors_branch_name
  BEFORE INSERT OR UPDATE OF name, group_id, individual_contact_id, branch_name ON vendors
  FOR EACH ROW EXECUTE FUNCTION trg_vendors_branch_name();

-- 업체명 자체가 바뀌면 그 업체 매출처의 지점명도 다시 계산한다
CREATE OR REPLACE FUNCTION trg_vendor_groups_branch_name() RETURNS TRIGGER
LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.name IS DISTINCT FROM OLD.name THEN
    UPDATE vendors SET branch_name = NULL WHERE group_id = NEW.id;   -- 값은 위 트리거가 다시 채운다
  END IF;
  RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS trg_vendor_groups_branch_name ON vendor_groups;
CREATE TRIGGER trg_vendor_groups_branch_name
  AFTER UPDATE OF name ON vendor_groups
  FOR EACH ROW EXECUTE FUNCTION trg_vendor_groups_branch_name();

-- 기존 매출처 채우기 — 값이 달라지는 줄만 고친다(여러 번 실행해도 같다).
-- 수정 시각(updated_at)이 전부 오늘로 바뀌지 않게 그 트리거만 잠깐 끈다(한 덩어리라 실패하면 통째로 되돌아간다).
DO $$
DECLARE has_trg BOOLEAN := EXISTS (
  SELECT 1 FROM pg_trigger WHERE tgrelid = 'public.vendors'::regclass AND tgname = 'trg_vendors_updated_at' AND NOT tgisinternal);
BEGIN
  IF has_trg THEN ALTER TABLE vendors DISABLE TRIGGER trg_vendors_updated_at; END IF;
  UPDATE vendors v SET branch_name = x.b
    FROM (SELECT v2.id, vendor_branch_of(v2.name, g.name, v2.individual_contact_id IS NOT NULL) AS b
            FROM vendors v2 LEFT JOIN vendor_groups g ON g.id = v2.group_id) x
   WHERE x.id = v.id AND v.branch_name IS DISTINCT FROM x.b;
  IF has_trg THEN ALTER TABLE vendors ENABLE TRIGGER trg_vendors_updated_at; END IF;
END $$;

-- ── 2) 옛 글자 기록 ───────────────────────────────────
CREATE TABLE IF NOT EXISTS vendor_rename_relabels (
  id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  vendor_id       UUID NOT NULL REFERENCES vendors(id) ON DELETE CASCADE,
  batch_id        UUID NOT NULL,              -- 한 번의 바꾸기(같은 이름 변경으로 함께 바뀐 건들)
  kind            TEXT,                       -- name(이름 변경) · group(소속 업체 변경) · align(표기 맞추기) 등 — 부른 쪽이 적는다
  target          TEXT NOT NULL CHECK (target IN ('order', 'consultation')),
  row_id          UUID NOT NULL,              -- erp_orders.id 또는 erp_consultations.id
  old_bank_name   TEXT,
  old_branch_name TEXT,
  old_alias_id    UUID,                       -- 주문만: 바꾸기 전 주문 표기
  old_alias_name  TEXT,
  old_group_id    UUID,                       -- 상담일지만: 바꾸기 전 업체 연결
  new_bank_name   TEXT,
  new_branch_name TEXT,
  new_alias_id    UUID,
  new_group_id    UUID,
  actor           TEXT,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_vrr_row ON vendor_rename_relabels(target, row_id);
CREATE INDEX IF NOT EXISTS idx_vrr_vendor ON vendor_rename_relabels(vendor_id, created_at DESC);
ALTER TABLE vendor_rename_relabels ENABLE ROW LEVEL SECURITY;
COMMENT ON TABLE vendor_rename_relabels IS
  '매출처 이름 · 소속 업체 변경으로 바꾼 주문 · 상담일지 글자의 옛 값 (126) — 옛 표기 검색 · 변경 근거.';

-- ── 3) 글자 따라가기 (p_dry = true 면 건수만) ─────────
-- 새 글자 · 새 주문 표기 · 새 업체는 앱이 정해서 넘긴다(이름 규칙은 lib/orders-portal.ts resolveVendorNames 한 곳).
-- p_alias 가 NULL 이면 주문 표기는 그대로 두고 글자만 바꾼다.
CREATE OR REPLACE FUNCTION vendor_rename_relabel(
  p_vendor UUID, p_bank TEXT, p_branch TEXT, p_alias UUID DEFAULT NULL, p_group UUID DEFAULT NULL,
  p_actor TEXT DEFAULT NULL, p_employee UUID DEFAULT NULL, p_kind TEXT DEFAULT NULL, p_dry BOOLEAN DEFAULT false)
RETURNS JSONB
LANGUAGE plpgsql AS $$
DECLARE
  v vendors%ROWTYPE;
  v_orders UUID[]; v_cons UUID[];
  v_labels JSONB; n_o INT := 0; n_c INT := 0;
  v_batch UUID := gen_random_uuid();
  v_new TEXT := NULLIF(concat_ws(' ', NULLIF(p_bank, ''), NULLIF(p_branch, '')), '');
BEGIN
  SELECT * INTO v FROM vendors WHERE id = p_vendor FOR UPDATE;
  IF v.id IS NULL THEN RAISE EXCEPTION '매출처를 찾을 수 없습니다.'; END IF;
  IF v.status = 'merged' THEN RAISE EXCEPTION '다른 매출처에 합쳐진 매출처입니다.'; END IF;
  IF COALESCE(p_bank, '') = '' THEN RAISE EXCEPTION '바꿀 업체 표기가 비어 있습니다.'; END IF;
  IF p_alias IS NOT NULL AND NOT EXISTS (
       SELECT 1 FROM erp_vendor_aliases a WHERE a.id = p_alias AND a.vendor_id = p_vendor) THEN
    RAISE EXCEPTION '바꿀 주문 표기가 이 매출처의 것이 아닙니다.';
  END IF;

  SELECT COALESCE(array_agg(o.id), '{}'::uuid[]) INTO v_orders
    FROM erp_orders o
   WHERE o.vendor_id = p_vendor
     AND o.canceled_at IS NULL
     AND COALESCE(o.source, 'upload') = 'direct'
     AND (COALESCE(o.bank_name, '') <> COALESCE(p_bank, '') OR COALESCE(o.branch_name, '') <> COALESCE(p_branch, ''));
  SELECT COALESCE(array_agg(c.id), '{}'::uuid[]) INTO v_cons
    FROM erp_consultations c
   WHERE c.vendor_id = p_vendor
     AND c.deleted_at IS NULL
     AND (COALESCE(c.bank_name, '') <> COALESCE(p_bank, '') OR COALESCE(c.branch_name, '') <> COALESCE(p_branch, ''));
  n_o := COALESCE(array_length(v_orders, 1), 0);
  n_c := COALESCE(array_length(v_cons, 1), 0);

  -- 지금 글자별 건수 (미리보기 · 결과 안내)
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

  -- 옛 값 기록
  INSERT INTO vendor_rename_relabels
    (vendor_id, batch_id, kind, target, row_id, old_bank_name, old_branch_name, old_alias_id, old_alias_name,
     new_bank_name, new_branch_name, new_alias_id, actor)
  SELECT p_vendor, v_batch, p_kind, 'order', o.id, o.bank_name, o.branch_name, o.customer_alias_id,
         (SELECT a.erp_name FROM erp_vendor_aliases a WHERE a.id = o.customer_alias_id),
         p_bank, NULLIF(p_branch, ''), COALESCE(p_alias, o.customer_alias_id), p_actor
    FROM erp_orders o WHERE o.id = ANY (v_orders);
  INSERT INTO vendor_rename_relabels
    (vendor_id, batch_id, kind, target, row_id, old_bank_name, old_branch_name, old_group_id,
     new_bank_name, new_branch_name, new_group_id, actor)
  SELECT p_vendor, v_batch, p_kind, 'consultation', c.id, c.bank_name, c.branch_name, c.vendor_group_id,
         p_bank, NULLIF(p_branch, ''), COALESCE(p_group, c.vendor_group_id), p_actor
    FROM erp_consultations c WHERE c.id = ANY (v_cons);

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

  RETURN jsonb_build_object('dry', false, 'orders', n_o, 'consultations', n_c, 'labels', v_labels, 'to_label', v_new, 'batch_id', v_batch);
END;
$$;

NOTIFY pgrst, 'reload schema';

-- ── 검증 ─────────────────────────────────────────────
SELECT
  (SELECT COUNT(*) FROM information_schema.columns WHERE table_name = 'vendors' AND column_name = 'branch_name') AS 지점명칸_기대1,
  (SELECT COUNT(*) FROM vendors WHERE branch_name IS NOT NULL AND COALESCE(status, 'active') <> 'merged') AS 지점명_있는_매출처,
  (SELECT COUNT(*) FROM vendors v LEFT JOIN vendor_groups g ON g.id = v.group_id
    WHERE v.branch_name IS DISTINCT FROM vendor_branch_of(v.name, g.name, v.individual_contact_id IS NOT NULL)) AS 규칙과_다른_매출처_기대0,
  (SELECT COUNT(*) FROM information_schema.tables WHERE table_name = 'vendor_rename_relabels') AS 기록표_기대1,
  (SELECT COUNT(*) FROM pg_proc WHERE proname = 'vendor_rename_relabel') AS 함수_기대1,
  (SELECT COUNT(*) FROM pg_trigger WHERE tgname IN ('trg_vendors_branch_name', 'trg_vendor_groups_branch_name') AND NOT tgisinternal) AS 트리거_기대2;
