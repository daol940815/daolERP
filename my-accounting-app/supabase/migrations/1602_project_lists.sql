-- =====================================================
-- 1602_project_lists.sql
-- 프로젝트 내역 트랙 — 체크 명단 (2026-12-10 사용자 "제안대로 진행", 시안 docs/mockups/프로젝트_유형_명단_시안.html 4절)
--
-- 한 프로젝트에 명단 여러 개(명절 배송 대상 아웃콜 · 바자회 지점별 발송 · 사무가구 반출 · 회수 …).
--  - 줄: 매출처(지점) + 고객 담당자를 마스터에서 고르거나(vendor_id · contact_id), 자유 항목(label).
--        엑셀 붙여 넣기에서 마스터를 못 찾은 줄은 원문을 label · contact_text 에 두고 사람이 고른다(임의 연결 금지).
--        담당자 연락처 · 직함 · 지점 담당 직원은 마스터에서 읽기만 한다(명단에 옮겨 적지 않음).
--  - 칸: 프로젝트마다 정한다(columns JSONB — [{key, label, type, options?, hidden?}], type = check · select · number · date · text · employee).
--        값이 든 칸은 지우지 않고 숨김만(기록 보존). done_key = 완료 기준 칸(체크 칸) → 상세 '명단 진행'.
--  - 값: 줄마다 vals JSONB {칸 key: 값}. 바꿀 때마다 project_list_log 에 누가 · 언제 · 이전 값 → 새 값.
--
-- 실행 전 화면: 프로젝트 상세의 명단 탭이 "1602 마이그레이션 필요" 안내만 보인다. 다른 화면에는 영향 없음.
-- 재실행 안전(IF NOT EXISTS).
-- =====================================================

CREATE TABLE IF NOT EXISTS project_lists (
  id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id  UUID NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  name        TEXT NOT NULL,
  row_kind    TEXT NOT NULL DEFAULT 'vendor' CHECK (row_kind IN ('vendor', 'free')),  -- vendor: 매출처(지점) · 담당자 / free: 자유 항목
  columns     JSONB NOT NULL DEFAULT '[]'::jsonb,
  done_key    TEXT,
  sort        INTEGER NOT NULL DEFAULT 0,
  created_by  UUID REFERENCES employees(id) ON DELETE SET NULL,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_by  UUID REFERENCES employees(id) ON DELETE SET NULL,
  updated_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  deleted_at  TIMESTAMPTZ,
  deleted_by  UUID REFERENCES employees(id) ON DELETE SET NULL
);
CREATE INDEX IF NOT EXISTS idx_project_lists_project ON project_lists(project_id, sort) WHERE deleted_at IS NULL;

CREATE TABLE IF NOT EXISTS project_list_rows (
  id           UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  list_id      UUID NOT NULL REFERENCES project_lists(id) ON DELETE CASCADE,
  vendor_id    UUID REFERENCES vendors(id) ON DELETE SET NULL,
  contact_id   UUID REFERENCES contacts(id) ON DELETE SET NULL,
  label        TEXT,        -- 자유 항목 이름 / 매출처를 못 찾은 붙여 넣기 원문
  contact_text TEXT,        -- 담당자를 못 찾은 붙여 넣기 원문
  vals         JSONB NOT NULL DEFAULT '{}'::jsonb,
  sort         INTEGER NOT NULL DEFAULT 0,
  created_by   UUID REFERENCES employees(id) ON DELETE SET NULL,
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_by   UUID REFERENCES employees(id) ON DELETE SET NULL,
  updated_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  deleted_at   TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS idx_project_list_rows_list ON project_list_rows(list_id, sort) WHERE deleted_at IS NULL;

-- 값 변경 기록 — 칸 · 줄 · 매출처 연결을 바꿀 때마다
CREATE TABLE IF NOT EXISTS project_list_log (
  id         UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  list_id    UUID NOT NULL REFERENCES project_lists(id) ON DELETE CASCADE,
  row_id     UUID REFERENCES project_list_rows(id) ON DELETE CASCADE,
  col_key    TEXT,          -- NULL = 줄 자체(추가 · 삭제 · 매출처 연결)
  old_val    TEXT,
  new_val    TEXT,
  changed_by UUID REFERENCES employees(id) ON DELETE SET NULL,
  changed_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_project_list_log_row ON project_list_log(row_id, changed_at DESC);

ALTER TABLE project_lists     ENABLE ROW LEVEL SECURITY;
ALTER TABLE project_list_rows ENABLE ROW LEVEL SECURITY;
ALTER TABLE project_list_log  ENABLE ROW LEVEL SECURITY;

-- 검증
SELECT 'project_lists' AS t, count(*) FROM project_lists
UNION ALL SELECT 'project_list_rows', count(*) FROM project_list_rows;
