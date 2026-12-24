import type { SupabaseClient } from '@supabase/supabase-js'
import { kstToday } from '@/lib/attendance'
import { computeBalance } from '@/lib/leave-balance'
import { loadPeriodBalances } from '@/lib/leave-balance.server'
import { settle, type ResignRecord, type ResignSettlement } from '@/lib/resign'
import { dcSettlement, type DcSettlement } from '@/lib/dc-pension'
import { isMissing212, loadDcInputsWithPayments, loadPayroll, loadTerms, MIGRATION_HINT_212, payrollMaps } from '@/lib/dc-pension.server'

// 퇴사 처리 서버 조회 (210). 규칙은 lib/resign.ts. 210 미적용이면 ready=false.

export const RESIGN_HINT = '퇴사 처리는 210_employee_resignations.sql 실행 후 사용할 수 있습니다. 인사 · 총무 담당(ERP 총괄)에게 실행을 요청하세요.'

export interface ResignEmp {
  id: string; name: string; team: string | null; position: string | null
  hire_date: string | null; resign_date: string | null; is_active: boolean
  leave_approve_level: number | null; auth_user_id: string | null
}

const BASE_GRANT_KINDS = ['base', 'adjust', 'transition', 'monthly']

export interface ResignContext {
  ready: boolean
  employee: ResignEmp
  record: ResignRecord | null          // 진행 중(draft) 또는 가장 최근 기록
  settlement: ResignSettlement | null  // 지금 계산한 정산 (확정본은 record.settlement)
  vendors: { assignment_id: string; vendor_id: string; vendor_name: string; is_primary: boolean; started_at: string | null }[]
  requests: { id: string; title: string; status: string; role: 'assignee' | 'requester' }[]
  futureLeaves: { id: string; leave_type: string; start_date: string; end_date: string; status: string }[]
  /** 퇴사일 뒤에 생기는 연차 부여(예: 12/31 퇴사자의 2027-01-01 전환 비례 · 이월) — 정산에서 빼고, 퇴사 확정 때 취소 */
  futureGrants: { id: string; kind: string; days: number; grant_date: string }[]
  consultations: { id: string; bank_name: string | null; branch_name: string | null; consult_date: string | null }[]
  /** DC 퇴직연금 정산(212) — withDc(급여 열람 권한자)일 때만. 입사 해 ~ 퇴사 해 부담금 − 실제 납입 */
  dc?: DcSettlement | null
  dcError?: string | null
}

const OPEN_REQ = ['requested', 'accepted', 'in_progress', 'done_reported']
const OPEN_ASSIGNEE = ['invited', 'accepted', 'in_progress']

