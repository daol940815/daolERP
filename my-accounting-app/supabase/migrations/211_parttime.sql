-- =====================================================
-- 211_parttime.sql
-- 인사·총무 트랙 — 아르바이트 관리 1단계 (2026-12-17 사용자 기획 승인 · 시안 docs/mockups/아르바이트관리_시안.html 확인)
--
-- 흐름: 시즌 모집 → 지원자 → 면접 → 합격 [계정 만들기](employees 1행 + 근무 조건 1건) → 출퇴근(기존 attendance_records 원본 그대로)
--       → 날짜별 인정 시간 · 담당 직원 확인(parttime_work_days) → 정산서 확정(parttime_settlements, 계산 내역 저장) → 지급 기록 · 임금명세서.
--
-- 원칙: 출퇴근 원본(attendance_records)은 고치지 않는다 — 확인 때의 시각을 함께 저장해 원본이 나중에 바뀌면 '다시 확인'으로 알린다.
--       확정한 정산서는 그 순간의 계산 내역 · 요율을 통째로 저장한다(요율이 바뀌어도 지급 근거가 남음). 다시 정산하면 새 판.
--       요율 · 기준 금액은 코드에 박지 않고 parttime_pay_policy(1행)에 둔다.
--       계좌번호 · 주민등록번호는 암호문만(PAYMENT_ENC_KEY, lib/payment-crypto.ts) + 가려진 번호. 전체 보기 = 열람 기록.
--       지원자 정보는 합격 여부와 상관없이 3년 보관 후 파기(연락처 · 생년월일 · 메모를 지우고 이름 · 결과만 남김).
-- 테이블은 정책 없는 RLS — 서비스 키(API)로만 읽고 쓴다.
-- =====================================================

-- 1) 시즌(모집 단위)
CREATE TABLE IF NOT EXISTS parttime_seasons (
  id             UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  name           TEXT NOT NULL,                       -- 예: 27 설
  start_date     DATE NOT NULL,
  end_date       DATE NOT NULL,
  headcount      INT  NOT NULL DEFAULT 0 CHECK (headcount >= 0),
  hourly_rate    INT  NOT NULL CHECK (hourly_rate > 0),
  work_start     TIME NOT NULL DEFAULT '09:00',
  work_end       TIME NOT NULL DEFAULT '18:00',
  duties         TEXT,
  supervisor_id  UUID REFERENCES employees(id) ON DELETE SET NULL,   -- 기본 담당 직원
  memo           TEXT,
  closed         BOOLEAN NOT NULL DEFAULT false,
  created_by     UUID REFERENCES employees(id) ON DELETE SET NULL,
  created_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
  CHECK (end_date >= start_date)
);
ALTER TABLE parttime_seasons ENABLE ROW LEVEL SECURITY;
COMMENT ON TABLE parttime_seasons IS '아르바이트 모집 시즌 (211)';

