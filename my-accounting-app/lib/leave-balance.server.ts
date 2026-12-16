import type { SupabaseClient } from '@supabase/supabase-js'
import { DEDUCT_LEAVE_TYPES, type AttendanceLeave, type HolidayMap } from '@/lib/attendance'
import { computeBalance, type LeaveBalance, type LeaveGrant } from '@/lib/leave-balance'
import { periodOf, type LeavePeriod } from '@/lib/leave-period'
import { fetchAllRows } from '@/lib/fetch-all-rows'

// 연차 잔여 계산용 서버 조회 (207). 규칙은 lib/leave-balance.ts.
// 207 미적용이면 ready=false — 화면은 "207 실행 필요" 안내를 띄운다.

type PgRes<T> = { data: T[] | null; error: { message: string } | null }

export interface BalanceData {
  ready: boolean
  grants: LeaveGrant[]                 // 그해 부여 (취소 포함)
  leaves: AttendanceLeave[]            // 그해와 겹치는 승인된 차감 휴가
  holidays: HolidayMap
}

const GRANT_COLS = 'id, employee_id, year, kind, days, grant_date, reason, source, status, created_at, cancel_note, created_by, canceled_by'

/** 그해 부여 · 차감 휴가 · 공휴일. employeeIds 를 주면 그 직원들만 */
export async function loadBalanceData(admin: SupabaseClient, year: number, employeeIds?: string[]): Promise<BalanceData> {
  const from = `${year}-01-01`, to = `${year}-12-31`
  const ids = employeeIds ? Array.from(new Set(employeeIds)) : null
  const chunks = ids ? Array.from({ length: Math.ceil(ids.length / 150) }, (_, i) => ids.slice(i * 150, i * 150 + 150)) : [null]

  const grants: LeaveGrant[] = []
  const leaves: AttendanceLeave[] = []
  for (const chunk of chunks) {
    if (chunk && !chunk.length) continue
    const [g, l] = await Promise.all([
      fetchAllRows<LeaveGrant>((a, b) => {
        let q = admin.from('attendance_leave_grants').select(GRANT_COLS).eq('year', year).order('grant_date').range(a, b)
        if (chunk) q = q.in('employee_id', chunk)
        return q as unknown as PromiseLike<PgRes<LeaveGrant>>
      }),
      fetchAllRows<AttendanceLeave>((a, b) => {
        let q = admin.from('attendance_leaves')
          .select('id, employee_id, leave_type, start_date, end_date, reason, status, decided_by, decide_note, created_at, source')
          .eq('status', 'approved').in('leave_type', DEDUCT_LEAVE_TYPES)
          .lte('start_date', to).gte('end_date', from).range(a, b)
        if (chunk) q = q.in('employee_id', chunk)
        return q as unknown as PromiseLike<PgRes<AttendanceLeave>>
      }),
    ])
    if ('error' in g || 'error' in l) return { ready: false, grants: [], leaves: [], holidays: {} }
    grants.push(...g.data.map(x => ({ ...x, days: Number(x.days) })))
    leaves.push(...l.data)
  }
  const holidays: HolidayMap = {}
  const { data: hols } = await admin.from('attendance_holidays').select('holiday_date, name').gte('holiday_date', from).lte('holiday_date', to)
  for (const h of hols ?? []) holidays[h.holiday_date as string] = h.name as string
  return { ready: true, grants, leaves, holidays }
}

/** 직원별 잔여 맵 */
export function balancesByEmployee(d: BalanceData, year: number, employeeIds: string[]): Map<string, LeaveBalance> {
  const out = new Map<string, LeaveBalance>()
  for (const id of employeeIds) {
    out.set(id, computeBalance({
      year,
      grants: d.grants.filter(g => g.employee_id === id),
      leaves: d.leaves.filter(l => l.employee_id === id),
      holidays: d.holidays,
    }))
  }
  return out
}

// ── 산정 기간 기준 잔여 (209, 2027-01-01 입사일 기준 전환) ─────────────────────────
// 날짜 asOf 에 각 직원이 속한 기간(lib/leave-period.ts)의 부여 · 사용 · 잔여.
// 부여는 period_start 가 그 기간 시작일인 것(209 미적용 · 옛 행은 그해 1/1 로 본다).
// 2026년까지 날짜는 회계연도 기간이라 예전 연도별 계산과 같다.

export interface PeriodBalance {
  period: LeavePeriod
  balance: LeaveBalance
  managed: boolean                     // 그 기간에 유효 부여가 있음
  grants: LeaveGrant[]                 // 그 기간 부여(취소 포함)
  leaves: AttendanceLeave[]            // 기간과 겹치는 승인 차감 휴가
  holidays: HolidayMap
}

export const grantPeriodStart = (g: { period_start?: string | null; year: number }) => g.period_start ?? `${g.year}-01-01`

/** 직원별 asOf 기간 잔여. hires: employee_id → 입사일 */
export async function loadPeriodBalances(admin: SupabaseClient, hires: Map<string, string | null>, asOf: string): Promise<{ ready: boolean; map: Map<string, PeriodBalance> }> {
  const ids = Array.from(hires.keys())
  const map = new Map<string, PeriodBalance>()
  if (!ids.length) return { ready: true, map }
  const periods = new Map(ids.map(id => [id, periodOf(hires.get(id) ?? null, asOf)]))
  const ps = Array.from(periods.values())
  const from = ps.reduce((a, p) => (p.start < a ? p.start : a), ps[0].start)
  const to = ps.reduce((a, p) => (p.end > a ? p.end : a), ps[0].end)
  const years = Array.from(new Set(ps.map(p => Number(p.start.slice(0, 4)))))

  const grants: LeaveGrant[] = []
  const leaves: AttendanceLeave[] = []
  for (let i = 0; i < ids.length; i += 150) {
    const chunk = ids.slice(i, i + 150)
    const [g, l] = await Promise.all([
      fetchAllRows<LeaveGrant>((a, b) => admin.from('attendance_leave_grants').select('*')
        .in('employee_id', chunk).in('year', years).order('grant_date').range(a, b) as unknown as PromiseLike<PgRes<LeaveGrant>>),
      fetchAllRows<AttendanceLeave>((a, b) => admin.from('attendance_leaves')
        .select('id, employee_id, leave_type, start_date, end_date, reason, status, decided_by, decide_note, created_at, source')
        .in('employee_id', chunk).eq('status', 'approved').in('leave_type', DEDUCT_LEAVE_TYPES)
        .lte('start_date', to).gte('end_date', from).range(a, b) as unknown as PromiseLike<PgRes<AttendanceLeave>>),
    ])
    if ('error' in g || 'error' in l) return { ready: false, map }
    grants.push(...g.data.map(x => ({ ...x, days: Number(x.days) })))
    leaves.push(...l.data)
  }
  const holidays: HolidayMap = {}
  const { data: hols } = await admin.from('attendance_holidays').select('holiday_date, name').gte('holiday_date', from).lte('holiday_date', to)
  for (const h of hols ?? []) holidays[h.holiday_date as string] = h.name as string

  for (const id of ids) {
    const p = periods.get(id)!
    const pg = grants.filter(g => g.employee_id === id && grantPeriodStart(g) === p.start)
    const pl = leaves.filter(l => l.employee_id === id && l.start_date <= p.end && l.end_date >= p.start)
    map.set(id, {
      period: p, grants: pg, leaves: pl, holidays,
      managed: pg.some(g => g.status === 'active'),
      balance: computeBalance({ start: p.start, end: p.end, grants: pg, leaves: pl, holidays }),
    })
  }
  return { ready: true, map }
}
