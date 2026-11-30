-- 1311_payment_record_log_orders.sql  (결제처리 트랙 — docs/payment-track.md, 시안 docs/mockups/결제기록_이력_시안.html)
-- 결제 기록 이력에 주문 칸 (2026-11-30 사용자 결정): 주문 상세 "결제 기록 이력" · 결제 확인 전체 현황 펼침에서 이력을 주문 기준으로 보여 준다.
-- 기록을 지우면 기록 ↔ 주문 연결(order_payment_record_orders)도 함께 지워져 삭제 이력이 어느 주문 것인지 알 수 없었다 → 이력에 주문 id 목록을 남긴다.
-- 지금 남아 있는 기록의 과거 이력은 아래에서 채운다. 이미 지운 기록의 이력은 주문을 알 수 없어 비워 둔다(이력 자체는 그대로).
-- 원본(주문 · 결제 기록)은 고치지 않는다. 재실행 안전.

ALTER TABLE order_payment_record_logs ADD COLUMN IF NOT EXISTS order_ids UUID[];
CREATE INDEX IF NOT EXISTS idx_oprl_order_ids ON order_payment_record_logs USING GIN (order_ids);

-- 과거 이력 채우기 — 남아 있는 기록만, 아직 비어 있는 줄만
UPDATE order_payment_record_logs l
SET order_ids = s.ids
FROM (
  SELECT record_id, array_agg(DISTINCT order_id) AS ids
  FROM order_payment_record_orders GROUP BY record_id
) s
WHERE l.record_id = s.record_id AND l.order_ids IS NULL;

COMMENT ON COLUMN order_payment_record_logs.order_ids IS '이 이력의 결제 기록이 묶은 주문들 (1311, 2026-11-30) — 기록이 지워져도 주문 기준으로 이력을 찾기 위함';

-- 검증: 칸 생김 1 · 전체 이력 수 · 주문 칸 채워진 수 · 비어 있는 수(= 이미 지운 기록의 이력)
SELECT
  (SELECT count(*) FROM information_schema.columns WHERE table_name = 'order_payment_record_logs' AND column_name = 'order_ids') AS column_created,
  (SELECT count(*) FROM order_payment_record_logs) AS logs_total,
  (SELECT count(*) FROM order_payment_record_logs WHERE order_ids IS NOT NULL) AS logs_with_orders,
  (SELECT count(*) FROM order_payment_record_logs WHERE order_ids IS NULL) AS logs_without_orders;
