import { NextRequest, NextResponse } from 'next/server'
import { createAdminClient } from '@/lib/supabase-server'
import { getCurrentUser } from '@/lib/user-role'
import { kstToday, leaveDays, leavePeriodText, monthRange, type AttendanceLeave, type HolidayMap, type LeaveType } from '@/lib/attendance'
import { expandRules, type RuleRow, type ScheduleEvent } from '@/lib/schedule'
import { eventsAsSchedule, loadEvents, viewerOf } from '@/lib/schedule-events-server'

export const dynamic = 'force-dynamic'

// 내 일정 캘린더 — GET ?month=YYYY-MM (내 업무, 전원 · 스케줄러 1500, docs/scheduler-track.md)
// 보이는 것: 공휴일 · 내 휴가 · 직접 등록 일정(공개 범위 안) · 전체 공개 규칙 일정(급여일 · 회사 행사 등, finance_only 제외).
// 다른 직원의 휴가는 이름 + '휴가'만(peer_leave — 승인분만, 종류 · 일수 · 사유 · 결재 없음, 상세 링크 없음. 2026-12-07 사용자 결정:
// 전 직원 휴가 목록은 권한자만 보되 업무 공백은 알 수 있게). 생일 · 아르바이트 기간 · 대출 · 세무는 싣지 않는다(/api/schedule 에서만).
// 아르바이트는 본인 관련만(2026-11-30 사용자 결정): 공휴일 · 내 휴가 · 내가 관련된 직접 등록 일정. 규칙 일정 없음.

export async function GET(req: NextRequest) {
  const me = await getCurrentUser()
  if (!me) return NextResponse.json({ error: '로그인이 필요합니다.' }, { status: 401 })
  const month = req.nextUrl.searchParams.get('month') ?? kstToday().slice(0, 7)
  if (!/^\d{4}-\d{2}$/.test(month)) return NextResponse.json({ error: 'month 형식은 YYYY-MM' }, { status: 400 })

  const admin = createAdminClient()
  const [mStart, mEnd] = monthRange(month)
  const v = viewerOf(me)

  const [{ data: hols }, leavesRes, rulesRes, evRes, peerRes] = await Promise.all([
    admin.from('attendance_holidays').select('holiday_date, name').gte('holiday_date', mStart).lte('holiday_date', mEnd),
    me.employeeId
      ? admin.from('attendance_leaves').select('id, leave_type, start_date, end_date, status')
          .eq('employee_id', me.employeeId).in('status', ['approved', 'requested']).lte('start_date', mEnd).gte('end_date', mStart)
      : Promise.resolve({ data: [] as Record<string, unknown>[], error: null }),
    v.parttime
      ? Promise.resolve({ data: [] as RuleRow[], error: null })
      : admin.from('schedule_rules')
          .select('id, title, category, repeat_kind, repeat_day, repeat_month, on_date, end_date, holiday_shift, amount, employee_id, finance_only, active, memo')
          .eq('active', true).eq('finance_only', false),
    loadEvents(admin, v, { from: mStart, to: mEnd, includeCancelled: true }),
    // 동료 휴가 — 아르바이트에게는 싣지 않는다(본인 관련만, 2026-11-30 결정)
    v.parttime
      ? Promise.resolve({ data: [] as Record<string, unknown>[], error: null })
      : admin.from('attendance_leaves').select('employee_id, start_date, end_date')
          .eq('status', 'approved').lte('start_date', mEnd).gte('end_date', mStart)
          .neq('employee_id', me.employeeId ?? '00000000-0000-0000-0000-000000000000'),
  ])

  const holidays: HolidayMap = {}
  for (const h of hols ?? []) holidays[h.holiday_date as string] = h.name as string
  const events: ScheduleEvent[] = Object.entries(holidays).map(([date, name]) => ({ kind: 'holiday', date, title: name }))

  const LABEL: Record<string, string> = { annual: '연차', half_am: '오전 반차', half_pm: '오후 반차', half: '반차', sick: '병가', official: '공가', unpaid: '무급휴가', other: '휴가' }
  for (const l of leavesRes.data ?? []) {
    events.push({
      kind: l.status === 'approved' ? 'leave' : 'leave_pending',
      date: l.start_date as string, endDate: l.end_date as string,
      title: `내 ${LABEL[l.leave_type as string] ?? '휴가'}`, workDaysOnly: true, mine: true,
      note: leavePeriodText(
        { start_date: l.start_date as string, end_date: l.end_date as string, leave_type: l.leave_type as LeaveType },
        leaveDays({ start_date: l.start_date, end_date: l.end_date, leave_type: l.leave_type } as AttendanceLeave, undefined, undefined, holidays)),
      href: v.parttime ? '/me?tab=attendance' : '/me?tab=leave',
    })
  }
  // 동료 휴가 — 이름 + '휴가'만. 반차도 하루 칸에 '휴가'(종류를 드러내지 않음)
  const peers = (peerRes.data ?? []) as { employee_id: string; start_date: string; end_date: string }[]
  if (peers.length) {
    const ids = Array.from(new Set(peers.map(p => p.employee_id)))
    const names = new Map<string, string>()
    for (let i = 0; i < ids.length; i += 150) {
      const { data: emps } = await admin.from('employees').select('id, name').in('id', ids.slice(i, i + 150))
      for (const e of emps ?? []) names.set(e.id as string, e.name as string)
    }
    for (const p of peers) {
      events.push({ kind: 'peer_leave', date: p.start_date, endDate: p.end_date, title: '휴가', who: names.get(p.employee_id) ?? null, workDaysOnly: true, mine: false })
    }
  }
  // 규칙 일정 — 금액은 싣지 않는다(일반 직원 화면), 대상 직원 이름도 생략
  if (!rulesRes.error) {
    // 대상 직원이 나인 규칙 = 내 일정, 대상 없는 규칙 = 회사 공통(forAll), 다른 직원 대상 = 그 밖(요약 카드에는 안 보임, 2026-12-09)
    const rules = ((rulesRes.data ?? []) as RuleRow[]).filter(r => r.repeat_kind !== 'once')
    const tag = (rs: RuleRow[], extra: Partial<ScheduleEvent>) =>
      expandRules(rs, month, holidays).map(e => ({ ...e, amount: null, who: null, ...extra }))
    events.push(
      ...tag(rules.filter(r => !r.employee_id), { forAll: true }),
      ...tag(rules.filter(r => !!r.employee_id && r.employee_id === me.employeeId), { mine: true }),
      ...tag(rules.filter(r => !!r.employee_id && r.employee_id !== me.employeeId), {}),
    )
  }
  events.push(...eventsAsSchedule(evRes.events))

  return NextResponse.json({
    month, today: kstToday(), holidays, events, showMoney: false,
    eventsReady: evRes.ready, canCreate: !v.parttime && !!me.employeeId, parttime: v.parttime,
  })
}
