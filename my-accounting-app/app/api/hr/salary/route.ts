import { NextRequest, NextResponse } from 'next/server'
import { createAdminClient } from '@/lib/supabase-server'
import { getCurrentUser } from '@/lib/user-role'
import { kstToday } from '@/lib/attendance'
import { fetchAllRows } from '@/lib/fetch-all-rows'
import { dcYear, payForPeriod, payrollWage, termAt, PAYROLL_ITEMS, type DcYearRow, type PayrollItemKey } from '@/lib/dc-pension'
import {
  isMissing212, isMissing214, loadDcInputsWithPayments, loadPayEmployees, loadPayments, loadPayroll, loadTerms,
  MIGRATION_HINT_212, MIGRATION_HINT_214, PAYROLL_COLS, payrollMaps, SALARY_DENIED, salaryAccess,
} from '@/lib/dc-pension.server'

export const dynamic = 'force-dynamic'

// 급여 · 퇴직연금 (212, 2026-12-21 — 시안 docs/mockups/연봉이력_DC정산_시안.html). API_OWNERS: /api/hr/salary → 인사 · 총무.
// 마스터 계정 또는 급여 담당(214, 2026-12-22) — API_OWNERS 는 'my'(로그인만), 여기 salaryAccess 가 유일한 관문.
// GET  ?view=history                  — 직원별 월급 이력 · 빈 기간
//      ?view=dc&year=YYYY&mode=ytd|year — 그 해 직원별 DC 부담금 · 납입 · 미납 (ytd = 오늘까지 누계, 진행 중인 해의 기본)
//      ?view=payroll&month=YYYY-MM    — 그 달 급여대장(재직자 × 임금 9항목) + 월급 이력 추정 (214)
//      ?view=payroll_range&from=YYYY-MM&to=YYYY-MM — 엑셀 양식용 기간 대장
//      ?view=payroll_logs&id=          — 대장 1줄의 고친 이력
//      ?view=employees                 — 대상 직원(엑셀 올리기 · 납입 적기에서 직원 찾기)
//      ?view=payments&year=YYYY|all    — 납입 내역 (214)
//      ?view=tx_candidates&from=&to=&q= — 납입으로 가져올 통장 출금 후보
// POST add_term    { employee_id, effective_from, monthly_pay, base_pay?, nontax_pay?, other_pay?, memo? }
//      edit_term   { id, monthly_pay, base_pay?, nontax_pay?, other_pay?, memo?, note }   — 옛 줄은 취소(사유) + 새 줄
//      cancel_term { id, note }
//      upload      { items: [{ employee_id, effective_from, monthly_pay, base_pay?, nontax_pay?, other_pay?, memo?, replace_id? }] }
//      save_dc     { employee_id, year, extra_pay?, extra_note?, paid_amount?, paid_on?, memo? }  — 보낸 칸만 바꾼다 (214 뒤 paid_amount 는 납입 내역으로)
//      save_payroll   { employee_id, month, fields: { base_pay…other_wage, non_wage, on_leave, paid_on, memo } } — 칸 단위 저장(없으면 만든다) + 이력
//      save_payroll_bulk { source: upload|fill, items: [{ employee_id, month, fields(전체), replace? }] } — 같으면 건너뜀, 다르면 replace 일 때만
//      cancel_payroll { id, note }
//      add_payment    { employee_id, year, paid_on, amount, institution?, memo? }
//      add_payments_tx { transaction_id, paid_on?, institution?, memo?, items: [{ employee_id, year, amount }] } — 출금 1건을 직원별로 (합 ≤ 출금 남은 금액)
//      cancel_payment { id, note }

const isDate = (v: unknown): v is string => typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v)
const money = (v: unknown): number | null => {
  if (v === null || v === undefined || v === '') return null
  const n = Math.round(Number(String(v).replace(/[,\s원]/g, '')))
  return Number.isFinite(n) ? n : NaN
}
const text = (v: unknown) => (typeof v === 'string' && v.trim() ? v.trim().slice(0, 500) : null)

