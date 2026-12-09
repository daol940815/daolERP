// 직접 등록 일정 (1500) — 서버 전용: 조회(보는 사람 기준 공개 범위) · 알림 발송 · 기록 (docs/scheduler-track.md)
import type { SupabaseClient } from '@supabase/supabase-js'
import { isHrAdmin } from '@/lib/permissions'
import { sendPush } from '@/lib/push-server'
import type { CurrentUser } from '@/lib/user-role'
import type { ScheduleEvent } from '@/lib/schedule'
import {
  EVENT_COLS, EVENT_CATEGORY_LABEL, canEditEvent, canSeeEvent, eventWhen, hhmm,
  type AttendeeRow, type EventRow, type EventView, type NoticeSlot, type Viewer,
} from '@/lib/schedule-events'

/** 1500 미적용(표 없음) 판정 — 그 기능만 비우고 나머지는 정상 동작 */
export const eventsMissing = (msg?: string | null) => !!msg && /schedule_event|relation .* does not exist|schema cache/i.test(msg)
export const EVENTS_HINT = '1500 마이그레이션(직접 등록 일정)이 아직 적용되지 않았습니다. SQL 편집기에서 실행하면 일정을 등록할 수 있습니다.'

export const viewerOf = (me: CurrentUser): Viewer => ({
  employeeId: me.employeeId,
  parttime: me.employmentType === 'parttime',
  hrEdit: isHrAdmin(me),
})

async function chunked<T>(ids: string[], fn: (part: string[]) => Promise<T[]>): Promise<T[]> {
  const out: T[] = []
  for (let i = 0; i < ids.length; i += 150) out.push(...await fn(ids.slice(i, i + 150)))
  return out
}

/** 기간과 겹치는 일정 — 보는 사람에게 공개된 것만. ready=false 면 1500 미적용. */
export async function loadEvents(
  admin: SupabaseClient, v: Viewer,
  opts: { from: string; to: string; includeCancelled?: boolean; ids?: string[] },
): Promise<{ ready: boolean; events: EventView[]; error?: string }> {
  let q = admin.from('schedule_events').select(EVENT_COLS)
    .lte('start_date', opts.to).gte('end_date', opts.from)
    .order('start_date').order('start_time', { nullsFirst: true }).limit(2000)
  if (!opts.includeCancelled) q = q.is('cancelled_at', null)
  if (opts.ids) q = q.in('id', opts.ids)
  const { data, error } = await q
  if (error) return eventsMissing(error.message) ? { ready: false, events: [] } : { ready: true, events: [], error: error.message }
  const rows = (data ?? []) as EventRow[]
  if (!rows.length) return { ready: true, events: [] }

  const att = await chunked(rows.map(r => r.id), async part => {
    const { data: a } = await admin.from('schedule_event_attendees').select('event_id, employee_id, added_at').in('event_id', part)
    return (a ?? []) as AttendeeRow[]
  })
  const byEvent = new Map<string, string[]>()
  for (const a of att) byEvent.set(a.event_id, [...(byEvent.get(a.event_id) ?? []), a.employee_id])

  const visible = rows.filter(r => canSeeEvent(v, r, byEvent.get(r.id) ?? []))
  const empIds = Array.from(new Set(visible.flatMap(r => [...(byEvent.get(r.id) ?? []), r.created_by].filter(Boolean) as string[])))
  const emps = await chunked(empIds, async part => {
    const { data: e } = await admin.from('employees').select('id, name, position').in('id', part)
    return (e ?? []) as { id: string; name: string; position: string | null }[]
  })
  const empById = new Map(emps.map(e => [e.id, e]))

  return {
    ready: true,
    events: visible.map(r => {
      const ids = byEvent.get(r.id) ?? []
      return {
        ...r,
        attendees: ids.map(id => empById.get(id) ?? { id, name: '(퇴사 · 삭제)', position: null })
          .sort((a, b) => a.name.localeCompare(b.name, 'ko')),
        created_by_name: r.created_by ? (empById.get(r.created_by)?.name ?? null) : null,
        can_edit: canEditEvent(v, r),
        mine: !!v.employeeId && (r.created_by === v.employeeId || ids.includes(v.employeeId)),
      }
    }),
  }
}

