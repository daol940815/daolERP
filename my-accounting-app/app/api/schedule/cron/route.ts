import { NextRequest, NextResponse } from 'next/server'
import { createAdminClient } from '@/lib/supabase-server'
import { pushConfigured } from '@/lib/push-server'
import { addDays, type HolidayMap } from '@/lib/attendance'
import {
  CRON_FROM, CRON_TO, EVENT_COLS, SLOT_TITLE, hhmm, kstAtToIso, kstNowAt, reminderSlots, slotDue, type EventRow,
} from '@/lib/schedule-events'
import { eventHead, eventLine, eventsMissing, notifyEvent } from '@/lib/schedule-events-server'

export const dynamic = 'force-dynamic'
export const maxDuration = 60

const CRON_LATEST = `${CRON_TO.slice(0, 4)}9`   // '18:09'

// 일정 예약 알림 (스케줄러 1500, docs/scheduler-track.md) — Vercel Cron 이 08:00~18:00(KST) 10분마다 호출 (vercel.json)
// 회차: 전일(직전 영업일) 09:00 · 13:00 / 당일 09:00 / 시작 1시간 전. 일정마다 · 사람마다 따로 보낸다(묶지 않음).
// 중복 방지 · 보충: schedule_event_notices UNIQUE(event, employee, slot, 보낼 시각). 한 회차를 놓쳐도 60분 안이면 다음 실행이 보낸다
// (1시간 전은 시작 전까지). 회차 시각보다 늦게 등록 · 변경된 일정, 늦게 추가된 사람에게는 그 회차를 보내지 않는다.
// 인증: Authorization: Bearer ${CRON_SECRET} — 로그인 세션이 없으므로 미들웨어가 통과시키고 여기서 검사한다.

export async function GET(req: NextRequest) {
  const secret = process.env.CRON_SECRET
  if (!secret) return NextResponse.json({ error: 'CRON_SECRET 환경변수가 설정되지 않았습니다.' }, { status: 503 })
  if ((req.headers.get('authorization') ?? '') !== `Bearer ${secret}`) return NextResponse.json({ error: '인증 실패' }, { status: 401 })

  const nowAt = kstNowAt()
  const hm = nowAt.slice(11, 16)
  // 08:00~18:00 — 호출이 몇 분 늦게 들어와도(18:00~18:09) 18:00 회차는 처리한다
  if (hm < CRON_FROM || hm > CRON_LATEST) {
    return NextResponse.json({ ok: true, skipped: '시간대 밖', now: nowAt })
  }
  if (!pushConfigured()) return NextResponse.json({ ok: false, reason: 'VAPID 키 미설정' })

  const admin = createAdminClient()
  const today = nowAt.slice(0, 10)
  const until = addDays(today, 20)   // 연휴가 길어도 직전 영업일 알림이 잡히도록 3주 앞까지
  const { data, error } = await admin.from('schedule_events').select(EVENT_COLS)
    .is('cancelled_at', null).gte('start_date', today).lte('start_date', until).limit(1000)
  if (error) return NextResponse.json(eventsMissing(error.message) ? { ok: true, skipped: '1500 미적용' } : { ok: false, error: error.message })
  const events = (data ?? []) as EventRow[]
  if (!events.length) return NextResponse.json({ ok: true, events: 0, sent: 0, now: nowAt })

  const { data: hols } = await admin.from('attendance_holidays').select('holiday_date, name').gte('holiday_date', addDays(today, -1)).lte('holiday_date', until)
  const holidays: HolidayMap = {}
  for (const h of hols ?? []) holidays[h.holiday_date as string] = h.name as string

  // 이번 실행에 보낼 회차만 추린 뒤 관련 인원을 읽는다
  const due: { ev: EventRow; slot: keyof typeof SLOT_TITLE; at: string }[] = []
  for (const ev of events) {
    const startAt = ev.all_day || !ev.start_time ? null : `${ev.start_date}T${hhmm(ev.start_time)}`
    for (const s of reminderSlots(ev, holidays)) {
      if (!slotDue(s.slot, s.at, nowAt, startAt)) continue
      if (Date.parse(ev.schedule_set_at) > Date.parse(kstAtToIso(s.at))) continue   // 회차 시각 뒤에 등록 · 변경 — 지난 회차는 보내지 않는다
      due.push({ ev, slot: s.slot, at: s.at })
    }
  }
  if (!due.length) return NextResponse.json({ ok: true, events: events.length, due: 0, sent: 0, now: nowAt })

  const evIds = Array.from(new Set(due.map(d => d.ev.id)))
  const { data: att } = await admin.from('schedule_event_attendees').select('event_id, employee_id, added_at').in('event_id', evIds.slice(0, 200))
  let sent = 0, notices = 0
  for (const d of due) {
    const slotMs = Date.parse(kstAtToIso(d.at))   // DB 시각 문자열(+00:00)과 형식이 달라 숫자로 비교
    const people = (att ?? []).filter(a => a.event_id === d.ev.id && Date.parse(a.added_at as string) <= slotMs).map(a => a.employee_id as string)
    if (!people.length) continue
    notices += people.length
    sent += await notifyEvent(admin, d.ev, people, d.slot, d.at, {
      kind: 'sched_remind',
      title: `[${SLOT_TITLE[d.slot]}] ${eventHead(d.ev)}`,
      body: eventLine(d.ev),
      sticky: d.slot === 'before_1h',   // 1시간 전만 눌러야 내려감
    })
  }
  return NextResponse.json({ ok: true, events: events.length, due: due.length, notices, sent, now: nowAt })
}
