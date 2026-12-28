-- 이름과 소속 업체가 어긋난 매출처 찾기 (조회만 — 아무것도 바꾸지 않습니다)
-- 기준: 매출처 이름이 "다른 등록 업체의 이름"으로 시작하고, 자기 소속 업체 이름으로는 시작하지 않는다.
-- 여기 나오는 매출처는 매출처 관리 목록에 "업체 불일치"로 표시되는 곳과 같습니다(화면 칩으로도 볼 수 있음 — 이 SQL 은 진행 주문 · 담당자 수까지 함께 봅니다).
-- 판정 코드: my-accounting-app/lib/vendor-group-mismatch.ts (2026-12-17). 주문 · 상담 저장 차단은 이 목록을 확인한 뒤 켠다(lib/vendor-mismatch-policy.ts).
WITH g AS (
  SELECT id, name, COALESCE(is_individual, false) AS ind, lower(btrim(regexp_replace(name, '^\s*(\(주\)|㈜|주식회사)\s*', ''))) AS n FROM vendor_groups
), v AS (
  SELECT v.id, v.name, v.group_id, v.is_active, lower(btrim(regexp_replace(v.name, '^\s*(\(주\)|㈜|주식회사)\s*', ''))) AS n
  FROM vendors v
  WHERE v.status <> 'merged' AND v.type IN ('customer', 'both') AND v.group_id IS NOT NULL AND v.individual_contact_id IS NULL
)
SELECT v.name AS 매출처, own.name AS 소속_업체, f.name AS 이름이_가리키는_업체,
       CASE WHEN v.is_active THEN '활성' ELSE '비활성' END AS 상태,
       (SELECT count(*) FROM erp_orders o WHERE o.vendor_id = v.id AND o.canceled_at IS NULL) AS 진행_주문,
       (SELECT count(*) FROM contact_assignments ca WHERE ca.vendor_id = v.id AND ca.ended_at IS NULL) AS 현재_담당자
FROM v
JOIN g own ON own.id = v.group_id AND NOT own.ind   -- '개인' 업체 아래의 모임은 대상 아님
JOIN LATERAL (
  SELECT g2.name FROM g g2
  WHERE g2.id <> v.group_id AND length(g2.n) >= 2 AND (v.n = g2.n OR starts_with(v.n, g2.n || ' '))
  ORDER BY length(g2.n) DESC LIMIT 1
) f ON true
WHERE NOT starts_with(regexp_replace(v.n, '\s+', '', 'g'), regexp_replace(own.n, '\s+', '', 'g'))
ORDER BY 3, 1;
