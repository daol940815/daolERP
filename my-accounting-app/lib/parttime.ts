// 아르바이트 관리 — 계산 규칙 한 곳 (211, docs/hr-track.md '아르바이트 관리', 시안 docs/mockups/아르바이트관리_시안.html)
// 서버 · 화면 어디서나 쓰는 순수 함수만 둔다(DB 접근은 lib/parttime-server.ts).
//
// 인정 시간(2026-12-17 결정):
//  - 인정 = 퇴근 − 출근 − 휴게(근무 조건의 휴게, 기본 12:00~13:00 자동 차감). 분 단위, 깎지 않는다.
//  - 계약 시작 전 출근은 시작 시각부터. 계약 종료 뒤 · 근무 요일이 아닌 날의 시간 = 연장(담당 직원이 인정해야 정산에 들어간다).
//  - 22:00~06:00 = 야간(가산만 따로). 일요일 · 공휴일 근무 = 휴일 가산(8시간까지 × 0.5, 넘으면 × 1.0) — 연장 가산과 겹쳐 붙이지 않는다.
// 정산:
//  - 근로 급여 = (인정 + 인정된 연장) × 시급, 가산 = 연장 · 야간 · 휴일.
//  - 주휴수당 = 주(월~일) 소정근로가 기준 시간(15) 이상 + 그 주 근무 요일 개근 → min(8, 주 소정시간 ÷ 40 × 8) × 시급.
//    근무 마지막 주(그 주 일요일이 근무 종료일 뒤)는 설정값(ask · pay · skip) — ask 면 정산 때 건별 선택(결정 11: 확인 안 되면 대기).
//  - 공휴일 유급휴일 수당 = 근무 요일에 걸린 관공서 공휴일 × min(일 소정시간, 주 소정 ÷ 40 × 8) × 시급(주 15시간 미만 제외).
//  - 소득세(일용직) = 날마다 (일급 − 15만 원) × 6% × (1 − 55%) 합계, 10원 미만 절사, 1,000원 미만이면 0. 주휴수당은 그 주 근무한 날에 나눠 일급에 넣는다.
//  - 지방소득세 = 소득세 × 10%(10원 미만 절사). 고용보험 = 지급 합계 × 0.9%(원 미만 절사).
//  - 국민연금 · 건강보험은 계산하지 않는다 — 가입 대상일 수 있으면(근무 1개월 이상 + 한 달 8일 이상) 금액을 손으로 넣거나 0 으로 확인해야 확정.
// 요율 · 기준 금액은 parttime_pay_policy 설정값 — 코드에 박지 않는다.

import { addDays, dayOfWeek, DOW_LABEL } from '@/lib/attendance'

const KST_MS = 9 * 60 * 60 * 1000

export interface PtPolicy {
  min_wage: number
  min_wage_year: number
  overtime_rate: number
  night_rate: number
  holiday_rate: number
  holiday_over8_rate: number
  weekly_holiday_min_hours: number
  last_week_holiday: 'ask' | 'pay' | 'skip'
  daily_deduction: number
  income_tax_rate: number
  tax_credit_rate: number
  local_tax_rate: number
  min_tax: number
  employment_ins_rate: number
  default_permissions: Record<string, string>
  applicant_keep_years: number
  confirmations: Record<string, string>
}

export const DEFAULT_POLICY: PtPolicy = {
  min_wage: 10700, min_wage_year: 2027,
  overtime_rate: 0.5, night_rate: 0.5, holiday_rate: 0.5, holiday_over8_rate: 1.0,
  weekly_holiday_min_hours: 15, last_week_holiday: 'ask',
  daily_deduction: 150000, income_tax_rate: 0.06, tax_credit_rate: 0.55, local_tax_rate: 0.1, min_tax: 1000,
  employment_ins_rate: 0.009,
  default_permissions: { orders: 'edit' },
  applicant_keep_years: 3,
  confirmations: {},
}

