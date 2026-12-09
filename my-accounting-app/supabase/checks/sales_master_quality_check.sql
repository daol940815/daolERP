-- =====================================================
-- 매출처 · 담당자 데이터 점검 — 2026-12-02 (2026-11-19 목록 내려받기 검토에서 발견한 유형을 한 번에)
--
-- 대상 = 상담일지 · 주문서 목록에 나오는 것과 같은 기준:
--   매출처 = vendors 활성 · 병합 제외 · 종류 customer/both,  담당자 = 그 매출처에 현재 배정(ended_at 없음) · 병합 안 된 인물
-- 교육 자료용 데이터(이름에 '교육테스트')는 뺀다 (2026-12-02 사용자 — 교육 자료 트랙이 만든 시연 데이터).
-- 조회만 한다 (데이터 변경 없음). 고칠 것은 매출처관리 화면에서 사람이 판단해 처리(병합 · 이동 · 수정 · 배정 종료).
-- SQL 편집기는 마지막 결과만 보여준다 — 맨 아래 [요약]이 한 줄 건수, 자세한 목록은 번호 블록을 하나씩 실행.
--
--  [1] 동일인 의심 — 같은 핸드폰 번호의 다른 인물
--  [2] 한 사람이 2곳 이상 현재 소속 (이동 처리 누락 또는 실제 겸직) — 본인의 개인 고객 매출처는 세지 않음
--  [3] 번호 오류 — 핸드폰 칸에 유선 · 유선 칸에 핸드폰 · 자릿수 이상 · 지역번호 표기 오타(022-) · 임시 번호
--  [4] 사람이 아닌 담당자 — 이름이 한글 2~4자가 아님(회원일동 · 담당자 · 직함 포함 등)
--  [5] 업체 분리 의심 — 업체 이름이 다른 업체 이름으로 시작(예: '하나은행 영업2부'가 '하나은행'과 따로),
--      매출처 이름이 다른 업체 이름으로 시작하는데 그 업체 밑에 없음(예: 'KB국민은행' 밑의 '국민은행 과천종합금융센터')
--  [6] 업체 오타 의심 — 업체 이름이 다른 업체 매출처 이름 안에 들어 있음(예: '나은행 …' ⊂ '하나은행 …')
--  [7] 같은 곳 의심 지점 — 같은 업체 안에서 '지점 · 금융센터 · 센터 · 출장소' · 띄어쓰기를 빼면 같은 이름
--  [8] 다올 담당 빈칸 — 현재 배정에 다올 담당(staff_employee_id) 없음
--  [9] 자사(다올커머스) 매출처 · 자사 직원 이름의 담당자
-- =====================================================

-- [1] 동일인 의심 — 같은 핸드폰 번호(숫자만, 01x 10~11자리)를 가진 서로 다른 인물
WITH p AS (
  SELECT c.id, c.name, regexp_replace(coalesce(c.phone, ''), '\D', '', 'g') AS d
    FROM contacts c WHERE c.merged_into_id IS NULL AND c.name NOT LIKE '%교육테스트%'
)
SELECT p.d AS 핸드폰, string_agg(DISTINCT p.name, ' · ') AS 이름들, count(DISTINCT p.id) AS 인물수,
       string_agg(DISTINCT v.name, ' · ') AS 현재_소속
  FROM p
  LEFT JOIN contact_assignments ca ON ca.contact_id = p.id AND ca.ended_at IS NULL
  LEFT JOIN vendors v ON v.id = ca.vendor_id
 WHERE p.d ~ '^01[016789]\d{7,8}$'
 GROUP BY p.d
HAVING count(DISTINCT p.id) > 1
 ORDER BY 인물수 DESC, 핸드폰;

