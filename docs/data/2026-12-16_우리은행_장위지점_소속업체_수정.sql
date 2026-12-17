-- 우리은행 장위지점 — 소속 업체 수정 (2026-12-16, 고객관리 트랙 docs/customer-management-track.md)
-- 하나은행 소속으로 잘못 들어간 매출처 "우리은행 장위지점"의 소속 업체를 우리은행으로 바꾼다. Supabase SQL 편집기에서 1 → 2 → 1 순서로 실행.
-- 로컬 PG16 시험: 수정 전후 조회 · 재실행 시 멈춤 확인.

-- 1) 확인 (조회만 — 아무것도 바꾸지 않습니다)
WITH v AS (
  SELECT v.*, g.name AS group_name
  FROM vendors v LEFT JOIN vendor_groups g ON g.id = v.group_id
  WHERE v.name IN ('우리은행 장위지점', '우리은행 장위동지점')
)
SELECT 1 AS 순서, '매출처' AS 구분, v.name AS 이름,
       '소속 업체: ' || COALESCE(v.group_name, '(없음)')
       || ' · 상태: ' || COALESCE(v.status, '-')
       || ' · 옛 이름: ' || COALESCE(NULLIF(array_to_string(v.match_aliases, ' / '), ''), '-')
       || ' · 상위 조직: ' || COALESCE((SELECT name FROM vendors p WHERE p.id = v.parent_vendor_id), '-')
       || ' · 청구처: ' || COALESCE((SELECT name FROM vendors b WHERE b.id = v.billing_vendor_id), '-') AS 내용
FROM v
UNION ALL
SELECT 2, '업체', g.name, '등록된 매출처 ' || (SELECT count(*) FROM vendors x WHERE x.group_id = g.id) || '곳'
FROM vendor_groups g WHERE g.name IN ('우리은행', '하나은행')
UNION ALL
SELECT 3, 'ERP 별칭', a.erp_name, '연결 매출처: ' || v.name || ' · 이 별칭의 주문 ' || (SELECT count(*) FROM erp_orders o WHERE o.customer_alias_id = a.id) || '건'
FROM erp_vendor_aliases a JOIN v ON v.id = a.vendor_id WHERE a.alias_type = 'customer'
UNION ALL
SELECT 4, '주문', o.order_no, COALESCE(o.bank_name, '-') || ' / ' || COALESCE(o.branch_name, '-') || CASE WHEN o.canceled_at IS NOT NULL THEN ' (취소)' ELSE '' END
FROM erp_orders o JOIN v ON v.id = o.vendor_id
UNION ALL
SELECT 5, '상담', c.consult_date::text, '업체: ' || COALESCE((SELECT name FROM vendor_groups g WHERE g.id = c.vendor_group_id), '-') || ' · 지점 표기: ' || COALESCE(c.branch_name, '-')
FROM erp_consultations c JOIN v ON v.id = c.vendor_id
ORDER BY 1, 3;

-- [폐기 — 실행하지 말 것. 2026-12-17 상태 조회 뒤 아래 4)로 대체] 2) 수정 — 하나은행 소속으로 잘못 들어간 "우리은행 장위지점"의 소속 업체를 우리은행으로
--    대상이 정확히 1곳이 아니면 멈추고 아무것도 바꾸지 않습니다. 주문 · 계산서 · 통장 원본은 건드리지 않습니다.
DO $$
DECLARE
  g_from uuid; g_to uuid; v_id uuid; n int; n_alias int; n_consult int;