export function normalizePolicy(row: Record<string, unknown> | null | undefined): PtPolicy {
  const p = { ...DEFAULT_POLICY }
  if (!row) return p
  const num = (k: keyof PtPolicy) => { const v = Number(row[k]); if (Number.isFinite(v)) (p as unknown as Record<string, unknown>)[k] = v }
  for (const k of ['min_wage', 'min_wage_year', 'overtime_rate', 'night_rate', 'holiday_rate', 'holiday_over8_rate', 'weekly_holiday_min_hours',
    'daily_deduction', 'income_tax_rate', 'tax_credit_rate', 'local_tax_rate', 'min_tax', 'employment_ins_rate', 'applicant_keep_years'] as const) num(k)
  if (row.last_week_holiday === 'pay' || row.last_week_holiday === 'skip' || row.last_week_holiday === 'ask') p.last_week_holiday = row.last_week_holiday
  if (row.default_permissions && typeof row.default_permissions === 'object') p.default_permissions = row.default_permissions as Record<string, string>
  if (row.confirmations && typeof row.confirmations === 'object') p.confirmations = row.confirmations as Record<string, string>
  return p
}

// 설정 탭의 '확인 상태' 항목 — 값이 비어 있으면 '확인 대기'
export const POLICY_CHECK_ITEMS: { key: string; label: string }[] = [
  { key: 'min_wage', label: '최저임금' },
  { key: 'last_week_holiday', label: '근무 마지막 주 주휴' },
  { key: 'income_tax', label: '일용직 소득세 계산' },
  { key: 'employment_ins', label: '고용보험 요율' },
  { key: 'pension_health', label: '국민연금 · 건강보험 가입 조건' },
  { key: 'holiday_pay', label: '공휴일 유급휴일 수당' },
]

// ── 상태 이름 ──
export type ApplicantStatus = 'new' | 'scheduled' | 'pass' | 'fail' | 'hold' | 'withdrawn' | 'no_contact'
export const APPLICANT_STATUS_LABEL: Record<ApplicantStatus, string> = {
  new: '면접 전', scheduled: '면접 예정', pass: '합격', fail: '불합격', hold: '보류', withdrawn: '지원 포기', no_contact: '연락 안 됨',
}
export const APPLICANT_RESULTS: ApplicantStatus[] = ['pass', 'fail', 'hold', 'withdrawn', 'no_contact']
export const SCORE_LABEL: Record<string, string> = { high: '상', mid: '중', low: '하' }
export const AVAIL_LABEL: Record<string, string> = { all: '전 기간', partial: '일부', none: '불가' }
export const APPLICANT_SOURCES = ['알바 사이트', '지인 소개', '재지원', '기타']

// ── 시각 ──
/** 'HH:MM[:SS]' → 분 */
export const hmToMin = (t: string | null | undefined): number | null => {
  if (!t) return null
  const m = /^(\d{1,2}):(\d{2})/.exec(t)
  return m ? Number(m[1]) * 60 + Number(m[2]) : null
}
export const minToHm = (m: number) => `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`
/** 분 → '8:30' (시간 표시) */
export const fmtDur = (m: number) => `${Math.floor(m / 60)}:${String(Math.round(m % 60)).padStart(2, '0')}`
/** timestamptz → KST 그날 0시부터의 분 */
export const isoToKstMin = (iso: string | null | undefined): number | null => {
  if (!iso) return null
  const d = new Date(new Date(iso).getTime() + KST_MS)
  return d.getUTCHours() * 60 + d.getUTCMinutes()
}
const overlap = (a1: number, a2: number, b1: number, b2: number) => Math.max(0, Math.min(a2, b2) - Math.max(a1, b1))
export const won = (n: number) => `${Math.round(n).toLocaleString('ko-KR')}`
export const dateLabel = (d: string) => `${d.slice(5)}(${DOW_LABEL[dayOfWeek(d)]})`

// ── 근무 조건 ──
export interface PtTerm {
  id: string
  employee_id: string
  season_id: string | null
  applicant_id?: string | null
  start_date: string
  end_date: string
  hourly_rate: number
  work_start: string
  work_end: string
  break_start: string | null
  break_end: string | null
  work_days: number[]
  supervisor_id: string | null
  duties: string | null
  canceled_at?: string | null
}