-- [2] 한 사람이 2곳 이상 현재 소속 (활성 매출처 기준)
WITH a AS (
  SELECT c.id, c.name, v.name AS vendor, ca.title, ca.started_at
    FROM contact_assignments ca
    JOIN contacts c ON c.id = ca.contact_id AND c.merged_into_id IS NULL AND c.name NOT LIKE '%교육테스트%'
    JOIN vendors v ON v.id = ca.vendor_id
   WHERE ca.ended_at IS NULL AND v.is_active = true AND v.status IS DISTINCT FROM 'merged' AND v.type IN ('customer', 'both') AND v.name NOT LIKE '%교육테스트%'
     AND v.individual_contact_id IS NULL   -- 본인의 개인 고객 매출처(115)는 소속이 아니다 — 회사 담당자이면서 개인 주문도 하는 정상 경우 (2026-12-02)
)
SELECT name AS 이름, count(*) AS 소속수,
       string_agg(vendor || coalesce(' (' || title || ')', '') || ' ' || coalesce(started_at::text, ''), ' / ' ORDER BY started_at NULLS FIRST) AS 소속_시작일
  FROM a GROUP BY id, name HAVING count(*) > 1
 ORDER BY 소속수 DESC, 이름;

-- [3] 번호 오류 (현재 활성 매출처에 소속된 담당자)
WITH b AS (
  SELECT DISTINCT c.id, c.name, c.phone, c.tel, v.name AS vendor,
         regexp_replace(coalesce(c.phone, ''), '\D', '', 'g') AS pd,
         regexp_replace(regexp_replace(coalesce(c.tel, ''), '\(.*\)', '', 'g'), '\D', '', 'g') AS td   -- 괄호 안 내선 번호 제외
    FROM contact_assignments ca
    JOIN contacts c ON c.id = ca.contact_id AND c.merged_into_id IS NULL AND c.name NOT LIKE '%교육테스트%'
    JOIN vendors v ON v.id = ca.vendor_id
   WHERE ca.ended_at IS NULL AND v.is_active = true AND v.status IS DISTINCT FROM 'merged' AND v.type IN ('customer', 'both') AND v.name NOT LIKE '%교육테스트%'
)
SELECT vendor AS 매출처, name AS 이름, phone AS 핸드폰, tel AS 유선,
       concat_ws(' · ',
         CASE WHEN pd <> '' AND pd !~ '^01' THEN '핸드폰 칸에 유선' END,
         CASE WHEN pd ~ '^01' AND length(pd) NOT IN (10, 11) THEN '핸드폰 자릿수' END,
         CASE WHEN td ~ '^01[016789]' THEN '유선 칸에 핸드폰' END,
         CASE WHEN td <> '' AND td !~ '^01' AND length(td) NOT BETWEEN 9 AND 11 THEN '유선 자릿수' END,
         CASE WHEN coalesce(tel, '') ~ '^\s*02\d-' OR coalesce(phone, '') ~ '^\s*02\d-' THEN '지역번호 표기 오타 의심(022- → 02-)' END,
         CASE WHEN pd ~ '(12345678|0000000|1111111|9999999)$' OR td ~ '(12345678|0000000|1111111|9999999)$' THEN '임시 번호 의심' END
       ) AS 문제
  FROM b
 WHERE (pd <> '' AND pd !~ '^01')
    OR (pd ~ '^01' AND length(pd) NOT IN (10, 11))
    OR td ~ '^01[016789]'
    OR (td <> '' AND td !~ '^01' AND length(td) NOT BETWEEN 9 AND 11)
    OR coalesce(tel, '') ~ '^\s*02\d-' OR coalesce(phone, '') ~ '^\s*02\d-'
    OR pd ~ '(12345678|0000000|1111111|9999999)$' OR td ~ '(12345678|0000000|1111111|9999999)$'
 ORDER BY 매출처, 이름;

