-- =====================================================
-- prepay_aia_life_banca_load.sql  (드라이런 — 읽기 전용, DB를 바꾸지 않음, 2026-12-31)
-- AIA생명 방카슈랑스팀 — 기존 ERP 선결제 입금 5,000원 반영 검토(사용자 요청 2026-12-31)
--   2026-09-07 박재현 차장님 입금 5,000 (기존 주문 mlwWXH5)
-- 한 표로: 1 매출처 후보(이름에 AIA생명) / 2 고객 별칭 / 3 지금 선결제 원장 / 4 고객 후보(박재현 — 소속) / 5 이미 들어간 줄 / 6 2026-10-01 이후 이 매출처 주문(선결제 사용 여부 확인용)
-- =====================================================
WITH v AS (SELECT id, name, status FROM vendors WHERE name ILIKE '%AIA생명%'),
live AS (SELECT * FROM v WHERE COALESCE(status, '') <> 'merged' AND name ILIKE '%방카%'),
a AS (SELECT al.* FROM erp_vendor_aliases al WHERE al.alias_type = 'customer' AND al.vendor_id IN (SELECT id FROM live))
SELECT '1 매출처 후보' AS 구분, v.name AS 이름, COALESCE(v.status, '') AS 값1, v.id::text AS 값2, NULL::text AS 값3 FROM v
UNION ALL
SELECT '2 고객 별칭', a.erp_name, CASE WHEN a.merged_into_alias_id IS NULL THEN '사용' ELSE '병합됨' END, a.id::text, (SELECT name FROM v WHERE v.id = a.vendor_id) FROM a
UNION ALL
SELECT '3 지금 선결제 원장', p.entry_date::text || ' ' || p.entry_type, p.amount::text,
       COALESCE(p.kind, '') || CASE WHEN p.contact_id IS NOT NULL THEN ' · 고객 개인' ELSE '' END, COALESCE(p.memo, '')
FROM erp_prepayments p WHERE p.direction = 'customer' AND p.alias_id IN (SELECT id FROM a)
UNION ALL
SELECT '4 고객 후보', c.name || CASE WHEN c.merged_into_id IS NOT NULL THEN ' (병합됨)' ELSE '' END,
       COALESCE((SELECT string_agg(vv.name || ' ' || COALESCE(ca.title, '') || CASE WHEN ca.ended_at IS NULL THEN ' (현재)' ELSE ' (종료)' END, ' / ')
                 FROM contact_assignments ca JOIN vendors vv ON vv.id = ca.vendor_id WHERE ca.contact_id = c.id), '소속 없음'), c.id::text, NULL
FROM contacts c WHERE c.name = '박재현' AND EXISTS (SELECT 1 FROM contact_assignments ca WHERE ca.contact_id = c.id AND ca.vendor_id IN (SELECT id FROM v))
UNION ALL
SELECT '5 이미 들어간 줄', p.entry_date::text || ' ' || p.entry_type || ' ' || p.amount, COALESCE(p.source_key, ''), COALESCE(p.legacy_order_no, ''), COALESCE(p.memo, '')
FROM erp_prepayments p WHERE p.source_key LIKE 'legacy:aialife:%' OR p.legacy_order_no = 'mlwWXH5'
UNION ALL
SELECT '6 10월 이후 주문', o.order_no, o.order_date::text, COALESCE(o.total_amount, 0)::text,
       (SELECT string_agg(i.item_name || ' ' || i.line_total || CASE WHEN i.is_prepayment THEN '(선결제)' ELSE '' END, ', ') FROM erp_order_items i WHERE i.order_id = o.id AND NOT i.is_canceled)
FROM erp_orders o WHERE o.order_date >= '2026-10-01' AND o.canceled_at IS NULL AND o.customer_alias_id IN (SELECT id FROM a)
ORDER BY 1, 2;