/** 하루 계약 근로 분(휴게 제외) */
export function contractDayMin(t: Pick<PtTerm, 'work_start' | 'work_end' | 'break_start' | 'break_end'>): number {
  const s = hmToMin(t.work_start) ?? 540, e = hmToMin(t.work_end) ?? 1080
  const bs = hmToMin(t.break_start), be = hmToMin(t.break_end)
  return Math.max(0, e - s - (bs !== null && be !== null ? overlap(s, e, bs, be) : 0))
}
/** 근무 요일 기준 주 소정근로 시간(명목) */
export const nominalWeeklyHours = (t: PtTerm) => (t.work_days.length * contractDayMin(t)) / 60

export const isContractDay = (t: PtTerm, date: string) => t.work_days.includes(dayOfWeek(date))

// ── 하루 자동 계산 ──
export interface AutoDay {
  ok: boolean               // 출근 · 퇴근이 모두 있어 계산 가능
  missing: 'in' | 'out' | 'both' | null
  regular: number           // 계약 시간 안
  overtime: number          // 계약 시간 밖(연장 후보)
  nightRegular: number
  nightOvertime: number
  breakMin: number
}

export function autoDay(t: PtTerm, date: string, checkInIso: string | null, checkOutIso: string | null): AutoDay {
  const inM = isoToKstMin(checkInIso), outM = isoToKstMin(checkOutIso)
  const empty: AutoDay = { ok: false, missing: null, regular: 0, overtime: 0, nightRegular: 0, nightOvertime: 0, breakMin: 0 }
  if (inM === null && outM === null) return { ...empty, missing: 'both' }
  if (inM === null) return { ...empty, missing: 'in' }
  if (outM === null) return { ...empty, missing: 'out' }
  const s = hmToMin(t.work_start) ?? 540, e = hmToMin(t.work_end) ?? 1080
  const bs = hmToMin(t.break_start), be = hmToMin(t.break_end)
  const contract = isContractDay(t, date)
  const start = contract ? Math.max(inM, s) : inM
  const end = outM
  if (end <= start) return { ...empty, ok: true }
  const brk = (a: number, b: number) => (bs !== null && be !== null ? overlap(a, b, bs, be) : 0)
  const night = (a: number, b: number) => overlap(a, b, 22 * 60, 24 * 60) + overlap(a, b, 0, 6 * 60)
  if (!contract) {
    const br = brk(start, end)
    return { ok: true, missing: null, regular: 0, overtime: end - start - br, nightRegular: 0, nightOvertime: night(start, end), breakMin: br }
  }
  // 계약 구간 [start, min(end, e)] / 연장 구간 [max(start, e), end]
  const rA = start, rB = Math.min(end, e)
  const regBreak = rB > rA ? brk(rA, rB) : 0
  const regular = Math.max(0, rB - rA - regBreak)
  const oA = Math.max(start, e), oB = end
  const otBreak = oB > oA ? brk(oA, oB) : 0
  const overtime = Math.max(0, oB - oA - otBreak)
  return {
    ok: true, missing: null, regular, overtime,
    nightRegular: rB > rA ? night(rA, rB) : 0,
    nightOvertime: oB > oA ? night(oA, oB) : 0,
    breakMin: regBreak + otBreak,
  }
}

// ── 확인된 날 ──
export interface PtWorkDay {
  work_date: string
  regular_min: number
  overtime_min: number
  night_min: number
  break_min: number
  overtime_approved: boolean
  adjusted: boolean
  adjust_note: string | null
  src_check_in: string | null
  src_check_out: string | null
  confirmed_by: string | null
  confirmed_at: string
}

/** 확인 뒤 원본 시각이 바뀌었는가 */
export const sourceChanged = (w: PtWorkDay, inIso: string | null, outIso: string | null) =>
  !w.adjusted && !(sameInstant(w.src_check_in ?? null, inIso ?? null) && sameInstant(w.src_check_out ?? null, outIso ?? null))
