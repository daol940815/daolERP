import { NextRequest, NextResponse } from 'next/server'
import { createAdminClient } from '@/lib/supabase-server'
import { getCurrentUser, loginIdToEmail, type CurrentUser } from '@/lib/user-role'
import { can, GROUP_KEYS, type PermLevel, type Permissions } from '@/lib/permissions'
import { sweepResigned } from '@/lib/resign.server'
import { dueSoon } from '@/lib/resign'
import { kstToday } from '@/lib/attendance'
import { defaultLineName } from '@/lib/leave-lines'
import { syncApproverLevels } from '@/lib/leave-approval.server'

export const dynamic = 'force-dynamic'

// 계정 관리 (인사·총무 수정 권한. 권한 편집은 마스터만)
// GET: 직원 목록 (+ 권한 필드, 호출자가 마스터인지)
// POST body.action:
//   create       { name, team?, position?, phone?, work_phone?, hire_date?, role, login_id?, password? }
//                — work_phone = 업무용 핸드폰(205). 발주서 발주자 연락처에 쓰인다
//                — login_id+password가 있으면 로그인 계정 발급 (ID 방식)
//   update       { id, ...fields }  — login_id 변경 시 인증 계정도 함께 갱신
//   set_password { id, password }   — 관리자 비밀번호 재설정
//   deactivate / reactivate { id }  — 재직 상태 + 로그인 차단/해제
//   delete       { id }             — 직원·계정 완전 삭제. 업무 기록(근태 · 휴가 · 연차 · 업무일지 · 담당 · 상담 · 퇴사)이 있으면 막는다(210, 2026-12-03)
//   set_permissions { id, team, employment_type, work_start, work_end, is_master, permissions,
//                     can_approve, can_view_salary, can_view_payment_info, salary_manager?(214), note }
//                     leave_approve_level? (1|2|3|null — 휴가 결재 단계, 204)
//                — 마스터만. 변경 전·후를 employee_permission_logs에 남긴다.
//                  자기 자신의 마스터 해제 불가.
//   permission_logs { id } — 해당 직원의 권한 변경 이력

const ROLES = ['sales', 'manager', 'admin'] as const
const LOGIN_ID_RE = /^[a-z0-9][a-z0-9._-]{2,29}$/  // 3~30자, 영문소문자·숫자·._-
const dateOrNull = (v: unknown) => (typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v)) ? v : null
const PERM_FIELDS = 'team, employment_type, work_start, work_end, is_master, permissions, can_approve, can_view_salary, can_view_payment_info'

const guard = async (level: PermLevel = 'edit'): Promise<{ error: string; status: number } | { me: CurrentUser }> => {
  const me = await getCurrentUser()
  if (!me) return { error: '로그인이 필요합니다.', status: 401 }
  if (!(me.isMaster || can(me, 'hr', level))) {
    return { error: level === 'edit' ? '인사·총무 수정 권한이 필요합니다.' : '인사·총무 조회 권한이 필요합니다.', status: 403 }
  }
  return { me }
}

