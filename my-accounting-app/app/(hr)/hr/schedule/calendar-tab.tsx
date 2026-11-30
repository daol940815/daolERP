'use client'

import Link from 'next/link'
import { useCallback, useEffect, useMemo, useState } from 'react'
import { Card, btnCls, chipCls, fieldBox } from '@/components/ui/kit'
import { useNotifRefresh } from '@/lib/use-notif-refresh'
import {
  DOW_LABEL, addDays, dayOfWeek, kstMonthNow, monthDates, monthRange,
  type HolidayMap,
} from '@/lib/attendance'
import {
  KIND_LABEL, SOURCE_LABEL, eventSegments, sortEvents, spreadByDate,
  type ScheduleEvent, type ScheduleKind,
} from '@/lib/schedule'

// 스케줄 캘린더 — 휴가 · 공휴일 · 아르바이트 근무기간 · 생일 · 대출 상환일 · 관리 규칙(급여 · 세무 · 행사 · 외근)을
// 한 달력에서 본다. 조회 전용 — 각 항목은 원래 쓰던 화면에서 입력하고, 상세의 "원본 보기"로 그 화면에 간다.
// 자금 항목(대출·세무·finance_only 규칙)은 회계 조회 권한자에게만 내려온다(서버에서 제외).
// 휴가 승인 등으로 알림 결과가 바뀌면 useNotifRefresh 로 다시 읽는다(자체 폴링 없음).

interface Res {
  month: string
  today: string
  holidays: HolidayMap
  events: ScheduleEvent[]
  showMoney: boolean
}

const COLOR: Record<ScheduleKind, string> = {
  leave: 'bg-red-100 text-red-700',
  leave_pending: 'bg-red-50 text-red-400 border border-dashed border-red-200',
  parttime: 'bg-violet-100 text-violet-700',
  loan: 'bg-amber-100 text-amber-700',
  payroll: 'bg-yellow-100 text-yellow-800',
  tax: 'bg-sky-100 text-sky-700',
  company: 'bg-emerald-100 text-emerald-700',
  meeting: 'bg-orange-100 text-orange-700',
  other: 'bg-slate-100 text-slate-700',
  birthday: 'bg-fuchsia-100 text-fuchsia-700',
  holiday: 'bg-rose-100 text-rose-600',
}
const DOT: Record<ScheduleKind, string> = {
  leave: 'bg-red-500', leave_pending: 'bg-red-200', parttime: 'bg-violet-500',
  loan: 'bg-amber-500', payroll: 'bg-yellow-500', tax: 'bg-sky-500',
  company: 'bg-emerald-500', meeting: 'bg-orange-500', other: 'bg-slate-400',
  birthday: 'bg-fuchsia-500', holiday: 'bg-rose-300',
}
// 자금 항목 — 회계 권한이 없으면 서버가 아예 안 보내므로 칩도 숨긴다
const MONEY_KINDS: ScheduleKind[] = ['loan', 'tax']
const ALL_KINDS: ScheduleKind[] = [
  'leave', 'leave_pending', 'birthday', 'meeting', 'parttime', 'payroll', 'loan', 'tax', 'company', 'other', 'holiday',
]
const won = (n: number) => n.toLocaleString('ko-KR')

