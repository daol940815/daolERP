-- =====================================================
-- 1315_customer_card_retention.sql  (결제처리 트랙 — docs/payment-track.md · 고객 카드 122 후속)
-- 고객 카드 정보 보호 조치  (2026-12-07 사용자 승인)
--
-- ① 보관 동의: 새 카드 입력 때 "고객에게 보관 안내 · 동의를 받음"을 체크해야 전체 번호 · 유효기간을 저장한다(consent_at · consent_by_name).
--    체크하지 않으면 가려진 번호(앞 6 · 뒤 4)만 저장한다.
-- ② 자동 파기: 유효기간이 지났거나 마지막 사용 후 1년이 지난 카드는 전체 번호 · 유효기간 암호문을 지우고 가려진 번호만 남긴다(purged_at · purge_reason).
--    마지막 사용 = 등록(동의)일 · 상담일지/주문서에 연결한 날 · 결제 기록 결제일 · 카드 매출 원본 승인일(같은 번호) 중 가장 늦은 날. 매일 아침 크론이 돌린다.
-- ③ 열람 기록: 옛 상담일지 결제정보 열람도 남긴다 — customer_card_views.card_id 를 비울 수 있게 하고 consultation_id 를 둔다.
-- 원본 · 결제 기록 · 매칭은 바뀌지 않는다. 재실행 안전.
-- =====================================================

ALTER TABLE customer_cards ADD COLUMN IF NOT EXISTS consent_at      TIMESTAMPTZ;
ALTER TABLE customer_cards ADD COLUMN IF NOT EXISTS consent_by_name TEXT;
ALTER TABLE customer_cards ADD COLUMN IF NOT EXISTS purged_at       TIMESTAMPTZ;
ALTER TABLE customer_cards ADD COLUMN IF NOT EXISTS purge_reason    TEXT;    -- expired(유효기간 지남) · unused(마지막 사용 후 1년)

COMMENT ON COLUMN customer_cards.consent_at   IS '고객 보관 동의를 확인한 시각(1315) — 비어 있으면 1315 이전 등록분 또는 가려진 번호만 저장한 카드';
COMMENT ON COLUMN customer_cards.purged_at    IS '전체 번호 · 유효기간을 자동 파기한 시각(1315) — 가려진 번호는 남는다';

ALTER TABLE customer_card_views ALTER COLUMN card_id DROP NOT NULL;
ALTER TABLE customer_card_views ADD COLUMN IF NOT EXISTS consultation_id UUID;   -- 옛 상담일지 결제정보 열람(카드 없음)

-- ── 검증 ─────────────────────────────────────
SELECT (SELECT count(*) FROM information_schema.columns WHERE table_name = 'customer_cards'
          AND column_name IN ('consent_at', 'consent_by_name', 'purged_at', 'purge_reason')) AS card_cols,                          -- 기대 4
       (SELECT count(*) FROM information_schema.columns WHERE table_name = 'customer_card_views' AND column_name = 'consultation_id') AS view_col,   -- 기대 1
       (SELECT count(*) FROM customer_cards WHERE number_enc IS NOT NULL) AS cards_with_number,                                     -- 참고: 전체 번호가 저장된 카드 수
       (SELECT count(*) FROM customer_cards WHERE purged_at IS NOT NULL) AS purged;                                                 -- 기대 0
