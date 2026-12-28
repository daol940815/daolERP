import { NextRequest, NextResponse } from 'next/server'
import { createAdminClient } from '@/lib/supabase-server'
import { getCurrentUser, loginIdToEmail } from '@/lib/user-role'
import { kstToday } from '@/lib/attendance'
import { decryptPayment, encryptPayment, encryptionReady } from '@/lib/payment-crypto'
import {
  ageOn, makeTempPassword, maskAccount, maskRrn, payslipFrom, normalizePolicy,
  type ApplicantStatus, type SettleChoices,
} from '@/lib/parttime'
import {
  MIGRATION_HINT_211, accessOf, adjustDay, buildWorkRows, changedSince, computeFor, confirmDays, digitsOf, isMissing211,
  loadHolidays, loadPolicy, loadSettlements, loadTerms, loadWork, namesOf, purgeExpiredApplicants, summarizeWork, unconfirmDay,
  type TermRow,
} from '@/lib/parttime-server'

export const dynamic = 'force-dynamic'

// 아르바이트 관리 (211, docs/hr-track.md '아르바이트 관리') — 인사 · 총무 화면 /hr/parttime 의 API.
// GET ?view=
//   recruit  &season=      시즌 목록 · 지원자(마지막 면접 · 이전 근무) · 직원 목록(면접관 · 담당 고르기)
//   workers  &season=      근무 조건 목록 + 근무 요약(예상 급여는 급여 열람자만)
//   work     &term=        날짜별 원본 + 인정 시간 · 확인
//   settle   &term=&last=&pension=&health=&ins=   정산서 계산(작성 중) + 확정한 판 · 명세서 (급여 열람자만)
//   policy                 설정값
//   payinfo  &employee=    계좌 · 주민번호(가려진 번호)
// POST action= (인사 · 총무 수정 — 정산 · 지급은 급여 열람도 필요)
//   season_save · applicant_save · applicant_status · interview_save · create_account · reopen_account
//   term_update · term_cancel · confirm_days · adjust_day · unconfirm_day
//   confirm_settlement · record_payment · mark_sent · policy_save · payinfo_save · payinfo_view
// 미들웨어: /api/hr/parttime = 인사 · 총무(GET 조회 · 그 외 수정). 담당 직원의 근무 확인은 /api/me/parttime.

const DATE = /^\d{4}-\d{2}-\d{2}$/
const HHMM = /^([01]\d|2[0-3]):[0-5]\d$/
const LOGIN_ID_RE = /^[a-z0-9][a-z0-9._-]{2,29}$/
const fail = (error: string, status = 400) => NextResponse.json({ error }, { status })
const dbFail = (msg: string) => fail(isMissing211(msg) ? MIGRATION_HINT_211 : msg, 500)
const str = (v: unknown) => (typeof v === 'string' ? v.trim() : '')
const strOrNull = (v: unknown) => str(v) || null
const SCORES = ['high', 'mid', 'low']

