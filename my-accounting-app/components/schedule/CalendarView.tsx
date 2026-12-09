'use client'

import Link from 'next/link'
import { useCallback, useEffect, useMemo, useState } from 'react'
import { Card, btnCls, chipCls, fieldBox } from '@/components/ui/kit'
import { useNotifRefresh } from '@/lib/use-notif-refresh'
import EventFormModal from '@/components/schedule/EventFormModal'
import EventDetailModal from '@/components/schedule/EventDetailModal'
import type { EventView } from '@/lib/schedule-events'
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
// 직접 등록 일정(1500): 일정 줄을 누르면 상세 창, 빈 날짜를 두 번 누르면 등록 창. 인사 · 총무(/hr/schedule)와
// 내 일정(/me/schedule)이 같은 부품을 쓰고 api 만 다르다(보이는 범위는 서버가 정한다).

interface Res {
  month: string
  today: string
  holidays: HolidayMap
  events: ScheduleEvent[]
  showMoney: boolean
  eventsReady?: boolean
  canCreate?: boolean
  myId?: string | null
}

const COLOR: Record<ScheduleKind, string> = {
  leave: 'bg-red-100 text-red-700',
  leave_pending: 'bg-red-50 text-red-400 border border-dashed border-red-200',
  peer_leave: 'bg-slate-100 text-slate-700 border border-dashed border-slate-400',
  parttime: 'bg-violet-100 text-violet-700',
  loan: 'bg-amber-100 text-amber-700',
  payroll: 'bg-yellow-100 text-yellow-800',
  tax: 'bg-sky-100 text-sky-700',
  company: 'bg-emerald-100 text-emerald-700',
  meeting: 'bg-orange-100 text-orange-700',
  other: 'bg-slate-100 text-slate-700',
  visit: 'bg-teal-100 text-teal-700',
  education: 'bg-indigo-100 text-indigo-700',
  birthday: 'bg-fuchsia-100 text-fuchsia-700',
  holiday: 'bg-rose-100 text-rose-600',
}
const DOT: Record<ScheduleKind, string> = {
  leave: 'bg-red-500', leave_pending: 'bg-red-200', peer_leave: 'bg-slate-400', parttime: 'bg-violet-500',
  loan: 'bg-amber-500', payroll: 'bg-yellow-500', tax: 'bg-sky-500',
  company: 'bg-emerald-500', meeting: 'bg-orange-500', other: 'bg-slate-400',
  visit: 'bg-teal-500', education: 'bg-indigo-500',
  birthday: 'bg-fuchsia-500', holiday: 'bg-rose-300',
}
// 자금 항목 — 회계 권한이 없으면 서버가 아예 안 보내므로 칩도 숨긴다
const MONEY_KINDS: ScheduleKind[] = ['loan', 'tax']
const ALL_KINDS: ScheduleKind[] = [
  'leave', 'leave_pending', 'peer_leave', 'birthday', 'meeting', 'visit', 'education', 'parttime', 'payroll', 'loan', 'tax', 'company', 'other', 'holiday',
]
const LEAVE_KINDS: ScheduleKind[] = ['leave', 'leave_pending', 'peer_leave']   // 프로젝트 일정 탭 '휴가' 칩 묶음
const CANCEL_CLS = 'bg-slate-100 text-slate-500 line-through'
const won = (n: number) => n.toLocaleString('ko-KR')

