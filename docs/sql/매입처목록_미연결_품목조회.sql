WITH RECURSIVE k AS (
  SELECT id AS start_id, id, erp_name, vendor_id, merged_into_alias_id, 0 AS d
  FROM erp_vendor_aliases WHERE alias_type = 'purchase'
  UNION ALL
  SELECT k.start_id, a.id, k.erp_name, a.vendor_id, a.merged_into_alias_id, k.d + 1
  FROM k JOIN erp_vendor_aliases a ON a.id = k.merged_into_alias_id WHERE k.d < 5
), rep AS (
  SELECT DISTINCT ON (start_id) erp_name, vendor_id FROM k ORDER BY start_id, d DESC
), names AS (
  SELECT r.erp_name AS name FROM rep r JOIN vendors v ON v.id = r.vendor_id
   WHERE v.is_active IS NOT FALSE AND v.status <> 'merged'
  UNION SELECT name FROM vendors
   WHERE type IN ('vendor', 'both') AND is_active IS NOT FALSE AND status <> 'merged' AND purchase_kind <> 'expense'
  UNION SELECT '다올커머스'
), ok AS (
  SELECT DISTINCT lower(regexp_replace(regexp_replace(name, '^\s*(\(주\)|㈜|주식회사)\s*', ''), '\s+', '', 'g')) AS key FROM names
), p AS (
  SELECT coalesce(nullif(btrim(purchase_vendor_name), ''), '(빈칸)') AS vendor FROM erp_products
  WHERE is_active AND NOT (coalesce(btrim(purchase_vendor_name), '') = '' AND (coalesce(is_shipping, false) OR coalesce(order_method, '') = 'none'))
)
SELECT p.vendor AS "매입처 이름", count(*) AS "사용 중 품목 수",
  (SELECT count(*) FROM erp_order_items i JOIN erp_orders o ON o.id = i.order_id
    WHERE btrim(coalesce(i.purchase_vendor_name, '')) = p.vendor AND o.canceled_at IS NULL AND o.order_date >= '2026-10-01') AS "10월 이후 주문 줄"
FROM p
WHERE lower(regexp_replace(regexp_replace(p.vendor, '^\s*(\(주\)|㈜|주식회사)\s*', ''), '\s+', '', 'g')) NOT IN (SELECT key FROM ok)
GROUP BY p.vendor
ORDER BY 3 DESC, 2 DESC;
