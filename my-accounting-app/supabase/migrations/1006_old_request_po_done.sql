-- 1006: 자사 메일 발송 규칙(2026-12-03) 전에 만든 구매 요청 발주서 정리 (품목관리 트랙, 2026-12-24)
-- 기록 docs/product-master-track.md 미결 20
--
-- 배경: 12-03 '발주완료 = 발송까지'로 바꾸면서, 그 전에 만들고 발송 기록이 없는 구매 요청 발주서가 '발송 전'으로 남았다.
-- 처리: 2026-12-03(한국) 전에 만든 미발송 발주서의 구매 요청 줄(온라인 구매 · 발주서 없이 주문)에 완료 체크(bought_at)만 넣는다.
--       발주서의 발송 기록은 만들지 않는다(보낸 적이 없으므로). 원본 금액 · 수량 · 품명 그대로.
-- 제외: 일반 매입처 발주서 · 12-03 이후 발주서 — (0) 목록으로 하나씩 확인.
-- ** 실제로 구매가 끝난 것을 확인한 뒤에만 실행 **
-- 되돌리기: 주문 상세 발주 칸 '되돌리기', 또는 bought_memo = '구매 요청 이전 주문 일괄 정리(1006)' 인 줄의 bought_at · bought_memo 를 NULL 로.


-- (0) 확인할 목록 — 일반 매입처(12-03 전) + 12-03 이후 전부. 데이터를 바꾸지 않는다
WITH line AS (   -- 유효 · 미발송 발주서에 담긴 살아 있는 품목 줄 (다른 발주서로 이미 보낸 줄은 제외)
  SELECT po.id AS po_id, po.po_no, po.vendor_name, po.created_at, o.order_no, i.id AS item_id, i.item_name, i.quantity, i.bought_at,
    CASE   -- lib/order-method.ts resolveMethod 와 같은 순서
      WHEN i.is_prepayment OR COALESCE(i.stock_role, '') = 'out' OR i.is_vip
        OR regexp_replace(COALESCE(i.item_name, ''), '\s', '', 'g') = 'VIP' THEN 'none'
      WHEN i.order_method IS NOT NULL THEN i.order_method
      WHEN p.is_shipping THEN 'fee'
      WHEN regexp_replace(COALESCE(i.purchase_vendor_name, ''), '\s', '', 'g') = '다올커머스' THEN 'none'
      WHEN p.order_method IS NOT NULL THEN p.order_method
      WHEN v.order_method IS NOT NULL THEN v.order_method
      WHEN regexp_replace(COALESCE(i.purchase_vendor_name, ''), '\s', '', 'g') = '온라인' OR v.purchase_kind = 'retail' THEN 'online'
      WHEN v.purchase_kind = 'expense' THEN 'none'
      ELSE 'po' END AS method
  FROM erp_purchase_orders po
  JOIN erp_orders o ON o.id = po.order_id AND o.canceled_at IS NULL
  JOIN erp_purchase_order_items pi ON pi.po_id = po.id
  JOIN erp_order_items i ON i.id = pi.order_item_id AND i.is_canceled IS NOT TRUE
  LEFT JOIN erp_products p ON p.id = i.product_id
  LEFT JOIN erp_vendor_aliases a ON a.id = i.purchase_alias_id
  LEFT JOIN vendors v ON v.id = a.vendor_id
  WHERE po.status = 'active' AND po.sent_at IS NULL
    AND NOT EXISTS (SELECT 1 FROM erp_purchase_order_items pi2 JOIN erp_purchase_orders po2 ON po2.id = pi2.po_id
                    WHERE pi2.order_item_id = i.id AND po2.status = 'active' AND po2.sent_at IS NOT NULL)
)
SELECT CASE WHEN created_at < '2026-12-03 00:00+09' THEN 'A 이전' ELSE 'B 이후' END AS grp,
       vendor_name, po_no, order_no, (created_at AT TIME ZONE 'Asia/Seoul')::date AS made,
       CASE WHEN bool_or(method IN ('po', 'fee')) THEN '발주서' ELSE '구매 요청' END AS kind,
       left(string_agg(item_name || ' x' || COALESCE(quantity, 0), ', '), 60) AS items
FROM line
WHERE method <> 'none' AND bought_at IS NULL
  AND NOT (method IN ('online', 'direct') AND bought_at IS NULL AND created_at < '2026-12-03 00:00+09')
GROUP BY 1, po_id, vendor_name, po_no, order_no, created_at
HAVING bool_or(method <> 'fee')
ORDER BY grp, vendor_name, made;


