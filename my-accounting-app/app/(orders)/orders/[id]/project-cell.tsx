'use client'

// 주문 상세의 "프로젝트" 칸 (1600 2단계 1번) — 보기 + 주문 수정 권한자 지정 · 바꾸기 · 해제.
// 프로젝트 상세의 원본 연결과 같은 기록(project_links). 입력 당일이 지난 주문도 바꿀 수 있다(원본 주문 내용은 그대로).

import Link from 'next/link'
import { useState } from 'react'
import { btnCls, fieldBox } from '@/components/ui/kit'

export interface OrderProject { id: string; name: string; round: number }

export default function ProjectCell({ orderId, project, canSet, canceled, onSaved }: {
  orderId: string; project: OrderProject | null; canSet: boolean; canceled: boolean; onSaved: () => void
}) {
  const [editing, setEditing] = useState(false)
  const [opts, setOpts] = useState<OrderProject[]>([])
  const [pick, setPick] = useState('')
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState<string | null>(null)

  const open = async () => {
    setEditing(true); setErr(null); setPick(project?.id ?? '')
    const res = await fetch('/api/me/projects?pick=1')
    const j = await res.json().catch(() => ({}))
    const list = (j.projects ?? []) as OrderProject[]
    setOpts(project && !list.some(p => p.id === project.id) ? [project, ...list] : list)
    if (j.ready === false) setErr('프로젝트 내역(1600)이 아직 적용되지 않았습니다.')
  }
  const save = async () => {
    setBusy(true); setErr(null)
    const res = await fetch(`/api/orders-portal/orders/${orderId}/project`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ project_id: pick || null }),
    })
    const j = await res.json().catch(() => ({}))
    setBusy(false)
    if (!res.ok) { setErr(j.error ?? '저장 실패'); return }
    setEditing(false); onSaved()
  }
  const label = (p: OrderProject) => `${p.name}${p.round > 1 ? ` ${p.round}회차` : ''}`

  if (editing) return (
    <div className="flex items-center gap-1.5 flex-wrap">
      <select value={pick} onChange={e => setPick(e.target.value)} className={fieldBox({ kind: 'pick', size: 'sm', noWidth: true, extra: 'w-56' })}>
        <option value="">없음 (일반 주문)</option>
        {opts.map(p => <option key={p.id} value={p.id} disabled={canceled && p.id !== project?.id}>{label(p)}</option>)}
      </select>
      <button onClick={save} disabled={busy || pick === (project?.id ?? '')} className={btnCls('primary', 'sm')}>저장</button>
      <button onClick={() => setEditing(false)} className={btnCls('secondary', 'sm')}>닫기</button>
      {err && <span className="text-xs text-red-700 w-full">{err}</span>}
    </div>
  )
  return (
    <span className="inline-flex items-center gap-2">
      {project
        ? <Link href={`/me/projects/${project.id}`} className="font-semibold text-violet-700 hover:underline">{label(project)}</Link>
        : <span className="text-slate-400">-</span>}
      {canSet && (project || !canceled) && (
        <button onClick={open} className="text-xs text-blue-700 hover:underline">{project ? '바꾸기' : '지정'}</button>
      )}
    </span>
  )
}
