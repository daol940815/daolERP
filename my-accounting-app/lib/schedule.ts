// 스케줄 — 기존 ERP 데이터에서 파생하는 일정 (docs/scheduler-track.md, 이전 기록 docs/hr-track.md)
//
// 원칙: 스케줄 전용으로 날짜를 저장하지 않는다. 휴가·공휴일·아르바이트·대출·생일은 원본을 읽어
// 화면에서 합치고, ERP 원본에 자리가 없는 일정(급여·세무 마감·회사 행사·외근)만 관리 규칙
// (schedule_rules, 202)에 조건으로 둔다. 반복은 날짜가 아니라 규칙을 저장하고 그 달 날짜로 펼친다.
// 원본 날짜가 바뀌면 일정도 따라 바뀐다.
//
// 서버 라우트와 화면이 함께 쓰는 순수 함수만 둔다 (lib/attendance.ts의 날짜 유틸 재사용).

import { addDays, isOffDate, monthRange, workDaySegments, type HolidayMap } from '@/lib/attendance'
import { termMonthlyInterest } from '@/lib/loan-math'

export type ScheduleKind =
  | 'holiday'        // 공휴일·회사 휴무 (배경)
  | 'leave'          // 승인된 휴가
  | 'leave_pending'  // 승인 대기 휴가 (흐리게 — 겹침 확인용)
  | 'peer_leave'     // 동료 휴가 — 내 일정 캘린더에서 이름 + '휴가'만(종류 · 일수 · 사유 없음, 승인분만, 2026-12-07 사용자 결정)
  | 'parttime'       // 아르바이트 근무기간
  | 'loan'           // 대출 원리금 상환일
  | 'birthday'       // 직원 생일 (employees.birth_date, 203) — 월·일만, 연도 비노출
  // 아래 5개는 관리 규칙(schedule_rules)의 category 를 그대로 쓴다
  | 'payroll' | 'tax' | 'company' | 'meeting' | 'other'
  // 직접 등록 일정(schedule_events, 1500)의 구분 중 규칙에 없는 것 — 회의 · 회사 행사 · 기타는 위 종류를 같이 쓴다
  | 'visit' | 'education'

export const KIND_LABEL: Record<ScheduleKind, string> = {
  holiday: '공휴일', leave: '휴가', leave_pending: '휴가(대기)', peer_leave: '동료 휴가',
  parttime: '아르바이트', loan: '대출 상환', birthday: '생일',
  payroll: '급여·지급', tax: '세무 마감', company: '회사 행사', meeting: '회의', other: '기타',
  visit: '외근·방문', education: '교육',
}

/** 관리 탭에서 등록·수정하는 종류 (schedule_rules.category) */
export type RuleCategory = 'payroll' | 'tax' | 'company' | 'meeting' | 'other'
export const RULE_CATEGORIES: RuleCategory[] = ['payroll', 'tax', 'company', 'meeting', 'other']

export interface ScheduleEvent {
  kind: ScheduleKind
  date: string               // 표시 날짜 (주말·공휴일이면 다음 영업일로 옮긴 결과)
  endDate?: string           // 기간형(아르바이트·연차)일 때 종료일
  title: string
  who?: string | null        // 대상 직원
  amount?: number | null     // 자금 항목 금액
  note?: string | null       // 원래 기한 등 보조 설명
  workDaysOnly?: boolean     // 기간 중 근무일 칸에만 표시 (휴가 — 주말·공휴일은 휴가가 아니다, 2026-11-04)
  href?: string | null       // 원본 화면(드릴다운) — 서버가 보는 사람의 접근 가능 여부를 확인하고 붙인다
  eventId?: string           // 직접 등록 일정(1500) — 누르면 상세 창
  time?: string | null       // 시작 시각 'HH:MM' (직접 등록 일정)
  cancelled?: boolean        // 취소된 직접 등록 일정 (기본 숨김)
  mine?: boolean             // 내가 등록 · 관련된 일정, 내 휴가 ("내 일정만" 칩)
  forAll?: boolean           // 대상 직원이 없는 회사 공통 규칙 일정(급여일 · 정기 회의 등) — 내 대시보드 요약 카드에 내 일정과 함께 보임 (2026-12-09)
  project?: boolean          // 프로젝트 일정 탭에서 그 프로젝트에 붙은 일정 ("이 프로젝트 일정만" 칩 · 보라 테두리, 1601)
}