export async function GET(req: NextRequest) {
  const me = await getCurrentUser()
  if (!me) return fail('로그인이 필요합니다.', 401)
  const acc = accessOf(me)
  if (!acc.hrView) return fail('인사 · 총무 조회 권한이 필요합니다. 권한은 마스터 계정(계정 관리)에 요청하세요.', 403)
  const admin = createAdminClient()
  const sp = req.nextUrl.searchParams
  const view = sp.get('view') ?? 'recruit'

  if (view === 'policy') {
    const { policy, error } = await loadPolicy(admin)
    if (error) return dbFail(error)
    return NextResponse.json({ policy, canEdit: acc.hrEdit, encryptionReady: encryptionReady() })
  }

  if (view === 'recruit') {
    await purgeExpiredApplicants(admin).catch(() => 0)
    const { data: seasons, error } = await admin.from('parttime_seasons').select('*').order('start_date', { ascending: false })
    if (error) return dbFail(error.message)
    const seasonId = sp.get('season') || (seasons?.[0]?.id as string | undefined) || null
    const [apps, emps, policyR] = await Promise.all([
      seasonId ? admin.from('parttime_applicants').select('*').eq('season_id', seasonId).order('created_at') : Promise.resolve({ data: [], error: null }),
      admin.from('employees').select('id, name, position, team, phone, login_id, employment_type, is_active').order('name'),
      loadPolicy(admin),
    ])
    if (apps.error) return dbFail(apps.error.message)
    const applicants = (apps.data ?? []) as Record<string, unknown>[]
    const ids = applicants.map(a => a.id as string)
    const { data: ivs } = ids.length
      ? await admin.from('parttime_interviews').select('*').in('applicant_id', ids).order('created_at', { ascending: false })
      : { data: [] }
    const lastIv = new Map<string, Record<string, unknown>>()
    for (const iv of (ivs ?? []) as Record<string, unknown>[]) if (!lastIv.has(iv.applicant_id as string)) lastIv.set(iv.applicant_id as string, iv)
    // 이전 근무 — 연락처 숫자가 같은 아르바이트 직원
    const allEmps = (emps.data ?? []) as { id: string; name: string; position: string | null; team: string | null; phone: string | null; login_id: string | null; employment_type: string | null; is_active: boolean | null }[]
    const ptByPhone = new Map<string, typeof allEmps[number]>()
    for (const e of allEmps) if (e.employment_type === 'parttime' && digitsOf(e.phone).length >= 8) ptByPhone.set(digitsOf(e.phone), e)
    const ptIds = Array.from(ptByPhone.values()).map(e => e.id)
    const { terms: prevTerms } = ptIds.length ? await loadTerms(admin, {}) : { terms: [] as TermRow[] }
    const today = kstToday()
    const rows = applicants.map(a => {
      const prev = ptByPhone.get(digitsOf(a.phone as string | null)) ?? null
      const pts = prev ? prevTerms.filter(t => t.employee_id === prev.id) : []
      return {
        ...a,
        age: ageOn(a.birth_date as string | null, today),
        interview: lastIv.get(a.id as string) ?? null,
        prev: prev ? { employee_id: prev.id, name: prev.name, login_id: prev.login_id, seasons: pts.map(t => t.season_name ?? `${t.start_date}~`).filter(Boolean) } : null,
        account: a.employee_id ? allEmps.find(e => e.id === a.employee_id)?.login_id ?? null : null,
      }
    })
    const { data: termsOfSeason } = seasonId ? await admin.from('parttime_terms').select('id, applicant_id, employee_id').eq('season_id', seasonId).is('canceled_at', null) : { data: [] }
    return NextResponse.json({
      seasons: seasons ?? [], seasonId, applicants: rows,
      hiredCount: (termsOfSeason ?? []).length,
      staff: allEmps.filter(e => e.is_active !== false && e.employment_type !== 'parttime').map(e => ({ id: e.id, name: e.name, position: e.position, team: e.team })),
      usedLoginIds: allEmps.map(e => e.login_id).filter(Boolean),
      policy: policyR.policy, canEdit: acc.hrEdit, encryptionReady: encryptionReady(),
    })
  }

  if (view === 'workers') {
    const seasonId = sp.get('season') || null
    const { terms, error } = await loadTerms(admin, { seasonId })
    if (error) return dbFail(error)
    const [{ policy }, work, settlements] = await Promise.all([loadPolicy(admin), loadWork(admin, terms), loadSettlements(admin, terms.map(t => t.id))])
    const from = terms.reduce((m, t) => (!m || t.start_date < m ? t.start_date : m), '')
    const to = terms.reduce((m, t) => (!m || t.end_date > m ? t.end_date : m), '')
    const holidays = terms.length ? await loadHolidays(admin, from, to) : {}
    const names = new Map<string, string>()
    const { data: atts } = terms.length
      ? await admin.from('attachments').select('owner_id').eq('owner_type', 'parttime_term').in('owner_id', terms.map(t => t.id)).is('deleted_at', null)
      : { data: [] }
    const docCount = new Map<string, number>()
    for (const a of (atts ?? []) as { owner_id: string }[]) docCount.set(a.owner_id, (docCount.get(a.owner_id) ?? 0) + 1)
    const today = kstToday()
    const rows = terms.map(t => {
      const w = work.get(t.id) ?? { records: [], days: [] }
      const wr = buildWorkRows(t, w.records, w.days, names, holidays)
      const sum = summarizeWork(t, wr, w.days, policy, holidays)
      const st = settlements.find(s => s.term_id === t.id && s.status === 'confirmed') ?? null
      return {
        term: t, ...sum, estimate: acc.salary ? sum.estimate : null,
        docs: docCount.get(t.id) ?? 0,
        state: t.start_date > today ? 'upcoming' : t.end_date < today ? 'ended' : 'working',
        settlement: st ? { id: st.id, version: st.version, net: acc.salary ? st.net : null, paid_on: st.paid_on, sent_at: st.sent_at } : null,
      }
    })
    const [{ data: seasons }, { data: staff }] = await Promise.all([
      admin.from('parttime_seasons').select('id, name, start_date, end_date').order('start_date', { ascending: false }),
      admin.from('employees').select('id, name, position, team, employment_type, is_active').order('name'),
    ])
    return NextResponse.json({
      rows, seasons: seasons ?? [], salary: acc.salary, canEdit: acc.hrEdit, minWage: policy.min_wage,
      staff: ((staff ?? []) as { id: string; name: string; position: string | null; team: string | null; employment_type: string | null; is_active: boolean | null }[])
        .filter(e => e.is_active !== false && e.employment_type !== 'parttime').map(e => ({ id: e.id, name: e.name, position: e.position, team: e.team })),
    })
  }

  if (view === 'work') {
    const termId = sp.get('term')
    if (!termId) return fail('term 이 필요합니다.')
    const { terms, error } = await loadTerms(admin, { termIds: [termId] })
    if (error) return dbFail(error)
    const t = terms[0]
    if (!t) return fail('근무 조건을 찾을 수 없습니다.', 404)
    const [work, holidays] = await Promise.all([loadWork(admin, [t]), loadHolidays(admin, t.start_date, t.end_date)])
    const w = work.get(t.id) ?? { records: [], days: [] }
    const names = await namesOf(admin, w.days.map(d => d.confirmed_by))
    return NextResponse.json({ term: t, rows: buildWorkRows(t, w.records, w.days, names, holidays), holidays, canConfirm: acc.hrEdit })
  }

  if (view === 'settle') {
    if (!acc.salary) return fail('정산 금액은 급여 정보 열람 권한 + 인사 · 총무 권한이 있어야 봅니다. 권한은 마스터 계정에 요청하세요.', 403)
    const termId = sp.get('term')
    if (!termId) return fail('term 이 필요합니다.')
    const { terms, error } = await loadTerms(admin, { termIds: [termId] })
    if (error) return dbFail(error)
    const t = terms[0]
    if (!t) return fail('근무 조건을 찾을 수 없습니다.', 404)
    const choices = choicesFrom(Object.fromEntries(sp.entries()))
    const { settlement } = await computeFor(admin, t, choices)
    const rows = await loadSettlements(admin, [t.id])
    const names = await namesOf(admin, rows.map(r => r.confirmed_by))
    const confirmed = rows.find(r => r.status === 'confirmed') ?? null
    return NextResponse.json({
      term: t, settlement,
      draftPayslip: payslipFrom(settlement, { name: t.employee.name, loginId: t.employee.login_id, draft: true }),
      versions: rows.map(r => ({
        id: r.id, version: r.version, status: r.status, gross: r.gross, deduction_total: r.deduction_total, net: r.net,
        confirmed_at: r.confirmed_at, confirmed_by_name: r.confirmed_by ? names.get(r.confirmed_by) ?? null : null,
        paid_on: r.paid_on, paid_amount: r.paid_amount, paid_memo: r.paid_memo, sent_at: r.sent_at,
        payslip: payslipFrom(r.detail, { name: t.employee.name, loginId: t.employee.login_id, paidOn: r.paid_on, version: r.version }),
      })),
      changedSinceConfirm: confirmed ? changedSince(confirmed.detail, settlement) : false,
      phone: t.employee.phone, canEdit: acc.hrEdit,
    })
  }

  if (view === 'payinfo') {
    const employeeId = sp.get('employee')
    if (!employeeId) return fail('employee 가 필요합니다.')
    const { data, error } = await admin.from('parttime_pay_info').select('employee_id, bank_name, account_masked, account_holder, rrn_masked, updated_at').eq('employee_id', employeeId).maybeSingle()
    if (error) return dbFail(error.message)
    return NextResponse.json({ info: data ?? null, canView: acc.hrEdit, encryptionReady: encryptionReady() })
  }

  return fail('알 수 없는 view 입니다.')
}

