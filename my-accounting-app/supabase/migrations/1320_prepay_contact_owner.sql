-- =====================================================
-- 1320_prepay_contact_owner.sql  (2026-12-29 사용자 결정 — 결제처리 트랙)
-- 고객 개인 선결제: 선결제를 지점뿐 아니라 고객(담당자) 기준으로도 관리한다.
--   예) 하나은행 삼성도심공항센터지점이 관리하는 선결제 + 그 지점 신혜영 차장님이 개인으로 낸 선결제를 따로.
-- 규칙:
--   · erp_prepayments.contact_id  — 비어 있으면 지점 선결제(지금까지와 같음), 채워져 있으면 그 고객 개인 선결제.
--       지점 잔액 = contact_id IS NULL 인 줄만 합산. 개인 잔액 = contact_id = 그 고객(어느 지점 줄이든 — 지점을 옮겨도 따라간다).
--   · erp_orders.prepay_contact_id — 이 주문의 '선결제' 품목이 누구 것인지(비어 있으면 지점). 주문 1건에 한 번 고른다.
--   · 개인 선결제는 그 고객의 주문(erp_orders.contact_id)에서만 쓴다.
-- 기존 줄은 그대로(모두 지점 선결제) — 정리하지 않는다(사용자 결정).
-- 여러 번 실행해도 같다. 맨 아래 SELECT 가 검증.
-- =====================================================
ALTER TABLE erp_prepayments ADD COLUMN IF NOT EXISTS contact_id UUID REFERENCES contacts(id) ON DELETE RESTRICT;
ALTER TABLE erp_orders      ADD COLUMN IF NOT EXISTS prepay_contact_id UUID REFERENCES contacts(id) ON DELETE SET NULL;
CREATE INDEX IF NOT EXISTS idx_erp_prepay_contact ON erp_prepayments(contact_id) WHERE contact_id IS NOT NULL;

COMMENT ON COLUMN erp_prepayments.contact_id IS '고객 개인 선결제의 주인(contacts). NULL = 지점 선결제. 지점 잔액은 NULL 인 줄만, 개인 잔액은 이 값으로 합산(1320)';
COMMENT ON COLUMN erp_orders.prepay_contact_id IS '이 주문의 선결제 품목이 누구 것인지 — NULL = 지점, 값 = 그 고객 개인(1320)';

-- 검증 — 기대: 칸 2 · 개인 선결제 줄 0 · 개인 선결제 주문 0
SELECT
  (SELECT count(*) FROM information_schema.columns WHERE (table_name = 'erp_prepayments' AND column_name = 'contact_id') OR (table_name = 'erp_orders' AND column_name = 'prepay_contact_id')) AS 칸_기대2,
  (SELECT count(*) FROM erp_prepayments WHERE contact_id IS NOT NULL) AS 개인_선결제_줄_기대0,
  (SELECT count(*) FROM erp_orders WHERE prepay_contact_id IS NOT NULL) AS 개인_선결제_주문_기대0;
