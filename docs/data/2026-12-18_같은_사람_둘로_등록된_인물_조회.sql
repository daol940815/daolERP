-- 같은 사람이 둘로 등록됐을 가능성이 있는 인물(고객 · 거래처 담당자) 찾기 (조회만 — 아무것도 바꾸지 않습니다)
--
-- 한 줄 = 같은 사람으로 보이는 두 인물 한 쌍. 병합된 인물은 빼고, 현재 · 과거 소속을 모두 봅니다.
-- 근거(강한 것부터):
--   1 전화 같음              — 핸드폰 번호(숫자만)가 같다. 이름까지 같으면 거의 확실히 같은 사람.
--   2 이름 같음 · 개인 고객   — 이름이 같고 한쪽은 지점 담당자, 한쪽은 개인 고객(업체 '개인'). 2026-12-14에 보고한 경우.
--   3 이름 같음 · 같은 업체   — 이름이 같고 두 사람 모두 같은 업체(은행)의 지점에 소속된 적이 있다(지점 이동 때 새로 등록된 경우).
-- 이름만 같고 업체가 다른 경우(동명이인일 가능성이 큼)는 넣지 않았습니다.
--
-- 결과가 0줄이면 위 세 가지에 해당하는 쌍이 없는 것입니다.
-- 줄이 나오면: 같은 분이 맞는지 확인한 뒤 고객 화면(매출처 관리 › 고객 › 그 사람 상세)의 "동명이인 병합"으로 합칩니다.
--   합치면 주문 · 상담 · 카드 · 소속이 남기는 쪽으로 옮겨집니다. "전화_비교"가 '다름'이면 다른 사람일 수 있으니 꼭 확인하세요.
-- 시스템은 후보만 보여 줍니다 — 같은 사람인지는 사람이 판단합니다.
WITH p AS (
  SELECT c.id, c.name, c.code, c.phone,
         regexp_replace(COALESCE(c.phone, ''), '\D', '', 'g')      AS ph,
         lower(regexp_replace(c.name, '\s+', '', 'g'))            AS nm,
         c.created_at::date                                        AS created
  FROM contacts c
  WHERE c.merged_into_id IS NULL
), asg AS (
  SELECT ca.contact_id, v.id AS vendor_id, v.name AS vendor_name, v.group_id, ca.title, ca.ended_at,
         (v.individual_contact_id IS NOT NULL) AS individual
  FROM contact_assignments ca
  JOIN vendors v ON v.id = ca.vendor_id
), info AS (
  SELECT p.id,
         COALESCE(string_agg(DISTINCT a.vendor_name || COALESCE(' ' || a.title, '') || CASE WHEN a.ended_at IS NOT NULL THEN '(종료)' ELSE '' END, ', '), '(소속 없음)') AS places,
         array_remove(array_agg(DISTINCT a.group_id) FILTER (WHERE NOT a.individual), NULL) AS groups,   -- 지점 소속의 업체들
         COALESCE(bool_or(a.individual), false)      AS is_individual,                                    -- 개인 고객 매출처가 있다
         COALESCE(bool_or(NOT a.individual), false)  AS has_branch,                                       -- 지점 소속이 있다(있었다)
         COALESCE(max(oc.n), 0) AS orders
  FROM p LEFT JOIN asg a ON a.contact_id = p.id
  LEFT JOIN (SELECT contact_id, count(*) AS n FROM erp_orders WHERE contact_id IS NOT NULL GROUP BY contact_id) oc ON oc.contact_id = p.id
  GROUP BY p.id
), pairs AS (   -- 전화가 같은 쌍 + 이름이 같은 쌍(인물이 많아도 빨리 돌도록 같은 값끼리만 맞춘다)
  SELECT a.id AS a_id, b.id AS b_id FROM p a JOIN p b ON b.ph = a.ph AND a.id < b.id WHERE length(a.ph) >= 9
  UNION
  SELECT a.id, b.id FROM p a JOIN p b ON b.nm = a.nm AND a.id < b.id
)
SELECT
  CASE WHEN length(a.ph) >= 9 AND a.ph = b.ph THEN '1 전화 같음' || CASE WHEN a.nm = b.nm THEN ' · 이름 같음' ELSE ' · 이름 다름' END
       WHEN (ia.is_individual AND ib.has_branch AND NOT ib.is_individual) OR (ib.is_individual AND ia.has_branch AND NOT ia.is_individual) THEN '2 이름 같음 · 개인 고객'
       ELSE '3 이름 같음 · 같은 업체' END                                   AS 근거,
  a.name                                                                   AS 이름_1,
  COALESCE(a.code, '') || CASE WHEN a.phone IS NOT NULL THEN ' · ' || a.phone ELSE '' END AS 고객코드_전화_1,
  ia.places                                                                AS 소속_1,
  ia.orders                                                                AS 주문_1,
  b.name                                                                   AS 이름_2,
  COALESCE(b.code, '') || CASE WHEN b.phone IS NOT NULL THEN ' · ' || b.phone ELSE '' END AS 고객코드_전화_2,
  ib.places                                                                AS 소속_2,
  ib.orders                                                                AS 주문_2,
  CASE WHEN a.ph = '' AND b.ph = '' THEN '둘 다 없음' WHEN a.ph = '' OR b.ph = '' THEN '한쪽 없음' WHEN a.ph = b.ph THEN '같음' ELSE '다름' END AS 전화_비교,
  a.created AS 등록일_1, b.created AS 등록일_2
FROM pairs x
JOIN p a ON a.id = x.a_id
JOIN p b ON b.id = x.b_id
JOIN info ia ON ia.id = a.id
JOIN info ib ON ib.id = b.id
WHERE (length(a.ph) >= 9 AND a.ph = b.ph)
   OR (a.nm = b.nm AND (
         (ia.is_individual AND ib.has_branch AND NOT ib.is_individual)
      OR (ib.is_individual AND ia.has_branch AND NOT ia.is_individual)
      OR (ia.groups && ib.groups)
   ))
ORDER BY 1, a.name, a.created;
