-- 1601 프로젝트 일정 (프로젝트 내역 트랙 1600번대, docs/project-track.md)
-- 2026-12-04 사용자 요청: 프로젝트 상세에 '일정' 탭 — 등록한 일정은 회사 일정(스케줄 · 내 일정)에도 그대로 보인다.
-- 새 일정 표를 만들지 않고 직접 등록 일정(schedule_events, 1500)에 프로젝트 칸만 붙인다.
-- 알림 · 공개 범위 · 수정 권한은 1500 규칙 그대로. 프로젝트를 지워도(숨김 삭제) 일정은 남는다(칸만 비움).
-- 실행: Supabase SQL 편집기. 두 번 실행해도 안전.

ALTER TABLE schedule_events ADD COLUMN IF NOT EXISTS project_id UUID REFERENCES projects(id) ON DELETE SET NULL;
CREATE INDEX IF NOT EXISTS schedule_events_project_idx ON schedule_events (project_id) WHERE project_id IS NOT NULL;

-- 확인
SELECT column_name, data_type FROM information_schema.columns
WHERE table_name = 'schedule_events' AND column_name = 'project_id';
