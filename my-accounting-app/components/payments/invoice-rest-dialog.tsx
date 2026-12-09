'use client'

import { useCallback, useState } from 'react'
import { Button, Field, Select } from '@/components/ui/kit'
import { Modal } from '@/components/ui/modal'

// 계산서 대금이 통장 입금 · 출금의 일부일 때 — 나머지 금액의 계정을 사람이 고르는 창 (1319, 2026-12-09 사용자 결정)
//   계산서 몫은 외상매출금(매출) · 미지급금(매입)으로 잡는다(자동). 나머지는 시스템이 알 수 없으므로 묻는다.
//   "나중에"를 누르면 그 내역은 미분류로 남고 통장 내역에서 직접 정할 수 있다.
// 쓰는 법: const rest = useInvoiceRestDialog();  rest.ask(json.need_rest)  …  {rest.node}
export interface InvoiceRest { id: string; tx_date: string; counterparty: string | null; amount: number; invoice: number; rest: number; sales: boolean }
interface Account { id: string; code: string; name: string; type: string }
const won = (n: number) => n.toLocaleString('ko-KR')
const TYPE_LABEL: Record<string, string> = { income: '수익', expense: '비용', asset: '자산', liability: '부채', equity: '자본' }

export function useInvoiceRestDialog(onDone?: () => void) {
  const [queue, setQueue] = useState<InvoiceRest[]>([])
  const [accounts, setAccounts] = useState<Account[] | null>(null)
  const [accountId, setAccountId] = useState('')
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState<string | null>(null)

  const ask = useCallback((list: InvoiceRest[] | null | undefined) => {
    const items = (list ?? []).filter(x => x && x.rest > 0)
    if (!items.length) return
    setQueue(items); setAccountId(''); setErr(null)
    if (!accounts) fetch('/api/accounts', { cache: 'no-store' }).then(r => r.json()).then(j => setAccounts((j.data ?? []) as Account[])).catch(() => setAccounts([]))
  }, [accounts])

  const cur = queue[0]
  const next = () => { setQueue(q => q.slice(1)); setAccountId(''); setErr(null) }
  const submit = async () => {
    if (!cur || !accountId) return
    setBusy(true); setErr(null)
    const res = await fetch(`/api/transactions/${cur.id}/invoice-rest`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ account_id: accountId }) })
    const j = await res.json().catch(() => ({}))
    setBusy(false)
    if (!res.ok) { setErr(j.error ?? '계정을 확정하지 못했습니다.'); return }
    next(); onDone?.()
  }
  // 계산서 몫 계정(외상매출금 · 미지급금)은 고를 필요가 없다 — 그 몫은 이미 그 계정으로 잡는다
  const options = (accounts ?? []).filter(a => a.code !== (cur?.sales ? '1101' : '2001'))

  const node = cur ? (
    <Modal title="나머지 금액의 계정을 정해 주세요" onClose={next} size="md"
      footer={<><Button onClick={next} disabled={busy}>나중에 (미분류로 둠)</Button><Button variant="primary" disabled={busy || !accountId} onClick={submit}>확정</Button></>}>
      <div className="space-y-3 text-sm text-slate-900">
        <div className="rounded-lg border border-slate-300 bg-slate-50 px-3 py-2 leading-relaxed">
          <div><b>{cur.tx_date}</b> {cur.counterparty ?? ''} · {cur.sales ? '입금' : '출금'} <b className="tabular-nums">{won(cur.amount)}원</b></div>
          <div className="text-slate-700">계산서 대금 <b className="tabular-nums">{won(cur.invoice)}원</b> → {cur.sales ? '외상매출금(회수)' : '미지급금(지급)'}으로 잡습니다.</div>
          <div className="text-amber-800">나머지 <b className="tabular-nums">{won(cur.rest)}원</b>은 계산서가 없는 금액입니다 — 어느 계정인지 골라 주세요.</div>
        </div>
        <Field label={`나머지 ${won(cur.rest)}원의 계정과목`} required hint={cur.sales ? '예: 계산서 없이 받은 매출이면 상품매출, 미리 받은 돈이면 선수금' : '예: 계산서 없는 비용이면 해당 비용 계정'}>
          <Select kind="pick" value={accountId} onChange={e => setAccountId(e.target.value)}>
            <option value="">{accounts ? '계정과목 선택' : '불러오는 중…'}</option>
            {options.map(a => <option key={a.id} value={a.id}>{a.code} {a.name} ({TYPE_LABEL[a.type] ?? a.type})</option>)}
          </Select>
        </Field>
        {err && <div className="px-3 py-2 rounded-lg bg-red-50 border border-red-200 text-xs text-red-700">{err}</div>}
        <div className="text-xs text-slate-600">확정하면 분개가 계산서 몫과 나머지로 나뉘어 잡힙니다. 계산서 연결을 모두 풀면 이 내역은 다시 미분류가 됩니다.{queue.length > 1 && ` · 남은 ${queue.length - 1}건`}</div>
      </div>
    </Modal>
  ) : null
  return { ask, node }
}
