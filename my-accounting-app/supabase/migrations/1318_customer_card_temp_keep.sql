-- =====================================================
-- 1318_customer_card_temp_keep.sql  (결제처리 트랙 — docs/payment-track.md · 고객 카드 122 · 1315 후속)
-- 카드 이번 결제용 임시 보관  (2026-12-08 사용자 승인 — 시안 docs/mockups/카드_이번결제용_임시보관_시안.html)
--
-- 새 카드 입력 창에서 "이번 결제에만 사용"을 고르면 고객 보관 동의 없이 전체 번호 · 유효기간을 암호화해 잠깐 보관한다(temp_until).
--   지우는 때: 그 카드로 결제 기록 저장 즉시(paid) · 그 카드를 건 결제 진행 요청 취소(request_canceled) · 등록 후 3일(temp_expired, 아침 크론).
--   지우면 가려진 번호(앞 6 · 뒤 4)만 남는다(purged_at · purge_reason — 1315 칸을 그대로 쓴다).
-- "계속 보관 — 고객 동의"는 1315 그대로(consent_at, temp_until 은 비움).
-- 이미 저장된 카드는 바뀌지 않는다(temp_until NULL = 임시 아님). 재실행 안전.
-- =====================================================

ALTER TABLE customer_cards ADD COLUMN IF NOT EXISTS temp_until TIMESTAMPTZ;

COMMENT ON COLUMN customer_cards.temp_until   IS '이번 결제용 임시 보관 기한(1318) — 값이 있고 consent_at 이 비어 있으면 임시 카드. 기한이 지나면 전체 번호 · 유효기간을 지운다';
COMMENT ON COLUMN customer_cards.purge_reason IS 'expired(유효기간 지남) · unused(마지막 사용 후 1년) · paid(임시 — 결제 완료) · request_canceled(임시 — 결제 요청 취소) · temp_expired(임시 — 3일 지남)';

CREATE INDEX IF NOT EXISTS idx_customer_cards_temp_until ON customer_cards (temp_until) WHERE temp_until IS NOT NULL;

-- ── 검증 ─────────────────────────────────────
SELECT (SELECT count(*) FROM information_schema.columns WHERE table_name = 'customer_cards' AND column_name = 'temp_until') AS temp_col,   -- 기대 1
       (SELECT count(*) FROM customer_cards WHERE temp_until IS NOT NULL) AS temp_cards,                                                    -- 기대 0
       (SELECT count(*) FROM customer_cards WHERE number_enc IS NOT NULL) AS cards_with_number,                                             -- 참고: 전체 번호가 저장된 카드 수(바뀌지 않음)
       (SELECT count(*) FROM customer_cards WHERE number_enc IS NULL AND purged_at IS NULL) AS masked_only;                                 -- 참고: 가려진 번호만 저장된 카드 수
