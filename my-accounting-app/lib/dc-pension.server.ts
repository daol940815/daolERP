// 급여 이력 · DC 퇴직연금 — DB 읽기 · 쓰기 (212). 계산 규칙은 lib/dc-pension.ts.
// 쓰는 곳: /api/hr/salary(급여 · 퇴직연금 화면) · lib/resign.server.ts(퇴사 처리 DC 정산).
import type { SupabaseClient } from '@supabase/supabase-js'
import type { CurrentUser } from '@/lib/user-role'
import { fetchAllRows } from '@/lib/fetch-all-rows'
import { payrollWage, sortTerms, type DcYearInput, type PayTerm, type PayrollMap } from '@/lib/dc-pension'
import { canSeeSalary } from '@/lib/salary-access'

export const MIGRATION_HINT_212 = '급여 · 퇴직연금은 212_employee_pay_dc.sql 실행 후 사용할 수 있습니다. 인사 · 총무 담당(ERP 총괄)에게 실행을 요청하세요.'
export const isMissing212 = (msg: string) => /employee_pay_terms|dc_contributions|dc_settlement|relation .* does not exist|schema cache/i.test(msg)

/** 급여 · 퇴직연금 권한 — 마스터 계정 또는 **급여 담당**(214, 2026-12-22 — 마스터가 계정 관리에서 지정)만 보고 입력한다.
 *  급여 열람(can_view_salary) · 인사 · 총무 권한으로는 열리지 않는다. 화면 · API · 양식 · 퇴사 처리 DC 정산이 모두 이 함수 하나로 판정한다(규칙은 lib/salary-access.ts). */
export function salaryAccess(me: CurrentUser): { view: boolean; edit: boolean } {
  const ok = canSeeSalary(me)
  return { view: ok, edit: ok }
}
export const SALARY_DENIED = '급여 · 퇴직연금은 마스터 계정 또는 급여 담당만 볼 수 있습니다. 급여 담당 지정은 마스터 계정(ERP 총괄)에게 요청하세요.'

export const MIGRATION_HINT_214 = '급여대장 · 납입 내역은 214_payroll_dc_payments.sql 실행 후 사용할 수 있습니다. 인사 · 총무 담당(ERP 총괄)에게 실행을 요청하세요.'
export const isMissing214 = (msg: string) => /payroll_months|payroll_month_logs|dc_payments|salary_manager/i.test(msg)

export interface PayEmp { id: string; name: string; team: string | null; position: string | null; hire_date: string | null; resign_date: string | null; is_active: boolean; employment_type: string | null; login_id: string | null }

/** 급여 · DC 대상 직원 — 아르바이트 제외, 입사일이 있는 재직자 + 퇴사일이 있는 퇴사자 */
export async function loadPayEmployees(admin: SupabaseClient): Promise<PayEmp[]> {
  const res = await fetchAllRows<Record<string, unknown>>((from, to) => admin.from('employees').select('*').order('hire_date', { ascending: true, nullsFirst: false }).range(from, to))
  const rows = 'error' in res ? [] : res.data
  return rows
    .filter(e => e.employment_type !== 'parttime')
    .filter(e => e.is_active === true || !!e.resign_date)
    .filter(e => !!e.hire_date || e.is_active === true && !!e.auth_user_id)
    .map(e => ({
      id: String(e.id), name: String(e.name ?? ''), team: (e.team as string) ?? null, position: (e.position as string) ?? null,
      hire_date: (e.hire_date as string) ?? null, resign_date: (e.resign_date as string) ?? null, is_active: e.is_active === true,
      employment_type: (e.employment_type as string) ?? null, login_id: (e.login_id as string) ?? null,
    }))
}

export interface TermRow extends PayTerm { id: string; employee_id: string; created_at: string; created_by_name: string | null }