export async function loadResignContext(admin: SupabaseClient, employeeId: string, resignDateOverride?: string | null, opts?: { withDc?: boolean }): Promise<ResignContext | { error: string; status: number }> {
  const e = await admin.from('employees')
    .select('id, name, team, position, hire_date, resign_date, is_active, leave_approve_level, auth_user_id').eq('id', employeeId).maybeSingle()
  if (e.error) return { error: e.error.message.includes('resign_date') ? RESIGN_HINT : e.error.message, status: e.error.message.includes('resign_date') ? 409 : 500 }
  if (!e.data) return { error: '직원을 찾을 수 없습니다.', status: 404 }
  const emp = e.data as ResignEmp

  const rec = await admin.from('employee_resignations')
    .select('*, confirmer:employees!employee_resignations_confirmed_by_fkey(name)')
    .eq('employee_id', employeeId).neq('status', 'canceled').order('created_at', { ascending: false }).limit(1)
  if (rec.error) return { error: RESIGN_HINT, status: 409 }
  const raw = (rec.data ?? [])[0] as (ResignRecord & { confirmer?: { name: string } | null }) | undefined
  const record = raw ? { ...raw, past_grant_total: raw.past_grant_total == null ? null : Number(raw.past_grant_total), confirmed_by_name: raw.confirmer?.name ?? null } : null

  const resignDate = resignDateOverride || record?.resign_date || emp.resign_date || null
  const year = Number((resignDate ?? kstToday()).slice(0, 4))

  const [vs, asg, sent, fl, cs, grants, bd] = await Promise.all([
    admin.from('vendor_staff').select('id, vendor_id, is_primary, started_at, vendor:vendors(name)').eq('employee_id', employeeId).is('ended_at', null),
    admin.from('work_request_assignees').select('status, request:work_requests(id, title, status)').eq('employee_id', employeeId).in('status', OPEN_ASSIGNEE),
    admin.from('work_requests').select('id, title, status').eq('requester_id', employeeId).in('status', OPEN_REQ).limit(200),
    resignDate
      ? admin.from('attendance_leaves').select('id, leave_type, start_date, end_date, status').eq('employee_id', employeeId)
        .in('status', ['requested', 'approved']).gt('start_date', resignDate).order('start_date')
      : Promise.resolve({ data: [], error: null }),
    admin.from('erp_consultations').select('id, bank_name, branch_name, consult_date').eq('employee_id', employeeId)
      .eq('status', '진행중').is('deleted_at', null).order('consult_date', { ascending: false }).limit(200),
    admin.from('attendance_leave_grants').select('id, days, kind, status, grant_date').eq('employee_id', employeeId).eq('status', 'active'),
    // 퇴사일이 속한 산정 기간(2027-01-01부터 입사일 기준, 209) 잔여
    loadPeriodBalances(admin, new Map([[employeeId, emp.hire_date]]), resignDate ?? kstToday()),
  ])

  type VS = { id: string; vendor_id: string; is_primary: boolean; started_at: string | null; vendor: { name: string } | { name: string }[] | null }
  const one = <T,>(v: T | T[] | null | undefined) => (Array.isArray(v) ? v[0] : v) ?? null
  const vendors = ((vs.data ?? []) as VS[]).map(v => ({
    assignment_id: v.id, vendor_id: v.vendor_id, vendor_name: one(v.vendor)?.name ?? '(이름 없음)', is_primary: v.is_primary, started_at: v.started_at,
  })).sort((a, b) => Number(b.is_primary) - Number(a.is_primary) || a.vendor_name.localeCompare(b.vendor_name, 'ko'))

  type AR = { status: string; request: { id: string; title: string; status: string } | { id: string; title: string; status: string }[] | null }
  const requests: ResignContext['requests'] = []
  for (const a of (asg.data ?? []) as AR[]) {
    const r = one(a.request)
    if (r && OPEN_REQ.includes(r.status)) requests.push({ id: r.id, title: r.title, status: r.status, role: 'assignee' })
  }
  for (const r of (sent.data ?? []) as { id: string; title: string; status: string }[]) {
    if (!requests.some(x => x.id === r.id)) requests.push({ ...r, role: 'requester' })
  }

  type G = { id: string; days: number; kind: string; grant_date: string }
  const activeGrants = (grants.data ?? []) as G[]
  const futureGrants = resignDate ? activeGrants.filter(g => g.grant_date > resignDate).map(g => ({ id: g.id, kind: g.kind, days: Number(g.days), grant_date: g.grant_date })) : []

  // 연차 정산 — 퇴사일 이후 시작 휴가는 빼고 계산 (확정 시 승인 취소됨)
  let settlement: ResignSettlement | null = null
  const pb = bd.ready ? bd.map.get(employeeId) : null
  if (pb && resignDate) {
    const leaves = pb.leaves.filter(l => l.start_date <= resignDate)
    const b = computeBalance({ start: pb.period.start, end: pb.period.end, grants: pb.grants, leaves, holidays: pb.holidays })
    // 실제 부여 합계 = 퇴사일까지 생긴 기본 · 조정 · 전환 비례 · 월 발생만 (퇴사일 뒤 부여는 받지 못하는 연차 — 2026-12-16 수정)
    const erpGrantTotal = activeGrants.filter(g => BASE_GRANT_KINDS.includes(g.kind) && g.grant_date <= resignDate).reduce((s, g) => s + Number(g.days), 0)
    settlement = settle({ year, balance: b, hireDate: emp.hire_date, resignDate, erpGrantTotal, pastGrantTotal: record?.past_grant_total ?? null })
  }

  // DC 퇴직연금 정산 (212) — 퇴사 연차수당 일수는 확정본이 있으면 그 값, 없으면 지금 계산한 값
  let dc: DcSettlement | null = null
  let dcError: string | null = null
  if (opts?.withDc && resignDate && emp.hire_date) {
    // 214: 급여대장(실지급) · 납입 내역 합계를 함께 — 미적용이면 월급 이력 추정 · 212 연도 칸 그대로
    const [t, inp, pr] = await Promise.all([loadTerms(admin, [employeeId]), loadDcInputsWithPayments(admin, { employeeId }), loadPayroll(admin, { employeeIds: [employeeId] })])
    const err = t.error ?? inp.error ?? pr.error
    if (err) dcError = isMissing212(err) ? MIGRATION_HINT_212 : err
    else {
      const fixed = record?.status === 'done' ? record.settlement : null
      dc = dcSettlement({ hireDate: emp.hire_date, resignDate, terms: t.map.get(employeeId) ?? [], inputs: inp.map.get(employeeId) ?? {}, leavePayDays: (fixed ?? settlement)?.payDays ?? 0,
        payroll: payrollMaps(pr.rows).get(employeeId) ?? null, ledger: inp.ledger })
    }
  }

  return {
    dc, dcError,
    ready: true, employee: emp, record, settlement, vendors, requests,
    futureLeaves: (fl.data ?? []) as ResignContext['futureLeaves'],
    futureGrants,
    consultations: (cs.data ?? []) as ResignContext['consultations'],
  }
}

/** 퇴사 확정 후 퇴사일이 지난 직원을 비활성 + 로그인 차단으로 넘긴다 (크론 없이 계정 관리 · 알림 조회 때 실행).
 *  확정 전(draft)이면 비활성으로 넘기지 않는다 — 로그인은 resign_date 로 이미 막히고, 알림에 "퇴사일 지남 · 미확정"으로 뜬다. */
export async function sweepResigned(admin: SupabaseClient): Promise<number> {
  const today = kstToday()
  const { data, error } = await admin.from('employees').select('id, auth_user_id, resign_date')
    .eq('is_active', true).not('resign_date', 'is', null).lt('resign_date', today)
  if (error || !data?.length) return 0
  const ids = (data as { id: string }[]).map(e => e.id)
  const { data: done } = await admin.from('employee_resignations').select('employee_id').in('employee_id', ids).eq('status', 'done')
  const doneIds = new Set(((done ?? []) as { employee_id: string }[]).map(d => d.employee_id))
  let n = 0
  for (const e of data as { id: string; auth_user_id: string | null }[]) {
    if (!doneIds.has(e.id)) continue
    const { error: uErr } = await admin.from('employees').update({ is_active: false }).eq('id', e.id)
    if (uErr) continue
    if (e.auth_user_id) await admin.auth.admin.updateUserById(e.auth_user_id, { ban_duration: '87600h' })
    n++
  }
  return n
}
