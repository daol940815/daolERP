'use client'

// 프로젝트 내역 › 진행 현황 탭 (첫 화면, 2026-12-08 사용자 요청 — 시안 docs/mockups/프로젝트내역_첫화면_일정진행_시안.html)
// 금액은 싣지 않는다(목록 · 금액 탭). 요약 카드 → 진행 표(진행률 막대 + 기간 경과 선) → 일정표(5개월 막대) → 다가오는 일정 · 할 일.
// 진행률 · 판정은 서버가 계산한다(lib/projects.ts progressVerdict). 하루 전 경고 = 오늘 · 내일 마감인데 안 끝난 할 일(마감 임박).

import { useCallback, useEffect, useMemo, useState } from 'react'
import { useRouter } from 'next/navigation'
import EventDetailModal from '@/components/schedule/EventDetailModal'
import { Badge, Card, Chip, FilterRow, KpiCard, KpiGrid, SectionTitle, TableCard, tbl, type Tone } from '@/components/ui/kit'
import { useNotifRefresh } from '@/lib/use-notif-refresh'
import {
  PROGRESS_VERDICT_LABEL, PROJECT_KINDS, PROJECT_KIND_LABEL, addDays, daysBetween,
  type ProgressVerdict, type ProjectKind,
} from '@/lib/projects'
import { hhmm } from '@/lib/schedule-events'
import { KIND_TONE } from '@/components/projects/ProjectsList'

type Phase = 'prep' | 'run' | 'wait' | 'done'
interface BoardProject {
  id: string; name: string; kind: ProjectKind; round: number; series_id: string | null
  start_date: string; end_date: string | null; closed_at: string | null; customer_label: string | null
  owner_name: string | null; member_count: number; mine: boolean
  todo: { total: number; done: number; overdue: number; soon: number }
  elapsed: number; verdict: ProgressVerdict; phase: Phase
  stage?: { name: string; index: number; count: number } | null
  next: { type: 'event' | 'todo'; id: string; title: string; date: string; start_time: string | null } | null
}
interface BoardEvent { id: string; project_id: string; title: string; start_date: string; end_date: string; all_day: boolean; start_time: string | null; end_time: string | null; location: string | null }
interface BoardTodo { id: string; project_id: string; title: string; due_date: string; assignee_id: string | null; assignee_name: string | null }
interface BoardRes { ready: boolean; hint?: string; today: string; myId: string | null; projects: BoardProject[]; events: BoardEvent[]; todos: BoardTodo[] }

const VERDICT_TONE: Record<ProgressVerdict, Tone> = { ok: 'green', soon: 'amber', late: 'red', prep: 'gray', wait: 'amber', done: 'blue' }
const VERDICT_ORDER: Record<ProgressVerdict, number> = { late: 0, soon: 1, ok: 2, prep: 3, wait: 4, done: 5 }
const SPAN_CLS: Record<ProjectKind, string> = {
  client: 'bg-blue-200 border-blue-400', internal: 'bg-emerald-200 border-emerald-400', promo: 'bg-amber-200 border-amber-400',
}
const DOW = ['일', '월', '화', '수', '목', '금', '토']
const dow = (d: string) => DOW[new Date(`${d}T00:00:00Z`).getUTCDay()]
const md = (d: string) => `${d.slice(5)} (${dow(d)})`
const shortPeriod = (p: BoardProject, today: string) => {
  const y = today.slice(0, 4)
  const f = (d: string) => (d.slice(0, 4) === y ? d.slice(5) : d.slice(2))
  return !p.end_date || p.end_date === p.start_date ? f(p.start_date) : `${f(p.start_date)} ~ ${f(p.end_date)}`
}
const dLabel = (n: number) => (n === 0 ? '오늘' : n > 0 ? `D-${n}` : `${-n}일 지남`)
const monthStart = (ym: string) => `${ym}-01`
const addMonths = (ym: string, n: number) => {
  const [y, m] = ym.split('-').map(Number)
  const t = y * 12 + (m - 1) + n
  return `${Math.floor(t / 12)}-${String((t % 12) + 1).padStart(2, '0')}`
}

