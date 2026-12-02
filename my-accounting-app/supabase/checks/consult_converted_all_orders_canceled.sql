-- =====================================================
-- 주문전환 상태인데 연결 주문이 모두 취소된 상담일지 — 2026-12-02 문의(D261119-009 주문 취소 후 상담 종결 · 삭제 불가)
-- 원인: 주문 취소(재등록 없이)는 주문만 취소하고 상담 상태('주문전환')는 그대로 둔다.
--       상담 종결 · 삭제 · 수정은 '주문전환'이면 막혀 있어 상담이 그 상태로 묶인다.
-- 조회만 한다 (데이터 변경 없음).
-- =====================================================

-- [1] 문의 건: D261119-009 와 연결된 상담
SELECT o.order_no, o.order_date, o.canceled_at, o.cancel_reason,
       c.id AS consultation_id, c.consult_date, c.status AS 상담상태, c.bank_name, c.branch_name,
       (SELECT count(*) FROM erp_orders o2 WHERE o2.consultation_id = c.id AND o2.canceled_at IS NULL) AS 유효주문수
  FROM erp_orders o
  LEFT JOIN erp_consultations c ON c.id = o.consultation_id
 WHERE o.order_no = 'D261119-009';

-- [2] 같은 처지의 상담 전체 (한 번에 보려면 이것만 실행 — SQL 편집기는 마지막 결과만 보여준다)
SELECT c.consult_date, c.bank_name, c.branch_name, c.manager_name,
       string_agg(o.order_no, ', ' ORDER BY o.order_no) AS 취소된_주문,
       max(o.canceled_at)::date AS 마지막_취소일,
       c.order_assignee_id IS NOT NULL AS 요청중
  FROM erp_consultations c
  JOIN erp_orders o ON o.consultation_id = c.id
 WHERE c.status = '주문전환' AND c.deleted_at IS NULL
 GROUP BY c.id
HAVING count(*) FILTER (WHERE o.canceled_at IS NULL) = 0
 ORDER BY c.consult_date DESC;

-- [3] 드라이런 — 되돌릴 상담 건수 (2026-12-02 사용자 승인: 주문이 모두 취소된 '주문전환' 상담 → '진행중', 주문 진행 요청은 그대로 두어 진행자 목록에 다시)
SELECT count(*) AS 되돌릴_상담,
       count(*) FILTER (WHERE order_assignee_id IS NOT NULL) AS 그중_요청중
  FROM erp_consultations c
 WHERE c.status = '주문전환' AND c.deleted_at IS NULL
   AND EXISTS (SELECT 1 FROM erp_orders o WHERE o.consultation_id = c.id)
   AND NOT EXISTS (SELECT 1 FROM erp_orders o WHERE o.consultation_id = c.id AND o.canceled_at IS NULL);

-- [4] 실행 (드라이런 확인 후 주석을 풀고 실행 — 바뀐 건수가 [3]과 같아야 한다)
-- WITH t AS (
--   UPDATE erp_consultations c SET status = '진행중', order_reminded_at = NULL
--    WHERE c.status = '주문전환' AND c.deleted_at IS NULL
--      AND EXISTS (SELECT 1 FROM erp_orders o WHERE o.consultation_id = c.id)
--      AND NOT EXISTS (SELECT 1 FROM erp_orders o WHERE o.consultation_id = c.id AND o.canceled_at IS NULL)
--   RETURNING c.id
-- )
-- SELECT count(*) AS 되돌린_상담 FROM t;
--
-- [5] 검증 — 실행 뒤 [3]을 다시 실행: 되돌릴_상담 = 0

-- [6] 되돌린 상담 목록 (2026-12-02 요청) — 실행 뒤에는 '진행중'이면서 연결 주문이 모두 취소된 상담으로 찾는다.
--     (같은 날 이후 화면에서 주문을 취소해 자동으로 되돌아간 상담도 함께 나온다)
SELECT c.consult_date                                             AS 상담일,
       coalesce(c.bank_name, '')                                  AS 업체_은행,
       coalesce(c.branch_name, '')                                AS 지점,
       coalesce(c.manager_name, '')                               AS 담당자,
       w.name                                                     AS 작성자,
       string_agg(o.order_no, ', ' ORDER BY o.order_no)           AS 취소된_주문,
       max(o.canceled_at)::date                                   AS 마지막_취소일,
       CASE WHEN c.order_assignee_id IS NOT NULL THEN '요청중' ELSE '' END AS 요청,
       coalesce(a.name, '')                                       AS 진행자,
       coalesce(r.name, '')                                       AS 요청자
  FROM erp_consultations c
  JOIN erp_orders o ON o.consultation_id = c.id
  LEFT JOIN employees w ON w.id = c.employee_id
  LEFT JOIN employees a ON a.id = c.order_assignee_id
  LEFT JOIN employees r ON r.id = c.order_requested_by
 WHERE c.status = '진행중' AND c.deleted_at IS NULL
 GROUP BY c.id, w.name, a.name, r.name
HAVING count(*) FILTER (WHERE o.canceled_at IS NULL) = 0
 ORDER BY (c.order_assignee_id IS NULL), c.consult_date DESC;
