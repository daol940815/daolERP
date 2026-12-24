// DC 퇴직연금 부담금 계산 (212, 2026-12-21 — 시안 docs/mockups/연봉이력_DC정산_시안.html · docs/hr-track.md)
// 화면 · 서버가 함께 쓰는 순수 함수. DB 접근은 lib/dc-pension.server.ts.
//
// 사용자 결정(2026-12-21): 제도 = DC형, 임원 포함 전원 · 임금총액 = 월급(세전) 전체(비과세 포함) + 월급 외 지급(상여 · 연차수당 등)
// · 월급 인상은 보통 그 해 1월부터(해 중간 변경은 날짜 줄) · 입사 · 퇴사 달 · 해 중간 변경은 그 달 일수로 나눈다 · 부담금 원 미만 올림.
// 부담금 = 그 해 임금총액 ÷ 12 (근로자퇴직급여 보장법 20조 — 연 1회 이상, 퇴사 때 미납분은 14일 안에)
//
// 214(2026-12-22 사용자 승인 — 시안 docs/mockups/급여대장_DC납입_시안.html, 권장안대로):
//   · 급여대장(payroll_months)이 있는 달 = 실제 지급한 임금총액 그대로(일할 안 함 — 실지급이 이미 반영). 없는 달 = 월급 이력 추정(지금처럼).
//   · 퇴사한 달 뒤에 지급한 대장 줄(마지막 정산분)은 퇴사 해 임금총액에 더한다. 입사 달 전 줄은 무시.
//   · 그 해 재직 달이 모두 대장이면 '월급 외 지급' 칸은 계산에서 뺀다(대장에 상여 · 수당이 이미 있음 — 이중 방지).
//   · 대장에 연차수당이 있으면(퇴사 달 이후) 퇴사 연차수당 자동 계산을 하지 않는다.
//   · 휴직 표시는 기록만 — 나누는 수는 12 고정(법 문구 그대로, 규약에 다른 정함이 있으면 그때 바꾼다).
//   · 실제 납입 = 납입 내역(dc_payments) 유효 줄 합계(서버가 input.paid_amount 로 넣는다).

export interface PayTerm { id?: string; effective_from: string; monthly_pay: number; base_pay?: number | null; nontax_pay?: number | null; other_pay?: number | null; memo?: string | null; source?: string }
export interface DcYearInput { extra_pay?: number | null; extra_note?: string | null; paid_amount?: number | null; paid_on?: string | null; memo?: string | null; paid_count?: number }

/** 급여대장 1달 — 임금 9항목 합(임금총액) · 연차수당 · 휴직 표시 */
export interface PayrollMonth { ym: string; wage: number; leave_pay: number; on_leave: boolean }
export type PayrollMap = Map<string, PayrollMonth>   // 'YYYY-MM' → 그 달 대장

/** 대장 임금 9항목 — 화면 · 양식 · 서버가 같은 순서를 쓴다 */
export const PAYROLL_ITEMS = [
  { key: 'base_pay', label: '기본급' },
  { key: 'overtime_pay', label: '연장근로수당' },
  { key: 'night_pay', label: '야간근로수당' },
  { key: 'holiday_pay', label: '휴일근로수당' },
  { key: 'position_pay', label: '직책수당' },
  { key: 'bonus_pay', label: '정기상여' },
  { key: 'leave_pay', label: '연차수당' },
  { key: 'meal_pay', label: '식대' },
  { key: 'other_wage', label: '기타임금' },
] as const
export type PayrollItemKey = typeof PAYROLL_ITEMS[number]['key']
export const payrollWage = (r: Partial<Record<PayrollItemKey, number | null>>) =>
  PAYROLL_ITEMS.reduce((s, it) => s + (Number(r[it.key] ?? 0) || 0), 0)

const parse = (s: string) => { const [y, m, d] = s.split('-').map(Number); return Date.UTC(y, m - 1, d) }
const iso = (t: number) => new Date(t).toISOString().slice(0, 10)
const DAY = 86400_000
const daysIn = (y: number, m: number) => new Date(Date.UTC(y, m, 0)).getUTCDate()   // m: 1~12
const pad = (n: number) => String(n).padStart(2, '0')

