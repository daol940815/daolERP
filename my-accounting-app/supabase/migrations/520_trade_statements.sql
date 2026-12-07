-- =====================================================
-- 520_trade_statements.sql
-- 거래명세서 발행 — 단가 조정 · 품명 변경 · 줄 합치기 · 메일 발송 (2026-12-07 사용자 결정, 시안 docs/mockups/거래명세서_발행_시안.html)
--
-- 매출처가 거래명세서의 단가 · 품명을 바꿔 달라고 할 때(예: 200,000원 × 5 → 29,400원 × 30 + 29,500원 × 4) 쓰는 '발행본' 기록.
-- **원본 주문은 바꾸지 않는다** — 매출 · 미수 · 발주서는 실제 주문 그대로이고, 조정 내용은 아래 두 표에만 남는다.
--
--  1) erp_trade_statement_drafts — 주문 1건당 1행. 발행 화면에서 고친 줄(lines JSONB)을 저장해 두는 '작업 중' 내용.
--  2) erp_trade_statement_sends — 메일 발송 1회 = 1행. 그때 보낸 줄 · 합계 · 받는 사람 · 제목 · 본문 · 첨부 이름 · 누가 · 언제.
--     파일은 저장하지 않는다 — 기록된 줄로 언제든 같은 거래명세서를 다시 만든다.
--  lines = [{ item_name, orig_name, quantity, unit_price, amount, memo }] (orig_name 은 화면 표시용 — 파일에는 들어가지 않음)
--
-- 기존 데이터는 바뀌지 않는다(새 표만). 첨부 파일은 공통 첨부(1200, owner_type 'trade_statement', owner_id = 주문 id).
-- =====================================================

CREATE TABLE IF NOT EXISTS erp_trade_statement_drafts (
  order_id    UUID PRIMARY KEY REFERENCES erp_orders(id) ON DELETE CASCADE,
  lines       JSONB NOT NULL DEFAULT '[]'::jsonb,
  updated_by  UUID REFERENCES employees(id) ON DELETE SET NULL,
  updated_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS erp_trade_statement_sends (
  id                UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  order_id          UUID NOT NULL REFERENCES erp_orders(id) ON DELETE CASCADE,
  lines             JSONB NOT NULL DEFAULT '[]'::jsonb,
  total_amount      BIGINT NOT NULL DEFAULT 0,
  adjusted          BOOLEAN NOT NULL DEFAULT false,      -- 주문 그대로가 아닌(조정한) 내용이었는가
  to_email          TEXT NOT NULL,
  cc                TEXT,
  subject           TEXT NOT NULL,
  body              TEXT,
  attachment_names  TEXT[] NOT NULL DEFAULT '{}',
  file_name         TEXT,
  sent_by           UUID REFERENCES employees(id) ON DELETE SET NULL,
  sent_at           TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_trade_statement_sends ON erp_trade_statement_sends(order_id, sent_at DESC);

ALTER TABLE erp_trade_statement_drafts ENABLE ROW LEVEL SECURITY;   -- 서비스 키 경유 API만 접근 (510 · 519와 같은 방식)
ALTER TABLE erp_trade_statement_sends ENABLE ROW LEVEL SECURITY;

-- ── 검증 ──────────────────────────────────────────────
SELECT
  (SELECT count(*) FROM information_schema.tables
    WHERE table_name IN ('erp_trade_statement_drafts', 'erp_trade_statement_sends')) AS 새표_기대2,
  (SELECT count(*) FROM erp_trade_statement_drafts) AS 작업중_기대0,
  (SELECT count(*) FROM erp_trade_statement_sends) AS 발송기록_기대0;
