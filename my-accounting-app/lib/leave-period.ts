// 연차 산정 기간 (209, 2026-12-16 대표 승인 — 입사일 기준 전환, 2027-01-01 시행)
// 시안 docs/mockups/연차_입사일기준_시안.html · 결정 docs/hr-track.md "2026-12-16 대표 승인".
//
// - 2026-12-31 까지: 회계연도(1/1 ~ 12/31) 기간.
// - 2027-01-01 부터: 각자 입사 기념일 ~ 다음 기념일 전날이 한 기간.
//   · 전환 기간 = 2027-01-01 ~ 2027년 기념일 전날 → 비례 부여(직전 기준 일수 × 기간 일수 ÷ 365, 0.5 올림) 한 번.
//   · 1월 1일 입사자는 전환 기간 없음(그날이 곧 기념일).
//   · 2027-01-01 에 1년 미만이던 직원 · 이후 입사자: 입사 1년까지 한 달 개근마다 1일(월 발생), 1년 되는 날 15일.
// - 기념일 부여 = 15 + (근속-1)/2 내림, 최대 25 (근속 = 그 기간 시작일에 채운 햇수).
// - 기간이 끝나면 기본 잔여는 소멸 · 수당 대상(일수만 표시 — 사용 촉진 61조를 하지 않았다면 수당), 보상 잔여는 다음 기간으로 이월.
// 순수 함수만 둔다(서버 · 화면 공용).

export const HIRE_BASIS_FROM = '2027-01-01'

export type PeriodKind = 'year' | 'transition' | 'first' | 'anniv'
export const PERIOD_KIND_LABEL: Record<PeriodKind, string> = {
  year: '회계연도', transition: '전환 기간', first: '입사 1년 미만', anniv: '입사일 기준',
}

export interface LeavePeriod {
  start: string
  end: string
  kind: PeriodKind
  years: number          // 기간 시작일에 채운 근속 햇수
}

const iso = (d: Date) => d.toISOString().slice(0, 10)
const parse = (s: string) => { const [y, m, d] = s.split('-').map(Number); return { y, m, d } }
export function addYears(s: string, n: number) { const { y, m, d } = parse(s); return iso(new Date(Date.UTC(y + n, m - 1, d))) }
export function addMonths(s: string, n: number) { const { y, m, d } = parse(s); return iso(new Date(Date.UTC(y, m - 1 + n, d))) }
export function addDays(s: string, n: number) { const { y, m, d } = parse(s); return iso(new Date(Date.UTC(y, m - 1, d + n))) }
export const daysBetween = (a: string, b: string) => Math.round((Date.UTC(parse(b).y, parse(b).m - 1, parse(b).d) - Date.UTC(parse(a).y, parse(a).m - 1, parse(a).d)) / 86400_000)

/** a 시점에 채운 근속 햇수 */
export function completedYears(hire: string, at: string): number {
  let n = parse(at).y - parse(hire).y
  if (addYears(hire, n) > at) n -= 1
  return Math.max(0, n)
}
/** 근속 n년 기본 일수 (1년 미만 0) */
export const baseRate = (years: number) => (years >= 1 ? Math.min(25, 15 + Math.floor((years - 1) / 2)) : 0)
export const ceilHalf = (n: number) => Math.ceil(n * 2 - 1e-9) / 2

/** 2027-01-01 이후 첫 기념일(입사 후 k≥1년, HIRE_BASIS_FROM 이상) */
export function firstAnnivAfterBasis(hire: string): string {
  if (hire >= HIRE_BASIS_FROM) return addYears(hire, 1)
  let k = Math.max(1, parse(HIRE_BASIS_FROM).y - parse(hire).y - 1)
  while (addYears(hire, k) < HIRE_BASIS_FROM) k++
  return addYears(hire, k)
}

/** date 가 속한 산정 기간. 입사일이 없거나 2026년 이전 날짜는 회계연도 */
export function periodOf(hire: string | null, date: string): LeavePeriod {
  const y = parse(date).y
  const yearPeriod = (): LeavePeriod => ({ start: `${y}-01-01`, end: `${y}-12-31`, kind: 'year', years: hire && hire <= `${y}-01-01` ? completedYears(hire, `${y}-01-01`) : 0 })
  if (!hire || date < HIRE_BASIS_FROM) return yearPeriod()
  if (date < hire) return yearPeriod()   // 입사 전 날짜 — 표시용
  const a0 = firstAnnivAfterBasis(hire)
  if (date < a0) {
    const start = hire >= HIRE_BASIS_FROM ? hire : HIRE_BASIS_FROM
    const under1 = addYears(hire, 1) === a0
    return { start, end: addDays(a0, -1), kind: under1 ? 'first' : 'transition', years: completedYears(hire, start) }
  }
  let start = a0
  while (addYears(start, 1) <= date) start = addYears(start, 1)
  return { start, end: addDays(addYears(start, 1), -1), kind: 'anniv', years: completedYears(hire, start) }
}