const sameInstant = (a: string | null, b: string | null) => (a === null || b === null) ? a === b : new Date(a).getTime() === new Date(b).getTime()

// ── 예상 급여(근무 중 근사값 — 주휴 · 공제 전) ──
export function estimatePay(t: PtTerm, policy: PtPolicy, days: PtWorkDay[], holidays: Set<string>): number {
  let sum = 0
  for (const w of days) sum += dayPay(t, policy, w, holidays).total
  return Math.round(sum)
}

const isRestDay = (date: string, holidays: Set<string>) => dayOfWeek(date) === 0 || holidays.has(date)

function dayPay(t: PtTerm, p: PtPolicy, w: PtWorkDay, holidays: Set<string>) {
  const rate = t.hourly_rate
  const worked = w.regular_min + w.overtime_min
  const base = (worked / 60) * rate
  let overtimeP = 0, holidayP = 0
  if (isRestDay(w.work_date, holidays)) {
    const upTo8 = Math.min(worked, 480), over8 = Math.max(0, worked - 480)
    holidayP = (upTo8 / 60) * rate * p.holiday_rate + (over8 / 60) * rate * p.holiday_over8_rate
  } else {
    overtimeP = (w.overtime_min / 60) * rate * p.overtime_rate
  }
  const nightP = (w.night_min / 60) * rate * p.night_rate
  return { base, overtimeP, holidayP, nightP, total: base + overtimeP + holidayP + nightP }
}

// ── 정산서 ──
export interface SettleChoices {
  lastWeekHoliday?: 'pay' | 'skip'          // 근무 마지막 주 주휴(설정 ask 일 때)
  pension?: number | null                    // 국민연금(손 입력)
  health?: number | null                     // 건강보험 + 장기요양(손 입력)
  insuranceChecked?: boolean                 // 가입 대상 여부를 확인했다
}

export interface SettleDayLine {
  date: string
  contract: boolean
  rest: boolean                 // 일요일 · 공휴일
  holidayName: string | null
  confirmed: boolean
  hasRecord: boolean
  regular: number; overtime: number; night: number
  pay: number                   // 그날 근로 급여 + 가산
  weeklyShare: number           // 그날로 나눈 주휴수당(소득세 일급 계산용)
  holidayPay: number            // 공휴일 유급 수당(그날)
  wage: number                  // 소득세 계산 일급
}
export interface SettleWeek {
  start: string; end: string
  contractDays: number
  weeklyHours: number
  attended: boolean             // 개근
  workedDays: number
  regular: number; overtime: number; night: number
  status: 'paid' | 'under15' | 'absent' | 'last_ask' | 'last_pay' | 'last_skip' | 'none'
  hours: number                 // 주휴 시간
  amount: number                // 주휴수당
}
export interface SettleItem { key: string; label: string; amount: number; formula: string }
export interface Settlement {
  period: { start: string; end: string }
  rate: number
  days: SettleDayLine[]
  weeks: SettleWeek[]
  totals: { workDays: number; regular: number; overtime: number; night: number; restWorked: number }
  items: SettleItem[]
  gross: number
  deductions: SettleItem[]
  deductionTotal: number
  net: number
  blockers: string[]            // 확정을 막는 것(확인 안 된 날 · 대기 선택 등)
  warnings: string[]
  insuranceFlag: boolean        // 국민연금 · 건강보험 가입 대상일 수 있음
  policy: PtPolicy
  choices: SettleChoices
}

const floor10 = (n: number) => Math.floor(n / 10) * 10

