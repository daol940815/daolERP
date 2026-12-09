-- =====================================================
-- 1313_source_settlement_partial.sql  (결제처리 트랙 — docs/payment-track.md)
-- 이전 처리분 "일부" — 카드 한 건 중 남는 금액만 이전 처리분으로 표시  (2026-12-04 사용자 승인, 시안 docs/mockups/카드금액큼_확정_시안.html)
--
-- 쓰는 곳: 결제 확인 › 매칭 대기에서 카드 금액이 기록보다 큰 후보("금액 큼")를 확정할 때 "신규 ERP 이전 주문분"을 고르면
--   기록 금액만큼 주문 수금으로 확정하고, 남는 금액을 이 표에 partial = true 로 남긴다.
-- 일부 표시는 원본을 후보에서 통째로 빼지 않고 amount 만큼만 쓴 금액으로 센다(전체 표시 partial = false 는 종전대로 통째로 뺀다).
-- record_id = 함께 확정한 결제 기록(참고). 원본 · 미수 · 매출 · 분개는 바뀌지 않는다. 재실행 안전.
-- =====================================================

ALTER TABLE payment_source_settlements ADD COLUMN IF NOT EXISTS partial   BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE payment_source_settlements ADD COLUMN IF NOT EXISTS record_id UUID;

COMMENT ON COLUMN payment_source_settlements.partial   IS '일부 표시(1313) — true 면 amount 만큼만 처리 완료, 나머지는 주문 수금';
COMMENT ON COLUMN payment_source_settlements.record_id IS '일부 표시와 함께 확정한 결제 기록(order_payment_records.id, 참고)';

-- ── 검증 ─────────────────────────────────────
SELECT (SELECT count(*) FROM information_schema.columns WHERE table_name = 'payment_source_settlements' AND column_name IN ('partial', 'record_id')) AS cols_added,   -- 기대 2
       (SELECT count(*) FROM payment_source_settlements WHERE partial) AS partial_rows;                                                                                -- 기대 0