/** 알림 본문 한 줄 — "12-03 (수) 14:00~16:00 · OO은행 본점" */
export const eventLine = (e: Pick<EventRow, 'start_date' | 'end_date' | 'all_day' | 'start_time' | 'end_time' | 'location'>) =>
  [eventWhen(e), e.location].filter(Boolean).join(' · ')

export const eventHead = (e: Pick<EventRow, 'all_day' | 'start_time' | 'title'>) =>
  `${e.all_day || !e.start_time ? '' : `${hhmm(e.start_time)} `}${e.title}`

export const eventUrl = (id: string) => `/me?tab=schedule&event=${id}`   // 내 대시보드 › 일정 탭 (2026-12-07, 옛 /me/schedule 도 넘어옴)

/**
 * 알림 보내고 기록 — 일정마다 · 사람마다 따로(묶지 않음, 2026-11-30 사용자 결정 C).
 * 기록이 이미 있으면(UNIQUE) 보내지 않는다 — 예약 작업이 두 번 돌아도 한 번만.
 */
export async function notifyEvent(
  admin: SupabaseClient,
  ev: Pick<EventRow, 'id'>,
  employeeIds: string[],
  slot: NoticeSlot, slotKey: string,
  payload: { title: string; body: string; kind: 'sched_remind' | 'sched_change'; sticky?: boolean },
): Promise<number> {
  let sent = 0
  for (const empId of Array.from(new Set(employeeIds))) {
    // 먼저 기록을 잡는다 — 이미 있으면 다른 실행이 보낸 것
    const { data: claim, error } = await admin.from('schedule_event_notices')
      .upsert({ event_id: ev.id, employee_id: empId, slot, slot_key: slotKey, sent: 0 },
        { onConflict: 'event_id,employee_id,slot,slot_key', ignoreDuplicates: true })
      .select('id')
    if (error || !claim?.length) continue
    const r = await sendPush(admin, [empId], {
      kind: payload.kind, title: payload.title, body: payload.body,
      url: eventUrl(ev.id), tag: `sched:${ev.id}:${slot}`, sticky: payload.sticky,
    }).catch(() => null)
    const n = r?.sent ?? 0
    sent += n
    if (n) await admin.from('schedule_event_notices').update({ sent: n }).eq('id', claim[0].id as string)
  }
  return sent
}

/** 즉시 알림 문구 */
export function immediateText(kind: 'invite' | 'change' | 'remove' | 'cancel', e: EventRow, actor: string | null, detail?: string) {
  const head = eventHead(e)
  const by = actor ? ` (${actor})` : ''
  switch (kind) {
    case 'invite': return { title: `[일정 추가] ${eventWhen(e)} ${e.title}`, body: `${actor ? `${actor} 님이 등록 · ` : ''}${EVENT_CATEGORY_LABEL[e.category]}${e.location ? ` · ${e.location}` : ''}` }
    case 'change': return { title: `[일정 변경] ${head}`, body: `${detail ?? eventLine(e)}${by}` }
    case 'remove': return { title: `[일정에서 제외] ${head}`, body: `${eventLine(e)}${by}` }
    case 'cancel': return { title: `[일정 취소] ${head}`, body: `${eventWhen(e)} · 사유: ${e.cancel_reason ?? '-'}${by}` }
  }
}

/** 캘린더(ScheduleEvent) 모양으로 — 누르면 상세 창(eventId). 관련 인원은 보조 설명에. */
export function eventsAsSchedule(evs: EventView[]): ScheduleEvent[] {
  return evs.map(e => ({
    kind: e.category,
    date: e.start_date,
    endDate: e.end_date !== e.start_date ? e.end_date : undefined,
    title: e.title,
    time: e.all_day || !e.start_time ? null : hhmm(e.start_time),
    note: [eventWhen(e), e.location, e.attendees.length ? e.attendees.map(a => a.name).join(' · ') : null,
      e.cancelled_at ? `취소 — ${e.cancel_reason ?? ''}` : null].filter(Boolean).join(' / '),
    eventId: e.id,
    cancelled: !!e.cancelled_at,
    mine: e.mine,
    // 전체 공개 회사 행사(관련 인원 없이 모두에게) = 회사 공통 — 내 대시보드 요약 카드에도 보인다 (2026-12-09)
    forAll: e.category === 'company' && e.visibility === 'all' && e.attendees.length === 0,
  }))
}