function choicesFrom(o: Record<string, unknown>): SettleChoices {
  const last = o.last === 'pay' || o.last === 'skip' ? o.last : undefined
  const n = (v: unknown) => (v === undefined || v === null || v === '' ? null : Math.max(0, Math.round(Number(v) || 0)))
  return { lastWeekHoliday: last, pension: n(o.pension), health: n(o.health), insuranceChecked: o.ins === '1' || o.ins === true }
}

function termFields(b: Record<string, unknown>, policyMin: number): { fields?: Record<string, unknown>; error?: string } {
  const start = str(b.start_date), end = str(b.end_date)
  if (!DATE.test(start) || !DATE.test(end)) return { error: '근무 기간(시작 · 종료일)을 입력하세요.' }
  if (end < start) return { error: '종료일이 시작일보다 빠릅니다.' }
  const rate = Math.round(Number(b.hourly_rate))
  if (!Number.isFinite(rate) || rate <= 0) return { error: '시급을 입력하세요.' }
  if (rate < policyMin) return { error: `시급이 최저임금(${policyMin.toLocaleString('ko-KR')}원)보다 낮습니다. 설정 탭의 최저임금을 확인하세요.` }
  const ws = str(b.work_start) || '09:00', we = str(b.work_end) || '18:00'
  if (!HHMM.test(ws) || !HHMM.test(we) || we <= ws) return { error: '근무 시간을 HH:MM 으로 입력하세요(종료가 시작보다 늦어야 함).' }
  const bs = str(b.break_start), be = str(b.break_end)
  if ((bs && !HHMM.test(bs)) || (be && !HHMM.test(be)) || (bs && be && be <= bs)) return { error: '휴게 시간을 확인하세요.' }
  const days = Array.isArray(b.work_days) ? (b.work_days as unknown[]).map(Number).filter(d => d >= 0 && d <= 6) : [1, 2, 3, 4, 5]
  if (!days.length) return { error: '근무 요일을 하나 이상 고르세요.' }
  return {
    fields: {
      start_date: start, end_date: end, hourly_rate: rate, work_start: ws, work_end: we,
      break_start: bs || null, break_end: be || null, work_days: Array.from(new Set(days)).sort(),
      supervisor_id: strOrNull(b.supervisor_id), duties: strOrNull(b.duties),
    },
  }
}

