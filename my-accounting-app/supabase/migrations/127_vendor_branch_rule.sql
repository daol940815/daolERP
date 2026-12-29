-- =====================================================
-- 127_vendor_branch_rule.sql
-- 지점명 규칙 고치기 — 법인 표기 · 띄어쓰기만 다른 이름은 업체 본체(지점명 없음)
-- 사용자 승인 2026-12-29 ("규칙 고치기 진행")
--
-- 배경: 126 뒤 조회에서 이름이 업체명으로 시작하지 않는 사용 중 매출처 19곳이 나왔다. 그중 17곳은
--   업체 '기프트넷'의 매출처 '주식회사 기프트넷'처럼 법인 표기 · 띄어쓰기만 다른 업체 본체인데,
--   글자 그대로만 비교하던 규칙 때문에 지점명 칸(그리고 주문의 지점 글자)에 이름 전체가 들어갔다.
--   주문서 화면은 '지점 없음'으로 보여 주면서 저장은 이름 전체로 하던 어긋남도 같은 원인.
-- 새 규칙(앱 lib/vendor-group-names.ts vendorBranchOf 와 같다 — 주문 저장 · 화면 · DB 한 규칙):
--   ① 이름이 업체명으로 시작 → 나머지(법인 표기뿐이면 없음)          '하나은행 강남지점' → '강남지점'
--   ② 법인 표기 · 띄어쓰기 · 대소문자만 다름 → 없음(업체 본체)        '주식회사 기프트넷' / '고양 ROTC 총동문회'
--   ③ 앞의 법인 표기를 떼고 업체명으로 시작 → 나머지                  '(주)하나은행오류동지점' → '오류동지점'
--   ④ 그 밖 → 이름 전체(사람이 정할 곳 — AIA프리미어파트너스 · 하나금융나눔재단 등)
-- 이 파일이 하는 일:
--   1) 규칙 함수 vendor_branch_of 교체 + 지점명 칸 다시 채우기(값이 달라지는 줄만)
--   2) 규칙이 달라진 매출처의 기존 주문 · 상담일지 글자를 새 규칙으로 맞춘다(126의 vendor_rename_relabel — 옛 글자 기록 ·
--      주문 변경 이력 남김, 직접 입력 · 취소 안 된 주문과 안 지운 상담일지만, 금액 · 품목 · 결제는 그대로).
--      예: 업체 '기프트넷' · 지점 '주식회사 기프트넷' → 업체 '기프트넷' · 지점 없음.
-- 필요: 126 적용.  앱(주문 저장 규칙)은 2026-12-29 배포분부터 같은 규칙을 쓴다.
--
-- 실행 순서 (SQL 편집기):
--   ① "0) 규칙 함수" 덩어리만 실행 (함수만 바뀐다 — 데이터 변경 없음)
--   ② 드라이런 [1] 의 주석을 풀어 실행 — 달라지는 매출처와, 함께 바뀔 주문 · 상담일지 건수 확인
--   ③ 전체 실행 (여러 번 실행해도 같다)
--   ④ 맨 아래 "검증" 결과 확인
-- =====================================================

-- ── 0) 규칙 함수 ──────────────────────────────────────
-- 비교 키: 앞뒤 법인 표기 · 공백 · 대소문자 무시 (앱 groupKey 와 같다)
CREATE OR REPLACE FUNCTION vendor_name_key(p TEXT) RETURNS TEXT
LANGUAGE sql IMMUTABLE AS $$
  SELECT lower(regexp_replace(
    regexp_replace(COALESCE(p, ''), '^\s*(\(주\)|㈜|주식회사)\s*|\s*(\(주\)|㈜|주식회사)\s*$', '', 'g'),
    '\s+', '', 'g'))
$$;

CREATE OR REPLACE FUNCTION vendor_branch_of(p_name TEXT, p_group TEXT, p_individual BOOLEAN DEFAULT false)
RETURNS TEXT
LANGUAGE plpgsql IMMUTABLE AS $$
DECLARE
  v_name TEXT := regexp_replace(COALESCE(p_name, ''), '^\s+|\s+$', '', 'g');
  v_rest TEXT; v_vn TEXT; v_gn TEXT;