export async function loadTerms(admin: SupabaseClient, employeeIds?: string[]): Promise<{ map: Map<string, TermRow[]>; error: string | null }> {
  const map = new Map<string, TermRow[]>()
  const q = (from: number, to: number) => {
    let b = admin.from('employee_pay_terms').select('id, employee_id, effective_from, monthly_pay, base_pay, nontax_pay, other_pay, memo, source, created_at, creator:employees!employee_pay_terms_created_by_fkey(name)')
      .eq('status', 'active').order('effective_from')
    if (employeeIds && employeeIds.length <= 150) b = b.in('employee_id', employeeIds)
    return b.range(from, to)
  }
  const res = await fetchAllRows<Record<string, unknown>>(q)
  if ('error' in res) return { map, error: res.error }
  {
    for (const r of res.data) {
      const c = r.creator as { name?: string } | { name?: string }[] | null
      const t: TermRow = {
        id: String(r.id), employee_id: String(r.employee_id), effective_from: String(r.effective_from), monthly_pay: Number(r.monthly_pay),
        base_pay: r.base_pay == null ? null : Number(r.base_pay), nontax_pay: r.nontax_pay == null ? null : Number(r.nontax_pay), other_pay: r.other_pay == null ? null : Number(r.other_pay),
        memo: (r.memo as string) ?? null, source: String(r.source ?? 'manual'), created_at: String(r.created_at),
        created_by_name: (Array.isArray(c) ? c[0]?.name : c?.name) ?? null,
      }
      const list = map.get(t.employee_id) ?? []
      list.push(t); map.set(t.employee_id, list)
    }
    map.forEach((v, k) => map.set(k, sortTerms(v) as TermRow[]))
  }
  return { map, error: null }
}

export async function loadDcInputs(admin: SupabaseClient, filter: { employeeId?: string; year?: number }): Promise<{ map: Map<string, Record<number, DcYearInput>>; error: string | null }> {
  const map = new Map<string, Record<number, DcYearInput>>()
  let q = admin.from('dc_contributions').select('employee_id, year, extra_pay, extra_note, paid_amount, paid_on, memo')
  if (filter.employeeId) q = q.eq('employee_id', filter.employeeId)
  if (filter.year) q = q.eq('year', filter.year)
  const { data, error } = await q.limit(5000)
  if (error) return { map, error: error.message }
  for (const r of (data ?? []) as (DcYearInput & { employee_id: string; year: number })[]) {
    const m = map.get(r.employee_id) ?? {}
    m[r.year] = { extra_pay: r.extra_pay == null ? 0 : Number(r.extra_pay), extra_note: r.extra_note, paid_amount: r.paid_amount == null ? null : Number(r.paid_amount), paid_on: r.paid_on, memo: r.memo }
    map.set(r.employee_id, m)
  }
  return { map, error: null }
}

// ── 214 급여대장 · 납입 내역 ─────────────────────────────────

export const PAYROLL_COLS = 'id, employee_id, pay_month, base_pay, overtime_pay, night_pay, holiday_pay, position_pay, bonus_pay, leave_pay, meal_pay, other_wage, non_wage, on_leave, paid_on, memo, source, updated_at'
export interface PayrollRow {
  id: string; employee_id: string; pay_month: string
  base_pay: number; overtime_pay: number; night_pay: number; holiday_pay: number; position_pay: number; bonus_pay: number; leave_pay: number; meal_pay: number; other_wage: number
  non_wage: number; on_leave: boolean; paid_on: string | null; memo: string | null; source: string; updated_at: string
}
const toPayrollRow = (r: Record<string, unknown>): PayrollRow => ({
  id: String(r.id), employee_id: String(r.employee_id), pay_month: String(r.pay_month).slice(0, 10),
  base_pay: Number(r.base_pay ?? 0), overtime_pay: Number(r.overtime_pay ?? 0), night_pay: Number(r.night_pay ?? 0), holiday_pay: Number(r.holiday_pay ?? 0),
  position_pay: Number(r.position_pay ?? 0), bonus_pay: Number(r.bonus_pay ?? 0), leave_pay: Number(r.leave_pay ?? 0), meal_pay: Number(r.meal_pay ?? 0),
  other_wage: Number(r.other_wage ?? 0), non_wage: Number(r.non_wage ?? 0), on_leave: r.on_leave === true,
  paid_on: (r.paid_on as string) ?? null, memo: (r.memo as string) ?? null, source: String(r.source ?? 'manual'), updated_at: String(r.updated_at ?? ''),
})

