'use client'

// 프로젝트 상세 › 일정 탭 (1601, 2026-12-04 사용자 요청 — docs/project-track.md)
// 일정은 회사 직접 등록 일정(schedule_events, 1500)에 프로젝트 칸만 붙여 저장한다 → 스케줄 · 내 일정 캘린더에도 그대로 보인다.
// 위: 캘린더(월 · 기간 타임라인, 공용 부품 CalendarView) — 관련 인원(담당 · 참여 · 만든 사람)의 휴가 · 다른 일정도 함께(2026-12-08 회사 전체 → 관련 인원으로 좁힘), 이 프로젝트 일정은 보라 테두리.
//     회계 관련(대출 · 세무 · 급여 · 회계 전용 규칙)은 싣지 않는다(2026-12-04 사용자 요청, 서버가 뺀다).
// 아래: 일정표(이 프로젝트 일정만). 일정을 누르면 상세 창.
// 알림 · 공개 범위 · 수정 · 취소 권한은 일정 규칙 그대로(lib/schedule-events.ts). 등록은 프로젝트 참여자 · 마스터.

import { useCallback, useEffect, useMemo, useState } from 'react'
import CalendarView from '@/components/schedule/CalendarView'
import EventDetailModal from '@/components/schedule/EventDetailModal'
import EventFormModal from '@/components/schedule/EventFormModal'
import { Badge, Chip, SectionTitle, TableCard, tbl } from '@/components/ui/kit'
import { useNotifRefresh } from '@/lib/use-notif-refresh'
import { EVENT_CATEGORY_LABEL, eventWhen, type EventView } from '@/lib/schedule-events'

interface ListRes { ready: boolean; hint: string | null; canCreate: boolean; today: string; events: EventView[] }

export default function ScheduleTab({ projectId, projectName, attendees, myId, onChanged }: {
  projectId: string; projectName: string; attendees: string[]; myId: string | null; onChanged: () => void
}) {
  const api = `/api/me/projects/${projectId}/schedule`
  const [list, setList] = useState<ListRes | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [detailId, setDetailId] = useState<string | null>(null)
  const [form, setForm] = useState<{ initial?: EventView | null } | null>(null)
  const [showPast, setShowPast] = useState(false)
  const [calKey, setCalKey] = useState(0)   // 일정표에서 바꾸면 캘린더도 다시 읽게

  const load = useCallback(async () => {
    const res = await fetch(`${api}?list=1`)
    const j = await res.json().catch(() => ({}))
    if (!res.ok) { setError(j.error ?? '조회 실패'); return }
    setError(null); setList(j)
  }, [api])
  useEffect(() => { load() }, [load])
  useNotifRefresh(load)

  const project = useMemo(() => ({ id: projectId, name: projectName, attendees }), [projectId, projectName, attendees])
  const changed = () => { load(); onChanged() }
  const changedHere = () => { changed(); setCalKey(k => k + 1) }

  const today = list?.today ?? ''
  const all = list?.events ?? []
  const upcoming = all.filter(e => e.end_date >= today)
  const past = all.filter(e => e.end_date < today)
  const rows = [...upcoming, ...(showPast ? [...past].reverse() : [])]

  return (
    <div className="space-y-4">
      {error && <div className="px-3 py-2 bg-red-50 text-red-700 text-sm rounded-lg">{error}</div>}
      {list?.hint && <div className="px-4 py-2.5 bg-amber-50 text-amber-900 text-sm rounded-lg">{list.hint}</div>}

      <p className="text-xs text-slate-600">
        &lsquo;이 프로젝트 일정만&rsquo;(처음 열 때) = 이 프로젝트 일정 + 관련 인원(담당 · 참여 인원)의 휴가. &lsquo;전체 보기&rsquo; = 관련 인원의 전체 일정(다른 프로젝트 · 회의 · 외근 등, 회계 관련 제외). 보라 테두리가 이 프로젝트 일정입니다.
      </p>
      <CalendarView key={calKey} api={api} myId={myId} project={project} onChanged={changed}
        notReadyText="프로젝트 일정은 1601 마이그레이션(프로젝트 일정)을 실행한 뒤 등록할 수 있습니다." />

      <div>
        <SectionTitle hint="이 프로젝트 일정 전부 — 누르면 상세">일정표</SectionTitle>
        <div className="flex items-center gap-1.5 mb-2 text-xs text-slate-600">
          <span>다가오는 일정 {upcoming.filter(e => !e.cancelled_at).length}건</span>
          {past.length > 0 && <Chip on={showPast} onClick={() => setShowPast(v => !v)}>지난 일정 {past.length}건 보기</Chip>}
        </div>
        <TableCard>
          <table className={`${tbl.table} min-w-[760px]`}>
            <thead><tr>
              <th className={tbl.th}>일시</th><th className={tbl.th}>제목</th><th className={tbl.th}>구분</th>
              <th className={tbl.th}>장소</th><th className={tbl.th}>관련 인원</th><th className={tbl.th}>상태</th>
            </tr></thead>
            <tbody>
              {rows.map(e => {
                const isPast = e.end_date < today
                return (
                  <tr key={e.id} onClick={() => setDetailId(e.id)} className={`${tbl.tr} cursor-pointer ${isPast || e.cancelled_at ? 'text-slate-500' : ''}`}>
                    <td className={`${tbl.td} whitespace-nowrap tabular-nums`}>{eventWhen(e, true)}</td>
                    <td className={`${tbl.td} ${e.cancelled_at ? 'line-through' : 'font-semibold'}`}>{e.title}</td>
                    <td className={tbl.td}>{EVENT_CATEGORY_LABEL[e.category]}</td>
                    <td className={tbl.td}>{e.location ?? <span className="text-slate-400">-</span>}</td>
                    <td className={tbl.td}>{e.attendees.length ? e.attendees.map(a => a.name).join(' · ') : <span className="text-slate-400">-</span>}</td>
                    <td className={tbl.td}>
                      {e.cancelled_at ? <Badge tone="gray">취소</Badge>
                        : isPast ? <Badge tone="gray">지남</Badge>
                        : e.start_date <= today ? <Badge tone="amber">오늘 · 진행 중</Badge>
                        : <Badge tone="blue">예정</Badge>}
                    </td>
                  </tr>
                )
              })}
              {!rows.length && (
                <tr><td colSpan={6} className={tbl.empty}>
                  {list ? (all.length ? '다가오는 일정이 없습니다.' : '아직 일정이 없습니다. 캘린더의 빈 날짜를 두 번 누르거나 위의 "+ 일정 등록"으로 넣어 주세요.') : '불러오는 중...'}
                </td></tr>
              )}
            </tbody>
          </table>
        </TableCard>
        <p className="mt-2 text-xs text-slate-600">
          여기서 등록한 일정은 회사 일정(인사 · 총무 › 스케줄, 내 업무 › 내 일정)에도 함께 보이고, 관련 인원에게 PC 알림이 갑니다.
          수정 · 취소는 등록한 사람과 인사 · 총무 수정 권한자가 합니다.
        </p>
      </div>

      {detailId && (
        <EventDetailModal id={detailId} onClose={() => setDetailId(null)} onChanged={changedHere}
          onEdit={ev => { setDetailId(null); setForm({ initial: ev }) }} />
      )}
      {form && (
        <EventFormModal initial={form.initial} myId={myId} project={project}
          onClose={() => setForm(null)}
          onSaved={id => { setForm(null); changedHere(); if (id) setDetailId(id) }} />
      )}
    </div>
  )
}
