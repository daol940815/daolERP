-- 429 — 통장 키워드 학습 후보 (2026-12-30 사용자 승인 — 시안 docs/mockups/계산서_통장_매칭_점검개선_시안.html, 기록 docs/accounting-track.md '계산서 · 통장 매칭 점검')
-- 계산서 · 주문 수금에 입금을 붙일 때 입금자명을 통장 키워드로 배우는데, 아래에 걸리면 바로 저장하지 않고 이 표에 '학습 후보'로 남긴다.
--   사람 이름으로 보임(한글 2~3글자 · 조직 말 없음) · 다른 매출처에 이미 있음 · 다른 매출처의 지점 이름 · 2글자 이하
-- 사람이 키워드 관리 › 통장 키워드 › 학습 후보에서 [키워드로 등록] 또는 [버리기]. 원본(통장 · 계산서)은 건드리지 않는다.
-- 여러 번 실행해도 같다.

CREATE TABLE IF NOT EXISTS bank_keyword_candidates (
  id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  vendor_id       UUID NOT NULL REFERENCES vendors(id) ON DELETE CASCADE,
  keyword         TEXT NOT NULL CHECK (char_length(keyword) BETWEEN 1 AND 40),
  reasons         JSONB NOT NULL DEFAULT '[]'::jsonb,          -- [{ code: person|dup|branch|short, text }]
  transaction_id  UUID REFERENCES transactions(id) ON DELETE SET NULL,   -- 배운 연결(마지막) — 표시용
  tax_invoice_id  UUID REFERENCES tax_invoices(id) ON DELETE SET NULL,
  order_id        UUID REFERENCES erp_orders(id) ON DELETE SET NULL,
  origin          TEXT,                                        -- 계산서 입금 연결 · 결제 확인 · 입금대장 …
  seen_count      INT NOT NULL DEFAULT 1,                      -- 같은 거래처 · 같은 말이 다시 나온 횟수
  status          TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'registered', 'discarded')),
  decided_at      TIMESTAMPTZ,
  decided_by_id   UUID REFERENCES employees(id) ON DELETE SET NULL,
  decided_by_name TEXT,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at      TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- 거래처 · 말 하나에 한 줄(버린 것도 남겨 다시 후보로 올리지 않는다)
CREATE UNIQUE INDEX IF NOT EXISTS bank_keyword_candidates_vendor_kw ON bank_keyword_candidates (vendor_id, keyword);
CREATE INDEX IF NOT EXISTS bank_keyword_candidates_pending ON bank_keyword_candidates (status, updated_at DESC);

ALTER TABLE bank_keyword_candidates ENABLE ROW LEVEL SECURITY;   -- 서버(서비스 키)에서만 읽고 쓴다

-- 확인 — 한 줄
SELECT
  (SELECT count(*) FROM information_schema.tables WHERE table_name = 'bank_keyword_candidates') AS 새_표,
  (SELECT count(*) FROM bank_keyword_candidates) AS 후보_수;