export function computeSettlement(args: {
  term: PtTerm
  policy: PtPolicy
  days: PtWorkDay[]
  records: { work_date: string; check_in_at: string | null; check_out_at: string | null }[]
  holidays: Record<string, string>      // 날짜 → 공휴일 이름
  choices?: SettleChoices
}): Settlement {
  const { term: t, policy: p } = args
  const choices = args.choices ?? {}
  const rate = t.hourly_rate
  const hol = new Set(Object.keys(args.holidays))
  const wdMap = new Map(args.days.map(d => [d.work_date, d]))
  const recMap = new Map(args.records.map(r => [r.work_date, r]))
  const dayMin = contractDayMin(t)
  const nominalWeekly = nominalWeeklyHours(t)
  const blockers: string[] = []
  const warnings: string[] = []

  // 날짜별
  const days: SettleDayLine[] = []
  for (let d = t.start_date; d <= t.end_date; d = addDays(d, 1)) {
    const w = wdMap.get(d)
    const rec = recMap.get(d)
    const hasRecord = !!rec && (!!rec.check_in_at || !!rec.check_out_at)
    const contract = isContractDay(t, d)
    const rest = isRestDay(d, hol)
    const pay = w ? dayPay(t, p, w, hol).total : 0
    // 공휴일 유급(근무 요일에 걸린 관공서 공휴일 — 일요일 제외)
    let holidayPay = 0
    if (contract && hol.has(d) && dayOfWeek(d) !== 0 && nominalWeekly >= p.weekly_holiday_min_hours) {
      holidayPay = (Math.min(dayMin, (nominalWeekly / 40) * 8 * 60) / 60) * rate
    }
    if (hasRecord && !w) blockers.push(`${dateLabel(d)} 근무가 아직 확인되지 않았습니다`)
    days.push({
      date: d, contract, rest, holidayName: args.holidays[d] ?? null, confirmed: !!w, hasRecord,
      regular: w?.regular_min ?? 0, overtime: w?.overtime_min ?? 0, night: w?.night_min ?? 0,
      pay, weeklyShare: 0, holidayPay, wage: 0,
    })
  }

  // 주별(월~일)
  const weeks: SettleWeek[] = []
  const firstMon = addDays(t.start_date, -((dayOfWeek(t.start_date) + 6) % 7))
  for (let ws = firstMon; ws <= t.end_date; ws = addDays(ws, 7)) {
    const we = addDays(ws, 6)
    const inWeek = days.filter(x => x.date >= ws && x.date <= we)
    // 소정 근로일 = 근무 요일이면서 공휴일이 아닌 날
    const cdays = inWeek.filter(x => x.contract && !(hol.has(x.date) && dayOfWeek(x.date) !== 0))
    const weeklyHours = (cdays.length * dayMin) / 60
    const attended = cdays.length > 0 && cdays.every(x => x.confirmed && x.regular > 0)
    const worked = inWeek.filter(x => x.confirmed && (x.regular + x.overtime) > 0)
    const last = we > t.end_date
    let status: SettleWeek['status'] = 'none'
    let hours = 0
    if (cdays.length === 0) status = 'none'
    else if (weeklyHours < p.weekly_holiday_min_hours) status = 'under15'
    else if (!attended) status = 'absent'
    else {
      hours = Math.min(8, (weeklyHours / 40) * 8)
      if (!last) status = 'paid'
      else {
        const mode = p.last_week_holiday === 'ask' ? (choices.lastWeekHoliday ?? null) : p.last_week_holiday
        status = mode === 'pay' ? 'last_pay' : mode === 'skip' ? 'last_skip' : 'last_ask'
        if (status === 'last_ask') blockers.push(`${dateLabel(ws)} 주(근무 마지막 주) 주휴수당 포함 여부를 골라 주세요`)
      }
    }
    const amount = (status === 'paid' || status === 'last_pay') ? Math.round(hours * rate) : 0
    // 소득세 일급용 — 그 주에 일한 날로 나눈다
    if (amount > 0 && worked.length > 0) {
      const share = amount / worked.length
      for (const x of worked) x.weeklyShare = share
    }
    weeks.push({
      start: ws, end: we, contractDays: cdays.length, weeklyHours, attended, workedDays: worked.length,
      regular: inWeek.reduce((s, x) => s + x.regular, 0), overtime: inWeek.reduce((s, x) => s + x.overtime, 0), night: inWeek.reduce((s, x) => s + x.night, 0),
      status, hours, amount,
    })
  }
  for (const x of days) x.wage = Math.round(x.pay + x.weeklyShare + x.holidayPay)

  // 합계 · 항목
  const sum = (f: (x: SettleDayLine) => number) => days.reduce((s, x) => s + f(x), 0)
  const regular = sum(x => x.regular), overtime = sum(x => x.overtime), night = sum(x => x.night)
  const restWorked = sum(x => x.rest ? x.regular + x.overtime : 0)
  const restOver8 = days.reduce((s, x) => s + (x.rest ? Math.max(0, x.regular + x.overtime - 480) : 0), 0)
  const restUpTo8 = restWorked - restOver8
  const otNonRest = sum(x => x.rest ? 0 : x.overtime)
  const workDays = days.filter(x => x.confirmed && (x.regular + x.overtime) > 0).length
  const hrs = (m: number) => fmtDur(m)
  const items: SettleItem[] = []
  const add = (key: string, label: string, amount: number, formula: string) => { if (amount > 0) items.push({ key, label, amount: Math.round(amount), formula }) }
  add('base', '근로 급여', ((regular + overtime) / 60) * rate, `${hrs(regular + overtime)}시간 × ${won(rate)}원`)
  add('overtime', '연장 가산', (otNonRest / 60) * rate * p.overtime_rate, `${hrs(otNonRest)}시간 × ${won(rate)}원 × ${p.overtime_rate}`)
  add('night', '야간 가산', (night / 60) * rate * p.night_rate, `${hrs(night)}시간 × ${won(rate)}원 × ${p.night_rate}`)
  add('holiday', '휴일 가산', (restUpTo8 / 60) * rate * p.holiday_rate + (restOver8 / 60) * rate * p.holiday_over8_rate,
    restOver8 > 0 ? `${hrs(restUpTo8)}시간 × ${p.holiday_rate} + ${hrs(restOver8)}시간 × ${p.holiday_over8_rate} (× ${won(rate)}원)` : `${hrs(restUpTo8)}시간 × ${won(rate)}원 × ${p.holiday_rate}`)
  const paidWeeks = weeks.filter(w => w.amount > 0)
  add('weekly', '주휴수당', paidWeeks.reduce((s, w) => s + w.amount, 0),
    paidWeeks.every(w => w.hours === paidWeeks[0]?.hours)
      ? `${fmtDur(Math.round((paidWeeks[0]?.hours ?? 0) * 60))}시간 × ${won(rate)}원 × ${paidWeeks.length}주`
      : `(${paidWeeks.map(w => fmtDur(Math.round(w.hours * 60))).join(' + ')})시간 × ${won(rate)}원`)
  const holDays = days.filter(x => x.holidayPay > 0)
  add('holiday_pay', '공휴일 유급수당', holDays.reduce((s, x) => s + x.holidayPay, 0),
    `${Array.from(new Set(holDays.map(x => x.holidayName ?? dateLabel(x.date)))).join(' · ')} ${holDays.length}일 × ${fmtDur(Math.round(holDays[0]?.holidayPay ? (holDays[0].holidayPay / rate) * 60 : 0))}시간 × ${won(rate)}원`)
  const gross = items.reduce((s, i) => s + i.amount, 0)

  // 공제
  const deductions: SettleItem[] = []
  const dailyTaxes = days.map(x => Math.max(0, x.wage - p.daily_deduction) * p.income_tax_rate * (1 - p.tax_credit_rate))
  const overDays = days.filter((x, i) => dailyTaxes[i] > 0)
  let incomeTax = floor10(Math.floor(dailyTaxes.reduce((s, v) => s + v, 0)))
  const rawTax = incomeTax
  if (incomeTax < p.min_tax) incomeTax = 0
  const taxRate = Math.round(p.income_tax_rate * (1 - p.tax_credit_rate) * 1000) / 10
  deductions.push({ key: 'income_tax', label: '소득세', amount: incomeTax,
    formula: overDays.length === 0 ? `일급이 ${won(p.daily_deduction)}원 이하 — 없음`
      : `${overDays.length}일 (일급 − ${won(p.daily_deduction)}원) × ${taxRate}%${incomeTax === 0 ? ` = ${won(rawTax)}원, ${won(p.min_tax)}원 미만이라 징수 안 함` : ''}` })
  const localTax = floor10(incomeTax * p.local_tax_rate)
  deductions.push({ key: 'local_tax', label: '지방소득세', amount: localTax, formula: `소득세 × ${Math.round(p.local_tax_rate * 100)}%` })
  const empIns = Math.floor(gross * p.employment_ins_rate)
  deductions.push({ key: 'employment_ins', label: '고용보험', amount: empIns, formula: `${won(gross)}원 × ${Math.round(p.employment_ins_rate * 1000) / 10}%` })

  // 국민연금 · 건강보험 — 근무 1개월 이상 + 한 달에 8일 이상 일한 달이 있으면 가입 대상일 수 있다
  const monthCount: Record<string, number> = {}
  for (const x of days) if (x.confirmed && (x.regular + x.overtime) > 0) monthCount[x.date.slice(0, 7)] = (monthCount[x.date.slice(0, 7)] ?? 0) + 1
  const spanMonth = addMonths(t.start_date, 1) <= addDays(t.end_date, 1)
  const insuranceFlag = spanMonth && Object.values(monthCount).some(c => c >= 8)
  const pension = Math.max(0, Math.round(Number(choices.pension ?? 0) || 0))
  const health = Math.max(0, Math.round(Number(choices.health ?? 0) || 0))
  if (pension > 0 || insuranceFlag) deductions.push({ key: 'pension', label: '국민연금', amount: pension, formula: '직접 입력' })
  if (health > 0 || insuranceFlag) deductions.push({ key: 'health', label: '건강보험 · 장기요양', amount: health, formula: '직접 입력' })
  if (insuranceFlag && !choices.insuranceChecked) blockers.push('근무 1개월 이상 · 한 달 8일 이상 — 국민연금 · 건강보험 가입 대상인지 확인하고 금액(없으면 0)을 확인해 주세요')

  const deductionTotal = deductions.reduce((s, d) => s + d.amount, 0)
  if (workDays === 0) blockers.push('확인된 근무일이 없습니다')
  if (rate < p.min_wage) warnings.push(`시급 ${won(rate)}원이 설정된 최저임금 ${won(p.min_wage)}원보다 낮습니다`)

  return {
    period: { start: t.start_date, end: t.end_date }, rate, days, weeks,
    totals: { workDays, regular, overtime, night, restWorked },
    items, gross, deductions, deductionTotal, net: gross - deductionTotal,
    blockers, warnings, insuranceFlag, policy: p, choices,
  }
}