/** 종류별 칸 색 — 캘린더(CalendarView) · 내 대시보드 요약의 이번 주 일정 카드가 같이 쓴다 */
export const SCHEDULE_COLOR: Record<ScheduleKind, string> = {
  leave: 'bg-red-100 text-red-700',
  leave_pending: 'bg-red-50 text-red-400 border border-dashed border-red-200',
  peer_leave: 'bg-slate-100 text-slate-700 border border-dashed border-slate-400',
  parttime: 'bg-violet-100 text-violet-700',
  loan: 'bg-amber-100 text-amber-700',
  payroll: 'bg-yellow-100 text-yellow-800',
  tax: 'bg-sky-100 text-sky-700',
  company: 'bg-emerald-100 text-emerald-700',
  meeting: 'bg-orange-100 text-orange-700',
  other: 'bg-slate-100 text-slate-700',
  visit: 'bg-teal-100 text-teal-700',
  education: 'bg-indigo-100 text-indigo-700',
  birthday: 'bg-fuchsia-100 text-fuchsia-700',
  holiday: 'bg-rose-100 text-rose-600',
}

/** 일정 종류별 원본 화면. 서버에서 pathAccessible 로 걸러 붙인다(접근 못 하는 화면 링크는 주지 않음). */
export const SOURCE_HREF: Partial<Record<ScheduleKind, string>> = {
  leave: '/hr/leaves', leave_pending: '/hr/leaves',
  parttime: '/employees', birthday: '/employees',
  loan: '/loans',
  payroll: '/hr/schedule?tab=rules', tax: '/hr/schedule?tab=rules', company: '/hr/schedule?tab=rules',
  meeting: '/hr/schedule?tab=rules', other: '/hr/schedule?tab=rules',
}
export const SOURCE_LABEL: Record<string, string> = {
  '/hr/leaves': '연차 내역', '/me?tab=leave': '내 연차', '/me?tab=attendance': '근태', '/hr/attendance?tab=leave': '연차 내역', '/hr/attendance': '근태', '/employees': '계정 관리', '/loans': '대출 관리', '/hr/schedule?tab=rules': '스케줄 관리 탭',
}

/** 기간형 일정을 실제로 그릴 구간들 — workDaysOnly 면 주말·공휴일에서 끊는다 */
export function eventSegments(ev: ScheduleEvent, holidays?: HolidayMap): [string, string][] {
  const end = ev.endDate && ev.endDate > ev.date ? ev.endDate : ev.date
  return ev.workDaysOnly ? workDaySegments(ev.date, end, holidays) : [[ev.date, end]]
}

// ── 영업일 계산 ────────────────────────────────────────────
/** 주말·공휴일이면 다음 영업일로. 세무 기한·자동이체는 휴일이면 다음 날로 밀린다. */
export function nextBusinessDay(date: string, holidays: HolidayMap): string {
  let d = date
  for (let i = 0; i < 30 && isOffDate(d, holidays); i++) d = addDays(d, 1)
  return d
}

/** 주말·공휴일이면 직전 영업일로. 급여처럼 "늦어지면 안 되는" 일정에 쓴다. */
export function prevBusinessDay(date: string, holidays: HolidayMap): string {
  let d = date
  for (let i = 0; i < 30 && isOffDate(d, holidays); i++) d = addDays(d, -1)
  return d
}

export type HolidayShift = 'prev' | 'next' | 'none'
/** 휴일 처리 방향을 적용한다. 항목마다 방향이 다르다(세무=순연, 급여=앞당김). */
export function applyShift(date: string, shift: HolidayShift, holidays: HolidayMap): string {
  if (shift === 'prev') return prevBusinessDay(date, holidays)
  if (shift === 'next') return nextBusinessDay(date, holidays)
  return date
}