-- [4] 사람이 아닌 담당자 의심 — 이름이 한글 2~4자가 아님
SELECT DISTINCT v.name AS 매출처, c.name AS 이름, ca.title AS 직함
  FROM contact_assignments ca
  JOIN contacts c ON c.id = ca.contact_id AND c.merged_into_id IS NULL AND c.name NOT LIKE '%교육테스트%'
  JOIN vendors v ON v.id = ca.vendor_id
 WHERE ca.ended_at IS NULL AND v.is_active = true AND v.status IS DISTINCT FROM 'merged' AND v.type IN ('customer', 'both') AND v.name NOT LIKE '%교육테스트%'
   AND (btrim(c.name) !~ '^[가-힣]{2,4}$' OR btrim(c.name) IN ('담당자', '고객', '회원', '미정', '총무', '대표'))
 ORDER BY 매출처, 이름;

-- 활성 매출처가 있는 업체 (아래 [5] · [6] · [7] 공용 기준)
-- [5] 업체 분리 의심 — 업체 이름이 다른 업체 이름 + 띄어쓰기로 시작
WITH g AS (
  SELECT DISTINCT vg.id, vg.name
    FROM vendor_groups vg JOIN vendors v ON v.group_id = vg.id
   WHERE vg.is_active = true AND v.is_active = true AND v.status IS DISTINCT FROM 'merged' AND v.type IN ('customer', 'both') AND v.name NOT LIKE '%교육테스트%'
)
SELECT p.name AS 본업체, c.name AS 따로_있는_업체,
       (SELECT count(*) FROM vendors v WHERE v.group_id = c.id AND v.is_active = true AND v.status IS DISTINCT FROM 'merged') AS 따로_매출처수
  FROM g p JOIN g c ON c.id <> p.id AND c.name LIKE p.name || ' %'
 ORDER BY 본업체, 따로_있는_업체;

-- [5-2] 매출처가 이름의 업체와 다른 업체 밑에 있음 — 매출처 이름이 다른 업체 이름 + 띄어쓰기로 시작하는데 지금 업체 이름으로는 시작하지 않음
WITH g AS (
  SELECT DISTINCT vg.id, vg.name
    FROM vendor_groups vg JOIN vendors v ON v.group_id = vg.id
   WHERE vg.is_active = true AND v.is_active = true AND v.status IS DISTINCT FROM 'merged' AND v.type IN ('customer', 'both') AND v.name NOT LIKE '%교육테스트%'
)
SELECT cur.name AS 지금_업체, v.name AS 매출처, string_agg(o.name, ' · ') AS 이름이_가리키는_업체
  FROM vendors v
  JOIN vendor_groups cur ON cur.id = v.group_id
  JOIN g o ON o.id <> v.group_id AND v.name LIKE o.name || ' %'
 WHERE v.is_active = true AND v.status IS DISTINCT FROM 'merged' AND v.type IN ('customer', 'both') AND v.name NOT LIKE '%교육테스트%'
   AND v.name NOT LIKE cur.name || '%'
 GROUP BY cur.name, v.name
 ORDER BY 지금_업체, 매출처;

-- [6] 업체 오타 의심 — 업체 이름이 다른 업체의 매출처 이름 안에(앞에 글자가 더 붙어) 들어 있음
WITH g AS (
  SELECT DISTINCT vg.id, vg.name
    FROM vendor_groups vg JOIN vendors v ON v.group_id = vg.id
   WHERE vg.is_active = true AND v.is_active = true AND v.status IS DISTINCT FROM 'merged' AND v.type IN ('customer', 'both') AND v.name NOT LIKE '%교육테스트%'
), v AS (
  SELECT v.id, v.name, v.group_id FROM vendors v
   WHERE v.is_active = true AND v.status IS DISTINCT FROM 'merged' AND v.type IN ('customer', 'both') AND v.name NOT LIKE '%교육테스트%'
)
SELECT g.name AS 의심_업체, string_agg(DISTINCT v.name, ' · ') AS 비슷한_다른_업체_매출처
  FROM g JOIN v ON v.group_id IS DISTINCT FROM g.id
              AND length(g.name) >= 4
              AND v.name LIKE '_%' || g.name || '%'          -- 앞에 한 글자 이상 더 붙은 이름
              AND v.name NOT LIKE g.name || '%'
 GROUP BY g.name
 ORDER BY 의심_업체;