function addMonths(date: string, n: number): string {
  const d = new Date(`${date}T00:00:00Z`)
  d.setUTCMonth(d.getUTCMonth() + n)
  return d.toISOString().slice(0, 10)
}

// ── 임금명세서 ──
export interface Payslip {
  company: string
  name: string
  loginId: string | null
  period: { start: string; end: string }
  paidOn: string | null
  rate: number
  workDays: number
  totalMin: number
  overtimeMin: number
  nightMin: number
  restMin: number
  items: SettleItem[]
  gross: number
  deductions: SettleItem[]
  deductionTotal: number
  net: number
  version: number | null
  draft: boolean          // 확정 전 미리보기
}

export const COMPANY_NAME = '다올커머스'

export function payslipFrom(s: Pick<Settlement, 'period' | 'rate' | 'totals' | 'items' | 'gross' | 'deductions' | 'deductionTotal' | 'net'>,
  meta: { name: string; loginId?: string | null; paidOn?: string | null; version?: number | null; draft?: boolean }): Payslip {
  return {
    company: COMPANY_NAME, name: meta.name, loginId: meta.loginId ?? null,
    period: s.period, paidOn: meta.paidOn ?? null, rate: s.rate,
    workDays: s.totals.workDays, totalMin: s.totals.regular + s.totals.overtime,
    overtimeMin: s.totals.overtime, nightMin: s.totals.night, restMin: s.totals.restWorked,
    items: s.items, gross: s.gross,
    deductions: s.deductions.filter(d => d.amount > 0 || d.key === 'income_tax' || d.key === 'employment_ins'),
    deductionTotal: s.deductionTotal, net: s.net,
    version: meta.version ?? null, draft: !!meta.draft,
  }
}

