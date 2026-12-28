-- =====================================================
-- 714_roster_sender_phone.sql
-- 배송명단 줄의 발송인 연락처 (2026-12-22 사용자 결정 — 시안 docs/mockups/배송명단_발송인연락처_시안.html)
-- 인수인계 docs/order-system-track.md '배송명단 발송인 연락처가 반영되지 않음' · docs/consultation-journal-track.md
--
-- 배경: 배송명단 파일(발주서 배송명단 시트와 같은 양식)의 '발송인 연락처' 칸을 읽지 않아, 명단에 다른 번호를 적어도
--   발주서에는 늘 회사 대표번호(031-922-4582)가 나갔다. 명단 줄마다 발송인 연락처를 저장하고 발주서에 그대로 쓴다.
--
--  sender_phone — 명단 줄의 발송인 연락처. 비면 지금 규칙(발송인이 있으면 회사 대표번호, 없으면 빈칸).
--  기존 데이터는 바뀌지 않는다(새 칸만, 전부 NULL). 이미 올린 명단은 다시 올리거나 명단 창에서 적어야 번호가 생긴다.
-- =====================================================

ALTER TABLE erp_delivery_roster_rows ADD COLUMN IF NOT EXISTS sender_phone TEXT;

COMMENT ON COLUMN erp_delivery_roster_rows.sender_phone IS '명단 줄의 발송인 연락처 (714) — 비면 발송인이 있을 때 회사 대표번호, 없으면 빈칸';

-- ── 검증 ──────────────────────────────────────────────
SELECT
  (SELECT count(*) FROM information_schema.columns
    WHERE table_name = 'erp_delivery_roster_rows' AND column_name = 'sender_phone') AS 새칸_기대1,
  (SELECT count(*) FROM erp_delivery_roster_rows WHERE sender_phone IS NOT NULL) AS 연락처_기대0;
