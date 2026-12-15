-- =====================================================
-- 428_transaction_handling_branch.sql  (회계 트랙 — docs/accounting-track.md '계산서 · 통장 매칭 개선', 결제처리 트랙과 걸침)
-- 통장 내역의 처리점 저장  (2026-12-14 사용자 승인)
--
-- 통합계좌 거래내역 파일의 '처리점' 칸 — 은행 지점이 대체로 보낸 입금이면 보낸 지점 이름이 들어 있다
--   (예: 국민 계좌 '대체입금 / KB연희동' → 처리점 '연희동', 하나 계좌 '미사역' → 처리점 '미사역').
--   은행 점포 목록(121 bank_branches.vendor_id)과 이어 입금자 키워드 없이 매출처를 찾는 단서로 쓴다(추천만).
-- 원본 칸이다 — 파일 값을 그대로 저장하고 고치지 않는다. 이 칸이 없던 때 올린 내역은 NULL
--   (같은 파일을 "이미 올라온 마지막 거래일 이후만 올리기"를 끄고 다시 올리면 중복 행은 건너뛰고 처리점만 채운다).
-- 중복 판정 키(dedup_key)에는 넣지 않는다 — 넣으면 예전에 올린 같은 거래가 중복으로 잡히지 않는다. 재실행 안전.
-- =====================================================

ALTER TABLE transactions ADD COLUMN IF NOT EXISTS handling_branch TEXT;
COMMENT ON COLUMN transactions.handling_branch IS '은행 파일의 처리점(428) — 대체 입금이면 보낸 지점. 은행 점포 목록과 이어 매출처를 찾는 단서(추천만). 원본 그대로';

-- ── 검증 ─────────────────────────────────────
SELECT (SELECT count(*) FROM information_schema.columns WHERE table_name = 'transactions' AND column_name = 'handling_branch') AS col_added,   -- 기대 1
       (SELECT count(*) FROM transactions WHERE handling_branch IS NOT NULL) AS filled;                                                    -- 기대 0
