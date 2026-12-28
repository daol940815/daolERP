-- =====================================================
-- 214_payroll_dc_payments.sql
-- 인사·총무 트랙 — 월별 급여대장 · DC 납입 내역 · 급여 담당 (2026-12-22 사용자 승인 — 시안 docs/mockups/급여대장_DC납입_시안.html, 권장안대로)
--
-- 배경: DC 부담금(그 해 임금총액 ÷ 12)의 임금총액은 '실제 지급한 임금'이다. 212는 월급 이력(계약 월급 · 일할)으로 추정해
--       연장근로수당처럼 달마다 다른 지급 · 입사 달 실지급이 빠졌다. 매달 실제 지급액을 적는 급여대장을 원천으로 바꾼다.
--       대장이 없는 달은 지금처럼 월급 이력으로 추정한다(화면에 '추정' 표시). 모든 직원은 입사일부터 DC(가입 전 근속 처리 없음).
--
-- 1) payroll_months      — 급여대장: 직원 × 지급 월 1줄. 임금 9항목(합 = 임금총액) + 비임금(참고, 합계 제외) + 휴직 표시(기록만, 계산식은 분모 12 고정).
--                          고치면 그 자리에서 바꾸고 이력(payroll_month_logs)에 전 · 후 값을 남긴다. 지우면 취소 상태 + 사유.
-- 2) dc_payments         — DC 납입 내역: 건별(주기 무관). 통장 출금 1건을 여러 직원에 나눠 연결할 수 있다(transaction_id).
--                          212의 연도 합계 칸(dc_contributions.paid_amount)은 1건씩 옮기고 칸은 남겨 둔다(되돌리기용 — 화면은 더 쓰지 않음).
-- 3) employees.salary_manager — 급여 담당. 마스터가 계정 관리에서 지정. 급여 · 퇴직연금은 마스터 또는 급여 담당만(lib/salary-access.ts).
-- 4) v_employee_has_records 에 급여대장 · 납입 내역 추가(삭제 방지).
-- 금액은 원 단위 정수(BIGINT). RLS 켜고 정책 없음 — 서버(서비스 키)만 읽는다(212와 같음).
-- =====================================================

-- ── 1) 급여대장 ─────────────────────────────────────
CREATE TABLE IF NOT EXISTS payroll_months (
  id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  employee_id   UUID NOT NULL REFERENCES employees(id) ON DELETE RESTRICT,
  pay_month     DATE NOT NULL CHECK (EXTRACT(DAY FROM pay_month) = 1),   -- 지급 월(그 달 1일)
  base_pay      BIGINT NOT NULL DEFAULT 0,   -- 기본급
  overtime_pay  BIGINT NOT NULL DEFAULT 0,   -- 연장근로수당
  night_pay     BIGINT NOT NULL DEFAULT 0,   -- 야간근로수당
  holiday_pay   BIGINT NOT NULL DEFAULT 0,   -- 휴일근로수당
  position_pay  BIGINT NOT NULL DEFAULT 0,   -- 직책수당
  bonus_pay     BIGINT NOT NULL DEFAULT 0,   -- 정기상여
  leave_pay     BIGINT NOT NULL DEFAULT 0,   -- 연차수당(퇴사 정산 연차수당 포함)
  meal_pay      BIGINT NOT NULL DEFAULT 0,   -- 식대(임금성 — 비과세여도 임금)
  other_wage    BIGINT NOT NULL DEFAULT 0,   -- 기타임금
  non_wage      BIGINT NOT NULL DEFAULT 0,   -- 비임금(실비변상 · 경조사비 · 순수 복리후생) — 참고, 임금총액에서 제외
  on_leave      BOOLEAN NOT NULL DEFAULT false,   -- 휴직한 달 표시(기록만)
  paid_on       DATE,                        -- 지급일(선택)
  memo          TEXT,
  source        TEXT NOT NULL DEFAULT 'manual' CHECK (source IN ('manual', 'upload', 'fill')),
  status        TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'canceled')),
  created_by    UUID REFERENCES employees(id) ON DELETE SET NULL,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_by    UUID REFERENCES employees(id) ON DELETE SET NULL,
  updated_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  canceled_by   UUID REFERENCES employees(id) ON DELETE SET NULL,
  canceled_at   TIMESTAMPTZ,
  cancel_note   TEXT
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_payroll_months_active ON payroll_months(employee_id, pay_month) WHERE status = 'active';
CREATE INDEX IF NOT EXISTS idx_payroll_months_month ON payroll_months(pay_month);
ALTER TABLE payroll_months ENABLE ROW LEVEL SECURITY;
COMMENT ON TABLE payroll_months IS '급여대장 — 직원 × 지급 월 실지급 (214). DC 부담금 임금총액 원천. 마스터 · 급여 담당만';

