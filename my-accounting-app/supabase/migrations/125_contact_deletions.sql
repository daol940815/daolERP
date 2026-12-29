-- =====================================================
-- 125_contact_deletions.sql
-- 고객(인물) 삭제 기록 — 사용자 요청 2026-12-29 ("매출처관리 고객은 삭제할 수 없나?" → "진행해줘")
--
-- 배경: 잘못 만든 고객 기록을 화면에서 지울 길이 없어, 요청이 올 때마다 DB에서 직접 지우고 백업 파일을 남겼다
--   (2026-12-01 신대중 2건 · 정영주 1건).
-- 방식: 담당자 상세 › 고객 삭제. 아무 기록도 없는 고객만 지울 수 있다 — 주문(이름으로 귀속된 것 포함) · 상담일지 ·
--   영업일지 · 카드 · 과거 매출 · 샘플 출고 · 프로젝트 명단 · 개인 고객 매출처 · 합쳐 받은 인물이 하나라도 있으면 막고
--   병합이나 배정 종료로 안내한다(앱에서 검사 — lib/contact-delete.ts).
--   지우기 직전에 인물 행 · 소속(배정) · 표기 연결 · 확인 대기 기록을 이 표에 통째로 남기고, 사유는 필수.
--   고객을 지우면 소속 · 직함 변경 이력 · 표기 연결 · 확인 대기 기록이 함께 지워진다(FK CASCADE) — 되살릴 근거는 이 표뿐.
-- 미적용이면: 삭제 버튼은 보이지만 "125 적용 후"라는 안내와 함께 거절된다(기록 없이 지우지 않는다).
-- 데이터 변경 없음 (표 추가만)
-- =====================================================

CREATE TABLE IF NOT EXISTS contact_deletions (
  id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  contact_id      UUID NOT NULL,              -- 지워진 인물의 id (FK 없음 — 이미 없는 행)
  name            TEXT NOT NULL,
  code            TEXT,                       -- 고객코드
  reason          TEXT NOT NULL,
  snapshot        JSONB NOT NULL,             -- contact · assignments · name_links · review_events · assignment_changes
  deleted_by      UUID REFERENCES employees(id) ON DELETE SET NULL,
  deleted_by_name TEXT,
  deleted_at      TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_contact_deletions_at ON contact_deletions(deleted_at DESC);
ALTER TABLE contact_deletions ENABLE ROW LEVEL SECURITY;
COMMENT ON TABLE contact_deletions IS
  '고객(인물) 삭제 기록 (125) — 지우기 직전의 인물 · 소속 · 표기 연결을 통째로 보관. 되살릴 근거.';

-- 검증 (실행 뒤)
-- SELECT to_regclass('public.contact_deletions') AS tbl, (SELECT COUNT(*) FROM contact_deletions) AS rows;
-- 기대: tbl = contact_deletions, rows = 0
