import { NextRequest, NextResponse } from 'next/server'
import { createAdminClient } from '@/lib/supabase-server'
import { getCurrentUser } from '@/lib/user-role'
import { kstToday } from '@/lib/attendance'
import { dcYear, payForPeriod, termAt, type DcYearRow } from '@/lib/dc-pension'
import {
  isMissing212, loadDcInputs, loadPayEmployees, loadTerms, MIGRATION_HINT_212, SALARY_DENIED, salaryAccess,
} from '@/lib/dc-pension.server'

export const dynamic = 'force-dynamic'

// 급여 · 퇴직연금 (212, 2026-12-21 — 시안 docs/mockups/연봉이력_DC정산_시안.html). API_OWNERS: /api/hr/salary → 인사 · 총무.
// 급여 열람(can_view_salary) 권한이 함께 있어야 한다 — 미들웨어는 인사 · 총무만 보므로 여기서 다시 막는다.
// GET  ?view=history                  — 직원별 월급 이력 · 빈 기간
//      ?view=dc&year=YYYY             — 그 해 직원별 DC 부담금 · 납입 · 미납
// POST add_term    { employee_id, effective_from, monthly_pay, base_pay?, nontax_pay?, other_pay?, memo? }
//      edit_term   { id, monthly_pay, base_pay?, nontax_pay?, other_pay?, memo?, note }   — 옛 줄은 취소(사유) + 새 줄
//      cancel_term { id, note }
//      upload      { items: [{ employee_id, effective_from, monthly_pay, base_pay?, nontax_pay?, other_pay?, memo?, replace_id? }] }
//      save_dc     { employee_id, year, extra_pay?, extra_note?, paid_amount?, paid_on?, memo? }  — 보낸 칸만 바꾼다

const isDate = (v: unknown): v is string => typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v)
const money = (v: unknown): number | null => {
  if (v === null || v === undefined || v === '') return null
  const n = Math.round(Number(String(v).replace(/[,\s원]/g, '')))
  return Number.isFinite(n) ? n : NaN
}
const text = (v: unknown) => (typeof v === 'string' && v.trim() ? v.trim().slice(0, 500) : null)

async function guard(level: 'view' | 'edit') {
  const me = await getCurrentUser()
  if (!me) return { error: '로그인이 필요합니다.', status: 401 } as const
  const a = salaryAccess(me)
  if (level === 'view' ? !a.view : !a.edit) {
    return { error: level === 'view' ? SALARY_DENIED : '급여 입력은 급여 정보 열람 권한과 인사 · 총무 수정 권한이 모두 필요합니다. 권한은 마스터 계정에 요청하세요.', status: 403 } as const
  }
  return { me, access: a } as const
}
const fail = (msg: string, status = 500) => NextResponse.json({ error: isMissing212(msg) ? MIGRATION_HINT_212 : msg }, { status: isMissing212(msg) ? 409 : status })

export async function GET(req: NextRequest) {
  const g = await guard('view')
  if ('error' in g) return NextResponse.json({ error: g.error }, { status: g.status })
  const admin = createAdminClient()
  const view = req.nextUrl.searchParams.get('view') ?? 'history'
  const today = kstToday()
  const emps = await loadPayEmployees(admin)
  const t = await loadTerms(admin)
  if (t.error) return fail(t.error)

  if (view === 'dc') {
    const year = Number(req.nextUrl.searchParams.get('year')) || Number(today.slice(0, 4))
    const inp = await loadDcInputs(admin, { year })
    if (inp.error) return fail(inp.error)
    // 그 해 퇴사(확정)한 직원 — 퇴사 연차수당 일수를 그 해 임금총액에 넣는다(퇴사 처리 확정값)
    const { data: rs } = await admin.from('employee_resignations').select('employee_id, resign_date, settlement').eq('status', 'done')
      .gte('resign_date', `${year}-01-01`).lte('resign_date', `${year}-12-31`)
    const payDays = new Map<string, number>()
    for (const r of (rs ?? []) as { employee_id: string; settlement: { payDays?: number } | null }[]) payDays.set(r.employee_id, Number(r.settlement?.payDays ?? 0))
    const rows: (DcYearRow & { employee_id: string; name: string; team: string | null; position: string | null; resign_date: string | null; hire_date: string | null })[] = []
    const missing: { employee_id: string; name: string; reason: string }[] = []
    for (const e of emps) {
      if (!e.hire_date) { if (e.is_active) missing.push({ employee_id: e.id, name: e.name, reason: '입사일 없음' }); continue }
      const r = dcYear({ year, hireDate: e.hire_date, resignDate: e.resign_date, terms: t.map.get(e.id) ?? [], input: inp.map.get(e.id)?.[year] ?? null, leavePayDays: payDays.get(e.id) ?? 0 })
      if (r) rows.push({ ...r, employee_id: e.id, name: e.name, team: e.team, position: e.position, resign_date: e.resign_date, hire_date: e.hire_date })
    }
    return NextResponse.json({ year, rows, missing, today, can_edit: g.access.edit })
  }

  const list = emps.map(e => {
    const terms = t.map.get(e.id) ?? []
    const end = e.resign_date && e.resign_date < today ? e.resign_date : today
    const p = e.hire_date ? payForPeriod(terms, e.hire_date, end) : null
    const cur = termAt(terms, end)
    return {
      ...e, terms, current: cur,
      gap: p && p.gapDays > 0 ? { from: p.gapFrom, to: p.gapTo, days: p.gapDays } : null,
      state: !terms.length ? 'none' : p && p.gapDays > 0 ? 'gap' : 'ok',
    }
  })
  return NextResponse.json({ employees: list, today, can_edit: g.access.edit })
}