BEGIN
  SELECT id INTO g_from FROM vendor_groups WHERE name = '하나은행';
  SELECT id INTO g_to   FROM vendor_groups WHERE name = '우리은행';
  IF g_from IS NULL OR g_to IS NULL THEN
    RAISE EXCEPTION '업체 "하나은행" 또는 "우리은행"을 찾지 못했습니다 — 아무것도 바꾸지 않았습니다.';
  END IF;

  SELECT count(*) INTO n FROM vendors
   WHERE name = '우리은행 장위지점' AND group_id = g_from AND status IS DISTINCT FROM 'merged';
  IF n <> 1 THEN
    RAISE EXCEPTION '하나은행 소속 "우리은행 장위지점"이 %곳입니다(1곳이어야 합니다) — 아무것도 바꾸지 않았습니다.', n;
  END IF;
  SELECT id INTO v_id FROM vendors
   WHERE name = '우리은행 장위지점' AND group_id = g_from AND status IS DISTINCT FROM 'merged';

  -- (1) 소속 업체 → 우리은행. 옛 이름 "하나은행 장위지점"은 뺀다(나중에 진짜 하나은행 장위지점을 등록할 때 이 매출처로 잘못 이어지지 않게).
  --     상위 조직 · 위치 · 청구처가 하나은행 쪽을 가리키고 있으면 비운다.
  UPDATE vendors SET
    group_id = g_to,
    match_aliases = array_remove(match_aliases, '하나은행 장위지점'),
    parent_vendor_id   = CASE WHEN parent_vendor_id   IN (SELECT id FROM vendors WHERE group_id = g_from) THEN NULL ELSE parent_vendor_id   END,
    location_vendor_id = CASE WHEN location_vendor_id IN (SELECT id FROM vendors WHERE group_id = g_from) THEN NULL ELSE location_vendor_id END,
    billing_vendor_id  = CASE WHEN billing_vendor_id  IN (SELECT id FROM vendors WHERE group_id = g_from) THEN NULL ELSE billing_vendor_id  END
  WHERE id = v_id;

  -- (2) ERP 별칭 "하나은행 장위지점" → "우리은행 장위지점" (같은 이름의 별칭이 이미 있으면 그대로 둔다)
  UPDATE erp_vendor_aliases SET erp_name = '우리은행 장위지점', updated_at = now()
   WHERE vendor_id = v_id AND alias_type = 'customer' AND erp_name = '하나은행 장위지점'
     AND NOT EXISTS (SELECT 1 FROM erp_vendor_aliases x WHERE x.alias_type = 'customer' AND x.erp_name = '우리은행 장위지점');
  GET DIAGNOSTICS n_alias = ROW_COUNT;

  -- (3) 이 매출처로 쓴 상담일지의 업체 연결도 우리은행으로(연결 칸만 — 적어 둔 글자는 건드리지 않는다)
  UPDATE erp_consultations SET vendor_group_id = g_to WHERE vendor_id = v_id AND vendor_group_id = g_from;
  GET DIAGNOSTICS n_consult = ROW_COUNT;

  RAISE NOTICE '완료 — 매출처 1곳의 소속 업체를 우리은행으로 변경 · 별칭 이름 변경 %건 · 상담 업체 연결 %건', n_alias, n_consult;
END $$;

-- ───────── 3) 현재 상태 확인 (2026-12-16 추가 — 별칭 해제 · 새 등록 뒤) ─────────
-- 현재 상태 확인 (조회만 — 아무것도 바꾸지 않습니다)
SELECT 1 AS 순서, '매출처' AS 구분, v.name AS 이름,
       '소속 업체: ' || COALESCE(g.name, '(없음)') || ' · 유형: ' || COALESCE(v.type, '-') || ' · 상태: ' || v.status
       || ' · ' || CASE WHEN v.is_active THEN '활성' ELSE '비활성' END
       || ' · 등록: ' || to_char(v.created_at AT TIME ZONE 'Asia/Seoul', 'MM-DD HH24:MI')
       || ' · 옛 이름: ' || COALESCE(NULLIF(array_to_string(v.match_aliases, ' / '), ''), '-') AS 내용
FROM vendors v LEFT JOIN vendor_groups g ON g.id = v.group_id
WHERE v.name LIKE '%장위%' OR array_to_string(v.match_aliases, ' ') LIKE '%장위%'
UNION ALL
SELECT 2, 'ERP 별칭', a.erp_name,
       '연결: ' || COALESCE((SELECT v.name || ' [' || COALESCE((SELECT name FROM vendor_groups g WHERE g.id = v.group_id), '업체 없음') || ']' FROM vendors v WHERE v.id = a.vendor_id), '미연결')
       || ' · 주문 ' || (SELECT count(*) FROM erp_orders o WHERE o.customer_alias_id = a.id) || '건'
FROM erp_vendor_aliases a WHERE a.alias_type = 'customer' AND a.erp_name LIKE '%장위%'
UNION ALL
SELECT 3, '주문', o.order_no,
       COALESCE(o.bank_name, '-') || ' / ' || COALESCE(o.branch_name, '-') || CASE WHEN o.canceled_at IS NOT NULL THEN ' (취소)' ELSE '' END
       || ' · 주문처 연결: ' || COALESCE((SELECT v.name || ' [' || COALESCE((SELECT name FROM vendor_groups g WHERE g.id = v.group_id), '업체 없음') || ']' FROM vendors v WHERE v.id = o.vendor_id), '없음')
       || ' · 별칭: ' || COALESCE((SELECT a.erp_name FROM erp_vendor_aliases a WHERE a.id = o.customer_alias_id), '없음')
FROM erp_orders o WHERE o.branch_name LIKE '%장위%'
UNION ALL
SELECT 4, '담당자 소속', c.name || ' ' || COALESCE(c.code, ''),
       COALESCE((SELECT string_agg(v.name || ' [' || COALESCE((SELECT name FROM vendor_groups g WHERE g.id = v.group_id), '업체 없음') || ']' || CASE WHEN ca.ended_at IS NULL THEN '' ELSE ' (종료)' END, ', ')
                 FROM contact_assignments ca JOIN vendors v ON v.id = ca.vendor_id WHERE ca.contact_id = c.id), '소속 없음')
FROM contacts c WHERE c.code = 'C-212573'
UNION ALL
SELECT 5, '상담', c.consult_date::text,
       '업체: ' || COALESCE((SELECT name FROM vendor_groups g WHERE g.id = c.vendor_group_id), '-') || ' · 지점 표기: ' || COALESCE(c.branch_name, '-')
       || ' · 매출처 연결: ' || COALESCE((SELECT v.name FROM vendors v WHERE v.id = c.vendor_id), '없음')
