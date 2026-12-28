// 아르바이트 관리 — DB 읽기 · 쓰기 (211). 계산 규칙은 lib/parttime.ts.
// API 두 곳이 같이 쓴다: /api/hr/parttime(인사 · 총무) · /api/me/parttime(담당 직원 근무 확인 · 아르바이트 본인).
import type { SupabaseClient } from '@supabase/supabase-js'
import type { CurrentUser } from '@/lib/user-role'
import { can, isHrAdmin } from '@/lib/permissions'
import { addDays, kstToday, type AttendanceRecord } from '@/lib/attendance'
import { fetchAllRows } from '@/lib/fetch-all-rows'
import {
  autoDay, computeSettlement, estimatePay, normalizePolicy, payslipFrom, sourceChanged,
  type PtPolicy, type PtTerm, type PtWorkDay, type SettleChoices, type Settlement,
} from '@/lib/parttime'

export const MIGRATION_HINT_211 = '211 마이그레이션(아르바이트 관리)이 아직 적용되지 않았습니다. SQL 편집기에서 211_parttime.sql을 실행해주세요.'
export const isMissing211 = (msg: string) => /parttime_|relation .* does not exist|schema cache/i.test(msg)

// ── 권한 ──
export interface PtAccess { hrView: boolean; hrEdit: boolean; salary: boolean; employeeId: string | null }
export function accessOf(me: CurrentUser): PtAccess {
  const hrEdit = isHrAdmin(me)
  return {
    hrView: hrEdit || can(me, 'hr', 'view'),
    hrEdit,
    // 정산 금액 · 지급 = 급여 정보 열람 + 인사 · 총무 (마스터는 통과)
    salary: (me.isMaster || me.canViewSalary) && (hrEdit || can(me, 'hr', 'view')),
    employeeId: me.employeeId,
  }
}

export async function loadPolicy(admin: SupabaseClient): Promise<{ policy: PtPolicy; error: string | null }> {
  const { data, error } = await admin.from('parttime_pay_policy').select('*').eq('id', 1).maybeSingle()
  return { policy: normalizePolicy(data as Record<string, unknown> | null), error: error?.message ?? null }
}

export async function loadHolidays(admin: SupabaseClient, from: string, to: string): Promise<Record<string, string>> {
  const { data } = await admin.from('attendance_holidays').select('holiday_date, name').gte('holiday_date', from).lte('holiday_date', to)
  const out: Record<string, string> = {}
  for (const h of (data ?? []) as { holiday_date: string; name: string }[]) out[h.holiday_date] = h.name
  return out
}

// ── 근무 조건 ──
export interface TermRow extends PtTerm {
  employee: { id: string; name: string; login_id: string | null; phone: string | null; is_active: boolean | null }
  season_name: string | null
  supervisor_name: string | null
}
const TERM_COLS = 'id, employee_id, season_id, applicant_id, start_date, end_date, hourly_rate, work_start, work_end, break_start, break_end, work_days, supervisor_id, duties, canceled_at, created_at'

export const hm = (t: string | null | undefined) => (t ? t.slice(0, 5) : null)
function normTerm(r: Record<string, unknown>): PtTerm {
  return {
    id: r.id as string, employee_id: r.employee_id as string, season_id: (r.season_id as string | null) ?? null,
    applicant_id: (r.applicant_id as string | null) ?? null,
    start_date: r.start_date as string, end_date: r.end_date as string, hourly_rate: Number(r.hourly_rate),
    work_start: hm(r.work_start as string) ?? '09:00', work_end: hm(r.work_end as string) ?? '18:00',
    break_start: hm(r.break_start as string | null), break_end: hm(r.break_end as string | null),
    work_days: Array.isArray(r.work_days) ? (r.work_days as number[]).map(Number) : [1, 2, 3, 4, 5],
    supervisor_id: (r.supervisor_id as string | null) ?? null, duties: (r.duties as string | null) ?? null,
    canceled_at: (r.canceled_at as string | null) ?? null,
  }
}