export default function CalendarView({ api = '/api/schedule', initialEventId, myId, project, onChanged, notReadyText }: {
  api?: string                 // /api/schedule (인사 · 총무 · 경영 현황) | /api/me/schedule (내 일정) | /api/me/projects/<id>/schedule (프로젝트 일정, 1601)
  initialEventId?: string      // 알림을 눌러 들어오면 그 일정 상세를 연다
  myId?: string | null
  project?: { id: string; name: string; attendees: string[] } | null   // 프로젝트 일정 탭 — 등록 창에 프로젝트 · 기본 관련 인원
  onChanged?: () => void       // 등록 · 수정 · 취소 뒤(프로젝트 일정표 새로고침용)
  notReadyText?: string        // 일정 표가 준비 안 됐을 때 안내(기본 = 1500 안내)
}) {
  const [data, setData] = useState<Res | null>(null)
  const [month, setMonth] = useState(kstMonthNow())
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [off, setOff] = useState<ScheduleKind[]>([])          // 꺼둔 항목
  const [view, setView] = useState<'month' | 'timeline'>('month')
  const [pickDate, setPickDate] = useState<string | null>(null)
  const [showCancelled, setShowCancelled] = useState(false)
  // '내 일정만'은 켜 두면 다음에도 켜진 채로 연다 (2026-12-07 사용자 결정 — 이 브라우저에만 기억, 화면 종류별로 따로)
  const mineKey = `daol:cal-mine-only:${api.startsWith('/api/me/projects/') ? 'project' : api}`
  const [mineOnly, setMineOnlyState] = useState(false)
  useEffect(() => { try { setMineOnlyState(localStorage.getItem(mineKey) === '1') } catch { /* 저장소를 못 쓰면 기본값 */ } }, [mineKey])
  const setMineOnly = (f: (v: boolean) => boolean) => setMineOnlyState(v => {
    const nv = f(v)
    try { localStorage.setItem(mineKey, nv ? '1' : '0') } catch { /* 무시 */ }
    return nv
  })
  // 프로젝트 일정 탭 보기 (2026-12-09 사용자 결정 — 시안 docs/mockups/프로젝트일정탭_보기칩_시안.html):
  //  'project' = 이 프로젝트 일정 + 관련 인원 휴가(기본, 기억 안 함) / 'all' = 관련 인원 전체 일정(서버가 내려 준 것 전부).
  //  프로젝트 모드에서는 '내 일정만' · '기타' · '공휴일' 칩을 두지 않고(기타 · 공휴일은 늘 보임), 휴가(대기)는 '휴가' 칩에 합친다.
  const [projView, setProjView] = useState<'project' | 'all'>('project')
  const projectOnly = !!project && projView === 'project'
  const [detailId, setDetailId] = useState<string | null>(initialEventId ?? null)
  const [form, setForm] = useState<{ initial?: EventView | null; date?: string | null } | null>(null)

  // quiet = 자동 갱신(로딩 표시 · 선택한 날짜를 건드리지 않음)
  const load = useCallback(async (quiet = false) => {
    if (!quiet) setLoading(true)
    const res = await fetch(`${api}?month=${month}`)
    const json = await res.json().catch(() => ({}))
    if (!quiet) setLoading(false)
    if (!res.ok) { if (!quiet) setError(json.error ?? '조회 실패'); return }
    setError(null); setData(json)
    if (!quiet) setPickDate(null)
  }, [month, api])
  useEffect(() => { load() }, [load])
  useNotifRefresh(() => load(true))

  const toggle = (k: ScheduleKind) =>
    setOff(s => s.includes(k) ? s.filter(x => x !== k) : [...s, k])
  // 프로젝트 모드의 '휴가' 칩 = 휴가 + 휴가(대기)를 함께 켜고 끈다
  const toggleMany = (ks: ScheduleKind[]) =>
    setOff(s => ks.every(k => s.includes(k)) ? s.filter(x => !ks.includes(x)) : Array.from(new Set([...s, ...ks])))

  // 보기(프로젝트 모드)까지 걸린 범위 — 종류 칩 건수도 이 기준
  const scoped = useMemo(
    () => (data?.events ?? []).filter(e => (project || !mineOnly || e.mine || e.kind === 'holiday')
      && (!projectOnly || e.project || e.kind === 'holiday' || LEAVE_KINDS.includes(e.kind))),
    [data, mineOnly, projectOnly, project])
  const shown = useMemo(
    () => scoped.filter(e => !off.includes(e.kind) && (showCancelled || !e.cancelled)),
    [scoped, off, showCancelled])
  const byDate = useMemo(
    () => data ? spreadByDate(shown, data.month, data.holidays) : {},
    [shown, data])
  const counts = useMemo(() => {
    const c: Partial<Record<ScheduleKind, number>> = {}
    for (const e of scoped) if (!e.cancelled) c[e.kind] = (c[e.kind] ?? 0) + 1
    return c
  }, [scoped])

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
    `${e.time ? `${e.time} ` : ''}${e.who ? `${e.who} · ` : ''}${e.title}${e.amount ? ` ${won(e.amount)}` : ''}`
  const cancelledCount = (data?.events ?? []).filter(e => e.cancelled).length
  const canCreate = !!data?.canCreate && data.eventsReady !== false
  const openCreate = (date?: string | null) => setForm({ date: date ?? pickDate ?? data?.today ?? null })
  const openEdit = async (ev: EventView) => { setDetailId(null); setForm({ initial: ev }) }
  // 프로젝트 일정 탭에서는 회사 일정과 섞여 보이므로 이 프로젝트 일정에 보라 테두리를 둔다
  const chipColor = (e: ScheduleEvent) => `${e.cancelled ? CANCEL_CLS : COLOR[e.kind]}${e.project ? ' ring-2 ring-inset ring-violet-500 font-semibold' : ''}`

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
        {project && (
          <div className="ml-auto flex border border-slate-400 rounded-lg overflow-hidden text-sm font-semibold" title="이 프로젝트 일정만 = 이 프로젝트 일정 + 관련 인원 휴가 / 전체 보기 = 관련 인원의 전체 일정">
            <button onClick={() => setProjView('project')}
              className={`px-3 py-1.5 ${projView === 'project' ? 'bg-violet-700 text-white' : 'bg-white text-slate-700 hover:bg-slate-50'}`}>이 프로젝트 일정만</button>
            <button onClick={() => setProjView('all')}
              className={`px-3 py-1.5 border-l border-slate-400 ${projView === 'all' ? 'bg-violet-700 text-white' : 'bg-white text-slate-700 hover:bg-slate-50'}`}>전체 보기</button>
          </div>
        )}
        {canCreate && (
          <button onClick={() => openCreate()} className={btnCls('primary', 'md', project ? '' : 'ml-auto')}>+ 일정 등록</button>
        )}
      </div>
      {data && data.eventsReady === false && (
        <div className="mt-3 px-4 py-2.5 bg-amber-50 text-amber-900 text-sm rounded-lg">
          {notReadyText ?? '직접 등록 일정은 1500 마이그레이션 실행 후 쓸 수 있습니다. 지금은 기존 항목만 보입니다.'}
        </div>
      )}

      {error && <div className="my-3 px-4 py-2.5 bg-red-50 text-red-700 text-sm rounded-lg">{error}</div>}

      {/* 항목 필터 */}
      <div className="flex gap-1.5 flex-wrap my-3">
        {ALL_KINDS.map(k => {
          if (project && (k === 'other' || k === 'holiday' || k === 'leave_pending' || k === 'peer_leave')) return null   // 프로젝트 모드: 기타 · 공휴일 칩 없음, 휴가(대기)는 '휴가'에 합침
          const group = project && k === 'leave' ? LEAVE_KINDS : [k]
          const n = group.reduce((a, x) => a + (counts[x] ?? 0), 0)
          const on = !group.every(x => off.includes(x))
          if (!data?.showMoney && MONEY_KINDS.includes(k)) return null
          if (n === 0 && !['leave', 'meeting'].includes(k)) return null   // 없는 종류는 칩을 숨겨 줄을 짧게
          return (
            <button key={k} onClick={() => (group.length > 1 ? toggleMany(group) : toggle(k))}
              className={chipCls(on)}>
              <span className={`w-2 h-2 rounded-sm ${DOT[k]}`} />
              {KIND_LABEL[k]} {n}
            </button>
          )
        })}
        {cancelledCount > 0 && (
          <button onClick={() => setShowCancelled(v => !v)} className={chipCls(showCancelled)}>
            <span className="w-2 h-2 rounded-sm bg-slate-300" />취소된 일정 {cancelledCount}
          </button>
        )}
        {!project && <button onClick={() => setMineOnly(v => !v)} className={chipCls(mineOnly)}>내 일정만</button>}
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
                      <div key={date} role="button" tabIndex={0}
                        onClick={() => setPickDate(date === pickDate ? null : date)}
                        onDoubleClick={() => { if (canCreate) openCreate(date) }}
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
                          <span key={j}
                            onClick={ev => { if (e.eventId) { ev.stopPropagation(); setDetailId(e.eventId) } }}
                            className={`block rounded px-1 py-0.5 mt-0.5 text-xs truncate ${chipColor(e)} ${e.eventId ? 'cursor-pointer hover:ring-1 hover:ring-slate-400' : ''}`}>
                            {label(e)}
                          </span>
                        ))}
                        {evs.filter(e => e.kind !== 'holiday').length > 3 && (
                          <span className="block text-xs text-slate-500 mt-0.5">
                            +{evs.filter(e => e.kind !== 'holiday').length - 3}건
                          </span>
                        )}
                      </div>
                    )
                  })}
                </div>
                <p className="text-xs text-slate-500 mt-2">
                  날짜를 누르면 오른쪽에 그날 상세가 열리고, 직접 등록한 일정은 일정 줄을 누르면 상세 창이 열립니다{canCreate ? '(빈 날짜를 두 번 누르면 그 날짜로 등록)' : ''}. 상세의 ‘원본 보기’로 그 일정을 입력한 화면에 갑니다.
                  세무 마감 · 대출 상환일이 주말 · 공휴일이면 다음 영업일로, 급여일은 직전 영업일로 옮겨 표시하고 원래 기한을 함께 적습니다.
                </p>
              </>
            ) : (
              <Timeline data={data} events={shown} onPick={setDetailId} />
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
                  <div key={i} onClick={() => { if (e.eventId) setDetailId(e.eventId) }}
                    className={`border rounded-lg px-2.5 py-1.5 ${e.eventId ? 'border-slate-300 cursor-pointer hover:border-blue-500 hover:bg-blue-50' : 'border-slate-200'}`}>
                    <div className="flex items-center gap-1.5">
                      <span className={`w-2 h-2 rounded-sm ${e.cancelled ? 'bg-slate-300' : DOT[e.kind]}`} />
                      <span className={`text-xs font-medium ${e.cancelled ? 'line-through text-slate-500' : ''}`}>{e.time ? <b className="mr-1">{e.time}</b> : null}{e.who ? `${e.who} · ` : ''}{e.title}</span>
                      {e.project && <span className="text-xs font-bold text-violet-700 shrink-0">프로젝트</span>}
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
                  <div key={i} onClick={() => { if (u.ev.eventId) setDetailId(u.ev.eventId) }}
                    className={`flex items-center gap-1.5 text-xs ${u.ev.eventId ? 'cursor-pointer hover:text-blue-700' : ''}`}>
                    <span className="tabular-nums text-slate-500 w-10 shrink-0">{u.date.slice(5)}</span>
                    <span className={`w-2 h-2 rounded-sm shrink-0 ${u.ev.cancelled ? 'bg-slate-300' : DOT[u.ev.kind]}`} />
                    <span className={`truncate ${u.ev.cancelled ? 'line-through text-slate-500' : ''}`}>{u.ev.time ? `${u.ev.time} ` : ''}{u.ev.who ? `${u.ev.who} · ` : ''}{u.ev.title}</span>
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

      {detailId && (
        <EventDetailModal id={detailId} onClose={() => setDetailId(null)} onChanged={() => { load(true); onChanged?.() }} onEdit={openEdit} />
      )}
      {form && (
        <EventFormModal initial={form.initial} date={form.date} myId={data?.myId ?? myId} project={project}
          onClose={() => setForm(null)}
          onSaved={id => { setForm(null); load(true); onChanged?.(); if (id) setDetailId(id) }} />
      )}
    </div>
  )
}

// 기간 타임라인 — 사람·항목을 행으로 놓고 기간을 막대로. 연속 휴가·아르바이트 기간 확인용
function Timeline({ data, events, onPick }: { data: Res; events: ScheduleEvent[]; onPick: (id: string) => void }) {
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
                      onClick={() => { if (e.eventId) onPick(e.eventId) }}
                      className={`absolute top-1 h-5 rounded text-xs leading-5 px-1.5 truncate ${e.cancelled ? CANCEL_CLS : COLOR[e.kind]} ${e.project ? 'ring-2 ring-inset ring-violet-500 font-semibold' : ''} ${e.eventId ? 'cursor-pointer' : ''}`}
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
