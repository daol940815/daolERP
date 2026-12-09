'use client'

// 선매입 문서 취소 창 (문서 상세 [문서 취소] · 문서 목록 [취소] 공용, 2026-12-08 · 12-09 분리)
// 고객 주문이 쓴 재고가 있으면 막고, 살아 있는 발주서는 체크하면 함께 취소. 문서는 지우지 않고 취소 이력으로 남는다.

import { useState } from 'react'
import Link from 'next/link'
import { Button, Input } from '@/components/ui/kit'
import { Modal } from '@/components/ui/modal'
import { orderHref } from '@/lib/stock-doc-no'

export interface StockDocCancelCheck {
  pos: { id: string; po_no: string; sent: boolean }[]
  users: { order_id: string; order_no: string; customer: string; quantity: number }[]
}

export default function StockDocCancelDialog({ docId, orderNo, check, onClose, onDone }: {
  docId: string; orderNo: string; check: StockDocCancelCheck; onClose: () => void; onDone: () => void
}) {
  const [reason, setReason] = useState('')
  const [withPos, setWithPos] = useState(false)
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState<string | null>(null)
  const blocked = check.users.length > 0
  const needPo = check.pos.length > 0

  const submit = async () => {
    setBusy(true); setErr(null)
    const r = await fetch(`/api/stock/docs/${docId}?reason=${encodeURIComponent(reason.trim())}${withPos ? '&cancel_pos=1' : ''}`, { method: 'DELETE' })
    const j = await r.json().catch(() => ({}))
    setBusy(false)
    if (!r.ok) { setErr(j.error ?? '취소 실패'); return }
    onDone()
  }

  return (
    <Modal title={`선매입 문서 ${orderNo} 취소`} onClose={onClose} size="lg"
      desc="매입처 사정으로 못 받게 됐거나 잘못 넣은 문서를 취소합니다. 취소하면 이 문서의 재고가 사라지고 매입처에 줄 돈에서도 빠집니다(문서는 지우지 않고 취소 이력으로 남음 — 목록의 '취소' 칩에서 볼 수 있음)."
      footer={<>
        <Button onClick={onClose}>닫기</Button>
        <Button variant="danger" disabled={busy || blocked || !reason.trim() || (needPo && !withPos)} onClick={submit}>{busy ? '취소 중...' : '문서 취소'}</Button>
      </>}>
      <div className="space-y-3 text-sm">
        {err && <div className="px-3 py-2 bg-red-50 border border-red-200 text-red-700 rounded-lg">{err}</div>}
        <div>
          <div className="font-bold text-slate-900">1. 이 문서의 재고를 쓴 곳</div>
          {blocked ? (
            <div className="mt-1 px-3 py-2 bg-red-50 border border-red-200 rounded-lg text-red-800">
              이미 쓴 곳이 있어 취소할 수 없습니다 — 아래 주문 상세 발주 칸에서 [재고 사용 취소]를 먼저 해 주세요(그 주문은 다시 매입처에 발주할 줄이 됩니다).
              <ul className="mt-1 list-disc pl-5">
                {check.users.map((u, i) => <li key={i}>{u.order_id
                  ? <Link href={orderHref(u.order_id, u.order_no)} className="text-blue-700 underline">{u.order_no}</Link> : u.order_no} {u.customer} · {u.quantity}개</li>)}
              </ul>
              <div className="mt-1 text-xs">일부만 취소하려면 취소 대신 [수정]에서 수량을 줄이세요(이미 쓴 수량보다 적게는 못 줄임).</div>
            </div>
          ) : <div className="mt-1 text-slate-700">없음 — 취소할 수 있습니다.</div>}
        </div>
        <div>
          <div className="font-bold text-slate-900">2. 발주서</div>
          {needPo ? (
            <label className="mt-1 flex items-start gap-2 px-3 py-2 bg-amber-50 border border-amber-200 rounded-lg text-amber-900">
              <input type="checkbox" checked={withPos} onChange={e => setWithPos(e.target.checked)} className="mt-1" />
              <span>발주서 {check.pos.map(p => `${p.po_no}${p.sent ? '(발송됨)' : '(발송 전)'}`).join(', ')}도 함께 취소합니다.
                {check.pos.some(p => p.sent) && <b className="block">발송한 발주서는 ERP에서 취소해도 매입처에 알려지지 않습니다 — 매입처에 취소 연락을 직접 해 주세요.</b>}</span>
            </label>
          ) : <div className="mt-1 text-slate-700">없음</div>}
        </div>
        <div>
          <div className="font-bold text-slate-900">3. 취소 사유 <span className="text-red-600">*</span></div>
          <Input className="mt-1" value={reason} onChange={e => setReason(e.target.value)} placeholder="예: 매입처 품절로 공급 불가" />
        </div>
      </div>
    </Modal>
  )
}
