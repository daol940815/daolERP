-- 담당 공백 거래처에 '2026-11-02 배정 종료'가 몰려 있는 이유 — 규모 확인 조회 (읽기 전용, 데이터 변경 없음)
-- 2026-12-29 사용자 문의. 11-02 종료 = 그날 실행한 매출처 정비(고객관리문서 11-02판 1회 이행)의 '문서에 없는 배정 종료'.
-- 화면의 담당 공백 = 매출처(customer · both, 합쳐진 것 제외) 중 현재 배정이 없는 곳(배정 이력이 있거나 직전 12개월 주문이 있는 곳).
-- [1] 11-02 종료 규모  [2] 담당 공백 거래처 구성  [3] 손봐야 할 곳 목록 — 세 덩어리를 따로 실행.

-- ── [1] 2026-11-02에 끝난 배정 — 지점이 지금 사용 중인지로 나눔 ─────────────
SELECT CASE WHEN v.is_active IS FALSE THEN '비활성 지점(정비 때 문서에 없어 숨긴 곳)' ELSE '사용 중인 지점' END AS 지점상태,
       COUNT(*) AS 끝난_배정, COUNT(DISTINCT a.contact_id) AS 고객수, COUNT(DISTINCT a.vendor_id) AS 지점수
  FROM contact_assignments a JOIN vendors v ON v.id = a.vendor_id
 WHERE a.ended_at = DATE '2026-11-02'
 GROUP BY 1 ORDER BY 1;

-- ── [2] 담당 공백 거래처 구성 — 화면 숫자가 어디서 오는지 ─────────────────
WITH gap AS (
  SELECT v.id, v.is_active,
         (SELECT MAX(a.ended_at) FROM contact_assignments a WHERE a.vendor_id = v.id) AS 마지막종료,
         (SELECT COUNT(*) FROM erp_orders o WHERE o.vendor_id = v.id AND o.canceled_at IS NULL) AS 주문수
    FROM vendors v
   WHERE v.type IN ('customer', 'both') AND COALESCE(v.status, 'active') <> 'merged'
     AND EXISTS (SELECT 1 FROM contact_assignments a WHERE a.vendor_id = v.id)
     AND NOT EXISTS (SELECT 1 FROM contact_assignments a WHERE a.vendor_id = v.id AND a.ended_at IS NULL)
)
SELECT CASE WHEN is_active IS FALSE THEN '비활성 지점' ELSE '사용 중인 지점' END AS 지점상태,
       CASE WHEN 마지막종료 = DATE '2026-11-02' THEN '11-02 정비로 종료' ELSE '그 외 날짜에 종료' END AS 종료시점,
       COUNT(*) AS 지점수, COUNT(*) FILTER (WHERE 주문수 > 0) AS 그중_주문있음
  FROM gap GROUP BY 1, 2 ORDER BY 1, 2;

-- ── [3] 손봐야 할 곳 — 11-02에 끝났는데 (가) 지금 사용 중이거나 (나) 비활성인데 그 뒤 주문이 있는 지점 ──
SELECT v.name AS 지점, CASE WHEN v.is_active IS FALSE THEN '비활성' ELSE '사용 중' END AS 상태,
       (SELECT string_agg(c.name || COALESCE(' ' || a.title, ''), ', ' ORDER BY c.name)
          FROM contact_assignments a JOIN contacts c ON c.id = a.contact_id
         WHERE a.vendor_id = v.id AND a.ended_at = DATE '2026-11-02') AS "11-02에_끝난_고객",
       (SELECT COUNT(*) FROM erp_orders o WHERE o.vendor_id = v.id AND o.canceled_at IS NULL) AS 주문수,
       (SELECT MAX(o.order_date) FROM erp_orders o WHERE o.vendor_id = v.id AND o.canceled_at IS NULL) AS 마지막주문,
       (SELECT string_agg(DISTINCT e.name, ' · ') FROM vendor_staff s JOIN employees e ON e.id = s.employee_id
         WHERE s.vendor_id = v.id AND s.ended_at IS NULL) AS 지점담당
  FROM vendors v
 WHERE v.type IN ('customer', 'both') AND COALESCE(v.status, 'active') <> 'merged'
   AND NOT EXISTS (SELECT 1 FROM contact_assignments a WHERE a.vendor_id = v.id AND a.ended_at IS NULL)
   AND (SELECT MAX(a.ended_at) FROM contact_assignments a WHERE a.vendor_id = v.id) = DATE '2026-11-02'
   AND (v.is_active IS NOT FALSE
        OR EXISTS (SELECT 1 FROM erp_orders o WHERE o.vendor_id = v.id AND o.canceled_at IS NULL))
 ORDER BY 주문수 DESC, v.name;
