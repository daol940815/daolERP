-- 계산서로 생긴 것으로 보이는 매출처 · 같은 곳이 둘인 매출처 — 현황 조회 (데이터 변경 없음)
-- 2026-12-31: 매출 계산서 업로드가 홈택스 상호로 새 매출처를 자동 등록하던 것을 멈췄다(이제 미연결 → 연결 창).
-- 이 SQL은 그 전에 이미 생겨 있는 것을 찾는다. 모두 조회뿐이다. 네 덩어리를 **하나씩 골라서** 실행한다(한꺼번에 돌리면 편집기는 마지막 결과만 보여 준다).
--   [0] 요약 숫자   [1] 계산서로 생긴 것으로 보이는 매출처   [2] 이름 규칙으로 보면 같은 곳(합치기 후보)   [3] 사업자번호가 같은 매출처
-- 이름 규칙 = 앱(lib/invoice-vendor-match.ts invoiceNameKey)과 같다: 법인 표기 · 띄어쓰기 · 대소문자 무시, 업체 옛 이름은 표준 이름으로.
-- 정리는 화면에서 한다 — 같은 곳이면 매출처 상세 › 합치기, 계산서 법인이면 청구처 지정, 잘못 생긴 빈 곳이면 삭제.

-- ── [0] 요약 ─────────────────────────────────────────
WITH rules(std, alias) AS (VALUES
  ('IBK기업은행','IBK기업은행'),('IBK기업은행','기업은행'),('IBK기업은행','중소기업은행'),('IBK기업은행','IBK'),('IBK기업은행','IBK기업'),
  ('KB국민은행','KB국민은행'),('KB국민은행','국민은행'),('KB국민은행','KB국민'),
  ('NH농협은행','NH농협은행'),('NH농협은행','농협은행'),('NH농협은행','NH농협'),
  ('NH농협손해보험','NH농협손해보험'),('NH농협손해보험','농협손해보험'),
  ('하나생명','하나생명'),('하나생명','하나생명보험'),
  ('NH농협생명','NH농협생명'),('NH농협생명','농협생명'),('NH농협생명','농협생명보험')
), rk AS (SELECT lower(replace(std, ' ', '')) AS to_key, lower(replace(alias, ' ', '')) AS from_key FROM rules),
cust AS (
  SELECT v.*, lower(regexp_replace(regexp_replace(v.name, '\(주\)|㈜|주식회사|\(유\)|유한회사|\(재\)|재단법인|\(사\)|사단법인', '', 'g'), '\s', '', 'g')) AS raw
    FROM vendors v WHERE v.type IN ('customer', 'both') AND COALESCE(v.status, 'active') <> 'merged'
), keyed AS (
  SELECT c.*, COALESCE(p.to_key || substr(c.raw, length(p.from_key) + 1), c.raw) AS name_key
    FROM cust c LEFT JOIN LATERAL (SELECT r.to_key, r.from_key FROM rk r WHERE left(c.raw, length(r.from_key)) = r.from_key ORDER BY length(r.from_key) DESC LIMIT 1) p ON true
)
SELECT
  (SELECT COUNT(*) FROM keyed) AS 매출처_전체,
  (SELECT COUNT(*) FROM keyed k WHERE k.group_id IS NULL AND k.individual_contact_id IS NULL
      AND EXISTS (SELECT 1 FROM tax_invoices t WHERE t.vendor_id = k.id AND t.direction = 'sales')
      AND NOT EXISTS (SELECT 1 FROM erp_orders o WHERE o.vendor_id = k.id)
      AND NOT EXISTS (SELECT 1 FROM erp_consultations c WHERE c.vendor_id = k.id)) AS "계산서로_생긴_것으로_보임[1]",
  (SELECT COUNT(*) FROM (SELECT name_key FROM keyed WHERE name_key <> '' GROUP BY name_key HAVING COUNT(*) > 1) x) AS "같은_이름_묶음[2]",
  (SELECT COALESCE(SUM(n), 0) FROM (SELECT COUNT(*) AS n FROM keyed WHERE name_key <> '' GROUP BY name_key HAVING COUNT(*) > 1) x) AS "같은_이름_매출처수[2]",
  (SELECT COUNT(*) FROM (SELECT biz_number FROM keyed WHERE COALESCE(biz_number, '') <> '' GROUP BY biz_number HAVING COUNT(*) > 1) x) AS "같은_사업자번호_묶음[3]",
  (SELECT COUNT(*) FROM tax_invoices t WHERE t.direction = 'sales' AND t.vendor_id IS NULL) AS 거래처_미연결_매출계산서;