type TermBody = { employee_id?: string; effective_from?: string; monthly_pay?: unknown; base_pay?: unknown; nontax_pay?: unknown; other_pay?: unknown; memo?: unknown; replace_id?: string }

function termFields(b: TermBody): { error: string } | { monthly_pay: number; base_pay: number | null; nontax_pay: number | null; other_pay: number | null; memo: string | null } {
  const m = money(b.monthly_pay)
  if (m == null || Number.isNaN(m) || m <= 0) return { error: '월급(세전)을 원 단위로 입력하세요.' }
  const parts = [money(b.base_pay), money(b.nontax_pay), money(b.other_pay)]
  if (parts.some(x => Number.isNaN(x as number) || (x != null && x < 0))) return { error: '구성 금액은 0 이상 숫자로 입력하세요.' }
  return { monthly_pay: m, base_pay: parts[0], nontax_pay: parts[1], other_pay: parts[2], memo: text(b.memo) }
}

export async function POST(req: NextRequest) {
  const g = await guard('edit')
  if ('error' in g) return NextResponse.json({ error: g.error }, { status: g.status })
  const me = g.me
  const admin = createAdminClient()
  const body = await req.json().catch(() => ({})) as Record<string, unknown>
  const action = String(body.action ?? '')
  const now = new Date().toISOString()

  if (action === 'add_term') {
    const b = body as TermBody
    if (!b.employee_id || !isDate(b.effective_from)) return NextResponse.json({ error: '직원과 적용 시작일을 입력하세요.' }, { status: 400 })
    const f = termFields(b)
    if ('error' in f) return NextResponse.json({ error: f.error }, { status: 400 })
    const { data: dup, error: dErr } = await admin.from('employee_pay_terms').select('id').eq('employee_id', b.employee_id).eq('effective_from', b.effective_from).eq('status', 'active').limit(1)
    if (dErr) return fail(dErr.message)
    if (dup?.length) return NextResponse.json({ error: `${b.effective_from}에 이미 급여가 있습니다. 그 줄의 [수정]으로 바꾸세요.` }, { status: 409 })
    const { error } = await admin.from('employee_pay_terms').insert({ employee_id: b.employee_id, effective_from: b.effective_from, ...f, source: 'manual', created_by: me.employeeId })
    if (error) return fail(error.message)
    return NextResponse.json({ ok: true })
  }

  if (action === 'edit_term' || action === 'cancel_term') {
    const id = String(body.id ?? '')
    const note = text(body.note)
    if (!note) return NextResponse.json({ error: '사유를 입력하세요.' }, { status: 400 })
    const { data: old, error: oErr } = await admin.from('employee_pay_terms').select('*').eq('id', id).eq('status', 'active').maybeSingle()
    if (oErr) return fail(oErr.message)
    if (!old) return NextResponse.json({ error: '이미 취소되었거나 없는 줄입니다. 새로고침하세요.' }, { status: 409 })
    let fields: ReturnType<typeof termFields> | null = null
    if (action === 'edit_term') {
      fields = termFields(body as TermBody)
      if ('error' in fields) return NextResponse.json({ error: fields.error }, { status: 400 })
    }
    const { error: cErr } = await admin.from('employee_pay_terms').update({ status: 'canceled', canceled_by: me.employeeId, canceled_at: now, cancel_note: note }).eq('id', id)
    if (cErr) return fail(cErr.message)
    if (fields && !('error' in fields)) {
      const { error } = await admin.from('employee_pay_terms').insert({ employee_id: old.employee_id, effective_from: old.effective_from, ...fields, source: 'manual', created_by: me.employeeId })
      if (error) {
        // 새 줄이 실패하면 옛 줄을 되살린다
        await admin.from('employee_pay_terms').update({ status: 'active', canceled_by: null, canceled_at: null, cancel_note: null }).eq('id', id)
        return fail(error.message)
      }
    }
    return NextResponse.json({ ok: true })
  }

  if (action === 'upload') {
    const items = Array.isArray(body.items) ? (body.items as TermBody[]) : []
    if (!items.length) return NextResponse.json({ error: '올릴 줄이 없습니다.' }, { status: 400 })
    if (items.length > 2000) return NextResponse.json({ error: '한 번에 2,000줄까지 올릴 수 있습니다.' }, { status: 400 })
    const ids = Array.from(new Set(items.map(i => String(i.employee_id ?? '')).filter(Boolean)))
    const t = await loadTerms(admin, ids)
    if (t.error) return fail(t.error)
    let added = 0, replaced = 0, skipped = 0
    const errors: string[] = []
    for (const it of items) {
      if (!it.employee_id || !isDate(it.effective_from)) { skipped++; continue }
      const f = termFields(it)
      if ('error' in f) { errors.push(`${it.effective_from}: ${f.error}`); skipped++; continue }
      const same = (t.map.get(it.employee_id) ?? []).find(x => x.effective_from === it.effective_from)
      if (same) {
        if (same.monthly_pay === f.monthly_pay) { skipped++; continue }
        if (it.replace_id !== same.id) { skipped++; continue }   // 바꾸기를 고르지 않은 충돌은 기존 유지
        const { error: cErr } = await admin.from('employee_pay_terms').update({ status: 'canceled', canceled_by: me.employeeId, canceled_at: now, cancel_note: '급여 표 올림으로 바꿈' }).eq('id', same.id).eq('status', 'active')
        if (cErr) { errors.push(cErr.message); continue }
        replaced++
      }
      const { error } = await admin.from('employee_pay_terms').insert({ employee_id: it.employee_id, effective_from: it.effective_from, ...f, source: 'upload', created_by: me.employeeId })
      if (error) { if (isMissing212(error.message)) return fail(error.message); errors.push(error.message); continue }
      if (!same) added++
    }
    return NextResponse.json({ ok: true, added, replaced, skipped, errors: errors.slice(0, 10) })
  }

  if (action === 'save_dc') {
    const employeeId = String(body.employee_id ?? '')
    const year = Number(body.year)
    if (!employeeId || !Number.isInteger(year) || year < 2000 || year > 2100) return NextResponse.json({ error: '직원과 귀속 연도가 필요합니다.' }, { status: 400 })
    const patch: Record<string, unknown> = { employee_id: employeeId, year, updated_by: me.employeeId, updated_at: now }
    if ('extra_pay' in body) { const v = money(body.extra_pay); if (Number.isNaN(v as number)) return NextResponse.json({ error: '월급 외 지급은 숫자로 입력하세요.' }, { status: 400 }); patch.extra_pay = v ?? 0 }
    if ('extra_note' in body) patch.extra_note = text(body.extra_note)
    if ('paid_amount' in body) { const v = money(body.paid_amount); if (Number.isNaN(v as number) || (v != null && v < 0)) return NextResponse.json({ error: '실제 납입은 0 이상 숫자로 입력하세요(모르면 비워 두세요).' }, { status: 400 }); patch.paid_amount = v }
    if ('paid_on' in body) patch.paid_on = isDate(body.paid_on) ? body.paid_on : null
    if ('memo' in body) patch.memo = text(body.memo)
    const { error } = await admin.from('dc_contributions').upsert(patch, { onConflict: 'employee_id,year' })
    if (error) return fail(error.message)
    return NextResponse.json({ ok: true })
  }

  return NextResponse.json({ error: '알 수 없는 요청입니다.' }, { status: 400 })
}
