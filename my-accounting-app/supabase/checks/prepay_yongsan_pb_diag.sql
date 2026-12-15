-- =====================================================
-- prepay_yongsan_pb_diag.sql  (읽기 전용 — DB를 바꾸지 않음, 2026-12-15)
-- 용산PB 선결제 이관이 화면에 안 보일 때 — 어디서 막혔는지 한 표로
--   1 매출처 후보(이름에 하나 · 용산 · PB) — 1개여야 함
--   2 그 매출처의 고객 별칭(병합된 별칭 포함) — 처음 실행 SQL은 별칭이 정확히 1개일 때만 넣었다(병합된 별칭이 섞이면 2개 이상 → 아무것도 안 들어감)
--   3 이관 줄(legacy:yspb:open:20260930)이 들어갔는지 · 어느 별칭에
--   4 매출처 전체 선결제 잔액(화면 계산과 같음: 매출처의 고객 별칭 전부)
-- =====================================================
WITH v AS (
  SELECT id, name, status FROM vendors
  WHERE name ILIKE '%하나%' AND name ILIKE '%용산%' AND (name ILIKE '%PB%' OR name ILIKE '%피비%')
)
SELECT '1 매출처 후보' AS 구분, v.name AS 이름, COALESCE(v.status, '') AS 값1, v.id::text AS 값2, NULL::text AS 값3 FROM v
UNION ALL
SELECT '2 고객 별칭', a.erp_name, CASE WHEN a.merged_into_alias_id IS NULL THEN '사용' ELSE '병합됨' END, a.id::text, (SELECT name FROM v WHERE v.id = a.vendor_id)
FROM erp_vendor_aliases a WHERE a.alias_type = 'customer' AND a.vendor_id IN (SELECT id FROM v)
UNION ALL
SELECT '3 이관 줄', p.entry_date::text, p.amount::text, p.alias_id::text, (SELECT erp_name FROM erp_vendor_aliases WHERE id = p.alias_id)
FROM erp_prepayments p WHERE p.source_key = 'legacy:yspb:open:20260930'
UNION ALL
SELECT '4 매출처 선결제 잔액', v.name,
  COALESCE((SELECT SUM(CASE WHEN p.entry_type = 'deposit' THEN p.amount ELSE -p.amount END) FROM erp_prepayments p JOIN erp_vendor_aliases a ON a.id = p.alias_id
    WHERE p.direction = 'customer' AND a.alias_type = 'customer' AND a.vendor_id = v.id), 0)::text,
  (SELECT count(*) FROM erp_prepayments p JOIN erp_vendor_aliases a ON a.id = p.alias_id WHERE p.direction = 'customer' AND a.vendor_id = v.id)::text || '줄', NULL
FROM v
ORDER BY 1, 2;
