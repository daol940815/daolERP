-- =====================================================
-- 209_leave_hire_basis.sql
-- 인사·총무 트랙 — 연차 입사일 기준 전환 (2026-12-16 대표 승인, 2027-01-01 시행)
--
-- 시안 docs/mockups/연차_입사일기준_시안.html · 결정 docs/hr-track.md "2026-12-16 대표 승인".
-- 1) 부여 원장에 산정 기간(period_start ~ period_end) — 잔여를 "연도"가 아니라 "기간"으로 센다.
--    기존 부여(2026 회계연도 · 엑셀 이관)는 그해 1/1 ~ 12/31 기간으로 채운다.
-- 2) 구분 추가: transition(전환 비례 — 2027-01-01 한 번) · monthly(1년 미만 월 발생).
-- 기간 계산 규칙은 lib/leave-period.ts. year 칸은 남겨 두고 "기간 시작일의 연도"로 쓴다.
-- =====================================================

ALTER TABLE attendance_leave_grants ADD COLUMN IF NOT EXISTS period_start DATE;
ALTER TABLE attendance_leave_grants ADD COLUMN IF NOT EXISTS period_end DATE;

UPDATE attendance_leave_grants
   SET period_start = make_date(year, 1, 1), period_end = make_date(year, 12, 31)
 WHERE period_start IS NULL;

ALTER TABLE attendance_leave_grants DROP CONSTRAINT IF EXISTS attendance_leave_grants_kind_check;
ALTER TABLE attendance_leave_grants ADD CONSTRAINT attendance_leave_grants_kind_check
  CHECK (kind IN ('base', 'comp', 'carry', 'adjust', 'transition', 'monthly'));

ALTER TABLE attendance_leave_grants DROP CONSTRAINT IF EXISTS attendance_leave_grants_period_check;
ALTER TABLE attendance_leave_grants ADD CONSTRAINT attendance_leave_grants_period_check
  CHECK (period_start IS NULL OR period_end IS NULL OR period_end >= period_start);

CREATE INDEX IF NOT EXISTS idx_leave_grants_emp_period ON attendance_leave_grants(employee_id, period_start) WHERE status = 'active';

COMMENT ON COLUMN attendance_leave_grants.period_start IS '산정 기간 시작 (209). 2026년까지 1/1, 2027-01-01부터 입사일 기준 — 전환 기간 · 기념일 기간 · 1년 미만 첫 기간';
COMMENT ON COLUMN attendance_leave_grants.period_end IS '산정 기간 끝 (209). 끝나면 기본 잔여는 소멸 · 수당 대상, 보상 잔여는 다음 기간으로 이월';
