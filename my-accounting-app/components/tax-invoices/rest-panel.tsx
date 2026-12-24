'use client'

import { useEffect, useState } from 'react'
import { Button, Select } from '@/components/ui/kit'
import type { RestItem } from '@/lib/invoice-rest'

// 계산서 매칭 창 — 남은 금액 처리 묶음 (2026-12-21 사용자 승인, 시안 docs/mockups/계산서매칭_남은금액_처리_시안.html)
//   붙인 통장 거래의 금액이 계산서에 붙인 합보다 크면 매칭 창 안에서 바로 처리한다 — 통장 내역으로 건너가지 않는다.
//   ① 다른 계산서 대금  ② 환불 · 반환  ③ 그 밖(계정 직접 지정).  규칙 · 분개는 lib/invoice-rest.ts
interface Account { id: string; code: string; name: string; type: string }
type Kind = 'invoices' | 'refund' | 'account'
const won = (n: number) => `${n.toLocaleString('ko-KR')}원`
const TYPE_LABEL: Record<string, string> = { income: '수익', expense: '비용', asset: '자산', liability: '부채', equity: '자본' }

export function InvoiceRestPanel({ invoiceId, items, onItems, onOtherInvoicesChanged }: {
  invoiceId: string
  items: RestItem[]
  onItems: (items: RestItem[]) => void
  onOtherInvoicesChanged: () => void     // ① 로 다른 계산서의 상태가 바뀌었다 — 목록 새로 읽기
}) {
  const [accounts, setAccounts] = useState<Account[] | null>(null)
  // 펼침 — 계정이 아직 없는 거래는 펼쳐 두고, 이미 확정된 거래(이 창 · 통장 내역에서 정함)는 한 줄로 접어 둔다
  const [open, setOpen] = useState<Record<string, boolean>>({})
  const isOpen = (it: RestItem) => open[it.tx_id] ?? it.needs
  const [msg, setMsg] = useState<string | null>(null)
  useEffect(() => {
    if (items.length && !accounts) fetch('/api/accounts', { cache: 'no-store' }).then(r => r.json()).then(j => setAccounts((j.data ?? []) as Account[])).catch(() => setAccounts([]))
  }, [items.length, accounts])

  if (!items.length && !msg) return null
  return (
    <div className="mb-4 space-y-2">
      {msg && <div className="rounded-lg border border-green-300 bg-green-50 px-3 py-2 text-xs text-green-800">{msg}</div>}
      {items.map(it => !isOpen(it) ? (
        <div key={it.tx_id} className={`flex flex-wrap items-center gap-2 rounded-lg border px-3 py-2 text-xs ${!it.needs ? 'border-slate-300 bg-slate-50 text-slate-700' : 'border-amber-300 bg-amber-50 text-amber-900'}`}>
          {!it.needs
            ? <span>{it.tx_date} {it.who} — 계산서에 붙이고 남은 <b className="tabular-nums">{won(it.rest)}</b>은 <b>{it.account ? `${it.account.code} ${it.account.name}` : '확정 계정'}</b>(으)로 확정돼 있습니다.</span>
            : <span>{it.tx_date} {it.who} — 남은 금액 <b className="tabular-nums">{won(it.rest)}</b> 처리를 미뤘습니다.</span>}
          <button className="underline font-semibold" onClick={() => setOpen(o => ({ ...o, [it.tx_id]: true }))}>{!it.needs ? '다시 처리' : '지금 처리'}</button>
        </div>
      ) : (
        <RestCard key={`${it.tx_id}:${it.rest}`} invoiceId={invoiceId} it={it} accounts={accounts}
          onLater={() => setOpen(o => ({ ...o, [it.tx_id]: false }))}
          onDone={(next, message, kind) => { setMsg(message); setOpen(o => { const n = { ...o }; delete n[it.tx_id]; return n }); onItems(next); if (kind === 'invoices') onOtherInvoicesChanged() }} />
      ))}
    </div>
  )
}

