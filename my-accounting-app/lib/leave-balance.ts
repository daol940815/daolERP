// 연차 관리 규칙 (207, 2026-11-18 사용자 결정 — docs/hr-track.md "연차 관리")
//
// - 부여는 원장(attendance_leave_grants): 기본 · 보상 · 이월 · 조정. 취소된 부여는 세지 않는다.
// - 사용은 저장하지 않는다 — 승인된 휴가 중 차감 종류(연차 · 반차 · 병가)를 근무일 기준으로 센다.
// - 사용 순서: 기본(+조정) 먼저, 넘치면 보상(보상 + 이월), 그래도 넘치면 "초과"(막지 않음 — 경고만).
// - 남은 기본은 연말 소멸, 보상 잔여만 다음 해 이월(연초 정리에서 추천 → 인사·총무 확정).
// - 기본 연차 추천: 1월 1일 기준 근속 n년 → 15 + (n-1)/2 내림(최대 25). 1년 미만은 그해 돌아오는 입사 월마다 1일.
//   (2026 엑셀 값과 맞춘 규칙. 김재형 대표 2026년 19일은 엑셀 값 그대로 — 2027-01-01부터 이 규칙)
// - 2027-01-01부터 입사일 기준(209, 2026-12-16 대표 승인): 잔여는 "연도"가 아니라 "산정 기간"으로 센다(lib/leave-period.ts).
//   computeBalance 에 start · end 를 주면 그 기간, year 만 주면 그해 1/1 ~ 12/31. 기본 칸 = 기본 · 조정 · 전환 비례 · 월 발생.
//
// 서버 라우트와 화면이 함께 쓰는 순수 함수만 둔다.

import {
  DEDUCT_LEAVE_TYPES, leaveDays,
  type AttendanceLeave, type HolidayMap,
} from '@/lib/attendance'

export type GrantKind = 'base' | 'comp' | 'carry' | 'adjust' | 'transition' | 'monthly'
export type GrantSource = 'manual' | 'excel' | 'recommend'

export const GRANT_KIND_LABEL: Record<GrantKind, string> = {
  base: '기본', comp: '보상', carry: '이월', adjust: '조정', transition: '전환 비례', monthly: '월 발생',
}
/** 기본 칸(기간 끝에 소멸 · 수당 대상)에 드는 구분 */
export const BASE_KINDS: GrantKind[] = ['base', 'adjust', 'transition', 'monthly']
export const GRANT_SOURCE_LABEL: Record<GrantSource, string> = {
  manual: '직접 등록', excel: '엑셀 이관', recommend: '추천 확정',
}

export interface LeaveGrant {
  id: string
  employee_id: string
  year: number
  kind: GrantKind
  days: number
  grant_date: string
  reason: string | null
  source: GrantSource
  status: 'active' | 'canceled'
  created_at: string
  period_start?: string | null    // 209 산정 기간 (미적용 · 옛 행은 그해 1/1 ~ 12/31)
  period_end?: string | null
  cancel_note?: string | null
  employee_name?: string | null
  created_by_name?: string | null
  canceled_by_name?: string | null
}

export interface LeaveBalance {
  base: number          // 기본 + 조정
  comp: number          // 보상 + 이월
  granted: number       // 부여 합계
  usedByMonth: number[] // 1~12월 (0-based index) — 기간 시작 해의 달력 월 (회계연도 화면용)
  monthly: { ym: string; used: number }[]   // 기간에 걸친 달별 사용 (입사일 기준 기간은 두 해에 걸침)
  used: number
  remainBase: number    // 남은 기본 (연말 소멸)
  remainComp: number    // 남은 보상 (다음 해 이월)
  remainTotal: number
  over: number          // 초과 사용 (보상까지 다 쓰고 넘친 만큼)
}

const r1 = (n: number) => Math.round(n * 10) / 10   // 0.5 단위 합산의 부동소수 오차 정리

export const isDeductible = (l: Pick<AttendanceLeave, 'leave_type' | 'status'>) =>
  l.status === 'approved' && DEDUCT_LEAVE_TYPES.includes(l.leave_type)

/** 한 직원 · 한 기간의 잔여. grants 는 그 직원 · 그 기간 부여(취소 포함 가능 — 여기서 거른다), leaves 는 그 직원 휴가(기간 밖은 잘라 센다).
 *  start · end 를 주면 그 기간, 없으면 year 의 1/1 ~ 12/31 */
