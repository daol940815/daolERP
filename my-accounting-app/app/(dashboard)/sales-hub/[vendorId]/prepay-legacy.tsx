'use client'

import { useCallback, useEffect, useState } from 'react'
import { Modal } from '@/components/ui/modal'
import { btnCls, fieldBox } from '@/components/ui/kit'
import { useReasonDialog } from '@/components/payments/ReasonDialog'

import { confirmDialog, alertDialog } from '@/components/ui/confirm-dialog'
// 선결제 — 기존 ERP 주문 미수 차감 (1314, 2026-12-04 — 시안 docs/mockups/선결제_기존ERP미수차감_시안.html, 서버 lib/prepay-legacy.ts)
// 매출처 상세 › 선결제 내역 탭의 원장에서 쓴다. 버튼 · 삭제는 수금 · 정산 수정 권한자에게만 보인다(차단은 서버).
const won = (n: number) => n.toLocaleString('ko-KR')
const num = (s: string) => Math.round(Number(s.replace(/,/g, '')) || 0)

export function usePrepayLegacy(vendorId: string, vendorName: string, onChanged: () => void) {
  const [canEdit, setCanEdit] = useState(false)
  const [balance, setBalance] = useState(0)
  const [before, setBefore] = useState('2026-11-01')
  const [open, setOpen] = useState(false)
  const [orderDate, setOrderDate] = useState('')
  const [orderNo, setOrderNo] = useState('')
  const [amount, setAmount] = useState('')
  const [memo, setMemo] = useState('')
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState<string | null>(null)
  const { ask, node: reasonNode } = useReasonDialog()

  const loadMeta = useCallback(async () => {
    const res = await fetch(`/api/erp-prepayments/legacy?vendor_id=${vendorId}`, { cache: 'no-store' })
    if (!res.ok) { setCanEdit(false); return }   // 수금 · 정산 조회 권한이 없으면 버튼 없음
    const j = await res.json().catch(() => ({}))
    setCanEdit(!!j.can_edit); setBalance(Number(j.balance ?? 0)); if (j.before) setBefore(j.before)
  }, [vendorId])
  useEffect(() => { loadMeta() }, [loadMeta])

  const openForm = () => { setOrderDate(''); setOrderNo(''); setAmount(''); setMemo(''); setErr(null); setOpen(true); loadMeta() }
  const amt = num(amount)
  const ready = !!orderDate && orderDate < before && amt > 0 && amt <= balance && memo.trim().length >= 2
  const submit = async (force = false) => {
    setBusy(true); setErr(null)
    const res = await fetch('/api/erp-prepayments/legacy', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ vendor_id: vendorId, order_date: orderDate, order_no: orderNo, amount: amt, memo, force }),
    })
    const j = await res.json().catch(() => ({}))
    setBusy(false)
    if (res.status === 409 && j.duplicate) { if (await confirmDialog(j.duplicate)) await submit(true); return }
    if (!res.ok) { setErr(j.error ?? '기록 실패'); return }
    setOpen(false); loadMeta(); onChanged()
  }
  const remove = async (e: { id?: string; entry_date: string; amount: number }) => {
    if (!e.id) return
    const reason = await ask('prepay_legacy_delete', '기존 ERP 미수 차감 삭제', `${e.entry_date} · ${won(e.amount)}원 — 삭제하면 선결제 잔액이 그만큼 돌아옵니다.`)
    if (!reason) return
    const res = await fetch('/api/erp-prepayments/legacy', { method: 'DELETE', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id: e.id, reason }) })
    const j = await res.json().catch(() => ({}))
    if (!res.ok) { await alertDialog(j.error ?? '삭제 실패'); return }
    loadMeta(); onChanged()
  }

  const node = (
    <>
      {reasonNode}
      {open && (
        <Modal title="기존 ERP 주문 미수 차감" desc={`${vendorName} · 선결제 잔액 ${won(balance)}원`} onClose={() => setOpen(false)}
          footer={<>
            <button onClick={() => setOpen(false)} className={btnCls('secondary')}>닫기</button>
            <button onClick={() => submit()} disabled={!ready || busy} className={btnCls('primary')}>차감 기록</button>
          </>}>
          <div className="grid grid-cols-2 gap-2.5">
            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1">기존 주문일 <span className="text-red-600">*</span></label>
              <input type="date" value={orderDate} max="2026-10-31" onChange={e => setOrderDate(e.target.value)} className={fieldBox()} />
              <div className={`mt-0.5 text-xs ${orderDate && orderDate >= before ? 'text-red-700' : 'text-slate-500'}`}>{before} 이전만</div>
            </div>
            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1">기존 ERP 주문번호</label>
              <input value={orderNo} onChange={e => setOrderNo(e.target.value)} placeholder="알면 적는다" className={fieldBox()} />
              <div className="mt-0.5 text-xs text-slate-500">같은 번호가 이미 있으면 한 번 묻습니다</div>
            </div>
            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1">차감 금액 <span className="text-red-600">*</span></label>
              <input value={amount} inputMode="numeric" onChange={e => { const n = num(e.target.value.replace(/[^\d,]/g, '')); setAmount(n ? won(n) : '') }} className={fieldBox({ extra: 'text-right tabular-nums' })} />
              {amt > balance && <div className="mt-0.5 text-xs text-red-700">잔액({won(balance)}원)보다 큽니다</div>}
            </div>
            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1">차감 후 잔액</label>
              <input readOnly value={won(balance - amt)} className={fieldBox({ kind: 'auto', extra: 'text-right tabular-nums' })} />
            </div>
            <div className="col-span-2">
              <label className="block text-xs font-semibold text-slate-700 mb-1">내용 <span className="text-red-600">*</span></label>
              <input value={memo} onChange={e => setMemo(e.target.value)} placeholder="무슨 주문의 미수인지 (예: 추석 선물세트 잔금)" className={fieldBox()} />
            </div>
          </div>
          <div className="mt-3 text-xs text-amber-900 bg-amber-50 border border-amber-300 rounded-lg px-2.5 py-1.5">
            신규 ERP에 있는 주문(11월 이후)은 여기서 차감하지 마세요 — 주문 상세의 선결제 사용으로 해야 그 주문의 미수가 줄어듭니다.
          </div>
          {err && <div className="mt-2 text-xs text-red-700">{err}</div>}
          <p className="mt-2 text-xs text-slate-500">차감일은 오늘로 기록되고 입력한 사람 · 시각이 남습니다. 매출 · 주문 미수 · 계산서는 바뀌지 않고 선결제 잔액만 줄어듭니다.</p>
        </Modal>
      )}
    </>
  )
  return { canEdit, openForm, remove, node }
}
