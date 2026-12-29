'use client'

import { useEffect, useMemo, useState } from 'react'
import Link from 'next/link'
import { chipCls } from '@/components/ui/kit'

// 결제 기록 이력 (2026-11-30 — 시안 docs/mockups/결제기록_이력_시안.html, 서버 lib/payment-record-logs.ts)
// 주문 상세(접이식, 전체) · 결제 확인 전체 현황 펼침(최근 limit 건 + 주문 상세 링크)에서 같이 쓴다.
type Action = 'create' | 'update' | 'delete' | 'cancel' | 'cancel_confirm' | 'confirm' | 'release'
interface Row { id: string; at: string; by: string | null; action: Action; record_id: string; record_label: string; deleted: boolean; detail: string; reason: string | null }

const LABEL: Record<Action, string> = { create: '입력', update: '수정', delete: '삭제', cancel: '취소', cancel_confirm: '취소 확정', confirm: '매칭 확정', release: '매칭 해제' }
const TONE: Record<Action, string> = {
  create: 'bg-sky-100 text-sky-800', update: 'bg-amber-100 text-amber-800', delete: 'bg-red-100 text-red-800',
  cancel: 'bg-orange-100 text-orange-800', cancel_confirm: 'bg-orange-100 text-orange-800', confirm: 'bg-green-100 text-green-800', release: 'bg-slate-100 text-slate-700',
}
const EDIT: Action[] = ['update', 'delete', 'cancel']
const MATCH: Action[] = ['confirm', 'release', 'cancel_confirm']
const kst = (iso: string) => { const d = new Date(new Date(iso).getTime() + 9 * 3600000).toISOString(); return `${d.slice(5, 10)} ${d.slice(11, 16)}` }

// 수정 내용 "앞 → 뒤" — 뒤쪽을 강조
function Detail({ text, action }: { text: string; action: Action }) {
  if (action !== 'update' || !text.includes(' → ')) return <>{text}</>
  const [a, b] = text.split(' → ')
  return <>{a} <span className="text-slate-500">→</span> <b className="text-amber-800">{b}</b></>
}

export default function PayRecordLogs({ src, foldable = true, limit, moreHref, refreshKey }: {
  src: string; foldable?: boolean; limit?: number; moreHref?: string; refreshKey?: unknown
}) {
  const [rows, setRows] = useState<Row[] | null>(null)
  const [withDeleted, setWithDeleted] = useState(true)
  const [open, setOpen] = useState(!foldable)
  const [kind, setKind] = useState<'all' | 'edit' | 'match'>('all')
  useEffect(() => {
    let alive = true
    fetch(src, { cache: 'no-store' }).then(r => r.json())
      .then(j => { if (alive) { setRows(j.rows ?? []); setWithDeleted(j.with_deleted !== false) } })
      .catch(() => { if (alive) setRows([]) })
    return () => { alive = false }
  }, [src, refreshKey])
  const shown = useMemo(() => (rows ?? []).filter(r => kind === 'all' || (kind === 'edit' ? EDIT.includes(r.action) : MATCH.includes(r.action))), [rows, kind])

  if (rows == null) return foldable ? null : <div className="text-xs text-slate-500 py-2">이력 불러오는 중...</div>
  if (!rows.length) return foldable ? null : <div className="text-xs text-slate-500 py-2">결제 기록 이력이 없습니다.</div>
  const last = rows[0]
  const list = limit ? shown.slice(0, limit) : shown

  const body = (
    <>
      <div className="flex items-center gap-1.5 flex-wrap mt-2 mb-1.5">
        <button onClick={() => setKind('all')} className={chipCls(kind === 'all')}>전체</button>
        <button onClick={() => setKind('edit')} className={chipCls(kind === 'edit')}>수정 · 삭제 · 취소만</button>
        <button onClick={() => setKind('match')} className={chipCls(kind === 'match')}>매칭 확정 · 해제만</button>
      </div>
      <div className="overflow-x-auto">
        <table className="w-full text-xs min-w-[44rem]">
          <thead>
            <tr className="text-left">
              <th className="py-1.5 pr-3 whitespace-nowrap">시각</th><th className="py-1.5 pr-3 whitespace-nowrap">사람</th><th className="py-1.5 pr-3 whitespace-nowrap">동작</th>
              <th className="py-1.5 pr-3 whitespace-nowrap">결제 기록</th><th className="py-1.5 pr-3">내용</th><th className="py-1.5">사유</th>
            </tr>
          </thead>
          <tbody>
            {list.map(r => (
              <tr key={r.id} className="border-b border-slate-200 align-middle">
                <td className="py-1.5 pr-3 tabular-nums text-slate-600 whitespace-nowrap">{kst(r.at)}</td>
                <td className="py-1.5 pr-3 whitespace-nowrap">{r.by ?? '-'}</td>
                <td className="py-1.5 pr-3"><span className={`inline-block px-1.5 py-0.5 rounded font-semibold whitespace-nowrap ${TONE[r.action] ?? TONE.release}`}>{LABEL[r.action] ?? r.action}</span></td>
                <td className={`py-1.5 pr-3 whitespace-nowrap ${r.deleted ? 'line-through text-slate-500' : 'text-slate-800'}`} title={r.deleted ? '지운 결제 기록' : undefined}>{r.record_label}</td>
                <td className="py-1.5 pr-3 text-slate-800"><Detail text={r.detail} action={r.action} /></td>
                <td className="py-1.5 text-slate-700">{r.reason ?? '-'}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {limit && shown.length > limit && moreHref && (
        <div className="mt-1.5 text-xs"><Link href={moreHref} className="text-blue-700 underline">주문 상세에서 전체 보기 ({shown.length}건)</Link></div>
      )}
      {!withDeleted && <p className="mt-1.5 text-xs text-slate-500">지운 결제 기록의 이력은 1311 마이그레이션 실행 후 보입니다.</p>}
    </>
  )
  if (!foldable) return <div>{body}</div>
  return (
    <div className="bg-white border border-slate-300 rounded-xl p-4 mt-3">
      <button onClick={() => setOpen(v => !v)} className="text-sm font-bold text-slate-900 flex items-center gap-1.5 flex-wrap text-left">
        <span className="text-slate-500 text-xs">{open ? '▾' : '▸'}</span>
        결제 기록 이력 <span className="text-xs font-normal text-slate-500">{rows.length}건 · 마지막 {kst(last.at)} {last.by ?? ''} {LABEL[last.action] ?? ''}</span>
      </button>
      {open && body}
    </div>
  )
}