export async function GET() {
  const g = await guard('view')
  if ('error' in g) return NextResponse.json({ error: g.error }, { status: g.status })
  const admin = createAdminClient()
  await sweepResigned(admin).catch(() => 0)   // 퇴사 확정 + 퇴사일 지난 직원 → 비활성 (210, 크론 없이 조회 때)
  const baseCols = `id, name, position, phone, email, hire_date, role, is_active, auth_user_id, login_id, created_at, ${PERM_FIELDS}`
  type Res = { data: Record<string, unknown>[] | null; error: { message: string } | null }
  let first: Res = await admin
    .from('employees')
    .select(`${baseCols}, birth_date`)
    .order('is_active', { ascending: false })
    .order('name') as unknown as Res
  // 203(생일) 미적용 — 생일만 빼고 재조회해 권한 기능은 그대로 살린다
  let birthdayReady = true
  if (first.error && /birth_date/i.test(first.error.message)) {
    birthdayReady = false
    first = await admin.from('employees').select(baseCols)
      .order('is_active', { ascending: false }).order('name') as unknown as Res
  }
  let data: Record<string, unknown>[] | null = first.data as Record<string, unknown>[] | null
  let error = first.error
  let permissionsReady = true
  if (error) {
    // 109 미적용 — 레거시 컬럼으로 재조회
    permissionsReady = false
    const r = await admin
      .from('employees')
      .select('id, name, team, position, phone, email, hire_date, role, is_active, auth_user_id, login_id, created_at')
      .order('is_active', { ascending: false })
      .order('name')
    data = r.data as Record<string, unknown>[] | null; error = r.error
  }
  if (error) {
    const missing = /column|role|auth_user_id|login_id/i.test(error.message)
    return NextResponse.json({
      error: missing ? '103·104 마이그레이션(직원 확장)이 아직 적용되지 않았습니다. SQL 편집기에서 실행해주세요.' : error.message,
    }, { status: 500 })
  }
  // 휴가 결재 단계(204) · 업무용 핸드폰(205) — 별도 조회해 합친다. 미적용이면 *Ready=false 로 화면이 칸을 끈다
  // 고객 카드 정보 보기(122) — 별도 조회. 미적용이면 cardViewReady=false 로 화면이 칸을 끈다
  let cardViewReady = true
  if (data?.length) {
    const { data: cv, error: cvErr } = await admin.from('employees').select('id, card_view')
    if (cvErr) cardViewReady = false
    else {
      const m = new Map((cv ?? []).map(r => [r.id as string, r.card_view as string | null]))
      data = data.map(e => ({ ...e, card_view: m.get(e.id as string) ?? null }))
    }
  }
  // 급여 담당(214) — 별도 조회. 미적용이면 salaryManagerReady=false 로 화면이 칸을 끈다
  let salaryManagerReady = true
  if (data?.length) {
    const { data: sm, error: smErr } = await admin.from('employees').select('id, salary_manager')
    if (smErr) salaryManagerReady = false
    else {
      const m = new Map((sm ?? []).map(r => [r.id as string, r.salary_manager === true]))
      data = data.map(e => ({ ...e, salary_manager: m.get(e.id as string) ?? false }))
    }
  }
  let leaveLevelReady = true
  let workPhoneReady = true
  if (data?.length) {
    const [{ data: lv, error: lvErr }, { data: wp, error: wpErr }] = await Promise.all([
      admin.from('employees').select('id, leave_approve_level'),
      admin.from('employees').select('id, work_phone'),
    ])
    if (lvErr) leaveLevelReady = false
    else {
      const m = new Map((lv ?? []).map(r => [r.id as string, r.leave_approve_level as number | null]))
      data = data.map(e => ({ ...e, leave_approve_level: m.get(e.id as string) ?? null }))
    }
    if (wpErr) workPhoneReady = false
    else {
      const m = new Map((wp ?? []).map(r => [r.id as string, r.work_phone as string | null]))
      data = data.map(e => ({ ...e, work_phone: m.get(e.id as string) ?? null }))
    }
  }
  // 퇴사 처리(210) — 퇴사일 · 진행 상태 · 업무 기록 여부. 미적용이면 resignReady=false (화면이 퇴사 처리 버튼을 끈다)
  let resignReady = true
  if (data?.length) {
    const [rd, rec, hr] = await Promise.all([
      admin.from('employees').select('id, resign_date'),
      admin.from('employee_resignations').select('employee_id, id, status, step, resign_date, last_work_date, letter_date, checklist, created_at').neq('status', 'canceled').order('created_at', { ascending: false }),
      admin.from('v_employee_has_records').select('employee_id, has_records'),
    ])
    if (rd.error || rec.error || hr.error) resignReady = false
    else {
      const dates = new Map((rd.data ?? []).map(r => [r.id as string, r.resign_date as string | null]))
      type Rec = { employee_id: string; id: string; status: string; step: number; resign_date: string; last_work_date: string | null; letter_date: string | null; checklist: Record<string, string> }
      const recs = new Map<string, Rec>()
      for (const r of (rec.data ?? []) as Rec[]) if (!recs.has(r.employee_id)) recs.set(r.employee_id, r)
      const today = kstToday()
      const has = new Map((hr.data ?? []).map(r => [r.employee_id as string, r.has_records === true]))
      data = data.map(e => {
        const r = recs.get(e.id as string)
        return { ...e, resign_date: dates.get(e.id as string) ?? null, resign_status: r?.status ?? null, resign_step: r?.step ?? null, resign_due: r ? dueSoon(r, today).length : 0, has_records: has.get(e.id as string) ?? true }
      })
    }
  }
  // 소속 법인(213) — 미적용이면 companyReady=false (화면이 법인 칸 · 묶음을 끈다)
  let companyReady = true
  if (data?.length) {
    const { data: co, error: coErr } = await admin.from('employees').select('id, company')
    if (coErr) companyReady = false
    else {
      const m = new Map((co ?? []).map(r => [r.id as string, (r.company as string) ?? 'daol']))
      data = data.map(e => ({ ...e, company: m.get(e.id as string) ?? 'daol' }))
    }
  }
  // 휴가 결재선(215) — 미적용이면 linesReady=false (화면이 회사 전체 결재선 카드를 그대로 보인다)
  let linesReady = true
  if (data?.length) {
    const { data: ll, error: llErr } = await admin.from('employees').select('id, leave_line_id')
    if (llErr) linesReady = false
    else {
      const m = new Map((ll ?? []).map(r => [r.id as string, (r.leave_line_id as string | null) ?? null]))
      data = data.map(e => ({ ...e, leave_line_id: m.get(e.id as string) ?? null }))
    }
  }
  // 계정 없음 탭 '쓰인 곳'(2026-12-21) — 로그인 계정 없는 재직 이름의 현재 담당 지점 · 상담일지 · 영업일지 건수와 마지막 기록일
  const noLogin = (data ?? []).filter(e => !e.auth_user_id && e.is_active !== false).map(e => e.id as string)
  if (noLogin.length) {
    const use = new Map<string, { vendors: number; consults: number; journals: number; last: string | null }>()
    const bump = (id: string, k: 'vendors' | 'consults' | 'journals', d?: string | null) => {
      const u = use.get(id) ?? { vendors: 0, consults: 0, journals: 0, last: null }
      u[k]++; if (d && (!u.last || d > u.last)) u.last = d.slice(0, 10)
      use.set(id, u)
    }
    for (let i = 0; i < noLogin.length; i += 150) {
      const ids = noLogin.slice(i, i + 150)
      const [vs, cs, ja] = await Promise.all([
        admin.from('vendor_staff').select('employee_id, started_at').in('employee_id', ids).is('ended_at', null).limit(5000),
        admin.from('erp_consultations').select('employee_id, consult_date').in('employee_id', ids).is('deleted_at', null).limit(5000),
        admin.from('contact_activities').select('employee_id, activity_date').in('employee_id', ids).limit(5000),
      ])
      for (const r of (vs.data ?? []) as { employee_id: string; started_at: string | null }[]) bump(r.employee_id, 'vendors', r.started_at)
      for (const r of (cs.data ?? []) as { employee_id: string; consult_date: string | null }[]) bump(r.employee_id, 'consults', r.consult_date)
      for (const r of (ja.data ?? []) as { employee_id: string; activity_date: string | null }[]) bump(r.employee_id, 'journals', r.activity_date)
    }
    data = (data ?? []).map(e => (noLogin.includes(e.id as string) ? { ...e, usage: use.get(e.id as string) ?? { vendors: 0, consults: 0, journals: 0, last: null } } : e))
  }
  return NextResponse.json({
    employees: data ?? [],
    permissionsReady, birthdayReady, leaveLevelReady, workPhoneReady, resignReady, cardViewReady, companyReady, salaryManagerReady, linesReady,
    me: { employeeId: g.me.employeeId, isMaster: g.me.isMaster, canEdit: g.me.isMaster || can(g.me, 'hr', 'edit') },
  })
}

