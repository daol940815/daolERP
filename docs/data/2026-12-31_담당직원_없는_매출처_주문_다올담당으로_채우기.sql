-- 담당직원(지점 담당)이 한 명도 없는데 주문은 있는 매출처 — 주문서에 적힌 다올담당으로 채우기
-- 2026-12-31: 이제부터는 주문 · 상담 저장 때 자동으로 채워진다(lib/customer-staff.ts fillVendorStaffIfEmpty). 이 SQL은 그 전에 쌓인 건용.
-- 채울 직원 = 그 매출처의 취소 안 된 주문에 가장 많이 적힌 다올담당(같으면 가장 최근 주문의 것), 재직 중인 직원만.
-- 이미 담당직원이 한 명이라도 있는 매출처는 건드리지 않는다. 비활성 · 합쳐진 매출처 제외.
-- 자사 매출처(다올커머스)는 제외 — 2026-12-31 조회에서 주문 31건에 다올담당 8명이라 한 사람으로 정할 수 없다(앱의 자동 지정도 같은 기준).
-- [1] 조회 → 확인 → [2] 적용 → [1] 다시 실행('채울_직원'이 있는 줄 0 기대). 두 덩어리를 따로 실행.

-- ── [1] 조회 (데이터 변경 없음) ───────────────────────
WITH cand AS (
  SELECT o.vendor_id, o.counselor_employee_id AS emp, COUNT(*) AS n, MAX(o.order_date) AS last_at
    FROM erp_orders o
   WHERE o.canceled_at IS NULL AND o.vendor_id IS NOT NULL AND o.counselor_employee_id IS NOT NULL
   GROUP BY 1, 2
), pick AS (
  SELECT DISTINCT ON (c.vendor_id) c.vendor_id, c.emp, c.n, c.last_at
    FROM cand c JOIN employees e ON e.id = c.emp AND e.is_active IS NOT FALSE
   ORDER BY c.vendor_id, c.n DESC, c.last_at DESC
)
SELECT v.name AS 매출처,
       (SELECT COUNT(*) FROM erp_orders o WHERE o.vendor_id = v.id AND o.canceled_at IS NULL) AS 주문수,
       (SELECT MAX(o.order_date) FROM erp_orders o WHERE o.vendor_id = v.id AND o.canceled_at IS NULL) AS 마지막주문,
       e.name AS 채울_직원, p.n AS 그_직원_주문수,
       (SELECT string_agg(DISTINCT e2.name, ' · ') FROM cand c2 JOIN employees e2 ON e2.id = c2.emp WHERE c2.vendor_id = v.id) AS 주문에_적힌_다올담당_전체
  FROM vendors v
  LEFT JOIN pick p ON p.vendor_id = v.id
  LEFT JOIN employees e ON e.id = p.emp
 WHERE v.type IN ('customer', 'both') AND COALESCE(v.status, 'active') <> 'merged' AND v.is_active IS NOT FALSE
   AND replace(v.name, ' ', '') NOT LIKE '다올커머스%'   -- 자사 매출처 제외(주문마다 다올담당이 다름)
   AND NOT EXISTS (SELECT 1 FROM vendor_staff s WHERE s.vendor_id = v.id AND s.ended_at IS NULL)
   AND EXISTS (SELECT 1 FROM erp_orders o WHERE o.vendor_id = v.id AND o.canceled_at IS NULL)
 ORDER BY 주문수 DESC, v.name;

-- ── [2] 적용 ─────────────────────────────────────────
-- WITH cand AS (
--   SELECT o.vendor_id, o.counselor_employee_id AS emp, COUNT(*) AS n, MAX(o.order_date) AS last_at
--     FROM erp_orders o
--    WHERE o.canceled_at IS NULL AND o.vendor_id IS NOT NULL AND o.counselor_employee_id IS NOT NULL
--    GROUP BY 1, 2
-- ), pick AS (
--   SELECT DISTINCT ON (c.vendor_id) c.vendor_id, c.emp
--     FROM cand c JOIN employees e ON e.id = c.emp AND e.is_active IS NOT FALSE
--    ORDER BY c.vendor_id, c.n DESC, c.last_at DESC
-- )
-- INSERT INTO vendor_staff (vendor_id, employee_id, is_primary, started_at, memo)
-- SELECT v.id, p.emp, true, CURRENT_DATE, '주문의 다올담당으로 채움(2026-12-31 정리)'
--   FROM vendors v JOIN pick p ON p.vendor_id = v.id
--  WHERE v.type IN ('customer', 'both') AND COALESCE(v.status, 'active') <> 'merged' AND v.is_active IS NOT FALSE
--    AND replace(v.name, ' ', '') NOT LIKE '다올커머스%'
--    AND NOT EXISTS (SELECT 1 FROM vendor_staff s WHERE s.vendor_id = v.id AND s.ended_at IS NULL)
-- RETURNING (SELECT name FROM vendors WHERE id = vendor_id) AS 매출처, (SELECT name FROM employees WHERE id = employee_id) AS 지정한_직원;