-- 2) 지원자
CREATE TABLE IF NOT EXISTS parttime_applicants (
  id           UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  season_id    UUID NOT NULL REFERENCES parttime_seasons(id) ON DELETE RESTRICT,
  name         TEXT NOT NULL,
  phone        TEXT,
  birth_date   DATE,
  source       TEXT,             -- 지원 경로(알바 사이트 · 지인 소개 · 재지원 · 기타)
  wish         TEXT,             -- 희망 근무(기간 · 요일 · 시간대)
  memo         TEXT,
  status       TEXT NOT NULL DEFAULT 'new'
    CHECK (status IN ('new', 'scheduled', 'pass', 'fail', 'hold', 'withdrawn', 'no_contact')),
  consent_at   TIMESTAMPTZ,      -- 개인정보 수집 · 3년 보관 안내에 동의 받은 시각(등록자가 확인)
  employee_id  UUID REFERENCES employees(id) ON DELETE SET NULL,     -- 계정을 만들거나 다시 연 직원
  purge_after  DATE NOT NULL DEFAULT ((now() AT TIME ZONE 'Asia/Seoul')::date + INTERVAL '3 years')::date,
  purged_at    TIMESTAMPTZ,      -- 보관 기간이 지나 개인정보를 지운 시각
  created_by   UUID REFERENCES employees(id) ON DELETE SET NULL,
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at   TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_pt_applicants_season ON parttime_applicants(season_id);
CREATE INDEX IF NOT EXISTS idx_pt_applicants_phone  ON parttime_applicants(phone) WHERE phone IS NOT NULL;
ALTER TABLE parttime_applicants ENABLE ROW LEVEL SECURITY;
COMMENT ON TABLE parttime_applicants IS '아르바이트 지원자 (211) — 3년 보관 후 개인정보 파기(purged_at)';

-- 3) 면접 기록 (지원자당 여러 번 가능 — 화면은 마지막 기록을 고친다)
CREATE TABLE IF NOT EXISTS parttime_interviews (
  id                UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  applicant_id      UUID NOT NULL REFERENCES parttime_applicants(id) ON DELETE CASCADE,
  interview_at      TIMESTAMPTZ,
  interviewer_ids   UUID[] NOT NULL DEFAULT '{}',
  availability      TEXT CHECK (availability IS NULL OR availability IN ('all', 'partial', 'none')),
  unavailable_note  TEXT,
  score_experience  TEXT CHECK (score_experience IS NULL OR score_experience IN ('high', 'mid', 'low')),
  score_computer    TEXT CHECK (score_computer   IS NULL OR score_computer   IN ('high', 'mid', 'low')),
  score_attitude    TEXT CHECK (score_attitude   IS NULL OR score_attitude   IN ('high', 'mid', 'low')),
  memo              TEXT,
  created_by        UUID REFERENCES employees(id) ON DELETE SET NULL,
  created_at        TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at        TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_pt_interviews_applicant ON parttime_interviews(applicant_id, created_at DESC);
ALTER TABLE parttime_interviews ENABLE ROW LEVEL SECURITY;

-- 4) 근무 조건 (시즌마다 1건 — 재고용은 같은 직원에 새 행)
CREATE TABLE IF NOT EXISTS parttime_terms (
  id             UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  employee_id    UUID NOT NULL REFERENCES employees(id) ON DELETE RESTRICT,
  season_id      UUID REFERENCES parttime_seasons(id) ON DELETE SET NULL,
  applicant_id   UUID REFERENCES parttime_applicants(id) ON DELETE SET NULL,
  start_date     DATE NOT NULL,
  end_date       DATE NOT NULL,
  hourly_rate    INT  NOT NULL CHECK (hourly_rate > 0),
  work_start     TIME NOT NULL DEFAULT '09:00',
  work_end       TIME NOT NULL DEFAULT '18:00',
  break_start    TIME DEFAULT '12:00',
  break_end      TIME DEFAULT '13:00',
  work_days      SMALLINT[] NOT NULL DEFAULT '{1,2,3,4,5}',   -- 근무 요일(0=일 … 6=토)
  supervisor_id  UUID REFERENCES employees(id) ON DELETE SET NULL,   -- 담당 직원 = 근무 확인
  duties         TEXT,
  canceled_at    TIMESTAMPTZ,       -- 잘못 만든 근무 조건(정산 전) 취소
  created_by     UUID REFERENCES employees(id) ON DELETE SET NULL,
  created_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
  CHECK (end_date >= start_date),
  CHECK (work_end > work_start)
);
CREATE INDEX IF NOT EXISTS idx_pt_terms_employee   ON parttime_terms(employee_id, start_date DESC);
CREATE INDEX IF NOT EXISTS idx_pt_terms_season     ON parttime_terms(season_id);
CREATE INDEX IF NOT EXISTS idx_pt_terms_supervisor ON parttime_terms(supervisor_id) WHERE canceled_at IS NULL;
ALTER TABLE parttime_terms ENABLE ROW LEVEL SECURITY;
COMMENT ON TABLE parttime_terms IS '아르바이트 근무 조건 (211) — 시급 · 시간대 · 휴게 · 근무 요일 · 담당 직원';

