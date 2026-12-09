// 직접 등록 일정 (schedule_events, 1500) — 화면 · 서버 공용 순수 함수 (docs/scheduler-track.md)
//
// 반복 규칙(schedule_rules)은 날짜를 계산하는 조건이고, 여기는 사람이 정한 한 번의 약속(회의 · 외근 · 교육 · 행사)이다.
// 권한(2026-11-30 사용자 확정): 등록 = 전 직원(아르바이트 제외) · 수정 · 취소 · 삭제 = 등록자 + 인사 · 총무 수정 권한.
// 공개: all(전체 — 아르바이트는 제외, 본인 관련만) / attendees(관련 인원 · 등록자 · 인사 · 총무 수정 권한자).
// 알림: 전일(직전 영업일) 09:00 · 13:00, 당일 09:00, 시작 1시간 전 — 일정마다 따로(묶지 않음). 예약 작업은 08:00~18:00.

import { addDays, isOffDate, type HolidayMap } from '@/lib/attendance'

export type EventCategory = 'meeting' | 'visit' | 'education' | 'company' | 'other'
export const EVENT_CATEGORIES: EventCategory[] = ['meeting', 'visit', 'education', 'company', 'other']
export const EVENT_CATEGORY_LABEL: Record<EventCategory, string> = {
  meeting: '회의', visit: '외근 · 방문', education: '교육', company: '회사 행사', other: '기타',
}
export type EventVisibility = 'all' | 'attendees'
export const VISIBILITY_LABEL: Record<EventVisibility, string> = { all: '전체 공개', attendees: '관련 인원만' }

export interface EventRow {
  id: string
  title: string
  category: EventCategory
  start_date: string
  end_date: string
  all_day: boolean
  start_time: string | null      // 'HH:MM:SS' 또는 'HH:MM'
  end_time: string | null
  location: string | null
  memo: string | null
  visibility: EventVisibility
  schedule_set_at: string
  created_by: string | null
  created_at: string
  updated_at: string
  cancelled_at: string | null
  cancel_reason: string | null
}
export interface AttendeeRow { event_id: string; employee_id: string; added_at: string }

/** 화면에 내려주는 일정 (관련 인원 이름 · 내 권한 포함) */
export interface EventView extends EventRow {
  attendees: { id: string; name: string; position: string | null }[]
  created_by_name: string | null
  can_edit: boolean
  mine: boolean                  // 내가 등록했거나 관련 인원
}

export const EVENT_COLS = 'id, title, category, start_date, end_date, all_day, start_time, end_time, location, memo, visibility, schedule_set_at, created_by, created_at, updated_at, cancelled_at, cancel_reason'

export const hhmm = (t: string | null | undefined) => (t ? t.slice(0, 5) : '')

/** 일시 한 줄 — "12-03 (수) 14:00~16:00" / "12-08 (월) 종일" / "12-08 ~ 12-10 종일" */
export function eventWhen(e: Pick<EventRow, 'start_date' | 'end_date' | 'all_day' | 'start_time' | 'end_time'>, withYear = false): string {
  const DOW = ['일', '월', '화', '수', '목', '금', '토']
  const d = (s: string) => `${withYear ? s : s.slice(5)} (${DOW[new Date(`${s}T00:00:00Z`).getUTCDay()]})`
  const multi = e.end_date !== e.start_date
  if (e.all_day) return multi ? `${d(e.start_date)} ~ ${d(e.end_date)} 종일` : `${d(e.start_date)} 종일`
  const st = hhmm(e.start_time), en = hhmm(e.end_time)
  if (multi) return `${d(e.start_date)} ${st} ~ ${d(e.end_date)}${en ? ` ${en}` : ''}`
  return `${d(e.start_date)} ${st}${en ? `~${en}` : ''}`
}

// ── 권한 ───────────────────────────────────────────────
export interface Viewer { employeeId: string | null; parttime: boolean; hrEdit: boolean }

export function canSeeEvent(v: Viewer, e: Pick<EventRow, 'visibility' | 'created_by'>, attendeeIds: string[]): boolean {
  const related = !!v.employeeId && (e.created_by === v.employeeId || attendeeIds.includes(v.employeeId))
  if (v.parttime) return related                       // 아르바이트는 본인 관련만 (2026-11-30 사용자 결정)
  if (e.visibility === 'all') return true
  return related || v.hrEdit
}
export const canEditEvent = (v: Viewer, e: Pick<EventRow, 'created_by'>) =>
  !v.parttime && (v.hrEdit || (!!v.employeeId && e.created_by === v.employeeId))