function RestCard({ invoiceId, it, accounts, onLater, onDone }: {
  invoiceId: string; it: RestItem; accounts: Account[] | null
  onLater: () => void
  onDone: (items: RestItem[], message: string, kind: Kind) => void
}) {
  const splitCode = it.sales ? '1101' : '2001'
  const sameRefunds = it.refunds.filter(r => r.same_vendor)
  const [kind, setKind] = useState<Kind>(it.preselect.length ? 'invoices' : sameRefunds.length === 1 ? 'refund' : it.invoices.length ? 'invoices' : it.refunds.length ? 'refund' : 'account')
  const [picked, setPicked] = useState<Set<string>>(new Set(it.preselect))
  const [refundId, setRefundId] = useState(sameRefunds.length === 1 ? sameRefunds[0].id : it.refunds.length === 1 ? it.refunds[0].id : '')
  const [accountId, setAccountId] = useState(it.account && it.account.code !== splitCode ? it.account.id : '')
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState<string | null>(null)

  const pickedSum = it.invoices.filter(i => picked.has(i.id)).reduce((s, i) => s + i.remaining, 0)
  const options = (accounts ?? []).filter(a => a.code !== splitCode)
  const needsAccount = kind !== 'invoices'
  const ready = kind === 'invoices' ? picked.size > 0 : kind === 'refund' ? !!refundId && !!it.refund_account : !!accountId
  const blocked = needsAccount && !it.invoice_classified

  const submit = async () => {
    setBusy(true); setErr(null)
    const body = kind === 'invoices' ? { kind, tx_id: it.tx_id, invoice_ids: Array.from(picked) }
      : kind === 'refund' ? { kind, tx_id: it.tx_id, refund_tx_id: refundId }
      : { kind, tx_id: it.tx_id, account_id: accountId }
    const res = await fetch(`/api/tax-invoices/${invoiceId}/rest`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
    const j = await res.json().catch(() => ({}))
    setBusy(false)
    if (!res.ok) { setErr(j.error ?? '처리하지 못했습니다.'); return }
    onDone((j.items ?? []) as RestItem[], j.message ?? '처리했습니다.', kind)
  }

  const radio = (k: Kind, title: string, desc: string) => (
    <label className={`flex items-start gap-2 rounded-lg border px-3 py-2 cursor-pointer ${kind === k ? 'border-blue-500 bg-blue-50' : 'border-slate-300 bg-white'}`}>
      <input type="radio" className="mt-0.5" checked={kind === k} onChange={() => { setKind(k); setErr(null) }} />
      <span><b className="text-slate-900">{title}</b> <span className="text-slate-600">{desc}</span></span>
    </label>
  )
  const accountSelect = (
    <Select kind="pick" value={accountId} onChange={e => setAccountId(e.target.value)}>
      <option value="">{accounts ? '계정과목 선택' : '불러오는 중…'}</option>
      {options.map(a => <option key={a.id} value={a.id}>{a.code} {a.name} ({TYPE_LABEL[a.type] ?? a.type})</option>)}
    </Select>
  )

  return (
    <div className="rounded-lg border-2 border-amber-400 bg-amber-50/60 p-3 text-xs text-slate-900 space-y-2">
      <div className="leading-relaxed">
        <div className="text-sm font-bold text-amber-900">남은 금액 <span className="tabular-nums">{won(it.rest)}</span> — 어떻게 처리할까요?</div>
        <div className="text-slate-700">
          {it.tx_date} {it.who} · {it.sales ? '입금' : '출금'} <b className="tabular-nums">{won(it.amount)}</b> 중 계산서에 붙인 금액 <b className="tabular-nums">{won(it.linked)}</b>
          {' · '}이 거래의 지금 계정: {it.account ? <b>{it.account.code} {it.account.name}</b> : <b>없음(미분류)</b>}
        </div>
      </div>

      <div className="space-y-1.5">
        {radio('invoices', '다른 계산서의 대금', '— 한 번에 받은(보낸) 돈으로 계산서 여러 장을 처리')}
        {kind === 'invoices' && (
          <div className="ml-6 rounded border border-slate-300 bg-white">
            {it.invoices.length === 0 ? <div className="px-3 py-2 text-slate-600">같은 거래처에 미확인 · 부분 확인 계산서가 없습니다.</div> : (
              <>
                <div className="max-h-40 overflow-y-auto divide-y divide-slate-200">
                  {it.invoices.map(i => (
                    <label key={i.id} className="flex items-center gap-2 px-3 py-1.5 cursor-pointer">
                      <input type="checkbox" checked={picked.has(i.id)} onChange={() => setPicked(s => { const n = new Set(s); if (n.has(i.id)) n.delete(i.id); else n.add(i.id); return n })} />
                      <span className="w-20 shrink-0 tabular-nums">{i.issue_date}</span>
                      <span className="flex-1 truncate text-slate-700">{i.item_name ?? '-'}</span>
                      <span className="tabular-nums">{won(i.remaining)}{i.remaining !== i.total && <span className="text-slate-500"> / {won(i.total)}</span>}</span>
                    </label>
                  ))}
                </div>
                <div className={`border-t border-slate-300 px-3 py-1.5 ${pickedSum === it.rest ? 'text-green-700' : 'text-slate-700'}`}>
                  고른 합 <b className="tabular-nums">{won(pickedSum)}</b> / 남은 금액 <b className="tabular-nums">{won(it.rest)}</b>
                  {picked.size > 0 && pickedSum < it.rest && ` — 붙인 뒤에도 ${won(it.rest - pickedSum)}이 남습니다(이어서 처리).`}
                  {pickedSum > it.rest && ' — 오래된 계산서부터 채우고 마지막 장은 부분 확인이 됩니다.'}
                  {pickedSum === it.rest && ' — 딱 맞습니다.'}
                </div>
              </>
            )}
          </div>
        )}

        {radio('refund', '환불 · 반환', it.sales ? '— 더 받은 돈을 돌려줬다(초과 입금)' : '— 더 보낸 돈을 돌려받았다(초과 지급)')}
        {kind === 'refund' && (
          <div className="ml-6 space-y-1.5">
            <div className="rounded border border-slate-300 bg-white divide-y divide-slate-200">
              {it.refunds.length === 0 ? <div className="px-3 py-2 text-slate-600">이 거래 뒤 60일 안에 같은 금액({won(it.rest)})의 {it.sales ? '출금' : '입금'}이 없습니다. 아직 돌려주기 전이면 [나중에], 금액이 다르면 &lsquo;그 밖&rsquo;으로 처리하세요.</div>
                : it.refunds.map(r => (
                  <label key={r.id} className="flex items-center gap-2 px-3 py-1.5 cursor-pointer">
                    <input type="radio" checked={refundId === r.id} onChange={() => setRefundId(r.id)} />
                    <span className="w-20 shrink-0 tabular-nums">{r.tx_date}</span>
                    <span className="flex-1 truncate text-slate-700">{r.who || '-'}</span>
                    {r.same_vendor && <span className="rounded bg-green-100 px-1.5 text-green-800">같은 거래처</span>}
                    {r.confirmed && <span className="rounded bg-slate-200 px-1.5 text-slate-700">확정됨 {r.account_name ?? ''}</span>}
                    <span className="tabular-nums">{it.sales ? '출금' : '입금'} {won(r.amount)}</span>
                  </label>
                ))}
            </div>
            {it.refunds.length > 0 && (it.refund_account
              ? <div className="text-slate-700">두 거래를 <b>{it.refund_account.code} {it.refund_account.name}</b>(으)로 함께 잡습니다 — {it.sales ? '받은 것과 돌려준 것' : '보낸 것과 돌려받은 것'}이 같은 계정에서 서로 지워집니다.</div>
              : <div className="rounded border border-amber-300 bg-white px-3 py-1.5 text-amber-900">계정과목에 {it.sales ? '선수금' : '선급금'}이 없습니다 — 계정과목 관리에서 추가하거나 &lsquo;그 밖&rsquo;에서 계정을 직접 고르세요.</div>)}
          </div>
        )}

        {radio('account', '그 밖', '— 남은 금액의 계정을 직접 지정')}
        {kind === 'account' && <div className="ml-6">{accountSelect}</div>}
      </div>

      {blocked && <div className="rounded border border-amber-300 bg-white px-3 py-1.5 text-amber-900">이 계산서의 계정과목이 아직 없어 계정을 지정할 수 없습니다 — 계산서의 계정을 먼저 지정하세요(다른 계산서에 붙이는 것은 가능).</div>}
      {it.confirmed && it.account?.code === splitCode && <div className="rounded border border-amber-300 bg-white px-3 py-1.5 text-amber-900">지금은 거래 전액 {won(it.amount)}이 {it.account.name}(으)로 잡혀 있어, 계산서가 없는 {won(it.rest)}까지 그 계정에 들어가 있습니다.</div>}
      {needsAccount && !blocked && it.confirmed && <div className="text-slate-600">이 거래는 이미 계정이 확정돼 있습니다. 처리하면 계산서 몫은 {it.sales ? '외상매출금' : '미지급금'}, 남은 금액은 {kind === 'refund' ? (it.refund_account?.name ?? '고정 계정') : '고른 계정'}(으)로 분개를 다시 잡습니다.</div>}
      {err && <div className="rounded border border-red-200 bg-red-50 px-3 py-1.5 text-red-700">{err}</div>}
      <div className="flex justify-end gap-2">
        <Button size="sm" disabled={busy} onClick={onLater}>{!it.needs ? '닫기' : '나중에'}</Button>
        <Button size="sm" variant="primary" disabled={busy || !ready || blocked} onClick={submit}>{busy ? '처리 중…' : '처리'}</Button>
      </div>
    </div>
  )
}
