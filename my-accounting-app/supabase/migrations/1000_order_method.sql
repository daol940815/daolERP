-- =====================================================
-- 1000_order_method.sql — 품목 주문 방법 · 직접 구매 완료 체크 (품목관리 트랙, 2026-12-02 사용자 승인)
-- 시안 docs/mockups/주문방법_발주제외_시안.html · 기록 docs/product-master-track.md (미결 13)
--
-- 배경: 발주서가 필요 없는 품목(화환 · 화분 전화 주문, 온라인 구매, VIP 서비스, 퀵 · 배송비)이
--       '발주서 작성'으로 남아 주문이 발주 완료 · 상담 완료로 넘어가지 않았다.
--
-- 1) erp_products.order_method — 품목의 주문 방법
--      po     = 발주서 (기본, 지금과 같음)
--      online = 온라인 구매 (네이버 스마트스토어 · 쿠팡 등) — 주문 상세에서 '구매 완료' 체크로 끝
--      direct = 발주서 없이 주문 (전화 · 문자 · 카톡) — '주문 완료' 체크로 끝
--      none   = 발주 없음 (서비스 · 조정 줄) — 자동으로 끝
-- 2) erp_order_items — 줄 단위 지정 · 완료 체크 (원본 금액 · 수량은 건드리지 않는 처리 정보)
--      order_method(NULL = 품목 · 규칙을 따름) + 누가 · 언제 · 사유
--      bought_at · bought_by · bought_memo = 온라인 구매 · 발주서 없이 주문 품목의 완료 체크
--
-- 기존 데이터는 바뀌지 않는다(품목은 모두 'po', 줄은 NULL). 실행 전에 배포해도 앱은 칸이 없으면 지금처럼 동작한다.
-- =====================================================

ALTER TABLE erp_products
  ADD COLUMN IF NOT EXISTS order_method TEXT NOT NULL DEFAULT 'po';

ALTER TABLE erp_order_items
  ADD COLUMN IF NOT EXISTS order_method        TEXT,
  ADD COLUMN IF NOT EXISTS order_method_reason TEXT,
  ADD COLUMN IF NOT EXISTS order_method_by     UUID REFERENCES employees(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS order_method_at     TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS bought_at           TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS bought_by           UUID REFERENCES employees(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS bought_memo         TEXT;

DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'chk_erp_products_order_method') THEN
    ALTER TABLE erp_products ADD CONSTRAINT chk_erp_products_order_method
      CHECK (order_method IN ('po', 'online', 'direct', 'none'));
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'chk_erp_items_order_method') THEN
    ALTER TABLE erp_order_items ADD CONSTRAINT chk_erp_items_order_method
      CHECK (order_method IS NULL OR order_method IN ('po', 'online', 'direct', 'none'));
  END IF;
END $$;

COMMENT ON COLUMN erp_products.order_method IS
  '주문 방법: po 발주서(기본) · online 온라인 구매 · direct 발주서 없이 주문 · none 발주 없음 (1000, 품목관리 트랙)';
COMMENT ON COLUMN erp_order_items.order_method IS
  '이 줄만 지정한 주문 방법 (NULL = 품목 · 규칙을 따름, lib/order-method.ts) — 누가 · 언제 · 사유는 order_method_by/at/reason';
COMMENT ON COLUMN erp_order_items.bought_at IS
  '온라인 구매 · 발주서 없이 주문 품목의 구매 · 주문 완료 체크 시각 (NULL = 아직)';

-- 확인 (실행 후): 8행 (품목 1 + 주문 품목 7)
SELECT table_name, column_name, data_type
FROM information_schema.columns
WHERE (table_name = 'erp_products' AND column_name = 'order_method')
   OR (table_name = 'erp_order_items' AND column_name IN
       ('order_method', 'order_method_reason', 'order_method_by', 'order_method_at', 'bought_at', 'bought_by', 'bought_memo'))
ORDER BY table_name, column_name;
