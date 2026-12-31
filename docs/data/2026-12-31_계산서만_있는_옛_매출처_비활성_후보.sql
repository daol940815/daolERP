-- 계산서만 있는 옛 매출처 — 비활성 후보 조회 · 적용
-- 2026-12-31 현황 조회에서 나온 것: 계산서로 생긴 것으로 보이는 매출처 84곳 가운데 2025년 계산서뿐이고 담당직원도 없는 곳(일회성 거래로 보이는 곳).
-- 비활성 = 매출처 목록 · 주문 입력 목록에서 빠질 뿐이다. 계산서 연결 · 분개 · 이력은 그대로 남고, 매출처 상세에서 다시 활성으로 돌릴 수 있다.
-- 후보 조건(모두 만족): 매출 전용(매입 겸용 아님) · 활성 · 합쳐지지 않음 · 소속 업체 없음 · 개인 고객 전용 아님 · 매출 계산서가 있고 마지막 발행일이 2025년 이전
--                      · 주문 · 상담일지 없음 · 지금 담당직원 없음 · 지금 거래처 담당자 없음
-- 그중 **확인되지 않은 계산서(입금 미확인 · 부분 확인)가 남은 곳은 적용에서 뺀다** — 받을 돈이 남았을 수 있는 곳을 목록에서 숨기지 않기 위해서다.
-- [1] 조회 → 확인 → [2] 적용 → [1] 다시 실행('비활성 가능' 0줄 기대). 두 덩어리를 따로 실행.

-- ── [1] 조회 (데이터 변경 없음) ───────────────────────
WITH cand AS (
  SELECT v.id, v.name, v.biz_number, v.created_at::date AS reg, i.n, i.total, i.last_date, i.open_n
    FROM vendors v
    JOIN LATERAL (SELECT COUNT(*) AS n, COALESCE(SUM(t.total_amount), 0) AS total, MAX(t.issue_date) AS last_date,
                         COUNT(*) FILTER (WHERE t.payment_status <> 'matched') AS open_n
                    FROM tax_invoices t WHERE t.vendor_id = v.id AND t.direction = 'sales') i ON i.n > 0
   WHERE v.type = 'customer' AND COALESCE(v.status, 'active') <> 'merged' AND v.is_active IS NOT FALSE
     AND v.group_id IS NULL AND v.individual_contact_id IS NULL
     AND i.last_date < DATE '2026-01-01'
     AND NOT EXISTS (SELECT 1 FROM erp_orders o WHERE o.vendor_id = v.id)
     AND NOT EXISTS (SELECT 1 FROM erp_consultations c WHERE c.vendor_id = v.id)
     AND NOT EXISTS (SELECT 1 FROM vendor_staff s WHERE s.vendor_id = v.id AND s.ended_at IS NULL)
     AND NOT EXISTS (SELECT 1 FROM contact_assignments ca WHERE ca.vendor_id = v.id AND ca.ended_at IS NULL)
)
SELECT c.name AS 매출처, c.biz_number AS 사업자번호, c.reg AS 등록일, c.n AS 매출계산서_건수, c.total AS 매출계산서_합계, c.last_date AS 최근_발행일,
       c.open_n AS 미확인_계산서,
       CASE WHEN c.open_n = 0 THEN '비활성 가능' ELSE '미확인 계산서 있음 — 제외' END AS 판정
  FROM cand c
 ORDER BY (c.open_n > 0), c.total DESC, c.name;

-- ── [2] 적용 ─────────────────────────────────────────
-- WITH cand AS (
--   SELECT v.id
--     FROM vendors v
--     JOIN LATERAL (SELECT COUNT(*) AS n, MAX(t.issue_date) AS last_date, COUNT(*) FILTER (WHERE t.payment_status <> 'matched') AS open_n
--                     FROM tax_invoices t WHERE t.vendor_id = v.id AND t.direction = 'sales') i ON i.n > 0
--    WHERE v.type = 'customer' AND COALESCE(v.status, 'active') <> 'merged' AND v.is_active IS NOT FALSE
--      AND v.group_id IS NULL AND v.individual_contact_id IS NULL
--      AND i.last_date < DATE '2026-01-01' AND i.open_n = 0
--      AND NOT EXISTS (SELECT 1 FROM erp_orders o WHERE o.vendor_id = v.id)
--      AND NOT EXISTS (SELECT 1 FROM erp_consultations c WHERE c.vendor_id = v.id)
--      AND NOT EXISTS (SELECT 1 FROM vendor_staff s WHERE s.vendor_id = v.id AND s.ended_at IS NULL)
--      AND NOT EXISTS (SELECT 1 FROM contact_assignments ca WHERE ca.vendor_id = v.id AND ca.ended_at IS NULL)
-- )
-- UPDATE vendors SET is_active = false WHERE id IN (SELECT id FROM cand)
-- RETURNING name AS 비활성_처리한_매출처, biz_number AS 사업자번호;