/** 그 날 적용되는 월급(없으면 null) — terms 는 적용일 오름차순 */
export function termAt(terms: PayTerm[], date: string): PayTerm | null {
  let hit: PayTerm | null = null
  for (const t of terms) { if (t.effective_from <= date) hit = t; else break }
  return hit
}
export const sortTerms = (terms: PayTerm[]) => [...terms].sort((a, b) => a.effective_from.localeCompare(b.effective_from))

export interface PeriodPay {
  wage: number                 // 월급 환산 임금(원 미만 반올림)
  months: { ym: string; amount: number; note: string; src: 'payroll' | 'estimate' | 'none' }[]
  payrollMonths: number        // 대장(실지급)으로 계산한 달 수
  estMonths: number            // 월급 이력으로 추정한 달 수
  gapDays: number              // 재직했는데 월급 기록이 없는 날 수(대장도 없는 달만)
  gapFrom: string | null
  gapTo: string | null
}

/** from ~ to(포함) 재직 기간의 임금. 달마다: 대장이 있으면 그 달 실지급 임금총액, 없으면 적용 월급 × 그 달 안 재직일 ÷ 그 달 일수 (온 달이면 월급 그대로) */
export function payForPeriod(termsIn: PayTerm[], from: string, to: string, payroll?: PayrollMap | null): PeriodPay {
  const terms = sortTerms(termsIn)
  const out: PeriodPay = { wage: 0, months: [], payrollMonths: 0, estMonths: 0, gapDays: 0, gapFrom: null, gapTo: null }
  if (!from || !to || to < from) return out
  let [y, m] = from.split('-').map(Number)
  const [ey, em] = to.split('-').map(Number)
  let total = 0
  while (y < ey || (y === ey && m <= em)) {
    const dim = daysIn(y, m)
    const mStart = `${y}-${pad(m)}-01`, mEnd = `${y}-${pad(m)}-${pad(dim)}`
    const s = from > mStart ? from : mStart, e = to < mEnd ? to : mEnd
    const pr = payroll?.get(`${y}-${pad(m)}`)
    if (pr) {
      total += pr.wage
      out.payrollMonths++
      out.months.push({ ym: `${y}-${pad(m)}`, amount: Math.round(pr.wage), note: `대장 ${pr.wage.toLocaleString('ko-KR')}${pr.on_leave ? ' (휴직)' : ''}`, src: 'payroll' })
      m++; if (m > 12) { m = 1; y++ }
      continue
    }
    let amount = 0
    const parts: string[] = []
    // 달 안에서 월급이 바뀌는 지점으로 나눈다
    const cuts = terms.map(t => t.effective_from).filter(d => d > s && d <= e)
    const bounds = [s, ...cuts]
    for (let i = 0; i < bounds.length; i++) {
      const a = bounds[i]
      const b = i + 1 < bounds.length ? iso(parse(bounds[i + 1]) - DAY) : e
      const days = Math.round((parse(b) - parse(a)) / DAY) + 1
      const t = termAt(terms, a)
      if (!t) {
        out.gapDays += days
        if (!out.gapFrom) out.gapFrom = a
        out.gapTo = b
        continue
      }
      const v = days === dim ? t.monthly_pay : t.monthly_pay * days / dim
      amount += v
      parts.push(days === dim ? `${t.monthly_pay.toLocaleString('ko-KR')}` : `${t.monthly_pay.toLocaleString('ko-KR')} × ${days}/${dim}일`)
    }
    total += amount
    if (parts.length) out.estMonths++
    out.months.push({ ym: `${y}-${pad(m)}`, amount: Math.round(amount), note: parts.join(' + ') || '월급 없음', src: parts.length ? 'estimate' : 'none' })
    m++; if (m > 12) { m = 1; y++ }
  }
  out.wage = Math.round(total)
  return out
}

/** 연차수당 1일 = 통상시급(월급 ÷ 209, 원 미만 올림) × 8시간 */
export const dailyLeavePay = (monthly: number) => Math.ceil(monthly / 209) * 8