/** 'YYYY-MM' + 일자 → 그 달의 날짜. 말일을 넘기면 말일로 맞춘다(31 = 말일 규칙). */
export function dayInMonth(month: string, day: number): string {
  const [, mEnd] = monthRange(month)
  const last = Number(mEnd.slice(8, 10))
  const d = Math.min(Math.max(day, 1), last)
  return `${month}-${String(d).padStart(2, '0')}`
}

// ── 관리 규칙 (schedule_rules, 202) ────────────────────
// 급여일·법인카드 출금일·세무 마감·회사 행사·외근 등 ERP 원본에 자리가 없는 일정.
// 반복은 날짜를 저장하지 않고 여기서 그 달의 날짜를 계산한다.

export interface RuleRow {
  id: string
  title: string
  category: RuleCategory
  repeat_kind: 'monthly' | 'yearly' | 'once'
  repeat_day: number | null
  repeat_month: number | null
  on_date: string | null
  end_date: string | null
  holiday_shift: HolidayShift
  amount: number | null
  employee_id: string | null
  finance_only: boolean
  active: boolean
  memo: string | null
}

/** 규칙을 해당 월의 일정으로 펼친다. 휴일로 날짜가 옮겨지면 원래 날짜를 note에 남긴다. */
export function expandRules(
  rules: RuleRow[], month: string, holidays: HolidayMap,
  nameById?: Map<string, string>,
): ScheduleEvent[] {
  const [mStart, mEnd] = monthRange(month)
  const m = Number(month.slice(5, 7))
  const out: ScheduleEvent[] = []

  for (const r of rules) {
    if (!r.active) continue
    const who = r.employee_id ? (nameById?.get(r.employee_id) ?? null) : null
    const base = { kind: r.category, title: r.title, amount: r.amount, who }

    if (r.repeat_kind === 'once') {
      if (!r.on_date) continue
      const end = r.end_date ?? r.on_date
      if (end < mStart || r.on_date > mEnd) continue
      // 사람이 날짜를 정한 1회성 일정은 휴일이어도 옮기지 않는다
      out.push({ ...base, date: r.on_date, endDate: end, note: r.memo })
      continue
    }
    if (r.repeat_kind === 'yearly' && r.repeat_month !== m) continue
    if (!r.repeat_day) continue

    const due = dayInMonth(month, r.repeat_day)
    const shown = applyShift(due, r.holiday_shift, holidays)
    const moved = shown !== due
    out.push({
      ...base, date: shown,
      note: moved
        ? `원래 ${due.slice(5)} (휴일로 ${r.holiday_shift === 'prev' ? '앞당김' : '순연'})`
        : r.memo,
    })
  }
  return out
}

// ── 대출 원리금 상환 ───────────────────────────────────────
export interface LoanRow {
  id: string
  bank_name: string
  title: string
  monthly_principal: number
  monthly_interest: number
  payment_day: number | null
  status: string
  maturity_date: string | null
  current_balance?: number | null
  interest_rate?: number | null
  product_type?: 'term' | 'credit_line' | null
}

/** 상환일이 있는 진행 중 대출을 해당 월의 일정으로. 자동이체라 휴일이면 다음 영업일. */
export function loanPayments(loans: LoanRow[], month: string, holidays: HolidayMap): ScheduleEvent[] {
  const [mStart, mEnd] = monthRange(month)
  return loans
    .filter(l => l.status === 'active' && l.payment_day
      && !(l.maturity_date && l.maturity_date < mStart))
    .map(l => {
      const due = dayInMonth(month, l.payment_day!)
      const shown = nextBusinessDay(due, holidays)
      // 월 이자 = 잔액 × 이율 ÷ 12 (lib/loan-math) — 이율이 없으면 저장값 (2026-11-17)
      const amount = (l.monthly_principal ?? 0) + termMonthlyInterest({ current_balance: l.current_balance ?? null, interest_rate: l.interest_rate ?? null, monthly_interest: l.monthly_interest, product_type: l.product_type ?? null })
      return {
        kind: 'loan' as const,
        date: shown > mEnd ? mEnd : shown,
        title: `${l.bank_name} ${l.title}`,
        amount: amount > 0 ? amount : null,
        note: shown !== due ? `원래 ${due.slice(5)} (휴일로 순연)` : '월 원금+이자(참고)',
      }
    })
}