/** 문자 · 메신저에 붙여 넣을 임금명세서 글 (2026-12-17 사용자 요청 — 아르바이트 연락처로 보낼 수 있게 복사) */
export function payslipText(ps: Payslip): string {
  const L: string[] = []
  L.push(`[${ps.company} 임금명세서]${ps.draft ? ' (확정 전 미리보기)' : ''}`)
  L.push(`성명: ${ps.name}`)
  L.push(`근무 기간: ${ps.period.start} ~ ${ps.period.end}`)
  L.push(`지급일: ${ps.paidOn ?? '미정'}`)
  L.push(`시급: ${won(ps.rate)}원 · 근로일수 ${ps.workDays}일 · 총 근로 ${fmtDur(ps.totalMin)}시간`)
  const extra = [ps.overtimeMin ? `연장 ${fmtDur(ps.overtimeMin)}` : '', ps.nightMin ? `야간 ${fmtDur(ps.nightMin)}` : '', ps.restMin ? `휴일 ${fmtDur(ps.restMin)}` : ''].filter(Boolean)
  if (extra.length) L.push(`(${extra.join(' · ')}시간)`)
  L.push('')
  L.push('■ 지급')
  for (const i of ps.items) L.push(`${i.label}: ${won(i.amount)}원 (${i.formula})`)
  L.push(`지급 합계: ${won(ps.gross)}원`)
  L.push('')
  L.push('■ 공제')
  for (const d of ps.deductions) L.push(`${d.label}: ${won(d.amount)}원${d.formula ? ` (${d.formula})` : ''}`)
  L.push(`공제 합계: ${won(ps.deductionTotal)}원`)
  L.push('')
  L.push(`실지급액: ${won(ps.net)}원`)
  return L.join('\n')
}