/** 급여대장 — 유효 줄. from/to = 'YYYY-MM-01'(포함). 214 미적용이면 ready=false 로 빈 결과(계산은 월급 이력 추정만) */
export async function loadPayroll(admin: SupabaseClient, filter: { employeeIds?: string[]; from?: string; to?: string } = {}): Promise<{ rows: PayrollRow[]; ready: boolean; error: string | null }> {
  const q = (a: number, b: number) => {
    let x = admin.from('payroll_months').select(PAYROLL_COLS).eq('status', 'active').order('pay_month')
    if (filter.employeeIds && filter.employeeIds.length <= 150) x = x.in('employee_id', filter.employeeIds)
    if (filter.from) x = x.gte('pay_month', filter.from)
    if (filter.to) x = x.lte('pay_month', filter.to)
    return x.range(a, b)
  }
  const res = await fetchAllRows<Record<string, unknown>>(q)
  if ('error' in res) return isMissing214(res.error) ? { rows: [], ready: false, error: null } : { rows: [], ready: true, error: res.error }
  const ids = filter.employeeIds ? new Set(filter.employeeIds) : null
  return { rows: res.data.map(toPayrollRow).filter(r => !ids || ids.has(r.employee_id)), ready: true, error: null }
}

/** 계산용 — 직원별 'YYYY-MM' → 대장 */
export function payrollMaps(rows: PayrollRow[]): Map<string, PayrollMap> {
  const out = new Map<string, PayrollMap>()
  for (const r of rows) {
    const m = out.get(r.employee_id) ?? new Map()
    m.set(r.pay_month.slice(0, 7), { ym: r.pay_month.slice(0, 7), wage: payrollWage(r), leave_pay: r.leave_pay, on_leave: r.on_leave })
    out.set(r.employee_id, m)
  }
  return out
}

export interface PaymentRow { id: string; employee_id: string; year: number; paid_on: string | null; amount: number; institution: string | null; transaction_id: string | null; memo: string | null; source: string; created_at: string }

/** 납입 내역 — 유효 줄. 214 미적용이면 ready=false */
export async function loadPayments(admin: SupabaseClient, filter: { employeeId?: string; year?: number } = {}): Promise<{ rows: PaymentRow[]; ready: boolean; error: string | null }> {
  const q = (a: number, b: number) => {
    let x = admin.from('dc_payments').select('id, employee_id, year, paid_on, amount, institution, transaction_id, memo, source, created_at').eq('status', 'active').order('paid_on', { ascending: false, nullsFirst: false })
    if (filter.employeeId) x = x.eq('employee_id', filter.employeeId)
    if (filter.year) x = x.eq('year', filter.year)
    return x.range(a, b)
  }
  const res = await fetchAllRows<Record<string, unknown>>(q)
  if ('error' in res) return isMissing214(res.error) ? { rows: [], ready: false, error: null } : { rows: [], ready: true, error: res.error }
  return {
    ready: true, error: null,
    rows: res.data.map(r => ({
      id: String(r.id), employee_id: String(r.employee_id), year: Number(r.year), paid_on: (r.paid_on as string) ?? null, amount: Number(r.amount),
      institution: (r.institution as string) ?? null, transaction_id: (r.transaction_id as string) ?? null, memo: (r.memo as string) ?? null,
      source: String(r.source ?? 'manual'), created_at: String(r.created_at ?? ''),
    })),
  }
}

/** DC 입력(월급 외 지급) + 실제 납입 = 납입 내역 합계(214). 214 미적용이면 212 연도 칸 그대로 */
export async function loadDcInputsWithPayments(admin: SupabaseClient, filter: { employeeId?: string; year?: number }): Promise<{ map: Map<string, Record<number, DcYearInput>>; ledger: boolean; error: string | null }> {
  const [inp, pay] = await Promise.all([loadDcInputs(admin, filter), loadPayments(admin, filter)])
  if (inp.error) return { map: inp.map, ledger: false, error: inp.error }
  if (pay.error) return { map: inp.map, ledger: false, error: pay.error }
  if (!pay.ready) return { map: inp.map, ledger: false, error: null }
  // 납입 내역이 원천 — 212 연도 칸은 무시(214 실행 때 옮겨 옴)
  inp.map.forEach(m => Object.values(m).forEach(v => { v.paid_amount = null; v.paid_on = null; v.paid_count = 0 }))
  for (const p of pay.rows) {
    const m = inp.map.get(p.employee_id) ?? {}
    const v = m[p.year] ?? { extra_pay: 0, paid_amount: null, paid_count: 0 }
    v.paid_amount = (v.paid_amount ?? 0) + p.amount
    v.paid_count = (v.paid_count ?? 0) + 1
    if (p.paid_on && (!v.paid_on || p.paid_on > v.paid_on)) v.paid_on = p.paid_on
    m[p.year] = v
    inp.map.set(p.employee_id, m)
  }
  return { map: inp.map, ledger: true, error: null }
}
