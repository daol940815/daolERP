'use client'

// 일정 등록 · 수정 창 (스케줄러 1500, 시안 docs/mockups/일정등록_시안.html ②)
// 관련 인원 = 알림 받는 사람. 겹침 확인(D)은 막지 않고 알려만 준다. 저장하면 관련 인원에게 즉시 알림(A, 서버).

import { useEffect, useMemo, useState } from 'react'
import { Modal } from '@/components/ui/modal'
import { Button, Field, Input, Select, Textarea, labelCls } from '@/components/ui/kit'
import { requestNotifRefresh } from '@/lib/use-notif-refresh'
import { alertDialog } from '@/components/ui/confirm-dialog'
import {
  EVENT_CATEGORIES, EVENT_CATEGORY_LABEL, SLOT_LABEL, hhmm, reminderSlots,
  type EventCategory, type EventView, type EventVisibility,
} from '@/lib/schedule-events'

interface Person { id: string; name: string; position: string | null; team: string | null; employment_type: string | null }
interface Conflict { employee_id: string; name: string; text: string }

export default function EventFormModal({ initial, date, myId, project, onClose, onSaved }: {
  initial?: EventView | null
  date?: string | null
  myId?: string | null
  project?: { id: string; name: string; attendees: string[] } | null   // 프로젝트 일정(1601) — 새 일정에 프로젝트 · 기본 관련 인원(참여자)
  onClose: () => void
  onSaved: (id?: string) => void
}) {
  const editing = !!initial
  const [f, setF] = useState(() => ({
    title: initial?.title ?? '',
    category: (initial?.category ?? (project ? 'company' : 'meeting')) as EventCategory,
    visibility: (initial?.visibility ?? 'all') as EventVisibility,
    start_date: initial?.start_date ?? date ?? '',
    end_date: initial && initial.end_date !== initial.start_date ? initial.end_date : '',
    all_day: initial?.all_day ?? false,
    start_time: hhmm(initial?.start_time) || '10:00',
    end_time: hhmm(initial?.end_time) || '',
    location: initial?.location ?? '',
    memo: initial?.memo ?? '',
  }))
  const [att, setAtt] = useState<string[]>(() => initial ? initial.attendees.map(a => a.id)
    : Array.from(new Set([...(myId ? [myId] : []), ...(project?.attendees ?? [])])))
  const [people, setPeople] = useState<Person[]>([])
  const [conflicts, setConflicts] = useState<Conflict[]>([])
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState<string | null>(null)
  const set = <K extends keyof typeof f>(k: K, v: (typeof f)[K]) => setF(s => ({ ...s, [k]: v }))

  useEffect(() => {
    fetch('/api/schedule/events?people=1').then(r => r.ok ? r.json() : null).then(j => { if (j?.people) setPeople(j.people) }).catch(() => null)
  }, [])

  // 겹침 확인 — 날짜 · 시각 · 관련 인원이 바뀔 때마다 (0.4초 뒤)
  useEffect(() => {
    if (!att.length || !/^\d{4}-\d{2}-\d{2}$/.test(f.start_date)) { setConflicts([]); return }
    const t = setTimeout(() => {
      const p = new URLSearchParams({
        conflict: '1', ids: att.join(','), start_date: f.start_date, end_date: f.end_date || f.start_date,
        all_day: f.all_day ? '1' : '0', start_time: f.all_day ? '' : f.start_time, end_time: f.all_day ? '' : f.end_time,
        exclude: initial?.id ?? '',
      })
      fetch(`/api/schedule/events?${p}`).then(r => r.ok ? r.json() : null).then(j => setConflicts(j?.conflicts ?? [])).catch(() => null)
    }, 400)
    return () => clearTimeout(t)
  }, [att, f.start_date, f.end_date, f.all_day, f.start_time, f.end_time, initial?.id])

  const nameOf = useMemo(() => new Map(people.map(p => [p.id, p])), [people])
  const initialNames = useMemo(() => new Map((initial?.attendees ?? []).map(a => [a.id, a])), [initial])
  const label = (id: string) => {
    const p = nameOf.get(id) ?? initialNames.get(id)
    return p ? `${p.name}${p.position ? ` ${p.position}` : ''}` : '...'
  }
  const warnIds = new Set(conflicts.map(c => c.employee_id))

  // 알림 미리보기 — 공휴일은 모르므로 주말만 건너뛴 근사치(정확한 시각은 저장 후 상세 창)
  const preview = useMemo(() => {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(f.start_date)) return []
    return reminderSlots({ start_date: f.start_date, all_day: f.all_day, start_time: f.all_day ? null : f.start_time || null }, {})
  }, [f.start_date, f.all_day, f.start_time])

  const save = async () => {
    setBusy(true); setErr(null)
    const res = await fetch('/api/schedule/events', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: editing ? 'update' : 'create', id: initial?.id, ...f, attendees: att, ...(!editing && project ? { project_id: project.id } : {}) }),
    })
    const j = await res.json().catch(() => ({}))
    setBusy(false)
    if (!res.ok) { setErr(j.error ?? '저장 실패'); return }
    if (j.warning) await alertDialog(j.warning)
    requestNotifRefresh()
    onSaved(j.id ?? initial?.id)
  }

  const others = att.filter(id => id !== myId).length
  const fmtAt = (at: string) => `${at.slice(5, 10)} ${at.slice(11, 16)}`

  return (
    <Modal size="lg" title={editing ? '일정 수정' : '일정 등록'} onClose={onClose}
      desc="관련 인원에게 PC 알림이 갑니다 — 등록 · 변경 · 취소 즉시, 그리고 전일 09:00 · 13:00, 당일 09:00, 시작 1시간 전."
      footer={<>
        <Button onClick={onClose}>닫기</Button>
        <Button variant="primary" onClick={save} disabled={busy}>{busy ? '저장 중...' : editing ? '수정' : '등록'}</Button>
      </>}>
      <div className="space-y-3">
        {err && <div className="px-3 py-2 bg-red-50 text-red-700 text-sm rounded-lg">{err}</div>}
        {project && !editing && (
          <div className="px-3 py-2 bg-violet-50 border border-violet-200 text-violet-800 text-sm rounded-lg">
            프로젝트 <b>{project.name}</b> 일정 — 회사 일정(스케줄 · 내 일정)에도 함께 보입니다. 관련 인원은 프로젝트 참여자로 채워 두었습니다.
          </div>
        )}
        <Field label="제목" required>
          <Input value={f.title} onChange={e => set('title', e.target.value)} placeholder="예: OO은행 본점 방문" maxLength={200} />
        </Field>
        <div className="grid grid-cols-2 gap-3">
          <Field label="구분">
            <Select kind="pick" value={f.category} onChange={e => set('category', e.target.value as EventCategory)}>
              {EVENT_CATEGORIES.map(c => <option key={c} value={c}>{EVENT_CATEGORY_LABEL[c]}</option>)}
            </Select>
          </Field>
          <div>
            <span className={labelCls}>공개 범위</span>
            <div className="flex gap-4 h-9 items-center text-sm">
              {(['all', 'attendees'] as EventVisibility[]).map(vv => (
                <label key={vv} className="inline-flex items-center gap-1.5">
                  <input type="radio" checked={f.visibility === vv} onChange={() => set('visibility', vv)} />
                  {vv === 'all' ? '전체 공개' : '관련 인원만'}
                </label>
              ))}
            </div>
          </div>
        </div>
        <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
          <Field label="날짜" required><Input type="date" value={f.start_date} onChange={e => set('start_date', e.target.value)} /></Field>
          <Field label="시작"><Input type="time" step={600} value={f.all_day ? '' : f.start_time} disabled={f.all_day} onChange={e => set('start_time', e.target.value)} /></Field>
          <Field label="종료일" hint="여러 날"><Input type="date" value={f.end_date} min={f.start_date} onChange={e => set('end_date', e.target.value)} /></Field>
          <Field label="종료"><Input type="time" step={600} value={f.all_day ? '' : f.end_time} disabled={f.all_day} onChange={e => set('end_time', e.target.value)} /></Field>
        </div>
        <label className="inline-flex items-center gap-1.5 text-sm text-slate-700">
          <input type="checkbox" checked={f.all_day} onChange={e => set('all_day', e.target.checked)} />
          종일 (시각 없음 — &ldquo;1시간 전&rdquo; 알림 없음)
        </label>
        <Field label="장소"><Input value={f.location} onChange={e => set('location', e.target.value)} placeholder="예: 3층 회의실" /></Field>

        <div>
          <span className={labelCls}>관련 인원 <span className="font-normal text-slate-600">알림을 받는 사람</span></span>
          <div className="flex flex-wrap gap-1.5 items-center rounded-lg border border-slate-400 bg-blue-50 p-1.5 min-h-[2.25rem]">
            {att.map(id => (
              <span key={id} className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-xs bg-white ${warnIds.has(id) ? 'border-amber-500 bg-amber-50' : 'border-slate-400'}`}>
                {label(id)}{id === myId && <span className="text-slate-500">(나)</span>}
                <button type="button" onClick={() => setAtt(a => a.filter(x => x !== id))} className="text-slate-500 hover:text-red-600 px-0.5" aria-label="빼기">x</button>
              </span>
            ))}
            <select value="" onChange={e => { const v = e.target.value; if (v) setAtt(a => a.includes(v) ? a : [...a, v]) }}
              className="h-7 rounded-md border border-dashed border-slate-400 bg-white px-1.5 text-xs text-slate-700">
              <option value="">+ 추가</option>
              {people.filter(p => !att.includes(p.id)).map(p => (
                <option key={p.id} value={p.id}>{p.name}{p.position ? ` ${p.position}` : ''}{p.team ? ` · ${p.team}` : ''}</option>
              ))}
            </select>
          </div>
        </div>

        {conflicts.length > 0 && (
          <div className="rounded-lg border border-amber-300 bg-amber-50 px-3 py-2 text-sm text-amber-900">
            <b>겹침 확인</b> <span className="text-xs">(막지 않고 알려만 드립니다)</span>
            <ul className="mt-1 space-y-0.5">
              {conflicts.map((c, i) => <li key={i}>{c.name} — {c.text}</li>)}
            </ul>
          </div>
        )}

        <Field label="메모"><Textarea rows={3} value={f.memo} onChange={e => set('memo', e.target.value)} placeholder="준비물, 전달 사항" /></Field>

        <div className="rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-xs text-slate-700 leading-relaxed">
          <b>알림 예정</b> — 관련 인원 {att.length}명{others !== att.length && ' (나 포함)'}<br />
          {editing ? '날짜 · 시각 · 장소 · 제목이 바뀌면 "일정 변경"' : `등록 즉시 "일정 추가" (나 빼고 ${others}명)`}<br />
          {preview.length
            ? preview.map(s => `${SLOT_LABEL[s.slot]} ${fmtAt(s.at)}`).join(' · ')
            : '날짜를 고르면 알림 시각이 보입니다.'}
          <span className="text-slate-500"> — 주말만 건너뛴 시각입니다. 공휴일까지 반영한 정확한 시각은 저장 후 상세 창에서.</span>
        </div>
      </div>
    </Modal>
  )
}
