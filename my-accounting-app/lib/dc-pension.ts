// DC 퇴직연금 부담금 계산 (212, 2026-12-21 — 시안 docs/mockups/연봉이력_DC정산_시안.html · docs/hr-track.md)
// 화면 · 서버가 함께 쓰는 순수 함수. DB 접근은 lib/dc-pension.server.ts.
//
// 사용자 결정(2026-12-21): 제도 = DC형, 임원 포함 전원 · 임금총액 = 월급(세전) 전체(비과세 포함) + 월급 외 지급(상여 · 연차수당 등)
// · 월급 인상은 보통 그 해 1월부터(해 중간 변경은 날짜 줄) · 입사 · 퇴사 달 · 해 중간 변경은 그 달 일수로 나눈다 · 부담금 원 미만 올림.
// 부담금 = 그 해 임금총액 ÷ 12 (근로자퇴직급여 보장법 20조 — 연 1회 이상, 퇴사 때 미납분은 14일 안에)

export interface PayTerm { id?: string; effective_from: string; monthly_pay: number; base_pay?: number | null; nontax_pay?: number | null; other_pay?: number | null; memo?: string | null; source?: string }
export interface DcYearInput { extra_pay?: number | null; extra_note?: string | null; paid_amount?: number | null; paid_on?: string | null; memo?: string | null }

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
  months: { ym: string; amount: number; note: string }[]
  gapDays: number              // 재직했는데 월급 기록이 없는 날 수
  gapFrom: string | null
  gapTo: string | null
}

/** from ~ to(포함) 재직 기간의 월급 환산 임금. 달마다: 적용 월급 × 그 달 안 재직일 ÷ 그 달 일수 (온 달이면 월급 그대로) */
export function payForPeriod(termsIn: PayTerm[], from: string, to: string): PeriodPay {
  const terms = sortTerms(termsIn)
  const out: PeriodPay = { wage: 0, months: [], gapDays: 0, gapFrom: null, gapTo: null }
  if (!from || !to || to < from) return out
  let [y, m] = from.split('-').map(Number)
  const [ey, em] = to.split('-').map(Number)
  let total = 0
  while (y < ey || (y === ey && m <= em)) {
    const dim = daysIn(y, m)
    const mStart = `${y}-${pad(m)}-01`, mEnd = `${y}-${pad(m)}-${pad(dim)}`
    const s = from > mStart ? from : mStart, e = to < mEnd ? to : mEnd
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
    out.months.push({ ym: `${y}-${pad(m)}`, amount: Math.round(amount), note: parts.join(' + ') || '월급 없음' })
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
  extra: number                      // 월급 외 지급(입력)
  extraNote: string | null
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
  const groups: { note: string; n: number }[] = []
  for (const mo of p.months) {
    const last = groups[groups.length - 1]
    if (last && last.note === mo.note) last.n++
    else groups.push({ note: mo.note, n: 1 })
  }
  return groups.map(g => (g.n > 1 ? `${g.note} × ${g.n}개월` : g.note)).join(' + ')
}

/** 직원 1명의 한 해 DC 부담금 */
export function dcYear(args: {
  year: number; hireDate: string; resignDate: string | null; terms: PayTerm[]; input?: DcYearInput | null
  leavePayDays?: number   // 퇴사 해에만 — 퇴사로 생긴 연차수당 일수(연차 정산 결과)
}): DcYearRow | null {
  const { year, hireDate, resignDate, terms, input } = args
  const ys = `${year}-01-01`, ye = `${year}-12-31`
  const from = hireDate > ys ? hireDate : ys
  const to = resignDate && resignDate < ye ? resignDate : ye
  if (!hireDate || from > to) return null
  const p = payForPeriod(terms, from, to)
  const extra = Math.round(Number(input?.extra_pay ?? 0)) || 0
  let leavePay = 0, leavePayNote: string | null = null
  if (args.leavePayDays && args.leavePayDays > 0 && resignDate && resignDate <= ye && resignDate >= ys) {
    const t = termAt(sortTerms(terms), resignDate)
    if (t) {
      const per = dailyLeavePay(t.monthly_pay)
      leavePay = Math.round(per * args.leavePayDays)
      leavePayNote = `퇴사 연차수당 ${args.leavePayDays}일 (통상시급 ${Math.ceil(t.monthly_pay / 209).toLocaleString('ko-KR')} × 8시간)`
    }
  }
  const gross = p.wage + extra + leavePay
  const due = Math.ceil(gross / 12)
  const paid = input?.paid_amount == null ? null : Math.round(Number(input.paid_amount))
  const unpaid = paid == null ? null : due - paid
  const nopay = p.months.every(mo => mo.note === '월급 없음')
  const status: DcYearRow['status'] = nopay ? 'nopay' : p.gapDays > 0 ? 'gap' : paid == null ? 'unknown' : unpaid! > 0 ? 'unpaid' : unpaid! < 0 ? 'over' : 'done'
  return {
    year, from, to, wage: p.wage, extra, extraNote: input?.extra_note ?? null, leavePay, leavePayNote, gross, due,
    paid, paidOn: input?.paid_on ?? null, unpaid,
    gapDays: p.gapDays, gapFrom: p.gapFrom, gapTo: p.gapTo, summary: summarize(p), status,
  }
}

export const DC_STATUS_LABEL: Record<DcYearRow['status'], string> = {
  nopay: '급여 없음', gap: '빈 기간', unknown: '납입 미입력', unpaid: '미납', done: '납입 완료', over: '더 냄',
}

export interface DcSettlement {
  rows: DcYearRow[]
  total: number            // 부담금 합계
  paid: number             // 입력된 납입 합계
  unpaid: number           // 넣을 금액 = Σ max(0, 미납) (납입 모르는 해는 부담금 전액)
  unknownYears: number[]   // 납입을 모르는 해
  blocked: boolean         // 급여 없음 · 빈 기간이 있으면 금액을 확정할 수 없음
  due: string | null       // 납입 기한 = 퇴사일 + 14일
}

/** 퇴사 정산 — 입사 해부터 퇴사 해까지 */
export function dcSettlement(args: { hireDate: string; resignDate: string; terms: PayTerm[]; inputs: Record<number, DcYearInput>; leavePayDays: number }): DcSettlement {
  const rows: DcYearRow[] = []
  const y0 = Number(args.hireDate.slice(0, 4)), y1 = Number(args.resignDate.slice(0, 4))
  for (let y = y0; y <= y1; y++) {
    const r = dcYear({ year: y, hireDate: args.hireDate, resignDate: args.resignDate, terms: args.terms, input: args.inputs[y], leavePayDays: y === y1 ? args.leavePayDays : 0 })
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
  }
}

export const won = (n: number | null | undefined) => (n == null ? '-' : Math.round(n).toLocaleString('ko-KR'))
