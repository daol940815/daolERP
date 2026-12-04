import { NextRequest, NextResponse } from 'next/server'
import { createAdminClient } from '@/lib/supabase-server'
import { getCurrentUser } from '@/lib/user-role'
import { kstToday, monthRange } from '@/lib/attendance'
import {
  EVENT_CATEGORIES, EVENT_COLS, SLOT_LABEL, canEditEvent, canSeeEvent, eventWhen, hhmm, reminderSlots, timesOverlap,
  type EventCategory, type EventRow, type EventVisibility,
} from '@/lib/schedule-events'
import { EVENTS_HINT, eventsMissing, immediateText, loadEvents, notifyEvent, viewerOf } from '@/lib/schedule-events-server'
import type { HolidayMap } from '@/lib/attendance'
import { canWriteProject } from '@/lib/projects'
import { systemPost, viewerOf as projectViewerOf } from '@/lib/projects-server'

export const dynamic = 'force-dynamic'

// 직접 등록 일정 (schedule_events, 1500 — docs/scheduler-track.md)
// 미들웨어: 내 업무(전원). 공개 범위 · 수정 권한은 여기서 판정한다(lib/schedule-events canSeeEvent · canEditEvent).
// GET  ?from&to               — 기간 목록(보는 사람에게 공개된 것, &cancelled=1 이면 취소 포함)
//      ?id=                   — 상세(관련 인원 · 변경 이력 · 알림 기록/예정 · 알림 꺼진 사람)
//      ?people=1              — 관련 인원 고르기용 재직 직원 목록(로그인 계정 있는 사람)
//      ?conflict=1&...        — 겹침 확인(D): 관련 인원의 휴가 · 시간이 겹치는 다른 일정 (막지 않음)
// POST action: create | update | cancel | delete
//   등록 = 전 직원(아르바이트 제외), 수정 · 취소 · 삭제 = 등록자 + 인사 · 총무 수정 권한. 삭제는 알림이 한 번도 안 나간 일정만.
//   등록 · 변경 · 취소 즉시 관련 인원(조작한 본인 제외)에게 PC 알림(A).

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/
const TIME_RE = /^\d{2}:\d{2}$/
const DIFF_FIELDS = ['title', 'category', 'start_date', 'end_date', 'all_day', 'start_time', 'end_time', 'location', 'memo', 'visibility'] as const
const NOTIFY_FIELDS = ['title', 'start_date', 'end_date', 'all_day', 'start_time', 'end_time', 'location']   // 메모 · 구분 · 공개만 바뀌면 알리지 않음
const FIELD_LABEL: Record<string, string> = { title: '제목', start_date: '날짜', end_date: '종료일', all_day: '종일', start_time: '시작', end_time: '종료', location: '장소' }

async function holidaysAround(admin: ReturnType<typeof createAdminClient>, from: string, to: string): Promise<HolidayMap> {
  const { data } = await admin.from('attendance_holidays').select('holiday_date, name').gte('holiday_date', from).lte('holiday_date', to)
  const m: HolidayMap = {}
  for (const h of data ?? []) m[h.holiday_date as string] = h.name as string
  return m
}

