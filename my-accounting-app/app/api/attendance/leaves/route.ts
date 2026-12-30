import { NextRequest, NextResponse } from 'next/server'
import { isManagerLike, isHrAdmin } from '@/lib/permissions'
import { getAttendanceEmployee } from '@/lib/attendance-employee.server'
import {
  HALF_DAY_TYPES, LEAVE_TYPE_LABEL, kstToday, leaveDays,
  type AttendanceLeave, type HolidayMap, type LeaveType,
} from '@/lib/attendance'
import {
  NO_ACTIONS, currentStep, isComplete, leaveActions, requestSteps, stageLabelOf, stepsToApprove,
  type LeaveActions, type LeaveStep,
} from '@/lib/leave-approval'
import { levelPeople, loadApprovalCtx, loadSteps, turnPeople } from '@/lib/leave-approval.server'
import { fetchAllRows } from '@/lib/fetch-all-rows'
import { computeBalance } from '@/lib/leave-balance'
import { isLeaveViewer } from '@/lib/leave-visibility'
import { loadPeriodBalances } from '@/lib/leave-balance.server'
import { sendPush, approverIds } from '@/lib/push-server'

export const dynamic = 'force-dynamic'

// 휴가 신청 · 3단계 결재 (200 · 204)
// GET ?scope=self|all[&status=][&from=&to=][&pending=1]
//   pending=1: 처리할 건(결재 대기 · 취소 요청 중)은 기간 밖이어도 함께 내려준다(2026-12-30 — 연말에 다음 해 휴가 결재를 놓치지 않게)
//   self: 내 신청 이력 / all: 전 직원 휴가 목록 — 전 직원이 본다(2026-11-04 결정).
//   신청 사유 · 결재 사유는 본인 · 결재 권한자 · 인사·총무 수정 권한자에게만 내려준다(나머지는 null).
//   행마다 결재 이력(steps) · 현재 단계 · 내가 할 수 있는 행동(actions)을 붙인다.
// POST body.action:
//   request { leave_type, start_date, end_date, reason?, skip_steps?: [1,2], skip_note? }
//     본인 신청. 본인 결재 단계 이하는 자동 통과, 고른 1·2차는 신청자 전결(사유 필수).
//     3차 권한자 본인 신청은 1~3차 모두 자동 통과 → 즉시 승인(마스터 계정에 알림).
//   approve { id } — 현재 단계 이상 권한자. 처리자 단계까지 한 번에 통과(하위 칸은 '상위 결재').
//   proxy   { id, note } — 3차 전결. 2차 권한자만, 사유 필수.
//   reject  { id, note? } — 현재 단계를 처리할 수 있는 사람(3차 단계는 2차 권한자 포함).
//   cancel  { id, note? } — 본인의 진행 중 건 취소. 승인된 건은 인사·총무 수정 권한자만, 사유 필수
//     (2026-10-12 결정, 지난 날짜도 허용).
//   본인 건은 누구도 본인이 결재하지 못한다.
//   cancel_request { id, note } — 승인된 내 휴가의 취소 요청(208, 사유 필수). 인사·총무에게 알림.
//   cancel_request_withdraw { id } — 요청 중인 내 취소 요청 철회.
//   cancel_request_reject { id, note } — 인사·총무 수정 권한자의 요청 반려(회신 사유 필수).
//     요청을 받아들일 때는 기존 cancel(승인 취소)을 쓴다 — 요청이 있으면 done 으로 닫힌다.
//   proxy_register { employee_id, leave_type, start_date, end_date, reason? } — 인사·총무 수정 권한자의 대리 등록(207).
//     로그인 계정이 없는 직원(다른 법인 등)용. 3단계 결재를 건너뛰고 바로 승인, 등록자를 남긴다(2026-11-18 결정 A).
// 204 미적용이면 기존 1단계 승인(중간 관리자 · 승인권자)으로 동작한다.

const MIGRATION_HINT = '200 마이그레이션(근태)이 아직 적용되지 않았습니다. SQL 편집기에서 실행해주세요.'
const missingTable = (msg: string) => /attendance_|relation .* does not exist/i.test(msg)
const LEAVE_TYPES: LeaveType[] = ['annual', 'half_am', 'half_pm', 'sick', 'official', 'unpaid', 'other']
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/

const LEAVE_COLS = 'id, employee_id, leave_type, start_date, end_date, reason, status, decided_by, decided_at, decide_note, created_at'

type Admin = Extract<Awaited<ReturnType<typeof getAttendanceEmployee>>, { admin: unknown }>['admin']
type Row = Record<string, unknown>
type PgRes = { data: Row[] | null; error: { message: string } | null }

