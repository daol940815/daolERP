-- 고객 기준 엑셀에서 '다올 담당'이 빈칸인 고객 — 왜 비어 있는지 갈래별 조회 (읽기 전용, 데이터 변경 없음)
-- 2026-12-29 사용자 문의. 다올 담당 = contact_assignments.staff_employee_id (현재 배정 = ended_at IS NULL).
-- [1] 갈래별 건수  [2] 고객별 목록 — 두 덩어리를 따로 실행.

-- ── [1] 갈래별 건수 ──────────────────────────────────
WITH blank AS (
  SELECT a.id, a.contact_id, a.vendor_id, a.started_at, a.created_at
    FROM contact_assignments a JOIN vendors v ON v.id = a.vendor_id
   WHERE a.ended_at IS NULL AND a.staff_employee_id IS NULL
     AND v.type IN ('customer', 'both') AND COALESCE(v.status, 'active') <> 'merged'
), info AS (
  SELECT b.*,
    EXISTS (SELECT 1 FROM contact_review_events e WHERE e.contact_id = b.contact_id AND e.vendor_id = b.vendor_id) AS 자동생성,
    (SELECT COUNT(DISTINCT REPLACE(TRIM(d.daol_staff), ' ', '')) FROM doc_sales_snapshot d
      WHERE d.contact_id = b.contact_id AND d.vendor_id = b.vendor_id AND COALESCE(TRIM(d.daol_staff), '') <> '') AS 문서담당수,
    (SELECT COUNT(*) FROM erp_orders o WHERE o.contact_id = b.contact_id AND o.vendor_id = b.vendor_id AND o.canceled_at IS NULL) AS 주문수,
    EXISTS (SELECT 1 FROM contact_assignments x WHERE x.contact_id = b.contact_id AND x.ended_at IS NULL
             AND x.staff_employee_id IS NOT NULL AND x.id <> b.id) AS 다른소속에는있음
  FROM blank b
)
SELECT CASE
         WHEN 자동생성 THEN '1 상담일지 · 주문에 이름만 적어 자동으로 생긴 고객(확인 대기)'
         WHEN 문서담당수 > 1 THEN '2 고객관리문서에 담당이 둘 이상 적혀 보류'
         WHEN 문서담당수 = 1 THEN '3 문서에 담당은 있으나 직원 이름이 맞지 않아 보류'
         WHEN 다른소속에는있음 THEN '4 겸임 — 다른 소속에는 담당이 있음'
         ELSE '5 문서에 없던 고객(처음부터 미기입)'
       END AS 갈래,
       COUNT(*) AS 배정수, COUNT(*) FILTER (WHERE 주문수 > 0) AS 그중_주문있음
  FROM info GROUP BY 1 ORDER BY 1;

-- ── [2] 고객별 목록 (주문 많은 순) ───────────────────
SELECT c.name AS 고객, c.code AS 고객코드, v.name AS 소속, a.title AS 직함, a.created_at::date AS 배정등록일,
       (SELECT string_agg(DISTINCT e.event_type || '/' || e.source, ', ') FROM contact_review_events e
         WHERE e.contact_id = a.contact_id AND e.vendor_id = a.vendor_id) AS 자동생성경로,
       (SELECT string_agg(DISTINCT TRIM(d.daol_staff), ' · ') FROM doc_sales_snapshot d
         WHERE d.contact_id = a.contact_id AND d.vendor_id = a.vendor_id AND COALESCE(TRIM(d.daol_staff), '') <> '') AS 문서의_다올담당,
       (SELECT COUNT(*) FROM erp_orders o WHERE o.contact_id = a.contact_id AND o.vendor_id = a.vendor_id AND o.canceled_at IS NULL) AS 주문수,
       (SELECT string_agg(DISTINCT e.name, ' · ') FROM vendor_staff s JOIN employees e ON e.id = s.employee_id
         WHERE s.vendor_id = a.vendor_id AND s.ended_at IS NULL) AS 지점담당
  FROM contact_assignments a
  JOIN vendors v ON v.id = a.vendor_id
  JOIN contacts c ON c.id = a.contact_id
 WHERE a.ended_at IS NULL AND a.staff_employee_id IS NULL
   AND v.type IN ('customer', 'both') AND COALESCE(v.status, 'active') <> 'merged'
 ORDER BY 주문수 DESC, v.name, c.name;

-- ── [3] 빈칸 고객마다 채울 근거 찾기 (2026-12-29 추가 — [2] 결과 9명 확인 뒤) ─────
-- 문서에는 다른 지점 이름으로 실려 있을 수 있어(지점이 합쳐진 경우) 지점과 상관없이 그 고객의 문서 줄을 모두 보여 주고,
-- 주문이 있는 고객은 그 주문의 상담자를 보여 준다. 읽기 전용.
SELECT c.name AS 고객, c.code AS 고객코드, v.name AS 소속,
       (SELECT string_agg(DISTINCT concat_ws(' ', d.bank_name, d.branch_name) || ' → ' || COALESCE(NULLIF(TRIM(d.daol_staff), ''), '(담당 없음)'), ' / ')
          FROM doc_sales_snapshot d WHERE d.contact_id = a.contact_id) AS 문서에_실린_지점과_담당,
       (SELECT string_agg(o.order_no || ' (' || o.order_date || ') 상담자 ' || COALESCE(e.name, '비어 있음'), ' / ')
          FROM erp_orders o LEFT JOIN employees e ON e.id = o.counselor_employee_id
         WHERE o.contact_id = a.contact_id AND o.vendor_id = a.vendor_id AND o.canceled_at IS NULL) AS 주문과_상담자
  FROM contact_assignments a
  JOIN vendors v ON v.id = a.vendor_id
  JOIN contacts c ON c.id = a.contact_id
 WHERE a.ended_at IS NULL AND a.staff_employee_id IS NULL
   AND v.type IN ('customer', 'both') AND COALESCE(v.status, 'active') <> 'merged'
 ORDER BY v.name, c.name;