export async function loadTerms(admin: SupabaseClient, f: { seasonId?: string | null; termIds?: string[]; supervisorId?: string; employeeId?: string; includeCanceled?: boolean }): Promise<{ terms: TermRow[]; error: string | null }> {
  let q = admin.from('parttime_terms').select(TERM_COLS).order('start_date', { ascending: false })
  if (f.seasonId) q = q.eq('season_id', f.seasonId)
  if (f.termIds) q = q.in('id', f.termIds.length ? f.termIds : ['00000000-0000-0000-0000-000000000000'])
  if (f.supervisorId) q = q.eq('supervisor_id', f.supervisorId)
  if (f.employeeId) q = q.eq('employee_id', f.employeeId)
  if (!f.includeCanceled) q = q.is('canceled_at', null)
  const { data, error } = await q
  if (error) return { terms: [], error: error.message }
  const raw = (data ?? []) as Record<string, unknown>[]
  const terms = raw.map(normTerm)
  const empIds = Array.from(new Set(terms.flatMap(t => [t.employee_id, t.supervisor_id].filter(Boolean) as string[])))
  const seasonIds = Array.from(new Set(terms.map(t => t.season_id).filter(Boolean) as string[]))
  const [emps, seasons] = await Promise.all([
    empIds.length ? admin.from('employees').select('id, name, login_id, phone, is_active').in('id', empIds) : Promise.resolve({ data: [] }),
    seasonIds.length ? admin.from('parttime_seasons').select('id, name').in('id', seasonIds) : Promise.resolve({ data: [] }),
  ])
  const em = new Map(((emps.data ?? []) as TermRow['employee'][]).map(e => [e.id, e]))
  const sm = new Map(((seasons.data ?? []) as { id: string; name: string }[]).map(s => [s.id, s.name]))
  return {
    terms: terms.map(t => ({
      ...t,
      employee: em.get(t.employee_id) ?? { id: t.employee_id, name: '(알 수 없음)', login_id: null, phone: null, is_active: null },
      season_name: t.season_id ? sm.get(t.season_id) ?? null : null,
      supervisor_name: t.supervisor_id ? em.get(t.supervisor_id)?.name ?? null : null,
    })),
    error: null,
  }
}

// ── 근무 기록(원본 + 확인) ──
export interface WorkRow {
  date: string
  contract: boolean
  check_in_at: string | null
  check_out_at: string | null
  edited: boolean
  auto: ReturnType<typeof autoDay>
  confirmed: (PtWorkDay & { confirmed_by_name: string | null }) | null
  changed: boolean          // 확인 뒤 원본 시각이 바뀜
  status: 'confirmed' | 'changed' | 'pending' | 'pending_ot' | 'missing_out' | 'missing_in' | 'absent' | 'off' | 'future'
}

export async function loadWork(admin: SupabaseClient, terms: PtTerm[]): Promise<Map<string, { records: AttendanceRecord[]; days: PtWorkDay[] }>> {
  const out = new Map<string, { records: AttendanceRecord[]; days: PtWorkDay[] }>()
  if (!terms.length) return out
  const empIds = Array.from(new Set(terms.map(t => t.employee_id)))
  const from = terms.reduce((m, t) => (t.start_date < m ? t.start_date : m), terms[0].start_date)
  const to = terms.reduce((m, t) => (t.end_date > m ? t.end_date : m), terms[0].end_date)
  const [recs, days] = await Promise.all([
    fetchAllRows<AttendanceRecord>((a, b) => admin.from('attendance_records')
      .select('id, employee_id, work_date, check_in_at, check_out_at, source, edited_by, edit_note')
      .in('employee_id', empIds).gte('work_date', from).lte('work_date', to).order('work_date').range(a, b)),
    fetchAllRows<PtWorkDay & { term_id: string; employee_id: string }>((a, b) => admin.from('parttime_work_days')
      .select('term_id, employee_id, work_date, regular_min, overtime_min, night_min, break_min, overtime_approved, adjusted, adjust_note, src_check_in, src_check_out, confirmed_by, confirmed_at')
      .in('employee_id', empIds).gte('work_date', from).lte('work_date', to).order('work_date').range(a, b)),
  ])
  const recList: AttendanceRecord[] = 'data' in recs ? recs.data : []
  const dayList: (PtWorkDay & { term_id: string; employee_id: string })[] = 'data' in days ? days.data : []
  for (const t of terms) {
    out.set(t.id, {
      records: recList.filter(r => r.employee_id === t.employee_id && r.work_date >= t.start_date && r.work_date <= t.end_date),
      days: dayList.filter(d => d.employee_id === t.employee_id && d.work_date >= t.start_date && d.work_date <= t.end_date),
    })
  }
  return out
}

export async function namesOf(admin: SupabaseClient, ids: (string | null | undefined)[]): Promise<Map<string, string>> {
  const u = Array.from(new Set(ids.filter(Boolean) as string[]))
  if (!u.length) return new Map()
  const { data } = await admin.from('employees').select('id, name').in('id', u)
  return new Map(((data ?? []) as { id: string; name: string }[]).map(e => [e.id, e.name]))
}