// 공휴일 맵 — 휴가 일수(주말·공휴일 제외)를 세기 위해. 201 미적용이면 빈 맵(주말만 제외)으로 동작
async function loadHolidays(admin: Admin, from: string, to: string): Promise<HolidayMap> {
  const { data, error } = await admin.from('attendance_holidays')
    .select('holiday_date, name').gte('holiday_date', from).lte('holiday_date', to)
  const map: HolidayMap = {}
  if (error) return map
  for (const h of data ?? []) map[h.holiday_date as string] = h.name as string
  return map
}

const periodText = (start: string, end: string) => `${start}${end !== start ? ` ~ ${end}` : ''}`

export async function GET(req: NextRequest) {
  // 직원 정보가 없는 계정도 자동 연결되므로 등급 구분 없이 본인 휴가를 볼 수 있다
  const ctx = await getAttendanceEmployee()
  if ('error' in ctx) return NextResponse.json({ error: ctx.error }, { status: ctx.status })
  const { me, employeeId, admin } = ctx

  const sp = req.nextUrl.searchParams
  const scope = sp.get('scope') === 'all' ? 'all' : 'self'
  // 아르바이트는 전 직원 휴가 목록을 보지 않는다 (2026-11-30 사용자 결정 — 연차 내역 메뉴 · 화면도 막음)
  if (scope === 'all' && me.employmentType === 'parttime') {
    return NextResponse.json({ error: '아르바이트는 휴가 목록을 볼 수 없습니다.' }, { status: 403 })
  }
  // 전 직원 휴가는 권한자만 (2026-12-07 사용자 결정 — 형평성: 일반 직원끼리 서로의 휴가 사용을 보지 않는다, lib/leave-visibility.ts)
  if (scope === 'all' && !isLeaveViewer(me)) {
    return NextResponse.json({ error: '전 직원 휴가 목록은 인사 · 총무 조회 권한자와 휴가 결재자만 볼 수 있습니다. 내 휴가는 내 대시보드 › 내 연차 탭에서 봅니다.' }, { status: 403 })
  }
  const status = sp.get('status')
  const from = DATE_RE.test(sp.get('from') ?? '') ? sp.get('from') : null
  const to = DATE_RE.test(sp.get('to') ?? '') ? sp.get('to') : null
  const withPending = sp.get('pending') === '1' && !status && !!(from || to)

  // 출처(source, 207) 포함 조회 — 207 미적용이면 출처 없이 다시 읽는다
  const fetchWith = (cols: string) => fetchAllRows<Row>((a, b) => {
    const cancelCol = /cancel_request_status/.test(cols)
    let q = admin.from('attendance_leaves').select(cols)
      .order('created_at', { ascending: false }).range(a, b)
    if (scope === 'self') q = q.eq('employee_id', employeeId)
    if (status) q = q.eq('status', status)
    if (withPending) {
      // 기간과 겹치는 휴가 + 기간과 상관없이 처리할 건
      const inRange = [from && `end_date.gte.${from}`, to && `start_date.lte.${to}`].filter(Boolean).join(',')
      q = q.or(['status.eq.requested', ...(cancelCol ? ['and(status.eq.approved,cancel_request_status.eq.pending)'] : []), `and(${inRange})`].join(','))
    } else {
      if (from) q = q.gte('end_date', from)      // 기간과 겹치는 휴가
      if (to) q = q.lte('start_date', to)
    }
    return q as unknown as PromiseLike<PgRes>
  })
  // 취소 요청 칸(208) → 출처(207) → 기본 순으로 내려가며 읽는다 — 마이그레이션 미적용 환경 보호
  const CANCEL_COLS = 'cancel_request_status, cancel_requested_at, cancel_request_note, cancel_request_reply, cancel_replied_at'
  let fetched = await fetchWith(`${LEAVE_COLS}, source, ${CANCEL_COLS}`)
  const cancelReady = !('error' in fetched)
  if ('error' in fetched && /cancel_/.test(fetched.error)) fetched = await fetchWith(`${LEAVE_COLS}, source`)
  if ('error' in fetched && /source/.test(fetched.error)) fetched = await fetchWith(LEAVE_COLS)
  if ('error' in fetched) {
    return NextResponse.json({ error: missingTable(fetched.error) ? MIGRATION_HINT : fetched.error }, { status: 500 })
  }
  const base = fetched.data
  const appr = await loadApprovalCtx(admin)
  const myLevel = appr.levelOf(employeeId)
  const hrAdmin = isHrAdmin(me)
  const legacyApprover = isManagerLike(me)

  // 신청자 · 최종 처리자 이름 (FK 임베드 대신 별도 조회 — 관계명 의존 없이)
  const ids = Array.from(new Set([
    ...base.map(l => l.employee_id as string),
    ...base.map(l => l.decided_by as string | null).filter((v): v is string => !!v),
  ]))
  const byId = new Map<string, { name: string; team: string | null }>()
  for (let i = 0; i < ids.length; i += 150) {
    const { data: emps, error: eErr } = await admin.from('employees').select('id, name, team').in('id', ids.slice(i, i + 150))
    if (eErr) return NextResponse.json({ error: eErr.message }, { status: 500 })
    for (const e of emps ?? []) byId.set(e.id as string, { name: e.name as string, team: e.team as string | null })
  }

  let stepMap = new Map<string, LeaveStep[]>()
  if (appr.ready && base.length) {
    try { stepMap = await loadSteps(admin, base.map(l => l.id as string)) }
    catch (e) { return NextResponse.json({ error: (e as Error).message }, { status: 500 }) }
  }

  // 근무일 기준 일수 — 주말·공휴일 제외, 반차 0.5 (2026-11-04)
  // holidays 는 신청 양식의 일수 미리보기용으로 함께 내려준다 (작년 1월 ~ 내년 12월 + 조회된 휴가 기간)
  const year = Number(kstToday().slice(0, 4))
  let hFrom = `${year - 1}-01-01`, hTo = `${year + 1}-12-31`
  for (const l of base) {
    if ((l.start_date as string) < hFrom) hFrom = l.start_date as string
    if ((l.end_date as string) > hTo) hTo = l.end_date as string
  }
  const holidays = await loadHolidays(admin, hFrom, hTo)

  // 진행 중 신청의 신청자 잔여(207) — 결재 권한자 · 인사·총무 · 본인에게 행 펼침에서 보여준다
  // 2027-01-01부터 입사일 기준(209) — 휴가 시작일이 속한 산정 기간 기준(2026-12-30 수정: 연말에 낸 1월 휴가를 2026 잔여로 보던 것)
  const pendingLeaves = base.filter(l => l.status === 'requested')
  const balMap = new Map<string, ReturnType<typeof computeBalance> & { managed: boolean }>()   // key = 휴가 id
  if (pendingLeaves.length) {
    const applicantIds = Array.from(new Set(pendingLeaves.map(l => l.employee_id as string)))
    const { data: hs } = await admin.from('employees').select('id, hire_date').in('id', applicantIds)
    const hireOf = (id: string) => ((hs ?? []).find(h => h.id === id)?.hire_date as string | null) ?? null
    const byDate = new Map<string, typeof pendingLeaves>()
    for (const l of pendingLeaves) byDate.set(l.start_date as string, [...(byDate.get(l.start_date as string) ?? []), l])
    for (const [d, list] of Array.from(byDate.entries())) {
      const pb = await loadPeriodBalances(admin, new Map(list.map(l => [l.employee_id as string, hireOf(l.employee_id as string)])), d)
      if (pb.ready) for (const l of list) { const v = pb.map.get(l.employee_id as string); if (v) balMap.set(l.id as string, { ...v.balance, managed: v.managed }) }
    }
  }

  const leaves = base.map(l => {
    const id = l.id as string
    const mine = l.employee_id === employeeId
    const st = l.status as string
    const steps = stepMap.get(id) ?? []
    // 215 — 결재선은 신청자마다(1 · 2차 = 신청자 결재선, 3차 = 공통). 처리자 단계도 신청자 결재선 기준
    const applicant = l.employee_id as string
    const rowRoster = appr.rosterFor(applicant)
    const rowLevel = appr.levelFor(employeeId, applicant)
    const acts: LeaveActions = appr.ready
      ? leaveActions({ applicantId: applicant, status: st, steps, myId: employeeId, myLevel: rowLevel, roster: rowRoster })
      : (st === 'requested' && legacyApprover && (hrAdmin || !mine))
        ? { approve: true, proxy: false, reject: true, myTurn: true }
        : NO_ACTIONS
    // 사유(병가 · 경조사 내용)는 본인 · 결재 권한자 · 인사·총무 수정 권한자만 (2026-11-04 시안 기준 B)
    const canSee = mine || hrAdmin || (appr.ready ? !!myLevel : legacyApprover)
    return {
      ...l,
      reason: canSee ? l.reason : null,
      reason_hidden: !canSee && !!l.reason,
      decide_note: canSee ? l.decide_note : null,
      employee: byId.get(l.employee_id as string) ?? null,
      decided_by_name: l.decided_by ? (byId.get(l.decided_by as string)?.name ?? null) : null,
      days: leaveDays(l as unknown as AttendanceLeave, undefined, undefined, holidays),
      steps: canSee ? steps : steps.map(s => ({ ...s, note: null })),
      current_step: appr.ready && st === 'requested' ? currentStep(steps) : null,
      applicant_balance: canSee && st === 'requested' ? (balMap.get(id) ?? null) : null,
      roster: rowRoster, my_level: rowLevel, line_name: appr.lineName(applicant),
      actions: {
        ...acts,
        cancel: mine && st === 'requested',
        cancel_approved: hrAdmin && st === 'approved',
        // 취소 요청(208): 본인 승인 휴가 → 요청 · 요청 중이면 철회 / 인사·총무는 요청 반려
        cancel_request: cancelReady && mine && st === 'approved' && l.cancel_request_status !== 'pending',
        cancel_request_withdraw: cancelReady && mine && st === 'approved' && l.cancel_request_status === 'pending',
        cancel_request_reject: cancelReady && hrAdmin && st === 'approved' && l.cancel_request_status === 'pending',
      },
      // 취소 요청 사유 · 회신은 본인 · 인사·총무 · 결재 권한자에게만
      cancel_request_note: canSee ? (l.cancel_request_note ?? null) : null,
      cancel_request_reply: canSee ? (l.cancel_request_reply ?? null) : null,
    }
  })

  return NextResponse.json({
    leaves, holidays, myEmployeeId: employeeId, myLevel,
    stepsReady: appr.ready, roster: appr.roster, cancelRequestReady: cancelReady,
    // 215 — 내가 신청할 때의 결재선(신청 창 표시 · 자동 통과 단계)
    linesReady: appr.linesReady,
    myApply: { level: appr.levelFor(employeeId, employeeId), roster: appr.rosterFor(employeeId), line: appr.lineName(employeeId) },
    can_edit: hrAdmin,   // 승인된 휴가 취소 권한 (버튼 노출용 — 실제 차단은 POST에서)
  })
}