export interface DcYearRow {
  year: number
  from: string; to: string           // 그 해 재직 기간
  wage: number                       // 월급 환산 임금
  extra: number                      // 월급 외 지급(입력 — 그 해가 모두 대장이면 0, 원래 입력값은 extraIgnored)
  extraNote: string | null
  extraIgnored: number               // 대장으로 대체돼 계산에서 뺀 월급 외 지급 입력값
  extraLocked: boolean               // 그 해 재직 달이 모두 대장 — 월급 외 지급 칸 잠금
  payrollMonths: number              // 대장(실지급) 달 수
  estMonths: number                  // 월급 이력 추정 달 수
  afterResign: number                // 퇴사 달 뒤에 지급한 대장 금액(퇴사 해에 더함)
  paidCount: number                  // 납입 내역 건수
  leavePay: number                   // 퇴사 연차수당(퇴사 해만, 자동)
  leavePayNote: string | null
  gross: number                      // 임금총액
  due: number                        // 부담금 = ceil(gross / 12)
  paid: number | null                // 실제 납입(입력, 모름 = null)
  paidOn: string | null
  unpaid: number | null              // due − paid (paid 모르면 null)
  gapDays: number; gapFrom: string | null; gapTo: string | null
  summary: string                    // 월급 구성 요약 (예: 2,200,000 × 6개월)
  status: 'nopay' | 'gap' | 'unknown' | 'unpaid' | 'done' | 'over'
}

function summarize(p: PeriodPay): string {
  // 같은 설명이 이어지는 달을 묶는다: "2,200,000 × 6개월 + 2,400,000 × 3/31일"
  // 대장 달은 '대장 n개월 합계'로 묶는다 (금액이 달마다 달라 하나씩 쓰면 길다)
  const ledger = p.months.filter(mo => mo.src === 'payroll')
  const groups: { note: string; n: number }[] = []
  for (const mo of p.months) {
    if (mo.src === 'payroll') continue
    const last = groups[groups.length - 1]
    if (last && last.note === mo.note) last.n++
    else groups.push({ note: mo.note, n: 1 })
  }
  const parts = groups.map(g => (g.n > 1 ? `${g.note} × ${g.n}개월` : g.note))
  if (ledger.length) parts.unshift(`대장 ${ledger.length}개월 ${ledger.reduce((s, mo) => s + mo.amount, 0).toLocaleString('ko-KR')}`)
  return parts.join(' + ')
}

/** 직원 1명의 한 해 DC 부담금. asOf 를 주면 그 날까지(누계) — 진행 중인 해를 '오늘까지'로 볼 때 */
export function dcYear(args: {
  year: number; hireDate: string; resignDate: string | null; terms: PayTerm[]; input?: DcYearInput | null
  leavePayDays?: number   // 퇴사 해에만 — 퇴사로 생긴 연차수당 일수(연차 정산 결과)
  payroll?: PayrollMap | null
  asOf?: string | null
}): DcYearRow | null {
  const { year, hireDate, resignDate, terms, input, payroll } = args
  const ys = `${year}-01-01`, ye = `${year}-12-31`
  const from = hireDate > ys ? hireDate : ys
  let to = resignDate && resignDate < ye ? resignDate : ye
  if (args.asOf && args.asOf < to) to = args.asOf
  if (!hireDate || from > to) return null
  const p = payForPeriod(terms, from, to, payroll)
  // 퇴사 달 뒤에 지급한 대장 줄 = 마지막 정산분 → 퇴사 해에 더한다
  let afterResign = 0, afterLeavePay = 0
  const resignYm = resignDate ? resignDate.slice(0, 7) : null
  if (payroll && resignYm && resignDate! >= ys && resignDate! <= ye) {
    payroll.forEach(pr => { if (pr.ym > resignYm) { afterResign += pr.wage; afterLeavePay += pr.leave_pay } })
  }
  const extraInput = Math.round(Number(input?.extra_pay ?? 0)) || 0
  const extraLocked = p.months.length > 0 && p.months.every(mo => mo.src === 'payroll')
  const extra = extraLocked ? 0 : extraInput
  // 대장에 퇴사 달 이후 연차수당이 있으면 자동 계산하지 않는다(이중 방지)
  let ledgerLeavePay = afterLeavePay
  if (payroll && resignYm) { const rm = payroll.get(resignYm); if (rm) ledgerLeavePay += rm.leave_pay }
  let leavePay = 0, leavePayNote: string | null = null
  if (ledgerLeavePay <= 0 && args.leavePayDays && args.leavePayDays > 0 && resignDate && resignDate <= ye && resignDate >= ys) {
    const t = termAt(sortTerms(terms), resignDate)
    if (t) {
      const per = dailyLeavePay(t.monthly_pay)
      leavePay = Math.round(per * args.leavePayDays)
      leavePayNote = `퇴사 연차수당 ${args.leavePayDays}일 (통상시급 ${Math.ceil(t.monthly_pay / 209).toLocaleString('ko-KR')} × 8시간)`
    }
  }
  const gross = p.wage + afterResign + extra + leavePay
  const due = Math.ceil(gross / 12)
  const paid = input?.paid_amount == null ? null : Math.round(Number(input.paid_amount))
  const unpaid = paid == null ? null : due - paid
  const nopay = p.months.every(mo => mo.src === 'none') && afterResign === 0
  const status: DcYearRow['status'] = nopay ? 'nopay' : p.gapDays > 0 ? 'gap' : paid == null ? 'unknown' : unpaid! > 0 ? 'unpaid' : unpaid! < 0 ? 'over' : 'done'
  return {
    year, from, to, wage: p.wage + afterResign, extra, extraNote: input?.extra_note ?? null,
    extraIgnored: extraLocked ? extraInput : 0, extraLocked, payrollMonths: p.payrollMonths, estMonths: p.estMonths, afterResign,
    paidCount: input?.paid_count ?? (paid == null ? 0 : 1),
    leavePay, leavePayNote, gross, due,
    paid, paidOn: input?.paid_on ?? null, unpaid,
    gapDays: p.gapDays, gapFrom: p.gapFrom, gapTo: p.gapTo,
    summary: summarize(p) + (afterResign ? ` + 퇴사 뒤 지급 ${afterResign.toLocaleString('ko-KR')}` : ''), status,
  }
}

