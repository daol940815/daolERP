'use client'

// 일정 목록 탭 (스케줄러 1500, 시안 ④ — 사용자 결정 G) — 직접 등록 일정만. 보는 사람에게 공개된 것만 서버가 내려준다.
// 기간 기본 = 당월(원본 목록 성격). 행을 누르면 상세 창.

import { useCallback, useEffect, useMemo, useState } from 'react'
import PeriodPresets from '@/components/ui/PeriodPresets'
import { Badge, Button, Chip, FilterRow, Input, KpiCard, KpiGrid, TableCard, tbl } from '@/components/ui/kit'
import { defaultRange } from '@/lib/period-presets'
import { addDays, dayOfWeek } from '@/lib/attendance'
import { useNotifRefresh } from '@/lib/use-notif-refresh'
import {
  EVENT_CATEGORIES, EVENT_CATEGORY_LABEL, VISIBILITY_LABEL, eventWhen, type EventCategory, type EventView,
} from '@/lib/schedule-events'
import EventFormModal from '@/components/schedule/EventFormModal'
import EventDetailModal from '@/components/schedule/EventDetailModal'

type Scope = 'all' | 'created' | 'mine' | 'upcoming' | 'past'
type Kpi = 'today' | 'week' | 'mine' | 'cancelled' | null

