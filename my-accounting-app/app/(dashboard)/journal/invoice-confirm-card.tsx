'use client'

import { useCallback, useEffect, useState } from 'react'
import { btnCls } from '@/components/ui/kit'
import { confirmDialog } from '@/components/ui/confirm-dialog'
import { useInvoiceRestDialog } from '@/components/payments/invoice-rest-dialog'

// 계산서 대금 입금 · 출금 — 기존분 계정 확정 (1319, 2026-12-09). 대상이 있을 때만 보인다.
// 새로 계산서에 붙이는 내역은 붙이는 순간 확정된다. 이미 붙어 있는데 계정이 없는 내역을 여기서 정리한다.
interface Target { id: string; tx_date: string; counterparty: string | null; amount: number; sales: boolean; kind: 'full' | 'part'; invoice: number }
const won = (n: number) => n.toLocaleString('ko-KR')

export default function InvoiceConfirmCard({ onDone }: { onDone?: () => void }) {
  const [targets, setTargets] = useState<Target[] | null>(null)
  const [ready, setReady] = useState(true)
  const [canEdit, setCanEdit] = useState(false)
  const [sel, setSel] = useState<Set<string>>(new Set())
  const [busy, setBusy] = useState(false)
  const [msg, setMsg] = useState<string | null>(null)
  const [loadErr, setLoadErr] = useState<string | null>(null)
  const [open, setOpen] = useState(false)

  const load = useCallback(async () => {
    const res = await fetch('/api/journal/invoice-confirm', { cache: 'no-store' }).catch(() => null)
    if (!res) { setTargets([]); setLoadErr('네트워크 오류'); return }
    const j = await res.json().catch(() => ({}))
    if (!res.ok) { setTargets([]); setLoadErr(j.error ?? `대상 조회 실패(${res.status})`); return }
    setLoadErr(null); setTargets(j.targets ?? []); setReady(j.ready !== false); setCanEdit(!!j.can_edit)
    setSel(new Set(((j.targets ?? []) as Target[]).filter(t => t.kind === 'full').map(t => t.id)))
  }, [])
  useEffect(() => { load() }, [load])
  const restDlg = useInvoiceRestDialog(() => { load(); onDone?.() })

  if (loadErr) return <div className="mt-4 rounded-xl border border-red-200 bg-red-50 px-4 py-2 text-xs text-red-700">계산서 대금 계정 확정 대상을 불러오지 못했습니다: {loadErr}</div>
  if (!targets || (!targets.length && !msg)) return null
  const full = targets.filter(t => t.kind === 'full'), part = targets.filter(t => t.kind === 'part')
  const picked = full.filter(t => sel.has(t.id))
  const sum = (xs: Target[], sales: boolean) => xs.filter(t => t.sales === sales).reduce((x, t) => x + t.amount, 0)

  const run = async () => {
    if (!picked.length) return
    const nS = picked.filter(t => t.sales).length, nP = picked.length - nS
    if (!(await confirmDialog(`고른 ${picked.length}건의 계정을 확정하고 분개를 전기할까요?\n\n매출 계산서 대금 입금 ${nS}건 ${won(sum(picked, true))}원 → 외상매출금\n매입 계산서 대금 출금 ${nP}건 ${won(sum(picked, false))}원 → 미지급금\n기간 ${picked[picked.length - 1].tx_date} ~ ${picked[0].tx_date}\n\n계산서의 매출 · 비용 계정(상품매출 · 운반비 등)은 계산서 분개가 이미 잡았습니다. 통장 쪽은 그 받을 돈 · 줄 돈을 지웁니다.\n지난 기간의 분개가 생기므로 세무사에게 넘긴 자료와의 차이를 확인하세요. 계산서 연결을 풀면 미분류로 돌아갑니다.`))) return
    setBusy(true); setMsg(null)
    // 50건씩 나눠 보낸다(건마다 확정 + 분개 전기라 한 번에 많이 보내면 시간 초과)
    const ids = picked.map(t => t.id)
    let confirmed = 0, remaining = 0
    for (let i = 0; i < ids.length; i += 50) {
      const res = await fetch('/api/journal/invoice-confirm', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ids: ids.slice(i, i + 50) }) })
      const j = await res.json().catch(() => ({}))
      if (!res.ok) { setBusy(false); setMsg(`${confirmed}건 확정 후 멈췄습니다: ${j.error ?? '확정 실패'}`); await load(); onDone?.(); return }
      confirmed += Number(j.confirmed ?? 0); remaining += Math.max(0, Number(j.remaining ?? 0))
      setMsg(`확정 중… ${Math.min(i + 50, ids.length)} / ${ids.length}`)
    }
    setBusy(false)
    setMsg(`계정 확정 ${confirmed}건 완료(요청 ${ids.length}건) · 검증: 고른 내역 중 아직 미확정 ${remaining}건`)
    await load(); onDone?.()
  }

  return (
    <div className="mt-4 rounded-xl border border-blue-300 bg-blue-50 px-4 py-3">
      {restDlg.node}
      <div className="flex items-center gap-2 flex-wrap">
        <b className="text-sm text-blue-900">계산서 대금 — 계정이 없는 통장 내역 {targets.length}건</b>
        <span className="text-xs text-blue-900">
          전액 계산서 대금 {full.length}건(입금 {won(sum(full, true))}원 → 외상매출금 · 출금 {won(sum(full, false))}원 → 미지급금)
          {part.length > 0 && ` · 일부만 계산서 대금 ${part.length}건(나머지 계정 지정 필요)`}
        </span>
        {targets.length > 0 && <button onClick={() => setOpen(v => !v)} className={btnCls('secondary', 'sm', 'ml-auto')}>{open ? '접기' : '목록 보기'}</button>}
      </div>
      {!ready && <div className="mt-2 text-xs text-amber-800">1319 마이그레이션을 실행해야 확정할 수 있습니다.</div>}
      {msg && <div className="mt-2 text-xs text-slate-900 bg-white border border-slate-300 rounded-lg px-2.5 py-1.5">{msg}</div>}
      {open && targets.length > 0 && (
        <>
          <div className="mt-2 bg-white border border-slate-300 rounded-lg overflow-auto max-h-96">
            <table className="w-full text-xs">
              <thead><tr>
                <th className="py-1.5 px-2 text-left w-8">{canEdit && <input type="checkbox" checked={full.length > 0 && picked.length === full.length} onChange={e => setSel(e.target.checked ? new Set(full.map(t => t.id)) : new Set())} />}</th>
                <th className="py-1.5 px-2 text-left">일자</th><th className="py-1.5 px-2 text-left">보낸분 / 받는분</th><th className="py-1.5 px-2 text-left">구분</th>
                <th className="py-1.5 px-2 text-right">금액</th><th className="py-1.5 px-2 text-right">계산서 대금</th><th className="py-1.5 px-2 text-left">확정할 계정</th>
              </tr></thead>
              <tbody>
                {targets.map(t => (
                  <tr key={t.id} className="border-t border-slate-200 text-slate-900">
                    <td className="py-1.5 px-2">{canEdit && t.kind === 'full' && <input type="checkbox" checked={sel.has(t.id)} onChange={e => setSel(prev => { const n = new Set(prev); if (e.target.checked) n.add(t.id); else n.delete(t.id); return n })} />}</td>
                    <td className="py-1.5 px-2 whitespace-nowrap">{t.tx_date}</td>
                    <td className="py-1.5 px-2">{t.counterparty ?? '-'}</td>
                    <td className="py-1.5 px-2 whitespace-nowrap">{t.sales ? '매출 계산서 · 입금' : '매입 계산서 · 출금'}</td>
                    <td className="py-1.5 px-2 text-right tabular-nums whitespace-nowrap">{won(t.amount)}</td>
                    <td className="py-1.5 px-2 text-right tabular-nums whitespace-nowrap">{won(t.invoice)}</td>
                    <td className="py-1.5 px-2 whitespace-nowrap">
                      {t.kind === 'full' ? (t.sales ? '1101 외상매출금' : '2001 미지급금')
                        : <button onClick={() => restDlg.ask([{ id: t.id, tx_date: t.tx_date, counterparty: t.counterparty, amount: t.amount, invoice: t.invoice, rest: t.amount - t.invoice, sales: t.sales }])}
                            className={btnCls('secondary', 'sm')}>나머지 {won(t.amount - t.invoice)}원 계정 지정</button>}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <div className="mt-2 flex items-center gap-2 flex-wrap text-xs text-slate-700">
            {canEdit
              ? <button onClick={run} disabled={busy || !picked.length || !ready} className={btnCls('primary', 'sm')}>{busy ? '확정 중...' : `고른 ${picked.length}건 계정 확정 · 분개 전기`}</button>
              : <span>확정은 결산 · 세무 자료 수정 권한이 필요합니다.</span>}
            <span>연결된 계산서가 분류돼 있는 내역만 나옵니다. 원본은 바뀌지 않습니다.</span>
          </div>
        </>
      )}
    </div>
  )
}
