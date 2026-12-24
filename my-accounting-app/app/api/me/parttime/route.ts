import { NextRequest, NextResponse } from 'next/server'
import { createAdminClient } from '@/lib/supabase-server'
import { getCurrentUser } from '@/lib/user-role'
import { addDays, kstToday } from '@/lib/attendance'
import { payslipFrom } from '@/lib/parttime'
import {
  MIGRATION_HINT_211, adjustDay, buildWorkRows, canConfirmTerm, confirmDays, isMissing211, loadHolidays, loadPolicy,
  loadSettlements, loadTerms, loadWork, namesOf, summarizeWork, unconfirmDay,
} from '@/lib/parttime-server'

export const dynamic = 'force-dynamic'

// 아르바이트 — 내 업무 쪽 API (211). 인사 · 총무 권한이 없어도 쓴다.
// GET ?view=supervise[&term=]  담당 직원: 내가 맡은 아르바이트의 근무 기록 · 확인(금액 없음)
// GET ?view=mine               아르바이트 본인: 이번 근무 확인된 시간 · 예상 급여(근사값) · 임금명세서(확정분)
// POST action=confirm_days · adjust_day · unconfirm_day — 담당 직원(또는 인사 · 총무 수정)만, 맡은 근무 조건만

const DATE = /^\d{4}-\d{2}-\d{2}$/
const fail = (error: string, status = 400) => NextResponse.json({ error }, { status })
const dbFail = (msg: string) => fail(isMissing211(msg) ? MIGRATION_HINT_211 : msg, 500)

export async function GET(req: NextRequest) {
  const me = await getCurrentUser()
  if (!me?.employeeId) return fail('로그인이 필요합니다.', 401)
  const admin = createAdminClient()
  const sp = req.nextUrl.searchParams
  const view = sp.get('view') ?? 'mine'
  const today = kstToday()

  if (view === 'supervise') {
    if (me.employmentType === 'parttime') return fail('담당 직원만 볼 수 있습니다.', 403)
    const { terms, error } = await loadTerms(admin, { supervisorId: me.employeeId })
    if (error) return dbFail(error)
    // 근무 중 · 시작 전 · 끝난 지 30일 안
    const list = terms.filter(t => t.end_date >= addDays(today, -30))
    const work = await loadWork(admin, list)
    const from = list.reduce((m, t) => (!m || t.start_date < m ? t.start_date : m), '')
    const to = list.reduce((m, t) => (!m || t.end_date > m ? t.end_date : m), '')
    const holidays = list.length ? await loadHolidays(admin, from, to) : {}
    const { policy } = await loadPolicy(admin)
    const summaries = list.map(t => {
      const w = work.get(t.id) ?? { records: [], days: [] }
      const rows = buildWorkRows(t, w.records, w.days, new Map(), holidays)
      const s = summarizeWork(t, rows, w.days, policy, holidays)
      return { term: t, workedDays: s.workedDays, confirmedDays: s.confirmedDays, confirmedMin: s.confirmedMin, pending: s.pending, missing: s.missing }
    })
    const termId = sp.get('term') || list[0]?.id || null
    let detail = null
    if (termId) {
      const t = list.find(x => x.id === termId)
      if (!t) return fail('내가 맡은 근무 조건이 아닙니다.', 403)
      const w = work.get(t.id) ?? { records: [], days: [] }
      const names = await namesOf(admin, w.days.map(d => d.confirmed_by))
      detail = { term: t, rows: buildWorkRows(t, w.records, w.days, names, holidays), holidays, canConfirm: true }
    }
    return NextResponse.json({ terms: summaries, termId, detail })
  }

  // 본인
  const { terms, error } = await loadTerms(admin, { employeeId: me.employeeId })
  if (error) return dbFail(error)
  if (!terms.length) return NextResponse.json({ terms: [] })
  const recent = terms.slice(0, 3)
  const [work, settlements, { policy }] = await Promise.all([loadWork(admin, recent), loadSettlements(admin, recent.map(t => t.id)), loadPolicy(admin)])
  const from = recent.reduce((m, t) => (t.start_date < m ? t.start_date : m), recent[0].start_date)
  const to = recent.reduce((m, t) => (t.end_date > m ? t.end_date : m), recent[0].end_date)
  const holidays = await loadHolidays(admin, from, to)
  const out = recent.map(t => {
    const w = work.get(t.id) ?? { records: [], days: [] }
    const rows = buildWorkRows(t, w.records, w.days, new Map(), holidays)
    const s = summarizeWork(t, rows, w.days, policy, holidays)
    const st = settlements.find(x => x.term_id === t.id && x.status === 'confirmed') ?? null
    return {
      term: { id: t.id, season_name: t.season_name, start_date: t.start_date, end_date: t.end_date, hourly_rate: t.hourly_rate, work_start: t.work_start, work_end: t.work_end, supervisor_name: t.supervisor_name },
      workedDays: s.workedDays, confirmedDays: s.confirmedDays, confirmedMin: s.confirmedMin, pending: s.pending, missing: s.missing,
      estimate: s.estimate,
      payslip: st ? payslipFrom(st.detail, { name: t.employee.name, loginId: t.employee.login_id, paidOn: st.paid_on, version: st.version }) : null,
    }
  })
  return NextResponse.json({ terms: out })
}

export async function POST(req: NextRequest) {
  const me = await getCurrentUser()
  if (!me?.employeeId) return fail('로그인이 필요합니다.', 401)
  if (me.employmentType === 'parttime') return fail('담당 직원만 근무를 확인할 수 있습니다.', 403)
  const admin = createAdminClient()
  const b = await req.json().catch(() => ({})) as Record<string, unknown>
  const action = String(b.action ?? '')
  const { terms, error } = await loadTerms(admin, { termIds: [String(b.term_id ?? '')] })
  if (error) return dbFail(error)
  const t = terms[0]
  if (!t) return fail('근무 조건을 찾을 수 없습니다.', 404)
  if (!canConfirmTerm(me, t)) return fail('내가 담당 직원인 아르바이트만 확인할 수 있습니다.', 403)

  if (action === 'confirm_days') {
    const items = Array.isArray(b.items) ? (b.items as { date?: string; approve_overtime?: boolean }[])
      .filter(i => DATE.test(String(i.date ?? ''))).map(i => ({ date: String(i.date), approveOvertime: i.approve_overtime === true })) : []
    const r = await confirmDays(admin, me, t, items)
    if (r.error) return dbFail(r.error)
    return NextResponse.json({ ok: true, done: r.done, skipped: r.skipped })
  }
  if (action === 'adjust_day') {
    const err = await adjustDay(admin, me, t, {
      date: String(b.date ?? ''), regular: Number(b.regular_min), overtime: Number(b.overtime_min), night: Number(b.night_min ?? 0), note: String(b.note ?? ''),
    })
    if (err) return fail(err)
    return NextResponse.json({ ok: true })
  }
  if (action === 'unconfirm_day') {
    const err = await unconfirmDay(admin, t, String(b.date ?? ''))
    if (err) return dbFail(err)
    return NextResponse.json({ ok: true })
  }
  return fail('알 수 없는 action 입니다.')
}
