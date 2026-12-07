-- 906: 업무 요청 유형 + 결제 진행 요청 (2026-12-07 사용자 확정 — docs/work-request-track.md, 시안 docs/mockups/업무요청_유형_결제요청_시안.html)
--  · 유형(kind): general(일반) · payment(결제 진행). 기존 요청은 전부 general. 주문 진행 요청은 상담일지(705) 기능을 그대로 쓴다(여기 유형으로 만들지 않음).
--  · payload: 유형별 입력값 — 결제 진행 = { method(card_manual · card_terminal · transfer · invoice), vat_kind(taxable · exempt · null), amount }.
--  · card_id: 결제 카드 — 번호를 옮겨 적지 않고 고객 카드 목록(122 customer_cards)의 카드에 연결한다.
--  · work_request_refs: 요청이 가리키는 원본(주문 …)과 그 몫의 요청 금액 — 유형이 늘어도 이 표 하나로 드릴다운한다.
--  · 결제 기록 ↔ 요청 연결은 저장하지 않는다(주문 · 담당자 · 시각으로 조회 때 계산) — 기록을 삭제 · 취소하면 저절로 반영된다.
--  원본(주문 · 결제 기록)은 수정하지 않는다. 여러 번 실행해도 안전하다.

-- 1) 유형 · 유형별 입력값
ALTER TABLE work_requests ADD COLUMN IF NOT EXISTS kind TEXT NOT NULL DEFAULT 'general';
ALTER TABLE work_requests ADD COLUMN IF NOT EXISTS payload JSONB;
DO $do$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'work_requests_kind_check') THEN
    ALTER TABLE work_requests ADD CONSTRAINT work_requests_kind_check CHECK (kind IN ('general', 'payment'));
  END IF;
END
$do$;
CREATE INDEX IF NOT EXISTS idx_wr_kind_status ON work_requests(kind, status);
COMMENT ON COLUMN work_requests.kind IS '요청 유형 (906): general 일반 · payment 결제 진행';
COMMENT ON COLUMN work_requests.payload IS '유형별 입력값 (906). payment = { method, vat_kind, amount }';

-- 2) 결제 카드 연결 — 고객 카드 목록(122)이 있을 때만
DO $do$
BEGIN
  IF to_regclass('public.customer_cards') IS NOT NULL THEN
    ALTER TABLE work_requests ADD COLUMN IF NOT EXISTS card_id UUID REFERENCES customer_cards(id) ON DELETE SET NULL;
  ELSE
    ALTER TABLE work_requests ADD COLUMN IF NOT EXISTS card_id UUID;
  END IF;
END
$do$;

-- 3) 요청 ↔ 원본 (주문 …)
CREATE TABLE IF NOT EXISTS work_request_refs (
  request_id  UUID NOT NULL REFERENCES work_requests(id) ON DELETE CASCADE,
  ref_type    TEXT NOT NULL CHECK (ref_type IN ('order')),
  ref_id      UUID NOT NULL,
  amount      BIGINT CHECK (amount IS NULL OR amount > 0),   -- 이 원본 몫의 요청 금액 (결제 진행)
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (request_id, ref_type, ref_id)
);
CREATE INDEX IF NOT EXISTS idx_wrr_ref ON work_request_refs(ref_type, ref_id);
COMMENT ON TABLE work_request_refs IS '업무 요청이 가리키는 원본(주문 등)과 그 몫의 요청 금액. 드릴다운용 — 원본은 수정하지 않는다.';
ALTER TABLE work_request_refs ENABLE ROW LEVEL SECURITY;   -- 서비스 키 경유 API만

-- 검증 (실행 후 결과 확인)
SELECT
  (SELECT count(*) FROM information_schema.columns WHERE table_name = 'work_requests' AND column_name IN ('kind', 'payload', 'card_id')) AS 새_칸_기대3,
  (SELECT count(*) FROM information_schema.tables WHERE table_name = 'work_request_refs')                                              AS 연결표_기대1,
  (SELECT count(*) FROM pg_constraint WHERE conname = 'work_requests_kind_check')                                                    AS 유형_제약_기대1,
  (SELECT count(*) FROM work_requests)                                                                                               AS 전체_요청수,
  (SELECT count(*) FROM work_requests WHERE kind = 'general')                                                                        AS 일반_요청수_전체와_동일,
  (SELECT count(*) FROM work_request_refs)                                                                                           AS 연결_건수_기대0;
