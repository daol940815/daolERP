'use client'

import { useCallback, useEffect, useState } from 'react'
import { btnCls } from '@/components/ui/kit'
import { confirmDialog } from '@/components/ui/confirm-dialog'

// 통장 분개 금액 분할의 기존분 정리 (2026-12-09) — 대상이 있을 때만 보인다.
// 수익 계정으로 확정된 입금에 매출 계산서 입금이 붙어 있으면 계산서 몫은 외상매출금 회수로 잡아야 한다(매출 · 이익 이중 방지).
// 새 규칙 이전에 전기된 분개는 그대로라, 바뀌기 전 · 후를 보여 주고 고른 것만 다시 전기한다.
interface Line { side: 'debit' | 'credit'; code: string | null; name: string; amount: number; vendor: string | null }
interface Target { id: string; tx_date: string; counterparty_name: string | null; amount_in: number; account: string; to_receivable: number; stays: number; before: Line[]; after: Line[] }
const won = (n: number) => n.toLocaleString('ko-KR')
const lines = (ls: Line[]) => ls.length
  ? ls.map((l, i) => <div key={i} className="whitespace-nowrap"><span className={l.side === 'debit' ? 'text-blue-700' : 'text-rose-700'}>{l.side === 'debit' ? '차' : '대'}</span> {l.code} {l.name} <b className="tabular-nums">{won(l.amount)}</b></div>)
  : <span className="text-slate-500">분개 없음</span>

export default function BankSplitCard({ onDone }: { onDone?: () => void }) {
  const [targets, setTargets] = useState<Target[] | null>(null)
  const [canEdit, setCanEdit] = useState(false)
  const [sel, setSel] = useState<Set<string>>(new Set())
  const [busy, setBusy] = useState(false)
  const [msg, setMsg] = useState<string | null>(null)
  const [open, setOpen] = useState(false)
  const [loadErr, setLoadErr] = useState<string | null>(null)   // 조회 실패를 숨기지 않는다

  const load = useCallback(async () => {
    const res = await fetch('/api/journal/bank-split', { cache: 'no-store' }).catch(() => null)
    if (!res) { setTargets([]); setLoadErr('네트워크 오류'); return }
    const j = await res.json().catch(() => ({}))
    if (!res.ok) { setTargets([]); setLoadErr(j.error ?? `대상 조회 실패(${res.status})`); return }
    setLoadErr(null)
    setTargets(j.targets ?? []); setCanEdit(!!j.can_edit); setSel(new Set())
  }, [])
  useEffect(() => { load() }, [load])

  if (loadErr) return <div className="mt-4 rounded-xl border border-red-200 bg-red-50 px-4 py-2 text-xs text-red-700">계산서 입금 분할 — 다시 전기할 대상을 불러오지 못했습니다: {loadErr}</div>
  if (!targets || (!targets.length && !msg)) return null
  const picked = targets.filter(t => sel.has(t.id))
  const run = async () => {
    if (!picked.length) return
    const sum = picked.reduce((x, t) => x + t.to_receivable, 0)
    if (!(await confirmDialog(`고른 입금 ${picked.length}건의 분개를 다시 전기할까요?\n\n외상매출금 회수로 옮겨지는 금액 ${won(sum)}원\n기간 ${picked[picked.length - 1].tx_date} ~ ${picked[0].tx_date}\n\n통장 내역의 확정 계정 · 원본은 바뀌지 않고 분개 줄만 바뀝니다. 지난 기간의 분개 · 손익 숫자가 달라질 수 있으니 세무사에게 넘긴 자료와의 차이를 확인하세요.`))) return
    setBusy(true); setMsg(null)
    const res = await fetch('/api/journal/bank-split', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ids: picked.map(t => t.id) }) })
    const j = await res.json().catch(() => ({}))
    setBusy(false)
    if (!res.ok) { setMsg(j.error ?? '다시 전기 실패'); return }
    const failed = (j.failed ?? []) as { id: string; error: string }[]
    setMsg(`다시 전기 ${j.done?.length ?? 0}건 완료${failed.length ? ` · 실패 ${failed.length}건(${failed[0].error})` : ''} · 검증: 고른 입금 중 아직 다른 것 ${j.remaining ?? 0}건`)
    await load(); onDone?.()
  }

  return (
    <div className="mt-4 rounded-xl border border-amber-300 bg-amber-50 px-4 py-3">
      <div className="flex items-center gap-2 flex-wrap">
        <b className="text-sm text-amber-900">계산서 입금 분할 — 다시 전기할 통장 입금 {targets.length}건</b>
        <span className="text-xs text-amber-900">수익 계정으로 확정된 입금에 매출 계산서가 붙어 있습니다. 계산서 몫 {won(targets.reduce((x, t) => x + t.to_receivable, 0))}원이 외상매출금 회수가 아니라 수익으로 잡혀 있습니다.</span>
        {targets.length > 0 && <button onClick={() => setOpen(v => !v)} className={btnCls('secondary', 'sm', 'ml-auto')}>{open ? '접기' : '바뀌기 전 · 후 보기'}</button>}
      </div>
      {msg && <div className="mt-2 text-xs text-slate-900 bg-white border border-slate-300 rounded-lg px-2.5 py-1.5">{msg}</div>}
      {open && targets.length > 0 && (
        <>
          <div className="mt-2 bg-white border border-slate-300 rounded-lg overflow-x-auto">
            <table className="w-full text-xs">
              <thead><tr>
                <th className="py-1.5 px-2 text-left w-8">{canEdit && <input type="checkbox" checked={sel.size === targets.length} onChange={e => setSel(e.target.checked ? new Set(targets.map(t => t.id)) : new Set())} />}</th>
                <th className="py-1.5 px-2 text-left">입금일</th><th className="py-1.5 px-2 text-left">입금자</th><th className="py-1.5 px-2 text-right">입금액</th>
                <th className="py-1.5 px-2 text-left">확정 계정</th><th className="py-1.5 px-2 text-left">지금 분개</th><th className="py-1.5 px-2 text-left">다시 전기하면</th>
              </tr></thead>
              <tbody>
                {targets.map(t => (
                  <tr key={t.id} className="border-t border-slate-200 align-middle text-slate-900">
                    <td className="py-1.5 px-2">{canEdit && <input type="checkbox" checked={sel.has(t.id)} onChange={e => setSel(prev => { const n = new Set(prev); if (e.target.checked) n.add(t.id); else n.delete(t.id); return n })} />}</td>
                    <td className="py-1.5 px-2 whitespace-nowrap">{t.tx_date}</td>
                    <td className="py-1.5 px-2">{t.counterparty_name ?? '-'}</td>
                    <td className="py-1.5 px-2 text-right tabular-nums whitespace-nowrap">{won(t.amount_in)}</td>
                    <td className="py-1.5 px-2 whitespace-nowrap">{t.account}</td>
                    <td className="py-1.5 px-2">{lines(t.before)}</td>
                    <td className="py-1.5 px-2">{lines(t.after)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <div className="mt-2 flex items-center gap-2 flex-wrap text-xs text-slate-700">
            {canEdit
              ? <button onClick={run} disabled={busy || !picked.length} className={btnCls('primary', 'sm')}>{busy ? '다시 전기 중...' : `고른 ${picked.length}건 다시 전기`}</button>
              : <span>다시 전기는 결산 · 세무 자료 수정 권한이 필요합니다.</span>}
            <span>통장 내역의 확정 계정과 원본은 바뀌지 않습니다. 분개 줄만 바뀝니다.</span>
          </div>
        </>
      )}
    </div>
  )
}