BEGIN
  IF COALESCE(p_group, '') = '' OR p_individual OR v_name = '' THEN RETURN NULL; END IF;
  -- ① 업체명으로 시작
  IF left(v_name, length(p_group)) = p_group THEN
    v_rest := regexp_replace(substr(v_name, length(p_group) + 1), '^\s+|\s+$', '', 'g');
    IF v_rest = '' OR regexp_replace(v_rest, '\s+', '', 'g') ~ '^(보험|주식회사|\(주\)|㈜)+$' THEN RETURN NULL; END IF;
    RETURN v_rest;
  END IF;
  -- ② 법인 표기 · 띄어쓰기 · 대소문자만 다름
  IF vendor_name_key(v_name) = vendor_name_key(p_group) THEN RETURN NULL; END IF;
  -- ③ 앞의 법인 표기를 떼고 업체명으로 시작
  v_vn := regexp_replace(v_name, '^\s*(\(주\)|㈜|주식회사)\s*', '');
  v_gn := regexp_replace(p_group, '^\s*(\(주\)|㈜|주식회사)\s*', '');
  IF v_gn <> '' AND left(v_vn, length(v_gn)) = v_gn THEN
    v_rest := regexp_replace(substr(v_vn, length(v_gn) + 1), '^\s+|\s+$', '', 'g');
    IF v_rest = '' OR regexp_replace(v_rest, '\s+', '', 'g') ~ '^(보험|주식회사|\(주\)|㈜)+$' THEN RETURN NULL; END IF;
    RETURN v_rest;
  END IF;
  RETURN v_name;   -- ④
END;
$$;

-- ── 드라이런 [1] 달라지는 매출처 + 함께 바뀔 주문 · 상담일지 (이 덩어리만 따로 실행 — 데이터 변경 없음) ─────
-- SELECT g.name AS 업체, v.name AS 매출처_이름,
--        COALESCE(v.branch_name, '(없음)') AS 지금_지점명,
--        COALESCE(vendor_branch_of(v.name, g.name, false), '(없음 — 업체 본체)') AS 새_지점명,
--        CASE WHEN v.is_active IS FALSE THEN '비활성' ELSE '사용 중' END AS 상태,
--        (x.j->>'orders')::int AS 바뀔_주문, (x.j->>'consultations')::int AS 바뀔_상담일지, x.j->'labels' AS 지금_주문_글자
--   FROM vendors v JOIN vendor_groups g ON g.id = v.group_id
--   CROSS JOIN LATERAL (SELECT vendor_rename_relabel(v.id, g.name, vendor_branch_of(v.name, g.name, false), p_dry => true) AS j) x
--  WHERE COALESCE(v.status, 'active') <> 'merged' AND v.individual_contact_id IS NULL
--    AND left(btrim(v.name), length(g.name)) <> g.name
--    AND vendor_branch_of(v.name, g.name, false) IS DISTINCT FROM btrim(v.name)
--  ORDER BY (v.is_active IS FALSE), g.name, v.name;

-- ── 1) 지점명 다시 채우기 + 2) 기존 주문 · 상담일지 글자 맞추기 ─────
-- 한 덩어리라 실패하면 통째로 되돌아간다. 수정 시각(updated_at)은 건드리지 않는다.
DO $$
DECLARE
  has_trg BOOLEAN := EXISTS (
    SELECT 1 FROM pg_trigger WHERE tgrelid = 'public.vendors'::regclass AND tgname = 'trg_vendors_updated_at' AND NOT tgisinternal);
  r RECORD; j JSONB; n_v INT := 0; n_o INT := 0; n_c INT := 0;
