'use client'

// 발주서 발송 직후 완료 회신 창 (2026-12-15 사용자 결정 나안) — 주문 상세 '완료 회신' 카드와 같은 회신(POST /api/orders-portal/orders/[id]/reply)
//  발송 화면이 서버의 reply_prompt(lib/order-reply-prompt.ts)를 받으면 연다. 닫으면 회신하지 않은 채 남는다(주문 상세에서 언제든 회신).
import { useState } from 'react'
import { Modal } from '@/components/ui/modal'
import { btnCls, fieldBox } from '@/components/ui/kit'
import { requestNotifRefresh } from '@/lib/use-notif-refresh'
import type { ReplyPrompt } from '@/lib/order-reply-prompt'

export default function ReplyPromptDialog({ prompt, onClose }: { prompt: ReplyPrompt; onClose: (sent: boolean) => void }) {
  const again = prompt.state !== 'waiting'
  const [result, setResult] = useState<'done' | 'changed'>(prompt.suggest)
  const [memo, setMemo] = useState('')
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState<string | null>(null)
  const submit = async () => {
    setErr(null)
    if (result === 'changed' && !memo.trim()) { setErr('무엇이 바뀌었는지 회신 메모에 적어주세요.'); return }
    setBusy(true)
    const res = await fetch(`/api/orders-portal/orders/${prompt.order_id}/reply`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ result, memo: memo.trim() || null }),
    })
    const json = await res.json().catch(() => ({}))
    setBusy(false)
    if (!res.ok) { setErr(json.error ?? '회신 실패'); return }
    requestNotifRefresh()
    onClose(true)
  }
  const to = prompt.recipients.join(' · ') || '요청자 · 상담자'
  return (
    <Modal size="md" onClose={() => onClose(false)}
      title={again ? '발주서를 다시 보냈습니다 — 변경 회신' : '발주서를 모두 보냈습니다 — 완료 회신'}
      desc={again
        ? `주문 ${prompt.order_no ?? ''}은 이미 완료 회신을 보냈습니다. 발주서를 고쳐 다시 보냈다면 무엇이 바뀌었는지 ${to}에게 알려 주세요.`
        : `주문 ${prompt.order_no ?? ''}의 발주가 모두 끝났습니다. ${to}에게 완료 회신을 보내면 주문 진행 요청이 완료됩니다.`}
      footer={<>
        <button type="button" onClick={() => onClose(false)} className={btnCls('secondary', 'md')}>{again ? '바뀐 것 없음 — 닫기' : '나중에 (주문 상세에서)'}</button>
        <button type="button" onClick={submit} disabled={busy} className={btnCls('primary', 'md')}>{busy ? '보내는 중...' : '회신 보내기'}</button>
      </>}>
      <div className="flex flex-wrap gap-1.5">
        {([['done', '완료'], ['changed', '완료(변경 있음)']] as const).map(([k, l]) => (
          <button key={k} type="button" onClick={() => setResult(k)}
            className={`px-3 py-1.5 rounded-lg text-xs border ${result === k ? 'border-slate-900 bg-slate-50 text-slate-900 font-semibold' : 'border-slate-400 text-slate-700'}`}>{l}</button>
        ))}
      </div>
      <textarea value={memo} onChange={e => setMemo(e.target.value)} rows={3} autoFocus
        placeholder={result === 'done' ? '회신 메모 (선택) — 예: 발주 완료, 12/18 도착 예정' : '무엇이 바뀌었는지 (필수) — 예: 고객 요청으로 수량 10 → 12, 발주서 재발송'}
        className={fieldBox({ area: true, extra: 'mt-2' })} />
      {err && <div className="mt-1.5 text-xs text-red-600">{err}</div>}
    </Modal>
  )
}
