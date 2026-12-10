-- =====================================================
-- 1603_project_phases.sql
-- 프로젝트 내역 트랙 — 할 일 단계 · 프로젝트 유형(시작 구성) · 탭 켜고 끄기
-- (2026-12-10 사용자 "제안대로 진행", 시안 docs/mockups/프로젝트_유형_명단_시안.html 1~3절)
--
--  - projects.template   : 만들 때 고른 유형(holiday 명절 운영 · bazaar 적십자바자회 · special 특판 · general 일반). 기록용 — 묶어 두지 않는다.
--  - projects.phases     : 단계 [{key, name, start?, end?}] 순서대로. 단계 기간은 선택(일정 탭 막대).
--  - projects.hidden_tabs: 이 프로젝트에서 숨길 탭(예: vendors).
--  - project_todos.phase_key : 할 일이 속한 단계(NULL = 단계 없음).
--  '지금 단계'는 저장하지 않고 할 일 완료에서 계산한다(lib/project-templates.ts currentPhase).
--
-- 실행 전 화면: 단계 막대 · 유형 고르기가 안 보이고(단계 저장 시 "1603 필요" 안내) 나머지는 그대로.
-- 재실행 안전(IF NOT EXISTS).
-- =====================================================

ALTER TABLE projects      ADD COLUMN IF NOT EXISTS template    TEXT;
ALTER TABLE projects      ADD COLUMN IF NOT EXISTS phases      JSONB  NOT NULL DEFAULT '[]'::jsonb;
ALTER TABLE projects      ADD COLUMN IF NOT EXISTS hidden_tabs TEXT[] NOT NULL DEFAULT '{}';
ALTER TABLE project_todos ADD COLUMN IF NOT EXISTS phase_key   TEXT;

-- 검증
SELECT count(*) FILTER (WHERE jsonb_array_length(phases) > 0) AS with_phases, count(*) AS projects FROM projects;
