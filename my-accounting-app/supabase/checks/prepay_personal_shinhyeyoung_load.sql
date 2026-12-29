-- =====================================================
-- prepay_personal_shinhyeyoung_load.sql  (드라이런 — 읽기 전용, DB를 바꾸지 않음, 2026-12-29)
-- 하나은행 삼성도심공항센터지점 신혜영 차장님 — 고객 개인 선결제 잔액 204,000원 소급 입력(사용자 요청 2026-12-29, 기준일 2026-10-29)
--   개인 선결제(1320) = 선결제 원장 줄의 contact_id 가 그 고객. 지점 잔액에는 들어가지 않는다.
-- 한 표로: 1 매출처 후보(이름에 삼성도심공항) — 사용 중 1곳이어야 함 / 2 고객 후보(이름 신혜영 — 소속 포함, 이 지점 소속이 1명이어야 함)
--          3 고객 별칭 / 4 이 지점의 지금 선결제 원장(지점 것 — 같은 돈이 이미 지점 잔액에 들어 있는지 확인용) / 5 이 고객의 개인 선결제 줄 / 6 이관 줄이 이미 있는지
--          7 10-29 이후 이 고객의 주문(개인 선결제로 결제한 것이 있는지 확인용)
-- =====================================================
WITH v AS (SELECT id, name, status FROM vendors WHERE name ILIKE '%삼성도심공항%'),
c AS (SELECT id, name, merged_into_id FROM contacts WHERE name = '신혜영'),
a AS (SELECT al.* FROM erp_vendor_aliases al WHERE al.alias_type = 'customer' AND al.vendor_id IN (SELECT id FROM v))
SELECT '1 매출처 후보' AS 구분, v.name AS 이름, COALESCE(v.status, '') AS 값1, v.id::text AS 값2, NULL::text AS 값3 FROM v
UNION ALL
SELECT '2 고객 후보', c.name || CASE WHEN c.merged_into_id IS NOT NULL THEN ' (병합됨)' ELSE '' END,
       COALESCE((SELECT string_agg(vv.name || ' ' || COALESCE(ca.title, '') || CASE WHEN ca.ended_at IS NULL THEN ' (현재)' ELSE ' (종료 ' || ca.ended_at::date || ')' END, ' / ')
                 FROM contact_assignments ca JOIN vendors vv ON vv.id = ca.vendor_id WHERE ca.contact_id = c.id), '소속 없음'),
       c.id::text, NULL FROM c
UNION ALL
SELECT '3 고객 별칭', a.erp_name, CASE WHEN a.merged_into_alias_id IS NULL THEN '사용' ELSE '병합됨' END, a.id::text, (SELECT name FROM v WHERE v.id = a.vendor_id) FROM a
UNION ALL
SELECT '4 지점 선결제 원장', p.entry_date::text || ' ' || p.entry_type, p.amount::text, COALESCE(p.source_key, ''), COALESCE(p.memo, '')
FROM erp_prepayments p WHERE p.direction = 'customer' AND p.contact_id IS NULL AND p.alias_id IN (SELECT id FROM a)
UNION ALL
SELECT '5 고객 개인 선결제 줄', p.entry_date::text || ' ' || p.entry_type, p.amount::text, COALESCE(p.source_key, ''), COALESCE(p.memo, '')
FROM erp_prepayments p WHERE p.contact_id IN (SELECT id FROM c)
UNION ALL
SELECT '6 이관 줄 이미 있음', p.entry_date::text, p.amount::text, p.source_key, NULL FROM erp_prepayments p WHERE p.source_key = 'legacy:personal:shinhyeyoung:open:20261029'
UNION ALL
SELECT '7 10-29 이후 이 고객 주문', o.order_no, o.order_date::text, COALESCE(o.total_amount, 0)::text,
       concat_ws(' ', o.bank_name, o.branch_name) || ' · ' || COALESCE((SELECT string_agg(i.item_name || ' ' || i.line_total, ', ') FROM erp_order_items i WHERE i.order_id = o.id AND NOT i.is_canceled), '')
FROM erp_orders o WHERE o.order_date >= '2026-10-29' AND o.canceled_at IS NULL AND o.contact_id IN (SELECT id FROM c)
ORDER BY 1, 2;