export async function POST(req: NextRequest) {
  const g = await guard('edit')
  if ('error' in g) return NextResponse.json({ error: g.error }, { status: g.status })
  const admin = createAdminClient()
  const raw = await req.json().catch(() => ({})) as Record<string, unknown>
  const body = raw as Record<string, string | undefined>   // 레거시 액션은 문자열 필드만 쓴다
  const action = body.action

  // ── 권한 편집 (마스터만) ─────────────────────────────
  if (action === 'set_permissions') {
    if (!g.me.isMaster) return NextResponse.json({ error: '권한 편집은 마스터 계정만 할 수 있습니다.' }, { status: 403 })
    const id = String(raw.id ?? '')
    if (!id) return NextResponse.json({ error: 'id가 필요합니다.' }, { status: 400 })
    const { data: before, error: bErr } = await admin.from('employees')
      .select(`id, name, ${PERM_FIELDS}`).eq('id', id).maybeSingle()
    if (bErr || !before) return NextResponse.json({ error: bErr?.message ?? '직원을 찾을 수 없습니다.' }, { status: 404 })

    const levels: PermLevel[] = ['none', 'view', 'edit']
    const rawPerm = (raw.permissions ?? {}) as Record<string, unknown>
    const permissions: Permissions = {}
    for (const k of GROUP_KEYS) {
      const v = rawPerm[k]
      permissions[k] = levels.includes(v as PermLevel) ? (v as PermLevel) : 'none'
    }
    if (permissions.mgmt === 'edit') permissions.mgmt = 'view'   // 경영 현황은 조회만
    const team = typeof raw.team === 'string' && raw.team.trim() ? raw.team.trim() : null
    const employment = raw.employment_type === 'parttime' ? 'parttime' : 'regular'
    const isMaster = raw.is_master === true
    if (before.id === g.me.employeeId && before.is_master && !isMaster) {
      return NextResponse.json({ error: '자기 자신의 마스터 권한은 해제할 수 없습니다.' }, { status: 400 })
    }
    const after = {
      team, employment_type: employment,
      work_start: dateOrNull(raw.work_start), work_end: dateOrNull(raw.work_end),
      is_master: isMaster, permissions,
      can_approve: raw.can_approve === true,
      can_view_salary: raw.can_view_salary === true,
      can_view_payment_info: raw.can_view_payment_info === true,
    }
    const { error: uErr } = await admin.from('employees').update(after).eq('id', id)
    if (uErr) return NextResponse.json({ error: uErr.message }, { status: 500 })
    // 휴가 결재 단계(204) — 따로 저장해 204 미적용이어도 나머지 권한 저장은 된다
    let leaveLevelChange: { before: number | null; after: number | null } | null = null
    if ('leave_approve_level' in raw) {
      const v = raw.leave_approve_level
      const lvAfter = v === 1 || v === 2 || v === 3 ? v : null
      const { data: cur, error: cErr } = await admin.from('employees').select('leave_approve_level').eq('id', id).maybeSingle()
      if (cErr) {
        return NextResponse.json({ error: '권한은 저장했지만 휴가 결재 단계는 저장하지 못했습니다 — 204 마이그레이션을 먼저 실행해주세요.' }, { status: 500 })
      }
      const lvBefore = (cur?.leave_approve_level as number | null) ?? null
      if (lvBefore !== lvAfter) {
        const { error: lErr } = await admin.from('employees').update({ leave_approve_level: lvAfter }).eq('id', id)
        if (lErr) return NextResponse.json({ error: lErr.message }, { status: 500 })
        leaveLevelChange = { before: lvBefore, after: lvAfter }
        // 휴가 결재선(215) — 3차를 풀면 결재선에서 맡은 1 · 2차로 되돌린다(미적용이면 조용히 넘어간다)
        await syncApproverLevels(admin).catch(() => null)
      }
    }
    // 고객 카드 정보 보기(122) — 따로 저장해 122 미적용이어도 나머지 권한 저장은 된다. null = 기본 규칙
    let cardViewChange: { before: string | null; after: string | null } | null = null
    if ('card_view' in raw) {
      const v = raw.card_view
      const cvAfter = v === 'none' || v === 'masked' || v === 'full' ? v : null
      const { data: cur, error: cErr } = await admin.from('employees').select('card_view').eq('id', id).maybeSingle()
      if (cErr) {
        return NextResponse.json({ error: '권한은 저장했지만 카드 정보 보기는 저장하지 못했습니다 — 122 마이그레이션을 먼저 실행해주세요.' }, { status: 500 })
      }
      const cvBefore = (cur?.card_view as string | null) ?? null
      if (cvBefore !== cvAfter) {
        const { error: cuErr } = await admin.from('employees').update({ card_view: cvAfter }).eq('id', id)
        if (cuErr) return NextResponse.json({ error: cuErr.message }, { status: 500 })
        cardViewChange = { before: cvBefore, after: cvAfter }
      }
    }
    // 급여 담당(214) — 따로 저장해 214 미적용이어도 나머지 권한 저장은 된다
    let salaryManagerChange: { before: boolean; after: boolean } | null = null
    if ('salary_manager' in raw) {
      const smAfter = raw.salary_manager === true
      const { data: cur, error: cErr } = await admin.from('employees').select('salary_manager').eq('id', id).maybeSingle()
      if (cErr) {
        return NextResponse.json({ error: '권한은 저장했지만 급여 담당은 저장하지 못했습니다 — 214 마이그레이션을 먼저 실행해주세요.' }, { status: 500 })
      }
      const smBefore = cur?.salary_manager === true
      if (smBefore !== smAfter) {
        const { error: sErr } = await admin.from('employees').update({ salary_manager: smAfter }).eq('id', id)
        if (sErr) return NextResponse.json({ error: sErr.message }, { status: 500 })
        salaryManagerChange = { before: smBefore, after: smAfter }
      }
    }
    const beforeState: Record<string, unknown> = { ...(before as Record<string, unknown>) }
    delete beforeState.id
    delete beforeState.name
    await admin.from('employee_permission_logs').insert({
      employee_id: id, changed_by: g.me.employeeId,
      before_state: { ...beforeState, ...(leaveLevelChange ? { leave_approve_level: leaveLevelChange.before } : {}), ...(cardViewChange ? { card_view: cardViewChange.before } : {}), ...(salaryManagerChange ? { salary_manager: salaryManagerChange.before } : {}) },
      after_state: { ...after, ...(leaveLevelChange ? { leave_approve_level: leaveLevelChange.after } : {}), ...(cardViewChange ? { card_view: cardViewChange.after } : {}), ...(salaryManagerChange ? { salary_manager: salaryManagerChange.after } : {}) },
      note: typeof raw.note === 'string' ? raw.note : null,
    })
    return NextResponse.json({ ok: true })
  }

  if (action === 'permission_logs') {
    const id = String(body.id ?? '')
    const { data, error } = await admin.from('employee_permission_logs')
      .select('id, changed_at, before_state, after_state, note, changer:employees!employee_permission_logs_changed_by_fkey(name)')
      .eq('employee_id', id).order('changed_at', { ascending: false }).limit(30)
    if (error) return NextResponse.json({ error: error.message }, { status: 500 })
    return NextResponse.json({ logs: data ?? [] })
  }

  const normRole = (r: string | undefined) =>
    (ROLES as readonly string[]).includes(r ?? '') ? (r as string) : 'sales'

  if (action === 'create') {
    const name = (body.name ?? '').trim()
    if (!name) return NextResponse.json({ error: '이름이 필요합니다.' }, { status: 400 })
    const loginId = (body.login_id ?? '').trim().toLowerCase()
    const password = body.password ?? ''

    let authUserId: string | null = null
    if (loginId) {
      if (!LOGIN_ID_RE.test(loginId)) {
        return NextResponse.json({ error: 'ID는 3~30자의 영문 소문자·숫자·마침표(._-)만 가능합니다.' }, { status: 400 })
      }
      if (!password) return NextResponse.json({ error: '계정을 발급하려면 비밀번호를 입력하세요.' }, { status: 400 })
      const { data: created, error: aErr } = await admin.auth.admin.createUser({
        email: loginIdToEmail(loginId), password, email_confirm: true,
      })
      if (aErr) {
        const msg = /password/i.test(aErr.message)
          ? `비밀번호가 인증 서버 최소 기준(기본 6자)에 미달합니다: ${aErr.message}`
          : /already/i.test(aErr.message) ? '이미 사용 중인 ID입니다.' : aErr.message
        return NextResponse.json({ error: `계정 생성 실패: ${msg}` }, { status: 400 })
      }
      authUserId = created.user?.id ?? null
    }

    const fields = {
      name, team: (body.team ?? '').trim() || null,
      position: (body.position ?? '').trim() || null,
      phone: (body.phone ?? '').trim() || null,
      hire_date: (body.hire_date ?? '').trim() || null,
      role: normRole(body.role), login_id: loginId || null,
      auth_user_id: authUserId, is_active: true,
      // 생일(203)은 값이 있을 때만 — 203 미적용 환경에서 등록 자체가 막히지 않도록
      ...(body.birth_date ? { birth_date: dateOrNull(body.birth_date) } : {}),
      // 업무용 핸드폰(205)도 값이 있을 때만 — 205 미적용 환경 보호
      ...((body.work_phone ?? '').trim() ? { work_phone: (body.work_phone ?? '').trim() } : {}),
      // 소속 법인(213) — 요아럽일 때만 보낸다(기본값 daol, 213 미적용 환경 보호)
      ...(body.company === 'yoalab' ? { company: 'yoalab' } : {}),
    }

    // 같은 이름의 계정 없는 기존 직원(담당 배정용으로만 등록)이 있으면 그 행을 확장
    const { data: exist } = await admin.from('employees')
      .select('id').eq('name', name).eq('is_active', true).is('auth_user_id', null).maybeSingle()
    // 휴가 결재선(215) — 로그인 계정이 있으면 팀 · 법인으로 기본 결재선을 붙인다(마스터가 계정 관리 › 휴가 결재선에서 바꿀 수 있다)
    const autoLine = async (empId: string): Promise<string | null> => {
      if (!authUserId) return null
      const want = defaultLineName(fields.team, body.company)
      if (!want) return null
      const { data: line, error: lErr } = await admin.from('leave_approval_lines').select('id, name').eq('name', want).eq('active', true).maybeSingle()
      if (lErr || !line) return null   // 215 미적용 · 결재선 없음 → 배정 없이 등록
      const { error: aErr } = await admin.from('employees').update({ leave_line_id: line.id }).eq('id', empId).is('leave_line_id', null)
      return aErr ? null : (line.name as string)
    }
    if (exist) {
      const { error } = await admin.from('employees').update(fields).eq('id', exist.id)
      if (error) return NextResponse.json({ error: error.message }, { status: 500 })
      return NextResponse.json({ ok: true, merged: true, leave_line: await autoLine(exist.id as string) })
    }
    const { data: ins, error } = await admin.from('employees').insert(fields).select('id').single()
    if (error) return NextResponse.json({ error: error.message }, { status: 500 })
    return NextResponse.json({ ok: true, leave_line: await autoLine(ins.id as string) })
  }

  if (action === 'update') {
    const id = body.id
    if (!id) return NextResponse.json({ error: 'id가 필요합니다.' }, { status: 400 })
    const { data: cur, error: cErr } = await admin.from('employees')
      .select('auth_user_id, login_id').eq('id', id).single()
    if (cErr) return NextResponse.json({ error: cErr.message }, { status: 500 })

    const patch: Record<string, string | null> = {}
    for (const k of ['name', 'team', 'position', 'phone', 'hire_date'] as const) {
      if (k in body) patch[k] = (body[k] ?? '').trim() || null
    }
    if ('role' in body) patch.role = normRole(body.role)
    // 생일(203): 값이 있을 때만 갱신. 비우기는 지원하지 않는다(203 미적용 환경 보호)
    if (body.birth_date) patch.birth_date = dateOrNull(body.birth_date)
    if ('login_id' in body) {
      const newId = (body.login_id ?? '').trim().toLowerCase()
      if (newId && !LOGIN_ID_RE.test(newId)) {
        return NextResponse.json({ error: 'ID는 3~30자의 영문 소문자·숫자·마침표(._-)만 가능합니다.' }, { status: 400 })
      }
      patch.login_id = newId || null
      // 인증 계정이 있으면 로그인 이메일도 함께 변경
      if (newId && cur.auth_user_id && newId !== cur.login_id) {
        const { error: uErr } = await admin.auth.admin.updateUserById(cur.auth_user_id as string, {
          email: loginIdToEmail(newId), email_confirm: true,
        })
        if (uErr) return NextResponse.json({ error: `ID 변경 실패: ${uErr.message}` }, { status: 400 })
      }
    }
    const { error } = await admin.from('employees').update(patch).eq('id', id)
    if (error) return NextResponse.json({ error: error.message }, { status: 500 })
    // 업무용 핸드폰(205) — 따로 저장. 비우기도 지원하고, 205 미적용이면 값을 넣었을 때만 안내한다
    if ('work_phone' in body) {
      const v = (body.work_phone ?? '').trim() || null
      const { data: wp, error: wErr } = await admin.from('employees').select('work_phone').eq('id', id).maybeSingle()
      if (wErr) {
        if (v) return NextResponse.json({ error: '다른 항목은 저장했지만 업무용 핸드폰은 저장하지 못했습니다 — 205 마이그레이션을 먼저 실행해주세요.' }, { status: 500 })
      } else if ((wp?.work_phone ?? null) !== v) {
        const { error: uErr } = await admin.from('employees').update({ work_phone: v }).eq('id', id)
        if (uErr) return NextResponse.json({ error: uErr.message }, { status: 500 })
      }
    }
    // 소속 법인(213) — 따로 저장. 213 미적용이면 요아럽으로 바꿀 때만 안내한다
    if (body.company === 'daol' || body.company === 'yoalab') {
      const { data: co, error: coErr } = await admin.from('employees').select('company').eq('id', id).maybeSingle()
      if (coErr) {
        if (body.company === 'yoalab') return NextResponse.json({ error: '다른 항목은 저장했지만 소속 법인은 저장하지 못했습니다 — 213 마이그레이션을 먼저 실행해주세요.' }, { status: 500 })
      } else if ((co?.company ?? 'daol') !== body.company) {
        const { error: uErr } = await admin.from('employees').update({ company: body.company }).eq('id', id)
        if (uErr) return NextResponse.json({ error: uErr.message }, { status: 500 })
      }
    }
    return NextResponse.json({ ok: true })
  }

  if (action === 'set_password') {
    const id = body.id
    const password = body.password ?? ''
    if (!id || !password) return NextResponse.json({ error: 'id와 비밀번호가 필요합니다.' }, { status: 400 })
    const { data: emp, error: e1 } = await admin.from('employees')
      .select('auth_user_id, login_id').eq('id', id).single()
    if (e1) return NextResponse.json({ error: e1.message }, { status: 500 })
    // ID만 기재되고 인증 계정이 없는 직원: 이 자리에서 계정을 발급하고 연결
    if (!emp.auth_user_id) {
      if (!emp.login_id) return NextResponse.json({ error: '로그인 ID가 없는 직원입니다. 먼저 수정에서 ID를 입력하세요.' }, { status: 400 })
      const { data: created, error: cErr } = await admin.auth.admin.createUser({
        email: loginIdToEmail(emp.login_id as string),
        password,
        email_confirm: true,
      })
      if (cErr || !created?.user) {
        const msg = /password/i.test(cErr?.message ?? '')
          ? '비밀번호가 인증 서버 최소 기준(기본 6자)에 미달합니다.'
          : /already|exists|registered/i.test(cErr?.message ?? '')
            ? '이미 같은 ID의 인증 계정이 존재합니다. 다른 ID로 변경 후 다시 시도하세요.'
            : (cErr?.message ?? '계정 생성 실패')
        return NextResponse.json({ error: msg }, { status: 400 })
      }
      const { error: lErr } = await admin.from('employees')
        .update({ auth_user_id: created.user.id }).eq('id', id)
      if (lErr) return NextResponse.json({ error: lErr.message }, { status: 500 })
      return NextResponse.json({ ok: true, issued: true })
    }
    const { error } = await admin.auth.admin.updateUserById(emp.auth_user_id as string, { password })
    if (error) {
      const msg = /password/i.test(error.message)
        ? `비밀번호가 인증 서버 최소 기준(기본 6자)에 미달합니다.` : error.message
      return NextResponse.json({ error: msg }, { status: 400 })
    }
    return NextResponse.json({ ok: true })
  }

  if (action === 'deactivate' || action === 'reactivate') {
    const id = body.id
    if (!id) return NextResponse.json({ error: 'id가 필요합니다.' }, { status: 400 })
    const active = action === 'reactivate'
    const { data: emp, error: e1 } = await admin.from('employees')
      .select('auth_user_id').eq('id', id).single()
    if (e1) return NextResponse.json({ error: e1.message }, { status: 500 })
    const { error } = await admin.from('employees').update({ is_active: active }).eq('id', id)
    if (error) return NextResponse.json({ error: error.message }, { status: 500 })
    if (emp?.auth_user_id) {
      await admin.auth.admin.updateUserById(emp.auth_user_id as string, {
        ban_duration: active ? 'none' : '87600h',  // 10년 = 사실상 무기한
      })
    }
    return NextResponse.json({ ok: true })
  }

  if (action === 'bulk_delete') {
    const ids = body.ids as unknown
    if (!Array.isArray(ids) || !ids.length) {
      return NextResponse.json({ error: '삭제할 직원을 선택하세요.' }, { status: 400 })
    }
    const me = await getCurrentUser()
    // 본인 계정은 목록에서 제외하고 진행
    const targetIds = (ids as string[]).filter(id => id !== me?.employeeId)
    const skippedSelf = ids.length - targetIds.length
    if (!targetIds.length) {
      return NextResponse.json({ error: '본인 계정은 삭제할 수 없습니다.' }, { status: 400 })
    }
    const { data: emps, error: e1 } = await admin.from('employees')
      .select('id, auth_user_id').in('id', targetIds)
    if (e1) return NextResponse.json({ error: e1.message }, { status: 500 })
    const blocked = await recordsBlock(admin, targetIds)
    if (blocked) return NextResponse.json({ error: blocked }, { status: 409 })
    // 직원 행 삭제 (거래처 배정은 FK CASCADE) → 인증 계정 삭제
    const { error } = await admin.from('employees').delete().in('id', targetIds)
    if (error) return NextResponse.json({ error: error.message }, { status: 500 })
    for (const emp of emps ?? []) {
      if (emp.auth_user_id) await admin.auth.admin.deleteUser(emp.auth_user_id as string)
    }
    return NextResponse.json({ ok: true, deleted: targetIds.length, skipped_self: skippedSelf })
  }

  if (action === 'delete') {
    const id = body.id
    if (!id) return NextResponse.json({ error: 'id가 필요합니다.' }, { status: 400 })
    const me = await getCurrentUser()
    const { data: emp, error: e1 } = await admin.from('employees')
      .select('auth_user_id, name').eq('id', id).single()
    if (e1) return NextResponse.json({ error: e1.message }, { status: 500 })
    if (me?.employeeId === id) return NextResponse.json({ error: '본인 계정은 삭제할 수 없습니다.' }, { status: 400 })
    const blocked = await recordsBlock(admin, [id])
    if (blocked) return NextResponse.json({ error: blocked }, { status: 409 })
    // 직원 행 삭제 (거래처 배정은 FK CASCADE로 함께 삭제) → 인증 계정 삭제
    const { error } = await admin.from('employees').delete().eq('id', id)
    if (error) return NextResponse.json({ error: error.message }, { status: 500 })
    if (emp?.auth_user_id) await admin.auth.admin.deleteUser(emp.auth_user_id as string)
    return NextResponse.json({ ok: true })
  }

  return NextResponse.json({ error: '알 수 없는 action' }, { status: 400 })
}

// 업무 기록이 있는 직원은 삭제하지 않는다 (210, 2026-12-03 사용자 결정 D) — 삭제하면 근태 · 휴가 · 연차 원장 · 업무일지 ·
// 담당 이력이 CASCADE 로 함께 지워진다(법정 보존 3년). 210 미적용이면 막지 않는다(기존 동작).
async function recordsBlock(admin: ReturnType<typeof createAdminClient>, ids: string[]): Promise<string | null> {
  const { data, error } = await admin.from('v_employee_has_records').select('employee_id, has_records').in('employee_id', ids).eq('has_records', true)
  if (error || !data?.length) return null
  const { data: names } = await admin.from('employees').select('name').in('id', data.map(d => d.employee_id as string))
  const list = (names ?? []).map(n => n.name as string).slice(0, 5).join(', ')
  return `업무 기록(근태 · 휴가 · 연차 · 업무일지 · 담당 · 상담)이 있어 삭제할 수 없습니다: ${list}${data.length > 5 ? ` 외 ${data.length - 5}명` : ''}. 퇴사자는 "퇴사 처리"를 쓰세요 — 기록은 3년 보존 대상입니다.`
}