/** 다음 기간 (기간 끝 다음 날의 기간) */
export const nextPeriod = (hire: string | null, p: LeavePeriod) => periodOf(hire, addDays(p.end, 1))

export const periodLabel = (p: Pick<LeavePeriod, 'start' | 'end' | 'kind'>) =>
  `${p.start} ~ ${p.end}${p.kind === 'transition' ? ' 전환 기간' : p.kind === 'first' ? ' 입사 1년 미만' : ''}`

/** 전환 비례 부여 일수 — 직전 기준 일수(2027-01-01 근속) × 전환 기간 일수 ÷ 365, 0.5 올림 */
export function transitionDays(hire: string): { days: number; rate: number; periodDays: number } {
  const a0 = firstAnnivAfterBasis(hire)
  const periodDays = daysBetween(HIRE_BASIS_FROM, a0)
  const rate = baseRate(completedYears(hire, HIRE_BASIS_FROM))
  return { days: rate && periodDays > 0 ? ceilHalf(rate * periodDays / 365) : 0, rate, periodDays }
}

/** 1년 미만 월 발생 날짜(입사 후 1~11개월째) 중 [from, to] 안의 것 */
export function monthlyDates(hire: string, from: string, to: string): string[] {
  const out: string[] = []
  const oneYear = addYears(hire, 1)
  for (let m = 1; m <= 11; m++) {
    const d = addMonths(hire, m)
    if (d >= oneYear) break
    if (d >= from && d <= to) out.push(d)
  }
  return out
}

// ── 갱신 (이번 달 갱신 탭 · 알림) ─────────────────────────
export type RenewalKind = 'transition' | 'base' | 'monthly' | 'carry'
export interface RenewalEvent {
  date: string                 // 부여일 = 새 기간 시작일 · 월 발생일
  kind: RenewalKind
  period: LeavePeriod          // 부여가 들어갈 기간
  prev?: LeavePeriod           // carry: 끝난(끝날) 기간
  days: number | null          // carry 는 서버가 이전 기간 잔여로 채운다
  rule: string
}

/** [from, to] 사이(2027-01-01 이후)에 생기는 갱신 — 기념일 부여 · 전환 비례 · 1년 미만 월 발생 · 보상 이월 */
export function renewalEvents(hire: string | null, from: string, to: string): RenewalEvent[] {
  if (!hire) return []
  let lo = from < HIRE_BASIS_FROM ? HIRE_BASIS_FROM : from
  if (lo < hire) lo = hire
  if (lo > to) return []
  const out: RenewalEvent[] = []
  let p = periodOf(hire, lo)
  for (let guard = 0; guard < 24 && p.start <= to; guard++) {
    if (p.start >= lo) {
      const prev = periodOf(hire, addDays(p.start, -1))
      if (p.kind === 'transition') {
        const t = transitionDays(hire)
        out.push({ date: p.start, kind: 'transition', period: p, days: t.days, rule: `직전 기준 ${t.rate}일 × 전환 기간 ${t.periodDays}일 ÷ 365 (0.5 올림)` })
      }
      if (p.kind === 'anniv') {
        out.push({ date: p.start, kind: 'base', period: p, days: baseRate(p.years), rule: `근속 ${p.years}년 → 15 + ${Math.floor((p.years - 1) / 2)}${baseRate(p.years) === 25 ? ' (최대 25)' : ''}` })
      }
      // 보상 이월 — 새 기간이 이어지는 경우만(입사 후 첫 기간은 이전 기간 없음)
      if (!(p.kind === 'first' && p.start === hire)) {
        out.push({ date: p.start, kind: 'carry', period: p, prev, days: null, rule: `${prev.start} ~ ${prev.end} 보상 잔여 이월` })
      }
    }
    p = nextPeriod(hire, p)
  }
  for (const d of monthlyDates(hire, lo, to)) {
    const n = Math.round(daysBetween(hire, d) / 30.44)
    out.push({ date: d, kind: 'monthly', period: periodOf(hire, d), days: 1, rule: `입사 ${n}개월째 개근 (결근한 달이면 빼기)` })
  }
  return out.sort((a, b) => a.date.localeCompare(b.date))
}