export function computeBalance(args: {
  year?: number
  start?: string
  end?: string
  grants: Pick<LeaveGrant, 'kind' | 'days' | 'status'>[]
  leaves: AttendanceLeave[]
  holidays?: HolidayMap
}): LeaveBalance {
  const { grants, leaves, holidays } = args
  const start = args.start ?? `${args.year}-01-01`
  const end = args.end ?? `${args.year}-12-31`
  const active = grants.filter(g => g.status === 'active')
  const base = r1(active.filter(g => BASE_KINDS.includes(g.kind)).reduce((a, g) => a + Number(g.days), 0))
  const comp = r1(active.filter(g => g.kind === 'comp' || g.kind === 'carry').reduce((a, g) => a + Number(g.days), 0))
  // 기간에 걸친 달마다 사용 일수 (근무일 기준, 기간 밖 날짜 제외)
  const monthly: { ym: string; used: number }[] = []
  let [y, m] = start.slice(0, 7).split('-').map(Number)
  const endYm = end.slice(0, 7)
  for (let guard = 0; guard < 36; guard++) {
    const ym = `${y}-${String(m).padStart(2, '0')}`
    if (ym > endYm) break
    const mStart = `${ym}-01` < start ? start : `${ym}-01`
    const last = `${ym}-${String(new Date(Date.UTC(y, m, 0)).getUTCDate()).padStart(2, '0')}`
    const mEnd = last > end ? end : last
    let used = 0
    for (const l of leaves) {
      if (!isDeductible(l) || l.end_date < mStart || l.start_date > mEnd) continue
      used += leaveDays(l, mStart, mEnd, holidays)
    }
    monthly.push({ ym, used: r1(used) })
    if (m === 12) { y++; m = 1 } else m++
  }
  const sy = start.slice(0, 4)
  const usedByMonth = Array.from({ length: 12 }, (_, i) => monthly.find(x => x.ym === `${sy}-${String(i + 1).padStart(2, '0')}`)?.used ?? 0)
  const used = r1(monthly.reduce((a, x) => a + x.used, 0))
  const remainBase = r1(Math.max(0, base - used))
  const fromComp = Math.max(0, used - base)
  const compLeft = r1(comp - fromComp)
  return {
    base, comp, granted: r1(base + comp), usedByMonth, monthly, used,
    remainBase, remainComp: Math.max(0, compLeft), remainTotal: r1(remainBase + Math.max(0, compLeft)),
    over: compLeft < 0 ? r1(-compLeft) : 0,
  }
}

/** 1월 1일 기준 완료 근속연수 */
export function serviceYears(hireDate: string, year: number): number {
  const [hy, hm, hd] = hireDate.split('-').map(Number)
  let n = year - hy
  if (hm > 1 || hd > 1) n -= 1           // 1월 1일 입사가 아니면 그해 기념일이 아직 안 지났다
  return Math.max(0, n)
}

/**
 * 그해 기본 연차 추천.
 * 근속 1년 이상: 15 + (n-1)/2 내림, 최대 25.
 * 1년 미만: 그해 안에 돌아오는 입사 월(1~11개월째)마다 1일 — 1년이 되는 날 이후 몫은 인사·총무가 조정으로 넣는다.
 */
export function recommendBase(hireDate: string | null, year: number): { days: number | null; years: number; rule: string } {
  if (!hireDate) return { days: null, years: 0, rule: '입사일 없음 — 직접 입력' }
  if (hireDate > `${year}-12-31`) return { days: null, years: 0, rule: '그해 입사 전' }
  const n = serviceYears(hireDate, year)
  if (n >= 1) {
    const days = Math.min(25, 15 + Math.floor((n - 1) / 2))
    return { days, years: n, rule: `근속 ${n}년 → 15 + ${Math.floor((n - 1) / 2)}` }
  }
  const [hy, hm, hd] = hireDate.split('-').map(Number)
  let count = 0
  for (let k = 1; k <= 11; k++) {
    const d = new Date(Date.UTC(hy, hm - 1 + k, hd))
    const iso = d.toISOString().slice(0, 10)
    if (iso >= `${year}-01-01` && iso <= `${year}-12-31`) count++
  }
  return { days: count, years: 0, rule: `1년 미만 — 그해 입사 월 ${count}번 × 1일` }
}

/** 0.5 단위 일수 검사 */
export const isHalfStep = (n: number) => Number.isFinite(n) && Math.round(n * 2) === n * 2