export default function EventsList({ myId }: { myId?: string | null }) {
  const init = defaultRange('source')
  const [from, setFrom] = useState(init.from)
  const [to, setTo] = useState(init.to)
  const [rows, setRows] = useState<EventView[]>([])
  const [today, setToday] = useState('')
  const [ready, setReady] = useState(true)
  const [canCreate, setCanCreate] = useState(false)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [q, setQ] = useState('')
  const [scope, setScope] = useState<Scope>('all')
  const [cats, setCats] = useState<EventCategory[]>([])
  const [kpi, setKpi] = useState<Kpi>(null)
  const [detailId, setDetailId] = useState<string | null>(null)
  const [form, setForm] = useState<{ initial?: EventView | null } | null>(null)

  const load = useCallback(async (quiet = false) => {
    if (!quiet) setLoading(true)
    const res = await fetch(`/api/schedule/events?from=${from}&to=${to}&cancelled=1`)
    const j = await res.json().catch(() => ({}))
    if (!quiet) setLoading(false)
    if (!res.ok) { setError(j.error ?? '조회 실패'); return }
    setError(null); setRows(j.events ?? []); setToday(j.today ?? ''); setReady(j.ready !== false); setCanCreate(!!j.can_create)
  }, [from, to])
  useEffect(() => { load() }, [load])
  useNotifRefresh(() => load(true))

  // 이번 주 = 오늘이 든 월~일
  const weekStart = today ? addDays(today, -((dayOfWeek(today) + 6) % 7)) : ''
  const weekEnd = weekStart ? addDays(weekStart, 6) : ''
  const live = rows.filter(r => !r.cancelled_at)
  const inRange = (r: EventView, a: string, b: string) => r.start_date <= b && r.end_date >= a
  const counts = {
    today: live.filter(r => today && inRange(r, today, today)).length,
    week: live.filter(r => weekStart && inRange(r, weekStart, weekEnd)).length,
    mine: live.filter(r => r.mine).length,
    cancelled: rows.length - live.length,
  }

  const shown = useMemo(() => {
    const s = q.trim().toLowerCase()
    return rows.filter(r => {
      if (kpi === 'cancelled') { if (!r.cancelled_at) return false } else if (r.cancelled_at && kpi) return false
      if (kpi === 'today' && !inRange(r, today, today)) return false
      if (kpi === 'week' && !inRange(r, weekStart, weekEnd)) return false
      if (kpi === 'mine' && !r.mine) return false
      if (scope === 'created' && r.created_by !== myId) return false
      if (scope === 'mine' && !r.mine) return false
      if (scope === 'upcoming' && r.end_date < today) return false
      if (scope === 'past' && r.end_date >= today) return false
      if (cats.length && !cats.includes(r.category)) return false
      if (s) {
        const hay = [r.title, r.location, r.memo, r.created_by_name, ...r.attendees.map(a => a.name)].filter(Boolean).join(' ').toLowerCase()
        if (!hay.includes(s)) return false
      }
      return true
    })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rows, q, scope, cats, kpi, today, weekStart, weekEnd, myId])

  const toggleCat = (c: EventCategory) => setCats(s => s.includes(c) ? s.filter(x => x !== c) : [...s, c])
  const status = (r: EventView) => r.cancelled_at ? <Badge tone="red">취소</Badge>
    : r.end_date < today ? <Badge>지남</Badge> : inRange(r, today, today) ? <Badge tone="green">오늘</Badge> : <Badge tone="blue">예정</Badge>

  if (!ready) {
    return <div className="px-4 py-3 bg-amber-50 text-amber-900 text-sm rounded-lg">직접 등록 일정은 1500 마이그레이션 실행 후 쓸 수 있습니다.</div>
  }

  return (
    <div>
      <PeriodPresets from={from} to={to} onChange={(a, b) => { setFrom(a); setTo(b) }} />
      <div className="flex items-center gap-1.5 mt-2">
        <Input type="date" fieldSize="sm" className="w-40" value={from} onChange={e => e.target.value && setFrom(e.target.value)} />
        <span className="text-slate-500">~</span>
        <Input type="date" fieldSize="sm" className="w-40" value={to} onChange={e => e.target.value && setTo(e.target.value)} />
        {canCreate && <Button variant="primary" className="ml-auto" onClick={() => setForm({})}>+ 일정 등록</Button>}
      </div>

      {error && <div className="my-3 px-4 py-2.5 bg-red-50 text-red-700 text-sm rounded-lg">{error}</div>}

      <KpiGrid cols={4}>
        <KpiCard label="오늘" value={counts.today} active={kpi === 'today'} onClick={() => setKpi(k => k === 'today' ? null : 'today')} />
        <KpiCard label="이번 주" value={counts.week} active={kpi === 'week'} onClick={() => setKpi(k => k === 'week' ? null : 'week')} />
        <KpiCard label="내가 관련된 일정" value={counts.mine} active={kpi === 'mine'} onClick={() => setKpi(k => k === 'mine' ? null : 'mine')} />
        <KpiCard label="취소됨" value={counts.cancelled} tone={counts.cancelled ? 'red' : 'default'} active={kpi === 'cancelled'} onClick={() => setKpi(k => k === 'cancelled' ? null : 'cancelled')} />
      </KpiGrid>

      <FilterRow>
        <Input value={q} onChange={e => setQ(e.target.value)} placeholder="제목 · 장소 · 메모 · 이름 검색" className="w-64" fieldSize="sm" />
        {([['all', '전체'], ['created', '내가 등록'], ['mine', '내가 관련'], ['upcoming', '다가오는'], ['past', '지난']] as [Scope, string][]).map(([k, l]) => (
          <Chip key={k} on={scope === k} onClick={() => setScope(k)}>{l}</Chip>
        ))}
        <span className="w-px h-5 bg-slate-300 mx-1" />
        {EVENT_CATEGORIES.map(c => <Chip key={c} on={cats.includes(c)} onClick={() => toggleCat(c)}>{EVENT_CATEGORY_LABEL[c]}</Chip>)}
      </FilterRow>

      <TableCard>
        {loading ? <div className={tbl.empty}>불러오는 중...</div> : (
          <table className={`${tbl.table} min-w-[860px]`}>
            <thead><tr>
              <th className={tbl.th}>일시</th><th className={tbl.th}>제목</th><th className={tbl.th}>구분</th><th className={tbl.th}>장소</th>
              <th className={tbl.th}>관련 인원</th><th className={tbl.th}>공개</th><th className={tbl.th}>등록</th><th className={tbl.th}>상태</th>
            </tr></thead>
            <tbody>
              {shown.map(r => (
                <tr key={r.id} onClick={() => setDetailId(r.id)} className={`${tbl.tr} cursor-pointer ${r.cancelled_at ? 'text-slate-500' : ''}`}>
                  <td className={`${tbl.td} whitespace-nowrap tabular-nums`}>{eventWhen(r)}</td>
                  <td className={`${tbl.td} ${r.cancelled_at ? 'line-through' : tbl.name}`}>{r.title}</td>
                  <td className={tbl.td}>{EVENT_CATEGORY_LABEL[r.category]}</td>
                  <td className={tbl.td}>{r.location ?? <span className="text-slate-400">-</span>}</td>
                  <td className={tbl.td}>{r.attendees.length
                    ? (r.attendees.length > 2 ? `${r.attendees[0].name} 외 ${r.attendees.length - 1}` : r.attendees.map(a => a.name).join(' · '))
                    : <span className="text-slate-400">-</span>}</td>
                  <td className={`${tbl.td} whitespace-nowrap`}>{VISIBILITY_LABEL[r.visibility]}</td>
                  <td className={`${tbl.td} whitespace-nowrap`}>{r.created_by_name ?? '-'}</td>
                  <td className={`${tbl.td} whitespace-nowrap`}>{status(r)}{r.cancelled_at && <span className="ml-1 text-xs">{r.cancel_reason}</span>}</td>
                </tr>
              ))}
              {!shown.length && <tr><td colSpan={8} className={tbl.empty}>조건에 맞는 일정이 없습니다.</td></tr>}
            </tbody>
          </table>
        )}
      </TableCard>

      {detailId && <EventDetailModal id={detailId} onClose={() => setDetailId(null)} onChanged={() => load(true)}
        onEdit={ev => { setDetailId(null); setForm({ initial: ev }) }} />}
      {form && <EventFormModal initial={form.initial} myId={myId} onClose={() => setForm(null)}
        onSaved={id => { setForm(null); load(true); if (id) setDetailId(id) }} />}
    </div>
  )
}
