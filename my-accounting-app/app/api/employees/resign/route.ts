import { NextRequest, NextResponse } from 'next/server'
import { createAdminClient } from '@/lib/supabase-server'
import { getCurrentUser } from '@/lib/user-role'
import { can, isHrAdmin } from '@/lib/permissions'
import { kstToday } from '@/lib/attendance'
import { checklistItems, type ResignReason } from '@/lib/resign'
import { loadResignContext, RESIGN_HINT } from '@/lib/resign.server'
import { salaryAccess } from '@/lib/dc-pension.server'

export const dynamic = 'force-dynamic'

// 퇴사 처리 (210, 2026-12-03 — 시안 docs/mockups/퇴사처리_시안.html). API_OWNERS: /api/employees → 인사 · 총무.
// GET  ?employee_id=[&resign_date=]  — 퇴사 처리 창 데이터(기록 · 정산 · 정리할 것 · 노무 체크 · 넘겨받을 직원)
// POST save              { employee_id, step, resign_date, last_work_date, reason, letter_date, memo, past_grant_total }
//      transfer_vendors  { employee_id, items: [{ assignment_id, to_employee_id | null }] }  — 기존 배정은 퇴사일로 종료, 새 배정 시작
//      confirm           { employee_id, override_note? }  — 정리 남은 것이 있으면 사유 필수
//      check             { record_id, key, on }           — 노무 체크 (확정 후에도 가능)
//      cancel_plan       { employee_id, note }            — 퇴사 예정 취소 (재직 중일 때만)
// 수당 금액은 계산하지 않는다(일수만 — 결정 C). ERP는 신고하지 않는다(체크 기록만 — 결정 E).

const REASONS: ResignReason[] = ['voluntary', 'recommended', 'contract_end', 'retirement', 'other']
const isDate = (v: unknown): v is string => typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v)

async function guard(level: 'view' | 'edit') {
  const me = await getCurrentUser()
  if (!me) return { error: '로그인이 필요합니다.', status: 401 } as const
  if (level === 'view' ? !(me.isMaster || can(me, 'hr', 'view')) : !isHrAdmin(me)) {
    return { error: `퇴사 처리는 인사 · 총무 ${level === 'view' ? '조회' : '수정'} 권한이 필요합니다. 권한은 마스터 계정에 요청하세요.`, status: 403 } as const
  }
  return { me } as const
}

export async function GET(req: NextRequest) {
  const g = await guard('view')
  if ('error' in g) return NextResponse.json({ error: g.error }, { status: g.status })
  const admin = createAdminClient()
  const id = req.nextUrl.searchParams.get('employee_id') ?? ''
  const rd = req.nextUrl.searchParams.get('resign_date')
  if (!id) return NextResponse.json({ error: 'employee_id가 필요합니다.' }, { status: 400 })
  const sal = salaryAccess(g.me)
  const ctx = await loadResignContext(admin, id, isDate(rd) ? rd : null, { withDc: sal.view })
  if ('error' in ctx) return NextResponse.json({ error: ctx.error }, { status: ctx.status })
  // 마스터 계정이 아니면 확정본의 DC 정산 금액도 내려보내지 않는다 (2026-12-21 — 급여는 마스터만)
  if (!sal.view && ctx.record) ctx.record = { ...ctx.record, dc_settlement: null }
  const { data: emps } = await admin.from('employees').select('id, name, team, position')
    .eq('is_active', true).neq('id', id).not('auth_user_id', 'is', null).order('name')
  const rec = ctx.record
  return NextResponse.json({
    ...ctx,
    checklist: rec ? checklistItems(rec) : [],
    targets: emps ?? [],
    today: kstToday(),
    can_edit: isHrAdmin(g.me),
    dc_view: sal.view, dc_edit: sal.edit,
  })
}