-- [7] 같은 곳 의심 지점 — 같은 업체 안에서 '지점 · 금융센터 · 센터 · 출장소' · 띄어쓰기를 빼면 같은 이름
WITH v AS (
  SELECT v.id, v.name, v.group_id,
         regexp_replace(regexp_replace(v.name, '\s+', '', 'g'), '(금융센터|센터|지점|출장소)', '', 'g') AS k
    FROM vendors v
   WHERE v.is_active = true AND v.status IS DISTINCT FROM 'merged' AND v.type IN ('customer', 'both') AND v.name NOT LIKE '%교육테스트%' AND v.group_id IS NOT NULL
)
SELECT vg.name AS 업체, string_agg(v.name, ' · ' ORDER BY v.name) AS 같은_곳_의심, count(*) AS 매출처수
  FROM v JOIN vendor_groups vg ON vg.id = v.group_id
 GROUP BY vg.name, v.group_id, v.k
HAVING count(*) > 1
 ORDER BY 업체;

-- [8] 다올 담당 빈칸 — 현재 배정에 다올 담당 없음
SELECT v.name AS 매출처, c.name AS 담당자, ca.title AS 직함, ca.is_representative AS 대표
  FROM contact_assignments ca
  JOIN contacts c ON c.id = ca.contact_id AND c.merged_into_id IS NULL AND c.name NOT LIKE '%교육테스트%'
  JOIN vendors v ON v.id = ca.vendor_id
 WHERE ca.ended_at IS NULL AND ca.staff_employee_id IS NULL
   AND v.is_active = true AND v.status IS DISTINCT FROM 'merged' AND v.type IN ('customer', 'both') AND v.name NOT LIKE '%교육테스트%'
 ORDER BY 매출처, 담당자;

-- [9] 자사(다올커머스) 매출처 · 자사 직원과 이름이 같은 담당자
SELECT v.name AS 매출처, c.name AS 담당자, ca.title AS 직함,
       CASE WHEN v.name LIKE '%다올커머스%' THEN '자사 매출처' ELSE '' END AS 자사매출처,
       CASE WHEN EXISTS (SELECT 1 FROM employees e WHERE e.name = c.name) THEN '직원 이름과 같음' ELSE '' END AS 직원이름,
       (SELECT count(*) FROM erp_orders o WHERE o.contact_id = c.id AND o.canceled_at IS NULL) AS 유효주문수
  FROM contact_assignments ca
  JOIN contacts c ON c.id = ca.contact_id AND c.merged_into_id IS NULL AND c.name NOT LIKE '%교육테스트%'
  JOIN vendors v ON v.id = ca.vendor_id
 WHERE ca.ended_at IS NULL AND v.is_active = true AND v.status IS DISTINCT FROM 'merged' AND v.type IN ('customer', 'both') AND v.name NOT LIKE '%교육테스트%'
   AND (v.name LIKE '%다올커머스%' OR EXISTS (SELECT 1 FROM employees e WHERE e.name = c.name))
 ORDER BY 자사매출처 DESC, 매출처, 담당자;