FROM erp_consultations c WHERE c.branch_name LIKE '%장위%'
ORDER BY 1, 3;

-- ───────── 4) 수정 (2026-12-17 판, 상태 조회 결과 반영) — "우리은행 장위지점"(1곳, 하나은행 소속)의 소속 업체를 우리은행으로
--   · 같은 이름 매출처가 1곳이 아니거나 하나은행 소속이 아니면 멈추고 아무것도 바꾸지 않습니다.
--   · 주문 · 상담 · 계산서 · 통장 원본은 건드리지 않습니다(연결 정보만).
DO $$
DECLARE
  g_from uuid; g_to uuid; v_id uuid; n int; n_all int; n_a1 int; n_a2 int;
BEGIN
  SELECT id INTO g_from FROM vendor_groups WHERE name = '하나은행';
  SELECT id INTO g_to   FROM vendor_groups WHERE name = '우리은행';
  IF g_from IS NULL OR g_to IS NULL THEN
    RAISE EXCEPTION '업체 "하나은행" 또는 "우리은행"을 찾지 못했습니다 — 아무것도 바꾸지 않았습니다.';
  END IF;

  SELECT count(*) INTO n_all FROM vendors WHERE name = '우리은행 장위지점' AND status <> 'merged';
  SELECT count(*) INTO n     FROM vendors WHERE name = '우리은행 장위지점' AND status <> 'merged' AND group_id = g_from;
  IF n_all <> 1 OR n <> 1 THEN
    RAISE EXCEPTION '"우리은행 장위지점"이 전체 %곳 · 하나은행 소속 %곳입니다(둘 다 1이어야 합니다) — 아무것도 바꾸지 않았습니다.', n_all, n;
  END IF;
  SELECT id INTO v_id FROM vendors WHERE name = '우리은행 장위지점' AND status <> 'merged' AND group_id = g_from;

  -- (1) 소속 업체 → 우리은행. 옛 이름 "하나은행 장위지점" · "장위지점"은 뺀다
  --     (남겨 두면 진짜 하나은행 장위지점 등록 · 다른 은행 장위지점의 계산서 매칭이 이 매출처로 잘못 이어질 수 있다).
  --     상위 조직 · 위치 · 청구처가 하나은행 쪽을 가리키면 비운다.
  UPDATE vendors SET
    group_id = g_to,
    match_aliases = array_remove(array_remove(match_aliases, '하나은행 장위지점'), '장위지점'),
    parent_vendor_id   = CASE WHEN parent_vendor_id   IN (SELECT id FROM vendors WHERE group_id = g_from) THEN NULL ELSE parent_vendor_id   END,
    location_vendor_id = CASE WHEN location_vendor_id IN (SELECT id FROM vendors WHERE group_id = g_from) THEN NULL ELSE location_vendor_id END,
    billing_vendor_id  = CASE WHEN billing_vendor_id  IN (SELECT id FROM vendors WHERE group_id = g_from) THEN NULL ELSE billing_vendor_id  END
  WHERE id = v_id;

  -- (2) 풀어 둔 ERP 별칭 "하나은행 장위지점" → 이름을 "우리은행 장위지점"으로 바꿔 이 매출처에 다시 연결
  --     (이 별칭의 주문이 전부 이 매출처 것일 때만 · 같은 이름 별칭이 없을 때만)
  UPDATE erp_vendor_aliases a SET erp_name = '우리은행 장위지점', vendor_id = v_id, updated_at = now()
   WHERE a.alias_type = 'customer' AND a.erp_name = '하나은행 장위지점' AND a.vendor_id IS NULL
     AND NOT EXISTS (SELECT 1 FROM erp_vendor_aliases x WHERE x.alias_type = 'customer' AND x.erp_name = '우리은행 장위지점')
     AND NOT EXISTS (SELECT 1 FROM erp_orders o WHERE o.customer_alias_id = a.id AND o.vendor_id IS DISTINCT FROM v_id);
  GET DIAGNOSTICS n_a1 = ROW_COUNT;

  -- (3) 풀어 둔 ERP 별칭 "하나은행 우리은행 장위지점" → 이 매출처에 다시 연결(주문 -013 이 매출처 집계에 다시 잡히게)
  UPDATE erp_vendor_aliases a SET vendor_id = v_id, updated_at = now()
   WHERE a.alias_type = 'customer' AND a.erp_name = '하나은행 우리은행 장위지점' AND a.vendor_id IS NULL
     AND NOT EXISTS (SELECT 1 FROM erp_orders o WHERE o.customer_alias_id = a.id AND o.vendor_id IS DISTINCT FROM v_id);
  GET DIAGNOSTICS n_a2 = ROW_COUNT;

  RAISE NOTICE '완료 — 소속 업체를 우리은행으로 변경 · 별칭 이름 변경 + 연결 %건 · 별칭 다시 연결 %건', n_a1, n_a2;
END $$;

