// 퇴사 처리 규칙 (210, 2026-12-03 — 시안 docs/mockups/퇴사처리_시안.html 기준 승인)
// 화면과 서버가 함께 쓰는 순수 함수만 둔다. 서버 조회는 lib/resign.server.ts.
//
// 결정(시안 기준): A 퇴사일 당일까지 로그인, 다음 날부터 차단 · B 담당 거래처는 퇴사 처리 창에서 일괄/개별 이관(기존 배정은 퇴사일로 종료)
// · C 연차 정산은 일수만(금액 없음) · D 기록 있는 직원은 삭제 대신 퇴사 처리 · E 노무 체크는 기한 계산 + 체크 기록만(ERP가 신고하지 않음).
// 법 근거(노무사 확인 권장): 금품 청산 14일(근로기준법 36조) · 4대보험 자격 상실 신고(상실일 = 퇴사일 다음 날, 다음 달 15일까지)
// · 서류 보존 3년(42조) · 연차는 1년 근로 후 다음 날 재직해야 발생.

export type ResignReason = 'voluntary' | 'recommended' | 'contract_end' | 'retirement' | 'other'
export const RESIGN_REASON_LABEL: Record<ResignReason, string> = {
  voluntary: '자발적 퇴사 (개인 사정)', recommended: '권고사직', contract_end: '계약 만료', retirement: '정년', other: '기타',
}
export type ResignStatus = 'draft' | 'done' | 'canceled'

export interface ResignRecord {
  id: string
  employee_id: string
  status: ResignStatus
  step: number
  resign_date: string
  last_work_date: string | null
  reason: ResignReason | null
  letter_date: string | null
  memo: string | null
  past_grant_total: number | null
  settlement: ResignSettlement | null
  dc_settlement?: import('@/lib/dc-pension').DcSettlement | null   // 212 — 확정 때 DC 퇴직연금 정산 스냅숏
  cleanup: Record<string, unknown> | null
  checklist: Record<string, string>
  created_at: string
  confirmed_at: string | null
  confirmed_by_name?: string | null
  canceled_at: string | null
  cancel_note: string | null
}

export interface ResignSettlement {
  year: number
  base: number; comp: number; used: number
  remainBase: number; remainComp: number; over: number
  legalTotal: number          // 입사일 기준(법정) 입사 ~ 퇴사 발생 합계
  legalDetail: string
  erpGrantTotal: number       // ERP 부여 원장(기본 · 조정) 합계
  fiscalTotal: number | null  // 회계연도 기준 실제 부여 합계 = 과거 손 입력 + ERP. 과거 입력이 없으면 null
  diff: number | null         // 법정 − 실제 (양수면 덜 받은 일수)
  payDays: number             // 수당 대상 일수 = 남은 기본 + 남은 보상 + max(0, diff) − overOffset
  overOffset?: number         // 초과 사용 중 차액으로 메운 일수 (법정으로는 받을 연차를 쓴 것, 2026-12-16)
  overLeft?: number           // 차액으로도 못 메운 초과 사용 — 공제 근거 확인 대상
}

const r1 = (n: number) => Math.round(n * 10) / 10
const iso = (d: Date) => d.toISOString().slice(0, 10)
const parse = (s: string) => { const [y, m, d] = s.split('-').map(Number); return new Date(Date.UTC(y, m - 1, d)) }
export const addDays = (s: string, n: number) => { const d = parse(s); d.setUTCDate(d.getUTCDate() + n); return iso(d) }
const addMonths = (s: string, n: number) => { const [y, m, d] = s.split('-').map(Number); return iso(new Date(Date.UTC(y, m - 1 + n, d))) }
const addYears = (s: string, n: number) => addMonths(s, n * 12)

/** 입사일 기준(법정) 입사 ~ 퇴사 발생 합계. 1년 미만 월 발생(최대 11) + 매 기념일 15 + (근속-1)/2 내림(최대 25).
 *  기념일 당일에 재직(퇴사일 ≥ 기념일)해야 그해 연차가 생긴다. 출근율 80% · 결근 월은 반영하지 않는다(개근 가정). */
export function legalCumulative(hireDate: string, resignDate: string): { total: number; detail: string } {
  if (!hireDate || resignDate < hireDate) return { total: 0, detail: '-' }
  let monthly = 0
  for (let m = 1; m <= 11; m++) {
    const d = addMonths(hireDate, m)
    if (d <= resignDate && d < addYears(hireDate, 1)) monthly++
  }
  const parts: string[] = monthly ? [`1년 미만 월 ${monthly}`] : []
  let total = monthly
  for (let k = 1; k <= 60; k++) {
    const ann = addYears(hireDate, k)
    if (ann > resignDate) break
    const days = Math.min(25, 15 + Math.floor((k - 1) / 2))
    total += days
    parts.push(`${ann.slice(0, 7)} ${days}`)
  }
  return { total, detail: parts.join(' + ') || '없음' }
}