// ── 알림 회차 ──────────────────────────────────────────
export type ReminderSlot = 'prev_9' | 'prev_13' | 'day_9' | 'before_1h'
export type NoticeSlot = ReminderSlot | 'invite' | 'change' | 'remove' | 'cancel'
export const SLOT_LABEL: Record<NoticeSlot, string> = {
  invite: '일정 추가 알림', change: '변경 알림', remove: '제외 알림', cancel: '취소 알림',
  prev_9: '전일 09:00', prev_13: '전일 13:00', day_9: '당일 09:00', before_1h: '1시간 전',
}
export const SLOT_TITLE: Record<ReminderSlot, string> = {
  prev_9: '내일 일정', prev_13: '내일 일정', day_9: '오늘 일정', before_1h: '1시간 전',
}
/** 예약 작업이 도는 시간대 (KST, 2026-11-30 사용자 확정) */
export const CRON_FROM = '08:00'
export const CRON_TO = '18:00'

/** 직전 영업일 — 전일 알림 기준(B). 월요일 일정이면 금요일. */
export function prevWorkDay(date: string, holidays: HolidayMap): string {
  let d = addDays(date, -1)
  for (let i = 0; i < 30 && isOffDate(d, holidays); i++) d = addDays(d, -1)
  return d
}

const toMin = (t: string) => Number(t.slice(0, 2)) * 60 + Number(t.slice(3, 5))
const fromMin = (m: number) => `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`

/** 일정의 예약 알림 회차 — 보낼 시각(KST 'YYYY-MM-DDTHH:MM'). 시간대(08:00~18:00) 밖이거나 시작 이후인 회차는 뺀다. */
export function reminderSlots(e: Pick<EventRow, 'start_date' | 'all_day' | 'start_time'>, holidays: HolidayMap): { slot: ReminderSlot; at: string }[] {
  const prev = prevWorkDay(e.start_date, holidays)
  const startMin = e.all_day || !e.start_time ? null : toMin(e.start_time)
  const out: { slot: ReminderSlot; at: string }[] = [
    { slot: 'prev_9', at: `${prev}T09:00` },
    { slot: 'prev_13', at: `${prev}T13:00` },
  ]
  if (startMin == null || startMin > 9 * 60) out.push({ slot: 'day_9', at: `${e.start_date}T09:00` })   // 09:00 이전 시작이면 이미 시작
  if (startMin != null) {
    const m = startMin - 60
    if (m >= toMin(CRON_FROM) && m <= toMin(CRON_TO)) out.push({ slot: 'before_1h', at: `${e.start_date}T${fromMin(m)}` })
  }
  return out
}

/** 지금(KST 'YYYY-MM-DDTHH:MM')부터 보면 그 회차를 보낼 차례인가 — 회차 시각이 지났고, 늦어도 놓친 지 60분 이내(1시간 전은 시작 전까지). */
export function slotDue(slot: ReminderSlot, at: string, nowKst: string, startAt: string | null): boolean {
  if (at > nowKst) return false
  const late = (Date.parse(`${nowKst}:00Z`) - Date.parse(`${at}:00Z`)) / 60000
  if (slot === 'before_1h') return !!startAt && nowKst < startAt
  return late < 60
}

/** KST 'YYYY-MM-DDTHH:MM' → UTC ISO (기준 시각 비교용) */
export const kstAtToIso = (at: string) => new Date(`${at}:00+09:00`).toISOString()
/** 지금 KST 'YYYY-MM-DDTHH:MM' */
export const kstNowAt = () => new Date(Date.now() + 9 * 3600_000).toISOString().slice(0, 16)

/** 두 일정 시간이 겹치는가 (같은 날짜 범위 안에서 — 종일은 그날 전체) */
export function timesOverlap(
  a: Pick<EventRow, 'start_date' | 'end_date' | 'all_day' | 'start_time' | 'end_time'>,
  b: Pick<EventRow, 'start_date' | 'end_date' | 'all_day' | 'start_time' | 'end_time'>,
): boolean {
  if (a.end_date < b.start_date || b.end_date < a.start_date) return false
  if (a.all_day || b.all_day || a.start_date !== a.end_date || b.start_date !== b.end_date) return true
  const aS = toMin(a.start_time!), bS = toMin(b.start_time!)
  const aE = a.end_time ? toMin(a.end_time) : aS + 60      // 종료 없으면 1시간으로 본다
  const bE = b.end_time ? toMin(b.end_time) : bS + 60
  return aS < bE && bS < aE
}