export async function GET(req: NextRequest) {
  const me = await getCurrentUser()
  if (!me) return NextResponse.json({ error: '로그인이 필요합니다.' }, { status: 401 })
  const admin = createAdminClient()
  const v = viewerOf(me)
  const sp = req.nextUrl.searchParams

  // 관련 인원 고르기 — 재직 · 로그인 계정이 있는 직원(알림을 받을 수 있는 사람)
  if (sp.get('people')) {
    const { data, error } = await admin.from('employees').select('id, name, position, team, employment_type')
      .eq('is_active', true).not('auth_user_id', 'is', null).order('name')
    if (error) return NextResponse.json({ error: error.message }, { status: 500 })
    return NextResponse.json({ people: data ?? [] })
  }

  // 겹침 확인 (D) — 막지 않고 알려만 준다
  if (sp.get('conflict')) {
    const ids = (sp.get('ids') ?? '').split(',').filter(Boolean).slice(0, 100)
    const start = sp.get('start_date') ?? '', end = sp.get('end_date') || start
    if (!ids.length || !DATE_RE.test(start) || !DATE_RE.test(end)) return NextResponse.json({ conflicts: [] })
    const probe = {
      start_date: start, end_date: end, all_day: sp.get('all_day') === '1',
      start_time: sp.get('start_time') || null, end_time: sp.get('end_time') || null,
    }
    if (!probe.all_day && !probe.start_time) probe.all_day = true
    const exclude = sp.get('exclude') ?? ''
    const [{ data: lv }, { data: emps }, evRes] = await Promise.all([
      admin.from('attendance_leaves').select('employee_id, leave_type, start_date, end_date, status')
        .in('employee_id', ids).in('status', ['approved', 'requested']).lte('start_date', end).gte('end_date', start),
      admin.from('employees').select('id, name').in('id', ids),
      admin.from('schedule_event_attendees').select('event_id, employee_id').in('employee_id', ids),
    ])
    const nameOf = new Map((emps ?? []).map(e => [e.id as string, e.name as string]))
    const out: { employee_id: string; name: string; text: string }[] = []
    const LT: Record<string, string> = { annual: '연차', half_am: '오전 반차', half_pm: '오후 반차', half: '반차', sick: '휴가', official: '공가', unpaid: '무급휴가', other: '휴가' }
    for (const l of lv ?? []) {
      // 일반 직원에게는 종류 없이 "휴가"로만 (2026-11-30 사용자 결정) — 인사 · 총무 수정 권한자는 종류 · 상태까지
      const kind = v.hrEdit ? `${LT[l.leave_type as string] ?? '휴가'} (${l.status === 'approved' ? '승인' : '대기'})` : '휴가'
      const when = l.start_date === l.end_date ? (l.start_date as string).slice(5) : `${(l.start_date as string).slice(5)}~${(l.end_date as string).slice(5)}`
      out.push({ employee_id: l.employee_id as string, name: nameOf.get(l.employee_id as string) ?? '', text: `${when} ${kind}` })
    }
    if (!evRes.error) {
      const evIds = Array.from(new Set((evRes.data ?? []).map(a => a.event_id as string))).filter(id => id !== exclude)
      if (evIds.length) {
        const { data: evs } = await admin.from('schedule_events').select(EVENT_COLS).in('id', evIds.slice(0, 200))
          .is('cancelled_at', null).lte('start_date', end).gte('end_date', start)
        const attOf = new Map<string, string[]>()
        for (const a of evRes.data ?? []) attOf.set(a.event_id as string, [...(attOf.get(a.event_id as string) ?? []), a.employee_id as string])
        for (const e of (evs ?? []) as EventRow[]) {
          if (!timesOverlap(probe as Pick<EventRow, 'start_date' | 'end_date' | 'all_day' | 'start_time' | 'end_time'>, e)) continue
          // 볼 수 없는 일정은 제목을 감춘다
          const title = canSeeEvent(v, e, attOf.get(e.id) ?? []) ? `"${e.title}"` : '다른 일정'
          for (const empId of attOf.get(e.id) ?? []) {
            if (!ids.includes(empId)) continue
            out.push({ employee_id: empId, name: nameOf.get(empId) ?? '', text: `같은 시간 ${title} ${eventWhen(e)}` })
          }
        }
      }
    }
    return NextResponse.json({ conflicts: out })
  }

  // 상세
  const id = sp.get('id')
  if (id) {
    const res = await loadEvents(admin, v, { from: '0001-01-01', to: '9999-12-31', includeCancelled: true, ids: [id] })
    if (!res.ready) return NextResponse.json({ error: EVENTS_HINT, ready: false }, { status: 503 })
    if (res.error) return NextResponse.json({ error: res.error }, { status: 500 })
    const ev = res.events[0]
    if (!ev) return NextResponse.json({ error: '일정이 없거나 볼 수 있는 범위가 아닙니다.' }, { status: 404 })

    const [{ data: notices }, { data: changes }, { data: subs }] = await Promise.all([
      admin.from('schedule_event_notices').select('employee_id, slot, slot_key, sent, created_at').eq('event_id', id).order('created_at'),
      admin.from('schedule_event_changes').select('kind, changes, changed_by, changed_at').eq('event_id', id).order('changed_at', { ascending: false }).limit(20),
      ev.attendees.length
        ? admin.from('push_subscriptions').select('employee_id').in('employee_id', ev.attendees.map(a => a.id)).eq('enabled', true)
        : Promise.resolve({ data: [] as { employee_id: string }[] }),
    ])
    const withPush = new Set((subs ?? []).map(s => s.employee_id as string))
    const changerIds = Array.from(new Set((changes ?? []).map(c => c.changed_by as string).filter(Boolean)))
    const { data: changers } = changerIds.length ? await admin.from('employees').select('id, name').in('id', changerIds) : { data: [] }
    const changerName = new Map((changers ?? []).map(c => [c.id as string, c.name as string]))

    // 알림 — 보낸 기록(회차별 묶음) + 앞으로 예정인 회차
    const sentBy = new Map<string, { slot: string; key: string; at: string; people: number; delivered: number }>()
    for (const n of notices ?? []) {
      const k = `${n.slot}|${n.slot_key}`
      const cur = sentBy.get(k) ?? { slot: n.slot as string, key: n.slot_key as string, at: n.created_at as string, people: 0, delivered: 0 }
      cur.people += 1; if ((n.sent as number) > 0) cur.delivered += 1
      sentBy.set(k, cur)
    }
    const hol = await holidaysAround(admin, (() => { const d = new Date(`${ev.start_date}T00:00:00Z`); d.setUTCDate(d.getUTCDate() - 20); return d.toISOString().slice(0, 10) })(), ev.start_date)
    const nowAt = new Date(Date.now() + 9 * 3600_000).toISOString().slice(0, 16)
    const planned = ev.cancelled_at ? [] : reminderSlots(ev, hol)
      .filter(s => !sentBy.has(`${s.slot}|${s.at}`) && s.at > nowAt)
      .map(s => ({ slot: s.slot, label: SLOT_LABEL[s.slot], at: s.at }))

    return NextResponse.json({
      event: ev,
      notices: Array.from(sentBy.values()).map(s => ({ ...s, label: SLOT_LABEL[s.slot as keyof typeof SLOT_LABEL] ?? s.slot })),
      planned,
      push_off: ev.attendees.filter(a => !withPush.has(a.id)).map(a => a.name),
      changes: (changes ?? []).map(c => ({ ...c, changed_by_name: c.changed_by ? (changerName.get(c.changed_by as string) ?? null) : null })),
      can_delete: ev.can_edit && !(notices ?? []).some(n => (n.sent as number) > 0),
      project: await eventProject(admin, id),
    })
  }

  // 기간 목록
  const today = kstToday()
  const [mStart, mEnd] = monthRange(today.slice(0, 7))
  const from = DATE_RE.test(sp.get('from') ?? '') ? sp.get('from')! : mStart
  const to = DATE_RE.test(sp.get('to') ?? '') ? sp.get('to')! : mEnd
  const res = await loadEvents(admin, v, { from, to, includeCancelled: sp.get('cancelled') === '1' })
  if (res.error) return NextResponse.json({ error: res.error }, { status: 500 })
  return NextResponse.json({
    ready: res.ready, hint: res.ready ? null : EVENTS_HINT, events: res.events, today,
    can_create: !v.parttime && !!me.employeeId,
  })
}