export const DC_STATUS_LABEL: Record<DcYearRow['status'], string> = {
  nopay: '급여 없음', gap: '빈 기간', unknown: '납입 없음', unpaid: '미납', done: '납입 완료', over: '더 냄',
}

export interface DcSettlement {
  rows: DcYearRow[]
  total: number            // 부담금 합계
  paid: number             // 입력된 납입 합계
  unpaid: number           // 넣을 금액 = Σ max(0, 미납) (납입 모르는 해는 부담금 전액)
  unknownYears: number[]   // 납입을 모르는 해
  blocked: boolean         // 급여 없음 · 빈 기간이 있으면 금액을 확정할 수 없음
  due: string | null       // 납입 기한 = 퇴사일 + 14일
  ledger?: boolean         // 실제 납입이 납입 내역(214) 합계 — 화면에서 손 입력 대신 납입 내역으로 안내
}

/** 퇴사 정산 — 입사 해부터 퇴사 해까지 */
export function dcSettlement(args: { hireDate: string; resignDate: string; terms: PayTerm[]; inputs: Record<number, DcYearInput>; leavePayDays: number; payroll?: PayrollMap | null; ledger?: boolean }): DcSettlement {
  const rows: DcYearRow[] = []
  const y0 = Number(args.hireDate.slice(0, 4)), y1 = Number(args.resignDate.slice(0, 4))
  for (let y = y0; y <= y1; y++) {
    const r = dcYear({ year: y, hireDate: args.hireDate, resignDate: args.resignDate, terms: args.terms, input: args.inputs[y], leavePayDays: y === y1 ? args.leavePayDays : 0, payroll: args.payroll })
    if (r) rows.push(r)
  }
  const total = rows.reduce((s, r) => s + r.due, 0)
  const paid = rows.reduce((s, r) => s + (r.paid ?? 0), 0)
  const unpaid = rows.reduce((s, r) => s + (r.paid == null ? r.due : Math.max(0, r.due - r.paid)), 0)
  return {
    rows, total, paid, unpaid,
    unknownYears: rows.filter(r => r.paid == null).map(r => r.year),
    blocked: rows.some(r => r.status === 'nopay' || r.status === 'gap'),
    due: iso(parse(args.resignDate) + 14 * DAY),
    ledger: args.ledger === true,
  }
}

export const won = (n: number | null | undefined) => (n == null ? '-' : Math.round(n).toLocaleString('ko-KR'))
