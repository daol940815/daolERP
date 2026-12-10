import { NextResponse } from 'next/server'
import { createAdminClient } from '@/lib/supabase-server'
import { getCurrentUser } from '@/lib/user-role'
import {
  PROJECT_COLS, addDays, elapsedRatio, isParticipant, kstToday, progressVerdict,
  type ProjectRow,
} from '@/lib/projects'
import { HINT_1600, inChunks, isMissing1600, loadProjectExtras, loadTodoPhases, viewerOf } from '@/lib/projects-server'
import { phaseStats } from '@/lib/project-templates'
import { loadEvents, viewerOf as scheduleViewerOf } from '@/lib/schedule-events-server'

export const dynamic = 'force-dynamic'

// 프로젝트 내역 › 진행 현황(첫 화면, 2026-12-08 사용자 요청 — 시안 docs/mockups/프로젝트내역_첫화면_일정진행_시안.html)
// 금액은 싣지 않는다(목록 · 금액 탭). 일정 · 할 일 · 기간에서 진행률 · 판정을 계산한다(lib/projects.ts progressVerdict).
// 일정은 schedule_events.project_id(1601) — 공개 범위는 일정 규칙 그대로(loadEvents · canSeeEvent). 1601 미적용이면 일정 없이.
// 할 일은 지우지 않은 것 전부(완료 포함 — 진행률 계산), 화면 목록에는 열린 것만 쓴다.

export async function GET() {
  const me = await getCurrentUser()
  if (!me) return NextResponse.json({ error: '로그인이 필요합니다.' }, { status: 401 })
  const admin = createAdminClient()
  const v = viewerOf(me)
  const today = kstToday()

  const { data, error } = await admin.from('projects').select(PROJECT_COLS).is('deleted_at', null).order('start_date').limit(1000)
  if (error) {
    if (isMissing1600(error.message)) return NextResponse.json({ ready: false, hint: HINT_1600, projects: [], events: [], todos: [], today })
    return NextResponse.json({ error: error.message }, { status: 500 })
  }
  const rows = (data ?? []) as ProjectRow[]
  const ids = rows.map(r => r.id)

  const [members, todos, evIdRows] = await Promise.all([
    inChunks(ids, async part => ((await admin.from('project_members').select('project_id, employee_id').in('project_id', part)).data ?? []) as { project_id: string; employee_id: string }[]),
    inChunks(ids, async part => ((await admin.from('project_todos').select('id, project_id, title, assignee_id, due_date, done_at, sort')
      .in('project_id', part).is('deleted_at', null).limit(5000)).data ?? []) as { id: string; project_id: string; title: string; assignee_id: string | null; due_date: string | null; done_at: string | null; sort: number }[]),
    inChunks(ids, async part => {
      const r = await admin.from('schedule_events').select('id, project_id').in('project_id', part).is('cancelled_at', null).limit(5000)
      return r.error ? [] : ((r.data ?? []) as { id: string; project_id: string }[])
    }),
  ])
  // 지금 단계(1603) — 미적용이면 없음
  const [extras, todoPhase] = await Promise.all([loadProjectExtras(admin, ids), loadTodoPhases(admin, ids)])
  const projOfEvent = new Map(evIdRows.map(r => [r.id, r.project_id]))
  const sv = scheduleViewerOf(me)
  const evs = await inChunks(Array.from(projOfEvent.keys()), async part =>
    (await loadEvents(admin, sv, { from: '0001-01-01', to: '9999-12-31', ids: part })).events)
  const events = evs.map(e => ({
    id: e.id, project_id: projOfEvent.get(e.id)!, title: e.title, start_date: e.start_date, end_date: e.end_date,
    all_day: e.all_day, start_time: e.start_time, end_time: e.end_time, location: e.location,
  })).sort((a, b) => a.start_date.localeCompare(b.start_date) || (a.start_time ?? '').localeCompare(b.start_time ?? ''))

  const empIds = Array.from(new Set([...rows.map(r => r.owner_id), ...todos.map(t => t.assignee_id)].filter((x): x is string => !!x)))
  const emps = await inChunks(empIds, async part => ((await admin.from('employees').select('id, name').in('id', part)).data ?? []) as { id: string; name: string }[])
  const empName = new Map(emps.map(e => [e.id, e.name]))

  const memberMap = new Map<string, string[]>()
  for (const m of members) memberMap.set(m.project_id, [...(memberMap.get(m.project_id) ?? []), m.employee_id])
  const todoMap = new Map<string, typeof todos>()
  for (const t of todos) todoMap.set(t.project_id, [...(todoMap.get(t.project_id) ?? []), t])
  const eventMap = new Map<string, typeof events>()
  for (const e of events) eventMap.set(e.project_id, [...(eventMap.get(e.project_id) ?? []), e])
  const tomorrow = addDays(today, 1)

  const projects = rows.map(p => {
    const ts = todoMap.get(p.id) ?? []
    const open = ts.filter(t => !t.done_at)
    const t = {
      total: ts.length,
      done: ts.length - open.length,
      overdue: open.filter(x => x.due_date && x.due_date < today).length,
      soon: open.filter(x => x.due_date && x.due_date >= today && x.due_date <= tomorrow).length,   // 오늘 · 내일 마감(하루 전 경고)
    }
    const nextEv = (eventMap.get(p.id) ?? []).find(e => e.end_date >= today) ?? null
    const nextTodo = open.filter(x => x.due_date && x.due_date >= today).sort((a, b) => a.due_date!.localeCompare(b.due_date!))[0] ?? null
    const mem = memberMap.get(p.id) ?? []
    const ph = phaseStats(extras?.get(p.id)?.phases ?? [], ts.map(x => ({ phase_key: todoPhase.get(x.id) ?? null, done_at: x.done_at })), today)
    const curIdx = ph.findIndex(x => x.current)
    return {
      id: p.id, name: p.name, kind: p.kind, round: p.round, series_id: p.series_id, start_date: p.start_date, end_date: p.end_date,
      closed_at: p.closed_at, customer_label: p.customer_label,
      owner_name: p.owner_id ? empName.get(p.owner_id) ?? null : null,
      member_count: new Set([...mem, p.owner_id].filter(Boolean)).size,
      mine: isParticipant(v, p, mem),
      todo: t,
      stage: ph.length && !p.closed_at ? (curIdx >= 0 ? { name: ph[curIdx].name, index: curIdx + 1, count: ph.length } : { name: '단계 모두 끝남', index: ph.length, count: ph.length }) : null,
      elapsed: elapsedRatio(p, today),
      verdict: progressVerdict(p, t, today),
      phase: p.closed_at ? 'done' : today < p.start_date ? 'prep' : today > (p.end_date ?? p.start_date) ? 'wait' : 'run',
      next: nextEv
        ? { type: 'event' as const, id: nextEv.id, title: nextEv.title, date: nextEv.start_date < today ? today : nextEv.start_date, start_time: nextEv.all_day ? null : nextEv.start_time }
        : nextTodo ? { type: 'todo' as const, id: nextTodo.id, title: nextTodo.title, date: nextTodo.due_date!, start_time: null } : null,
    }
  })
  const openTodos = todos.filter(t => !t.done_at && t.due_date).map(t => ({
    id: t.id, project_id: t.project_id, title: t.title, due_date: t.due_date!, assignee_id: t.assignee_id,
    assignee_name: t.assignee_id ? empName.get(t.assignee_id) ?? null : null,
  })).sort((a, b) => a.due_date.localeCompare(b.due_date))

  return NextResponse.json({ ready: true, today, myId: me.employeeId, projects, events, todos: openTodos })
}
