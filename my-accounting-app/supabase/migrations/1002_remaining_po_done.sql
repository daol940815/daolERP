-- =====================================================
-- 1002_remaining_po_done.sql — 1001 정리 뒤 남은 '미발주' 줄을 시스템 밖 주문 완료로 일괄 처리 (품목관리 트랙, 2026-12-02 사용자 문의)
-- ** 남은 줄이 모두 실제로 주문이 끝난 것을 확인한 뒤에만 실행 ** — 아직 주문하지 않은 줄을 완료로 바꾸면 목록에서 사라져 빠뜨릴 수 있다.
-- 기록 docs/product-master-track.md (미결 13)
--
-- 대상 = 1001 검증 쿼리(3)에 남은 줄과 같은 조건 (2026-12-02 기준 38줄 — 요아럽 18 · 그 외 20)
--        2026-12-03 09시(한국) 전에 만든 주문만
-- 처리 = 이 줄만 '발주서 없이 주문'(시스템 밖에서 주문) + 주문 완료 체크, 사유 · 메모 남김. 원본(금액 · 수량 · 품명) · 품목 관리 주문 방법은 그대로.
-- 되돌리기 = 주문 상세 발주 칸에서 줄마다 '되돌리기'(완료 체크) · '지정 풀기'(이 줄만 지정)
--
-- 순서: (1) 드라이런 → 숫자 확인(38줄 기대) → (2) 실행 → (3) 검증(0줄 기대)
-- =====================================================


-- ── (1) 드라이런: 바뀔 줄 (매입처 · 품명별) ───────────────────────
WITH linked AS (
  SELECT poi.order_item_id FROM erp_purchase_order_items poi
  JOIN erp_purchase_orders po ON po.id = poi.po_id AND po.status = 'active'
  WHERE poi.order_item_id IS NOT NULL
), remaining AS (
  SELECT i.id, i.order_id, i.purchase_vendor_name, i.item_name
  FROM erp_order_items i
  JOIN erp_orders o ON o.id = i.order_id AND o.source = 'direct' AND o.canceled_at IS NULL AND o.created_at < '2026-12-03 00:00+00'
  LEFT JOIN erp_products p ON p.id = i.product_id
  WHERE i.is_canceled = false AND i.is_prepayment = false AND COALESCE(i.stock_role, '') <> 'out'
    AND COALESCE(p.is_shipping, false) = false
    AND i.order_method IS NULL AND i.bought_at IS NULL
    AND COALESCE(p.order_method, 'po') = 'po'
    AND btrim(COALESCE(i.purchase_vendor_name, '')) NOT IN ('온라인', '다올커머스')
    AND NOT (i.is_vip OR btrim(i.item_name) = 'VIP')
    AND i.id NOT IN (SELECT order_item_id FROM linked)
)
SELECT purchase_vendor_name, item_name, count(*) AS 줄, count(DISTINCT order_id) AS 주문
FROM remaining GROUP BY 1, 2 ORDER BY 1, 3 DESC;


-- ── (2) 실행 — 드라이런이 38줄(위 목록과 같은 줄)인지 확인한 뒤 ─────────
WITH linked AS (
  SELECT poi.order_item_id FROM erp_purchase_order_items poi
  JOIN erp_purchase_orders po ON po.id = poi.po_id AND po.status = 'active'
  WHERE poi.order_item_id IS NOT NULL
)
UPDATE erp_order_items i SET
  order_method = 'direct',
  order_method_reason = '이전 주문 일괄 정리 — 시스템 밖 발주(2026-12-02)',
  order_method_at = now(),
  bought_at = now(),
  bought_memo = '이전 주문 일괄 정리 — 시스템 밖 발주(2026-12-02)'
FROM erp_orders o
WHERE o.id = i.order_id AND o.source = 'direct' AND o.canceled_at IS NULL AND o.created_at < '2026-12-03 00:00+00'
  AND i.is_canceled = false AND i.is_prepayment = false AND COALESCE(i.stock_role, '') <> 'out'
  AND i.order_method IS NULL AND i.bought_at IS NULL
  AND NOT EXISTS (SELECT 1 FROM erp_products p WHERE p.id = i.product_id AND (p.is_shipping OR p.order_method <> 'po'))
  AND btrim(COALESCE(i.purchase_vendor_name, '')) NOT IN ('온라인', '다올커머스')
  AND NOT (i.is_vip OR btrim(i.item_name) = 'VIP')
  AND i.id NOT IN (SELECT order_item_id FROM linked);


-- ── (3) 검증: 이 조건으로 남은 줄 (0줄 기대) + 이번에 처리한 줄 수 ────────
SELECT count(*) AS 이번_처리_줄, count(DISTINCT order_id) AS 이번_처리_주문
FROM erp_order_items WHERE order_method_reason = '이전 주문 일괄 정리 — 시스템 밖 발주(2026-12-02)';

WITH linked AS (
  SELECT poi.order_item_id FROM erp_purchase_order_items poi
  JOIN erp_purchase_orders po ON po.id = poi.po_id AND po.status = 'active'
  WHERE poi.order_item_id IS NOT NULL
)
SELECT count(*) AS 남은_미발주_줄
FROM erp_order_items i
JOIN erp_orders o ON o.id = i.order_id AND o.source = 'direct' AND o.canceled_at IS NULL AND o.created_at < '2026-12-03 00:00+00'
LEFT JOIN erp_products p ON p.id = i.product_id
WHERE i.is_canceled = false AND i.is_prepayment = false AND COALESCE(i.stock_role, '') <> 'out'
  AND COALESCE(p.is_shipping, false) = false
  AND COALESCE(i.order_method, p.order_method, 'po') IN ('po', 'online', 'direct')
  AND i.bought_at IS NULL
  AND btrim(COALESCE(i.purchase_vendor_name, '')) NOT IN ('온라인', '다올커머스')
  AND NOT (i.is_vip OR btrim(i.item_name) = 'VIP')
  AND i.id NOT IN (SELECT order_item_id FROM linked);
