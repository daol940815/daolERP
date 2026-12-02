-- =====================================================
-- 1001_stuck_po_cleanup.sql — 발주가 끝나지 않아 막혀 있던 주문 정리 (품목관리 트랙, 2026-12-02 사용자 승인 "막혀있는 주문은 정리하자")
-- ** 1000_order_method.sql 을 먼저 실행할 것 ** · 기록 docs/product-master-track.md (미결 13)
--
-- 대상 = 지금 '미발주'로 남은 줄: 직접 입력 주문 · 취소 아님 · 선결제 · 재고 출고 · 비용 품목 아님 · 유효 발주서에 안 담김,
--        2026-12-03 09시(한국) 전에 만든 주문만 (그 뒤 주문은 화면에서 처리)
-- 손대지 않는 것: 금액 · 수량 · 품명 등 원본. 처리 정보(주문 방법 · 완료 체크)만 쓴다.
--
-- 규칙 (앞이 이김)
--   C 비용 줄   — 품명에 배송비 · 퀵 · 탁송료 · 자수비 (품목 연결 없음)          → 이 줄만 '발주 없음'(사유: 비용 줄)
--   D 조정 줄   — 품명 '할인' 또는 '차액' 포함                                  → 이 줄만 '발주 없음'(사유: 조정 줄)
--   B 꽃 · 화분 — 매입처 꽃피는날N · 대신원예 · 싸다구플라워                       → 이 줄만 '발주서 없이 주문' + 주문 완료 체크
--   A 온라인   — 매입처 '온라인'                                               → 구매 완료 체크 (방법은 매입처 규칙으로 자동 '온라인 구매')
--   자동(데이터 변경 없음) — VIP · 매입처 다올커머스(사무실 재고)
--   그대로     — 요아럽(발주서로 보냄 — 사용자 확인) · 그 외 품목: 실제 발주서 대상
-- 품목 관리: 매입처 꽃피는날N · 대신원예 · 싸다구플라워 품목은 주문 방법 '발주서 없이 주문'으로 (앞으로의 주문)
--
-- 순서: (1) 드라이런 SELECT 실행 → 숫자 보고 → (2) 실행 UPDATE 4개 → (3) 검증 SELECT
-- =====================================================


-- ── (1) 드라이런: 규칙별 바뀔 줄 · 주문 수 ───────────────────────────
WITH linked AS (
  SELECT poi.order_item_id FROM erp_purchase_order_items poi
  JOIN erp_purchase_orders po ON po.id = poi.po_id AND po.status = 'active'
  WHERE poi.order_item_id IS NOT NULL
), stuck AS (
  SELECT i.* FROM erp_order_items i
  JOIN erp_orders o ON o.id = i.order_id AND o.source = 'direct' AND o.canceled_at IS NULL AND o.created_at < '2026-12-03 00:00+00'
  LEFT JOIN erp_products p ON p.id = i.product_id
  WHERE i.is_canceled = false AND i.is_prepayment = false AND COALESCE(i.stock_role, '') <> 'out'
    AND COALESCE(p.is_shipping, false) = false AND i.order_method IS NULL AND i.bought_at IS NULL
    AND i.id NOT IN (SELECT order_item_id FROM linked)
)
SELECT 규칙, count(*) AS 줄, count(DISTINCT order_id) AS 주문 FROM (
  SELECT order_id, CASE
    WHEN product_id IS NULL AND item_name ~ '(배송비|퀵|탁송료|자수비)' THEN 'C 비용 줄 → 발주 없음'
    WHEN item_name ~ '(^할인$|차액)' THEN 'D 조정 줄 → 발주 없음'
    WHEN btrim(purchase_vendor_name) IN ('꽃피는날N', '대신원예', '싸다구플라워') THEN 'B 꽃 · 화분 → 발주서 없이 주문 + 완료'
    WHEN btrim(purchase_vendor_name) = '온라인' THEN 'A 온라인 → 구매 완료'
    WHEN is_vip OR btrim(item_name) = 'VIP' THEN '자동: VIP'
    WHEN btrim(purchase_vendor_name) = '다올커머스' THEN '자동: 사무실 재고'
    ELSE '그대로(발주서 대상)' END AS 규칙
  FROM stuck
) t GROUP BY 1 ORDER BY 1;

-- 품목 관리 — '발주서 없이 주문'으로 바뀔 품목 수
SELECT purchase_vendor_name, count(*) AS 품목
FROM erp_products WHERE btrim(purchase_vendor_name) IN ('꽃피는날N', '대신원예', '싸다구플라워') AND order_method = 'po'
GROUP BY 1;


-- ── (2) 실행 — 드라이런 숫자 확인 후 아래 4개 문장을 실행 ───────────────
-- C 비용 줄 + D 조정 줄 → 이 줄만 '발주 없음'
WITH linked AS (
  SELECT poi.order_item_id FROM erp_purchase_order_items poi
  JOIN erp_purchase_orders po ON po.id = poi.po_id AND po.status = 'active'
  WHERE poi.order_item_id IS NOT NULL
)
UPDATE erp_order_items i SET
  order_method = 'none',
  order_method_reason = CASE WHEN i.product_id IS NULL AND i.item_name ~ '(배송비|퀵|탁송료|자수비)'
                             THEN '비용 줄 — 일괄 정리(2026-12-02)' ELSE '조정 줄 — 일괄 정리(2026-12-02)' END,
  order_method_at = now()