async function savePayInfo(admin: ReturnType<typeof createAdminClient>, employeeId: string, meId: string | null, b: Record<string, unknown>): Promise<string | null> {
  const bank = str(b.bank_name), account = str(b.account), holder = str(b.account_holder), rrn = str(b.rrn)
  if (!bank && !account && !rrn && !holder) return null
  if ((account || rrn) && !encryptionReady()) return '암호화 키(PAYMENT_ENC_KEY)가 없어 계좌 · 주민번호를 저장할 수 없습니다.'
  if (rrn && digitsOf(rrn).length !== 13) return '주민등록번호 13자리를 확인하세요.'
  const fields: Record<string, unknown> = { employee_id: employeeId, updated_by: meId, updated_at: new Date().toISOString() }
  if (bank) fields.bank_name = bank
  if (holder) fields.account_holder = holder
  if (account) { fields.account_enc = encryptPayment(account); fields.account_masked = maskAccount(account) }
  if (rrn) { const d = digitsOf(rrn); const f = `${d.slice(0, 6)}-${d.slice(6)}`; fields.rrn_enc = encryptPayment(f); fields.rrn_masked = maskRrn(f) }
  const { error } = await admin.from('parttime_pay_info').upsert(fields, { onConflict: 'employee_id' })
  return error?.message ?? null
}

