import { NextRequest, NextResponse } from 'next/server'
import { createAdminClient } from '@/lib/supabase-server'
import { getCurrentUser } from '@/lib/user-role'
import { kstToday, leaveDays, leavePeriodText, monthRange, type AttendanceLeave, type HolidayMap, type LeaveType } from '@/lib/attendance'
import { expandRules, partTimePeriods, type PartTimeRow, type RuleRow, type ScheduleEvent } from '@/lib/schedule'
import { eventsAsSchedule, loadEvents, viewerOf as scheduleViewerOf } from '@/lib/schedule-events-server'
import { canWriteProject } from '@/lib/projects'
import { viewerOf } from '@/lib/projects-server'

export const dynamic = 'force-dynamic'

// 프로젝트 일정 (1601 — docs/project-track.md) — 직접 등록 일정(schedule_events, 1500) 중 이 프로젝트에 붙은 것
// GET ?month=YYYY-MM — 캘린더 부품(components/schedule/CalendarView)과 같은 모양: 공휴일 + 이 프로젝트 일정(project=true) + 관련 인원의 일정
//                      2026-12-08 사용자 요청 "관련 인원의 일정과 이 프로젝트 일정만": 관련 인원 = 담당 · 참여 인원 · 만든 사람.
//                      관련 인원의 휴가(다른 사람은 승인분만) · 아르바이트 근무기간 · 그 사람 규칙 일정 · 그 사람이 등록했거나 관련 인원인 직접 등록 일정.
//                      관련 인원이 없는 회사 전체 일정(규칙 · 직접 등록)은 싣지 않는다. 회계 관련(대출 · 세무 · 급여 · 회계 전용 규칙 · 금액) · 생일도 싣지 않는다
// GET ?list=1        — 일정표: 이 프로젝트 일정 전부(취소 포함, 날짜순)
// 보이는 범위 · 수정 권한은 일정 규칙 그대로(canSeeEvent · canEditEvent). 등록 = 프로젝트 참여자 · 마스터.

const UUID_RE = /^[0-9a-f-]{36}$/i

