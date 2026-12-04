import { NextRequest, NextResponse } from 'next/server'
import { createAdminClient } from '@/lib/supabase-server'
import { getCurrentUser } from '@/lib/user-role'
import { kstToday, monthRange, type HolidayMap } from '@/lib/attendance'
import type { ScheduleEvent } from '@/lib/schedule'
import { eventsAsSchedule, loadEvents, viewerOf as scheduleViewerOf } from '@/lib/schedule-events-server'
import { canWriteProject } from '@/lib/projects'
import { viewerOf } from '@/lib/projects-server'

export const dynamic = 'force-dynamic'

// 프로젝트 일정 (1601 — docs/project-track.md) — 직접 등록 일정(schedule_events, 1500) 중 이 프로젝트에 붙은 것
// GET ?month=YYYY-MM — 캘린더 부품(components/schedule/CalendarView)과 같은 모양: 공휴일 + 이 프로젝트 일정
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
  const [{ data: hols }, evRes] = await Promise.all([
    admin.from('attendance_holidays').select('holiday_date, name').gte('holiday_date', mStart).lte('holiday_date', mEnd),
    eventIds.length
      ? loadEvents(admin, sv, { from: mStart, to: mEnd, includeCancelled: true, ids: eventIds.slice(0, 300) })
      : Promise.resolve({ ready: true, events: [] }),
  ])
  const holidays: HolidayMap = {}
  for (const h of hols ?? []) holidays[h.holiday_date as string] = h.name as string
  const events: ScheduleEvent[] = Object.entries(holidays).map(([date, name]) => ({ kind: 'holiday', date, title: name }))
  events.push(...eventsAsSchedule(evRes.events))
  return NextResponse.json({
    month, today: kstToday(), holidays, events, showMoney: false,
    eventsReady: ready, canCreate, myId: me.employeeId, hint,
  })
}