-- (1) 드라이런 — 완료로 정리할 줄 (매입처별)
WITH line AS (   -- 유효 · 미발송 발주서에 담긴 살아 있는 품목 줄 (다른 발주서로 이미 보낸 줄은 제외)
  SELECT po.id AS po_id, po.po_no, po.vendor_name, po.created_at, o.order_no, i.id AS item_id, i.item_name, i.quantity, i.bought_at,
    CASE   -- lib/order-method.ts resolveMethod 와 같은 순서
      WHEN i.is_prepayment OR COALESCE(i.stock_role, '') = 'out' OR i.is_vip
        OR regexp_replace(COALESCE(i.item_name, ''), '\s', '', 'g') = 'VIP' THEN 'none'
      WHEN i.order_method IS NOT NULL THEN i.order_method
      WHEN p.is_shipping THEN 'fee'
      WHEN regexp_replace(COALESCE(i.purchase_vendor_name, ''), '\s', '', 'g') = '다올커머스' THEN 'none'
      WHEN p.order_method IS NOT NULL THEN p.order_method
      WHEN v.order_method IS NOT NULL THEN v.order_method
      WHEN regexp_replace(COALESCE(i.purchase_vendor_name, ''), '\s', '', 'g') = '온라인' OR v.purchase_kind = 'retail' THEN 'online'
      WHEN v.purchase_kind = 'expense' THEN 'none'
      ELSE 'po' END AS method
  FROM erp_purchase_orders po
  JOIN erp_orders o ON o.id = po.order_id AND o.canceled_at IS NULL
  JOIN erp_purchase_order_items pi ON pi.po_id = po.id
  JOIN erp_order_items i ON i.id = pi.order_item_id AND i.is_canceled IS NOT TRUE
  LEFT JOIN erp_products p ON p.id = i.product_id
  LEFT JOIN erp_vendor_aliases a ON a.id = i.purchase_alias_id
  LEFT JOIN vendors v ON v.id = a.vendor_id
  WHERE po.status = 'active' AND po.sent_at IS NULL
    AND NOT EXISTS (SELECT 1 FROM erp_purchase_order_items pi2 JOIN erp_purchase_orders po2 ON po2.id = pi2.po_id
                    WHERE pi2.order_item_id = i.id AND po2.status = 'active' AND po2.sent_at IS NOT NULL)
)
SELECT vendor_name, count(DISTINCT po_id) AS pos, count(DISTINCT order_no) AS orders, count(DISTINCT item_id) AS lines,
       sum(count(DISTINCT item_id)) OVER () AS total_lines
FROM line
WHERE method IN ('online', 'direct') AND bought_at IS NULL AND created_at < '2026-12-03 00:00+09'
GROUP BY vendor_name ORDER BY lines DESC, vendor_name;


-- (2) 실행 — 드라이런 total_lines 와 같은 수가 바뀌어야 한다
/*
WITH line AS (   -- 유효 · 미발송 발주서에 담긴 살아 있는 품목 줄 (다른 발주서로 이미 보낸 줄은 제외)
  SELECT po.id AS po_id, po.po_no, po.vendor_name, po.created_at, o.order_no, i.id AS item_id, i.item_name, i.quantity, i.bought_at,
    CASE   -- lib/order-method.ts resolveMethod 와 같은 순서
      WHEN i.is_prepayment OR COALESCE(i.stock_role, '') = 'out' OR i.is_vip
        OR regexp_replace(COALESCE(i.item_name, ''), '\s', '', 'g') = 'VIP' THEN 'none'
      WHEN i.order_method IS NOT NULL THEN i.order_method
      WHEN p.is_shipping THEN 'fee'
      WHEN regexp_replace(COALESCE(i.purchase_vendor_name, ''), '\s', '', 'g') = '다올커머스' THEN 'none'
      WHEN p.order_method IS NOT NULL THEN p.order_method
      WHEN v.order_method IS NOT NULL THEN v.order_method
      WHEN regexp_replace(COALESCE(i.purchase_vendor_name, ''), '\s', '', 'g') = '온라인' OR v.purchase_kind = 'retail' THEN 'online'
      WHEN v.purchase_kind = 'expense' THEN 'none'
      ELSE 'po' END AS method
  FROM erp_purchase_orders po
  JOIN erp_orders o ON o.id = po.order_id AND o.canceled_at IS NULL
  JOIN erp_purchase_order_items pi ON pi.po_id = po.id
  JOIN erp_order_items i ON i.id = pi.order_item_id AND i.is_canceled IS NOT TRUE
  LEFT JOIN erp_products p ON p.id = i.product_id
  LEFT JOIN erp_vendor_aliases a ON a.id = i.purchase_alias_id
  LEFT JOIN vendors v ON v.id = a.vendor_id
  WHERE po.status = 'active' AND po.sent_at IS NULL
    AND NOT EXISTS (SELECT 1 FROM erp_purchase_order_items pi2 JOIN erp_purchase_orders po2 ON po2.id = pi2.po_id
                    WHERE pi2.order_item_id = i.id AND po2.status = 'active' AND po2.sent_at IS NOT NULL)
)
UPDATE erp_order_items SET bought_at = now(), bought_memo = '구매 요청 이전 주문 일괄 정리(1006)'
WHERE bought_at IS NULL AND id IN (
  SELECT item_id FROM line
  WHERE method IN ('online', 'direct') AND bought_at IS NULL AND created_at < '2026-12-03 00:00+09');
*/


-- (3) 검증 — 드라이런 total_lines 와 같아야 하고, 드라이런을 다시 돌리면 0행이어야 한다
-- SELECT count(*) AS cleaned FROM erp_order_items WHERE bought_memo = '구매 요청 이전 주문 일괄 정리(1006)';
