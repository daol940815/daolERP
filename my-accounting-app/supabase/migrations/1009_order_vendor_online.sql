-- 1009: 주문 D261109-015 아식스 테니스화 — 비어 있던 매입처를 '온라인'으로 (품목관리 트랙, 2026-12-28 사용자 요청)
-- 당일이 지난 주문은 화면에서 직접 수정할 수 없어(취소 · 재등록만) SQL 로 매입처 칸만 채운다. 금액 · 수량 · 품명 그대로, 주문 변경 이력에 남긴다.
-- 매입처가 비어 있는 줄만 대상(이미 적힌 값은 덮어쓰지 않음). 발주서 PO261109-17 의 매입처 표기도 함께 맞춘다.

-- (1) 드라이런 — 1줄 기대
WITH target AS (
  SELECT i.id AS item_id, i.order_id, i.item_name, i.purchase_price, i.purchase_total, i.product_id, i.purchase_vendor_name,
         a.id AS alias_id, a.vendor_id
  FROM erp_orders o
  JOIN erp_order_items i ON i.order_id = o.id AND i.is_canceled IS NOT TRUE
  JOIN erp_vendor_aliases a ON a.alias_type = 'purchase' AND a.erp_name = '온라인'
  WHERE o.order_no = 'D261109-015' AND o.canceled_at IS NULL
    AND i.item_name LIKE '%아식스%' AND i.purchase_alias_id IS NULL
    AND btrim(COALESCE(i.purchase_vendor_name, '')) = ''
)
SELECT t.item_name, t.purchase_price, t.purchase_total, v.name AS linked_vendor,
       p.item_name AS product, p.purchase_vendor_name AS product_vendor,
       (SELECT string_agg(po.po_no || ' ' || po.vendor_name, ', ') FROM erp_purchase_orders po
        WHERE po.order_id = t.order_id AND po.status = 'active') AS pos
FROM target t LEFT JOIN vendors v ON v.id = t.vendor_id LEFT JOIN erp_products p ON p.id = t.product_id;

-- (2) 실행
/*
WITH target AS (
  SELECT i.id AS item_id, i.order_id, i.item_name, i.purchase_price, i.purchase_total, i.product_id, i.purchase_vendor_name,
         a.id AS alias_id, a.vendor_id
  FROM erp_orders o
  JOIN erp_order_items i ON i.order_id = o.id AND i.is_canceled IS NOT TRUE
  JOIN erp_vendor_aliases a ON a.alias_type = 'purchase' AND a.erp_name = '온라인'
  WHERE o.order_no = 'D261109-015' AND o.canceled_at IS NULL
    AND i.item_name LIKE '%아식스%' AND i.purchase_alias_id IS NULL
    AND btrim(COALESCE(i.purchase_vendor_name, '')) = ''
), item AS (
  UPDATE erp_order_items i SET purchase_vendor_name = '온라인', purchase_alias_id = t.alias_id
  FROM target t WHERE i.id = t.item_id
  RETURNING i.id
), po AS (
  UPDATE erp_purchase_orders po SET vendor_name = '온라인', purchase_alias_id = t.alias_id, vendor_id = t.vendor_id
  FROM target t WHERE po.order_id = t.order_id AND po.po_no = 'PO261109-17' AND po.purchase_alias_id IS NULL
  RETURNING po.id
)
INSERT INTO erp_order_edit_logs (order_id, employee_name, field_label, before_text, after_text)
SELECT order_id, '시스템', '매입처 (' || left(item_name, 80) || ')', '미지정', '온라인' FROM target;
*/

-- (3) 검증 — item_vendor · po_vendor 모두 온라인, edit_logs 1
/*
SELECT i.item_name, i.purchase_vendor_name AS item_vendor, i.purchase_alias_id IS NOT NULL AS linked, i.purchase_total,
       (SELECT vendor_name FROM erp_purchase_orders WHERE po_no = 'PO261109-17') AS po_vendor,
       (SELECT count(*) FROM erp_order_edit_logs l WHERE l.order_id = o.id AND l.field_label LIKE '매입처 (%' AND l.after_text = '온라인') AS edit_logs
FROM erp_orders o JOIN erp_order_items i ON i.order_id = o.id AND i.is_canceled IS NOT TRUE
WHERE o.order_no = 'D261109-015';
*/