// ── 쓰기 ───────────────────────────────────────────────
interface Input {
  title: string; category: EventCategory; start_date: string; end_date: string; all_day: boolean
  start_time: string | null; end_time: string | null; location: string | null; memo: string | null
  visibility: EventVisibility; attendees: string[]
}

function parseInput(body: Record<string, unknown>): Input | string {
  const s = (k: string) => String(body[k] ?? '').trim()
  const title = s('title')
  const category = s('category') as EventCategory
  const start = s('start_date'), end = s('end_date') || start
  const allDay = body.all_day === true
  const st = s('start_time'), et = s('end_time')
  if (!title) return '제목을 입력하세요.'
  if (title.length > 200) return '제목이 너무 깁니다(200자).'
  if (!EVENT_CATEGORIES.includes(category)) return '구분이 올바르지 않습니다.'
  if (!DATE_RE.test(start)) return '날짜를 입력하세요.'
  if (!DATE_RE.test(end) || end < start) return '종료일이 시작일보다 빠릅니다.'
  if (!allDay) {
    if (!TIME_RE.test(st)) return '시작 시각을 입력하거나 종일을 고르세요.'
    if (et && !TIME_RE.test(et)) return '종료 시각이 올바르지 않습니다.'
    if (et && start === end && et <= st) return '종료 시각이 시작보다 빠릅니다.'
  }
  const visibility = s('visibility') === 'attendees' ? 'attendees' : 'all'
  const attendees = Array.isArray(body.attendees) ? Array.from(new Set(body.attendees.map(String).filter(Boolean))).slice(0, 100) : []
  return {
    title, category, start_date: start, end_date: end, all_day: allDay,
    start_time: allDay ? null : st, end_time: allDay ? null : (et || null),
    location: s('location') || null, memo: s('memo') || null, visibility, attendees,
  }
}

