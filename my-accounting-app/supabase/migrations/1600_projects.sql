-- =====================================================
-- 1600_projects.sql
-- 프로젝트 내역 트랙 1단계 — 프로젝트 · 참여 인원 · 진행 기록 · 할 일 · 원본 연결 · 업체 한 줄 평 · 읽음 기록
-- (인수인계: docs/project-track.md, 시안 docs/mockups/프로젝트내역_시안.html, 2026-12-03 사용자 "시안대로 진행")
--
-- 원칙:
--  - 돈은 새로 입력하지 않는다. 원본(주문 · 계산서 · 통장 · 카드)에 "이 프로젝트 것" 연결만 붙인다(project_links).
--    원본 한 건은 프로젝트 하나에만 붙는다(UNIQUE). 원본 행은 고치지 않는다.
--  - 상태(준비 중 · 진행 중 · 정산 남음 · 완료)는 저장하지 않고 기간 · 정산 데이터로 계산한다. 마감(closed_at)만 사람이 누른다.
--  - 보기 = 전 직원. 쓰기 권한은 라우트에서 판정(lib/projects.ts).
--  - 반복 프로젝트: 같은 series_id 를 공유하고 round 가 회차. 첫 회차의 series_id = 자기 id.
--  - 파일은 공통 첨부(1200, owner_type 'project')를 쓴다 — 여기 표 없음.
--
-- 실행 전 화면: 프로젝트 내역 화면은 "1600 마이그레이션 필요" 안내만 보인다. 다른 화면에는 영향 없음.
-- 재실행 안전(IF NOT EXISTS).
-- =====================================================

CREATE TABLE IF NOT EXISTS projects (
  id                 UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  name               TEXT NOT NULL,
  -- client: 고객 의뢰(고객사가 돈을 냄) / internal: 내부 행사(송년회 · 워크숍 · 거래처 선물) / promo: 홍보 · 판촉
  kind               TEXT NOT NULL DEFAULT 'internal' CHECK (kind IN ('client', 'internal', 'promo')),
  customer_vendor_id UUID REFERENCES vendors(id) ON DELETE SET NULL,   -- 고객 의뢰의 고객사(매출처)
  customer_label     TEXT,                                             -- 지점 등 보충 표기(자유)
  expense_account_id UUID REFERENCES accounts(id) ON DELETE SET NULL,  -- 비용 기본 계정(추천 · 표시용, 원본 계정을 바꾸지 않음)
  start_date         DATE NOT NULL,
  end_date           DATE,
  owner_id           UUID REFERENCES employees(id) ON DELETE SET NULL, -- 담당자
  repeat_kind        TEXT NOT NULL DEFAULT 'none' CHECK (repeat_kind IN ('none', 'yearly', 'quarterly', 'irregular')),
  series_id          UUID,                                             -- 반복 묶음(첫 회차 id)
  round              INTEGER NOT NULL DEFAULT 1 CHECK (round >= 1),
  prev_project_id    UUID REFERENCES projects(id) ON DELETE SET NULL,
  memo               TEXT,
  closed_at          TIMESTAMPTZ,
  closed_by          UUID REFERENCES employees(id) ON DELETE SET NULL,
  created_by         UUID REFERENCES employees(id) ON DELETE SET NULL,
  created_at         TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_by         UUID REFERENCES employees(id) ON DELETE SET NULL,
  updated_at         TIMESTAMPTZ NOT NULL DEFAULT now(),
  deleted_at         TIMESTAMPTZ,                                      -- 연결된 원본이 없을 때만 삭제(숨김) 가능 — 라우트
  deleted_by         UUID REFERENCES employees(id) ON DELETE SET NULL,
  CHECK (end_date IS NULL OR end_date >= start_date)
);
CREATE INDEX IF NOT EXISTS idx_projects_dates  ON projects(start_date, end_date) WHERE deleted_at IS NULL;
CREATE INDEX IF NOT EXISTS idx_projects_series ON projects(series_id) WHERE deleted_at IS NULL;

