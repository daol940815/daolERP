-- =====================================================
-- report_daily_prepay_check.sql  (보고자료 출력 트랙 — 2026-12-10 사용자 확인 요청)
-- 매출정산이 '선결제로 결제한 주문'을 빼고 있는지 확인한다. 읽기 전용(조회만) — 몇 번을 돌려도 데이터는 바뀌지 않는다.
-- 기간은 맨 위 두 날짜만 바꾸면 된다.
--
-- 매출정산의 규칙(lib/report-daily-sales.ts): 품목마다 판단한다 — 품명이 정확히 '선결제'인 품목(is_prepayment)만 뺀다.
--   같은 주문의 다른 품목은 그대로 집계된다. 결제를 선결제로 했는지(주문 상세 '선결제 사용' = erp_payment_matches.source_type 'prepay')는 보지 않는다.
-- 아래 결과에서 '집계된_금액'이 상품 금액과 같으면 정상, 0 이면 그 주문이 통째로 빠진 것.
-- =====================================================

WITH p AS (SELECT DATE '2026-12-01' AS d_from, DATE '2026-12-09' AS d_to),
ord AS (
  SELECT o.id, o.order_no, o.order_date, o.bank_name, o.branch_name, o.canceled_at
  FROM erp_orders o, p
  WHERE o.order_date BETWEEN p.d_from AND p.d_to
),
flagged AS (   -- 선결제 품목이 있거나, 선결제 사용으로 결제한 주문
  SELECT DISTINCT o.id FROM ord o
  WHERE EXISTS (SELECT 1 FROM erp_order_items i WHERE i.order_id = o.id AND (i.is_prepayment OR i.item_name = '선결제'))
     OR EXISTS (SELECT 1 FROM erp_payment_matches m WHERE m.order_id = o.id AND m.source_type = 'prepay')
)
SELECT o.order_date AS 주문일, o.order_no AS 주문번호, concat_ws(' ', o.bank_name, o.branch_name) AS 매출처,
       CASE WHEN o.canceled_at IS NOT NULL THEN '주문 취소' ELSE '' END AS 주문상태,
       (SELECT COALESCE(SUM(m.amount), 0) FROM erp_payment_matches m WHERE m.order_id = o.id AND m.source_type = 'prepay') AS 선결제_사용_결제,
       (SELECT COALESCE(SUM(i.line_total), 0) FROM erp_order_items i WHERE i.order_id = o.id AND i.is_prepayment AND NOT i.is_canceled) AS 선결제_품목_금액,
       -- 매출정산이 집계하는 금액(취소 · VIP · 선결제 품목 · 샘플 · 선매입 입고 · 상품권 제외)
       (SELECT COALESCE(SUM(i.line_total), 0) FROM erp_order_items i
         WHERE i.order_id = o.id AND o.canceled_at IS NULL
           AND NOT i.is_canceled AND NOT i.is_vip AND NOT i.is_prepayment
           AND COALESCE(i.stock_role, '') <> 'in' AND COALESCE(trim(i.order_kind), '') <> '샘플'
           AND COALESCE(i.item_name, '') NOT LIKE '%상품권%') AS 집계된_금액,
       (SELECT string_agg(i.item_name || ' ' || COALESCE(i.line_total, 0)
                || CASE WHEN i.is_prepayment THEN ' [선결제 품목]' WHEN i.is_vip THEN ' [VIP]' WHEN i.is_canceled THEN ' [취소]' ELSE '' END, ' / ' ORDER BY i.line_no)
          FROM erp_order_items i WHERE i.order_id = o.id) AS 품목
FROM ord o JOIN flagged f ON f.id = o.id
ORDER BY o.order_date, o.order_no;

-- 참고: 품명이 '선결제'가 아닌데 선결제 표시(is_prepayment)가 붙은 품목이 있는지 — 있으면 그 품목이 잘못 빠지는 것
SELECT o.order_date AS 주문일, o.order_no AS 주문번호, i.line_no AS 줄, i.item_name AS 품명, i.line_total AS 금액
FROM erp_order_items i JOIN erp_orders o ON o.id = i.order_id
WHERE i.is_prepayment AND trim(COALESCE(i.item_name, '')) <> '선결제'
ORDER BY o.order_date DESC
LIMIT 100;