export async function POST(req: NextRequest) {
  const g = await guard('edit')
  if ('error' in g) return NextResponse.json({ error: g.error }, { status: g.status })
  const me = g.me
  const admin = createAdminClient()
  const body = await req.json().catch(() => ({})) as Record<string, unknown>
  const action = String(body.action ?? '')
  const now = new Date().toISOString()
  const today = kstToday()

  if (action === 'save') {
    const employeeId = String(body.employee_id ?? '')
    const resignDate = body.resign_date
    if (!employeeId || !isDate(resignDate)) return NextResponse.json({ error: '퇴사일을 입력하세요.' }, { status: 400 })
    const { data: emp, error: eErr } = await admin.from('employees').select('id, hire_date, is_active').eq('id', employeeId).maybeSingle()
    if (eErr || !emp) return NextResponse.json({ error: eErr?.message ?? '직원을 찾을 수 없습니다.' }, { status: 404 })
    if (!emp.is_active) return NextResponse.json({ error: '이미 퇴사(비활성) 처리된 직원입니다. 기록만 볼 수 있습니다.' }, { status: 409 })
    if (emp.hire_date && resignDate < (emp.hire_date as string)) return NextResponse.json({ error: '퇴사일이 입사일보다 빠릅니다.' }, { status: 400 })
    const lastWork = isDate(body.last_work_date) ? body.last_work_date : null
    if (lastWork && lastWork > resignDate) return NextResponse.json({ error: '마지막 근무일이 퇴사일보다 늦습니다.' }, { status: 400 })
    const reason = REASONS.includes(body.reason as ResignReason) ? body.reason as ResignReason : null
    const pg = body.past_grant_total
    const past = pg === null || pg === '' || pg === undefined ? null : Number(pg)
    if (past !== null && (!Number.isFinite(past) || past < 0 || Math.round(past * 2) !== past * 2)) {
      return NextResponse.json({ error: '과거 부여 합계는 0.5일 단위 숫자로 입력하세요.' }, { status: 400 })
    }
    const step = Math.min(4, Math.max(1, Number(body.step) || 1))
    const row = {
      resign_date: resignDate, last_work_date: lastWork, reason,
      letter_date: isDate(body.letter_date) ? body.letter_date : null,
      memo: typeof body.memo === 'string' && body.memo.trim() ? body.memo.trim() : null,
      past_grant_total: past, updated_at: now,
    }
    const { data: cur, error: cErr } = await admin.from('employee_resignations').select('id, status, step')
      .eq('employee_id', employeeId).in('status', ['draft', 'done']).order('created_at', { ascending: false }).limit(1)
    if (cErr) return NextResponse.json({ error: RESIGN_HINT }, { status: 409 })
    const existing = (cur ?? [])[0] as { id: string; status: string; step: number } | undefined
    let id: string
    if (existing) {
      const { error } = await admin.from('employee_resignations')
        .update({ ...row, step: Math.max(existing.step, step) }).eq('id', existing.id)
      if (error) return NextResponse.json({ error: error.message }, { status: 500 })
      id = existing.id
    } else {
      const { data, error } = await admin.from('employee_resignations')
        .insert({ ...row, employee_id: employeeId, step, created_by: me.employeeId }).select('id').single()
      if (error) return NextResponse.json({ error: error.message }, { status: 500 })
      id = data.id as string
    }
    const { error: rErr } = await admin.from('employees').update({ resign_date: resignDate }).eq('id', employeeId)
    if (rErr) return NextResponse.json({ error: rErr.message }, { status: 500 })
    return NextResponse.json({ ok: true, id })
  }

  if (action === 'transfer_vendors') {
    const employeeId = String(body.employee_id ?? '')
    const items = Array.isArray(body.items) ? body.items as { assignment_id: string; to_employee_id: string | null }[] : []
    const { data: emp } = await admin.from('employees').select('resign_date').eq('id', employeeId).maybeSingle()
    const endAt = (emp?.resign_date as string | null) ?? today
    let moved = 0, ended = 0
    for (const it of items) {
      const { data: a } = await admin.from('vendor_staff').select('id, vendor_id, is_primary, employee_id')
        .eq('id', it.assignment_id).is('ended_at', null).maybeSingle()
      if (!a || a.employee_id !== employeeId) continue
      // 기존 배정 종료 (주담당 표시도 내림 — 새 주담당 자리 확보)
      const { error: uErr } = await admin.from('vendor_staff').update({ ended_at: endAt, is_primary: false, memo: '퇴사 이관' }).eq('id', a.id)
      if (uErr) return NextResponse.json({ error: uErr.message }, { status: 500 })
      ended++
      if (!it.to_employee_id) continue
      const { data: dup } = await admin.from('vendor_staff').select('id, is_primary')
        .eq('vendor_id', a.vendor_id).eq('employee_id', it.to_employee_id).is('ended_at', null).maybeSingle()
      if (dup) {
        if (a.is_primary && !dup.is_primary) await admin.from('vendor_staff').update({ is_primary: true }).eq('id', dup.id)
      } else {
        const { error: iErr } = await admin.from('vendor_staff').insert({
          vendor_id: a.vendor_id, employee_id: it.to_employee_id, is_primary: a.is_primary, started_at: today, memo: '퇴사자 담당 이관',
        })
        if (iErr) return NextResponse.json({ error: iErr.message }, { status: 500 })
      }
      moved++
    }
    return NextResponse.json({ ok: true, moved, ended })
  }

  if (action === 'confirm') {
    const employeeId = String(body.employee_id ?? '')
    const override = typeof body.override_note === 'string' ? body.override_note.trim() : ''
    const ctx = await loadResignContext(admin, employeeId, null, { withDc: true })
    if ('error' in ctx) return NextResponse.json({ error: ctx.error }, { status: ctx.status })
    const rec = ctx.record
    if (!rec || rec.status !== 'draft') return NextResponse.json({ error: '진행 중인 퇴사 처리가 없습니다. 먼저 퇴사 정보를 저장하세요.' }, { status: 409 })
    const left: string[] = []
    if (ctx.vendors.length) left.push(`담당 거래처 ${ctx.vendors.length}곳`)
    if (ctx.requests.length) left.push(`열린 업무 요청 ${ctx.requests.length}건`)
    if (ctx.consultations.length) left.push(`진행 중 상담 ${ctx.consultations.length}건`)
    if (ctx.employee.leave_approve_level) left.push(`휴가 결재 ${ctx.employee.leave_approve_level}차`)
    if (left.length && !override) {
      return NextResponse.json({ error: `정리가 남았습니다: ${left.join(' · ')}. 남긴 채 확정하려면 사유를 입력하세요.`, left }, { status: 409 })
    }
    // 퇴사일 뒤 휴가 — 승인 취소 · 신청 취소 (사유 "퇴사")
    for (const l of ctx.futureLeaves) {
      await admin.from('attendance_leaves').update({ status: 'canceled', decided_by: me.employeeId, decided_at: now, decide_note: '퇴사 (퇴사일 이후 휴가)' }).eq('id', l.id)
    }
    // 퇴사일 뒤에 생기는 연차 부여(예: 12/31 퇴사자의 다음 해 전환 비례 · 이월) — 지우지 않고 취소 상태로
    for (const g of ctx.futureGrants) {
      await admin.from('attendance_leave_grants').update({ status: 'canceled', canceled_by: me.employeeId, canceled_at: now, cancel_note: '퇴사 (퇴사일 이후 부여)' }).eq('id', g.id)
    }
    const { error } = await admin.from('employee_resignations').update({
      status: 'done', step: 4, confirmed_by: me.employeeId, confirmed_at: now, updated_at: now,
      settlement: ctx.settlement,
      cleanup: {
        vendors: ctx.vendors.length, requests: ctx.requests.length, consultations: ctx.consultations.length,
        futureLeavesCanceled: ctx.futureLeaves.length, futureGrantsCanceled: ctx.futureGrants.length, approveLevel: ctx.employee.leave_approve_level ?? null,
        override_note: override || null, left,
      },
    }).eq('id', rec.id)
    if (error) return NextResponse.json({ error: error.message }, { status: 500 })
    // DC 퇴직연금 정산 스냅숏 (212 — 미적용이면 건너뜀)
    if (ctx.dc) await admin.from('employee_resignations').update({ dc_settlement: ctx.dc }).eq('id', rec.id)
    // 퇴사일이 이미 지났으면 지금 비활성 + 로그인 차단. 아니면 퇴사일 다음 날 자동(sweepResigned)
    if (rec.resign_date < today) {
      await admin.from('employees').update({ is_active: false }).eq('id', employeeId)
      if (ctx.employee.auth_user_id) await admin.auth.admin.updateUserById(ctx.employee.auth_user_id, { ban_duration: '87600h' })
    }
    return NextResponse.json({ ok: true, deactivated: rec.resign_date < today })
  }

  if (action === 'check') {
    const id = String(body.record_id ?? '')
    const key = String(body.key ?? '')
    const { data: rec, error } = await admin.from('employee_resignations').select('id, status, checklist').eq('id', id).maybeSingle()
    if (error || !rec) return NextResponse.json({ error: error?.message ?? '기록을 찾을 수 없습니다.' }, { status: 404 })
    if (rec.status === 'canceled') return NextResponse.json({ error: '취소된 퇴사 처리입니다.' }, { status: 409 })
    const list = { ...((rec.checklist ?? {}) as Record<string, string>) }
    if (body.on) list[key] = `${now} ${me.employeeName ?? ''}`.trim()
    else delete list[key]
    const { error: uErr } = await admin.from('employee_resignations').update({ checklist: list, updated_at: now }).eq('id', id)
    if (uErr) return NextResponse.json({ error: uErr.message }, { status: 500 })
    return NextResponse.json({ ok: true })
  }

  if (action === 'cancel_plan') {
    const employeeId = String(body.employee_id ?? '')
    const note = typeof body.note === 'string' ? body.note.trim() : ''
    if (!note) return NextResponse.json({ error: '예정 취소 사유를 입력하세요.' }, { status: 400 })
    const { data: emp } = await admin.from('employees').select('is_active').eq('id', employeeId).maybeSingle()
    if (!emp?.is_active) return NextResponse.json({ error: '이미 비활성 처리된 직원은 예정 취소 대신 재활성화를 쓰세요.' }, { status: 409 })
    const { error } = await admin.from('employee_resignations').update({
      status: 'canceled', canceled_by: me.employeeId, canceled_at: now, cancel_note: note, updated_at: now,
    }).eq('employee_id', employeeId).in('status', ['draft', 'done'])
    if (error) return NextResponse.json({ error: error.message }, { status: 500 })
    const { error: rErr } = await admin.from('employees').update({ resign_date: null }).eq('id', employeeId)
    if (rErr) return NextResponse.json({ error: rErr.message }, { status: 500 })
    return NextResponse.json({ ok: true })
  }

  return NextResponse.json({ error: '알 수 없는 action' }, { status: 400 })
}
