'use client'

import { useCallback, useEffect, useMemo, useState } from 'react'
import Link from 'next/link'
import { DOW_LABEL, addDays, dayOfWeek, kstToday, type HolidayMap } from '@/lib/attendance'
import { SCHEDULE_COLOR, sortEvents, spreadByDate, type ScheduleEvent } from '@/lib/schedule'
import { useNotifRefresh } from '@/lib/use-notif-refresh'

// 내 대시보드 › 요약 — 이번 주 일정 (2026-12-09 사용자 결정: 주간 칸 모양, 월~금만)
// 원천은 일정 탭 캘린더와 같은 /api/me/schedule — 보이는 범위(동료 휴가 승인분만 · 회계 일정 권한 등)도 그대로.
// 일정 탭의 '내 일정만'을 켜 두면 여기도 내 일정만(같은 저장 키). 토 · 일에는 다음 주 월~금을 보여 준다.

const API = '/api/me/schedule'
const MINE_KEY = `daol:cal-mine-only:${API}`   // CalendarView 와 같은 키
const MAX_PER_DAY = 4

interface Res { month: string; holidays: HolidayMap; events: ScheduleEvent[] }

function weekDays(today: string): string[] {
  const dow = dayOfWeek(today)
  const mon = dow === 6 ? addDays(today, 2) : dow === 0 ? addDays(today, 1) : addDays(today, 1 - dow)
  return [0, 1, 2, 3, 4].map(i => addDays(mon, i))
}

export default function WeekScheduleCard() {
  const today = kstToday()
  const days = useMemo(() => weekDays(today), [today])
  const nextWeek = days[0] > today
  const [res, setRes] = useState<Res[] | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [mineOnly, setMineOnly] = useState(false)
  useEffect(() => { try { setMineOnly(localStorage.getItem(MINE_KEY) === '1') } catch { /* 기본값 */ } }, [])

  const load = useCallback(async () => {
    const months = Array.from(new Set([days[0].slice(0, 7), days[4].slice(0, 7)]))
    try {
      const out = await Promise.all(months.map(async m => {
        const r = await fetch(`${API}?month=${m}`, { cache: 'no-store' })
        const j = await r.json().catch(() => ({}))
        if (!r.ok) throw new Error(j.error ?? '일정 조회 실패')
        return j as Res
      }))
      setRes(out); setError(null)
    } catch (e) { setError(e instanceof Error ? e.message : String(e)) }
  }, [days])
  useEffect(() => { load() }, [load])
  useNotifRefresh(load)

  // 달마다 그 달 날짜만 펼치므로 두 달에 걸친 주도 겹치지 않는다
  const { byDate, holidays } = useMemo(() => {
    const map: Record<string, ScheduleEvent[]> = {}
    const hol: HolidayMap = {}
    for (const r of res ?? []) {
      Object.assign(hol, r.holidays)
      const shown = r.events.filter(e => e.kind !== 'holiday' && !e.cancelled && (!mineOnly || e.mine))
      for (const [d, evs] of Object.entries(spreadByDate(shown, r.month, r.holidays))) (map[d] ??= []).push(...evs)
    }
    for (const d of Object.keys(map)) map[d].sort(sortEvents)
    return { byDate: map, holidays: hol }
  }, [res, mineOnly])

  const md = (d: string) => `${Number(d.slice(5, 7))}.${Number(d.slice(8, 10))}`

  return (
    <div className="bg-white border border-slate-300 rounded-xl p-4 mt-4">
      <div className="flex items-center justify-between gap-2">
        <h2 className="text-sm font-semibold text-slate-900">
          {nextWeek ? '다음 주 일정' : '이번 주 일정'}
          <span className="ml-2 text-xs font-normal text-slate-500 tabular-nums">{md(days[0])} ~ {md(days[4])}</span>
          {mineOnly && <span className="ml-2 text-xs font-normal text-slate-600">내 일정만 (일정 탭 설정)</span>}
        </h2>
        <Link href="/me?tab=schedule" className="text-xs text-slate-600 hover:text-slate-900 shrink-0">일정 탭 ›</Link>
      </div>
      {error ? (
        <p className="mt-3 text-xs text-red-700">{error}</p>
      ) : (
        <div className="grid sm:grid-cols-5 mt-2 border border-slate-200 rounded-lg overflow-hidden">
          {days.map((d, i) => {
            const evs = byDate[d] ?? []
            const isToday = d === today
            const hol = holidays[d]
            return (
              <div key={d} className={`p-2 min-h-[7rem] ${i > 0 ? 'border-t sm:border-t-0 sm:border-l border-slate-200' : ''} ${isToday ? 'bg-blue-50' : ''}`}>
                <p className={`text-xs font-bold tabular-nums ${hol ? 'text-rose-600' : isToday ? 'text-blue-700' : 'text-slate-700'}`}>
                  {md(d)} {DOW_LABEL[dayOfWeek(d)]}{isToday ? ' · 오늘' : ''}
                </p>
                {hol && <p className="text-xs text-rose-600 truncate">{hol}</p>}
                {res === null ? null : evs.slice(0, MAX_PER_DAY).map((e, k) => (
                  <Link key={k} href={e.eventId ? `/me?tab=schedule&event=${e.eventId}` : '/me?tab=schedule'}
                    title={`${e.time ? `${e.time} ` : ''}${e.who ? `${e.who} · ` : ''}${e.title}${e.note ? ` (${e.note})` : ''}`}
                    className={`block rounded px-1.5 py-0.5 mt-1 text-xs truncate hover:ring-1 hover:ring-slate-400 ${SCHEDULE_COLOR[e.kind]}`}>
                    {e.time ? <b className="mr-1">{e.time}</b> : null}{e.who ? `${e.who} · ` : ''}{e.title}
                  </Link>
                ))}
                {evs.length > MAX_PER_DAY && (
                  <Link href="/me?tab=schedule" className="block text-xs text-slate-600 hover:text-slate-900 mt-1">외 {evs.length - MAX_PER_DAY}건</Link>
                )}
              </div>
            )
          })}
        </div>
      )}
      {res === null && !error && <p className="mt-2 text-xs text-slate-500">일정을 불러오는 중...</p>}
    </div>
  )
}
