'use client'

// 일정 상세 창 (스케줄러 1500, 시안 ③) — 일시 · 장소 · 관련 인원 · 메모 · 등록 · 변경 이력 · 알림(보냄/예정/꺼짐)
// 수정 · 취소 · 삭제는 등록자 + 인사 · 총무 수정 권한자에게만(서버 can_edit). 삭제는 알림이 한 번도 안 나간 일정만(can_delete).

import Link from 'next/link'
import { useCallback, useEffect, useState } from 'react'
import { Modal } from '@/components/ui/modal'
import { Badge, Button, Field, Input, Select } from '@/components/ui/kit'
import { requestNotifRefresh } from '@/lib/use-notif-refresh'
import { EVENT_CATEGORY_LABEL, VISIBILITY_LABEL, eventWhen, type EventView } from '@/lib/schedule-events'

import { confirmDialog } from '@/components/ui/confirm-dialog'
interface Detail {
  event: EventView
  notices: { slot: string; key: string; at: string; people: number; delivered: number; label: string }[]
  planned: { slot: string; label: string; at: string }[]
  push_off: string[]
  changes: { kind: string; changes: Record<string, unknown>; changed_by_name: string | null; changed_at: string }[]
  can_delete: boolean
  project?: { id: string; name: string } | null   // 프로젝트 일정 (1601)
}

const CANCEL_REASONS = ['고객사 사정으로 연기', '고객사 사정으로 취소', '내부 일정 변경', '날짜를 다시 잡음(새로 등록)', '기타']
const FIELD: Record<string, string> = { title: '제목', category: '구분', start_date: '날짜', end_date: '종료일', all_day: '종일', start_time: '시작', end_time: '종료', location: '장소', memo: '메모', visibility: '공개 범위' }
const fmtDT = (iso: string) => {
  const d = new Date(new Date(iso).getTime() + 9 * 3600_000).toISOString()
  return `${d.slice(5, 10)} ${d.slice(11, 16)}`
}
const fmtAt = (at: string) => /^\d{4}-\d{2}-\d{2}T/.test(at) && at.length <= 16 ? `${at.slice(5, 10)} ${at.slice(11, 16)}` : fmtDT(at)

