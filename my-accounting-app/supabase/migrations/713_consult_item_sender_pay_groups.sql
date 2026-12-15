-- =====================================================
-- 713_consult_item_sender_pay_groups.sql
-- 상담일지 — 품목별 보내는분 · 보내는분 그룹별 결제 정보 · 결제 진행 요청 대기 (2026-12-10 사용자 결정)
-- 시안 docs/mockups/보내는분별_분할주문_결제요청_시안.html · 인수인계 docs/order-system-track.md · docs/consultation-journal-track.md
--
-- 배경: 보내는분 명의가 다르면 주문서를 따로 쓴다(결제 루트가 다를 수 있고 명의 사고 방지). 이것을 기능으로 —
--   상담일지에서 품목마다 보내는분을 정하고, 주문서로 전환할 때 보내는분별로 주문서를 나눠 쓴다(주문서 한 건 = 보내는분 한 명).
--   결제 정보 · 결제 진행 요청은 상담에서 그룹별로 정해 둘 수 있고(주문서에 미리 채워짐), 실제 요청은 주문서를 저장하는 순간 그 주문으로 나간다.
--
--  1) erp_consultation_items.sender_name — 품목 줄의 보내는분. 비면 상담의 보내는분 명의(erp_consultations.sender_name)를 따른다.
--  2) erp_consultations.pay_groups — 보내는분 그룹별 설정(JSONB 배열). 한 칸 = 한 그룹:
--       { sender: '보내는분'(없으면 ''),
--         card_id · invoice_email: 이 그룹만 결제 정보가 다를 때(없으면 상담 공통 값),
--         pay_request: { assignee_ids[], method, vat_kind, amount_mode('full'|'part'), amount, memo, set_by, set_at } | null   -- 주문 전환 때 보낼 결제 진행 요청(대기),
--         sent: { request_id, order_id, at } | null }                                                                      -- 실제로 나간 요청
--     보내는분이 하나뿐인 상담도 그룹 1개로 같은 칸을 쓴다.
--
-- 기존 데이터는 바뀌지 않는다(새 칸만 · 기본값 NULL / 빈 배열). 주문 쪽은 새 칸이 없다 — 주문의 보내는분 명의(712)를 그대로 쓴다.
-- =====================================================

ALTER TABLE erp_consultation_items ADD COLUMN IF NOT EXISTS sender_name TEXT;
ALTER TABLE erp_consultations ADD COLUMN IF NOT EXISTS pay_groups JSONB NOT NULL DEFAULT '[]'::jsonb;

COMMENT ON COLUMN erp_consultation_items.sender_name IS '품목 줄의 보내는분 (713) — 비면 상담의 보내는분 명의. 주문 전환 때 보내는분별로 주문서를 나눈다';
COMMENT ON COLUMN erp_consultations.pay_groups IS '보내는분 그룹별 결제 정보 · 결제 진행 요청 대기 · 나간 요청 (713) — [{ sender, card_id, invoice_email, pay_request, sent }]';

-- ── 검증 ──────────────────────────────────────────────
SELECT
  (SELECT count(*) FROM information_schema.columns
    WHERE (table_name = 'erp_consultation_items' AND column_name = 'sender_name')
       OR (table_name = 'erp_consultations' AND column_name = 'pay_groups')) AS 새칸_기대2,
  (SELECT count(*) FROM erp_consultation_items WHERE sender_name IS NOT NULL) AS 품목보내는분_기대0,
  (SELECT count(*) FROM erp_consultations WHERE pay_groups <> '[]'::jsonb) AS 그룹설정_기대0;
