-- =====================================================
-- 215_leave_approval_lines.sql
-- 인사·총무 트랙 — 휴가 결재선 부서별 (2026-12-30 사용자 결정 · 시안 docs/mockups/휴가결재선_부서별_시안.html)
--
-- 지금(204)은 회사 전체 결재선 1개(employees.leave_approve_level). 부서마다 1 · 2차 결재자가 달라 결재선을 여러 개로 나눈다.
-- 1) leave_approval_lines — 결재선(이름 · 순서 · 숨김)
-- 2) leave_approval_line_members — 결재선별 1 · 2차 결재자(여러 명 가능, 한 사람이 1 · 2차 모두 가능)
-- 3) employees.leave_line_id — 직원마다 소속 결재선 1개(법인 · 팀과 별개)
-- 3차는 전 결재선 공통 = 지금처럼 employees.leave_approve_level = 3.
-- employees.leave_approve_level 1 · 2 는 이제 "결재선 어디선가 맡은 가장 높은 단계"를 담는 사본(휴가 보기 권한 판정용) — 화면이 결재선을 저장할 때 다시 맞춘다.
--
-- 처음 값(사용자 결정 2026-12-30):
--   영업 · 영업지원: 1차 홍창의 · 2차 옥광일 · 김재형 / 경영지원: 1 · 2차 없음(3차 강시현이 한 번에) / 물류: 1 · 2차 구본신 / 요아럽: 1 · 2차 정이경
--   직원 배정: 팀으로(영업팀 · 영업지원팀 · 경영지원팀 · 물류 · 요아럽), 구본신 · 김혜성은 물류(법인은 요아럽, 근무는 물류).
-- 이름으로 사람을 찾을 때는 로그인 계정이 있는 재직자만 본다(엑셀 적재로 들어온 같은 이름의 계정 없는 행을 피함).
-- =====================================================

CREATE TABLE IF NOT EXISTS leave_approval_lines (
  id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  name        TEXT NOT NULL UNIQUE,
  sort        SMALLINT NOT NULL DEFAULT 0,
  active      BOOLEAN NOT NULL DEFAULT true,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);
ALTER TABLE leave_approval_lines ENABLE ROW LEVEL SECURITY;
COMMENT ON TABLE leave_approval_lines IS '휴가 결재선 (215) — 부서별 1 · 2차. 3차는 공통(employees.leave_approve_level = 3)';

CREATE TABLE IF NOT EXISTS leave_approval_line_members (
  line_id     UUID NOT NULL REFERENCES leave_approval_lines(id) ON DELETE CASCADE,
  step        SMALLINT NOT NULL CHECK (step IN (1, 2)),
  employee_id UUID NOT NULL REFERENCES employees(id) ON DELETE CASCADE,
  PRIMARY KEY (line_id, step, employee_id)
);
ALTER TABLE leave_approval_line_members ENABLE ROW LEVEL SECURITY;
COMMENT ON TABLE leave_approval_line_members IS '휴가 결재선별 1 · 2차 결재자 (215)';

ALTER TABLE employees ADD COLUMN IF NOT EXISTS leave_line_id UUID REFERENCES leave_approval_lines(id) ON DELETE SET NULL;
COMMENT ON COLUMN employees.leave_line_id IS '소속 휴가 결재선 (215). 없으면 3차가 한 번에 결재';

-- ── 처음 값 ──
INSERT INTO leave_approval_lines (name, sort) VALUES
  ('영업 · 영업지원', 1), ('경영지원', 2), ('물류', 3), ('요아럽', 4)
ON CONFLICT (name) DO NOTHING;

WITH people AS (
  SELECT DISTINCT ON (name) id, name FROM employees
  WHERE is_active AND auth_user_id IS NOT NULL ORDER BY name, created_at
), want(line_name, step, person) AS (VALUES
  ('영업 · 영업지원', 1, '홍창의'), ('영업 · 영업지원', 2, '옥광일'), ('영업 · 영업지원', 2, '김재형'),
  ('물류', 1, '구본신'), ('물류', 2, '구본신'),
  ('요아럽', 1, '정이경'), ('요아럽', 2, '정이경')
)
INSERT INTO leave_approval_line_members (line_id, step, employee_id)
SELECT l.id, w.step, p.id FROM want w JOIN leave_approval_lines l ON l.name = w.line_name JOIN people p ON p.name = w.person
ON CONFLICT DO NOTHING;

-- 직원 배정 — 로그인 계정이 있는 재직 직원 중 아직 결재선이 없는 사람만(다시 실행해도 사람이 고친 값은 그대로)
UPDATE employees e SET leave_line_id = l.id
FROM leave_approval_lines l
WHERE e.leave_line_id IS NULL AND e.is_active AND e.auth_user_id IS NOT NULL AND COALESCE(e.employment_type, 'regular') <> 'parttime'
  AND l.name = CASE
    WHEN e.name IN ('구본신', '김혜성') THEN '물류'
    WHEN e.team ILIKE '%물류%' THEN '물류'
    WHEN e.team ILIKE '%요아럽%' THEN '요아럽'
    WHEN e.team ILIKE '%경영%' THEN '경영지원'
    WHEN e.team ILIKE '%영업%' THEN '영업 · 영업지원'
  END;

-- 보기 권한용 사본 — 3차는 그대로, 1 · 2차는 결재선에서 맡은 가장 높은 단계
UPDATE employees SET leave_approve_level = NULL WHERE leave_approve_level IN (1, 2);
UPDATE employees e SET leave_approve_level = m.lv
FROM (SELECT employee_id, max(step) AS lv FROM leave_approval_line_members GROUP BY employee_id) m
WHERE e.id = m.employee_id AND COALESCE(e.leave_approve_level, 0) < 3;

-- 확인용
-- SELECT l.name, m.step, e.name FROM leave_approval_line_members m JOIN leave_approval_lines l ON l.id = m.line_id JOIN employees e ON e.id = m.employee_id ORDER BY l.sort, m.step;
-- SELECT l.name AS 결재선, string_agg(e.name, ', ' ORDER BY e.name) FROM employees e LEFT JOIN leave_approval_lines l ON l.id = e.leave_line_id WHERE e.is_active AND e.auth_user_id IS NOT NULL GROUP BY 1;
-- SELECT name, leave_approve_level FROM employees WHERE leave_approve_level IS NOT NULL ORDER BY 2 DESC;
