'use client'

// 주문 상세 발주 칸 — 선매입 재고 사용 (재고 관리 트랙 2단계, 2026-12-07 — 시안 docs/mockups/재고관리_선매입발주_시안.html ③)
// 미발주 줄에 [재고 사용]: 전부 또는 일부(줄 나눔). 재고 출고 줄은 발주 대상이 아니라 아래 따로 보이고 [재고 사용 취소]로 되돌린다.
// 매입처에 줄 돈은 선매입 문서에서 한 번만 — 재고 출고 줄은 매입합계 0, 원가는 재고 원가(선입선출, 저장 때 고정).

import { useCallback, useEffect, useState } from 'react'
import { Modal } from '@/components/ui/modal'
import { Button, Input } from '@/components/ui/kit'
import ReasonPicker, { reasonReady, type ReasonValue } from '@/components/payments/ReasonPicker'
import { useReasonDialog } from '@/components/payments/ReasonDialog'

const won = (n: number) => Math.round(n).toLocaleString('ko-KR')
interface OutRow { id: string; line_no: number; item_name: string; quantity: number; stock_cost: number | null }
interface Target { id: string; item_name: string; quantity: number; avail: number }

export function useOrderStockUse(orderId: string, onError: (m: string | null) => void) {
  const [candidates, setCandidates] = useState<Record<string, number>>({})
  const [outRows, setOutRows] = useState<OutRow[]>([])
  const [canEdit, setCanEdit] = useState(false)
  const [target, setTarget] = useState<Target | null>(null)
  const [qty, setQty] = useState('')
  const [reason, setReason] = useState<ReasonValue | null>(null)
  const [busy, setBusy] = useState(false)
  const rel = useReasonDialog()

  const load = useCallback(async () => {
    const r = await fetch(`/api/stock/order-use?order_id=${orderId}`)
    if (!r.ok) return
    const j = await r.json()
    setCandidates(j.candidates ?? {}); setOutRows(j.out_rows ?? []); setCanEdit(j.can_edit === true)
  }, [orderId])
  useEffect(() => { load() }, [load])

  // 주문 줄이 바뀌므로 주문 상세 전체를 다시 읽는다(품목 표 · 합계 · 발주 칸)
  const done = (warning?: string | null) => {
    if (warning) sessionStorage.setItem('daol:stock-use-notice', warning)
    window.location.reload()
  }
  const post = async (body: Record<string, unknown>) => {
    setBusy(true); onError(null)
    try {
      const r = await fetch('/api/stock/order-use', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
      const j = await r.json()
      if (!r.ok) throw new Error(j.error ?? '처리 실패')
      done(j.warning)
    } catch (e) { onError(e instanceof Error ? e.message : '처리 실패'); setBusy(false) }
  }

  const openUse = (it: { id: string; item_name: string | null; quantity: number | null }) => {
    const avail = candidates[it.id] ?? 0
    const q = it.quantity ?? 0
    setTarget({ id: it.id, item_name: it.item_name ?? '', quantity: q, avail })
    setQty(String(Math.min(q, avail))); setReason(null)
  }
  const release = async (row: OutRow) => {
    const r = await rel.ask('stock_release', `${row.line_no}행 ${row.item_name} — 재고 사용 취소`,
      `재고 ${row.quantity}개가 선매입 재고로 돌아오고, 이 줄은 매입처에 새로 발주할 줄이 됩니다.\n매입가는 품목 관리 값으로 채워지니 발주 전에 확인해 주세요.`)
    if (r) post({ action: 'release', item_id: row.id, reason: r })
  }

  const q = Math.round(Number(qty) || 0)
  const qOk = !!target && q >= 1 && q <= Math.min(target.quantity, target.avail)
  const node = <>
    {rel.node}
    {target && (
      <Modal title={`선매입 재고 사용 — ${target.item_name}`} onClose={() => setTarget(null)}
        desc="이 줄을 사무실 선매입 재고에서 내보냅니다. 발주 대상에서 빠지고 매입처에 줄 돈은 0, 원가는 먼저 들어온 입고분 단가로 잡힙니다."
        footer={<>
          <Button onClick={() => setTarget(null)}>닫기</Button>
          <Button variant="primary" disabled={busy || !qOk || !reasonReady(reason)}
            onClick={() => post({ action: 'use', item_id: target.id, qty: q, reason })}>{busy ? '처리 중...' : '재고에서 사용'}</Button>
        </>}>
        <div className="text-sm text-slate-700">주문 {target.quantity}개 · 선매입 재고 <b className="tabular-nums">{target.avail}개</b></div>
        <div className="mt-2">
          <div className="mb-1 text-xs font-bold text-slate-700">재고에서 쓸 수량</div>
          <Input value={qty} inputMode="numeric" onChange={e => setQty(e.target.value.replace(/\D/g, ''))} className="w-32 text-right tabular-nums" />
          {qOk && q < target.quantity && (
            <div className="mt-1 text-xs text-amber-700">줄을 나눕니다 — 재고 출고 {q}개 + 새로 매입 {target.quantity - q}개(발주 대상). 판매 합계는 그대로입니다.</div>
          )}
          {!qOk && qty !== '' && <div className="mt-1 text-xs text-red-600">1 ~ {Math.min(target.quantity, target.avail)}개 사이로 적어 주세요.</div>}
        </div>
        <div className="mt-3"><ReasonPicker kind="stock_out" value={reason} onChange={setReason} label="사유" /></div>
        <p className="mt-2 text-xs text-slate-600">저장된 주문 줄을 고치는 일이라 사유 · 사람 · 시각이 주문 변경 이력에 남습니다.</p>
      </Modal>
    )}
  </>

  // 재고 출고 줄 목록 (발주 칸 안에 그린다)
  const outList = outRows.length > 0 ? (
    <div className="mt-3 border border-teal-200 bg-teal-50/40 rounded-lg px-3.5 py-2">
      <div className="text-xs font-bold text-teal-800 mb-1">선매입 재고에서 내보내는 줄 — 발주 대상 아님 (사무실에서 발송)</div>
      {outRows.map(r => (
        <div key={r.id} className="flex items-center gap-2.5 py-1 text-sm">
          <span className="text-slate-600 tabular-nums w-8">{r.line_no}</span>
          <span className="font-medium">{r.item_name}</span>
          <span className="tabular-nums">× {r.quantity}</span>
          <span className="ml-auto tabular-nums text-teal-800">{r.stock_cost == null ? <span className="text-red-600">재고 미배정</span> : `재고 원가 ${won(r.stock_cost)}원`}</span>
          {canEdit && <Button size="sm" disabled={busy} onClick={() => release(r)}>재고 사용 취소</Button>}
        </div>
      ))}
    </div>
  ) : null

  return { candidates, canEdit, openUse, outList, node }
}