CREATE TABLE IF NOT EXISTS payroll_month_logs (
  id           UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  payroll_id   UUID NOT NULL REFERENCES payroll_months(id) ON DELETE CASCADE,
  action       TEXT NOT NULL CHECK (action IN ('create', 'update', 'cancel')),
  before_state JSONB,
  after_state  JSONB,
  note         TEXT,
  source       TEXT,
  changed_by   UUID REFERENCES employees(id) ON DELETE SET NULL,
  changed_at   TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_payroll_month_logs_row ON payroll_month_logs(payroll_id, changed_at);
ALTER TABLE payroll_month_logs ENABLE ROW LEVEL SECURITY;

-- ── 2) DC 납입 내역 ──────────────────────────────────
CREATE TABLE IF NOT EXISTS dc_payments (
  id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  employee_id     UUID NOT NULL REFERENCES employees(id) ON DELETE RESTRICT,
  year            SMALLINT NOT NULL CHECK (year BETWEEN 2000 AND 2100),   -- 귀속 연도
  paid_on         DATE,                       -- 납입일 (212에서 옮긴 줄은 비어 있을 수 있음)
  amount          BIGINT NOT NULL CHECK (amount <> 0),   -- 정정 · 환급은 마이너스
  institution     TEXT,
  transaction_id  UUID REFERENCES transactions(id) ON DELETE SET NULL,   -- 통장 출금(선택) — 출금 1건 : 납입 N건
  memo            TEXT,
  source          TEXT NOT NULL DEFAULT 'manual' CHECK (source IN ('manual', 'bank', 'migrated')),
  status          TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'canceled')),
  created_by      UUID REFERENCES employees(id) ON DELETE SET NULL,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  canceled_by     UUID REFERENCES employees(id) ON DELETE SET NULL,
  canceled_at     TIMESTAMPTZ,
  cancel_note     TEXT
);
CREATE INDEX IF NOT EXISTS idx_dc_payments_emp_year ON dc_payments(employee_id, year) WHERE status = 'active';
CREATE INDEX IF NOT EXISTS idx_dc_payments_tx ON dc_payments(transaction_id) WHERE transaction_id IS NOT NULL;
ALTER TABLE dc_payments ENABLE ROW LEVEL SECURITY;
COMMENT ON TABLE dc_payments IS 'DC 퇴직연금 납입 내역 — 건별 (214). 그 해 실제 납입 = 유효 줄 합계';

-- 212 연도 합계 칸 → 1건씩 (다시 실행해도 한 번만)
INSERT INTO dc_payments (employee_id, year, paid_on, amount, memo, source)
SELECT c.employee_id, c.year, c.paid_on, c.paid_amount, '212 연도 합계 칸에서 옮김', 'migrated'
FROM dc_contributions c
WHERE c.paid_amount IS NOT NULL AND c.paid_amount <> 0
  AND NOT EXISTS (SELECT 1 FROM dc_payments p WHERE p.employee_id = c.employee_id AND p.year = c.year AND p.source = 'migrated');

-- ── 3) 급여 담당 ─────────────────────────────────────
ALTER TABLE employees ADD COLUMN IF NOT EXISTS salary_manager BOOLEAN NOT NULL DEFAULT false;
COMMENT ON COLUMN employees.salary_manager IS '급여 담당 (214) — 마스터가 지정. 급여 · 퇴직연금 화면(급여 이력 · 급여대장 · DC 부담금 · 납입 내역)을 보고 입력';

-- ── 4) 삭제 방지 뷰 ──────────────────────────────────
CREATE OR REPLACE VIEW v_employee_has_records AS
SELECT e.id AS employee_id,
  (EXISTS (SELECT 1 FROM attendance_records x WHERE x.employee_id = e.id)
   OR EXISTS (SELECT 1 FROM attendance_leaves x WHERE x.employee_id = e.id)
   OR EXISTS (SELECT 1 FROM attendance_leave_grants x WHERE x.employee_id = e.id)
   OR EXISTS (SELECT 1 FROM erp_work_logs x WHERE x.employee_id = e.id)
   OR EXISTS (SELECT 1 FROM vendor_staff x WHERE x.employee_id = e.id)
   OR EXISTS (SELECT 1 FROM erp_consultations x WHERE x.employee_id = e.id)
   OR EXISTS (SELECT 1 FROM employee_resignations x WHERE x.employee_id = e.id)
   OR EXISTS (SELECT 1 FROM parttime_terms x WHERE x.employee_id = e.id)
   OR EXISTS (SELECT 1 FROM employee_pay_terms x WHERE x.employee_id = e.id)
   OR EXISTS (SELECT 1 FROM dc_contributions x WHERE x.employee_id = e.id)
   OR EXISTS (SELECT 1 FROM payroll_months x WHERE x.employee_id = e.id)
   OR EXISTS (SELECT 1 FROM dc_payments x WHERE x.employee_id = e.id)) AS has_records
FROM employees e;

-- ── 확인 (실행 후 결과를 알려 주세요) ──────────────────────
-- 한 문장 — SQL 편집기는 마지막 결과만 보여 준다
SELECT
  (SELECT count(*) FROM information_schema.tables WHERE table_name IN ('payroll_months', 'payroll_month_logs', 'dc_payments')) AS 새_표_3,
  (SELECT count(*) FROM information_schema.columns WHERE table_name = 'employees' AND column_name = 'salary_manager') AS 급여담당_칸_1,
  (SELECT count(*) FROM dc_contributions WHERE paid_amount IS NOT NULL AND paid_amount <> 0) AS 옮길_212_납입,
  (SELECT count(*) FROM dc_payments WHERE source = 'migrated') AS 옮긴_납입,
  (SELECT COALESCE(sum(paid_amount), 0) FROM dc_contributions WHERE paid_amount IS NOT NULL) AS 납입합계_212,
  (SELECT COALESCE(sum(amount), 0) FROM dc_payments WHERE source = 'migrated') AS 납입합계_옮긴것;
