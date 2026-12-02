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
