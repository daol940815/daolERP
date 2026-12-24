-- 1007: 2026-12-03 전에 만든 일반 매입처 발주서 20장 — 수동 발송 기록 일괄 입력 (품목관리 트랙, 2026-12-24)
-- 기록 docs/product-master-track.md 미결 20. 사용자 확인: 20장 모두 실제 발주가 끝난 건.
-- 처리 = 발주서 화면 '수동 발송 기록'과 같은 값(send_method manual · sent_at · 발송 이력 1줄). 시각은 기록한 시각이고 실제 발주한 날이 아니다.
-- 대상은 발주서 번호로 고정한다 — 그 사이 보냈거나 취소된 발주서 · 취소된 주문은 건너뛴다. 12-03 이후 발주서는 손대지 않는다.
-- 되돌리기: 발송 이력 제목(subject)이 아래 문구인 발주서의 sent_at · send_method 를 NULL 로 하고 그 이력 줄을 지운다.

-- (1) 드라이런 — 20줄 기대
SELECT po.po_no, po.vendor_name, o.order_no, count(*) OVER () AS total
FROM erp_purchase_orders po
JOIN erp_orders o ON o.id = po.order_id AND o.canceled_at IS NULL
WHERE po.status = 'active' AND po.sent_at IS NULL
  AND po.po_no IN (
    'PO261123-18', 'PO261103-04', 'PO261105-01', 'PO261117-12', 'PO261124-30',
    'PO261117-15', 'PO261124-28', 'PO261109-17', 'PO261112-01', 'PO261126-18',
    'PO261102-04', 'PO261110-31', 'PO261124-29', 'PO261126-45', 'PO261102-06',
    'PO261123-10', 'PO261126-23', 'PO261111-10', 'PO261126-43', 'PO261103-08')
ORDER BY po.vendor_name, po.po_no;

-- (2) 실행
/*
WITH done AS (
  UPDATE erp_purchase_orders po
  SET send_method = 'manual', sent_at = now(), send_error = NULL
  FROM erp_orders o
  WHERE o.id = po.order_id AND o.canceled_at IS NULL
    AND po.status = 'active' AND po.sent_at IS NULL
    AND po.po_no IN (
    'PO261123-18', 'PO261103-04', 'PO261105-01', 'PO261117-12', 'PO261124-30',
    'PO261117-15', 'PO261124-28', 'PO261109-17', 'PO261112-01', 'PO261126-18',
    'PO261102-04', 'PO261110-31', 'PO261124-29', 'PO261126-45', 'PO261102-06',
    'PO261123-10', 'PO261126-23', 'PO261111-10', 'PO261126-43', 'PO261103-08')
  RETURNING po.id
)
INSERT INTO erp_po_send_logs (po_id, method, ok, subject)
SELECT id, 'manual', true, '이전 발주 일괄 정리(1007) — 시스템 밖에서 발주 완료, 2026-12-24 사용자 확인' FROM done;
*/

-- (3) 검증 — logs 20 · sent 20 기대
/*
SELECT count(*) AS logs, count(*) FILTER (WHERE po.sent_at IS NOT NULL AND po.send_method = 'manual') AS sent
FROM erp_po_send_logs l JOIN erp_purchase_orders po ON po.id = l.po_id
WHERE l.subject = '이전 발주 일괄 정리(1007) — 시스템 밖에서 발주 완료, 2026-12-24 사용자 확인';
*/