export default function EventDetailModal({ id, onClose, onChanged, onEdit }: {
  id: string
  onClose: () => void
  onChanged: () => void
  onEdit: (ev: EventView) => void
}) {
  const [d, setD] = useState<Detail | null>(null)
  const [err, setErr] = useState<string | null>(null)
  const [cancelOpen, setCancelOpen] = useState(false)
  const [reason, setReason] = useState(CANCEL_REASONS[0])
  const [reasonText, setReasonText] = useState('')
  const [busy, setBusy] = useState(false)

  const load = useCallback(async () => {
    const res = await fetch(`/api/schedule/events?id=${id}`)
    const j = await res.json().catch(() => ({}))
    if (!res.ok) { setErr(j.error ?? '조회 실패'); return }
    setErr(null); setD(j)
  }, [id])
  useEffect(() => { load() }, [load])

  const post = async (body: Record<string, unknown>) => {
    setBusy(true)
    const res = await fetch('/api/schedule/events', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
    const j = await res.json().catch(() => ({}))
    setBusy(false)
    if (!res.ok) { setErr(j.error ?? '실패'); return false }
    requestNotifRefresh(); onChanged()
    return true
  }
  const doCancel = async () => {
    const r = reason === '기타' ? reasonText.trim() : reason
    if (!r) { setErr('취소 사유를 입력하세요.'); return }
    if (await post({ action: 'cancel', id, reason: r })) { setCancelOpen(false); load() }
  }
  const doDelete = async () => {
    if (!(await confirmDialog('이 일정을 삭제할까요? 되돌릴 수 없습니다.\n(잘못 넣은 일정만 삭제하세요 — 약속이 바뀐 것이면 "일정 취소")'))) return
    if (await post({ action: 'delete', id })) onClose()
  }

  if (!d) {
    return <Modal title="일정" onClose={onClose} footer={<Button onClick={onClose}>닫기</Button>}>
      {err ? <div className="px-3 py-2 bg-red-50 text-red-700 text-sm rounded-lg">{err}</div> : <p className="text-sm text-slate-500 py-6 text-center">불러오는 중...</p>}
    </Modal>
  }
  const ev = d.event
  const last = d.changes.find(c => c.kind === 'update')
  const lastText = last ? Object.entries(last.changes).filter(([k]) => FIELD[k])
    .map(([k, v]) => { const [a, b] = v as [unknown, unknown]; return k === 'memo' ? '메모' : `${FIELD[k]} ${a ?? '없음'} → ${b ?? '없음'}` }).join(', ') : ''

  return (
    <Modal size="lg" title={<span className={ev.cancelled_at ? 'line-through text-slate-500' : ''}>{ev.title}</span>} onClose={onClose}
      footer={ev.can_edit && !ev.cancelled_at ? <>
        {d.can_delete && <Button variant="danger" onClick={doDelete} disabled={busy} className="mr-auto">삭제</Button>}
        <Button onClick={onClose}>닫기</Button>
        <Button onClick={() => setCancelOpen(o => !o)} disabled={busy}>일정 취소</Button>
        <Button variant="primary" onClick={() => onEdit(ev)} disabled={busy}>수정</Button>
      </> : <Button onClick={onClose}>닫기</Button>}>
      {err && <div className="mb-2 px-3 py-2 bg-red-50 text-red-700 text-sm rounded-lg">{err}</div>}
      {ev.cancelled_at && (
        <div className="mb-3 px-3 py-2 rounded-lg bg-red-50 text-red-800 text-sm">취소된 일정 — {ev.cancel_reason} ({fmtDT(ev.cancelled_at)})</div>
      )}
      <dl className="grid grid-cols-[5.5rem_1fr] gap-x-3 gap-y-1.5 text-sm">
        <dt className="text-slate-600 font-semibold">구분</dt>
        <dd className="flex gap-1.5"><Badge tone="green">{EVENT_CATEGORY_LABEL[ev.category]}</Badge><Badge>{VISIBILITY_LABEL[ev.visibility]}</Badge></dd>
        {d.project && <>
          <dt className="text-slate-600 font-semibold">프로젝트</dt>
          <dd><Link href={`/me/projects/${d.project.id}?tab=schedule`} className="font-semibold text-violet-700 hover:underline">{d.project.name}</Link></dd>
        </>}
        <dt className="text-slate-600 font-semibold">일시</dt><dd>{eventWhen(ev, true)}</dd>
        <dt className="text-slate-600 font-semibold">장소</dt><dd>{ev.location ?? <span className="text-slate-400">-</span>}</dd>
        <dt className="text-slate-600 font-semibold">관련 인원</dt>
        <dd>{ev.attendees.length ? ev.attendees.map(a => `${a.name}${a.position ? ` ${a.position}` : ''}`).join(' · ') : <span className="text-slate-400">-</span>}</dd>
        <dt className="text-slate-600 font-semibold">메모</dt><dd className="whitespace-pre-wrap">{ev.memo ?? <span className="text-slate-400">-</span>}</dd>
        <dt className="text-slate-600 font-semibold">등록</dt>
        <dd>{ev.created_by_name ?? '-'} · {fmtDT(ev.created_at)}
          {last && <span className="block text-xs text-slate-600">마지막 변경 {fmtDT(last.changed_at)}{last.changed_by_name ? ` (${last.changed_by_name})` : ''}{lastText ? ` — ${lastText}` : ''}</span>}
        </dd>
      </dl>

      <div className="mt-4 text-xs font-bold text-slate-700">알림</div>
      <table className="w-full text-sm mt-1">
        <tbody>
          {d.notices.map((n, i) => (
            <tr key={`n${i}`} className="border-b border-slate-200">
              <td className="py-1 pr-2">{n.label}</td>
              <td className="py-1 pr-2 tabular-nums text-slate-700">{fmtAt(n.key)}</td>
              <td className="py-1"><Badge tone={n.delivered ? 'green' : 'gray'}>보냄</Badge> <span className="text-xs text-slate-600">{n.people}명{n.delivered < n.people ? ` (도착 ${n.delivered}명)` : ''}</span></td>
            </tr>
          ))}
          {d.planned.map((p, i) => (
            <tr key={`p${i}`} className="border-b border-slate-200">
              <td className="py-1 pr-2">{p.label}</td>
              <td className="py-1 pr-2 tabular-nums text-slate-700">{fmtAt(p.at)}</td>
              <td className="py-1"><Badge tone="blue">예정</Badge></td>
            </tr>
          ))}
          {!d.notices.length && !d.planned.length && (
            <tr><td colSpan={3} className="py-2 text-xs text-slate-500">보냈거나 보낼 알림이 없습니다.</td></tr>
          )}
        </tbody>
      </table>
      {d.push_off.length > 0 && (
        <p className="mt-1.5 text-xs text-amber-800">알림 꺼짐(PC 알림을 켠 기기가 없음): {d.push_off.join(' · ')} — 내 정보 › 알림 설정에서 켤 수 있습니다.</p>
      )}

      {cancelOpen && (
        <div className="mt-4 rounded-lg border border-slate-300 p-3 space-y-2">
          <p className="text-sm">취소하면 관련 인원에게 취소 알림이 가고, 남은 알림은 보내지 않습니다. 일정은 지우지 않고 &ldquo;취소됨&rdquo;으로 남습니다.</p>
          <Field label="취소 사유" required>
            <Select kind="pick" value={reason} onChange={e => setReason(e.target.value)}>
              {CANCEL_REASONS.map(r => <option key={r} value={r}>{r}</option>)}
            </Select>
          </Field>
          {reason === '기타' && <Input value={reasonText} onChange={e => setReasonText(e.target.value)} placeholder="사유 직접 입력" />}
          <div className="flex justify-end gap-1.5">
            <Button size="sm" onClick={() => setCancelOpen(false)}>닫기</Button>
            <Button size="sm" variant="primary" onClick={doCancel} disabled={busy}>취소 확정</Button>
          </div>
        </div>
      )}
      {ev.can_edit && !ev.cancelled_at && !d.can_delete && (
        <p className="mt-3 text-xs text-slate-500">알림이 이미 나간 일정이라 삭제할 수 없습니다 — 약속이 없어졌으면 &ldquo;일정 취소&rdquo;를 쓰세요.</p>
      )}
    </Modal>
  )
}