FROM erp_orders o
WHERE o.id = i.order_id AND o.source = 'direct' AND o.canceled_at IS NULL AND o.created_at < '2026-12-03 00:00+00'
  AND i.is_canceled = false AND i.is_prepayment = false AND COALESCE(i.stock_role, '') <> 'out'
  AND i.order_method IS NULL AND i.bought_at IS NULL
  AND NOT EXISTS (SELECT 1 FROM erp_products p WHERE p.id = i.product_id AND p.is_shipping)
  AND i.id NOT IN (SELECT order_item_id FROM linked)
  AND ((i.product_id IS NULL AND i.item_name ~ '(배송비|퀵|탁송료|자수비)') OR i.item_name ~ '(^할인$|차액)');

-- B 꽃 · 화분 → 이 줄만 '발주서 없이 주문' + 주문 완료 체크
WITH linked AS (
  SELECT poi.order_item_id FROM erp_purchase_order_items poi
  JOIN erp_purchase_orders po ON po.id = poi.po_id AND po.status = 'active'
  WHERE poi.order_item_id IS NOT NULL
)
UPDATE erp_order_items i SET
  order_method = 'direct', order_method_reason = '꽃 · 화분 전화 주문 — 일괄 정리(2026-12-02)', order_method_at = now(),
  bought_at = now(), bought_memo = '일괄 정리(2026-12-02) — 이전 주문'
FROM erp_orders o
WHERE o.id = i.order_id AND o.source = 'direct' AND o.canceled_at IS NULL AND o.created_at < '2026-12-03 00:00+00'
  AND i.is_canceled = false AND i.is_prepayment = false AND COALESCE(i.stock_role, '') <> 'out'
  AND i.order_method IS NULL AND i.bought_at IS NULL
  AND NOT EXISTS (SELECT 1 FROM erp_products p WHERE p.id = i.product_id AND p.is_shipping)
  AND i.id NOT IN (SELECT order_item_id FROM linked)
  AND btrim(i.purchase_vendor_name) IN ('꽃피는날N', '대신원예', '싸다구플라워');

-- A 온라인 → 구매 완료 체크 (주문 방법은 매입처 '온라인' 규칙으로 자동)
WITH linked AS (
  SELECT poi.order_item_id FROM erp_purchase_order_items poi
  JOIN erp_purchase_orders po ON po.id = poi.po_id AND po.status = 'active'
  WHERE poi.order_item_id IS NOT NULL
)
UPDATE erp_order_items i SET
  bought_at = now(), bought_memo = '일괄 정리(2026-12-02) — 이전 주문'
FROM erp_orders o
WHERE o.id = i.order_id AND o.source = 'direct' AND o.canceled_at IS NULL AND o.created_at < '2026-12-03 00:00+00'
  AND i.is_canceled = false AND i.is_prepayment = false AND COALESCE(i.stock_role, '') <> 'out'
  AND i.order_method IS NULL AND i.bought_at IS NULL
  AND NOT EXISTS (SELECT 1 FROM erp_products p WHERE p.id = i.product_id AND p.is_shipping)
  AND i.id NOT IN (SELECT order_item_id FROM linked)
  AND btrim(i.purchase_vendor_name) = '온라인';

-- 품목 관리: 꽃 · 화분 매입처 품목 → '발주서 없이 주문'
UPDATE erp_products SET order_method = 'direct'
WHERE btrim(purchase_vendor_name) IN ('꽃피는날N', '대신원예', '싸다구플라워') AND order_method = 'po';


-- ── (3) 검증 — 남은 '미발주' 줄 (VIP · 다올커머스는 앱이 자동으로 빼므로 여기서도 제외) ───
WITH linked AS (
  SELECT poi.order_item_id FROM erp_purchase_order_items poi
  JOIN erp_purchase_orders po ON po.id = poi.po_id AND po.status = 'active'
  WHERE poi.order_item_id IS NOT NULL
)
SELECT i.purchase_vendor_name, i.item_name, count(*) AS 줄
FROM erp_order_items i
JOIN erp_orders o ON o.id = i.order_id AND o.source = 'direct' AND o.canceled_at IS NULL
LEFT JOIN erp_products p ON p.id = i.product_id
WHERE i.is_canceled = false AND i.is_prepayment = false AND COALESCE(i.stock_role, '') <> 'out'
  AND COALESCE(p.is_shipping, false) = false
  AND COALESCE(i.order_method, p.order_method, 'po') IN ('po', 'online', 'direct')
  AND NOT (COALESCE(i.order_method, p.order_method, '') IN ('online', 'direct') AND i.bought_at IS NOT NULL)
  AND NOT (btrim(i.purchase_vendor_name) = '온라인' AND i.bought_at IS NOT NULL)
  AND NOT (i.is_vip OR btrim(i.item_name) = 'VIP')
  AND btrim(COALESCE(i.purchase_vendor_name, '')) <> '다올커머스'
  AND i.id NOT IN (SELECT order_item_id FROM linked)
GROUP BY 1, 2 ORDER BY 1, 3 DESC;
