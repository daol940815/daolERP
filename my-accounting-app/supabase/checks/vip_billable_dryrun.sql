-- =====================================================
-- vip_billable_dryrun.sql  (읽기 전용 — DB를 바꾸지 않음, 2026-12-01)
-- 사용자 요청: VIP 품목은 매출에는 안 잡히지만 미수(받을 돈)에는 잡혀야 한다 — 선결제와 같은 방식(1308).
-- 바꾸면: 청구 금액 = 순매출 + 선결제 + VIP(취소 아닌 것). 이 SQL은 바뀌기 전 · 후 미수를 주문별로 미리 보여 준다.
-- 한 줄 = VIP 품목이 있는 주문 1건(취소 주문 제외). 마지막 줄 = 합계.
-- =====================================================
WITH v AS (
  SELECT r.order_id, r.order_no, r.order_date, r.collect_status, r.net_sales, r.billable, r.outstanding, r.vip_total,
         COALESCE((SELECT SUM(m.amount) FROM erp_payment_matches m WHERE m.order_id = r.order_id), 0) AS matched
  FROM v_erp_order_receivable r
  JOIN erp_orders o ON o.id = r.order_id
  WHERE r.vip_total > 0 AND o.canceled_at IS NULL
),
calc AS (
  SELECT v.*, v.billable + v.vip_total AS billable_new,
         CASE WHEN v.collect_status = 'collected' THEN 0
              ELSE GREATEST(0, LEAST(v.outstanding + v.vip_total, v.billable + v.vip_total - GREATEST(0, v.matched))) END AS outstanding_guess
  FROM v
)
SELECT order_no AS 주문, order_date::text AS 주문일, vip_total AS VIP_금액, net_sales AS 순매출_그대로,
       billable AS 청구금액_지금, billable_new AS 청구금액_바뀐뒤, matched AS 매칭된_수금, outstanding AS 미수_지금, outstanding_guess AS 미수_바뀐뒤_추정
FROM calc
UNION ALL
SELECT '합계 ' || count(*) || '건', NULL, SUM(vip_total), SUM(net_sales), SUM(billable), SUM(billable_new), SUM(matched), SUM(outstanding), SUM(outstanding_guess)
FROM calc
ORDER BY 2 NULLS LAST, 1;