export async function POST(req: NextRequest) {
  const me = await getCurrentUser()
  if (!me) return fail('로그인이 필요합니다.', 401)
  const acc = accessOf(me)
  if (!acc.hrEdit) return fail('인사 · 총무 수정 권한이 필요합니다. 권한은 마스터 계정(계정 관리)에 요청하세요.', 403)
  const admin = createAdminClient()
  const b = await req.json().catch(() => ({})) as Record<string, unknown>
  const action = str(b.action)
  const now = new Date().toISOString()

  // ── 모집 · 면접 ──
  if (action === 'season_save') {
    const name = str(b.name)
    if (!name) return fail('시즌 이름을 입력하세요.')
    const start = str(b.start_date), end = str(b.end_date)
    if (!DATE.test(start) || !DATE.test(end) || end < start) return fail('시즌 기간을 확인하세요.')
    const rate = Math.round(Number(b.hourly_rate))
    const { policy } = await loadPolicy(admin)
    if (!Number.isFinite(rate) || rate < policy.min_wage) return fail(`기본 시급은 최저임금(${policy.min_wage.toLocaleString('ko-KR')}원) 이상이어야 합니다.`)
    const ws = str(b.work_start) || '09:00', we = str(b.work_end) || '18:00'
    if (!HHMM.test(ws) || !HHMM.test(we) || we <= ws) return fail('근무 시간을 확인하세요.')
    const fields = {
      name, start_date: start, end_date: end, hourly_rate: rate, work_start: ws, work_end: we,
      headcount: Math.max(0, Math.round(Number(b.headcount) || 0)), duties: strOrNull(b.duties),
      supervisor_id: strOrNull(b.supervisor_id), memo: strOrNull(b.memo), closed: b.closed === true, updated_at: now,
    }
    const id = str(b.id)
    const r = id
      ? await admin.from('parttime_seasons').update(fields).eq('id', id).select('id').single()
      : await admin.from('parttime_seasons').insert({ ...fields, created_by: me.employeeId }).select('id').single()
    if (r.error) return dbFail(r.error.message)
    return NextResponse.json({ ok: true, id: r.data.id })
  }

  if (action === 'applicant_save') {
    const name = str(b.name)
    if (!name) return fail('이름을 입력하세요.')
    const birth = str(b.birth_date)
    if (birth && !DATE.test(birth)) return fail('생년월일은 YYYY-MM-DD 로 입력하세요.')
    const fields: Record<string, unknown> = {
      name, phone: strOrNull(b.phone), birth_date: birth || null, source: strOrNull(b.source), wish: strOrNull(b.wish), memo: strOrNull(b.memo), updated_at: now,
    }
    const id = str(b.id)
    if (id) {
      const { data: cur } = await admin.from('parttime_applicants').select('purged_at').eq('id', id).maybeSingle()
      if (cur?.purged_at) return fail('보관 기간이 지나 개인정보를 지운 지원자입니다.')
      if (b.consent === true) fields.consent_at = now
      const { error } = await admin.from('parttime_applicants').update(fields).eq('id', id)
      if (error) return dbFail(error.message)
      return NextResponse.json({ ok: true, id })
    }
    const seasonId = str(b.season_id)
    if (!seasonId) return fail('시즌을 먼저 고르세요.')
    if (b.consent !== true) return fail('개인정보 수집 · 3년 보관 안내에 지원자가 동의했는지 확인해 주세요.')
    const { policy } = await loadPolicy(admin)
    const keep = new Date(`${kstToday()}T00:00:00Z`); keep.setUTCFullYear(keep.getUTCFullYear() + policy.applicant_keep_years)
    const { data, error } = await admin.from('parttime_applicants').insert({
      ...fields, season_id: seasonId, status: 'new', consent_at: now, purge_after: keep.toISOString().slice(0, 10), created_by: me.employeeId,
    }).select('id').single()
    if (error) return dbFail(error.message)
    return NextResponse.json({ ok: true, id: data.id })
  }

  if (action === 'applicant_status') {
    const id = str(b.id), status = str(b.status) as ApplicantStatus
    if (!id || !['new', 'scheduled', 'pass', 'fail', 'hold', 'withdrawn', 'no_contact'].includes(status)) return fail('지원자와 결과를 확인하세요.')
    const { data: cur } = await admin.from('parttime_applicants').select('employee_id').eq('id', id).maybeSingle()
    if (cur?.employee_id && status !== 'pass') return fail('계정을 만든 지원자는 결과를 바꿀 수 없습니다. 근무자 탭에서 근무 조건을 취소하세요.')
    const { error } = await admin.from('parttime_applicants').update({ status, updated_at: now }).eq('id', id)
    if (error) return dbFail(error.message)
    return NextResponse.json({ ok: true })
  }

  if (action === 'interview_save') {
    const applicantId = str(b.applicant_id)
    if (!applicantId) return fail('지원자가 필요합니다.')
    const at = str(b.interview_at)
    const fields: Record<string, unknown> = {
      applicant_id: applicantId,
      interview_at: at ? new Date(at.length === 16 ? `${at}:00+09:00` : at).toISOString() : null,
      interviewer_ids: Array.isArray(b.interviewer_ids) ? (b.interviewer_ids as unknown[]).map(String) : [],
      availability: ['all', 'partial', 'none'].includes(str(b.availability)) ? str(b.availability) : null,
      unavailable_note: strOrNull(b.unavailable_note),
      score_experience: SCORES.includes(str(b.score_experience)) ? str(b.score_experience) : null,
      score_computer: SCORES.includes(str(b.score_computer)) ? str(b.score_computer) : null,
      score_attitude: SCORES.includes(str(b.score_attitude)) ? str(b.score_attitude) : null,
      memo: strOrNull(b.memo), updated_at: now,
    }
    const id = str(b.id)
    const r = id
      ? await admin.from('parttime_interviews').update(fields).eq('id', id)
      : await admin.from('parttime_interviews').insert({ ...fields, created_by: me.employeeId })
    if (r.error) return dbFail(r.error.message)
    // 결과를 고르면 지원자 상태로, 결과 없이 일시만 있으면 '면접 예정'
    const result = str(b.result) as ApplicantStatus
    const { data: cur } = await admin.from('parttime_applicants').select('status, employee_id').eq('id', applicantId).maybeSingle()
    if (cur && !cur.employee_id) {
      const next = ['pass', 'fail', 'hold', 'withdrawn', 'no_contact'].includes(result) ? result : (cur.status === 'new' && fields.interview_at ? 'scheduled' : null)
      if (next && next !== cur.status) await admin.from('parttime_applicants').update({ status: next, updated_at: now }).eq('id', applicantId)
    }
    return NextResponse.json({ ok: true })
  }

  // ── 합격 → 계정 만들기 / 다시 열기 ──
  if (action === 'create_account' || action === 'reopen_account') {
    const applicantId = str(b.applicant_id)
    const { data: app, error: aErr } = await admin.from('parttime_applicants').select('*').eq('id', applicantId).maybeSingle()
    if (aErr) return dbFail(aErr.message)
    if (!app) return fail('지원자를 찾을 수 없습니다.', 404)
    if (app.status !== 'pass') return fail('합격한 지원자만 계정을 만들 수 있습니다.')
    if (app.employee_id) return fail('이미 계정을 만든 지원자입니다.')
    const { policy } = await loadPolicy(admin)
    const tf = termFields(b, policy.min_wage)
    if (tf.error) return fail(tf.error)
    const age = ageOn(app.birth_date as string | null, kstToday())
    if (age !== null && age < 18 && b.minor_docs !== true) return fail('만 18세 미만입니다. 친권자 동의서 · 가족관계증명서를 받았는지 확인해 주세요.')
    const password = makeTempPassword()
    let employeeId: string

    if (action === 'create_account') {
      const loginId = str(b.login_id).toLowerCase()
      if (!LOGIN_ID_RE.test(loginId)) return fail('로그인 ID는 3~30자의 영문 소문자 · 숫자 · ._- 만 가능합니다.')
      const { data: dup } = await admin.from('employees').select('id').eq('login_id', loginId).maybeSingle()
      if (dup) return fail('이미 쓰는 로그인 ID입니다.')
      const { data: created, error: cErr } = await admin.auth.admin.createUser({ email: loginIdToEmail(loginId), password, email_confirm: true })
      if (cErr || !created?.user) return fail(`계정 생성 실패: ${/already|exists|registered/i.test(cErr?.message ?? '') ? '이미 같은 ID의 인증 계정이 있습니다.' : cErr?.message ?? ''}`)
      const fields: Record<string, unknown> = {
        name: app.name, phone: app.phone, role: 'sales', login_id: loginId, auth_user_id: created.user.id, is_active: true,
        employment_type: 'parttime', work_start: tf.fields!.start_date, work_end: tf.fields!.end_date,
        permissions: policy.default_permissions, is_master: false,
      }
      const ins = await admin.from('employees').insert(fields).select('id').single()
      if (ins.error) {
        await admin.auth.admin.deleteUser(created.user.id).catch(() => null)
        return dbFail(ins.error.message)
      }
      employeeId = ins.data.id as string
      if (app.birth_date) await admin.from('employees').update({ birth_date: app.birth_date }).eq('id', employeeId)   // 203 미적용이면 조용히 실패
    } else {
      employeeId = str(b.employee_id)
      const { data: emp } = await admin.from('employees').select('id, login_id, auth_user_id, employment_type').eq('id', employeeId).maybeSingle()
      if (!emp || emp.employment_type !== 'parttime') return fail('다시 열 아르바이트 계정을 찾을 수 없습니다.')
      if (emp.auth_user_id) {
        const { error } = await admin.auth.admin.updateUserById(emp.auth_user_id as string, { password })
        if (error) return fail(`비밀번호 재설정 실패: ${error.message}`)
      } else if (emp.login_id) {
        const { data: created, error } = await admin.auth.admin.createUser({ email: loginIdToEmail(emp.login_id as string), password, email_confirm: true })
        if (error || !created?.user) return fail(`계정 발급 실패: ${error?.message ?? ''}`)
        await admin.from('employees').update({ auth_user_id: created.user.id }).eq('id', employeeId)
      } else return fail('로그인 ID가 없는 직원입니다. 계정 관리에서 ID를 먼저 넣으세요.')
      const { error } = await admin.from('employees').update({
        is_active: true, work_start: tf.fields!.start_date, work_end: tf.fields!.end_date, phone: app.phone ?? undefined,
      }).eq('id', employeeId)
      if (error) return dbFail(error.message)
    }

    const term = await admin.from('parttime_terms').insert({
      ...tf.fields, employee_id: employeeId, season_id: app.season_id, applicant_id: app.id, created_by: me.employeeId,
    }).select('id').single()
    if (term.error) return dbFail(term.error.message)
    await admin.from('parttime_applicants').update({ employee_id: employeeId, updated_at: now }).eq('id', app.id)
    const payErr = await savePayInfo(admin, employeeId, me.employeeId, b)
    const { data: emp } = await admin.from('employees').select('login_id').eq('id', employeeId).single()
    return NextResponse.json({ ok: true, employee_id: employeeId, term_id: term.data.id, login_id: emp?.login_id ?? null, password, payInfoError: payErr })
  }

  if (action === 'term_update') {
    const termId = str(b.term_id)
    const { terms } = await loadTerms(admin, { termIds: [termId] })
    const t = terms[0]
    if (!t) return fail('근무 조건을 찾을 수 없습니다.', 404)
    const { policy } = await loadPolicy(admin)
    const tf = termFields(b, policy.min_wage)
    if (tf.error) return fail(tf.error)
    const { error } = await admin.from('parttime_terms').update({ ...tf.fields, updated_at: now }).eq('id', termId)
    if (error) return dbFail(error.message)
    // 가장 최근 근무 조건이면 계정의 근무 기간(로그인 차단 기준)도 맞춘다
    const { terms: all } = await loadTerms(admin, { employeeId: t.employee_id })
    if (all[0]?.id === termId) await admin.from('employees').update({ work_start: tf.fields!.start_date, work_end: tf.fields!.end_date }).eq('id', t.employee_id)
    return NextResponse.json({ ok: true })
  }

  if (action === 'term_cancel') {
    const termId = str(b.term_id)
    const { count } = await admin.from('parttime_settlements').select('id', { count: 'exact', head: true }).eq('term_id', termId)
    if ((count ?? 0) > 0) return fail('확정한 정산서가 있는 근무 조건은 취소할 수 없습니다.')
    const { data: t } = await admin.from('parttime_terms').select('employee_id, applicant_id').eq('id', termId).maybeSingle()
    if (!t) return fail('근무 조건을 찾을 수 없습니다.', 404)
    const { error } = await admin.from('parttime_terms').update({ canceled_at: now, updated_at: now }).eq('id', termId)
    if (error) return dbFail(error.message)
    await admin.from('parttime_work_days').delete().eq('term_id', termId)
    // 다른 근무 조건이 없으면 계정의 근무 종료일을 어제로 — 로그인 차단
    const { terms: rest } = await loadTerms(admin, { employeeId: t.employee_id as string })
    if (!rest.length) {
      const y = new Date(Date.now() + 9 * 3600e3 - 86400e3).toISOString().slice(0, 10)
      await admin.from('employees').update({ work_end: y }).eq('id', t.employee_id)
    }
    return NextResponse.json({ ok: true })
  }

  // ── 근무 확인 ──
  if (action === 'confirm_days' || action === 'adjust_day' || action === 'unconfirm_day') {
    const { terms } = await loadTerms(admin, { termIds: [str(b.term_id)] })
    const t = terms[0]
    if (!t) return fail('근무 조건을 찾을 수 없습니다.', 404)
    if (action === 'confirm_days') {
      const items = Array.isArray(b.items) ? (b.items as { date?: string; approve_overtime?: boolean }[])
        .filter(i => DATE.test(String(i.date ?? ''))).map(i => ({ date: String(i.date), approveOvertime: i.approve_overtime === true })) : []
      const r = await confirmDays(admin, me, t, items)
      if (r.error) return dbFail(r.error)
      return NextResponse.json({ ok: true, done: r.done, skipped: r.skipped })
    }
    if (action === 'adjust_day') {
      const err = await adjustDay(admin, me, t, {
        date: str(b.date), regular: Number(b.regular_min), overtime: Number(b.overtime_min), night: Number(b.night_min ?? 0), note: str(b.note),
      })
      if (err) return fail(err)
      return NextResponse.json({ ok: true })
    }
    const err = await unconfirmDay(admin, t, str(b.date))
    if (err) return dbFail(err)
    return NextResponse.json({ ok: true })
  }

  // ── 정산 · 지급 (급여 열람 필요) ──
  if (['confirm_settlement', 'record_payment', 'mark_sent'].includes(action) && !acc.salary) {
    return fail('정산 · 지급은 급여 정보 열람 권한이 있어야 합니다. 권한은 마스터 계정에 요청하세요.', 403)
  }
  if (action === 'confirm_settlement') {
    const { terms } = await loadTerms(admin, { termIds: [str(b.term_id)] })
    const t = terms[0]
    if (!t) return fail('근무 조건을 찾을 수 없습니다.', 404)
    if (t.end_date > kstToday()) return fail('근무 종료일 이후에 정산을 확정할 수 있습니다. 근무 기간을 먼저 고치세요.')
    const choices = choicesFrom((b.choices ?? {}) as Record<string, unknown>)
    const { settlement } = await computeFor(admin, t, choices)
    if (settlement.blockers.length) return fail(`확정 전에 남은 것: ${settlement.blockers.join(' / ')}`)
    const rows = await loadSettlements(admin, [t.id])
    const version = (rows[0]?.version ?? 0) + 1
    if (rows.some(r => r.status === 'confirmed')) {
      const { error } = await admin.from('parttime_settlements').update({ status: 'superseded' }).eq('term_id', t.id).eq('status', 'confirmed')
      if (error) return dbFail(error.message)
    }
    const { data, error } = await admin.from('parttime_settlements').insert({
      term_id: t.id, employee_id: t.employee_id, version, period_start: t.start_date, period_end: t.end_date,
      detail: settlement, gross: settlement.gross, deduction_total: settlement.deductionTotal, net: settlement.net,
      status: 'confirmed', confirmed_by: me.employeeId, confirmed_at: now,
    }).select('id').single()
    if (error) return dbFail(error.message)
    return NextResponse.json({ ok: true, id: data.id, version })
  }

  if (action === 'record_payment') {
    const id = str(b.settlement_id), paidOn = str(b.paid_on)
    if (!id || !DATE.test(paidOn)) return fail('지급일을 입력하세요.')
    const amount = Math.round(Number(b.paid_amount))
    if (!Number.isFinite(amount) || amount < 0) return fail('지급 금액을 확인하세요.')
    const { error } = await admin.from('parttime_settlements').update({
      paid_on: paidOn, paid_amount: amount, paid_memo: strOrNull(b.paid_memo), paid_by: me.employeeId, paid_at: now,
    }).eq('id', id).eq('status', 'confirmed')
    if (error) return dbFail(error.message)
    return NextResponse.json({ ok: true })
  }

  if (action === 'mark_sent') {
    const id = str(b.settlement_id)
    const { error } = await admin.from('parttime_settlements').update({ sent_at: b.undo === true ? null : now, sent_by: b.undo === true ? null : me.employeeId }).eq('id', id)
    if (error) return dbFail(error.message)
    return NextResponse.json({ ok: true })
  }

  // ── 설정 ──
  if (action === 'policy_save') {
    const p = normalizePolicy({ ...(b.policy as Record<string, unknown> ?? {}) })
    if (p.min_wage <= 0 || p.daily_deduction < 0 || p.applicant_keep_years < 1) return fail('설정값을 확인하세요.')
    for (const [k, v] of Object.entries(p.default_permissions)) {
      if (!['customers', 'orders', 'collections', 'accounting', 'closing', 'tools', 'hr', 'mgmt'].includes(k) || !['none', 'view', 'edit'].includes(String(v))) return fail('기본 권한 값이 올바르지 않습니다.')
    }
    const { error } = await admin.from('parttime_pay_policy').upsert({ id: 1, ...p, updated_by: me.employeeId, updated_at: now })
    if (error) return dbFail(error.message)
    return NextResponse.json({ ok: true })
  }

  // ── 계좌 · 주민번호 ──
  if (action === 'payinfo_save') {
    const employeeId = str(b.employee_id)
    if (!employeeId) return fail('직원이 필요합니다.')
    const err = await savePayInfo(admin, employeeId, me.employeeId, b)
    if (err) return fail(err)
    return NextResponse.json({ ok: true })
  }
  if (action === 'payinfo_view') {
    const employeeId = str(b.employee_id), field = str(b.field)
    if (!employeeId || !['account', 'rrn'].includes(field)) return fail('항목을 확인하세요.')
    const { data, error } = await admin.from('parttime_pay_info').select('account_enc, rrn_enc').eq('employee_id', employeeId).maybeSingle()
    if (error) return dbFail(error.message)
    const enc = field === 'account' ? data?.account_enc : data?.rrn_enc
    if (!enc) return fail('저장된 값이 없습니다.', 404)
    const plain = decryptPayment(enc as string)
    if (!plain) return fail('복호화하지 못했습니다(암호화 키 확인).', 500)
    await admin.from('parttime_pay_info_views').insert({ employee_id: employeeId, viewer_id: me.employeeId, field })
    return NextResponse.json({ ok: true, value: plain })
  }

  return fail('알 수 없는 action 입니다.')
}