export default function ProjectsBoard() {
  const router = useRouter()
  const [data, setData] = useState<BoardRes | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [kinds, setKinds] = useState<ProjectKind[]>([])
  const [mineOnly, setMineOnly] = useState(false)
  const [withDone, setWithDone] = useState(false)
  const [kpi, setKpi] = useState<'run' | 'late' | null>(null)
  const [myTodos, setMyTodos] = useState(false)
  const [monthOff, setMonthOff] = useState(0)
  const [eventId, setEventId] = useState<string | null>(null)

  const load = useCallback(async () => {
    const res = await fetch('/api/me/projects/board')
    const j = await res.json().catch(() => ({}))
    if (!res.ok) { setError(j.error ?? '조회 실패'); return }
    setError(null); setData(j)
  }, [])
  useEffect(() => { load() }, [load])
  useNotifRefresh(load)

  const today = data?.today ?? ''
  const base = useMemo(() => (data?.projects ?? []).filter(p => {
    if (!withDone && p.phase === 'done') return false
    if (kinds.length && !kinds.includes(p.kind)) return false
    if (mineOnly && !p.mine) return false
    return true
  }), [data, withDone, kinds, mineOnly])
  const shown = useMemo(() => base
    .filter(p => kpi === 'run' ? p.phase === 'run' : kpi === 'late' ? p.verdict === 'late' : true)
    .sort((a, b) => VERDICT_ORDER[a.verdict] - VERDICT_ORDER[b.verdict] || (a.end_date ?? a.start_date).localeCompare(b.end_date ?? b.start_date)),
  [base, kpi])
  const baseIds = useMemo(() => new Set(base.map(p => p.id)), [base])
  const nameOf = useMemo(() => new Map((data?.projects ?? []).map(p => [p.id, p.name])), [data])

  if (data && !data.ready) return <div className="px-4 py-3 bg-amber-50 text-amber-900 text-sm rounded-lg">{data.hint}</div>
  if (!data) return error ? <div className="my-3 px-4 py-2.5 bg-red-50 text-red-700 text-sm rounded-lg">{error}</div> : <div className={tbl.empty}>불러오는 중...</div>

  // 요약 카드 숫자 — 위 칩(성격 · 내가 참여 · 완료 포함)이 걸린 범위
  const sunday = addDays(today, (7 - new Date(`${today}T00:00:00Z`).getUTCDay()) % 7)
  const monday = addDays(sunday, -6)
  const tomorrow = addDays(today, 1)
  const myId = data.myId
  const evs = data.events.filter(e => baseIds.has(e.project_id))
  const tds = data.todos.filter(t => baseIds.has(t.project_id))
  const weekEvents = evs.filter(e => e.start_date <= sunday && e.end_date >= monday).length
  const overdue = tds.filter(t => t.due_date < today)
  const soon = tds.filter(t => t.due_date >= today && t.due_date <= tomorrow)
  const weekDue = tds.filter(t => t.due_date >= today && t.due_date <= sunday)
  const isMine = (t: BoardTodo) => !!myId && t.assignee_id === myId
  const upcoming = evs.filter(e => e.end_date >= today && e.start_date <= addDays(today, 13))
  const todoList = [...overdue, ...weekDue.filter(t => !overdue.includes(t))].filter(t => !myTodos || isMine(t))

  const openTodos = (pid: string) => router.push(`/me/projects/${pid}?tab=todos`)

  // 일정표(5개월)
  const ym0 = addMonths(today.slice(0, 7), monthOff)
  const months = Array.from({ length: 5 }, (_, i) => addMonths(ym0, i))
  const winStart = monthStart(months[0])
  const winEnd = addDays(monthStart(addMonths(ym0, 5)), -1)
  const winDays = daysBetween(winStart, winEnd) + 1
  const pos = (d: string) => Math.min(100, Math.max(0, (daysBetween(winStart, d) / winDays) * 100))
  const ganttRows = shown.filter(p => p.start_date <= winEnd && (p.end_date ?? p.start_date) >= winStart
    || evs.some(e => e.project_id === p.id && e.start_date >= winStart && e.start_date <= winEnd))
  const todayIn = today >= winStart && today <= winEnd

  return (
    <div>
      {error && <div className="my-3 px-4 py-2.5 bg-red-50 text-red-700 text-sm rounded-lg">{error}</div>}

      <KpiGrid cols={5}>
        <KpiCard label="진행 중" value={base.filter(p => p.phase === 'run').length}
          sub={`준비 중 ${base.filter(p => p.phase === 'prep').length} · 마감 대기 ${base.filter(p => p.phase === 'wait').length}`}
          active={kpi === 'run'} onClick={() => setKpi(k => k === 'run' ? null : 'run')} />
        <KpiCard label="늦어지는 프로젝트" value={base.filter(p => p.verdict === 'late').length} tone="red"
          sub="기한 지난 할 일 · 진행률 뒤처짐" active={kpi === 'late'} onClick={() => setKpi(k => k === 'late' ? null : 'late')} />
        <KpiCard label="이번 주 일정" value={weekEvents} sub={`${monday.slice(5)} ~ ${sunday.slice(5)}`} />
        <KpiCard label="기한 지난 할 일" value={overdue.length} tone="red" sub={`내 할 일 ${overdue.filter(isMine).length}`} />
        <KpiCard label="마감 임박 할 일(오늘 · 내일)" value={soon.length} tone="amber"
          sub={`이번 주 기한 ${weekDue.length} · 내 할 일 ${soon.filter(isMine).length}`} />
      </KpiGrid>

      <FilterRow>
        <Chip on={!kinds.length} onClick={() => setKinds([])}>성격 전체</Chip>
        {PROJECT_KINDS.map(k => <Chip key={k} on={kinds.includes(k)} onClick={() => setKinds(s => s.includes(k) ? s.filter(x => x !== k) : [...s, k])}>{PROJECT_KIND_LABEL[k]}</Chip>)}
        <span className="w-px h-5 bg-slate-300 mx-1" />
        <Chip on={mineOnly} onClick={() => setMineOnly(x => !x)}>내가 참여</Chip>
        <Chip on={withDone} onClick={() => setWithDone(x => !x)}>완료 포함</Chip>
      </FilterRow>

      <TableCard>
        <table className={`${tbl.table} min-w-[1100px]`}>
          <thead><tr>
            <th className={tbl.th}>프로젝트</th><th className={tbl.th}>성격</th><th className={tbl.th}>담당</th><th className={tbl.th}>기간</th>
            <th className={tbl.th}>진행률 <span className="font-normal">(막대 = 할 일 완료 · 세로선 = 오늘)</span></th>
            <th className={`${tbl.th} text-center`}>할 일</th><th className={`${tbl.th} text-center`}>기한</th>
            <th className={tbl.th}>다음 일정</th><th className={`${tbl.th} text-center`}>판정</th>
          </tr></thead>
          <tbody>
            {shown.map(p => {
              const end = p.end_date ?? p.start_date
              const rate = p.todo.total ? p.todo.done / p.todo.total : null
              const fill = p.verdict === 'late' ? 'bg-red-500' : p.verdict === 'soon' ? 'bg-amber-500' : 'bg-blue-500'
              return (
                <tr key={p.id} onClick={() => router.push(`/me/projects/${p.id}`)} className={`${tbl.tr} cursor-pointer`}>
                  <td className={tbl.td}>
                    <span className={tbl.name}>{p.name}</span>
                    {(p.round > 1 || p.series_id) && <span className="ml-1.5 text-xs font-bold text-violet-700">{p.round}회차</span>}
                    <span className={tbl.sub}>{[p.stage ? `${p.stage.index}/${p.stage.count} ${p.stage.name}` : null, p.customer_label, `참여 ${p.member_count}명`].filter(Boolean).join(' · ')}</span>
                  </td>
                  <td className={tbl.td}><Badge tone={KIND_TONE[p.kind]}>{PROJECT_KIND_LABEL[p.kind]}</Badge></td>
                  <td className={`${tbl.td} whitespace-nowrap`}>{p.owner_name ?? '-'}</td>
                  <td className={`${tbl.td} whitespace-nowrap tabular-nums`}>
                    {shortPeriod(p, today)}
                    <span className={tbl.sub}>
                      {p.phase === 'prep' ? `시작까지 ${daysBetween(today, p.start_date)}일`
                        : p.phase === 'run' ? `${dLabel(daysBetween(today, end))} · 기간 ${Math.round(p.elapsed * 100)}% 지남`
                        : p.phase === 'wait' ? `기간 끝남 · ${daysBetween(end, today)}일 지남` : '마감'}
                    </span>
                  </td>
                  <td className={tbl.td}>
                    <div className="relative h-3.5 w-48 rounded-full bg-slate-100 border border-slate-300">
                      {rate !== null && <div className={`absolute inset-y-0 left-0 rounded-full ${fill}`} style={{ width: `${rate * 100}%` }} />}
                      {p.phase !== 'prep' && <div className="absolute -top-1 -bottom-1 w-0.5 bg-slate-900" style={{ left: `calc(${p.elapsed * 100}% - 1px)` }} />}
                    </div>
                    <div className="mt-0.5 text-xs text-slate-700 tabular-nums">
                      {rate === null ? '할 일 없음' : `${Math.round(rate * 100)}% (${p.todo.done} / ${p.todo.total})`}{p.phase === 'prep' ? ' · 시작 전' : ''}
                    </div>
                  </td>
                  <td className={`${tbl.td} text-center tabular-nums whitespace-nowrap`}>{p.todo.total ? `${p.todo.done} / ${p.todo.total}` : <span className="text-slate-400">-</span>}</td>
                  <td className={`${tbl.td} text-center whitespace-nowrap`}>
                    {p.todo.overdue || p.todo.soon ? (
                      <button type="button" onClick={e => { e.stopPropagation(); openTodos(p.id) }} className="text-xs font-bold hover:underline">
                        {p.todo.overdue > 0 && <span className="text-red-700">지남 {p.todo.overdue}</span>}
                        {p.todo.overdue > 0 && p.todo.soon > 0 && <span className="text-slate-400"> · </span>}
                        {p.todo.soon > 0 && <span className="text-amber-800">임박 {p.todo.soon}</span>}
                      </button>
                    ) : <span className="text-slate-400">-</span>}
                  </td>
                  <td className={tbl.td}>
                    {p.next ? (
                      <button type="button" className="text-left hover:underline"
                        onClick={e => { e.stopPropagation(); if (p.next!.type === 'event') setEventId(p.next!.id); else openTodos(p.id) }}>
                        <span className="whitespace-nowrap">{md(p.next.date)}{p.next.start_time ? ` ${hhmm(p.next.start_time)}` : ''}</span> {p.next.type === 'todo' && <span className="text-xs text-slate-600">할 일 · </span>}{p.next.title}
                        <span className={tbl.sub}>{dLabel(daysBetween(today, p.next.date))}</span>
                      </button>
                    ) : <span className="text-slate-500">남은 일정 없음</span>}
                  </td>
                  <td className={`${tbl.td} text-center`}><Badge tone={VERDICT_TONE[p.verdict]}>{PROGRESS_VERDICT_LABEL[p.verdict]}</Badge></td>
                </tr>
              )
            })}
            {!shown.length && <tr><td colSpan={9} className={tbl.empty}>{data.projects.length ? '조건에 맞는 프로젝트가 없습니다.' : '아직 프로젝트가 없습니다. 오른쪽 위 "+ 새 프로젝트"로 만들어 주세요.'}</td></tr>}
          </tbody>
        </table>
      </TableCard>
      <p className="mt-2 text-xs text-slate-600">
        진행률 = 끝낸 할 일 ÷ 전체 할 일. 늦어짐 = 기한 지난 할 일이 있거나 기간이 진행률보다 30%p 넘게 앞섬. 마감 임박 = 오늘 · 내일 마감인데 안 끝난 할 일(알림 종에도 뜹니다).
        줄을 누르면 상세, 다음 일정을 누르면 일정 상세, 기한 숫자를 누르면 할 일 탭으로 갑니다. 금액은 &lsquo;목록 · 금액&rsquo; 탭에 있습니다.
      </p>

      {/* 일정표 */}
      <div className="mt-5">
        <div className="flex items-center gap-1.5 flex-wrap mb-2">
          <SectionTitle className="mb-0" hint="막대 = 프로젝트 기간(색 = 성격, 어두운 부분 = 진행률) · 점 = 프로젝트 일정(빈 점 = 지난 일정) · 빨간 선 = 오늘">
            일정표 — {months[0].replace('-', '.')} ~ {months[4].replace('-', '.')}
          </SectionTitle>
          <span className="flex-1" />
          <Chip onClick={() => setMonthOff(o => o - 1)}>이전</Chip>
          <Chip on={monthOff === 0} onClick={() => setMonthOff(0)}>이번 달부터</Chip>
          <Chip onClick={() => setMonthOff(o => o + 1)}>다음</Chip>
        </div>
        <TableCard>
          <div className="min-w-[900px]">
            <div className="grid grid-cols-[14rem_1fr] bg-slate-100 border-b border-slate-300 text-xs font-bold text-slate-900">
              <div className="px-3 py-2 border-r border-slate-300">프로젝트</div>
              <div className="grid grid-cols-5">{months.map(m => <div key={m} className="px-2 py-2 border-l border-slate-200 first:border-l-0">{m}</div>)}</div>
            </div>
            {ganttRows.map(p => {
              const s = p.start_date < winStart ? winStart : p.start_date
              const e = (p.end_date ?? p.start_date) > winEnd ? winEnd : (p.end_date ?? p.start_date)
              const left = pos(s)
              const width = Math.max(0.6, ((daysBetween(s, e) + 1) / winDays) * 100)
              const rate = p.todo.total ? p.todo.done / p.todo.total : 0
              return (
                <div key={p.id} className="grid grid-cols-[14rem_1fr] border-b border-slate-200 last:border-b-0">
                  <button type="button" onClick={() => router.push(`/me/projects/${p.id}`)} className="px-3 py-2 text-left text-sm border-r border-slate-300 truncate hover:underline">{p.name}</button>
                  <div className="relative h-11 grid grid-cols-5">
                    {months.map(m => <div key={m} className="border-l border-slate-200 first:border-l-0" />)}
                    {p.start_date <= winEnd && (p.end_date ?? p.start_date) >= winStart && (
                      <button type="button" title={`${p.name} ${shortPeriod(p, today)}`} onClick={() => router.push(`/me/projects/${p.id}`)}
                        className={`absolute top-3.5 h-4 rounded border overflow-hidden ${SPAN_CLS[p.kind]}`} style={{ left: `${left}%`, width: `${width}%` }}>
                        <span className="absolute inset-y-0 left-0 bg-slate-900/25" style={{ width: `${rate * 100}%` }} />
                      </button>
                    )}
                    {evs.filter(x => x.project_id === p.id && x.start_date >= winStart && x.start_date <= winEnd).map(x => (
                      <button key={x.id} type="button" title={`${md(x.start_date)} ${x.title}`} onClick={() => setEventId(x.id)}
                        className={`absolute top-2 w-2.5 h-2.5 -ml-[0.3125rem] rounded-full border-2 border-white ring-1 ring-violet-600 z-10 ${x.end_date < today ? 'bg-white' : 'bg-violet-600'}`}
                        style={{ left: `${pos(x.start_date)}%` }} />
                    ))}
                    {todayIn && <div className="absolute inset-y-0 w-0.5 bg-red-600 z-20 pointer-events-none" style={{ left: `${pos(today)}%` }} />}
                  </div>
                </div>
              )
            })}
            {!ganttRows.length && <div className={tbl.empty}>이 기간에 걸친 프로젝트가 없습니다.</div>}
          </div>
        </TableCard>
      </div>

      <div className="grid gap-3 mt-4 lg:grid-cols-2">
        <Card>
          <SectionTitle hint="오늘부터 2주, 누르면 일정 상세">다가오는 일정</SectionTitle>
          {upcoming.map(e => (
            <button key={e.id} type="button" onClick={() => setEventId(e.id)} className="flex w-full gap-3 py-1.5 border-t border-slate-200 text-left hover:bg-slate-50">
              <span className={`w-24 shrink-0 text-sm font-bold whitespace-nowrap ${e.start_date <= today ? 'text-red-700' : 'text-slate-900'}`}>{md(e.start_date < today ? today : e.start_date)}</span>
              <span className="text-sm text-slate-900">
                {e.title}{!e.all_day && e.start_time ? ` ${hhmm(e.start_time)}` : ''}{e.location ? ` · ${e.location}` : ''}
                <span className="block text-xs font-bold text-violet-700">{nameOf.get(e.project_id)}</span>
              </span>
            </button>
          ))}
          {!upcoming.length && <div className="py-6 text-center text-sm text-slate-600">2주 안에 프로젝트 일정이 없습니다.</div>}
        </Card>
        <Card>
          <div className="flex items-center gap-2 mb-2">
            <SectionTitle className="mb-0" hint="기한 지남 · 이번 주 기한, 누르면 할 일 탭">할 일</SectionTitle>
            <span className="flex-1" />
            <Chip on={myTodos} onClick={() => setMyTodos(x => !x)}>내 할 일만</Chip>
          </div>
          {todoList.map(t => {
            const over = t.due_date < today
            const near = !over && t.due_date <= tomorrow
            return (
              <button key={t.id} type="button" onClick={() => openTodos(t.project_id)} className="flex w-full gap-3 py-1.5 border-t border-slate-200 text-left hover:bg-slate-50">
                <span className={`w-24 shrink-0 text-sm font-bold whitespace-nowrap ${over ? 'text-red-700' : near ? 'text-amber-800' : 'text-slate-900'}`}>
                  {over ? `${t.due_date.slice(5)} 지남` : t.due_date === today ? '오늘 마감' : near ? '내일 마감' : md(t.due_date)}
                </span>
                <span className="text-sm text-slate-900">
                  {t.title} · {t.assignee_name ?? '담당 없음'}
                  <span className="block text-xs font-bold text-violet-700">{nameOf.get(t.project_id)}</span>
                </span>
              </button>
            )
          })}
          {!todoList.length && <div className="py-6 text-center text-sm text-slate-600">{myTodos ? '내게 맡겨진 급한 할 일이 없습니다.' : '기한 지난 할 일 · 이번 주 기한 할 일이 없습니다.'}</div>}
          <p className="mt-2 text-xs text-slate-600">완료 체크는 프로젝트 상세 › 할 일 탭에서 합니다(참여자).</p>
        </Card>
      </div>

      {eventId && (
        <EventDetailModal id={eventId} onClose={() => setEventId(null)} onChanged={load}
          onEdit={() => {
            const pid = data.events.find(x => x.id === eventId)?.project_id
            setEventId(null)
            if (pid) router.push(`/me/projects/${pid}?tab=schedule`)
          }} />
      )}
    </div>
  )
}
