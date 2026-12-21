-- =====================================================
-- 213_employee_company.sql
-- 인사·총무 트랙 — 직원 소속 법인 (2026-12-21 사용자 결정: '요아럽'은 별도 법인(자회사)이지만 다올커머스가 인사 · 총무를 함께 관리)
--
-- employees.company — 'daol'(다올커머스, 기본) | 'yoalab'(요아럽, 자회사).
-- 계정 관리 목록의 직원 탭이 법인 → 팀 순으로 묶는다. 앞으로 4대보험 · 퇴직연금 · 연차 등 법인별로 나눠 볼 때의 기준.
-- 기존 직원은 모두 다올커머스로 시작하고, 팀 이름에 '요아럽'이 들어간 직원만 요아럽으로 채운다 — 나머지는 계정 관리 › 수정에서 고른다.
-- =====================================================

ALTER TABLE employees ADD COLUMN IF NOT EXISTS company TEXT NOT NULL DEFAULT 'daol';
DO $$ BEGIN
  ALTER TABLE employees ADD CONSTRAINT employees_company_check CHECK (company IN ('daol', 'yoalab'));
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
COMMENT ON COLUMN employees.company IS '소속 법인 (213) — daol 다올커머스 · yoalab 요아럽(자회사, 인사 · 총무는 다올커머스가 함께 관리)';

UPDATE employees SET company = 'yoalab' WHERE company = 'daol' AND team ILIKE '%요아럽%';

-- 확인용
-- SELECT company, count(*) FROM employees GROUP BY 1;
-- SELECT name, team FROM employees WHERE company = 'yoalab';