-- 5) 날짜별 인정 시간 · 확인 (출퇴근 원본 위의 해석)
CREATE TABLE IF NOT EXISTS parttime_work_days (
  id                UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  term_id           UUID NOT NULL REFERENCES parttime_terms(id) ON DELETE CASCADE,
  employee_id       UUID NOT NULL REFERENCES employees(id) ON DELETE RESTRICT,
  work_date         DATE NOT NULL,
  regular_min       INT NOT NULL DEFAULT 0 CHECK (regular_min >= 0),    -- 계약 시간 안 인정 분
  overtime_min      INT NOT NULL DEFAULT 0 CHECK (overtime_min >= 0),   -- 계약 시간 밖 인정 분(연장 가산 대상)
  night_min         INT NOT NULL DEFAULT 0 CHECK (night_min >= 0),      -- 22:00~06:00 분(야간 가산 대상)
  break_min         INT NOT NULL DEFAULT 0 CHECK (break_min >= 0),
  overtime_approved BOOLEAN NOT NULL DEFAULT false,
  adjusted          BOOLEAN NOT NULL DEFAULT false,                     -- 사람이 인정 시간을 고침
  adjust_note       TEXT,
  src_check_in      TIMESTAMPTZ,      -- 확인할 때의 원본 시각(원본이 바뀌면 다시 확인)
  src_check_out     TIMESTAMPTZ,
  confirmed_by      UUID REFERENCES employees(id) ON DELETE SET NULL,
  confirmed_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (employee_id, work_date)
);
CREATE INDEX IF NOT EXISTS idx_pt_work_days_term ON parttime_work_days(term_id, work_date);
ALTER TABLE parttime_work_days ENABLE ROW LEVEL SECURITY;
COMMENT ON TABLE parttime_work_days IS '아르바이트 날짜별 인정 시간 · 담당 직원 확인 (211) — 행이 있으면 확인됨';

-- 6) 정산서 (확정분만 저장 — 작성 중은 화면에서 계산)
CREATE TABLE IF NOT EXISTS parttime_settlements (
  id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  term_id         UUID NOT NULL REFERENCES parttime_terms(id) ON DELETE RESTRICT,
  employee_id     UUID NOT NULL REFERENCES employees(id) ON DELETE RESTRICT,
  version         INT  NOT NULL DEFAULT 1,
  period_start    DATE NOT NULL,
  period_end      DATE NOT NULL,
  detail          JSONB NOT NULL,     -- 계산 내역 전체(날짜별 · 주별 · 항목 · 공제 · 요율 스냅숏)
  gross           INT NOT NULL,
  deduction_total INT NOT NULL,
  net             INT NOT NULL,
  status          TEXT NOT NULL DEFAULT 'confirmed' CHECK (status IN ('confirmed', 'superseded')),
  confirmed_by    UUID REFERENCES employees(id) ON DELETE SET NULL,
  confirmed_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  paid_on         DATE,
  paid_amount     INT,
  paid_memo       TEXT,
  paid_by         UUID REFERENCES employees(id) ON DELETE SET NULL,
  paid_at         TIMESTAMPTZ,
  sent_at         TIMESTAMPTZ,       -- 명세서를 보냈다고 표시한 시각(문자 · 메신저로 보낸 뒤 [보냄 표시])
  sent_by         UUID REFERENCES employees(id) ON DELETE SET NULL,
  UNIQUE (term_id, version)
);
CREATE INDEX IF NOT EXISTS idx_pt_settlements_employee ON parttime_settlements(employee_id, confirmed_at DESC);
ALTER TABLE parttime_settlements ENABLE ROW LEVEL SECURITY;
COMMENT ON TABLE parttime_settlements IS '아르바이트 정산서 (211) — 확정 시 계산 내역 저장, 재정산 = 새 판(이전 판 superseded)';

-- 7) 급여 정보(계좌 · 주민등록번호) — 암호문 + 가려진 번호
CREATE TABLE IF NOT EXISTS parttime_pay_info (
  employee_id     UUID PRIMARY KEY REFERENCES employees(id) ON DELETE RESTRICT,
  bank_name       TEXT,
  account_enc     TEXT,
  account_masked  TEXT,
  account_holder  TEXT,
  rrn_enc         TEXT,
  rrn_masked      TEXT,
  updated_by      UUID REFERENCES employees(id) ON DELETE SET NULL,
  updated_at      TIMESTAMPTZ NOT NULL DEFAULT now()
);
ALTER TABLE parttime_pay_info ENABLE ROW LEVEL SECURITY;