export function buildWorkRows(t: PtTerm, records: AttendanceRecord[], days: PtWorkDay[], names: Map<string, string>, holidays: Record<string, string>): WorkRow[] {
  const today = kstToday()
  const recMap = new Map(records.map(r => [r.work_date, r]))
  const dayMap = new Map(days.map(d => [d.work_date, d]))
  const rows: WorkRow[] = []
  const last = t.end_date < today ? t.end_date : today
  for (let d = t.start_date; d <= last; d = addDays(d, 1)) {
    const r = recMap.get(d)
    const w = dayMap.get(d) ?? null
    const contract = t.work_days.includes(new Date(`${d}T00:00:00Z`).getUTCDay()) && !holidays[d]
    const inIso = r?.check_in_at ?? null, outIso = r?.check_out_at ?? null
    const auto = autoDay(t, d, inIso, outIso)
    if (!r && !w && !contract) continue   // 근무 요일이 아니고 기록도 없는 날은 줄을 만들지 않는다
    const changed = !!w && sourceChanged(w, inIso, outIso)
    let status: WorkRow['status']
    if (w) status = changed ? 'changed' : 'confirmed'
    else if (!r) status = d === today ? 'future' : 'absent'
    else if (auto.missing === 'out') status = d === today ? 'future' : 'missing_out'
    else if (auto.missing === 'in') status = 'missing_in'
    else status = auto.overtime > 0 ? 'pending_ot' : 'pending'
    rows.push({
      date: d, contract, check_in_at: inIso, check_out_at: outIso, edited: !!r?.edited_by,
      auto, confirmed: w ? { ...w, confirmed_by_name: w.confirmed_by ? names.get(w.confirmed_by) ?? null : null } : null,
      changed, status,
    })
  }
  return rows
}

/** 근무자 목록 · 내 화면용 요약 */
export function summarizeWork(t: PtTerm, rows: WorkRow[], days: PtWorkDay[], policy: PtPolicy, holidays: Record<string, string>) {
  const confirmedMin = days.reduce((s, d) => s + d.regular_min + d.overtime_min, 0)
  return {
    workedDays: rows.filter(r => r.check_in_at).length,
    confirmedDays: days.length,
    confirmedMin,
    pending: rows.filter(r => r.status === 'pending' || r.status === 'pending_ot' || r.status === 'changed').length,
    missing: rows.filter(r => r.status === 'missing_out' || r.status === 'missing_in').length,
    estimate: estimatePay(t, policy, days, new Set(Object.keys(holidays))),
  }
}

// ── 근무 확인 · 고치기 (담당 직원 또는 인사 · 총무 수정) ──
export function canConfirmTerm(me: CurrentUser, t: PtTerm): boolean {
  return isHrAdmin(me) || (!!me.employeeId && t.supervisor_id === me.employeeId)
}

export async function confirmDays(admin: SupabaseClient, me: CurrentUser, t: PtTerm, items: { date: string; approveOvertime: boolean }[]): Promise<{ done: number; skipped: string[]; error: string | null }> {
  const dates = items.map(i => i.date).filter(d => d >= t.start_date && d <= t.end_date)
  if (!dates.length) return { done: 0, skipped: [], error: null }
  const { data: recs, error } = await admin.from('attendance_records').select('work_date, check_in_at, check_out_at')
    .eq('employee_id', t.employee_id).in('work_date', dates)
  if (error) return { done: 0, skipped: [], error: error.message }
  const rm = new Map(((recs ?? []) as { work_date: string; check_in_at: string | null; check_out_at: string | null }[]).map(r => [r.work_date, r]))
  const now = new Date().toISOString()
  const rows: Record<string, unknown>[] = []
  const skipped: string[] = []
  for (const it of items) {
    if (!dates.includes(it.date)) continue
    const r = rm.get(it.date)
    const a = autoDay(t, it.date, r?.check_in_at ?? null, r?.check_out_at ?? null)
    if (!r || !a.ok) { skipped.push(it.date); continue }
    const ot = it.approveOvertime ? a.overtime : 0
    rows.push({
      term_id: t.id, employee_id: t.employee_id, work_date: it.date,
      regular_min: a.regular, overtime_min: ot, night_min: a.nightRegular + (it.approveOvertime ? a.nightOvertime : 0), break_min: a.breakMin,
      overtime_approved: it.approveOvertime && a.overtime > 0, adjusted: false, adjust_note: null,
      src_check_in: r.check_in_at, src_check_out: r.check_out_at, confirmed_by: me.employeeId, confirmed_at: now,
    })
  }
  if (rows.length) {
    const { error: uErr } = await admin.from('parttime_work_days').upsert(rows, { onConflict: 'employee_id,work_date' })
    if (uErr) return { done: 0, skipped, error: uErr.message }
  }
  return { done: rows.length, skipped, error: null }
}

