-- =====================================================
-- 210_employee_resignations.sql
-- 인사·총무 트랙 — 퇴사 처리 (2026-12-03 사용자 요청 → 시안 docs/mockups/퇴사처리_시안.html 기준 승인)
--
-- 1) employees.resign_date — 퇴사일. 등록되면 퇴사일 당일까지 로그인, 다음 날부터 차단(아르바이트 work_end 와 같은 방식).
-- 2) employee_resignations — 퇴사 처리 1회 = 1행. 퇴사 정보 · 연차 정산 스냅숏 · 업무 정리 · 노무 체크 · 확정/취소.
--    재입사 후 다시 퇴사하면 새 행 — 이전 기록은 남는다. 확정한 정산 숫자는 원장이 바뀌어도 그대로(원본 보존).
-- 3) v_employee_has_records — 직원별 업무 기록 존재 여부. 기록이 있는 직원은 삭제를 막고 퇴사 처리만 한다
--    (employees 삭제 시 근태 · 휴가 · 연차 원장 · 업무일지 · 담당 이력이 ON DELETE CASCADE 로 함께 지워지기 때문 — 법정 보존 3년).
-- (209 는 연차 입사일 기준 전환용으로 비워 둔다.)
-- =====================================================

ALTER TABLE employees ADD COLUMN IF NOT EXISTS resign_date DATE;
COMMENT ON COLUMN employees.resign_date IS '퇴사일 (210). 퇴사일 다음 날부터 로그인 차단. 퇴사 예정 취소 시 NULL';

CREATE TABLE IF NOT EXISTS employee_resignations (
  id               UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  employee_id      UUID NOT NULL REFERENCES employees(id) ON DELETE RESTRICT,
  status           TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'done', 'canceled')),
  step             SMALLINT NOT NULL DEFAULT 1 CHECK (step BETWEEN 1 AND 4),   -- 마지막으로 저장한 단계 (이어서 하기)
  resign_date      DATE NOT NULL,
  last_work_date   DATE,
  reason           TEXT CHECK (reason IS NULL OR reason IN ('voluntary', 'recommended', 'contract_end', 'retirement', 'other')),
  letter_date      DATE,          -- 사직서 접수일
  memo             TEXT,
  past_grant_total NUMERIC(6,1),  -- 2025년 이전 실제 부여 합계(손 입력) — 회계연도 기준 차액 계산용
  settlement       JSONB,         -- 확정 시 연차 정산 스냅숏 {year, base, comp, used, remainBase, remainComp, over, legalTotal, fiscalTotal, diff, payDays}
  cleanup          JSONB,         -- 확정 시 업무 정리 스냅숏 {vendors, requests, futureLeaves, consultations, approveLevel, override_note}
  checklist        JSONB NOT NULL DEFAULT '{}'::jsonb,   -- 노무 체크 {key: 'YYYY-MM-DD 체크 시각'} — 확정 후에도 체크 가능
  created_by       UUID REFERENCES employees(id) ON DELETE SET NULL,
  created_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
  confirmed_by     UUID REFERENCES employees(id) ON DELETE SET NULL,
  confirmed_at     TIMESTAMPTZ,
  canceled_by      UUID REFERENCES employees(id) ON DELETE SET NULL,
  canceled_at      TIMESTAMPTZ,
  cancel_note      TEXT
);
-- 진행 중(draft) 퇴사 처리는 직원당 하나
CREATE UNIQUE INDEX IF NOT EXISTS uq_resign_draft ON employee_resignations(employee_id) WHERE status = 'draft';
CREATE INDEX IF NOT EXISTS idx_resign_employee ON employee_resignations(employee_id, created_at DESC);
ALTER TABLE employee_resignations ENABLE ROW LEVEL SECURITY;   -- 정책 없음 = 서비스 키(API)로만

COMMENT ON TABLE employee_resignations IS '퇴사 처리 기록 (210) — 1행 = 퇴사 1회. draft 진행 중 · done 확정 · canceled 예정 취소';

-- 직원별 업무 기록 존재 여부 (삭제 제한 판정)
CREATE OR REPLACE VIEW v_employee_has_records AS
SELECT e.id AS employee_id,
  (EXISTS (SELECT 1 FROM attendance_records x WHERE x.employee_id = e.id)
   OR EXISTS (SELECT 1 FROM attendance_leaves x WHERE x.employee_id = e.id)
   OR EXISTS (SELECT 1 FROM attendance_leave_grants x WHERE x.employee_id = e.id)
   OR EXISTS (SELECT 1 FROM erp_work_logs x WHERE x.employee_id = e.id)
   OR EXISTS (SELECT 1 FROM vendor_staff x WHERE x.employee_id = e.id)
   OR EXISTS (SELECT 1 FROM erp_consultations x WHERE x.employee_id = e.id)
   OR EXISTS (SELECT 1 FROM employee_resignations x WHERE x.employee_id = e.id)) AS has_records
FROM employees e;

COMMENT ON VIEW v_employee_has_records IS '직원별 업무 기록 존재 여부 (210) — true 면 삭제 대신 퇴사 처리';