/** 일정이 붙은 프로젝트 (1601 미적용 · 없음이면 null) */
async function eventProject(admin: ReturnType<typeof createAdminClient>, id: string): Promise<{ id: string; name: string } | null> {
  const { data, error } = await admin.from('schedule_events').select('project_id').eq('id', id).maybeSingle()
  const pid = !error ? (data as { project_id?: string | null } | null)?.project_id : null
  if (!pid) return null
  const { data: p } = await admin.from('projects').select('id, name, deleted_at').eq('id', pid).maybeSingle()
  return p && !p.deleted_at ? { id: p.id as string, name: p.name as string } : null
}

const norm = (k: string, v: unknown) => (k === 'start_time' || k === 'end_time') ? (hhmm(v as string | null) || null) : (v ?? null)

export async function POST(req: NextRequest) {
  const me = await getCurrentUser()
  if (!me) return NextResponse.json({ error: '로그인이 필요합니다.' }, { status: 401 })
  const v = viewerOf(me)
  if (v.parttime) return NextResponse.json({ error: '아르바이트 계정은 일정을 등록 · 수정할 수 없습니다. 담당 직원에게 요청하세요.' }, { status: 403 })
  if (!me.employeeId) return NextResponse.json({ error: '직원 정보가 연결된 계정만 일정을 등록할 수 있습니다.' }, { status: 403 })

  const admin = createAdminClient()
  const body = await req.json().catch(() => ({})) as Record<string, unknown>
  const action = String(body.action ?? '')
  const actor = me.employeeName
  const nowIso = new Date().toISOString()
  const fail = (msg: string, status = 400) => NextResponse.json({ error: msg }, { status })
  const dbFail = (msg: string) => NextResponse.json({ error: eventsMissing(msg) ? EVENTS_HINT : msg }, { status: 500 })

  if (action === 'create') {
    const inp = parseInput(body)
    if (typeof inp === 'string') return fail(inp)
    const { attendees, ...fields } = inp
    // 프로젝트 일정 (1601) — 그 프로젝트의 참여자 · 마스터만 붙일 수 있다(진행 기록 쓰기와 같은 기준)
    const projectId = typeof body.project_id === 'string' && /^[0-9a-f-]{36}$/i.test(body.project_id) ? body.project_id : null
    let project: { id: string; name: string } | null = null
    if (projectId) {
      const [{ data: p }, { data: mem }] = await Promise.all([
        admin.from('projects').select('id, name, owner_id, created_by, deleted_at').eq('id', projectId).maybeSingle(),
        admin.from('project_members').select('employee_id').eq('project_id', projectId),
      ])
      if (!p || p.deleted_at) return fail('프로젝트를 찾을 수 없습니다.', 404)
      const pv = projectViewerOf(me)
      if (!canWriteProject(pv, p as { owner_id: string | null; created_by: string | null }, (mem ?? []).map(m => m.employee_id as string))) {
        return fail('프로젝트 일정은 그 프로젝트의 담당 · 참여 인원만 등록할 수 있습니다. 담당자에게 참여 인원 추가를 요청해 주세요.', 403)
      }
      project = { id: p.id as string, name: p.name as string }
    }
    const { data: ev, error } = await admin.from('schedule_events')
      .insert({ ...fields, created_by: me.employeeId, updated_by: me.employeeId, schedule_set_at: nowIso })
      .select(EVENT_COLS).single()
    if (error) return dbFail(error.message)
    const row = ev as EventRow
    if (attendees.length) {
      const { error: aErr } = await admin.from('schedule_event_attendees').insert(attendees.map(id => ({ event_id: row.id, employee_id: id })))
      if (aErr) return dbFail(aErr.message)
    }
    await admin.from('schedule_event_changes').insert({ event_id: row.id, kind: 'create', changes: { attendees_added: attendees }, changed_by: me.employeeId })
    let warning: string | null = null
    if (project) {
      const { error: pErr } = await admin.from('schedule_events').update({ project_id: project.id }).eq('id', row.id)
      if (pErr) warning = '일정은 등록됐지만 프로젝트에 붙이지 못했습니다 — 1601 마이그레이션(프로젝트 일정)을 먼저 실행해야 합니다. 일정은 회사 일정에만 보입니다.'
      else await systemPost(admin, project.id, me.employeeId, `${actor ?? '직원'} 님이 일정 "${row.title}"(${eventWhen(row)})을(를) 등록했습니다.`)
    }
    const others = attendees.filter(id => id !== me.employeeId)
    const t = immediateText('invite', row, actor)
    await notifyEvent(admin, row, others, 'invite', nowIso, { ...t, kind: 'sched_change' })
    return NextResponse.json({ ok: true, id: row.id, warning })
  }

  // 이하 기존 일정 대상
  const id = String(body.id ?? '')
  if (!id) return fail('id가 필요합니다.')
  const { data: cur, error: cErr } = await admin.from('schedule_events').select(EVENT_COLS).eq('id', id).maybeSingle()
  if (cErr) return dbFail(cErr.message)
  if (!cur) return fail('일정이 없습니다.', 404)
  const old = cur as EventRow
  if (!canEditEvent(v, old)) return fail('수정 · 취소는 등록한 사람 또는 인사 · 총무 수정 권한자만 할 수 있습니다.', 403)
  const { data: attRows } = await admin.from('schedule_event_attendees').select('employee_id').eq('event_id', id)
  const oldAtt = (attRows ?? []).map(a => a.employee_id as string)

  if (action === 'delete') {
    // 알림이 한 번이라도 나간 일정은 삭제 불가 — 취소만 (2026-11-30 사용자 결정)
    const { data: sentRows } = await admin.from('schedule_event_notices').select('id').eq('event_id', id).gt('sent', 0).limit(1)
    if (sentRows?.length) return fail('알림이 이미 나간 일정은 삭제할 수 없습니다. "일정 취소"를 쓰세요 — 받은 사람에게 취소 알림이 갑니다.', 409)
    const { error } = await admin.from('schedule_events').delete().eq('id', id)
    if (error) return dbFail(error.message)
    return NextResponse.json({ ok: true })
  }

  if (action === 'cancel') {
    if (old.cancelled_at) return fail('이미 취소된 일정입니다.')
    const reason = String(body.reason ?? '').trim()
    if (!reason) return fail('취소 사유를 입력하세요.')
    const { data: upd, error } = await admin.from('schedule_events')
      .update({ cancelled_at: nowIso, cancelled_by: me.employeeId, cancel_reason: reason, updated_at: nowIso, updated_by: me.employeeId })
      .eq('id', id).select(EVENT_COLS).single()
    if (error) return dbFail(error.message)
    await admin.from('schedule_event_changes').insert({ event_id: id, kind: 'cancel', changes: { reason }, changed_by: me.employeeId })
    const row = upd as EventRow
    await notifyEvent(admin, row, oldAtt.filter(x => x !== me.employeeId), 'cancel', nowIso, { ...immediateText('cancel', row, actor), kind: 'sched_change' })
    return NextResponse.json({ ok: true })
  }

  if (action !== 'update') return fail('알 수 없는 action')
  if (old.cancelled_at) return fail('취소된 일정은 수정할 수 없습니다.')
  const inp = parseInput(body)
  if (typeof inp === 'string') return fail(inp)
  const { attendees, ...fields } = inp

  const diff: Record<string, [unknown, unknown]> = {}
  for (const k of DIFF_FIELDS) {
    const a = norm(k, old[k as keyof EventRow]), b = norm(k, fields[k as keyof typeof fields])
    if (a !== b) diff[k] = [a, b]
  }
  const added = attendees.filter(x => !oldAtt.includes(x))
  const removed = oldAtt.filter(x => !attendees.includes(x))
  if (!Object.keys(diff).length && !added.length && !removed.length) return NextResponse.json({ ok: true, unchanged: true })

  const timeChanged = ['start_date', 'end_date', 'all_day', 'start_time'].some(k => k in diff)
  const { data: upd, error } = await admin.from('schedule_events')
    .update({ ...fields, updated_at: nowIso, updated_by: me.employeeId, ...(timeChanged ? { schedule_set_at: nowIso } : {}) })
    .eq('id', id).select(EVENT_COLS).single()
  if (error) return dbFail(error.message)
  const row = upd as EventRow
  if (removed.length) await admin.from('schedule_event_attendees').delete().eq('event_id', id).in('employee_id', removed)
  if (added.length) await admin.from('schedule_event_attendees').insert(added.map(e => ({ event_id: id, employee_id: e })))
  await admin.from('schedule_event_changes').insert({
    event_id: id, kind: 'update', changed_by: me.employeeId,
    changes: { ...diff, ...(added.length ? { attendees_added: added } : {}), ...(removed.length ? { attendees_removed: removed } : {}) },
  })

  // 즉시 알림 (A): 남은 사람 = 변경, 새로 넣은 사람 = 추가, 뺀 사람 = 제외 — 조작한 본인은 빼고
  const notify = Object.keys(diff).filter(k => NOTIFY_FIELDS.includes(k))
  if (notify.length) {
    const fmt = (k: string, x: unknown) => k === 'all_day' ? (x ? '종일' : '시각 지정') : (x == null || x === '' ? '없음' : String(x))
    const detail = notify.filter(k => k !== 'end_date' || diff.end_date[1] !== row.start_date)
      .map(k => `${FIELD_LABEL[k]} ${fmt(k, diff[k][0])} → ${fmt(k, diff[k][1])}`).join(', ')
    const stay = attendees.filter(x => !added.includes(x) && x !== me.employeeId)
    await notifyEvent(admin, row, stay, 'change', nowIso, { ...immediateText('change', row, actor, detail || undefined), kind: 'sched_change' })
  }
  await notifyEvent(admin, row, added.filter(x => x !== me.employeeId), 'invite', nowIso, { ...immediateText('invite', row, actor), kind: 'sched_change' })
  await notifyEvent(admin, row, removed.filter(x => x !== me.employeeId), 'remove', nowIso, { ...immediateText('remove', row, actor), kind: 'sched_change' })
  return NextResponse.json({ ok: true })
}