// ── 아르바이트 근무기간 ────────────────────────────────────
export interface PartTimeRow {
  id: string
  name: string
  work_start: string | null
  work_end: string | null
}

/** 근무기간이 그 달과 겹치는 아르바이트. 기간형이라 캘린더에서는 막대로 그린다. */
export function partTimePeriods(rows: PartTimeRow[], month: string): ScheduleEvent[] {
  const [mStart, mEnd] = monthRange(month)
  return rows
    .filter(r => r.work_start && (r.work_end ?? '9999-12-31') >= mStart && r.work_start <= mEnd)
    .map(r => ({
      kind: 'parttime' as const,
      date: r.work_start! < mStart ? mStart : r.work_start!,
      endDate: (r.work_end ?? mEnd) > mEnd ? mEnd : (r.work_end ?? mEnd),
      title: '아르바이트 근무',
      who: r.name,
      note: `${r.work_start} ~ ${r.work_end ?? '미정'}`,
    }))
}

// ── 직원 생일 (employees.birth_date, 203) ──────────────────
export interface BirthdayRow { id: string; name: string; birth_date: string | null }

/** 그 달에 생일인 직원. 월·일만 비교하고 연도는 내지 않는다. 2/29는 평년에 2/28로 맞춘다. */
export function birthdays(rows: BirthdayRow[], month: string): ScheduleEvent[] {
  const [, mEnd] = monthRange(month)
  const last = Number(mEnd.slice(8, 10))
  const m = month.slice(5, 7)
  const out: ScheduleEvent[] = []
  for (const r of rows) {
    if (!r.birth_date || r.birth_date.slice(5, 7) !== m) continue
    const day = Math.min(Number(r.birth_date.slice(8, 10)), last)
    out.push({ kind: 'birthday', date: `${month}-${String(day).padStart(2, '0')}`, title: '생일', who: r.name })
  }
  return out
}

// ── 날짜별로 펼치기 (월 캘린더 칸 채우기) ──────────────────
/** 기간형 일정을 날짜별로 나눠 담는다. 'YYYY-MM-DD' → 그날의 일정 목록 */
export function spreadByDate(
  events: ScheduleEvent[], month: string, holidays?: HolidayMap,
): Record<string, ScheduleEvent[]> {
  const [mStart, mEnd] = monthRange(month)
  const map: Record<string, ScheduleEvent[]> = {}
  for (const ev of events) {
    for (const [s, end] of eventSegments(ev, holidays)) {
      for (let d = s < mStart ? mStart : s; d <= end && d <= mEnd; d = addDays(d, 1)) {
        ;(map[d] ??= []).push(ev)
      }
    }
  }
  return map
}

/** 표시 우선순위 — 칸이 좁을 때 앞에 오는 순서 */
const ORDER: ScheduleKind[] = [
  'leave', 'leave_pending', 'birthday', 'meeting', 'visit', 'education', 'parttime', 'payroll', 'loan', 'tax', 'company', 'other', 'holiday',
]
/** 같은 날이면 종일 · 기간 일정이 먼저, 시각 있는 일정은 시각 순, 그다음 종류 순 */
export const sortEvents = (a: ScheduleEvent, b: ScheduleEvent) =>
  (a.time ? 1 : 0) - (b.time ? 1 : 0) || (a.time ?? '').localeCompare(b.time ?? '') || ORDER.indexOf(a.kind) - ORDER.indexOf(b.kind)