export async function POST(req: NextRequest) {
  const ctx = await getAttendanceEmployee()
  if ('error' in ctx) return NextResponse.json({ error: ctx.error }, { status: ctx.status })
  const { me, employeeId, admin } = ctx

  const raw = await req.json().catch(() => ({})) as Record<string, unknown>
  const str = (k: string) => (typeof raw[k] === 'string' ? (raw[k] as string) : '')
  const action = str('action')
  const now = new Date().toISOString()
  const myName = me.employeeName ?? '직원'

  if (action === 'request') {
    // 아르바이트는 휴가 신청 대상이 아니다 (2026-11-30 사용자 결정 — 연차 내역 화면도 막음)
    if (me.employmentType === 'parttime') {
      return NextResponse.json({ error: '아르바이트는 휴가 신청 대상이 아닙니다. 근무 일정 조정은 인사 · 총무에 문의하세요.' }, { status: 403 })
    }
    const leaveType = str('leave_type') as LeaveType
    const start = str('start_date')
    const end = str('end_date')
    if (!LEAVE_TYPES.includes(leaveType)) return NextResponse.json({ error: '휴가 종류가 올바르지 않습니다.' }, { status: 400 })
    if (!DATE_RE.test(start) || !DATE_RE.test(end)) return NextResponse.json({ error: '날짜 형식은 YYYY-MM-DD' }, { status: 400 })
    if (end < start) return NextResponse.json({ error: '종료일이 시작일보다 빠릅니다.' }, { status: 400 })
    if (HALF_DAY_TYPES.includes(leaveType) && start !== end) {
      return NextResponse.json({ error: '반차는 하루만 선택할 수 있습니다.' }, { status: 400 })
    }

    // 근무일이 하나도 없는 기간(주말·공휴일만)은 차감할 날이 없으므로 신청을 막는다
    const days = leaveDays({ start_date: start, end_date: end, leave_type: leaveType } as AttendanceLeave,
      undefined, undefined, await loadHolidays(admin, start, end))
    if (days === 0) {
      return NextResponse.json({ error: '선택한 기간에 근무일이 없습니다. 주말과 공휴일은 휴가 일수에서 제외됩니다.' }, { status: 400 })
    }

    const appr = await loadApprovalCtx(admin)
    const myLevel = appr.levelFor(employeeId, employeeId)   // 215 — 내 결재선에서 내 단계(3차 공통이면 3)
    const myRoster = appr.rosterFor(employeeId)
    const skipRaw = Array.isArray(raw.skip_steps) ? raw.skip_steps : []
    const pre = appr.ready ? requestSteps(myLevel, skipRaw.filter((n): n is number => n === 1 || n === 2)) : []
    const skipNote = str('skip_note').trim()
    if (pre.some(p => p.action === 'skip') && !skipNote) {
      return NextResponse.json({ error: '전결할 때는 전결 사유를 입력하세요 (예: 팀장 출장).' }, { status: 400 })
    }

    // 기간이 겹치는 기존 신청(진행 중·승인)이 있으면 중복 신청 차단
    const { data: overlap, error: oErr } = await admin.from('attendance_leaves')
      .select('id, start_date, end_date, status')
      .eq('employee_id', employeeId)
      .in('status', ['requested', 'approved'])
      .lte('start_date', end).gte('end_date', start).limit(1)
    if (oErr) {
      return NextResponse.json({ error: missingTable(oErr.message) ? MIGRATION_HINT : oErr.message }, { status: 500 })
    }
    if (overlap?.length) {
      return NextResponse.json({ error: `해당 기간에 이미 신청·승인된 휴가가 있습니다 (${overlap[0].start_date}~${overlap[0].end_date}).` }, { status: 400 })
    }

    const { data: ins, error } = await admin.from('attendance_leaves').insert({
      employee_id: employeeId, leave_type: leaveType,
      start_date: start, end_date: end,
      reason: str('reason').trim() || null,
    }).select('id').single()
    if (error || !ins) {
      const typeMissing = !!error && /leave_type_check/i.test(error.message) && leaveType === 'unpaid'
      return NextResponse.json({ error: typeMissing ? '무급휴가는 206 마이그레이션 실행 후 신청할 수 있습니다. 인사 · 총무에 알려주세요.' : (error?.message ?? '신청 실패') }, { status: typeMissing ? 400 : 500 })
    }
    const leaveId = ins.id as string
    const what = `${LEAVE_TYPE_LABEL[leaveType] ?? leaveType} ${periodText(start, end)} · ${days}일`

    if (!appr.ready) {
      // 204 미적용 — 기존 1단계 승인. 승인권자에게 "휴가 승인 요청"
      await sendPush(admin, await approverIds(admin, employeeId), {
        kind: 'leave_approve', title: `휴가 승인 요청 — ${myName}`, body: what,
        url: '/hr/leaves', tag: `leave:${leaveId}`,
      })
      return NextResponse.json({ ok: true })
    }

    if (pre.length) {
      const { error: sErr } = await admin.from('attendance_leave_steps').insert(pre.map(p => ({
        leave_id: leaveId, step: p.step, action: p.action, actor_id: employeeId,
        actor_level: myLevel, note: p.action === 'skip' ? skipNote : null,
      })))
      if (sErr) {
        await admin.from('attendance_leaves').delete().eq('id', leaveId)   // 결재선이 안 만들어진 신청은 남기지 않는다
        return NextResponse.json({ error: sErr.message }, { status: 500 })
      }
    }
    const steps: LeaveStep[] = pre.map(p => ({ step: p.step, action: p.action, actor_id: employeeId, actor_level: myLevel, note: null, created_at: now }))

    if (isComplete(steps)) {
      // 3차 권한자 본인 — 1~3차 자동 통과로 즉시 승인 (시안 기준 C). 마스터 계정에 알림만 보낸다
      await admin.from('attendance_leaves').update({ status: 'approved', decided_by: employeeId, decided_at: now }).eq('id', leaveId)
      const { data: masters } = await admin.from('employees').select('id').eq('is_master', true).eq('is_active', true)
      await sendPush(admin, (masters ?? []).map(m => m.id as string).filter(id => id !== employeeId), {
        kind: 'leave_approve', title: `휴가 자동 승인 — ${myName} (최종 결재자)`, body: what,
        url: '/hr/leaves', tag: `leave:${leaveId}`,
      })
      return NextResponse.json({ ok: true, approved: true })
    }

    const next = currentStep(steps)
    if (next) {
      await sendPush(admin, turnPeople(next, myRoster, employeeId), {
        kind: 'leave_approve', title: `휴가 결재 요청 (${stageLabelOf(next, myRoster, steps)}) — ${myName}`, body: what,
        url: '/hr/leaves', tag: `leave:${leaveId}`,
      })
    }
    // 신청자 전결로 넘어간 단계의 권한자에게 사후 알림
    const skipped = pre.filter(p => p.action === 'skip').map(p => p.step)
    if (skipped.length) {
      await sendPush(admin, skipped.flatMap(s => levelPeople(s, myRoster, employeeId)), {
        kind: 'leave_approve', title: `전결로 넘어간 휴가 — ${myName} (${Array.from(new Set(skipped.map(x => stageLabelOf(x, myRoster, steps)))).join(' · ')})`,
        body: `${what} · 전결 사유: ${skipNote}`, url: '/hr/leaves', tag: `leave-skip:${leaveId}`,
      })
    }
    return NextResponse.json({ ok: true })
  }

  if (action === 'proxy_register') {
    if (!isHrAdmin(me)) {
      return NextResponse.json({ error: '휴가 대리 등록은 인사 · 총무 수정 권한이 필요합니다. 권한은 마스터 계정에 요청하세요.' }, { status: 403 })
    }
    const target = str('employee_id')
    const leaveType = str('leave_type') as LeaveType
    const start = str('start_date')
    const end = str('end_date') || start
    if (!target) return NextResponse.json({ error: '직원을 고르세요.' }, { status: 400 })
    if (!LEAVE_TYPES.includes(leaveType)) return NextResponse.json({ error: '휴가 종류가 올바르지 않습니다.' }, { status: 400 })
    if (!DATE_RE.test(start) || !DATE_RE.test(end)) return NextResponse.json({ error: '날짜 형식은 YYYY-MM-DD' }, { status: 400 })
    if (end < start) return NextResponse.json({ error: '종료일이 시작일보다 빠릅니다.' }, { status: 400 })
    if (HALF_DAY_TYPES.includes(leaveType) && start !== end) return NextResponse.json({ error: '반차는 하루만 선택할 수 있습니다.' }, { status: 400 })
    const days = leaveDays({ start_date: start, end_date: end, leave_type: leaveType } as AttendanceLeave,
      undefined, undefined, await loadHolidays(admin, start, end))
    if (days === 0) return NextResponse.json({ error: '선택한 기간에 근무일이 없습니다. 주말과 공휴일은 휴가 일수에서 제외됩니다.' }, { status: 400 })
    const { data: overlap } = await admin.from('attendance_leaves').select('start_date, end_date')
      .eq('employee_id', target).in('status', ['requested', 'approved']).lte('start_date', end).gte('end_date', start).limit(1)
    if (overlap?.length) {
      return NextResponse.json({ error: `해당 기간에 이미 신청 · 승인된 휴가가 있습니다 (${overlap[0].start_date}~${overlap[0].end_date}).` }, { status: 400 })
    }
    const { error } = await admin.from('attendance_leaves').insert({
      employee_id: target, leave_type: leaveType, start_date: start, end_date: end,
      reason: str('reason').trim() || null, status: 'approved',
      decided_by: employeeId, decided_at: now, source: 'proxy', created_by: employeeId,
    })
    if (error) {
      const notReady = /source|created_by|leave_type_check/i.test(error.message)
      return NextResponse.json({ error: notReady ? '대리 등록은 207 마이그레이션 실행 후 사용할 수 있습니다.' : error.message }, { status: notReady ? 400 : 500 })
    }
    return NextResponse.json({ ok: true, days })
  }

  if (action === 'cancel_request' || action === 'cancel_request_withdraw' || action === 'cancel_request_reject') {
    const id = str('id')
    const note = str('note').trim()
    if (!id) return NextResponse.json({ error: 'id가 필요합니다.' }, { status: 400 })
    const { data: leave, error: e1 } = await admin.from('attendance_leaves')
      .select('employee_id, status, leave_type, start_date, end_date, cancel_request_status').eq('id', id).single()
    if (e1) {
      const notReady = /cancel_request/.test(e1.message)
      return NextResponse.json({ error: notReady ? '취소 요청은 208 마이그레이션 실행 후 사용할 수 있습니다. 인사 · 총무에 알려주세요.' : e1.message }, { status: notReady ? 400 : 500 })
    }
    if (leave.status !== 'approved') return NextResponse.json({ error: '승인된 휴가만 취소 요청을 할 수 있습니다. 결재 중인 휴가는 "신청 취소"로 바로 취소하세요.' }, { status: 400 })
    const mine = leave.employee_id === employeeId
    const what = `${LEAVE_TYPE_LABEL[leave.leave_type as LeaveType] ?? '휴가'} ${periodText(leave.start_date, leave.end_date)}`

    if (action === 'cancel_request') {
      if (!mine) return NextResponse.json({ error: '본인 휴가만 취소 요청할 수 있습니다.' }, { status: 403 })
      if (leave.cancel_request_status === 'pending') return NextResponse.json({ error: '이미 취소 요청 중입니다.' }, { status: 400 })
      if (!note) return NextResponse.json({ error: '취소 사유를 입력하세요.' }, { status: 400 })
      const { error } = await admin.from('attendance_leaves').update({
        cancel_request_status: 'pending', cancel_requested_at: now, cancel_request_note: note,
        cancel_request_reply: null, cancel_replied_by: null, cancel_replied_at: null,
      }).eq('id', id).eq('status', 'approved')
      if (error) return NextResponse.json({ error: error.message }, { status: 500 })
      // 인사·총무 수정 권한자(마스터 포함)에게 알림 — 승인된 휴가 취소는 인사·총무가 한다(2026-10-12 결정)
      const { data: emps } = await admin.from('employees').select('id, is_master, permissions, role, work_end').eq('is_active', true).not('login_id', 'is', null)
      const today = now.slice(0, 10)
      const hr = ((emps ?? []) as { id: string; is_master: boolean | null; permissions: Record<string, string> | null; role: string | null; work_end: string | null }[])
        .filter(e => e.id !== employeeId && !(e.work_end && e.work_end < today))
        .filter(e => e.is_master || e.permissions?.hr === 'edit' || (!e.permissions && e.role === 'admin'))
        .map(e => e.id)
      await sendPush(admin, hr, {
        kind: 'leave_approve', title: `휴가 취소 요청 — ${myName}`, body: `${what} · 사유: ${note}`,
        url: '/hr/leaves', tag: `leave-cancel-req:${id}`,
      })
      return NextResponse.json({ ok: true })
    }
    if (action === 'cancel_request_withdraw') {
      if (!mine) return NextResponse.json({ error: '본인 요청만 철회할 수 있습니다.' }, { status: 403 })
      if (leave.cancel_request_status !== 'pending') return NextResponse.json({ error: '요청 중인 취소 요청이 없습니다.' }, { status: 400 })
      const { error } = await admin.from('attendance_leaves').update({
        cancel_request_status: null, cancel_requested_at: null, cancel_request_note: null,
      }).eq('id', id).eq('cancel_request_status', 'pending')
      if (error) return NextResponse.json({ error: error.message }, { status: 500 })
      return NextResponse.json({ ok: true })
    }
    // cancel_request_reject
    if (!isHrAdmin(me)) {
      return NextResponse.json({ error: '취소 요청 반려는 인사 · 총무 수정 권한이 필요합니다. 권한은 마스터 계정에 요청하세요.' }, { status: 403 })
    }
    if (leave.cancel_request_status !== 'pending') return NextResponse.json({ error: '요청 중인 취소 요청이 없습니다. 화면을 새로고침하세요.' }, { status: 400 })
    if (!note) return NextResponse.json({ error: '반려 사유를 입력하세요.' }, { status: 400 })
    const { error } = await admin.from('attendance_leaves').update({
      cancel_request_status: 'rejected', cancel_request_reply: note, cancel_replied_by: employeeId, cancel_replied_at: now,
    }).eq('id', id).eq('cancel_request_status', 'pending')
    if (error) return NextResponse.json({ error: error.message }, { status: 500 })
    return NextResponse.json({ ok: true })
  }

  if (action === 'cancel') {
    const id = str('id')
    if (!id) return NextResponse.json({ error: 'id가 필요합니다.' }, { status: 400 })
    const { data: leave, error: e1 } = await admin.from('attendance_leaves')
      .select('employee_id, status').eq('id', id).single()
    if (e1) return NextResponse.json({ error: e1.message }, { status: 500 })
    const mine = leave.employee_id === employeeId
    const hrAdmin = isHrAdmin(me)
    const canCancel = (mine && leave.status === 'requested') ||
      (hrAdmin && ['requested', 'approved'].includes(leave.status))
    if (!canCancel) {
      return NextResponse.json({ error: '취소할 수 없습니다. 본인의 진행 중인 신청만 취소 가능하며, 승인된 건은 인사·총무에 요청하세요.' }, { status: 403 })
    }
    // 승인된 건을 되돌리는 것은 나중에 근거를 찾게 되므로 사유를 남긴다
    const note = str('note').trim()
    if (leave.status === 'approved' && !note) {
      return NextResponse.json({ error: '승인된 휴가를 취소하려면 사유를 입력하세요.' }, { status: 400 })
    }
    const { error } = await admin.from('attendance_leaves').update({
      status: 'canceled', decided_by: employeeId, decided_at: now,
      ...(note ? { decide_note: note } : {}),
    }).eq('id', id)
    if (error) return NextResponse.json({ error: error.message }, { status: 500 })
    // 직원의 취소 요청이 있었다면 "처리됨"으로 닫는다(208 미적용이면 조용히 건너뜀)
    if (leave.status === 'approved') {
      await admin.from('attendance_leaves').update({ cancel_request_status: 'done', cancel_replied_by: employeeId, cancel_replied_at: now })
        .eq('id', id).eq('cancel_request_status', 'pending')
    }
    return NextResponse.json({ ok: true })
  }

  if (action === 'approve' || action === 'reject' || action === 'proxy') {
    const id = str('id')
    if (!id) return NextResponse.json({ error: 'id가 필요합니다.' }, { status: 400 })
    const note = str('note').trim()
    const { data: leave, error: e1 } = await admin.from('attendance_leaves')
      .select('employee_id, status, leave_type, start_date, end_date').eq('id', id).single()
    if (e1) return NextResponse.json({ error: e1.message }, { status: 500 })
    if (leave.status !== 'requested') {
      return NextResponse.json({ error: '진행 중인 신청이 아닙니다. 화면을 새로고침하세요.' }, { status: 400 })
    }
    const applicantId = leave.employee_id as string
    if (applicantId === employeeId) {
      return NextResponse.json({ error: '본인 신청은 본인이 결재할 수 없습니다.' }, { status: 403 })
    }

    const appr = await loadApprovalCtx(admin)
    if (!appr.ready) {
      // 204 미적용 — 기존 1단계 승인
      if (action === 'proxy') return NextResponse.json({ error: '전결은 204 마이그레이션 적용 후 사용할 수 있습니다.' }, { status: 400 })
      if (!isManagerLike(me)) return NextResponse.json({ error: '승인 권한이 없습니다.' }, { status: 403 })
      const { error } = await admin.from('attendance_leaves').update({
        status: action === 'approve' ? 'approved' : 'rejected',
        decided_by: employeeId, decided_at: now, decide_note: note || null,
      }).eq('id', id).eq('status', 'requested')
      if (error) return NextResponse.json({ error: error.message }, { status: 500 })
      return NextResponse.json({ ok: true })
    }

    const myLevel = appr.levelFor(employeeId, applicantId)   // 215 — 신청자 결재선에서 내 단계
    const roster = appr.rosterFor(applicantId)
    let steps: LeaveStep[]
    try { steps = (await loadSteps(admin, [id])).get(id) ?? [] }
    catch (e) { return NextResponse.json({ error: (e as Error).message }, { status: 500 }) }
    const acts = leaveActions({ applicantId, status: leave.status, steps, myId: employeeId, myLevel, roster })
    const s = currentStep(steps)
    if (!myLevel || !s) {
      const line = appr.linesReady ? appr.lineName(applicantId) : null
      return NextResponse.json({ error: appr.linesReady
        ? `이 직원(${line ?? '결재선 없음'})의 휴가 결재자가 아닙니다. 결재선은 계정 관리 › 휴가 결재선에서 마스터 계정이 정합니다.`
        : '휴가 결재 권한이 없습니다. 결재 단계는 계정 관리 화면에서 마스터 계정이 지정합니다.' }, { status: 403 })
    }
    if (action === 'approve' && !acts.approve) {
      return NextResponse.json({ error: `지금은 ${stageLabelOf(s, roster, steps)} 결재 단계입니다. 이 단계 이상 결재자만 승인할 수 있습니다${s === 3 && myLevel === 2 ? ' — 최종 결재자가 부재 중이면 "최종 전결"을 쓰세요' : ''}.` }, { status: 403 })
    }
    if (action === 'proxy') {
      if (!acts.proxy) return NextResponse.json({ error: '최종 전결은 최종 결재 단계에서 바로 앞 단계(2차) 결재자만 할 수 있습니다.' }, { status: 403 })
      if (!note) return NextResponse.json({ error: '전결 사유를 입력하세요 (예: 부사장님 출장).' }, { status: 400 })
    }
    if (action === 'reject' && !acts.reject) {
      return NextResponse.json({ error: `지금은 ${stageLabelOf(s, roster, steps)} 결재 단계입니다. 이 단계를 처리할 권한이 없습니다.` }, { status: 403 })
    }

    const add: { step: number; action: string; note: string | null }[] =
      action === 'approve' ? stepsToApprove(steps, myLevel).map(st => ({ step: st, action: 'approve', note: null }))
      : action === 'proxy' ? [{ step: 3, action: 'proxy', note }]
      : [{ step: s, action: 'reject', note: note || null }]
    const { error: sErr } = await admin.from('attendance_leave_steps').insert(add.map(a => ({
      leave_id: id, step: a.step, action: a.action, actor_id: employeeId, actor_level: myLevel, note: a.note,
    })))
    if (sErr) {
      const dup = /duplicate|unique/i.test(sErr.message)
      return NextResponse.json({ error: dup ? '다른 결재자가 먼저 처리했습니다. 화면을 새로고침하세요.' : sErr.message }, { status: dup ? 409 : 500 })
    }
    const after: LeaveStep[] = [...steps, ...add.map(a => ({
      step: a.step as 1 | 2 | 3, action: a.action as LeaveStep['action'], actor_id: employeeId,
      actor_level: myLevel, note: a.note, created_at: now,
    }))]

    const { data: who } = await admin.from('employees').select('name').eq('id', applicantId).maybeSingle()
    const what = `${who?.name ?? ''} ${LEAVE_TYPE_LABEL[leave.leave_type as LeaveType] ?? '휴가'} ${periodText(leave.start_date, leave.end_date)}`

    if (action === 'reject') {
      await admin.from('attendance_leaves').update({
        status: 'rejected', decided_by: employeeId, decided_at: now, decide_note: note || null,
      }).eq('id', id).eq('status', 'requested')
      return NextResponse.json({ ok: true })
    }
    if (isComplete(after)) {
      await admin.from('attendance_leaves').update({
        status: 'approved', decided_by: employeeId, decided_at: now,
      }).eq('id', id).eq('status', 'requested')
      if (action === 'proxy') {
        // 3차 전결 — 3차 권한자에게 사후 알림
        await sendPush(admin, levelPeople(3, roster, applicantId).filter(p => p !== employeeId), {
          kind: 'leave_approve', title: `최종 전결 처리됨 — ${myName}`, body: `${what} · 전결 사유: ${note}`,
          url: '/hr/leaves', tag: `leave-proxy:${id}`,
        })
      }
      return NextResponse.json({ ok: true, approved: true })
    }
    const next = currentStep(after)
    if (next) {
      await sendPush(admin, turnPeople(next, roster, applicantId), {
        kind: 'leave_approve', title: `휴가 결재 요청 (${stageLabelOf(next, roster, after)}) — ${who?.name ?? ''}`, body: what,
        url: '/hr/leaves', tag: `leave:${id}`,
      })
    }
    return NextResponse.json({ ok: true, next_step: next })
  }

  return NextResponse.json({ error: '알 수 없는 action' }, { status: 400 })
}