export async function GET(req: NextRequest, { params }: { params: { id: string } }) {
  const me = await getCurrentUser()
  if (!me) return NextResponse.json({ error: '로그인이 필요합니다.' }, { status: 401 })
  if (!UUID_RE.test(params.id)) return NextResponse.json({ error: '잘못된 주소입니다.' }, { status: 400 })
  const admin = createAdminClient()
  const sp = req.nextUrl.searchParams

  const [{ data: p }, { data: mem }, idsRes] = await Promise.all([
    admin.from('projects').select('id, owner_id, created_by, deleted_at').eq('id', params.id).maybeSingle(),
    admin.from('project_members').select('employee_id').eq('project_id', params.id),
    admin.from('schedule_events').select('id').eq('project_id', params.id).limit(2000),
  ])
  if (!p || p.deleted_at) return NextResponse.json({ error: '프로젝트를 찾지 못했습니다.' }, { status: 404 })
  const pv = viewerOf(me)
  const sv = scheduleViewerOf(me)
  // 1601 미적용이면 일정 칸이 없다 — 안내만
  const ready = !idsRes.error
  const eventIds = ready ? (idsRes.data ?? []).map(r => r.id as string) : []
  const canCreate = ready && !sv.parttime && !!me.employeeId
    && canWriteProject(pv, p as { owner_id: string | null; created_by: string | null }, (mem ?? []).map(m => m.employee_id as string))
  const hint = ready ? null : '1601 마이그레이션(프로젝트 일정)을 실행하면 프로젝트 일정을 등록할 수 있습니다.'

  if (sp.get('list')) {
    const res = eventIds.length
      ? await loadEvents(admin, sv, { from: '0001-01-01', to: '9999-12-31', includeCancelled: true, ids: eventIds.slice(0, 300) })
      : { ready: true, events: [] }
    return NextResponse.json({ ready, hint, canCreate, today: kstToday(), events: res.events })
  }

  const month = sp.get('month') ?? kstToday().slice(0, 7)
  if (!/^\d{4}-\d{2}$/.test(month)) return NextResponse.json({ error: 'month 형식은 YYYY-MM' }, { status: 400 })
  const [mStart, mEnd] = monthRange(month)
  const partViewer = sv.parttime   // 아르바이트는 본인 관련만(2026-11-30 결정) — 회사 일정을 넓혀 주지 않는다
  // 관련 인원 (2026-12-08) — 담당 · 참여 인원 · 만든 사람
  const related = new Set([p.owner_id, p.created_by, ...(mem ?? []).map(m => m.employee_id)].filter((x): x is string => !!x))
  const relatedIds = Array.from(related)
  const NONE = '00000000-0000-0000-0000-000000000000'

  // 관련 인원 일정 (2026-12-08 — 2026-12-04 '회사 일정 함께'를 좁힘): 휴가 · 아르바이트 근무기간 · 규칙 일정은 관련 인원 것만.
  // 회계 관련은 뺀다 — 대출 상환 · 세무 · 급여 규칙 · 회계 전용(finance_only) 규칙, 금액은 싣지 않는다. 생일도 싣지 않는다.
  const [{ data: hols }, leavesRes, ptRes, rulesRes, evRes] = await Promise.all([
    admin.from('attendance_holidays').select('holiday_date, name').gte('holiday_date', mStart).lte('holiday_date', mEnd),
    (() => {
      // 다른 직원 휴가는 승인분만, 본인 휴가는 승인 대기도 (2026-12-07 사용자 결정 — 내 일정 캘린더와 같은 기준)
      const myId = me.employeeId ?? '00000000-0000-0000-0000-000000000000'
      let q = admin.from('attendance_leaves').select('id, employee_id, leave_type, start_date, end_date, status')
        .or(`status.eq.approved,and(status.eq.requested,employee_id.eq.${myId})`).lte('start_date', mEnd).gte('end_date', mStart)
        .in('employee_id', relatedIds.length ? relatedIds : [NONE])
      if (partViewer) q = q.eq('employee_id', myId)
      return q
    })(),
    partViewer
      ? Promise.resolve({ data: [] as PartTimeRow[], error: null })
      : admin.from('employees').select('id, name, work_start, work_end').eq('employment_type', 'parttime').eq('is_active', true)
          .in('id', relatedIds.length ? relatedIds : [NONE]),
    partViewer
      ? Promise.resolve({ data: [] as RuleRow[], error: null })
      : admin.from('schedule_rules')
          .select('id, title, category, repeat_kind, repeat_day, repeat_month, on_date, end_date, holiday_shift, amount, employee_id, finance_only, active, memo')
          .eq('active', true).eq('finance_only', false).not('category', 'in', '(payroll,tax)')
          .in('employee_id', relatedIds.length ? relatedIds : [NONE]),
    loadEvents(admin, sv, { from: mStart, to: mEnd, includeCancelled: true }),
  ])
  const holidays: HolidayMap = {}
  for (const h of hols ?? []) holidays[h.holiday_date as string] = h.name as string
  const events: ScheduleEvent[] = Object.entries(holidays).map(([date, name]) => ({ kind: 'holiday', date, title: name }))

  const leaveRows = (leavesRes.data ?? []) as { employee_id: string; leave_type: string; start_date: string; end_date: string; status: string }[]
  const ruleRows = ((rulesRes.data ?? []) as RuleRow[]).filter(r => r.repeat_kind !== 'once')
  const nameById = new Map<string, string>()
  const needNames = Array.from(new Set([...leaveRows.map(l => l.employee_id), ...ruleRows.map(r => r.employee_id).filter(Boolean) as string[]]))
  for (let i = 0; i < needNames.length; i += 150) {
    const { data: emps } = await admin.from('employees').select('id, name').in('id', needNames.slice(i, i + 150))
    for (const e of emps ?? []) nameById.set(e.id as string, e.name as string)
  }
  // 휴가 — 인사 · 총무 수정 권한자와 본인에게만 종류, 그 밖에는 "휴가"로만(2026-11-30 겹침 확인과 같은 기준). 사유는 싣지 않는다
  const LABEL: Record<string, string> = { annual: '연차', half_am: '오전 반차', half_pm: '오후 반차', half: '반차', sick: '병가', official: '공가', unpaid: '무급휴가', other: '휴가' }
  for (const l of leaveRows) {
    const own = l.employee_id === me.employeeId
    const showType = sv.hrEdit || own
    events.push({
      kind: l.status === 'approved' ? 'leave' : 'leave_pending',
      date: l.start_date, endDate: l.end_date, workDaysOnly: true, mine: own,
      title: showType ? (LABEL[l.leave_type] ?? '휴가') : '휴가',
      who: nameById.get(l.employee_id) ?? null,
      note: showType
        ? leavePeriodText({ start_date: l.start_date, end_date: l.end_date, leave_type: l.leave_type as LeaveType },
            leaveDays({ start_date: l.start_date, end_date: l.end_date, leave_type: l.leave_type } as AttendanceLeave, undefined, undefined, holidays))
        : (l.status === 'approved' ? null : '승인 대기'),
    })
  }
  events.push(...partTimePeriods((ptRes.data ?? []) as PartTimeRow[], month))
  if (!rulesRes.error) events.push(...expandRules(ruleRows, month, holidays, nameById).map(e => ({ ...e, amount: null })))

  const projectIds = new Set(eventIds)
  // 직접 등록 일정: 이 프로젝트 일정 + 관련 인원이 등록했거나 관련 인원으로 들어간 일정(보이는 범위는 일정 규칙 그대로)
  const relEvents = evRes.events.filter(e => projectIds.has(e.id)
    || (!!e.created_by && related.has(e.created_by)) || e.attendees.some(a => related.has(a.id)))
  events.push(...eventsAsSchedule(relEvents).map(e => ({ ...e, project: !!e.eventId && projectIds.has(e.eventId) })))

  return NextResponse.json({
    month, today: kstToday(), holidays, events, showMoney: false,
    eventsReady: ready, canCreate, myId: me.employeeId, hint,
  })
}