type TxLite = { id: string; tx_date: string; description: string | null; counterparty_name: string | null; account_alias: string | null; amount_out: number }
async function fetchTx(admin: ReturnType<typeof createAdminClient>, from: string, to: string) {
  return fetchAllRows<TxLite>((a, b) => admin.from('transactions').select('id, tx_date, description, counterparty_name, account_alias, amount_out')
    .gt('amount_out', 0).gte('tx_date', from).lte('tx_date', to).order('tx_date', { ascending: false }).range(a, b))
}
// 납입으로 나눈 통장 출금은 계정과목 '퇴직급여'(이름 일치)를 추천한다 — 계정이 없으면 추천하지 않는다(세무사 확인 후 계정 생성).
// 확정은 사람이 통장 내역에서 한다. 미확정 · 추천 없음인 거래만.
async function suggestRetirementAccount(admin: ReturnType<typeof createAdminClient>, txId: string): Promise<boolean> {
  const { data: acc } = await admin.from('accounts').select('id, name').in('name', ['퇴직급여', '퇴직급여(DC)', '퇴직연금']).limit(1)
  const id = acc?.[0]?.id as string | undefined
  if (!id) return false
  const { error } = await admin.from('transactions')
    .update({ suggested_account_id: id, suggested_side: 'debit', ai_confidence: 0.85, ai_reason: 'DC 퇴직연금 납입 내역에 연결된 출금' })
    .eq('id', txId).eq('status', 'pending').is('suggested_account_id', null).is('confirmed_account_id', null)
  return !error
}

async function guard(level: 'view' | 'edit') {
  const me = await getCurrentUser()
  if (!me) return { error: '로그인이 필요합니다.', status: 401 } as const
  const a = salaryAccess(me)
  if (level === 'view' ? !a.view : !a.edit) {
    return { error: SALARY_DENIED, status: 403 } as const
  }
  return { me, access: a } as const
}
const fail = (msg: string, status = 500) => {
  if (isMissing214(msg)) return NextResponse.json({ error: MIGRATION_HINT_214 }, { status: 409 })
  return NextResponse.json({ error: isMissing212(msg) ? MIGRATION_HINT_212 : msg }, { status: isMissing212(msg) ? 409 : status })
}
const isYm = (v: unknown): v is string => typeof v === 'string' && /^\d{4}-(0[1-9]|1[0-2])$/.test(v)
const ymEnd = (ym: string) => { const [y, m] = ym.split('-').map(Number); return `${ym}-${String(new Date(Date.UTC(y, m, 0)).getUTCDate()).padStart(2, '0')}` }
const FIELD_KEYS = [...PAYROLL_ITEMS.map(i => i.key), 'non_wage'] as const
type PayrollFields = Partial<Record<PayrollItemKey | 'non_wage', number>> & { on_leave?: boolean; paid_on?: string | null; memo?: string | null }
/** 보낸 칸만 검사해 돌려준다. 금액은 0 이상(정정은 다른 달에서) */
function payrollFields(raw: unknown): PayrollFields | { error: string } {
  const b = (raw ?? {}) as Record<string, unknown>
  const out: PayrollFields = {}
  for (const k of FIELD_KEYS) {
    if (!(k in b)) continue
    const v = money(b[k])
    if (Number.isNaN(v as number) || (v != null && v < 0)) return { error: '금액은 0 이상 숫자로 입력하세요.' }
    out[k] = v ?? 0
  }
  if ('on_leave' in b) out.on_leave = b.on_leave === true || b.on_leave === 'Y' || b.on_leave === 'y'
  if ('paid_on' in b) out.paid_on = isDate(b.paid_on) ? b.paid_on : null
  if ('memo' in b) out.memo = text(b.memo)
  return out
}
const sameFields = (row: Record<string, unknown>, f: PayrollFields) =>
  (Object.keys(f) as (keyof PayrollFields)[]).every(k => k === 'memo' || k === 'paid_on'
    ? (row[k] ?? null) === (f[k] ?? null)
    : k === 'on_leave' ? (row[k] === true) === (f[k] === true) : Number(row[k] ?? 0) === Number(f[k] ?? 0))
