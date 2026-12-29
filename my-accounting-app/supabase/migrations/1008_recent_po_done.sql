-- 1008: 12-03 이후 미발송 발주서 23장 정리 (품목관리 트랙, 2026-12-28)
-- 기록 docs/product-master-track.md 미결 20. 사용자 확인: 23장 모두 구매 · 발주가 끝난 건(화환 2건 배송 완료 포함).
-- 처리: 구매 요청 18장 = 품목 줄 완료 체크(1006과 같음, 자사 메일을 보낸 것은 아니므로 발송 기록은 만들지 않는다)
--       일반 발주서 5장 = 수동 발송 기록(1007과 같음)
-- 발주서 번호로 고정 — 그 사이 보냈거나 취소된 것은 건너뛴다.
-- 되돌리기: bought_memo 가 아래 문구인 줄의 bought_at · bought_memo 를 NULL 로 / 발송 이력 subject 가 아래 문구인 발주서의 sent_at · send_method 를 NULL 로 하고 그 이력 줄 삭제.

-- (1) 드라이런 — 구매 요청 18 · 발주서 5 기대(24일 이후 화면에서 처리한 것이 있으면 그만큼 적다)
WITH list(po_no, kind) AS (VALUES
    ('PO261222-06', '구매 요청'), ('PO261223-09', '구매 요청'), ('PO261203-21', '구매 요청'), ('PO261204-21', '구매 요청'),
    ('PO261221-18', '구매 요청'), ('PO261204-17', '구매 요청'), ('PO261207-03', '구매 요청'), ('PO261207-24', '구매 요청'),
    ('PO261209-09', '구매 요청'), ('PO261221-30', '구매 요청'), ('PO261221-22', '구매 요청'), ('PO261203-10', '구매 요청'),
    ('PO261208-24', '구매 요청'), ('PO261210-28', '구매 요청'), ('PO261216-24', '구매 요청'), ('PO261216-23', '구매 요청'),
    ('PO261217-15', '구매 요청'), ('PO261222-11', '구매 요청'), ('PO261208-11', '발주서'), ('PO261214-10', '발주서'),
    ('PO261215-07', '발주서'), ('PO261203-18', '발주서'), ('PO261217-16', '발주서')
), target AS (
  SELECT po.id, po.po_no, po.vendor_name, o.order_no, l.kind
  FROM list l
  JOIN erp_purchase_orders po ON po.po_no = l.po_no AND po.status = 'active' AND po.sent_at IS NULL
  JOIN erp_orders o ON o.id = po.order_id AND o.canceled_at IS NULL
), item AS (
  SELECT DISTINCT i.id, t.id AS po_id
  FROM target t
  JOIN erp_purchase_order_items pi ON pi.po_id = t.id
  JOIN erp_order_items i ON i.id = pi.order_item_id
  WHERE t.kind = '구매 요청' AND i.is_canceled IS NOT TRUE AND i.is_prepayment IS NOT TRUE AND i.bought_at IS NULL
)
SELECT kind, count(*) AS pos, (SELECT count(*) FROM item WHERE po_id IN (SELECT id FROM target t2 WHERE t2.kind = t.kind)) AS lines,
       string_agg(po_no, ', ' ORDER BY po_no) AS po_list
FROM target t GROUP BY kind ORDER BY kind;

-- (2) 실행
/*
WITH list(po_no, kind) AS (VALUES
    ('PO261222-06', '구매 요청'), ('PO261223-09', '구매 요청'), ('PO261203-21', '구매 요청'), ('PO261204-21', '구매 요청'),
    ('PO261221-18', '구매 요청'), ('PO261204-17', '구매 요청'), ('PO261207-03', '구매 요청'), ('PO261207-24', '구매 요청'),
    ('PO261209-09', '구매 요청'), ('PO261221-30', '구매 요청'), ('PO261221-22', '구매 요청'), ('PO261203-10', '구매 요청'),
    ('PO261208-24', '구매 요청'), ('PO261210-28', '구매 요청'), ('PO261216-24', '구매 요청'), ('PO261216-23', '구매 요청'),
    ('PO261217-15', '구매 요청'), ('PO261222-11', '구매 요청'), ('PO261208-11', '발주서'), ('PO261214-10', '발주서'),
    ('PO261215-07', '발주서'), ('PO261203-18', '발주서'), ('PO261217-16', '발주서')
), target AS (
  SELECT po.id, po.po_no, po.vendor_name, o.order_no, l.kind
  FROM list l
  JOIN erp_purchase_orders po ON po.po_no = l.po_no AND po.status = 'active' AND po.sent_at IS NULL
  JOIN erp_orders o ON o.id = po.order_id AND o.canceled_at IS NULL
), item AS (
  SELECT DISTINCT i.id, t.id AS po_id
  FROM target t
  JOIN erp_purchase_order_items pi ON pi.po_id = t.id
  JOIN erp_order_items i ON i.id = pi.order_item_id
  WHERE t.kind = '구매 요청' AND i.is_canceled IS NOT TRUE AND i.is_prepayment IS NOT TRUE AND i.bought_at IS NULL
), bought AS (
  UPDATE erp_order_items SET bought_at = now(), bought_memo = '미발송 발주서 일괄 정리(1008) — 구매 · 발주 완료, 2026-12-28 사용자 확인'
  WHERE id IN (SELECT id FROM item)
  RETURNING id
), sent AS (
  UPDATE erp_purchase_orders SET send_method = 'manual', sent_at = now(), send_error = NULL
  WHERE id IN (SELECT id FROM target WHERE kind = '발주서')
  RETURNING id
)
INSERT INTO erp_po_send_logs (po_id, method, ok, subject)
SELECT id, 'manual', true, '미발송 발주서 일괄 정리(1008) — 구매 · 발주 완료, 2026-12-28 사용자 확인' FROM sent;
*/

-- (3) 검증 — bought_lines = 드라이런 구매 요청 lines, sent_pos = 드라이런 발주서 pos
/*
SELECT (SELECT count(*) FROM erp_order_items WHERE bought_memo = '미발송 발주서 일괄 정리(1008) — 구매 · 발주 완료, 2026-12-28 사용자 확인') AS bought_lines,
       (SELECT count(*) FROM erp_po_send_logs WHERE subject = '미발송 발주서 일괄 정리(1008) — 구매 · 발주 완료, 2026-12-28 사용자 확인') AS sent_pos,
       (SELECT count(*) FROM erp_po_send_logs WHERE subject LIKE '이전 발주 일괄 정리(1007)%') AS sent_1007;
*/