-- ── [1] 계산서로 생긴 것으로 보이는 매출처 ───────────────────
-- 소속 업체 없음 · 개인 고객 전용 아님 · 매출 계산서 있음 · 주문 · 상담일지 없음. '같은_이름의_다른_매출처'가 있으면 합치기 후보다.
WITH rules(std, alias) AS (VALUES
  ('IBK기업은행','IBK기업은행'),('IBK기업은행','기업은행'),('IBK기업은행','중소기업은행'),('IBK기업은행','IBK'),('IBK기업은행','IBK기업'),
  ('KB국민은행','KB국민은행'),('KB국민은행','국민은행'),('KB국민은행','KB국민'),
  ('NH농협은행','NH농협은행'),('NH농협은행','농협은행'),('NH농협은행','NH농협'),
  ('NH농협손해보험','NH농협손해보험'),('NH농협손해보험','농협손해보험'),
  ('하나생명','하나생명'),('하나생명','하나생명보험'),
  ('NH농협생명','NH농협생명'),('NH농협생명','농협생명'),('NH농협생명','농협생명보험')
), rk AS (SELECT lower(replace(std, ' ', '')) AS to_key, lower(replace(alias, ' ', '')) AS from_key FROM rules),
cust AS (
  SELECT v.*, lower(regexp_replace(regexp_replace(v.name, '\(주\)|㈜|주식회사|\(유\)|유한회사|\(재\)|재단법인|\(사\)|사단법인', '', 'g'), '\s', '', 'g')) AS raw
    FROM vendors v WHERE v.type IN ('customer', 'both') AND COALESCE(v.status, 'active') <> 'merged'
), keyed AS (
  SELECT c.*, COALESCE(p.to_key || substr(c.raw, length(p.from_key) + 1), c.raw) AS name_key
    FROM cust c LEFT JOIN LATERAL (SELECT r.to_key, r.from_key FROM rk r WHERE left(c.raw, length(r.from_key)) = r.from_key ORDER BY length(r.from_key) DESC LIMIT 1) p ON true
)
SELECT k.name AS 매출처, k.biz_number AS 사업자번호, CASE WHEN k.is_active IS FALSE THEN '비활성' ELSE '활성' END AS 활성, k.created_at::date AS 등록일,
       i.n AS 매출계산서_건수, i.total AS 매출계산서_합계, i.last_date AS 최근_발행일,
       (SELECT string_agg(e.name, ' · ') FROM vendor_staff s JOIN employees e ON e.id = s.employee_id WHERE s.vendor_id = k.id AND s.ended_at IS NULL) AS 담당직원,
       (SELECT COUNT(*) FROM contact_assignments ca WHERE ca.vendor_id = k.id AND ca.ended_at IS NULL) AS 거래처_담당자_수,
       (SELECT string_agg(o.name || CASE WHEN o.group_id IS NOT NULL THEN '' ELSE ' (업체 없음)' END, ' / ') FROM keyed o WHERE o.name_key = k.name_key AND o.id <> k.id) AS 같은_이름의_다른_매출처,
       (SELECT string_agg(o.name, ' / ') FROM keyed o WHERE COALESCE(k.biz_number, '') <> '' AND o.biz_number = k.biz_number AND o.id <> k.id) AS 같은_사업자번호의_다른_매출처
  FROM keyed k
  JOIN LATERAL (SELECT COUNT(*) AS n, COALESCE(SUM(t.total_amount), 0) AS total, MAX(t.issue_date) AS last_date FROM tax_invoices t WHERE t.vendor_id = k.id AND t.direction = 'sales') i ON i.n > 0
 WHERE k.group_id IS NULL AND k.individual_contact_id IS NULL
   AND NOT EXISTS (SELECT 1 FROM erp_orders o WHERE o.vendor_id = k.id)
   AND NOT EXISTS (SELECT 1 FROM erp_consultations c WHERE c.vendor_id = k.id)
 ORDER BY 같은_이름의_다른_매출처 NULLS LAST, 매출계산서_합계 DESC, 매출처;