// ── 계정 ID ──
/** pt + 연도 2자리 + 순번 3자리 — 그 해 이미 쓴 가장 큰 번호 + 1 */
export function nextLoginId(year: number, used: string[]): string {
  const yy = String(year % 100).padStart(2, '0')
  const re = new RegExp(`^pt${yy}(\\d{3})$`)
  const max = used.reduce((m, id) => { const r = re.exec(id); return r ? Math.max(m, Number(r[1])) : m }, 0)
  return `pt${yy}${String(max + 1).padStart(3, '0')}`
}

/** 계정 첫 비밀번호 — 화면에 한 번만 보여 주고 저장하지 않는다 */
export function makeTempPassword(): string {
  const letters = 'abcdefghjkmnpqrstuvwxyz'
  const rnd = (n: number) => Math.floor(Math.random() * n)
  return `Daol-${String(1000 + rnd(9000))}-${letters[rnd(letters.length)]}${letters[rnd(letters.length)]}`
}

/** 만 나이 */
export function ageOn(birth: string | null | undefined, on: string): number | null {
  if (!birth || !/^\d{4}-\d{2}-\d{2}/.test(birth)) return null
  const [by, bm, bd] = birth.slice(0, 10).split('-').map(Number)
  const [y, m, d] = on.slice(0, 10).split('-').map(Number)
  return y - by - ((m < bm || (m === bm && d < bd)) ? 1 : 0)
}

/** 가려진 계좌 · 주민번호 */
export function maskAccount(v: string): string {
  const digits = v.replace(/\D/g, '')
  if (digits.length <= 4) return v.replace(/\d/g, '*')
  let i = 0
  return v.replace(/\d/g, d => { i += 1; return i > digits.length - 4 ? d : '*' })
}
export function maskRrn(v: string): string {
  const digits = v.replace(/\D/g, '')
  if (digits.length < 7) return '******-*******'
  return `${digits.slice(0, 6)}-${digits.slice(6, 7)}******`
}