export default function CalendarTab() {
  const [data, setData] = useState<Res | null>(null)
  const [month, setMonth] = useState(kstMonthNow())
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [off, setOff] = useState<ScheduleKind[]>([])          // 꺼둔 항목
  const [view, setView] = useState<'month' | 'timeline'>('month')
  const [pickDate, setPickDate] = useState<string | null>(null)

  // quiet = 자동 갱신(로딩 표시 · 선택한 날짜를 건드리지 않음)
  const load = useCallback(async (quiet = false) => {
    if (!quiet) setLoading(true)
    const res = await fetch(`/api/schedule?month=${month}`)
    const json = await res.json().catch(() => ({}))
    if (!quiet) setLoading(false)
    if (!res.ok) { if (!quiet) setError(json.error ?? '조회 실패'); return }
    setError(null); setData(json)
    if (!quiet) setPickDate(null)
  }, [month])
  useEffect(() => { load() }, [load])
  useNotifRefresh(() => load(true))

  const toggle = (k: ScheduleKind) =>
    setOff(s => s.includes(k) ? s.filter(x => x !== k) : [...s, k])

  const shown = useMemo(
    () => (data?.events ?? []).filter(e => !off.includes(e.kind)),
    [data, off])
  const byDate = useMemo(
    () => data ? spreadByDate(shown, data.month, data.holidays) : {},
    [shown, data])
  const counts = useMemo(() => {
    const c: Partial<Record<ScheduleKind, number>> = {}
    for (const e of data?.events ?? []) c[e.kind] = (c[e.kind] ?? 0) + 1
    return c
  }, [data])

  // 다가오는 일정 — 오늘부터 14일 (달을 열지 않아도 바로 보이도록)
  const upcoming = useMemo(() => {
    if (!data) return []
    const until = addDays(data.today, 14)
    return Object.entries(byDate)
      .filter(([d]) => d >= data.today && d <= until)
      .sort(([a], [b]) => a.localeCompare(b))
      .flatMap(([d, evs]) => evs.map(e => ({ date: d, ev: e })))
      .slice(0, 12)
  }, [byDate, data])

  const moveMonth = (n: number) => {
    const [y, m] = month.split('-').map(Number)
    const d = new Date(Date.UTC(y, m - 1 + n, 1))
    setMonth(d.toISOString().slice(0, 7))
  }

  const label = (e: ScheduleEvent) =>
    `${e.who ? `${e.who} · ` : ''}${e.title}${e.amount ? ` ${won(e.amount)}` : ''}`

  // 월 캘린더 칸 — 앞뒤 빈칸을 채워 7열을 맞춘다
  const cells = useMemo(() => {
    if (!data) return []
    const [mStart] = monthRange(data.month)
    const lead = dayOfWeek(mStart)
    const out: (string | null)[] = Array(lead).fill(null)
    out.push(...monthDates(data.month))
    while (out.length % 7) out.push(null)
    return out
  }, [data])

  const pickEvents = pickDate ? (byDate[pickDate] ?? []).slice().sort(sortEvents) : []

  return (
    <div>
      <div className="flex items-center gap-3 flex-wrap">
        <div className="flex items-center gap-1">
          <button onClick={() => moveMonth(-1)} className={btnCls('secondary', 'sm')}>이전</button>
          <input type="month" value={month} onChange={e => e.target.value && setMonth(e.target.value)}
            className={fieldBox({ size: 'sm', noWidth: true })} />
          <button onClick={() => moveMonth(1)} className={btnCls('secondary', 'sm')}>다음</button>
          <button onClick={() => setMonth(kstMonthNow())} className={btnCls('secondary', 'sm', 'ml-1')}>이번 달</button>
        </div>
        <div className="flex border border-slate-400 rounded-lg overflow-hidden text-xs font-medium">
          <button onClick={() => setView('month')}
            className={`px-3 py-1.5 ${view === 'month' ? 'bg-slate-900 text-white' : 'hover:bg-slate-50'}`}>월 캘린더</button>
          <button onClick={() => setView('timeline')}
            className={`px-3 py-1.5 ${view === 'timeline' ? 'bg-slate-900 text-white' : 'hover:bg-slate-50'}`}>기간 타임라인</button>
        </div>
      </div>

      {error && <div className="my-3 px-4 py-2.5 bg-red-50 text-red-700 text-sm rounded-lg">{error}</div>}

      {/* 항목 필터 */}
      <div className="flex gap-1.5 flex-wrap my-3">
        {ALL_KINDS.map(k => {
          const n = counts[k] ?? 0
          const on = !off.includes(k)
          if (!data?.showMoney && MONEY_KINDS.includes(k)) return null
          if (n === 0 && !['leave', 'meeting'].includes(k)) return null   // 없는 종류는 칩을 숨겨 줄을 짧게
          return (
            <button key={k} onClick={() => toggle(k)}
              className={chipCls(on)}>
              <span className={`w-2 h-2 rounded-sm ${DOT[k]}`} />
              {KIND_LABEL[k]} {n}
            </button>
          )
        })}
      </div>

      {loading ? <div className="text-center py-20 text-slate-500">로딩 중...</div> : data && (
        <div className="grid grid-cols-1 xl:grid-cols-[1fr_300px] gap-4">
          <Card>
            {view === 'month' ? (
              <>
                <div className="grid grid-cols-7 gap-1">
                  {DOW_LABEL.map((d, i) => (
                    <div key={d} className={`text-xs font-semibold text-center py-1 ${
                      i === 0 ? 'text-red-500' : i === 6 ? 'text-blue-500' : 'text-slate-600'}`}>{d}</div>
                  ))}
                  {cells.map((date, i) => {
                    if (!date) return <div key={`e${i}`} className="min-h-[86px] rounded-lg bg-slate-50/60" />
                    const dow = dayOfWeek(date)
                    const hol = data.holidays[date]
                    const evs = (byDate[date] ?? []).slice().sort(sortEvents)
                    return (
                      <button key={date} onClick={() => setPickDate(date === pickDate ? null : date)}
                        className={`min-h-[86px] text-left rounded-lg border p-1.5 transition-colors ${
                          date === pickDate ? 'border-slate-900 ring-1 ring-slate-900'
                          : hol ? 'bg-rose-50 border-rose-200'
                          : 'border-slate-300 hover:border-slate-400'} ${date === data.today ? 'ring-2 ring-slate-900' : ''}`}>
                        <div className="flex items-baseline gap-1">
                          <span className={`text-xs font-semibold ${
                            hol || dow === 0 ? 'text-red-500' : dow === 6 ? 'text-blue-500' : 'text-slate-700'}`}>
                            {Number(date.slice(8, 10))}
                          </span>
                          {hol && <span className="text-xs text-rose-600 font-medium truncate">{hol}</span>}
                        </div>
                        {evs.filter(e => e.kind !== 'holiday').slice(0, 3).map((e, j) => (
                          <span key={j} className={`block rounded px-1 py-0.5 mt-0.5 text-xs truncate ${COLOR[e.kind]}`}>
                            {label(e)}
                          </span>
                        ))}
                        {evs.filter(e => e.kind !== 'holiday').length > 3 && (
                          <span className="block text-xs text-slate-500 mt-0.5">
                            +{evs.filter(e => e.kind !== 'holiday').length - 3}건
                          </span>
                        )}
                      </button>
                    )
                  })}
                </div>
                <p className="text-xs text-slate-500 mt-2">
                  날짜를 누르면 오른쪽에 그날 상세가 열리고, 상세의 ‘원본 보기’로 그 일정을 입력한 화면에 갑니다.
                  세무 마감 · 대출 상환일이 주말 · 공휴일이면 다음 영업일로, 급여일은 직전 영업일로 옮겨 표시하고 원래 기한을 함께 적습니다.
                </p>
              </>
            ) : (
              <Timeline data={data} events={shown} />
            )}
          </Card>

          {/* 오른쪽 — 선택한 날 상세 또는 다가오는 일정 */}
          <Card className="h-fit">
            {pickDate ? (<>
              <div className="flex items-center justify-between">
                <h2 className="font-bold text-slate-900 text-sm">
                  {pickDate.slice(5)} ({DOW_LABEL[dayOfWeek(pickDate)]})
                </h2>
                <button onClick={() => setPickDate(null)} className="text-xs text-slate-500 hover:text-slate-800">닫기</button>
              </div>
              {data.holidays[pickDate] && (
                <p className="text-xs text-rose-600 font-medium mt-1">{data.holidays[pickDate]}</p>
              )}
              <div className="mt-2 space-y-1.5">
                {pickEvents.filter(e => e.kind !== 'holiday').map((e, i) => (
                  <div key={i} className="border border-slate-200 rounded-lg px-2.5 py-1.5">
                    <div className="flex items-center gap-1.5">
                      <span className={`w-2 h-2 rounded-sm ${DOT[e.kind]}`} />
                      <span className="text-xs font-medium">{e.who ? `${e.who} · ` : ''}{e.title}</span>
                      {e.amount != null && (
                        <span className="ml-auto text-xs tabular-nums font-semibold">{won(e.amount)}</span>
                      )}
                    </div>
                    {e.note && <p className="text-xs text-slate-500 mt-0.5">{e.note}</p>}
                    {e.href && (
                      <Link href={e.href} className={btnCls('link', 'sm', '-ml-1 mt-0.5')}>
                        원본 보기 — {SOURCE_LABEL[e.href] ?? e.href}
                      </Link>
                    )}
                  </div>
                ))}
                {!pickEvents.filter(e => e.kind !== 'holiday').length && (
                  <p className="text-xs text-slate-500 py-4 text-center">일정이 없습니다.</p>
                )}
              </div>
            </>) : (<>
              <h2 className="font-bold text-slate-900 text-sm">다가오는 일정 <span className="text-xs font-normal text-slate-500">2주</span></h2>
              <div className="mt-2 space-y-1.5">
                {upcoming.filter(u => u.ev.kind !== 'holiday').map((u, i) => (
                  <div key={i} className="flex items-center gap-1.5 text-xs">
                    <span className="tabular-nums text-slate-500 w-10 shrink-0">{u.date.slice(5)}</span>
                    <span className={`w-2 h-2 rounded-sm shrink-0 ${DOT[u.ev.kind]}`} />
                    <span className="truncate">{u.ev.who ? `${u.ev.who} · ` : ''}{u.ev.title}</span>
                    {u.ev.amount != null && (
                      <span className="ml-auto tabular-nums text-slate-700 shrink-0">{won(u.ev.amount)}</span>
                    )}
                  </div>
                ))}
                {!upcoming.filter(u => u.ev.kind !== 'holiday').length && (
                  <p className="text-xs text-slate-500 py-4 text-center">2주 안에 예정된 일정이 없습니다.</p>
                )}
              </div>
            </>)}
          </Card>
        </div>
      )}
    </div>
  )
}

