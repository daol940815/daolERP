-- =====================================================
-- 1316_invoice_prior_portion.sql  (결제처리 트랙 — docs/payment-track.md)
-- 이전 주문과 합쳐 발행한 계산서  (2026-12-08 사용자 승인, 시안 docs/mockups/계산서_이전주문합산_시안.html)
--
-- 예: 12-04 주문 54,000 + 신규 ERP에 없는 10-20 주문 646,000 = 계산서 700,000 한 장.
-- ① 이전 처리분(payment_source_settlements)에 원본 종류 'invoice' 추가 — 계산서의 남는 금액(646,000)을 "이전 주문분"으로 표시(항상 partial = true).
--    표시한 금액은 다른 주문의 계산서 연결 후보 · 추천에서 빠진다. 해제는 지금과 같다(사유 필수).
-- ② tax_invoice_payments.from_record_id — 매칭 대기에서 "계산서 합계와 같은 입금"으로 확정할 때 계산서에 붙인 입금 표시.
--    그 결제 기록을 매칭 대기에서 해제하면 이 입금 연결도 함께 푼다.
-- 계산서 원본 · 분개 · 부가세 · 계산서 입금 상태 규칙은 바뀌지 않는다. 재실행 안전.
-- =====================================================

ALTER TABLE payment_source_settlements DROP CONSTRAINT IF EXISTS payment_source_settlements_source_type_check;
ALTER TABLE payment_source_settlements ADD  CONSTRAINT payment_source_settlements_source_type_check CHECK (source_type IN ('bank', 'card', 'invoice'));

ALTER TABLE tax_invoice_payments ADD COLUMN IF NOT EXISTS from_record_id UUID;
COMMENT ON COLUMN tax_invoice_payments.from_record_id IS '매칭 대기에서 결제 기록을 확정하며 붙인 입금(1316) — order_payment_records.id. 그 기록을 해제하면 함께 푼다';

-- ── 검증 ─────────────────────────────────────
SELECT (SELECT pg_get_constraintdef(oid) FROM pg_constraint WHERE conname = 'payment_source_settlements_source_type_check') AS source_type_check,   -- 기대: … 'bank', 'card', 'invoice' …
       (SELECT count(*) FROM information_schema.columns WHERE table_name = 'tax_invoice_payments' AND column_name = 'from_record_id') AS col_added,  -- 기대 1
       (SELECT count(*) FROM payment_source_settlements WHERE source_type = 'invoice') AS invoice_rows;                                             -- 기대 0
