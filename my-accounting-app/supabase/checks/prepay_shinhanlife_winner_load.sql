-- =====================================================
-- prepay_shinhanlife_winner_load.sql  (드라이런 — 읽기 전용, DB를 바꾸지 않음, 2026-12-17)
-- 신한라이프 위너지점 — 이전 ERP에서 관리하던 선결제 잔액 101,000원 이관(사용자 요청 2026-12-17)
-- 다른 이관과 같게 기초 잔액 1줄(2026-09-30, 입금 101,000)로 넣는다.
-- 한 표로: 1 매출처 후보(이름에 신한라이프 · 위너) — 사용 중 1곳이어야 함 / 2 고객 별칭(사용 · 병합됨) / 3 지금 선결제 원장 / 4 이관 줄이 이미 있는지 / 5 10월 이후 이 매출처 주문(선결제 사용 여부 확인용)
-- =====================================================
WITH v AS (
  SELECT id, name, status FROM vendors WHERE name ILIKE '%신한라이프%' AND name ILIKE '%위너%'
),
a AS (SELECT al.* FROM erp_vendor_aliases al WHERE al.alias_type = 'customer' AND al.vendor_id IN (SELECT id FROM v))
SELECT '1 매출처 후보' AS 구분, v.name AS 이름, COALESCE(v.status, '') AS 값1, v.id::text AS 값2, NULL::text AS 값3 FROM v
UNION ALL
SELECT '2 고객 별칭', a.erp_name, CASE WHEN a.merged_into_alias_id IS NULL THEN '사용' ELSE '병합됨' END, a.id::text, (SELECT name FROM v WHERE v.id = a.vendor_id) FROM a
UNION ALL
SELECT '3 지금 선결제 원장', p.entry_date::text || ' ' || p.entry_type, p.amount::text, COALESCE(p.source_key, ''), COALESCE(p.memo, '')
FROM erp_prepayments p WHERE p.direction = 'customer' AND p.alias_id IN (SELECT id FROM a)
UNION ALL
SELECT '4 이관 줄 이미 있음', p.entry_date::text, p.amount::text, p.source_key, NULL FROM erp_prepayments p WHERE p.source_key = 'legacy:shlwinner:open:20260930'
UNION ALL
SELECT '5 10월 이후 주문', o.order_no, o.order_date::text, COALESCE(o.total_amount, 0)::text,
       (SELECT string_agg(i.item_name || ' ' || i.line_total || CASE WHEN i.is_prepayment THEN '(선결제)' ELSE '' END, ', ') FROM erp_order_items i WHERE i.order_id = o.id AND NOT i.is_canceled)
FROM erp_orders o WHERE o.order_date >= '2026-10-01' AND o.canceled_at IS NULL AND o.customer_alias_id IN (SELECT id FROM a)
ORDER BY 1, 2;