// 기간 타임라인 — 사람·항목을 행으로 놓고 기간을 막대로. 연속 휴가·아르바이트 기간 확인용
function Timeline({ data, events }: { data: Res; events: ScheduleEvent[] }) {
  const dates = monthDates(data.month)
  const last = dates.length
  const col = (d: string) => Number(d.slice(8, 10))

  // 사람이 있는 일정은 사람별로, 없는 일정(세무·대출)은 항목별로 묶는다
  const rows = useMemo(() => {
    const m = new Map<string, ScheduleEvent[]>()
    for (const e of events) {
      if (e.kind === 'holiday') continue
      const key = e.who ?? KIND_LABEL[e.kind]
      ;(m.get(key) ?? m.set(key, []).get(key)!).push(e)
    }
    return Array.from(m.entries())
  }, [events])

  if (!rows.length) return <p className="text-sm text-slate-500 py-12 text-center">표시할 일정이 없습니다.</p>

  return (
    <div className="overflow-x-auto">
      <div className="min-w-[760px]">
        <div className="grid" style={{ gridTemplateColumns: `110px repeat(${last}, 1fr)` }}>
          <span />
          {dates.map(d => (
            <span key={d} className={`text-xs text-center ${
              data.holidays[d] || dayOfWeek(d) === 0 ? 'text-red-400'
              : dayOfWeek(d) === 6 ? 'text-blue-400' : 'text-slate-500'}`}>
              {col(d)}
            </span>
          ))}
        </div>
        {rows.map(([who, evs]) => (
          <div key={who} className="grid items-center border-t border-slate-200"
            style={{ gridTemplateColumns: `110px repeat(${last}, 1fr)` }}>
            <span className="text-xs font-semibold text-slate-800 py-1.5 pr-2 truncate">{who}</span>
            <div className="relative col-span-full col-start-2 h-7">
              <div className="absolute inset-0 grid" style={{ gridTemplateColumns: `repeat(${last}, 1fr)` }}>
                {dates.map(d => (
                  <i key={d} className={`border-r border-slate-200 ${
                    data.holidays[d] ? 'bg-rose-50' : [0, 6].includes(dayOfWeek(d)) ? 'bg-slate-50' : ''}`} />
                ))}
              </div>
              {/* 휴가는 주말·공휴일에서 막대를 끊는다 (그날은 휴가가 아니라 쉬는 날) */}
              {evs.flatMap((e, i) => eventSegments(e, data.holidays)
                .filter(([a, b]) => b >= dates[0] && a <= dates[last - 1])
                .map(([a, b], j) => {
                  const s = col(a < dates[0] ? dates[0] : a)
                  const en = col(b > dates[last - 1] ? dates[last - 1] : b)
                  return (
                    <div key={`${i}-${j}`}
                      className={`absolute top-1 h-5 rounded text-xs leading-5 px-1.5 truncate ${COLOR[e.kind]}`}
                      style={{ left: `${((s - 1) / last) * 100}%`, width: `${((en - s + 1) / last) * 100}%` }}
                      title={`${e.title}${e.note ? ` — ${e.note}` : ''}`}>
                      {e.title}
                    </div>
                  )
                }))}
            </div>
          </div>
        ))}
      </div>
      <p className="text-xs text-slate-500 mt-2">
        회색은 주말, 분홍은 공휴일. 휴가 막대는 주말 · 공휴일에서 끊어 그립니다. 사람이 있는 일정은 직원별 행으로, 세무·대출은 항목 행으로 묶습니다.
      </p>
    </div>
  )
}