-- 참여 인원(담당자는 owner_id — 여기 없어도 참여자로 본다)
CREATE TABLE IF NOT EXISTS project_members (
  project_id  UUID NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  employee_id UUID NOT NULL REFERENCES employees(id) ON DELETE CASCADE,
  added_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (project_id, employee_id)
);
CREATE INDEX IF NOT EXISTS idx_project_members_emp ON project_members(employee_id);

-- 진행 기록 — note: 사람이 쓴 글 / system: 연결 · 마감 등 자동 기록
CREATE TABLE IF NOT EXISTS project_posts (
  id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id  UUID NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  kind        TEXT NOT NULL DEFAULT 'note' CHECK (kind IN ('note', 'system')),
  body        TEXT NOT NULL,
  author_id   UUID REFERENCES employees(id) ON DELETE SET NULL,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  deleted_at  TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS idx_project_posts_project ON project_posts(project_id, created_at DESC);

-- 할 일
CREATE TABLE IF NOT EXISTS project_todos (
  id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id  UUID NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  title       TEXT NOT NULL,
  assignee_id UUID REFERENCES employees(id) ON DELETE SET NULL,
  due_date    DATE,
  sort        INTEGER NOT NULL DEFAULT 0,
  done_at     TIMESTAMPTZ,
  done_by     UUID REFERENCES employees(id) ON DELETE SET NULL,
  created_by  UUID REFERENCES employees(id) ON DELETE SET NULL,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  deleted_at  TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS idx_project_todos_project ON project_todos(project_id, sort);

-- 원본 연결 — 주문(erp_orders) · 계산서(tax_invoices) · 통장(transactions) · 법인카드(card_expenses)
--  원본 한 건 = 프로젝트 하나. 종류별 표가 달라 FK 없음(021 erp_payment_matches 와 같은 방식).
CREATE TABLE IF NOT EXISTS project_links (
  id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id  UUID NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  source_type TEXT NOT NULL CHECK (source_type IN ('order', 'tax_invoice', 'bank', 'card')),
  source_id   UUID NOT NULL,
  linked_by   UUID REFERENCES employees(id) ON DELETE SET NULL,
  linked_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (source_type, source_id)
);
CREATE INDEX IF NOT EXISTS idx_project_links_project ON project_links(project_id);

-- 관련 업체 한 줄 평 — 업체는 연결 원본에서 자동으로 모이고, 여기에는 사람이 남긴 "무엇을 · 평"만 둔다.
--  vendor_key: 거래처 id 가 있으면 'v:<id>', 없으면 'n:<정규화 이름>' (카드 가맹점 등)
CREATE TABLE IF NOT EXISTS project_vendor_notes (
  id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id  UUID NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  vendor_key  TEXT NOT NULL,
  vendor_name TEXT NOT NULL,
  role        TEXT,            -- 무엇을(장소 대관 · 케이터링 …)
  note        TEXT,            -- 한 줄 평
  author_id   UUID REFERENCES employees(id) ON DELETE SET NULL,
  updated_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (project_id, vendor_key)
);

-- 읽음 기록 — 참여자에게 "새 소식" 알림을 띄우고, 상세를 열면 갱신한다
CREATE TABLE IF NOT EXISTS project_reads (
  project_id  UUID NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  employee_id UUID NOT NULL REFERENCES employees(id) ON DELETE CASCADE,
  seen_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (project_id, employee_id)
);

-- 다른 업무 표와 같이 서비스 키(서버)만 접근한다
ALTER TABLE projects             ENABLE ROW LEVEL SECURITY;
ALTER TABLE project_members      ENABLE ROW LEVEL SECURITY;
ALTER TABLE project_posts        ENABLE ROW LEVEL SECURITY;
ALTER TABLE project_todos        ENABLE ROW LEVEL SECURITY;
ALTER TABLE project_links        ENABLE ROW LEVEL SECURITY;
ALTER TABLE project_vendor_notes ENABLE ROW LEVEL SECURITY;
ALTER TABLE project_reads        ENABLE ROW LEVEL SECURITY;

-- 검증
SELECT 'projects' AS t, count(*) FROM projects
UNION ALL SELECT 'project_links', count(*) FROM project_links;
