-- =====================================================
-- 521_ship_fee_mode.sql
-- 택배비(판매) 입력 방식 저장 — 박스당 · 합계 (2026-12-17 사용자 결정)
-- 시안 docs/mockups/택배비_합계입력_시안.html · 인수인계 docs/order-system-track.md '택배비(판매) 합계 입력'
--
-- 배경: 지점 품목의 택배비(판매)는 박스 수가 계산되면 박스당 단가로만 받았다(합계 = 단가 × 박스 수).
--   3박스에 4,500원처럼 받을 금액을 그대로 적을 수 있게 칸에 '박스당 | 합계' 전환을 두고, 무엇을 골랐는지 품목 줄에 저장한다.
--   저장하지 않으면 박스 수로 나누어떨어지는 합계는 다시 열 때 박스당으로 보이고, 그 뒤 수량을 바꾸면 합계가 바뀐다.
--
--  ship_fee_mode — 'total' = 합계 고정(수량이 바뀌어도 택배비 합계 그대로) / NULL = 박스당(지금까지와 같음, 기본)
--  금액은 지금처럼 shipping_fee(합계)에만 저장한다 — 판매합계 · 마진 · 계산서 · 미수 계산은 바뀌지 않는다.
--  기존 데이터는 바뀌지 않는다(새 칸만, 전부 NULL = 박스당).
-- =====================================================

ALTER TABLE erp_order_items ADD COLUMN IF NOT EXISTS ship_fee_mode TEXT
  CHECK (ship_fee_mode IS NULL OR ship_fee_mode IN ('box', 'total'));
ALTER TABLE erp_consultation_items ADD COLUMN IF NOT EXISTS ship_fee_mode TEXT
  CHECK (ship_fee_mode IS NULL OR ship_fee_mode IN ('box', 'total'));

COMMENT ON COLUMN erp_order_items.ship_fee_mode IS '택배비(판매) 입력 방식 (521) — total = 합계 고정, NULL = 박스당';
COMMENT ON COLUMN erp_consultation_items.ship_fee_mode IS '택배비(판매) 입력 방식 (521) — total = 합계 고정, NULL = 박스당';

-- ── 검증 ──────────────────────────────────────────────
SELECT
  (SELECT count(*) FROM information_schema.columns
    WHERE column_name = 'ship_fee_mode' AND table_name IN ('erp_order_items', 'erp_consultation_items')) AS 새칸_기대2,
  (SELECT count(*) FROM erp_order_items WHERE ship_fee_mode IS NOT NULL) AS 주문_합계고정_기대0,
  (SELECT count(*) FROM erp_consultation_items WHERE ship_fee_mode IS NOT NULL) AS 상담_합계고정_기대0;
