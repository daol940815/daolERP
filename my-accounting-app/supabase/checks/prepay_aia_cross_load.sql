-- =====================================================
-- prepay_aia_cross_load.sql  (드라이런 — 읽기 전용, DB를 바꾸지 않음, 2026-12-30)
-- AIA프리미어파트너스 — 기존 ERP 선결제 내역 반영 검토(사용자 요청 2026-12-30)
--   2026-09-03 영업운영팀 김현아 차장님 입금 150,500 (기존 주문 8rZagA6)
--   2026-09-15 리쿠르팅지원팀 백승근 팀장님 사용 118,000 (JyhZXD9) · 32,500 (dD_sHf_)  ← 영업운영팀 잔액을 다른 부서가 사용
-- 확인할 것: 두 부서가 '다른 부서 잔액 사용'(1317) 대상인가 = 같은 업체(group_id) 또는 같은 청구처 가족(billing_vendor_id)
-- 한 표로: 1 매출처 후보(이름에 AIA) — 업체 · 청구처 / 2 두 부서가 연결돼 있는지 판정 / 3 고객 별칭 / 4 지금 선결제 원장(두 부서) / 5 고객 후보(김현아 · 백승근 — 소속) / 6 같은 기존 주문번호로 이미 들어간 줄
-- =====================================================
WITH v AS (
  SELECT vd.id, vd.name, vd.status, vd.group_id, vd.billing_vendor_id,
         (SELECT g.name FROM vendor_groups g WHERE g.id = vd.group_id) AS group_name,
         (SELECT b.name FROM vendors b WHERE b.id = vd.billing_vendor_id) AS billing_name
  FROM vendors vd WHERE vd.name ILIKE '%AIA%'
),
src AS (SELECT * FROM v WHERE COALESCE(status, '') <> 'merged' AND name ILIKE '%영업운영%'),
dst AS (SELECT * FROM v WHERE COALESCE(status, '') <> 'merged' AND name ILIKE '%리쿠르팅%'),
a AS (SELECT al.* FROM erp_vendor_aliases al WHERE al.alias_type = 'customer' AND al.vendor_id IN (SELECT id FROM src UNION SELECT id FROM dst))
SELECT '1 매출처 후보' AS 구분, v.name AS 이름, COALESCE(v.status, '') AS 값1,
       '업체: ' || COALESCE(v.group_name, '없음') || ' · 청구처: ' || COALESCE(v.billing_name, '자기 자신') AS 값2, v.id::text AS 값3 FROM v
UNION ALL
SELECT '2 연결 판정', '영업운영팀 ' || (SELECT count(*) FROM src) || '곳 · 리쿠르팅지원팀 ' || (SELECT count(*) FROM dst) || '곳',
       CASE WHEN (SELECT count(*) FROM src) <> 1 OR (SELECT count(*) FROM dst) <> 1 THEN '판정 불가 — 각 1곳이어야 함'
            WHEN (SELECT group_id FROM src) IS NOT NULL AND (SELECT group_id FROM src) = (SELECT group_id FROM dst) THEN '연결됨 — 같은 업체'
            WHEN COALESCE((SELECT billing_vendor_id FROM src), (SELECT id FROM src)) = COALESCE((SELECT billing_vendor_id FROM dst), (SELECT id FROM dst)) THEN '연결됨 — 같은 청구처'
            ELSE '연결 안 됨 — 업체도 청구처도 다름' END,
       NULL, NULL
UNION ALL
SELECT '3 고객 별칭', a.erp_name, CASE WHEN a.merged_into_alias_id IS NULL THEN '사용' ELSE '병합됨' END, (SELECT name FROM v WHERE v.id = a.vendor_id), a.id::text FROM a
UNION ALL
SELECT '4 지금 선결제 원장', p.entry_date::text || ' ' || p.entry_type || ' ' || p.amount, (SELECT vv.name FROM erp_vendor_aliases al JOIN vendors vv ON vv.id = al.vendor_id WHERE al.id = p.alias_id),
       COALESCE(p.kind, '') || CASE WHEN p.contact_id IS NOT NULL THEN ' · 고객 개인' ELSE '' END, COALESCE(p.memo, '')
FROM erp_prepayments p WHERE p.direction = 'customer' AND p.alias_id IN (SELECT id FROM a)
UNION ALL
SELECT '5 고객 후보', c.name || CASE WHEN c.merged_into_id IS NOT NULL THEN ' (병합됨)' ELSE '' END,
       COALESCE((SELECT string_agg(vv.name || ' ' || COALESCE(ca.title, '') || CASE WHEN ca.ended_at IS NULL THEN ' (현재)' ELSE ' (종료)' END, ' / ')
                 FROM contact_assignments ca JOIN vendors vv ON vv.id = ca.vendor_id WHERE ca.contact_id = c.id), '소속 없음'), NULL, c.id::text
FROM contacts c WHERE c.name IN ('김현아', '백승근')
  AND EXISTS (SELECT 1 FROM contact_assignments ca WHERE ca.contact_id = c.id AND ca.vendor_id IN (SELECT id FROM v))
UNION ALL
SELECT '6 이미 들어간 줄', p.entry_date::text || ' ' || p.entry_type || ' ' || p.amount, COALESCE(p.source_key, ''), COALESCE(p.legacy_order_no, ''), COALESCE(p.memo, '')
FROM erp_prepayments p WHERE p.source_key LIKE 'legacy:aia:%' OR p.legacy_order_no IN ('8rZagA6', 'JyhZXD9', 'dD_sHf_')
ORDER BY 1, 2;