-- ── [2] 이름 규칙으로 보면 같은 곳 (합치기 후보) ────────────────
-- 한 묶음 = 같은 곳으로 보이는 매출처들. 주문 · 계산서 · 담당이 많은 쪽으로 합치는 것이 보통이다.
WITH rules(std, alias) AS (VALUES
  ('IBK기업은행','IBK기업은행'),('IBK기업은행','기업은행'),('IBK기업은행','중소기업은행'),('IBK기업은행','IBK'),('IBK기업은행','IBK기업'),
  ('KB국민은행','KB국민은행'),('KB국민은행','국민은행'),('KB국민은행','KB국민'),
  ('NH농협은행','NH농협은행'),('NH농협은행','농협은행'),('NH농협은행','NH농협'),
  ('NH농협손해보험','NH농협손해보험'),('NH농협손해보험','농협손해보험'),
  ('하나생명','하나생명'),('하나생명','하나생명보험'),
  ('NH농협생명','NH농협생명'),('NH농협생명','농협생명'),('NH농협생명','농협생명보험')
), rk AS (SELECT lower(replace(std, ' ', '')) AS to_key, lower(replace(alias, ' ', '')) AS from_key FROM rules),
cust AS (
  SELECT v.*, lower(regexp_replace(regexp_replace(v.name, '\(주\)|㈜|주식회사|\(유\)|유한회사|\(재\)|재단법인|\(사\)|사단법인', '', 'g'), '\s', '', 'g')) AS raw
    FROM vendors v WHERE v.type IN ('customer', 'both') AND COALESCE(v.status, 'active') <> 'merged'
), keyed AS (
  SELECT c.*, COALESCE(p.to_key || substr(c.raw, length(p.from_key) + 1), c.raw) AS name_key
    FROM cust c LEFT JOIN LATERAL (SELECT r.to_key, r.from_key FROM rk r WHERE left(c.raw, length(r.from_key)) = r.from_key ORDER BY length(r.from_key) DESC LIMIT 1) p ON true
), dup AS (SELECT name_key FROM keyed WHERE name_key <> '' GROUP BY name_key HAVING COUNT(*) > 1)
SELECT dense_rank() OVER (ORDER BY k.name_key) AS 묶음, k.name AS 매출처, g.name AS 소속_업체, k.biz_number AS 사업자번호,
       CASE WHEN k.is_active IS FALSE THEN '비활성' ELSE '활성' END AS 활성, k.created_at::date AS 등록일,
       (SELECT COUNT(*) FROM erp_orders o WHERE o.vendor_id = k.id AND o.canceled_at IS NULL) AS 주문수,
       (SELECT COUNT(*) FROM tax_invoices t WHERE t.vendor_id = k.id AND t.direction = 'sales') AS 매출계산서_건수,
       (SELECT COUNT(*) FROM contact_assignments ca WHERE ca.vendor_id = k.id AND ca.ended_at IS NULL) AS 거래처_담당자_수,
       (SELECT string_agg(e.name, ' · ') FROM vendor_staff s JOIN employees e ON e.id = s.employee_id WHERE s.vendor_id = k.id AND s.ended_at IS NULL) AS 담당직원
  FROM keyed k JOIN dup d ON d.name_key = k.name_key
  LEFT JOIN vendor_groups g ON g.id = k.group_id
 ORDER BY 묶음, 주문수 DESC, 매출계산서_건수 DESC, k.name;

-- ── [3] 사업자번호가 같은 매출처 ─────────────────────────────
-- 같은 사업자가 둘 이상으로 등록된 것. 같은 곳이면 합치기, 본점 사업자번호를 지점들이 함께 쓰는 것이면 그대로 둔다
-- (이 경우 계산서는 이름까지 같은 곳에만 자동으로 붙고, 못 가리면 미연결로 온다).
SELECT dense_rank() OVER (ORDER BY v.biz_number) AS 묶음, v.biz_number AS 사업자번호, v.name AS 매출처, g.name AS 소속_업체,
       CASE WHEN v.is_active IS FALSE THEN '비활성' ELSE '활성' END AS 활성,
       (SELECT COUNT(*) FROM erp_orders o WHERE o.vendor_id = v.id AND o.canceled_at IS NULL) AS 주문수,
       (SELECT COUNT(*) FROM tax_invoices t WHERE t.vendor_id = v.id AND t.direction = 'sales') AS 매출계산서_건수,
       (SELECT string_agg(e.name, ' · ') FROM vendor_staff s JOIN employees e ON e.id = s.employee_id WHERE s.vendor_id = v.id AND s.ended_at IS NULL) AS 담당직원
  FROM vendors v LEFT JOIN vendor_groups g ON g.id = v.group_id
 WHERE v.type IN ('customer', 'both') AND COALESCE(v.status, 'active') <> 'merged' AND COALESCE(v.biz_number, '') <> ''
   AND v.biz_number IN (SELECT biz_number FROM vendors WHERE type IN ('customer', 'both') AND COALESCE(status, 'active') <> 'merged' AND COALESCE(biz_number, '') <> '' GROUP BY biz_number HAVING COUNT(*) > 1)
 ORDER BY 묶음, 주문수 DESC, 매출계산서_건수 DESC, v.name;
