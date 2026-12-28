-- =====================================================
-- 212_employee_pay_dc.sql
-- 인사·총무 트랙 — 급여 이력 · DC 퇴직연금 부담금 (2026-12-21 사용자 승인 — 시안 docs/mockups/연봉이력_DC정산_시안.html)
--
-- 배경: 퇴직급여 제도 = DC형(확정기여형, 임원 포함 전원). 회사는 해마다 '그 해 임금총액 ÷ 12' 이상을 DC 계좌에 넣고,
--       퇴사 때는 미납분을 퇴사 후 14일 안에 넣는다. 과거 급여 · 납입 기록이 ERP에 없어 회사 급여 표(직원 × 연도별 월급)를 올려 계산한다.
--
-- 1) employee_pay_terms — 월급(세전) 이력. 1행 = '이 날부터 월급 얼마'. 다음 행이 나올 때까지 적용.
--    지우지 않고 취소 상태로(사유). 같은 직원 · 같은 적용일의 유효 행은 1개.
-- 2) dc_contributions — 직원 × 귀속 연도: 월급 외 지급(상여 · 연차수당 등) · 실제 납입(퇴직연금 사업자 내역 기준, 손 입력).
--    부담금 · 미납은 저장하지 않고 그때 계산한다(lib/dc-pension.ts).
-- 3) employee_resignations.dc_settlement — 퇴사 확정 때 DC 정산 스냅숏.
-- 4) v_employee_has_records 에 급여 이력 추가(삭제 방지).
-- 금액은 원 단위 정수(BIGINT). 화면 · API는 급여 열람(can_view_salary) + 인사 · 총무 권한자만.
-- =====================================================

CREATE TABLE IF NOT EXISTS employee_pay_terms (
  id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  employee_id     UUID NOT NULL REFERENCES employees(id) ON DELETE RESTRICT,
  effective_from  DATE NOT NULL,
  monthly_pay     BIGINT NOT NULL CHECK (monthly_pay >= 0),   -- 월급(세전) 합계 — 연봉 = × 12
  base_pay        BIGINT,          -- 구성(선택): 기본급
  nontax_pay      BIGINT,          -- 구성(선택): 비과세(식대 · 차량유지비 등)
  other_pay       BIGINT,          -- 구성(선택): 그 밖(성과급 등)
  memo            TEXT,
  source          TEXT NOT NULL DEFAULT 'manual' CHECK (source IN ('manual', 'upload')),
  status          TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'canceled')),
  created_by      UUID REFERENCES employees(id) ON DELETE SET NULL,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  canceled_by     UUID REFERENCES employees(id) ON DELETE SET NULL,
  canceled_at     TIMESTAMPTZ,
  cancel_note     TEXT
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_employee_pay_terms_active ON employee_pay_terms(employee_id, effective_from) WHERE status = 'active';
CREATE INDEX IF NOT EXISTS idx_employee_pay_terms_emp ON employee_pay_terms(employee_id, effective_from);
ALTER TABLE employee_pay_terms ENABLE ROW LEVEL SECURITY;
COMMENT ON TABLE employee_pay_terms IS '직원 월급(세전) 이력 (212) — DC 퇴직연금 부담금 계산 원천. 급여 열람 권한자만';

CREATE TABLE IF NOT EXISTS dc_contributions (
  id           UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  employee_id  UUID NOT NULL REFERENCES employees(id) ON DELETE RESTRICT,
  year         SMALLINT NOT NULL CHECK (year BETWEEN 2000 AND 2100),
  extra_pay    BIGINT NOT NULL DEFAULT 0,   -- 월급 외 지급 합계(상여 · 연차수당 · 기타 수당) — 임금총액에 더함
  extra_note   TEXT,
  paid_amount  BIGINT,                      -- 실제 납입 합계(퇴직연금 사업자 납입 내역 기준). NULL = 아직 모름
  paid_on      DATE,                        -- 마지막 납입일(선택)
  memo         TEXT,
  updated_by   UUID REFERENCES employees(id) ON DELETE SET NULL,
  updated_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (employee_id, year)
);
ALTER TABLE dc_contributions ENABLE ROW LEVEL SECURITY;
COMMENT ON TABLE dc_contributions IS 'DC 퇴직연금 연도별 월급 외 지급 · 실제 납입 (212). 부담금 · 미납은 계산값(저장 안 함)';

ALTER TABLE employee_resignations ADD COLUMN IF NOT EXISTS dc_settlement JSONB;
COMMENT ON COLUMN employee_resignations.dc_settlement IS '퇴사 확정 때 DC 퇴직연금 정산 스냅숏 (212) {rows[], total, paid, unpaid, due}';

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
   OR EXISTS (SELECT 1 FROM dc_contributions x WHERE x.employee_id = e.id)) AS has_records
FROM employees e;

-- 확인용
-- SELECT table_name FROM information_schema.tables WHERE table_name IN ('employee_pay_terms', 'dc_contributions');   -- 2개
-- SELECT column_name FROM information_schema.columns WHERE table_name = 'employee_resignations' AND column_name = 'dc_settlement';