BEGIN
  IF to_regprocedure('vendor_rename_relabel(uuid,text,text,uuid,uuid,text,uuid,text,boolean)') IS NULL THEN
    RAISE EXCEPTION '126(vendor_rename_relabel)이 먼저 적용돼 있어야 합니다.';
  END IF;
  IF has_trg THEN ALTER TABLE vendors DISABLE TRIGGER trg_vendors_updated_at; END IF;

  UPDATE vendors v SET branch_name = x.b
    FROM (SELECT v2.id, vendor_branch_of(v2.name, g.name, v2.individual_contact_id IS NOT NULL) AS b
            FROM vendors v2 LEFT JOIN vendor_groups g ON g.id = v2.group_id) x
   WHERE x.id = v.id AND v.branch_name IS DISTINCT FROM x.b;

  -- 규칙이 달라진 매출처(이름이 업체명으로 그대로 시작하지 않는데 새 규칙으로는 지점명이 이름 전체가 아닌 곳)의 기존 글자 맞추기.
  -- 주문 표기 연결(customer_alias_id)은 그대로 두고 업체 · 지점 글자만 바꾼다. 이미 맞으면 0건.
  FOR r IN
    SELECT v.id, v.group_id, g.name AS gname, vendor_branch_of(v.name, g.name, false) AS nb
      FROM vendors v JOIN vendor_groups g ON g.id = v.group_id
     WHERE COALESCE(v.status, 'active') <> 'merged' AND v.individual_contact_id IS NULL
       AND left(btrim(v.name), length(g.name)) <> g.name
       AND vendor_branch_of(v.name, g.name, false) IS DISTINCT FROM btrim(v.name)
  LOOP
    j := vendor_rename_relabel(r.id, r.gname, r.nb, NULL, r.group_id, '지점명 규칙 정리(127)', NULL, 'align', false);
    IF (j->>'orders')::int + (j->>'consultations')::int > 0 THEN
      n_v := n_v + 1; n_o := n_o + (j->>'orders')::int; n_c := n_c + (j->>'consultations')::int;
    END IF;
  END LOOP;

  IF has_trg THEN ALTER TABLE vendors ENABLE TRIGGER trg_vendors_updated_at; END IF;
  RAISE NOTICE '127: 글자를 맞춘 매출처 % 곳 · 주문 % 건 · 상담일지 % 건', n_v, n_o, n_c;
END $$;

NOTIFY pgrst, 'reload schema';

-- ── 검증 ─────────────────────────────────────────────
SELECT
  (SELECT COUNT(*) FROM vendors v LEFT JOIN vendor_groups g ON g.id = v.group_id
    WHERE v.branch_name IS DISTINCT FROM vendor_branch_of(v.name, g.name, v.individual_contact_id IS NOT NULL)) AS 규칙과_다른_매출처_기대0,
  (SELECT COUNT(*) FROM vendors v JOIN vendor_groups g ON g.id = v.group_id
    WHERE COALESCE(v.status, 'active') <> 'merged' AND v.individual_contact_id IS NULL AND v.is_active IS NOT FALSE
      AND left(btrim(v.name), length(g.name)) <> g.name AND v.branch_name IS NOT NULL
      AND v.branch_name = btrim(v.name)) AS 이름_전체가_지점명인_사용중_매출처,   -- 사람이 정할 곳(AIA프리미어파트너스 · 하나금융나눔재단 등)
  (SELECT COUNT(DISTINCT vendor_id) FROM vendor_rename_relabels WHERE actor = '지점명 규칙 정리(127)') AS 글자_맞춘_매출처,
  (SELECT COUNT(*) FROM vendor_rename_relabels WHERE actor = '지점명 규칙 정리(127)' AND target = 'order') AS 글자_맞춘_주문,
  (SELECT COUNT(*) FROM vendor_rename_relabels WHERE actor = '지점명 규칙 정리(127)' AND target = 'consultation') AS 글자_맞춘_상담일지,
  -- 규칙이 달라진 매출처에 아직 옛 글자로 남은 주문(직접 입력 · 취소 안 된 것) — 기대 0
  (SELECT COUNT(*) FROM erp_orders o JOIN vendors v ON v.id = o.vendor_id JOIN vendor_groups g ON g.id = v.group_id
    WHERE COALESCE(v.status, 'active') <> 'merged' AND v.individual_contact_id IS NULL
      AND left(btrim(v.name), length(g.name)) <> g.name
      AND vendor_branch_of(v.name, g.name, false) IS DISTINCT FROM btrim(v.name)
      AND o.canceled_at IS NULL AND COALESCE(o.source, 'upload') = 'direct'
      AND (COALESCE(o.bank_name, '') <> g.name OR COALESCE(o.branch_name, '') <> COALESCE(vendor_branch_of(v.name, g.name, false), ''))) AS 아직_옛_글자인_주문_기대0;
