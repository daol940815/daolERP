-- =====================================================
-- 1319_bank_invoice_auto_confirm.sql  (결제처리 트랙 — docs/payment-track.md '계산서 대금 입금 자동 확정', 회계 트랙과 걸침)
-- 계산서에 붙인 통장 입금 · 출금의 계정 자동 확정  (2026-12-09 사용자 승인)
--
-- ① invoice_auto_confirmed: 사람이 계산서에 붙인 입금 · 출금 중 전액이 계산서 대금인 것을 시스템이 외상매출금(1101) · 미지급금(2001)으로 확정했다는 표시.
--    계산서 연결을 풀면 이 표시가 있는 내역만 미분류로 되돌린다(사람이 직접 확정한 내역은 그대로).
-- ② invoice_split: 계산서 대금이 입금 · 출금의 일부일 때 사람이 "나머지 금액의 계정"을 골라 확정했다는 표시.
--    분개는 계산서 몫 = 1101 · 2001, 나머지 = 확정 계정(confirmed_account_id)으로 나뉜다(lib/journal/bank-posting.ts).
-- 원본(거래일 · 금액 · 적요)은 바뀌지 않는다. 기존 행은 모두 false. 재실행 안전.
-- =====================================================

ALTER TABLE transactions ADD COLUMN IF NOT EXISTS invoice_auto_confirmed BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE transactions ADD COLUMN IF NOT EXISTS invoice_split          BOOLEAN NOT NULL DEFAULT false;

COMMENT ON COLUMN transactions.invoice_auto_confirmed IS '계산서 대금 전액인 입금 · 출금을 시스템이 1101 · 2001로 확정함(1319) — 계산서 연결을 풀면 미분류로 되돌린다';
COMMENT ON COLUMN transactions.invoice_split          IS '확정 계정은 계산서 몫을 뺀 나머지 금액의 계정(1319) — 분개가 계산서 몫(1101 · 2001)과 나머지로 나뉜다';

-- ── 검증 ─────────────────────────────────────
SELECT (SELECT count(*) FROM information_schema.columns WHERE table_name = 'transactions' AND column_name IN ('invoice_auto_confirmed', 'invoice_split')) AS cols_added,   -- 기대 2
       (SELECT count(*) FROM transactions WHERE invoice_auto_confirmed OR invoice_split) AS flagged;                                                                    -- 기대 0
