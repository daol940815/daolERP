-- =====================================================
-- 1314_prepay_legacy_deduction.sql  (결제처리 트랙 — docs/payment-track.md)
-- 선결제 — 기존 ERP 주문 미수 차감  (2026-12-04 사용자 승인, 시안 docs/mockups/선결제_기존ERP미수차감_시안.html)
--
-- 신규 ERP에는 2026-11-01 이전 주문이 없어 그 미수를 선결제 잔액에서 차감할 수 없다(선결제 사용은 주문 상세에서만).
-- 선결제 원장(erp_prepayments)에 주문 없는 차감 줄을 kind = 'legacy_order' 로 남긴다 — 기존 주문일(2026-11-01 이전) · 주문번호(선택) · 입력자.
-- 입력 · 삭제는 erp_prepayment_logs 에 남는다(삭제한 줄도 이력에 남음). 매출 · 주문 미수 · 계산서 · 분개는 바뀌지 않는다. 재실행 안전.
-- =====================================================

ALTER TABLE erp_prepayments ADD COLUMN IF NOT EXISTS kind              TEXT;
ALTER TABLE erp_prepayments ADD COLUMN IF NOT EXISTS legacy_order_date DATE;
ALTER TABLE erp_prepayments ADD COLUMN IF NOT EXISTS legacy_order_no   TEXT;
ALTER TABLE erp_prepayments ADD COLUMN IF NOT EXISTS created_by        UUID;
ALTER TABLE erp_prepayments ADD COLUMN IF NOT EXISTS created_by_name   TEXT;

COMMENT ON COLUMN erp_prepayments.kind IS '줄 종류(1314) — legacy_order = 기존 ERP 주문 미수 차감(주문 없음). 비어 있으면 종전 줄(입금 · 주문 사용 · 스냅샷)';

CREATE TABLE IF NOT EXISTS erp_prepayment_logs (
  id                UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  prepayment_id     UUID NOT NULL,                 -- erp_prepayments.id (삭제 뒤에도 남는다 — FK 없음)
  action            TEXT NOT NULL CHECK (action IN ('create', 'delete')),
  vendor_id         UUID,
  alias_id          UUID,
  entry_date        DATE,
  amount            BIGINT NOT NULL,
  legacy_order_date DATE,
  legacy_order_no   TEXT,
  memo              TEXT,
  reason_code       TEXT,
  reason_text       TEXT,
  employee_id       UUID,
  employee_name     TEXT,
  created_at        TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_prepay_logs_vendor ON erp_prepayment_logs(vendor_id, created_at DESC);
ALTER TABLE erp_prepayment_logs ENABLE ROW LEVEL SECURITY;

COMMENT ON TABLE erp_prepayment_logs IS '선결제 원장 수동 줄(기존 ERP 미수 차감)의 입력 · 삭제 이력(1314)';

-- ── 검증 ─────────────────────────────────────
SELECT (SELECT count(*) FROM information_schema.columns WHERE table_name = 'erp_prepayments'
          AND column_name IN ('kind', 'legacy_order_date', 'legacy_order_no', 'created_by', 'created_by_name')) AS cols_added,   -- 기대 5
       (SELECT count(*) FROM information_schema.tables WHERE table_name = 'erp_prepayment_logs') AS log_table,                    -- 기대 1
       (SELECT count(*) FROM erp_prepayments WHERE kind = 'legacy_order') AS legacy_rows;                                         -- 기대 0
