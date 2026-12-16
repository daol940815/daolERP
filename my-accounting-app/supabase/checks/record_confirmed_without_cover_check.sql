-- =====================================================
-- record_confirmed_without_cover_check.sql  (읽기 전용 — DB를 바꾸지 않음, 2026-12-16)
-- 계산서 발행 기록(승인 20261123-10261123-45489414)이 '매칭 완료'인데 주문에 수금 · 계산서 연결이 없는 건 — 언제 무엇이 풀렸는지
--   1 그 기록 · 주문     2 주문의 수금 매칭 이력(연결 · 해제, 누가 · 언제 · 사유)     3 기록 이력
--   4 같은 증상 전체: 확정된 결제 기록인데 그 기록에 연결된 수금 매칭(record_id)이 하나도 없는 것(계산서 발행 · 계좌이체 · 카드)
-- =====================================================
WITH r AS (SELECT id FROM order_payment_records WHERE approval_number = '20261123-10261123-45489414' AND cancel_of IS NULL),
o AS (SELECT DISTINCT order_id FROM order_payment_record_orders WHERE record_id IN (SELECT id FROM r))
SELECT '1 기록 · 주문' AS 구분, to_char(p.created_at AT TIME ZONE 'Asia/Seoul', 'MM-DD HH24:MI') AS 시각, e.order_no AS 값1,
       p.method || ' ' || p.amount, COALESCE(p.confirmed_by_name, '') || ' ' || COALESCE(to_char(p.confirmed_at AT TIME ZONE 'Asia/Seoul', 'MM-DD HH24:MI'), '미확정'), p.id::text
FROM order_payment_records p JOIN order_payment_record_orders l ON l.record_id = p.id JOIN erp_orders e ON e.id = l.order_id WHERE p.id IN (SELECT id FROM r)
UNION ALL
SELECT '2 수금 매칭 이력', to_char(g.created_at AT TIME ZONE 'Asia/Seoul', 'MM-DD HH24:MI'), g.action || ' ' || COALESCE(g.source_type, '') || ' ' || COALESCE(g.amount::text, ''),
       COALESCE(g.origin, ''), COALESCE(g.employee_name, ''), COALESCE(g.reason_text, '')
FROM erp_payment_match_logs g WHERE g.order_id IN (SELECT order_id FROM o)
UNION ALL
SELECT '3 기록 이력', to_char(g.created_at AT TIME ZONE 'Asia/Seoul', 'MM-DD HH24:MI'), g.action, COALESCE(g.detail, ''), COALESCE(g.employee_name, ''), COALESCE(g.reason_text, '')
FROM order_payment_record_logs g WHERE g.record_id IN (SELECT id FROM r) OR g.record_id IN (SELECT id FROM order_payment_records WHERE cancel_of IN (SELECT id FROM r))
UNION ALL
SELECT '4 같은 증상(확정인데 덮는 매칭 없음)', to_char(p.confirmed_at AT TIME ZONE 'Asia/Seoul', 'MM-DD HH24:MI'), p.method || ' ' || p.amount,
       (SELECT string_agg(e.order_no, ', ') FROM order_payment_record_orders l JOIN erp_orders e ON e.id = l.order_id WHERE l.record_id = p.id),
       COALESCE(p.confirmed_by_name, ''), p.id::text
FROM order_payment_records p
WHERE p.confirmed_at IS NOT NULL AND p.cancel_of IS NULL
  AND NOT EXISTS (SELECT 1 FROM erp_payment_matches m WHERE m.record_id = p.id)
ORDER BY 1, 2;