const logPayroll = (admin: ReturnType<typeof createAdminClient>, payrollId: string, action: 'create' | 'update' | 'cancel', before: unknown, after: unknown, by: string | null, source: string | null, note: string | null = null) =>
  admin.from('payroll_month_logs').insert({ payroll_id: payrollId, action, before_state: before ?? null, after_state: after ?? null, changed_by: by, source, note })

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
    // 진행 중인 해는 기본 '오늘까지 누계'(ytd) — '연말 예상'(year)은 남은 달을 월급 이력으로 채운 값
    const ongoing = year === Number(today.slice(0, 4))
    const mode = ongoing && req.nextUrl.searchParams.get('mode') !== 'year' ? 'ytd' : 'year'
    const [inp, pr] = await Promise.all([loadDcInputsWithPayments(admin, { year }), loadPayroll(admin, { from: `${year}-01-01`, to: `${year + 1}-12-01` })])
    if (inp.error) return fail(inp.error)
    if (pr.error) return fail(pr.error)
    const prMaps = payrollMaps(pr.rows)
    // 그 해 퇴사(확정)한 직원 — 퇴사 연차수당 일수를 그 해 임금총액에 넣는다(퇴사 처리 확정값)
    const { data: rs } = await admin.from('employee_resignations').select('employee_id, resign_date, settlement').eq('status', 'done')
      .gte('resign_date', `${year}-01-01`).lte('resign_date', `${year}-12-31`)
    const payDays = new Map<string, number>()
    for (const r of (rs ?? []) as { employee_id: string; settlement: { payDays?: number } | null }[]) payDays.set(r.employee_id, Number(r.settlement?.payDays ?? 0))
    const rows: (DcYearRow & { employee_id: string; name: string; team: string | null; position: string | null; resign_date: string | null; hire_date: string | null })[] = []
    const missing: { employee_id: string; name: string; reason: string }[] = []
    for (const e of emps) {
      if (!e.hire_date) { if (e.is_active) missing.push({ employee_id: e.id, name: e.name, reason: '입사일 없음' }); continue }
      const base = { year, hireDate: e.hire_date, resignDate: e.resign_date, terms: t.map.get(e.id) ?? [], input: inp.map.get(e.id)?.[year] ?? null, leavePayDays: payDays.get(e.id) ?? 0, payroll: prMaps.get(e.id) ?? null }
      const r = dcYear({ ...base, asOf: mode === 'ytd' ? today : null })
      const full = ongoing ? dcYear(base) : r
      if (r) rows.push({ ...r, employee_id: e.id, name: e.name, team: e.team, position: e.position, resign_date: e.resign_date, hire_date: e.hire_date, projectedDue: full?.due ?? r.due } as typeof rows[number])
    }
    return NextResponse.json({ year, mode, ongoing, rows, missing, today, can_edit: g.access.edit, ledger: inp.ledger, payrollReady: pr.ready })
  }

  if (view === 'payroll' || view === 'payroll_range') {
    const sp = req.nextUrl.searchParams
    const fromYm = view === 'payroll' ? sp.get('month') : sp.get('from')
    const toYm = view === 'payroll' ? sp.get('month') : sp.get('to')
    if (!isYm(fromYm) || !isYm(toYm) || toYm < fromYm) return NextResponse.json({ error: '달은 YYYY-MM 으로 주세요.' }, { status: 400 })
    const pr = await loadPayroll(admin, { from: `${fromYm}-01`, to: `${toYm}-01` })
    if (pr.error) return fail(pr.error)
    if (!pr.ready) return NextResponse.json({ error: MIGRATION_HINT_214, missing214: true }, { status: 409 })
    const byKey = new Map(pr.rows.map(r => [`${r.employee_id}|${r.pay_month.slice(0, 7)}`, r]))
    const months: string[] = []
    { let [y, m] = fromYm.split('-').map(Number); const [ey, em] = toYm.split('-').map(Number)
      while (y < ey || (y === ey && m <= em)) { months.push(`${y}-${String(m).padStart(2, '0')}`); m++; if (m > 12) { m = 1; y++ } }
      if (months.length > 36) return NextResponse.json({ error: '한 번에 36개월까지 볼 수 있습니다.' }, { status: 400 }) }
    const lines = [] as Record<string, unknown>[]
    for (const ym of months) {
      const ms = `${ym}-01`, me = ymEnd(ym)
      for (const e of emps) {
        if (!e.hire_date || e.hire_date > me) continue
        // 퇴사자: 퇴사 다음 달까지 보여 준다(마지막 정산을 다음 달에 주는 경우). 그 뒤는 대장 줄이 있을 때만
        const row = byKey.get(`${e.id}|${ym}`) ?? null
        if (e.resign_date) {
          const [ry, rm] = e.resign_date.slice(0, 7).split('-').map(Number)
          const nextYm = rm === 12 ? `${ry + 1}-01` : `${ry}-${String(rm + 1).padStart(2, '0')}`
          if (ym > nextYm && !row) continue
        } else if (!e.is_active && !row) continue
        const terms = t.map.get(e.id) ?? []
        const s0 = e.hire_date > ms ? e.hire_date : ms
        const e0 = e.resign_date && e.resign_date < me ? e.resign_date : me
        const est = s0 <= e0 ? payForPeriod(terms, s0, e0) : null
        const term = termAt(terms, e0 >= s0 ? e0 : s0)
        lines.push({
          employee_id: e.id, name: e.name, team: e.team, position: e.position, hire_date: e.hire_date, resign_date: e.resign_date,
          login_id: e.login_id,
          month: ym, row, wage: row ? payrollWage(row) : null,
          estimate: est && est.gapDays === 0 ? est.wage : null,   // 월급 이력 추정(그 달 재직일 일할)
          term: term ? { monthly_pay: term.monthly_pay, base_pay: term.base_pay ?? null, nontax_pay: term.nontax_pay ?? null, other_pay: term.other_pay ?? null } : null,
        })
      }
    }
    return NextResponse.json({ months, lines, today, can_edit: g.access.edit })
  }

  if (view === 'employees') {
    return NextResponse.json({ employees: emps.map(e => ({ id: e.id, name: e.name, login_id: e.login_id, hire_date: e.hire_date, resign_date: e.resign_date, team: e.team, is_active: e.is_active })) })
  }

  if (view === 'payroll_logs') {
    const id = req.nextUrl.searchParams.get('id') ?? ''
    const { data, error } = await admin.from('payroll_month_logs').select('id, action, before_state, after_state, note, source, changed_at, changer:employees!payroll_month_logs_changed_by_fkey(name)')
      .eq('payroll_id', id).order('changed_at', { ascending: false }).limit(50)
    if (error) return fail(error.message)
    return NextResponse.json({ logs: data ?? [] })
  }

  if (view === 'payments') {
    const y = req.nextUrl.searchParams.get('year')
    const pay = await loadPayments(admin, y && y !== 'all' ? { year: Number(y) } : {})
    if (pay.error) return fail(pay.error)
    if (!pay.ready) return NextResponse.json({ error: MIGRATION_HINT_214, missing214: true }, { status: 409 })
    const txIds = Array.from(new Set(pay.rows.map(p => p.transaction_id).filter(Boolean))) as string[]
    const tx = new Map<string, { tx_date: string; description: string | null; counterparty_name: string | null; amount_out: number }>()
    for (let i = 0; i < txIds.length; i += 150) {
      const { data } = await admin.from('transactions').select('id, tx_date, description, counterparty_name, amount_out').in('id', txIds.slice(i, i + 150))
      for (const x of data ?? []) tx.set(String(x.id), { tx_date: String(x.tx_date), description: (x.description as string) ?? null, counterparty_name: (x.counterparty_name as string) ?? null, amount_out: Number(x.amount_out ?? 0) })
    }
    const name = new Map(emps.map(e => [e.id, e]))
    return NextResponse.json({
      payments: pay.rows.map(p => ({ ...p, name: name.get(p.employee_id)?.name ?? '(직원 없음)', team: name.get(p.employee_id)?.team ?? null, tx: p.transaction_id ? tx.get(p.transaction_id) ?? null : null })),
      employees: emps.map(e => ({ id: e.id, name: e.name, team: e.team, hire_date: e.hire_date, resign_date: e.resign_date, is_active: e.is_active })),
      can_edit: g.access.edit,
    })
  }

  if (view === 'tx_candidates') {
    // 회사 통장 출금 중 퇴직연금 납입으로 보이는 것 — 적요 · 받는 분 키워드, 또는 검색어. 이미 납입으로 나눈 금액을 뺀 남은 금액
    const sp = req.nextUrl.searchParams
    const from = isDate(sp.get('from')) ? sp.get('from')! : `${Number(today.slice(0, 4)) - 1}-01-01`
    const to = isDate(sp.get('to')) ? sp.get('to')! : today
    const q = (sp.get('q') ?? '').trim()
    const KW = ['퇴직', 'DC', 'IRP', '연금']
    const res = await fetchTx(admin, from, to)
    if ('error' in res) return fail(res.error)
    const hits = res.data.filter(x => {
      const hay = `${x.description ?? ''} ${x.counterparty_name ?? ''}`
      return q ? hay.includes(q) || String(x.amount_out) === q.replace(/[,\s]/g, '') : KW.some(k => hay.toUpperCase().includes(k))
    }).slice(0, 200)
    const used = new Map<string, number>()
    const ids = hits.map(h => h.id)
    for (let i = 0; i < ids.length; i += 150) {
      const { data, error } = await admin.from('dc_payments').select('transaction_id, amount').eq('status', 'active').in('transaction_id', ids.slice(i, i + 150))
      if (error) return fail(error.message)
      for (const d of data ?? []) used.set(String(d.transaction_id), (used.get(String(d.transaction_id)) ?? 0) + Number(d.amount))
    }
    return NextResponse.json({ candidates: hits.map(h => ({ ...h, used: used.get(h.id) ?? 0, remain: h.amount_out - (used.get(h.id) ?? 0) })) })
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

  // ── 214 급여대장 ─────────────────────────────────
  if (action === 'save_payroll') {
    const employeeId = String(body.employee_id ?? '')
    const month = body.month
    if (!employeeId || !isYm(month)) return NextResponse.json({ error: '직원과 지급 월(YYYY-MM)이 필요합니다.' }, { status: 400 })
    const f = payrollFields(body.fields)
    if ('error' in f) return NextResponse.json({ error: f.error }, { status: 400 })
    if (!Object.keys(f).length) return NextResponse.json({ ok: true, unchanged: true })
    const { data: cur, error: cErr } = await admin.from('payroll_months').select(PAYROLL_COLS).eq('employee_id', employeeId).eq('pay_month', `${month}-01`).eq('status', 'active').maybeSingle()
    if (cErr) return fail(cErr.message)
    if (cur) {
      if (sameFields(cur as Record<string, unknown>, f)) return NextResponse.json({ ok: true, unchanged: true })
      const before = Object.fromEntries(Object.keys(f).map(k => [k, (cur as Record<string, unknown>)[k]]))
      const { error } = await admin.from('payroll_months').update({ ...f, updated_by: me.employeeId, updated_at: now }).eq('id', cur.id)
      if (error) return fail(error.message)
      await logPayroll(admin, String(cur.id), 'update', before, f, me.employeeId, 'manual')
      return NextResponse.json({ ok: true, id: cur.id })
    }
    const { data: ins, error } = await admin.from('payroll_months').insert({ employee_id: employeeId, pay_month: `${month}-01`, ...f, source: 'manual', created_by: me.employeeId, updated_by: me.employeeId })
      .select('id').single()
    if (error) return fail(error.message)
    await logPayroll(admin, String(ins.id), 'create', null, f, me.employeeId, 'manual')
    return NextResponse.json({ ok: true, id: ins.id })
  }

  if (action === 'save_payroll_bulk') {
    const source = body.source === 'fill' ? 'fill' : 'upload'
    const items = Array.isArray(body.items) ? (body.items as { employee_id?: string; month?: string; fields?: unknown; replace?: boolean }[]) : []
    if (!items.length) return NextResponse.json({ error: '저장할 줄이 없습니다.' }, { status: 400 })
    if (items.length > 3000) return NextResponse.json({ error: '한 번에 3,000줄까지 저장할 수 있습니다.' }, { status: 400 })
    const months = items.map(i => i.month).filter(isYm).sort()
    if (!months.length) return NextResponse.json({ error: '지급 월이 없습니다.' }, { status: 400 })
    const pr = await loadPayroll(admin, { from: `${months[0]}-01`, to: `${months[months.length - 1]}-01` })
    if (pr.error) return fail(pr.error)
    if (!pr.ready) return NextResponse.json({ error: MIGRATION_HINT_214 }, { status: 409 })
    const empOk = new Map((await loadPayEmployees(admin)).map(e => [e.id, e]))
    const cur = new Map(pr.rows.map(r => [`${r.employee_id}|${r.pay_month.slice(0, 7)}`, r]))
    let added = 0, replaced = 0, same = 0, conflict = 0
    const errors: string[] = []
    for (const it of items) {
      const e = it.employee_id ? empOk.get(it.employee_id) : null
      if (!e || !isYm(it.month)) { errors.push(`${it.month ?? '?'}: 직원 또는 달을 알 수 없음`); continue }
      if (e.hire_date && ymEnd(it.month) < e.hire_date) { errors.push(`${e.name} ${it.month}: 입사 전 달`); continue }
      const f = payrollFields(it.fields)
      if ('error' in f) { errors.push(`${e.name} ${it.month}: ${f.error}`); continue }
      const full: PayrollFields = { ...Object.fromEntries(FIELD_KEYS.map(k => [k, 0])), on_leave: false, ...f }
      const old = cur.get(`${e.id}|${it.month}`)
      if (old) {
        const cmp: PayrollFields = Object.fromEntries(FIELD_KEYS.map(k => [k, full[k] ?? 0])) as PayrollFields
        cmp.on_leave = full.on_leave
        if (sameFields(old as unknown as Record<string, unknown>, cmp)) { same++; continue }
        if (!it.replace) { conflict++; continue }
        const before = Object.fromEntries([...FIELD_KEYS, 'on_leave', 'paid_on', 'memo'].map(k => [k, (old as unknown as Record<string, unknown>)[k]]))
        const { error } = await admin.from('payroll_months').update({ ...full, source, updated_by: me.employeeId, updated_at: now }).eq('id', old.id)
        if (error) { errors.push(error.message); continue }
        await logPayroll(admin, old.id, 'update', before, full, me.employeeId, source)
        replaced++
        continue
      }
      const { data: ins, error } = await admin.from('payroll_months').insert({ employee_id: e.id, pay_month: `${it.month}-01`, ...full, source, created_by: me.employeeId, updated_by: me.employeeId }).select('id').single()
      if (error) { if (isMissing214(error.message)) return fail(error.message); errors.push(`${e.name} ${it.month}: ${error.message}`); continue }
      await logPayroll(admin, String(ins.id), 'create', null, full, me.employeeId, source)
      added++
    }
    return NextResponse.json({ ok: true, added, replaced, same, conflict, errors: errors.slice(0, 20), errorCount: errors.length })
  }

  if (action === 'cancel_payroll') {
    const id = String(body.id ?? '')
    const note = text(body.note)
    if (!note) return NextResponse.json({ error: '지우는 사유를 입력하세요.' }, { status: 400 })
    const { data: cur, error: cErr } = await admin.from('payroll_months').select(PAYROLL_COLS).eq('id', id).eq('status', 'active').maybeSingle()
    if (cErr) return fail(cErr.message)
    if (!cur) return NextResponse.json({ error: '이미 지웠거나 없는 줄입니다. 새로고침하세요.' }, { status: 409 })
    const { error } = await admin.from('payroll_months').update({ status: 'canceled', canceled_by: me.employeeId, canceled_at: now, cancel_note: note }).eq('id', id)
    if (error) return fail(error.message)
    await logPayroll(admin, id, 'cancel', cur, null, me.employeeId, 'manual', note)
    return NextResponse.json({ ok: true })
  }

  // ── 214 납입 내역 ────────────────────────────────
  if (action === 'add_payment') {
    const employeeId = String(body.employee_id ?? '')
    const year = Number(body.year)
    const amount = money(body.amount)
    if (!employeeId || !Number.isInteger(year) || year < 2000 || year > 2100) return NextResponse.json({ error: '직원과 귀속 연도가 필요합니다.' }, { status: 400 })
    if (!isDate(body.paid_on)) return NextResponse.json({ error: '납입일을 입력하세요.' }, { status: 400 })
    if (amount == null || Number.isNaN(amount) || amount === 0) return NextResponse.json({ error: '금액을 입력하세요(정정 · 환급은 마이너스).' }, { status: 400 })
    const { error } = await admin.from('dc_payments').insert({ employee_id: employeeId, year, paid_on: body.paid_on, amount, institution: text(body.institution), memo: text(body.memo), source: 'manual', created_by: me.employeeId })
    if (error) return fail(error.message)
    return NextResponse.json({ ok: true })
  }

  if (action === 'add_payments_tx') {
    const txId = String(body.transaction_id ?? '')
    const items = Array.isArray(body.items) ? (body.items as { employee_id?: string; year?: unknown; amount?: unknown }[]) : []
    if (!txId || !items.length) return NextResponse.json({ error: '출금과 직원별 금액을 고르세요.' }, { status: 400 })
    const { data: tx, error: tErr } = await admin.from('transactions').select('id, tx_date, amount_out').eq('id', txId).maybeSingle()
    if (tErr) return fail(tErr.message)
    if (!tx || !(Number(tx.amount_out) > 0)) return NextResponse.json({ error: '통장 출금을 찾을 수 없습니다.' }, { status: 404 })
    const { data: usedRows, error: uErr } = await admin.from('dc_payments').select('amount').eq('transaction_id', txId).eq('status', 'active')
    if (uErr) return fail(uErr.message)
    const remain = Number(tx.amount_out) - (usedRows ?? []).reduce((s, r) => s + Number(r.amount), 0)
    const rows: Record<string, unknown>[] = []
    for (const it of items) {
      const year = Number(it.year); const amount = money(it.amount)
      if (!it.employee_id || !Number.isInteger(year)) return NextResponse.json({ error: '직원 · 귀속 연도를 확인하세요.' }, { status: 400 })
      if (amount == null || Number.isNaN(amount) || amount <= 0) continue
      rows.push({ employee_id: it.employee_id, year, paid_on: isDate(body.paid_on) ? body.paid_on : tx.tx_date, amount, institution: text(body.institution), memo: text(body.memo), transaction_id: txId, source: 'bank', created_by: me.employeeId })
    }
    const sum = rows.reduce((s, r) => s + Number(r.amount), 0)
    if (!rows.length) return NextResponse.json({ error: '금액을 넣은 직원이 없습니다.' }, { status: 400 })
    if (sum > remain) return NextResponse.json({ error: `직원별 합계 ${sum.toLocaleString('ko-KR')}원이 출금의 남은 금액 ${remain.toLocaleString('ko-KR')}원보다 큽니다.` }, { status: 400 })
    const { error } = await admin.from('dc_payments').insert(rows)
    if (error) return fail(error.message)
    const suggested = await suggestRetirementAccount(admin, txId)
    return NextResponse.json({ ok: true, inserted: rows.length, remainAfter: remain - sum, suggested })
  }

  if (action === 'cancel_payment') {
    const id = String(body.id ?? '')
    const note = text(body.note)
    if (!note) return NextResponse.json({ error: '지우는 사유를 입력하세요.' }, { status: 400 })
    const { data, error } = await admin.from('dc_payments').update({ status: 'canceled', canceled_by: me.employeeId, canceled_at: now, cancel_note: note }).eq('id', id).eq('status', 'active').select('id')
    if (error) return fail(error.message)
    if (!data?.length) return NextResponse.json({ error: '이미 지웠거나 없는 줄입니다. 새로고침하세요.' }, { status: 409 })
    return NextResponse.json({ ok: true })
  }

  return NextResponse.json({ error: '알 수 없는 요청입니다.' }, { status: 400 })
}
