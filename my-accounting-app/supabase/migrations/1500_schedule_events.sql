-- =====================================================
-- 1500_schedule_events.sql
-- 스케줄러 트랙 — 직접 등록 일정 · 관련 인원 · 알림 발송 기록 · 변경 이력
-- (인수인계: docs/scheduler-track.md, 시안 docs/mockups/일정등록_시안.html, 2026-11-30 사용자 확정)
--
-- 배경: 스케줄 캘린더는 ERP 원본(휴가 · 공휴일 · 생일 · 대출)과 반복 규칙(schedule_rules, 202)에서 파생한다.
--       회의 · 외근 · 교육 · 행사처럼 사람이 정한 한 번의 약속은 원본이 없으므로 여기 직접 등록한다.
--       반복 규칙(날짜를 계산하는 조건)과는 성격이 달라 표를 나눈다.
--
-- 원칙:
--  - 등록 = 전 직원(아르바이트 제외), 수정 · 취소 · 삭제 = 등록자 + 인사 · 총무 수정 권한 (라우트에서 판정)
--  - 공개 범위: all(전체 공개 — 아르바이트 제외) / attendees(관련 인원 · 등록자 · 인사 · 총무 수정 권한자)
--  - 삭제 대신 취소(cancelled_at + 사유). 알림이 한 번이라도 나간 일정은 삭제할 수 없다(라우트).
--  - 알림: 전일(직전 영업일) 09:00 · 13:00, 당일 09:00, 시작 1시간 전 + 등록 · 변경 · 취소 즉시. 일정마다 따로 보낸다.
--
-- 실행 전 화면: 등록 버튼 · 일정 목록 · 내 일정은 안내만 보이고 캘린더는 기존 항목 그대로. 예약 작업은 아무것도 안 한다.
-- =====================================================

CREATE TABLE IF NOT EXISTS schedule_events (
  id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  title           TEXT NOT NULL,
  category        TEXT NOT NULL DEFAULT 'meeting'
    CHECK (category IN ('meeting', 'visit', 'education', 'company', 'other')),
    -- meeting: 회의 / visit: 외근 · 방문 / education: 교육 / company: 회사 행사 / other: 기타
  start_date      DATE NOT NULL,
  end_date        DATE NOT NULL,
  all_day         BOOLEAN NOT NULL DEFAULT false,
  start_time      TIME,                 -- 시각 있는 일정의 시작(시작일 기준)
  end_time        TIME,                 -- 종료(종료일 기준, 선택)
  location        TEXT,
  memo            TEXT,
  visibility      TEXT NOT NULL DEFAULT 'all' CHECK (visibility IN ('all', 'attendees')),
  -- 알림 기준 시각: 날짜 · 시각이 마지막으로 정해진 때. 이보다 앞선 알림 회차는 보내지 않는다(지난 회차 몰아 보내기 방지)
  schedule_set_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  created_by      UUID REFERENCES employees(id) ON DELETE SET NULL,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_by      UUID REFERENCES employees(id) ON DELETE SET NULL,
  updated_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  cancelled_at    TIMESTAMPTZ,
  cancelled_by    UUID REFERENCES employees(id) ON DELETE SET NULL,
  cancel_reason   TEXT,
  from_rule_id    UUID,                 -- 1501: 관리 탭 "1회" 규칙에서 옮겨 온 경우 원래 schedule_rules.id
  CHECK (end_date >= start_date),
  CHECK (all_day OR start_time IS NOT NULL),
  CHECK (cancelled_at IS NULL OR cancel_reason IS NOT NULL)
);
CREATE INDEX IF NOT EXISTS idx_schedule_events_dates ON schedule_events(start_date, end_date);
CREATE UNIQUE INDEX IF NOT EXISTS uq_schedule_events_from_rule ON schedule_events(from_rule_id) WHERE from_rule_id IS NOT NULL;

-- 관련 인원 — 알림을 받는 사람. added_at 이전의 알림 회차는 그 사람에게 보내지 않는다.
CREATE TABLE IF NOT EXISTS schedule_event_attendees (
  event_id    UUID NOT NULL REFERENCES schedule_events(id) ON DELETE CASCADE,
  employee_id UUID NOT NULL REFERENCES employees(id) ON DELETE CASCADE,
  added_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (event_id, employee_id)
);
CREATE INDEX IF NOT EXISTS idx_schedule_event_attendees_emp ON schedule_event_attendees(employee_id);

-- 알림 발송 기록 — 중복 발송 방지 + 상세 창 "보냄" 표시.
--  slot: invite(일정 추가) / change(변경) / remove(제외) / cancel(취소) / prev_9 / prev_13 / day_9 / before_1h
--  slot_key: 예약 회차는 보낼 시각(KST 'YYYY-MM-DDTHH:MI'), 즉시 알림은 보낸 시각 — 날짜가 바뀌면 같은 slot 이라도 새 회차
CREATE TABLE IF NOT EXISTS schedule_event_notices (
  id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  event_id    UUID NOT NULL REFERENCES schedule_events(id) ON DELETE CASCADE,
  employee_id UUID NOT NULL REFERENCES employees(id) ON DELETE CASCADE,
  slot        TEXT NOT NULL CHECK (slot IN ('invite', 'change', 'remove', 'cancel', 'prev_9', 'prev_13', 'day_9', 'before_1h')),
  slot_key    TEXT NOT NULL,
  sent        SMALLINT NOT NULL DEFAULT 0,   -- 실제 도착한 기기 수 (0 = 구독 없음 · 알림 꺼짐)
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (event_id, employee_id, slot, slot_key)
);
CREATE INDEX IF NOT EXISTS idx_schedule_event_notices_event ON schedule_event_notices(event_id);

-- 변경 이력 — 누가 · 언제 · 무엇을(칸별 전/후). 상세 창 "마지막 변경"과 변경 알림 문구에 쓴다.
CREATE TABLE IF NOT EXISTS schedule_event_changes (
  id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  event_id    UUID NOT NULL REFERENCES schedule_events(id) ON DELETE CASCADE,
  kind        TEXT NOT NULL CHECK (kind IN ('create', 'update', 'cancel')),
  changes     JSONB NOT NULL DEFAULT '{}'::jsonb,   -- { 칸: [전, 후] } · 관련 인원은 { attendees_added: [...], attendees_removed: [...] }
  changed_by  UUID REFERENCES employees(id) ON DELETE SET NULL,
  changed_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_schedule_event_changes_event ON schedule_event_changes(event_id, changed_at DESC);

-- 서버(서비스 키)만 읽고 쓴다 — 브라우저 직접 접근 차단 (다른 ERP 표와 같음)
ALTER TABLE schedule_events          ENABLE ROW LEVEL SECURITY;
ALTER TABLE schedule_event_attendees ENABLE ROW LEVEL SECURITY;
ALTER TABLE schedule_event_notices   ENABLE ROW LEVEL SECURITY;
ALTER TABLE schedule_event_changes   ENABLE ROW LEVEL SECURITY;

-- 확인
SELECT 'schedule_events' AS t, count(*) FROM schedule_events
UNION ALL SELECT 'schedule_event_attendees', count(*) FROM schedule_event_attendees;
