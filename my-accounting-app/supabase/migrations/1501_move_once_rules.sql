-- =====================================================
-- 1501_move_once_rules.sql
-- 스케줄러 트랙 — 관리 탭 "1회" 규칙을 직접 등록 일정(schedule_events, 1500)으로 옮긴다 (2026-11-30 사용자 결정)
--
-- ** 2026-11-30 사용자 결정: 실행하지 않음 — 대상 1건을 화면에서 직접 등록 · 규칙 정리. 이 파일은 기록용. **
-- 반드시 1500 다음에, 드라이런(docs/scheduler-track.md "1501 드라이런" SQL) 결과를 확인 · 승인한 뒤 실행.
--
-- 대상: schedule_rules 중 repeat_kind = 'once' 이고 finance_only = false 인 행 (켜짐 · 꺼짐 모두).
--   finance_only(회계 전용) 1회 규칙은 금액 · 권한 구분이 일정 표에 없으므로 옮기지 않고 관리 탭에 그대로 둔다.
-- 옮기는 방법:
--   - 종일 일정(시각 없음), 공개 범위 = 전체 공개, 등록자 = 규칙 등록자
--   - 구분: meeting → 회의, company → 회사 행사, 그 외(payroll · tax · other) → 기타
--   - 대상 직원(employee_id) → 관련 인원 1명
--   - 금액이 있으면 메모 끝에 "예상 금액 N원" 을 붙인다(일정 표에는 금액 칸이 없다)
--   - 꺼져 있던(active = false) 규칙은 취소된 일정으로 옮긴다(사유 "관리 탭에서 꺼져 있던 1회 일정")
--   - 원래 규칙은 지우지 않고 끈다(active = false). from_rule_id 로 출처를 남겨 두 번 실행해도 중복되지 않는다.
--   - 알림: 옮기는 시점에 알림을 보내지 않는다. 앞으로 다가오는 회차(전일 · 당일)는 관련 인원에게 정상으로 나간다.
-- =====================================================

BEGIN;

WITH src AS (
  SELECT r.*
  FROM schedule_rules r
  WHERE r.repeat_kind = 'once' AND r.finance_only = false AND r.on_date IS NOT NULL
    AND NOT EXISTS (SELECT 1 FROM schedule_events e WHERE e.from_rule_id = r.id)
), ins AS (
  INSERT INTO schedule_events (
    title, category, start_date, end_date, all_day, memo, visibility,
    created_by, created_at, updated_at, schedule_set_at,
    cancelled_at, cancel_reason, from_rule_id
  )
  SELECT
    s.title,
    CASE s.category WHEN 'meeting' THEN 'meeting' WHEN 'company' THEN 'company' ELSE 'other' END,
    s.on_date,
    COALESCE(s.end_date, s.on_date),
    true,
    NULLIF(concat_ws(' / ', NULLIF(s.memo, ''),
      CASE WHEN s.amount IS NOT NULL THEN '예상 금액 ' || to_char(s.amount, 'FM999,999,999,999') || '원' END), ''),
    'all',
    s.created_by, s.created_at, now(), now(),
    CASE WHEN s.active THEN NULL ELSE now() END,
    CASE WHEN s.active THEN NULL ELSE '관리 탭에서 꺼져 있던 1회 일정' END,
    s.id
  FROM src s
  RETURNING id, from_rule_id
), att AS (
  INSERT INTO schedule_event_attendees (event_id, employee_id)
  SELECT ins.id, r.employee_id
  FROM ins JOIN schedule_rules r ON r.id = ins.from_rule_id
  WHERE r.employee_id IS NOT NULL
  ON CONFLICT DO NOTHING
  RETURNING event_id
), chg AS (
  INSERT INTO schedule_event_changes (event_id, kind, changes, changed_by)
  SELECT ins.id, 'create', jsonb_build_object('from_rule', ins.from_rule_id), NULL FROM ins
  RETURNING event_id
)
UPDATE schedule_rules r SET active = false, updated_at = now()
FROM ins WHERE r.id = ins.from_rule_id;

COMMIT;

-- 검증 — 옮긴 수 = 대상 수, 남은 켜진 1회 규칙(회계 전용만 남아야 함)
SELECT
  (SELECT count(*) FROM schedule_events WHERE from_rule_id IS NOT NULL)                         AS moved_events,
  (SELECT count(*) FROM schedule_event_attendees a JOIN schedule_events e ON e.id = a.event_id
     WHERE e.from_rule_id IS NOT NULL)                                                           AS moved_attendees,
  (SELECT count(*) FROM schedule_rules WHERE repeat_kind = 'once' AND finance_only = false)      AS once_rules_total,
  (SELECT count(*) FROM schedule_rules WHERE repeat_kind = 'once' AND active)                    AS once_rules_still_active;
