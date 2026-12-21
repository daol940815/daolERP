// 급여 이력 · DC 퇴직연금 — DB 읽기 · 쓰기 (212). 계산 규칙은 lib/dc-pension.ts.
// 쓰는 곳: /api/hr/salary(급여 · 퇴직연금 화면) · lib/resign.server.ts(퇴사 처리 DC 정산).
import type { SupabaseClient } from '@supabase/supabase-js'
import type { CurrentUser } from '@/lib/user-role'
import { can, isHrAdmin } from '@/lib/permissions'
import { fetchAllRows } from '@/lib/fetch-all-rows'
import { sortTerms, type DcYearInput, type PayTerm } from '@/lib/dc-pension'

export const MIGRATION_HINT_212 = '급여 · 퇴직연금은 212_employee_pay_dc.sql 실행 후 사용할 수 있습니다. 인사 · 총무 담당(ERP 총괄)에게 실행을 요청하세요.'
export const isMissing212 = (msg: string) => /employee_pay_terms|dc_contributions|dc_settlement|relation .* does not exist|schema cache/i.test(msg)

/** 급여 · 퇴직연금 권한 — 보기 = 급여 열람 + 인사 · 총무 조회, 입력 = 급여 열람 + 인사 · 총무 수정 (마스터는 통과) */
export function salaryAccess(me: CurrentUser): { view: boolean; edit: boolean } {
  const salary = me.isMaster || me.canViewSalary
  const hrEdit = isHrAdmin(me)
  return { view: salary && (hrEdit || can(me, 'hr', 'view')), edit: salary && hrEdit }
}
export const SALARY_DENIED = '급여 · 퇴직연금은 급여 정보 열람 권한과 인사 · 총무 권한이 모두 있어야 볼 수 있습니다. 권한은 마스터 계정에 요청하세요.'

export interface PayEmp { id: string; name: string; team: string | null; position: string | null; hire_date: string | null; resign_date: string | null; is_active: boolean; employment_type: string | null }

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
      employment_type: (e.employment_type as string) ?? null,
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