export async function adjustDay(admin: SupabaseClient, me: CurrentUser, t: PtTerm, p: { date: string; regular: number; overtime: number; night: number; note: string }): Promise<string | null> {
  if (p.date < t.start_date || p.date > t.end_date) return '근무 기간 밖의 날짜입니다.'
  if (!p.note.trim()) return '고친 사유를 입력하세요.'
  for (const v of [p.regular, p.overtime, p.night]) if (!Number.isFinite(v) || v < 0 || v > 24 * 60) return '시간이 올바르지 않습니다.'
  if (p.night > p.regular + p.overtime) return '야간 시간이 인정 시간보다 깁니다.'
  const { data: r } = await admin.from('attendance_records').select('check_in_at, check_out_at').eq('employee_id', t.employee_id).eq('work_date', p.date).maybeSingle()
  const { error } = await admin.from('parttime_work_days').upsert({
    term_id: t.id, employee_id: t.employee_id, work_date: p.date,
    regular_min: Math.round(p.regular), overtime_min: Math.round(p.overtime), night_min: Math.round(p.night), break_min: 0,
    overtime_approved: p.overtime > 0, adjusted: true, adjust_note: p.note.trim(),
    src_check_in: (r as { check_in_at?: string | null } | null)?.check_in_at ?? null,
    src_check_out: (r as { check_out_at?: string | null } | null)?.check_out_at ?? null,
    confirmed_by: me.employeeId, confirmed_at: new Date().toISOString(),
  }, { onConflict: 'employee_id,work_date' })
  return error?.message ?? null
}

export async function unconfirmDay(admin: SupabaseClient, t: PtTerm, date: string): Promise<string | null> {
  const { error } = await admin.from('parttime_work_days').delete().eq('employee_id', t.employee_id).eq('work_date', date)
  return error?.message ?? null
}

// ── 정산 ──
export interface SettlementRow {
  id: string; term_id: string; employee_id: string; version: number; period_start: string; period_end: string
  detail: Settlement; gross: number; deduction_total: number; net: number; status: 'confirmed' | 'superseded'
  confirmed_by: string | null; confirmed_at: string; paid_on: string | null; paid_amount: number | null; paid_memo: string | null
  paid_at: string | null; sent_at: string | null
}

export async function loadSettlements(admin: SupabaseClient, termIds: string[]): Promise<SettlementRow[]> {
  if (!termIds.length) return []
  const { data } = await admin.from('parttime_settlements').select('*').in('term_id', termIds).order('version', { ascending: false })
  return (data ?? []) as SettlementRow[]
}

export async function computeFor(admin: SupabaseClient, t: TermRow, choices: SettleChoices) {
  const [{ policy }, holidays, work] = await Promise.all([
    loadPolicy(admin),
    loadHolidays(admin, t.start_date, t.end_date),
    loadWork(admin, [t]),
  ])
  const w = work.get(t.id) ?? { records: [], days: [] }
  const s = computeSettlement({ term: t, policy, days: w.days, records: w.records, holidays, choices })
  return { settlement: s, policy, holidays, work: w }
}

/** 확정한 정산서와 지금 기록이 다른가 — 날짜별 인정 분 비교 */
export function changedSince(confirmed: Settlement, now: Settlement): boolean {
  const key = (s: Settlement) => s.days.filter(d => d.confirmed).map(d => `${d.date}:${d.regular}:${d.overtime}:${d.night}`).join('|')
  return key(confirmed) !== key(now)
}

export function payslipOfRow(row: SettlementRow, name: string, loginId: string | null) {
  return payslipFrom(row.detail, { name, loginId, paidOn: row.paid_on, version: row.version })
}

// ── 지원자 개인정보 파기(보관 기간 경과) — 목록을 읽을 때 함께 돈다 ──
export async function purgeExpiredApplicants(admin: SupabaseClient): Promise<number> {
  const today = kstToday()
  const { data } = await admin.from('parttime_applicants').select('id').lt('purge_after', today).is('purged_at', null).limit(200)
  const ids = ((data ?? []) as { id: string }[]).map(r => r.id)
  if (!ids.length) return 0
  const now = new Date().toISOString()
  await admin.from('parttime_applicants').update({ phone: null, birth_date: null, wish: null, memo: null, purged_at: now, updated_at: now }).in('id', ids)
  await admin.from('parttime_interviews').update({ memo: null, unavailable_note: null, updated_at: now }).in('applicant_id', ids)
  const { data: atts } = await admin.from('attachments').select('id, storage_path').eq('owner_type', 'parttime_applicant').in('owner_id', ids)
  const list = (atts ?? []) as { id: string; storage_path: string }[]
  if (list.length) {
    await admin.storage.from('attachments').remove(list.map(a => a.storage_path))
    await admin.from('attachments').delete().in('id', list.map(a => a.id))
  }
  return ids.length
}

export const digitsOf = (s: string | null | undefined) => (s ?? '').replace(/\D/g, '')
export { addDays }