-- [요약] 한 줄 건수 — 이것만 실행해도 규모를 본다
WITH sv AS (
  SELECT id, name, group_id FROM vendors
   WHERE is_active = true AND status IS DISTINCT FROM 'merged' AND type IN ('customer', 'both') AND name NOT LIKE '%교육테스트%'
), asg AS (
  SELECT ca.*, c.name AS cname, c.phone, c.tel
    FROM contact_assignments ca
    JOIN contacts c ON c.id = ca.contact_id AND c.merged_into_id IS NULL AND c.name NOT LIKE '%교육테스트%'
    JOIN sv ON sv.id = ca.vendor_id
   WHERE ca.ended_at IS NULL
), g AS (
  SELECT DISTINCT vg.id, vg.name FROM vendor_groups vg JOIN sv ON sv.group_id = vg.id WHERE vg.is_active = true
), ph AS (
  SELECT regexp_replace(coalesce(phone, ''), '\D', '', 'g') AS d FROM contacts WHERE merged_into_id IS NULL AND name NOT LIKE '%교육테스트%'
), nums AS (
  SELECT DISTINCT contact_id, coalesce(phone, '') AS rp, coalesce(tel, '') AS rt,
         regexp_replace(coalesce(phone, ''), '\D', '', 'g') AS pd,
         regexp_replace(regexp_replace(coalesce(tel, ''), '\(.*\)', '', 'g'), '\D', '', 'g') AS td
    FROM asg
)
SELECT
  (SELECT count(*) FROM (SELECT d FROM ph WHERE d ~ '^01[016789]\d{7,8}$' GROUP BY d HAVING count(*) > 1) x)          AS "1_같은번호_묶음",
  (SELECT count(*) FROM (SELECT asg.contact_id FROM asg JOIN vendors vv ON vv.id = asg.vendor_id AND vv.individual_contact_id IS NULL
     GROUP BY asg.contact_id HAVING count(*) > 1) x)                                                                    AS "2_두곳이상_소속",
  (SELECT count(*) FROM nums WHERE (pd <> '' AND pd !~ '^01') OR (pd ~ '^01' AND length(pd) NOT IN (10, 11))
       OR td ~ '^01[016789]' OR (td <> '' AND td !~ '^01' AND length(td) NOT BETWEEN 9 AND 11)
       OR rt ~ '^\s*02\d-' OR rp ~ '^\s*02\d-'
       OR pd ~ '(12345678|0000000|1111111|9999999)$' OR td ~ '(12345678|0000000|1111111|9999999)$')                    AS "3_번호_오류",
  (SELECT count(DISTINCT contact_id) FROM asg WHERE btrim(cname) !~ '^[가-힣]{2,4}$'
       OR btrim(cname) IN ('담당자', '고객', '회원', '미정', '총무', '대표'))                                          AS "4_사람아닌_담당자",
  (SELECT count(*) FROM g p JOIN g c ON c.id <> p.id AND c.name LIKE p.name || ' %')
   + (SELECT count(DISTINCT sv.id) FROM sv JOIN vendor_groups cur ON cur.id = sv.group_id
        JOIN g o ON o.id <> sv.group_id AND sv.name LIKE o.name || ' %' WHERE sv.name NOT LIKE cur.name || '%')            AS "5_업체_분리_의심",
  (SELECT count(DISTINCT g.id) FROM g JOIN sv ON sv.group_id IS DISTINCT FROM g.id AND length(g.name) >= 4
       AND sv.name LIKE '_%' || g.name || '%' AND sv.name NOT LIKE g.name || '%')                                       AS "6_업체_오타_의심",
  (SELECT count(*) FROM (SELECT group_id FROM sv WHERE group_id IS NOT NULL
       GROUP BY group_id, regexp_replace(regexp_replace(name, '\s+', '', 'g'), '(금융센터|센터|지점|출장소)', '', 'g')
       HAVING count(*) > 1) x)                                                                                         AS "7_같은곳_의심_묶음",
  (SELECT count(*) FROM asg WHERE staff_employee_id IS NULL)                                                           AS "8_다올담당_빈칸",
  (SELECT count(*) FROM asg JOIN sv ON sv.id = asg.vendor_id
     WHERE sv.name LIKE '%다올커머스%' OR EXISTS (SELECT 1 FROM employees e WHERE e.name = asg.cname))                  AS "9_자사_관련";