CREATE TABLE IF NOT EXISTS parttime_pay_info_views (
  id           UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  employee_id  UUID NOT NULL REFERENCES employees(id) ON DELETE RESTRICT,   -- 누구의 정보를
  viewer_id    UUID REFERENCES employees(id) ON DELETE SET NULL,            -- 누가
  field        TEXT NOT NULL CHECK (field IN ('account', 'rrn')),
  viewed_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_pt_pay_info_views ON parttime_pay_info_views(employee_id, viewed_at DESC);
ALTER TABLE parttime_pay_info_views ENABLE ROW LEVEL SECURITY;
COMMENT ON TABLE parttime_pay_info_views IS '아르바이트 계좌 · 주민번호 전체 보기 기록 (211)';

-- 8) 설정값 (1행)
CREATE TABLE IF NOT EXISTS parttime_pay_policy (
  id                    SMALLINT PRIMARY KEY DEFAULT 1 CHECK (id = 1),
  min_wage              INT     NOT NULL DEFAULT 10700,     -- 2027 최저임금(보도 기준 — 고시 확인)
  min_wage_year         INT     NOT NULL DEFAULT 2027,
  overtime_rate         NUMERIC NOT NULL DEFAULT 0.5,       -- 계약 시간 밖 근무 가산
  night_rate            NUMERIC NOT NULL DEFAULT 0.5,       -- 22:00~06:00 가산
  holiday_rate          NUMERIC NOT NULL DEFAULT 0.5,       -- 공휴일 · 일요일 8시간까지
  holiday_over8_rate    NUMERIC NOT NULL DEFAULT 1.0,       -- 공휴일 · 일요일 8시간 넘는 시간
  weekly_holiday_min_hours NUMERIC NOT NULL DEFAULT 15,     -- 주휴수당: 주 소정근로 이 시간 이상 + 개근
  last_week_holiday     TEXT    NOT NULL DEFAULT 'ask' CHECK (last_week_holiday IN ('ask', 'pay', 'skip')),   -- 근무 마지막 주 주휴
  daily_deduction       INT     NOT NULL DEFAULT 150000,    -- 일용근로소득 일 공제
  income_tax_rate       NUMERIC NOT NULL DEFAULT 0.06,
  tax_credit_rate       NUMERIC NOT NULL DEFAULT 0.55,      -- 산출세액 공제 → 실효 2.7%
  local_tax_rate        NUMERIC NOT NULL DEFAULT 0.1,
  min_tax               INT     NOT NULL DEFAULT 1000,      -- 소액부징수 기준(지급 1회 소득세)
  employment_ins_rate   NUMERIC NOT NULL DEFAULT 0.009,     -- 고용보험 근로자 부담
  default_permissions   JSONB   NOT NULL DEFAULT '{"orders": "edit"}'::jsonb,   -- 계정 만들기 때 붙이는 권한 묶음
  applicant_keep_years  INT     NOT NULL DEFAULT 3,
  confirmations         JSONB   NOT NULL DEFAULT '{}'::jsonb,   -- 항목별 확인 상태 {key: '확인 내용 · 날짜'} — 비어 있으면 '확인 대기'
  updated_by            UUID REFERENCES employees(id) ON DELETE SET NULL,
  updated_at            TIMESTAMPTZ NOT NULL DEFAULT now()
);
INSERT INTO parttime_pay_policy (id) VALUES (1) ON CONFLICT (id) DO NOTHING;
ALTER TABLE parttime_pay_policy ENABLE ROW LEVEL SECURITY;
COMMENT ON TABLE parttime_pay_policy IS '아르바이트 급여 설정값 (211) — 요율 · 기준 금액 · 기본 권한 · 지원자 보관 기간';

-- 9) 직원 업무 기록 존재 여부(210 뷰)에 아르바이트 근무 조건 · 정산 추가 — 기록이 있으면 삭제 대신 퇴사 · 종료
CREATE OR REPLACE VIEW v_employee_has_records AS
SELECT e.id AS employee_id,
  (EXISTS (SELECT 1 FROM attendance_records x WHERE x.employee_id = e.id)
   OR EXISTS (SELECT 1 FROM attendance_leaves x WHERE x.employee_id = e.id)
   OR EXISTS (SELECT 1 FROM attendance_leave_grants x WHERE x.employee_id = e.id)
   OR EXISTS (SELECT 1 FROM erp_work_logs x WHERE x.employee_id = e.id)
   OR EXISTS (SELECT 1 FROM vendor_staff x WHERE x.employee_id = e.id)
   OR EXISTS (SELECT 1 FROM erp_consultations x WHERE x.employee_id = e.id)
   OR EXISTS (SELECT 1 FROM employee_resignations x WHERE x.employee_id = e.id)
   OR EXISTS (SELECT 1 FROM parttime_terms x WHERE x.employee_id = e.id)) AS has_records
FROM employees e;

-- 확인용
-- SELECT * FROM parttime_pay_policy;
-- SELECT table_name FROM information_schema.tables WHERE table_name LIKE 'parttime_%' ORDER BY 1;   -- 9개