/** 연차 정산 — 남은 기본 · 보상 + 회계연도 기준 차액 */
export function settle(args: {
  year: number
  balance: { base: number; comp: number; used: number; remainBase: number; remainComp: number; over: number }
  hireDate: string | null
  resignDate: string
  erpGrantTotal: number
  pastGrantTotal: number | null
}): ResignSettlement {
  const { balance: b } = args
  const legal = args.hireDate ? legalCumulative(args.hireDate, args.resignDate) : { total: 0, detail: '입사일 없음' }
  const fiscalTotal = args.pastGrantTotal == null ? null : r1(args.pastGrantTotal + args.erpGrantTotal)
  const diff = fiscalTotal == null || !args.hireDate ? null : r1(legal.total - fiscalTotal)
  // 회계연도로 덜 준 연차(차액)가 있으면 올해 초과 사용은 그 차액에서 먼저 메운다 — 법정으로는 받을 연차를 미리 쓴 것
  const overOffset = r1(Math.min(b.over, Math.max(0, diff ?? 0)))
  return {
    year: args.year, base: b.base, comp: b.comp, used: b.used,
    remainBase: b.remainBase, remainComp: b.remainComp, over: b.over,
    legalTotal: legal.total, legalDetail: legal.detail,
    erpGrantTotal: r1(args.erpGrantTotal), fiscalTotal, diff,
    payDays: r1(b.remainBase + b.remainComp + Math.max(0, diff ?? 0) - overOffset),
    overOffset, overLeft: r1(b.over - overOffset),
  }
}

// ── 노무 체크 (E) ──────────────────────────────────────
export interface CheckItem { key: string; label: string; due: string | null; dueText: string; auto?: boolean }

/** 4대보험 자격 상실 신고 기한 — 상실일(퇴사일 다음 날)이 속한 달의 다음 달 15일 */
export const insuranceDue = (resignDate: string) => {
  const loss = addDays(resignDate, 1)
  const [y, m] = loss.split('-').map(Number)
  return iso(new Date(Date.UTC(y, m, 15)))
}
export const settleDue = (resignDate: string) => addDays(resignDate, 14)

export function checklistItems(r: { resign_date: string; last_work_date: string | null; letter_date: string | null }): CheckItem[] {
  const loss = addDays(r.resign_date, 1)
  return [
    { key: 'letter', label: `사직서 접수${r.letter_date ? ` (${r.letter_date})` : ''}`, due: null, dueText: r.letter_date ? '완료' : '접수일 입력', auto: true },
    { key: 'return', label: '장비 · 법인카드 · 출입증 회수, 퇴직 비밀유지 확인서 받기', due: r.last_work_date ?? r.resign_date, dueText: `마지막 근무일 ${(r.last_work_date ?? r.resign_date).slice(5).replace('-', '/')}` },
    { key: 'settle', label: '금품 청산 — 마지막 급여 · 퇴직금 · 연차 수당 지급 (근로기준법 36조, 연장은 본인 합의)', due: settleDue(r.resign_date), dueText: `${settleDue(r.resign_date)}까지` },
    { key: 'dc', label: 'DC 퇴직연금 미납 부담금 납입 — 퇴직연금 사업자 계좌로 (근로자퇴직급여 보장법, 늦으면 지연이자). 금액은 마스터 계정이 퇴사 처리 창(연차 정산 단계)에서 확인', due: settleDue(r.resign_date), dueText: `${settleDue(r.resign_date)}까지` },
    { key: 'tax', label: '중도 퇴사 연말정산 · 퇴직소득세 원천징수 · 원천징수영수증 발급 (세무사)', due: null, dueText: '퇴사 달 급여 때' },
    { key: 'insurance', label: `4대보험 자격 상실 신고 (상실일 ${loss})`, due: insuranceDue(r.resign_date), dueText: `${insuranceDue(r.resign_date)}까지` },
    { key: 'separation', label: '이직확인서 (실업급여 신청 시 요청받으면)', due: null, dueText: '요청 후 10일 안' },
    { key: 'career', label: '경력 · 사용증명서 (요청 시)', due: null, dueText: '요청 시' },
    { key: 'retention', label: '기록 보존 — 근로자명부 · 근로계약서 · 임금대장 · 휴가 서류. ERP 기록은 퇴사 후에도 지우지 않음', due: null, dueText: `${addYears(r.resign_date, 3)}까지`, auto: true },
  ]
}
/** 기한이 있는 체크 중 아직 안 한 것 — 알림용 (기한 3일 전부터) */
export function dueSoon(r: { resign_date: string; last_work_date: string | null; letter_date: string | null; checklist: Record<string, string> }, today: string) {
  return checklistItems(r).filter(c => c.due && !c.auto && !r.checklist?.[c.key] && c.key !== 'return' && addDays(c.due, -3) <= today)
}

/** 화면 상태 표시 */
export function resignState(e: { is_active: boolean; resign_date?: string | null }, today: string): 'active' | 'leaving' | 'passed' | 'gone' {
  if (!e.is_active) return 'gone'
  if (!e.resign_date) return 'active'
  return e.resign_date < today ? 'passed' : 'leaving'
}
export const dDay = (date: string, today: string) => Math.round((parse(date).getTime() - parse(today).getTime()) / 86400_000)
