'use client'

import PeriodPresets from '@/components/ui/PeriodPresets'
import { InvoiceRestPanel } from '@/components/tax-invoices/rest-panel'
import type { RestItem } from '@/lib/invoice-rest'
import { BankMatchPreview } from '@/components/tax-invoices/bank-match-preview'
import { PAIR_VIA_LABEL, type PairMark } from '@/lib/invoice-pair-marks'
import Link from 'next/link'
import { Suspense, useCallback, useEffect, useMemo, useState } from 'react'
import { useRouter, useSearchParams } from 'next/navigation'
import type { TaxInvoice } from '@/types/tax-invoice'
import SearchableSelect from '@/components/ui/SearchableSelect'
import { getPeriodRange } from '@/lib/period-presets'
import { lagDays } from '@/lib/matching-rules'
import CancelPairsModal from './cancel-pairs-modal'
import VendorLinkDialog from './vendor-link-dialog'
import InvoiceLinkModal from '../sales-cycle/invoice-link-modal'
import { useReasonDialog } from '@/components/payments/ReasonDialog'
import { useAskDialog } from '@/components/ui/ask-dialog'

import { btnCls, chipCls, fieldBox, kpiCls, kpiLabelCls } from '@/components/ui/kit'
import { confirmDialog, alertDialog } from '@/components/ui/confirm-dialog'
const DIRECTION_META: Record<string, { label: string; sub: string; color: string }> = {
  sales:    { label: '매출 세금계산서', sub: '받을 돈 (입금 확인)', color: 'text-blue-700' },
  purchase: { label: '매입 세금계산서', sub: '줄 돈 (출금 확인)',   color: 'text-orange-700' },
}
const TAX_TYPE_META: Record<string, string> = {
  taxable: '전자세금계산서 (과세)',
  exempt:  '전자계산서 (면세)',
}

const won = (n: number | null | undefined) => `${(n ?? 0).toLocaleString('ko-KR')}원`

// 거래 일시 표시 — 같은 날 여러 거래를 구분할 수 있게 시각까지
const txDT = (d?: string | null, t?: string | null) =>
  d ? (t ? `${d.slice(0, 10)} ${t.slice(0, 8)}` : d.slice(0, 10)) : '-'

// "매칭된 거래" 컬럼: 연결 1건이면 계좌·일자·금액, 분할/합산 연결이면 누적 진행률
function formatMatchedAccount(inv: TaxInvoice): string {
  const payments = inv.payments ?? []
  if (payments.length === 0) return ''
  if (payments.length === 1) {
    const p  = payments[0]
    const tx = p.transaction
    if (!tx) return won(p.amount)
    const acc = tx.bank_accounts
    const accountLabel = acc
      ? [acc.bank_name, acc.account_number].filter(Boolean).join(' ')
      : tx.account_alias ?? '계좌 미상'
    return `${accountLabel} · ${txDT(tx.tx_date, (tx as { tx_time?: string | null }).tx_time)} · ${won(p.amount)}`
  }
  const paidTotal = payments.reduce((s, p) => s + p.amount, 0)
  return `${won(paidTotal)} / ${won(inv.total_amount)} (${payments.length}건)`
}

interface Candidate {
  id: string
  tx_date: string
  tx_time?: string | null
  description: string
  counterparty_name: string | null
  amount_in: number
  amount_out: number
  account_alias: string | null
  // 이미 계산서에 연결된 결제 내역 (거래 목록 API가 내려줌) — 잔여 금액 계산용
  invoice_links?: { amount: number }[]
  // 후보 API가 계산한 내역의 남은 금액(계산서 · 주문 수금 · 현금영수증 · 이전 처리분을 뺀 것, 2026-12-30)
  left?: number
  short?: number   // 단수 차이 후보 — 내역이 계산서 남은 금액보다 1~9원 적음
}
// 다 쓴 같은 금액 내역 — 어디에 쓰였는지 · 주문 수금이면 그 주문과 연결 안내 (2026-12-30)
interface SpentCandidate extends Candidate {
  uses: { kind: string; id: string | null; label: string; amount: number }[]
  orders: { order_id: string; order_no: string | null; amount: number; linked: boolean; link_amount: number }[]
}

// 거래에서 계산서 연결에 아직 쓸 수 있는 잔여 금액
const txRemaining = (tx: Candidate, amountKey: 'amount_in' | 'amount_out') =>
  (tx[amountKey] ?? 0) - (tx.invoice_links ?? []).reduce((s, l) => s + l.amount, 0)

// 발행 전 거래 배지 — 원칙(발행 후 지급/수금)의 예외임을 한눈에 보여준다
function PreIssueBadge({ txDate, issueDate }: { txDate: string; issueDate: string }) {
  const lag = lagDays(txDate, issueDate)
  if (lag >= 0) return null
  return (
    <span className="inline-block px-1.5 py-0.5 rounded bg-amber-100 text-amber-700 text-xs font-medium shrink-0">
      발행 전 {-lag}일
    </span>
  )
}

// ── 매칭 후보 선택 모달 ────────────────────────────────────────────
function MatchPickerModal({
  invoice, onClose, onMatched, onOtherChanged, canLinkOrder, onNotice,
}: {
  invoice: TaxInvoice
  onClose: () => void
  onMatched: (inv: TaxInvoice) => void
  onOtherChanged: () => void
  canLinkOrder: boolean            // 주문 ↔ 계산서 연결 권한(수금 · 정산 작업 수정)
  onNotice: (msg: string) => void  // 창이 닫힌 뒤 목록에 띄울 안내(키워드 학습 · 단수 차이)
}) {
  // 남은 금액 처리(2026-12-21) — 붙인 통장 거래의 금액이 계산서에 붙인 합보다 크면 이 창 안에서 처리한다(다른 계산서 · 환불 · 그 밖).
  //   남은 금액이 있으면 계산서가 확인됨이 돼도 창을 닫지 않는다. 계정을 따로 묻는 창(1319)은 이 화면에서 띄우지 않는다.
  const [restItems, setRestItems] = useState<RestItem[]>([])
  const [restError, setRestError] = useState<string | null>(null)
  const loadRest = useCallback(async (): Promise<RestItem[]> => {
    const j = await fetch(`/api/tax-invoices/${invoice.id}/rest`, { cache: 'no-store' }).then(r => r.json()).catch(() => null)
    const items = Array.isArray(j?.items) ? j.items as RestItem[] : []
    setRestItems(items)
    setRestError(Array.isArray(j?.items) ? null : (j?.error ?? '응답 없음'))
    return items
  }, [invoice.id])
  useEffect(() => { loadRest() }, [loadRest])
  const [currentInvoice, setCurrentInvoice] = useState<TaxInvoice>(invoice)
  const [candidates, setCandidates] = useState<Candidate[] | null>(null)
  const [spent, setSpent] = useState<SpentCandidate[]>([])
  const [prepayVendor, setPrepayVendor] = useState(false)
  const [orderLinking, setOrderLinking] = useState<string | null>(null)

  // 금액 연결 전 확인 단계 (분할/합산 결제를 위해, 후보 금액 그대로가 아니라 직접 지정한 금액만큼만 연결)
  const [confirmTarget, setConfirmTarget] = useState<{ txId: string; label: string } | null>(null)
  const [confirmAmount, setConfirmAmount] = useState('')
  const [linking, setLinking]             = useState(false)
  const [linkError, setLinkError]         = useState<string | null>(null)
  const [removingId, setRemovingId]       = useState<string | null>(null)

  const payments   = currentInvoice.payments ?? []
  const paidTotal  = payments.reduce((s, p) => s + p.amount, 0)
  const remaining  = currentInvoice.total_amount - paidTotal

  // 금액이 정확히 일치하지 않는 경우(합계 입금, 수수료 차감 등)를 위한 수동 검색
  const issueOffset = (days: number) => {
    const d = new Date(invoice.issue_date)
    d.setDate(d.getDate() + days)
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
  }
  const [manualOpen, setManualOpen]       = useState(false)
  const [manualFrom, setManualFrom]       = useState(issueOffset(-30))
  const [manualTo, setManualTo]           = useState(issueOffset(30))
  const [manualQuery, setManualQuery]     = useState('')
  const [manualResults, setManualResults] = useState<Candidate[] | null>(null)
  const [manualLoading, setManualLoading] = useState(false)

  const loadCandidates = useCallback(async () => {
    const d = await fetch(`/api/tax-invoices/${invoice.id}/match-candidates`, { cache: 'no-store' }).then(r => r.json()).catch(() => null)
    setCandidates(Array.isArray(d?.candidates) ? d.candidates : [])
    setSpent(Array.isArray(d?.used) ? d.used : [])
    setPrepayVendor(!!d?.prepayVendor)
    return d?.invoice as TaxInvoice | null | undefined
  }, [invoice.id])
  useEffect(() => { loadCandidates() }, [loadCandidates])

  // 주문 수금에 이미 쓴 입금 → 그 주문과 이 계산서를 연결한다(같은 돈 — 연결하면 입금이 계산서로 자동으로 넘어온다, 2026-12-30)
  const linkOrder = async (o: SpentCandidate['orders'][number]) => {
    if (!(await confirmDialog(`주문 ${o.order_no ?? ''}과 이 계산서를 ${won(o.link_amount)} 연결합니다.\n그 주문 수금에 붙은 입금이 이 계산서의 입금으로 자동으로 넘어옵니다.`))) return
    setOrderLinking(o.order_id)
    const res = await fetch('/api/sales-cycle/invoice-candidates', { method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ links: [{ orderId: o.order_id, taxInvoiceId: invoice.id, amount: o.link_amount, issueDate: invoice.issue_date }] }) })
    const j = await res.json().catch(() => ({}))
    setOrderLinking(null)
    if (!res.ok) { await alertDialog(j.error ?? '주문과 계산서를 연결하지 못했습니다.'); return }
    const fresh = await loadCandidates()
    if (fresh) { setCurrentInvoice(fresh); onMatched(fresh) }
    onOtherChanged()
    onNotice(`주문 ${o.order_no ?? ''}과 계산서를 연결했습니다 — 입금이 계산서로 넘어왔습니다.`)
  }

  const handleManualSearch = async () => {
    setManualLoading(true)
    const params = new URLSearchParams({ status: 'all', limit: '500' })
    if (manualFrom) params.set('from', manualFrom)
    if (manualTo)   params.set('to', manualTo)
    const res  = await fetch(`/api/transactions?${params.toString()}`)
    const json = await res.json()
    setManualLoading(false)
    if (!Array.isArray(json.data)) { setManualResults([]); return }

    const amountKey = invoice.direction === 'sales' ? 'amount_in' : 'amount_out'
    const q = manualQuery.trim().toLowerCase()
    const results = (json.data as Candidate[])
      .filter(tx => (tx[amountKey] ?? 0) > 0)
      // 이미 다른 계산서 연결에 전액 사용된 거래는 제외 (잔여 금액이 있으면 표시)
      .filter(tx => txRemaining(tx, amountKey) > 0)
      .filter(tx => !q
        || (tx.description ?? '').toLowerCase().includes(q)
        || (tx.counterparty_name ?? '').toLowerCase().includes(q))
      .slice(0, 100)
    setManualResults(results)
  }

  // 이미 붙인 뒤 1~9원만 남은 계산서 — 단수 차이로 확인됨(수동 확인 + 메모). 기존 상태 변경 API 그대로(2026-12-30)
  const settleRoundOff = async () => {
    const diff = remaining
    if (!(await confirmDialog(`남은 ${won(diff)}을 단수 차이로 보고 이 계산서를 확인됨으로 둘까요?\n입금 연결은 그대로이고, 차이는 분개하지 않습니다(결산 때 세무사 정리).`))) return
    const memo = `단수 차이 ${diff}원(입금 ${won(paidTotal)})`
    const prev = currentInvoice.payment_memo?.trim()
    setLinking(true)
    const res = await fetch(`/api/tax-invoices/${invoice.id}`, { method: 'PATCH', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ payment_status: 'matched', payment_memo: prev ? `${prev} · ${memo}` : memo }) })
    const j = await res.json().catch(() => ({}))
    setLinking(false)
    if (!res.ok || !j.data) { await alertDialog(j.error ?? '확인됨으로 바꾸지 못했습니다.'); return }
    setCurrentInvoice(j.data); onMatched(j.data)
    onNotice(`단수 차이 ${won(diff)}으로 확인됨`)
    onClose()
  }

  const openConfirm = (c: Candidate) => {
    // 거래의 잔여 금액(서버 후보는 계산서 · 주문 수금 · 현금영수증 · 이전 처리분까지 뺀 left, 직접 찾기는 계산서 연결만 뺀 값)을 기본값 상한으로
    const amountKey = invoice.direction === 'sales' ? 'amount_in' : 'amount_out'
    const candidateAmount = c.left ?? (txRemaining(c, amountKey) || (c.amount_in || c.amount_out))
    const defaultAmount   = remaining > 0 ? Math.min(remaining, candidateAmount) : candidateAmount
    setLinkError(null)
    setConfirmAmount(String(defaultAmount))
    setConfirmTarget({ txId: c.id, label: `${c.description} · ${txDT(c.tx_date, c.tx_time)}` })
  }

  const handleConfirmLink = async (roundOff?: boolean) => {
    if (!confirmTarget) return
    const amount = Number(confirmAmount)
    if (!Number.isFinite(amount) || amount <= 0) { setLinkError('연결할 금액을 올바르게 입력하세요.'); return }

    setLinking(true)
    const res = await fetch(`/api/tax-invoices/${invoice.id}/payments`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ transactionId: confirmTarget.txId, amount, roundOff }),
    })
    const json = await res.json()
    setLinking(false)
    // 1원 단위 차이(1~9원) — 사람이 확인하면 내역의 남은 금액만 붙이고 계산서는 확인됨(2026-12-30 사용자 결정)
    //   over = 계산서 금액을 붙이려는데 내역이 1~9원 적음 / short = 내역을 다 붙여도 계산서가 1~9원 남음(아니오 = 부분 확인으로 붙임)
    if (!res.ok && json.code === 'round_off') {
      const ok = await confirmDialog(json.kind === 'short'
        ? `이 내역 ${won(json.left)}을 다 붙여도 계산서가 ${won(json.diff)} 남습니다.\n${won(json.diff)}은 단수 차이로 보고 이 계산서를 확인됨으로 둘까요?\n(아니오를 누르면 부분 확인으로 붙입니다. 차이는 분개하지 않습니다 — 결산 때 세무사가 정리)`
        : `금액이 ${won(json.diff)} 다릅니다 — 내역의 남은 금액 ${won(json.left)} · 붙이려는 금액 ${won(amount)}.\n${won(json.left)}만 붙이고 ${won(json.diff)}은 단수 차이로 보고 이 계산서를 확인됨으로 둘까요?\n(차이는 분개하지 않습니다 — 결산 때 세무사가 정리)`)
      if (ok) return handleConfirmLink(true)
      if (json.kind === 'short') return handleConfirmLink(false)
      setLinkError(json.error); return
    }
    if (!res.ok || !json.data) { setLinkError(json.error ?? '연결에 실패했습니다.'); return }
    const rest = await loadRest()   // 붙인 거래에 금액이 남으면 이 창에서 이어서 처리한다

    const updated: TaxInvoice = json.data
    setCurrentInvoice(updated)
    onMatched(updated)
    setConfirmTarget(null)
    setConfirmAmount('')
    loadCandidates()

    // 입금자명 학습 결과(429) — 바로 저장 · 학습 후보로 보류 · 단수 차이
    const learn = json.learn as { saved?: string; held?: { keyword: string; reasons: { text: string }[]; stored: boolean } } | null
    const notes = [
      json.round_off ? `단수 차이 ${won(json.round_off)}으로 확인됨` : '',
      learn?.saved ? `통장 키워드 "${learn.saved}" 기록` : '',
      learn?.held ? `입금자명 "${learn.held.keyword}"는 ${learn.held.reasons.map(r => r.text).join(' · ')}라 키워드로 넣지 않았습니다${learn.held.stored ? '(키워드 관리 › 학습 후보)' : ''}` : '',
    ].filter(Boolean)
    if (notes.length) onNotice(`매칭했습니다 — ${notes.join(' · ')}`)

    if (updated.payment_status === 'matched') {
      if (rest.some(r => r.needs)) return   // 남은 금액 처리 묶음을 보여 준다 — 창을 닫지 않는다
      onClose()
    }
  }

  // 매출 계산서의 입금 해제는 사유 필수 (1307, 2026-11-18)
  const reasonDlg = useReasonDialog()
  const handleRemovePayment = async (paymentId: string) => {
    let reason = null
    if (invoice.direction === 'sales') {
      reason = await reasonDlg.ask('release', '계산서 입금 연결 해제', '이 계산서에 붙인 입금을 풉니다. 주문에 연결된 계산서면 주문 수금으로 넘어가 있던 금액도 함께 풀립니다.')
      if (!reason) return
    }
    setRemovingId(paymentId)
    const res = await fetch(`/api/tax-invoices/${invoice.id}/payments`, {
      method: 'DELETE',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ paymentId, reason }),
    })
    const json = await res.json()
    setRemovingId(null)
    if (json.data) {
      setCurrentInvoice(json.data)
      onMatched(json.data)
      loadRest()
    }
    if (!res.ok && json.error) await alertDialog(json.error)
  }

  if (confirmTarget) {
    return (
      <div className="fixed inset-0 bg-slate-900/40 flex items-center justify-center z-50" onClick={onClose}>
        <div className="bg-white rounded-xl shadow-xl p-6 w-full max-w-md" onClick={e => e.stopPropagation()}>
          <h2 className="text-lg font-bold text-slate-900 mb-1">연결할 금액 확인</h2>
          <p className="text-sm text-slate-600 mb-4">{confirmTarget.label}</p>
          <label className="block text-xs text-slate-600 mb-1">이 계산서에 연결할 금액</label>
          <input
            type="number"
            autoFocus
            value={confirmAmount}
            onChange={e => setConfirmAmount(e.target.value)}
            className={fieldBox()}
          />
          <p className="text-xs text-slate-500 mt-1.5">
            합계금액 {won(currentInvoice.total_amount)} · 남은 금액 {won(remaining)}
          </p>
          {linkError && <p className="text-xs text-red-500 mt-1.5">{linkError}</p>}
          <div className="flex gap-2 mt-5 justify-end">
            <button
              onClick={() => { setConfirmTarget(null); setLinkError(null) }}
              className={btnCls('secondary', 'md')}
            >
              취소
            </button>
            <button
              onClick={() => handleConfirmLink()}
              disabled={linking}
              className={btnCls('primary', 'md')}
            >
              {linking ? '연결 중...' : '연결'}
            </button>
          </div>
        </div>
      </div>
    )
  }

  return (
    <div className="fixed inset-0 bg-slate-900/40 flex items-center justify-center z-50" onClick={onClose}>
      <div onClick={e => e.stopPropagation()}>{reasonDlg.node}</div>
      <div className="bg-white rounded-xl shadow-xl p-6 w-full max-w-2xl max-h-[80vh] overflow-y-auto" onClick={e => e.stopPropagation()}>
        <h2 className="text-lg font-bold text-slate-900 mb-1">거래내역 매칭</h2>
        <p className="text-sm text-slate-600 mb-4">
          {invoice.counterparty_name ?? '거래처 미상'} · {won(currentInvoice.total_amount)} · {invoice.issue_date}
        </p>

        {restError && <div className="mb-3 rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-700">남은 금액을 확인하지 못했습니다: {restError}</div>}
        <InvoiceRestPanel invoiceId={invoice.id} items={restItems} onItems={setRestItems} onOtherInvoicesChanged={onOtherChanged} />

        {payments.length > 0 && (
          <div className="mb-4 border border-slate-300 rounded-lg p-3 bg-slate-50">
            <p className="text-xs text-slate-600 mb-2">
              연결된 결제 내역 · {won(paidTotal)} / {won(currentInvoice.total_amount)}
            </p>
            <div className="space-y-1">
              {payments.map(p => (
                <div key={p.id} className="flex items-center justify-between text-xs bg-white border border-slate-300 rounded px-2 py-1.5 gap-2">
                  <span className="truncate text-slate-800">
                    {txDT(p.transaction?.tx_date, (p.transaction as { tx_time?: string | null } | null)?.tx_time)} · {p.transaction?.description ?? '-'}
                  </span>
                  <span className="flex items-center gap-2 shrink-0">
                    <span className="font-medium text-slate-900">{won(p.amount)}</span>
                    {p.from_order_sync ? (
                      <span className="px-1.5 py-0.5 rounded bg-sky-50 text-sky-700 border border-sky-200 text-xs whitespace-nowrap"
                        title="주문에 붙인 수금에서 자동으로 넘어온 입금입니다. 결제 확인 또는 주문 쪽에서 그 수금을 풀면 함께 풀립니다.">
                        주문 수금에서 넘어옴
                      </span>
                    ) : (
                      <button
                        onClick={() => handleRemovePayment(p.id)}
                        disabled={removingId !== null}
                        className="text-slate-500 hover:text-red-600 underline disabled:opacity-50"
                      >
                        {removingId === p.id ? '해제 중...' : '해제'}
                      </button>
                    )}
                  </span>
                </div>
              ))}
            </div>
            {remaining > 0 && (
              <p className="text-xs text-amber-600 mt-2">남은 금액 {won(remaining)}을 추가로 연결해야 확인 완료됩니다.</p>
            )}
            {remaining >= 1 && remaining <= 9 && currentInvoice.payment_status !== 'matched' && (
              <div className="mt-2 flex items-center gap-2 flex-wrap rounded-md border border-amber-300 bg-amber-50 px-2 py-1.5 text-xs text-amber-900">
                <span>남은 {won(remaining)}이 1원 단위 차이면 단수 차이로 보고 확인됨으로 둘 수 있습니다(분개 없음 — 결산 때 세무사 정리).</span>
                <button onClick={settleRoundOff} disabled={linking} className={btnCls('secondary', 'sm')}>단수 차이로 확인됨</button>
              </div>
            )}
          </div>
        )}

        <p className="text-xs text-slate-500 mb-3">
          금액이 남은 금액(또는 합계)과 같은 거래내역 중 사업자번호 · 거래처명 · 키워드가 일치하는 항목을 우선 표시합니다.
          발행일 이후 거래가 위로 정렬되며, 발행 전 거래는 배지로 구분됩니다.
        </p>
        {prepayVendor && (
          <p className="text-xs text-sky-700 bg-sky-50 border border-sky-200 rounded-lg px-3 py-2 mb-3">
            선지급 관행 거래처 — 이 거래처는 계산서 발행 전에 지급한 확정 이력이 많아, 발행 전 거래도 동급으로 표시합니다.
          </p>
        )}
        {candidates === null ? (
          <div className="py-10 text-center text-slate-500 text-sm">후보 검색 중...</div>
        ) : candidates.length === 0 ? (
          <div className="py-10 text-center text-slate-500 text-sm">금액이 일치하는 거래내역을 찾지 못했습니다.</div>
        ) : (
          <div className="space-y-1.5">
            {candidates.map(c => (
              <button
                key={c.id}
                onClick={() => openConfirm(c)}
                className="w-full text-left px-3 py-2 border border-slate-300 rounded-lg hover:border-slate-400 hover:bg-slate-50 text-sm flex items-center justify-between gap-3"
              >
                <div className="min-w-0">
                  <p className="text-slate-900 truncate flex items-center gap-1.5">
                    <span className="truncate">{c.description}</span>
                    <PreIssueBadge txDate={c.tx_date} issueDate={invoice.issue_date} />
                  </p>
                  <p className="text-xs text-slate-500">
                    {txDT(c.tx_date, c.tx_time)} · {c.account_alias ?? '-'}
                    {c.counterparty_name ? ` · 보낸분/받는분: ${c.counterparty_name}` : ''}
                  </p>
                </div>
                <span className="font-medium text-slate-900 shrink-0 text-right">
                  {won(c.amount_in || c.amount_out)}
                  {c.left != null && c.left < (c.amount_in || c.amount_out) && <span className="block text-xs font-normal text-sky-700">남은 금액 {won(c.left)}</span>}
                  {c.short != null && <span className="block text-xs font-normal text-amber-700">{won(c.short)} 적음 — 단수 차이</span>}
                </span>
              </button>
            ))}
          </div>
        )}

        {spent.length > 0 && (
          <div className="mt-3">
            <p className="text-xs font-bold text-slate-700 mb-1.5">이미 다른 곳에 쓰인 같은 금액 입금 · 출금 — 붙일 수 없습니다</p>
            <div className="space-y-1.5">
              {spent.map(c => (
                <div key={c.id} className="px-3 py-2 border border-slate-200 rounded-lg bg-slate-50 text-sm">
                  <div className="flex items-center justify-between gap-3">
                    <div className="min-w-0">
                      <p className="text-slate-700 truncate">{c.description}</p>
                      <p className="text-xs text-slate-500">{txDT(c.tx_date, c.tx_time)} · {c.account_alias ?? '-'}{c.counterparty_name ? ` · 보낸분/받는분: ${c.counterparty_name}` : ''}</p>
                    </div>
                    <span className="text-slate-700 shrink-0 text-right">{won(c.amount_in || c.amount_out)}<span className="block text-xs">남은 금액 {won(c.left ?? 0)}</span></span>
                  </div>
                  <p className="text-xs text-slate-600 mt-1">쓰인 곳: {c.uses.map(u => u.amount ? `${u.label} ${won(u.amount)}` : u.label).join(' · ') || '-'}</p>
                  {c.orders.filter(o => !o.linked).map(o => (
                    <div key={o.order_id} className="mt-1.5 rounded-md border border-amber-300 bg-amber-50 px-2 py-1.5 text-xs text-amber-900 flex items-center gap-2 flex-wrap">
                      <span>주문 {o.order_no ?? ''} 수금에 이미 쓰였습니다. 같은 거래면 주문과 이 계산서를 연결하세요 — 입금이 계산서로 자동으로 넘어옵니다.</span>
                      {canLinkOrder && o.link_amount > 0
                        ? <button onClick={() => linkOrder(o)} disabled={orderLinking !== null} className={btnCls('primary', 'sm')}>{orderLinking === o.order_id ? '연결 중...' : `주문 ${o.order_no ?? ''}과 연결`}</button>
                        : <span className="text-amber-800">{canLinkOrder ? '계산서에 연결할 금액이 남지 않았습니다.' : '연결은 수금 · 정산 작업 수정 권한자가 합니다 — 수금 담당에게 요청하세요.'}</span>}
                    </div>
                  ))}
                </div>
              ))}
            </div>
          </div>
        )}

        <div className="mt-4 pt-3 border-t border-slate-200">
          <button onClick={() => setManualOpen(v => !v)} className="text-xs text-slate-600 hover:text-slate-900 underline">
            {manualOpen ? '직접 찾기 닫기' : '금액이 일치하는 후보가 없나요? 직접 찾기 (합계 입금, 수수료 차감 등)'}
          </button>
          {manualOpen && (
            <div className="mt-3">
              <div className="flex items-center gap-2 mb-2 flex-wrap">
                <input type="date" value={manualFrom} onChange={e => setManualFrom(e.target.value)}
                  className={fieldBox({ noWidth: true })} />
                <span className="text-slate-500 text-sm">~</span>
                <input type="date" value={manualTo} onChange={e => setManualTo(e.target.value)}
                  className={fieldBox({ noWidth: true })} />
                <input
                  value={manualQuery}
                  onChange={e => setManualQuery(e.target.value)}
                  placeholder="적요·보낸분 검색"
                  className={fieldBox({ noWidth: true, extra: 'flex-1 min-w-[120px]' })}
                />
                <button
                  onClick={handleManualSearch}
                  disabled={manualLoading}
                  className={btnCls('primary', 'md')}
                >
                  {manualLoading ? '검색 중...' : '검색'}
                </button>
              </div>
              {manualResults !== null && (
                manualResults.length === 0 ? (
                  <div className="py-6 text-center text-slate-500 text-sm">조건에 맞는 거래내역이 없습니다.</div>
                ) : (
                  <div className="space-y-1.5">
                    {manualResults.map(c => {
                      const amountKey = invoice.direction === 'sales' ? 'amount_in' as const : 'amount_out' as const
                      const remain = txRemaining(c, amountKey)
                      const full = c.amount_in || c.amount_out
                      return (
                        <button
                          key={c.id}
                          onClick={() => openConfirm(c)}
                          className="w-full text-left px-3 py-2 border border-slate-300 rounded-lg hover:border-slate-400 hover:bg-slate-50 text-sm flex items-center justify-between gap-3"
                        >
                          <div className="min-w-0">
                            <p className="text-slate-900 truncate flex items-center gap-1.5">
                              <span className="truncate">{c.description}</span>
                              <PreIssueBadge txDate={c.tx_date} issueDate={invoice.issue_date} />
                            </p>
                            <p className="text-xs text-slate-500">
                              {txDT(c.tx_date, c.tx_time)} · {c.account_alias ?? '-'}
                              {c.counterparty_name ? ` · 보낸분/받는분: ${c.counterparty_name}` : ''}
                            </p>
                          </div>
                          <span className="font-medium text-slate-900 shrink-0 text-right">
                            {won(full)}
                            {remain < full && (
                              <span className="block text-xs font-normal text-sky-600">잔여 {won(remain)}</span>
                            )}
                          </span>
                        </button>
                      )
                    })}
                  </div>
                )
              )}
            </div>
          )}
        </div>

        <div className="flex justify-end mt-4">
          <button onClick={onClose} className={btnCls('secondary', 'md')}>닫기</button>
        </div>
      </div>
    </div>
  )
}

// ── 합계 매칭 후보 선택 모달 (여러 계산서 → 합계가 일치하는 거래 1건) ──
function SumMatchPickerModal({
  invoiceIds, onClose, onMatched,
}: {
  invoiceIds: string[]
  onClose: () => void
  onMatched: (invoices: TaxInvoice[]) => void
}) {
  const [candidates, setCandidates] = useState<Candidate[] | null>(null)
  const [sumAmount, setSumAmount]   = useState<number | null>(null)
  const [latestIssueDate, setLatestIssueDate] = useState<string | null>(null)
  const [prepayVendor, setPrepayVendor]       = useState(false)
  const [error, setError]           = useState<string | null>(null)
  const [picking, setPicking]       = useState<string | null>(null)

  useEffect(() => {
    let cancelled = false
    fetch('/api/tax-invoices/match-sum', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ invoiceIds }),
    })
      .then(r => r.json())
      .then(d => {
        if (cancelled) return
        if (d.error) { setError(d.error); setCandidates([]); return }
        setSumAmount(d.sumAmount ?? null)
        setLatestIssueDate(d.latestIssueDate ?? null)
        setPrepayVendor(!!d.prepayVendor)
        setCandidates(Array.isArray(d.candidates) ? d.candidates : [])
      })
      .catch(() => { if (!cancelled) { setError('후보 검색에 실패했습니다.'); setCandidates([]) } })
    return () => { cancelled = true }
  }, [invoiceIds])

  const handlePick = async (txId: string) => {
    setPicking(txId)
    const res = await fetch('/api/tax-invoices/match-sum', {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ invoiceIds, transactionId: txId }),
    })
    const json = await res.json()
    setPicking(null)
    if (!res.ok || !json.data) { setError(json.error ?? '매칭에 실패했습니다.'); return }
    onMatched(json.data)
    onClose()
  }

  return (
    <div className="fixed inset-0 bg-slate-900/40 flex items-center justify-center z-50" onClick={onClose}>
      <div className="bg-white rounded-xl shadow-xl p-6 w-full max-w-2xl max-h-[80vh] overflow-y-auto" onClick={e => e.stopPropagation()}>
        <h2 className="text-lg font-bold text-slate-900 mb-1">선택한 계산서 {invoiceIds.length}건 합계로 매칭</h2>
        <p className="text-sm text-slate-600 mb-4">
          {sumAmount != null ? `합계 ${won(sumAmount)}` : '합계 계산 중...'}
        </p>
        <p className="text-xs text-slate-500 mb-3">
          선택한 계산서들의 합계금액과 정확히 일치하는 거래내역을 보여줍니다. 고르면 선택한 계산서 전부가 해당 거래 1건에 연결됩니다.
          발행일(가장 늦은 계산서 기준) 이후 거래가 위로 정렬됩니다.
        </p>
        {prepayVendor && (
          <p className="text-xs text-sky-700 bg-sky-50 border border-sky-200 rounded-lg px-3 py-2 mb-3">
            선지급 관행 거래처 — 계산서 발행 전에 지급한 확정 이력이 많아, 발행 전 거래도 동급으로 표시합니다.
          </p>
        )}
        {error ? (
          <div className="py-10 text-center text-red-500 text-sm">{error}</div>
        ) : candidates === null ? (
          <div className="py-10 text-center text-slate-500 text-sm">후보 검색 중...</div>
        ) : candidates.length === 0 ? (
          <div className="py-10 text-center text-slate-500 text-sm">합계금액이 일치하는 거래내역을 찾지 못했습니다.</div>
        ) : (
          <div className="space-y-1.5">
            {candidates.map(c => (
              <button
                key={c.id}
                onClick={() => handlePick(c.id)}
                disabled={picking !== null}
                className="w-full text-left px-3 py-2 border border-slate-300 rounded-lg hover:border-slate-400 hover:bg-slate-50 text-sm flex items-center justify-between gap-3 disabled:opacity-50"
              >
                <div className="min-w-0">
                  <p className="text-slate-900 truncate flex items-center gap-1.5">
                    <span className="truncate">{c.description}</span>
                    {latestIssueDate && <PreIssueBadge txDate={c.tx_date} issueDate={latestIssueDate} />}
                  </p>
                  <p className="text-xs text-slate-500">
                    {txDT(c.tx_date, c.tx_time)} · {c.account_alias ?? '-'}
                    {c.counterparty_name ? ` · 보낸분/받는분: ${c.counterparty_name}` : ''}
                  </p>
                </div>
                <span className="font-medium text-slate-900 shrink-0">
                  {picking === c.id ? '연결 중...' : won(c.amount_in || c.amount_out)}
                </span>
              </button>
            ))}
          </div>
        )}
        <div className="flex justify-end mt-4">
          <button onClick={onClose} className={btnCls('secondary', 'md')}>닫기</button>
        </div>
      </div>
    </div>
  )
}

// 계산서 내역 화면의 '계산서 목록' 탭 (옛 /tax-invoices/[direction]/[taxType] 화면 본문).
// 구분(매출·매입)·종류(과세·면세) 칩은 이 컴포넌트 안의 상태로 전환한다 — 기간·검색·확인 상태 필터가
// 칩을 바꿔도 유지되도록(2026-09-30 사용자 요청). 서버 페이지의 ?dir=&tax= 는 초기값이며, 전환 시 URL도 맞춘다.
type Dir = 'sales' | 'purchase'
type Tax = 'taxable' | 'exempt'
export interface ListTabProps { direction: Dir; taxType: Tax }
const DIR_CHIPS: { key: Dir; label: string }[] = [{ key: 'sales', label: '매출 (받을 돈)' }, { key: 'purchase', label: '매입 (줄 돈)' }]
const TAX_CHIPS: { key: Tax; label: string }[] = [{ key: 'taxable', label: '과세 · 세금계산서' }, { key: 'exempt', label: '면세 · 계산서' }]

export default function ListTab(props: ListTabProps) {
  return (
    <Suspense fallback={<div className="p-6 text-slate-500 text-sm">로딩 중...</div>}>
      <TaxInvoiceListContent {...props} />
    </Suspense>
  )
}

function TaxInvoiceListContent({ direction: initialDir, taxType: initialTax }: ListTabProps) {
  const unlinkDlg = useReasonDialog()   // 매출 계산서 입금 해제 사유 (1307)
  const searchParams = useSearchParams()
  const router = useRouter()
  const [direction, setDirection] = useState<Dir>(initialDir)
  const [taxType, setTaxType]     = useState<Tax>(initialTax)
  const valid     = (direction === 'sales' || direction === 'purchase') && (taxType === 'taxable' || taxType === 'exempt')

  const [invoices, setInvoices]       = useState<TaxInvoice[]>([])
  // 주문 연결 (2026-11-17) — 매출 계산서가 어느 주문에 연결돼 있는지 · 연결 창 · 미연결 필터
  const [orderLinks, setOrderLinks]   = useState<Record<string, { order_id: string; order_no: string | null; amount: number }[]>>({})
  // 이전 주문분으로 표시한 금액(1316) · 표시 창(사유 + 메모) — 주문에 연결하고 남는 계산서 금액이 신규 ERP 이전 주문분일 때 (2026-12-09)
  const [priorAmt, setPriorAmt] = useState<Record<string, number>>({})
  const priorReasonDlg = useReasonDialog()
  const priorMemoDlg = useAskDialog()
  const markPrior = async (inv: TaxInvoice, left: number) => {
    const reason = await priorReasonDlg.ask('settle', '남는 금액을 이전 주문분으로 표시', `${inv.counterparty_name ?? ''} ${inv.issue_date} 계산서 — 주문에 연결하고 남는 ${left.toLocaleString('ko-KR')}원을 신규 ERP 이전 주문분으로 표시합니다.\n다른 주문의 연결 후보에서 빠지고, 결제 확인 › 입금대장 › 이전 처리분 보기에서 풀 수 있습니다.`)
    if (!reason) return
    const memo = await priorMemoDlg.ask({ title: '어느 주문분인가요?', desc: '나중에 알아볼 수 있게 적어 주세요.', label: '메모', placeholder: '예: 기존 ERP 10월 주문 합산 발행', required: true })
    if (memo === null) return
    const res = await fetch('/api/sales-cycle/invoice-remainder', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ items: [{ invoice_id: inv.id, amount: left }], reason, memo }) })
    const j = await res.json().catch(() => ({}))
    if (!res.ok) { showMsg(j.error ?? '이전 주문분으로 표시하지 못했습니다.'); return }
    showMsg(`남는 ${Number(j.amount ?? left).toLocaleString('ko-KR')}원을 이전 주문분으로 표시했습니다.`)
    load()
  }
  const [canLinkOrder, setCanLinkOrder] = useState(false)
  const [orderLinkFor, setOrderLinkFor] = useState<TaxInvoice | null>(null)
  const [noOrderOnly, setNoOrderOnly] = useState(false)
  // 취소쌍 · 수동 확인 표기 (2026-12-16 — 시안 docs/mockups/계산서내역_취소쌍_표기_시안.html). 근거는 서버가 메모 · 주문 연결 · 수동 확인 칸으로 판단
  const [pairMarks, setPairMarks] = useState<Record<string, PairMark>>({})
  const [manualIds, setManualIds] = useState<Set<string>>(new Set())
  const [memoPaidIds, setMemoPaidIds] = useState<Set<string>>(new Set())   // 상계 메모가 있는데 입금이 붙은 + 계산서(재발행분에 잘못 붙은 메모)
  const [markFilter, setMarkFilter] = useState<'' | 'pair' | 'manual'>('')
  const [accounts, setAccounts]       = useState<{ id: string; name: string }[]>([])
  const [loading, setLoading]         = useState(true)
  const [statusFilter, setStatusFilter] = useState<'all' | 'matched' | 'partial' | 'unmatched'>('all')
  // 기본 조회는 2026년부터 — 2025년은 시작일을 비우거나 넓혀서 조회.
  // 단, 특정 계산서 딥링크(?invoiceId=) 진입 시에는 기간을 비워 과거 계산서도 바로 보이게 한다.
  // ?q= (키워드 관리의 '걸린 계산서', 2026-11-26) — 검색어를 채우고 기간은 전체로 연다
  const [dateFrom, setDateFrom]       = useState(() => searchParams.get('invoiceId') || searchParams.get('q') ? '' : getPeriodRange('당월').from)
  const [dateTo, setDateTo]           = useState(() => searchParams.get('invoiceId') || searchParams.get('q') ? '' : getPeriodRange('당월').to)
  const [search, setSearch]           = useState(() => searchParams.get('q') ?? '')
  const [searchField, setSearchField] = useState<'all' | 'counterparty' | 'item' | 'note' | 'approval' | 'biz' | 'amount' | 'memo'>('all')
  // 계정과목 필터 (2026-11-11 사용자 요청: 목록 필터만) — '' = 전체, 'none' = 미분류, 그 외 = 확정 계정 id.
  // 불러온 행에서 거르므로 합계·선택·일괄 작업도 걸러진 행 기준이 된다.
  const [accountFilter, setAccountFilter] = useState('')
  // 매입처 상세 '계산서 매칭'에서 진입: ?vendorId= 로 그 거래처 계산서만 (기간은 비워 과거 계산서도 보이게)
  const [vendorIdFilter, setVendorIdFilter] = useState<string | null>(() => searchParams.get('vendorId'))
  // 연결된 거래처 표시·직접 연결 (2026-11-12): 계산서의 '거래처' 열은 홈택스 상호(원본)이고, 집계는 vendor_id(연결)를 본다.
  // 418 이후에도 "남음"이 생기면 여기서 사람이 붙인다. 거래처 목록은 이름 표시·선택용.
  const [vendorNames, setVendorNames] = useState<{ id: string; name: string; is_active?: boolean }[]>([])
  const [unlinkedOnly, setUnlinkedOnly] = useState(false)
  const [linkingId, setLinkingId] = useState<string | null>(null)
  // 매출 계산서 거래처 연결 창(2026-12-31) — 미연결 매출 계산서는 줄 안의 선택 칸 대신 이 창으로 붙인다(후보 · 기억하기)
  const [vendorLinkFor, setVendorLinkFor] = useState<TaxInvoice | null>(null)
  // 원본 상세 등에서 특정 계산서로 바로 진입 (?invoiceId=) — 그 건만 표시
  const [focusId, setFocusId]         = useState<string | null>(() => searchParams.get('invoiceId'))
  const [exporting, setExporting]     = useState(false)
  const [matchingInvoice, setMatchingInvoice] = useState<TaxInvoice | null>(null)
  const [selected, setSelected]       = useState<Set<string>>(new Set())
  // 계산서 · 통장 매칭 미리보기 창 (2026-12-14 — 옛 [자동 매칭]을 대신한다. ids = 고른 계산서, null = 조회 기간 전체)
  const [matchPreview, setMatchPreview] = useState<{ ids: string[] | null } | null>(null)
  // 나머지 금액의 계정을 묻는 창(1319) — 매칭 창이 닫혀도 남도록 목록 화면에 둔다
  const [showCancelPairs, setShowCancelPairs] = useState(false)
  const [cancelPairIds, setCancelPairIds] = useState<Set<string>>(new Set())
  // 취소쌍 상대 계산서 (2026-12-04) — 상대가 다른 달 · 다른 과세 탭이면 목록에 안 보여 배지에 날짜 · 금액을 적고, 누르면 그 계산서로 이동
  const [pairOf, setPairOf] = useState<Map<string, { id: string; date: string; amount: number; tax: string | null }>>(new Map())
  const [netting, setNetting] = useState(false)

  // 칩 전환: 구분·종류만 바꾸고 나머지 필터(기간·검색·확인 상태)는 그대로. 특정 계산서 진입(focus)·선택은 해제.
  const switchKind = (d: Dir, t: Tax) => {
    if (d === direction && t === taxType) return
    setDirection(d); setTaxType(t)
    setFocusId(null); setSelected(new Set())
    router.replace(`/tax-invoices?dir=${d}&tax=${t}`, { scroll: false })
  }
  const [sumMatching, setSumMatching] = useState(false)
  const [bulkBusy, setBulkBusy]       = useState(false)
  const [deleting, setDeleting]       = useState(false)
  const [toast, setToast]             = useState<string | null>(null)

  // 짝 계산서로 이동 — 상대가 다른 과세 탭 · 다른 달이어도 (2026-12-04 · 12-16)
  const jumpTo = (pt: { id: string; tax: string | null }) => {
    const t = pt.tax === 'exempt' || pt.tax === 'taxable' ? pt.tax as Tax : taxType
    if (t !== taxType) { setTaxType(t); router.replace(`/tax-invoices?dir=${direction}&tax=${t}`, { scroll: false }) }
    setStatusFilter('all'); setDateFrom(''); setDateTo(''); setMarkFilter(''); setFocusId(pt.id)
  }
  const showMsg = (msg: string) => { setToast(msg); setTimeout(() => setToast(null), 4000) }

  const load = useCallback(async () => {
    if (!valid) return
    setLoading(true)
    const params = new URLSearchParams({ direction, taxType })
    if (statusFilter !== 'all') params.set('paymentStatus', statusFilter)
    if (vendorIdFilter) params.set('vendorId', vendorIdFilter)
    else {
      if (dateFrom) params.set('from', dateFrom)
      if (dateTo)   params.set('to', dateTo)
    }
    const res  = await fetch(`/api/tax-invoices?${params.toString()}`)
    const json = await res.json()
    if (Array.isArray(json.data)) setInvoices(json.data)
    setOrderLinks(json.order_links ?? {})
    setPriorAmt(json.prior ?? {})
    setPairMarks(json.pairs ?? {})
    setManualIds(new Set((json.manual ?? []) as string[]))
    setMemoPaidIds(new Set((json.memo_paid ?? []) as string[]))
    setCanLinkOrder(!!json.can_link_order)
    setLoading(false)
  }, [valid, direction, taxType, statusFilter, dateFrom, dateTo, vendorIdFilter])

  useEffect(() => { load() }, [load])

  // 취소쌍 탐지 — 목록 행 배지·상단 버튼 카운트용 (확정은 모달에서 사용자가)
  const loadCancelPairs = useCallback(async () => {
    if (direction !== 'purchase' && direction !== 'sales') return
    try {
      const res = await fetch(`/api/tax-invoices/cancel-pairs?direction=${direction}`)
      const json = await res.json()
      if (Array.isArray(json.pairs)) {
        const ids = new Set<string>()
        const po = new Map<string, { id: string; date: string; amount: number; tax: string | null }>()
        for (const p of json.pairs) {
          ids.add(p.pos_id); ids.add(p.neg_id)
          po.set(p.pos_id, { id: p.neg_id, date: p.neg_date, amount: Number(p.neg_amount ?? -p.amount), tax: p.neg_tax_type ?? p.tax_type ?? null })
          po.set(p.neg_id, { id: p.pos_id, date: p.pos_date, amount: Number(p.amount), tax: p.tax_type ?? null })
        }
        setCancelPairIds(ids); setPairOf(po)
      }
    } catch { /* 탐지 실패는 조용히 무시 */ }
  }, [direction])
  useEffect(() => { loadCancelPairs() }, [loadCancelPairs])

  useEffect(() => {
    if (direction !== 'purchase' && direction !== 'sales') return
    const type = direction === 'purchase' ? 'expense' : 'income'
    fetch(`/api/accounts?type=${type}`)
      .then(r => r.json())
      .then(d => { if (Array.isArray(d.data)) setAccounts(d.data) })
      .catch(() => {/* ignore */})
  }, [direction])

  useEffect(() => {
    fetch('/api/vendors?all=true').then(r => r.json())
      .then(d => { if (Array.isArray(d.data)) setVendorNames(d.data.map((v: { id: string; name: string; is_active?: boolean }) => ({ id: v.id, name: v.name, is_active: v.is_active }))) })
      .catch(() => {/* ignore */})
  }, [])
  const vendorNameOf = useMemo(() => new Map(vendorNames.map(v => [v.id, v.name])), [vendorNames])
  const vendorOptions = useMemo(() => vendorNames.filter(v => v.is_active !== false).map(v => ({ id: v.id, label: v.name })), [vendorNames])

  // 계산서에 거래처를 직접 연결 — 분개도 서버가 다시 맞춘다(멱등)
  const linkVendor = async (inv: TaxInvoice, vendorId: string) => {
    setLinkingId(null)
    const res = await fetch(`/api/tax-invoices/${inv.id}`, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ vendor_id: vendorId || null }) })
    const json = await res.json().catch(() => ({}))
    if (!res.ok) { showMsg(`거래처 연결 실패: ${json.error ?? '오류'}`); return }
    setInvoices(prev => prev.map(i => i.id === inv.id ? { ...i, vendor_id: vendorId || null } : i))
    showMsg(vendorId ? `거래처 연결: ${vendorNameOf.get(vendorId) ?? ''}` : '거래처 연결 해제')
  }

  const handleExport = useCallback(() => {
    setExporting(true)
    const p = new URLSearchParams({ direction, taxType })
    if (statusFilter !== 'all') p.set('paymentStatus', statusFilter)
    if (dateFrom) p.set('from', dateFrom)
    if (dateTo)   p.set('to', dateTo)
    if (accountFilter) p.set('accountId', accountFilter)   // 'none' = 미분류
    const a = document.createElement('a')
    a.href = `/api/tax-invoices/export?${p}`
    a.click()
    setExporting(false)
  }, [direction, taxType, statusFilter, dateFrom, dateTo, accountFilter])

  // 직접 고른 취소쌍 상계 — 자동 탐지(같은 거래처·90일)에 안 잡힌 조합도
  // 사용자가 원+취소를 선택하면 합계 0원일 때만 상계 확인 버튼이 나타난다.
  const selectedNetZero = useMemo(() => {
    if (selected.size < 2) return false
    const rows = invoices.filter(i => selected.has(i.id))
    if (rows.length !== selected.size) return false
    if (!rows.some(r => (r.total_amount || 0) < 0)) return false
    return rows.reduce((s, r) => s + (r.total_amount || 0), 0) === 0
  }, [invoices, selected])

  if (!valid) {
    return <div className="text-center py-20 text-slate-500 text-sm">잘못된 경로입니다.</div>
  }

  const meta    = DIRECTION_META[direction]
  const taxLbl  = TAX_TYPE_META[taxType]

  const handleToggleStatus = async (inv: TaxInvoice) => {
    const next = inv.payment_status === 'matched' ? 'unmatched' : 'matched'
    const res  = await fetch(`/api/tax-invoices/${inv.id}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ payment_status: next }),
    })
    const json = await res.json()
    if (res.ok && json.data) setInvoices(prev => prev.map(x => x.id === inv.id ? json.data : x))
  }

  // 취소쌍 상계 해제 (2026-12-21) — 원 · 취소 두 장을 함께 푼다. 결제 확인 취소 확정으로 만든 쌍은 서버가 막는다
  const handleUnpair = async (inv: TaxInvoice, pm: PairMark) => {
    const other = pm.partner
    const line = (d: string, a: number) => `${d.slice(0, 10)} ${a.toLocaleString('ko-KR')}원`
    if (!(await confirmDialog(`취소쌍 상계를 해제합니다.\n\n${line(inv.issue_date, inv.total_amount)}${other ? `\n${line(other.date, other.amount)}` : '\n(상대 계산서를 찾지 못해 이 계산서만 풉니다)'}\n\n상계 메모를 지우고 상태를 붙은 입금 기준으로 다시 계산합니다(입금 없으면 미확인). 맞는 짝을 골라 다시 상계할 수 있습니다.`))) return
    const res = await fetch('/api/tax-invoices/unpair', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ids: [inv.id, ...(other ? [other.id] : [])] }) })
    const j = await res.json().catch(() => ({}))
    if (!res.ok) { showMsg(j.error ?? '상계 해제에 실패했습니다.'); return }
    showMsg(`상계를 해제했습니다 (${j.count ?? 0}건).`)
    load(); loadCancelPairs()
  }

  const handleManualNetting = async () => {
    if (netting) return
    const targets = invoices.filter(i => selected.has(i.id) && i.payment_status !== 'matched')
    if (!targets.length) { showMsg('선택한 건이 모두 이미 확인됨 상태입니다.'); return }
    setNetting(true)
    let ok = 0
    for (const inv of targets) {
      const body: Record<string, unknown> = { payment_status: 'matched' }
      if (!inv.payment_memo) body.payment_memo = '취소발행 상계 확인(직접 선택)'
      const res = await fetch(`/api/tax-invoices/${inv.id}`, {
        method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
      })
      if (res.ok) ok++
    }
    setNetting(false)
    setSelected(new Set())
    showMsg(`상계 확인 완료: ${ok}건 (선택 합계 0원)`)
    load()
    loadCancelPairs()
  }

  const handleUnlink = async (inv: TaxInvoice) => {
    let reason = null
    if (inv.direction === 'sales') {
      reason = await unlinkDlg.ask('release', '계산서 입금 연결 전부 해제', '이 계산서에 붙인 입금을 모두 풉니다. 주문에 연결된 계산서면 주문 수금으로 넘어가 있던 금액도 함께 풀립니다.')
      if (!reason) return
    }
    const res  = await fetch(`/api/tax-invoices/${inv.id}/payments`, {
      method: 'DELETE',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ reason }),
    })
    const json = await res.json()
    if (json.data) setInvoices(prev => prev.map(x => x.id === inv.id ? json.data : x))
    if (!res.ok && json.error) showMsg(json.error)
  }

  const toggleSelect = (id: string) => {
    setSelected(prev => {
      const next = new Set(prev)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  }

  const handleDeleteSelected = async () => {
    const ids = Array.from(selected)
    if (ids.length === 0) return
    if (!(await confirmDialog(`선택한 ${ids.length}건을 삭제합니다.\n(잘못 업로드된 계산서 정리 등 — 되돌릴 수 없습니다)\n진행할까요?`))) return
    setDeleting(true)
    const res = await fetch('/api/tax-invoices', {
      method: 'DELETE',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ids }),
    })
    const json = await res.json()
    setDeleting(false)
    if (!res.ok) { showMsg(`삭제 실패: ${json.error ?? '오류'}`); return }
    showMsg(`${json.deleted ?? ids.length}건 삭제됨`)
    setSelected(new Set())
    load()
  }

  const handleAssignAccount = async (row: TaxInvoice, accountId: string) => {
    const res = await fetch(`/api/tax-invoices/${row.id}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ confirmed_account_id: accountId || null }),
    })
    const json = await res.json()
    if (res.ok && json.data) {
      setInvoices(prev => prev.map(x => x.id === row.id ? json.data : x))
    }
  }

  // 매출 일괄분류: 미분류 매출 세금계산서를 상품매출(4001)로 일괄 지정 + 자동 분개
  const handleBulkClassifySales = async () => {
    const unclassified = invoices.filter(i => !i.confirmed_account_id).length
    if (unclassified === 0) { await alertDialog('미분류 매출 세금계산서가 없습니다.'); return }
    if (!(await confirmDialog(`미분류 매출 세금계산서를 모두 '상품매출' 계정으로 분류하고 분개합니다.\n(과세·면세 포함, 현재 화면 외 전체 매출 대상)\n진행할까요?`))) return
    setBulkBusy(true)
    try {
      const res = await fetch('/api/tax-invoices/bulk-classify', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ direction: 'sales', accountId: '4f31d98f-e220-4911-9d7c-fba09ceb818e' }),
      })
      const json = await res.json()
      if (!res.ok) { await alertDialog(`일괄분류 실패: ${json.error ?? '오류'}`); return }
      await alertDialog(`매출 ${json.classified}건 분류·분개 완료 (오류 ${json.errors?.length ?? 0}건)`)
      load()
    } finally {
      setBulkBusy(false)
    }
  }

  // ── 검색 — 항목 선택(전체/거래처명/품목/비고/승인번호/사업자번호/금액/결제메모) ──
  const q = search.trim().toLowerCase()
  const qDigits = q.replace(/[^0-9]/g, '')
  const matchesSearch = (i: TaxInvoice): boolean => {
    const text = (v: string | null | undefined) => (v ?? '').toLowerCase().includes(q)
    switch (searchField) {
      case 'counterparty': return text(i.counterparty_name)
      case 'item':         return text(i.item_name)
      case 'note':         return text(i.note)
      case 'memo':         return text(i.payment_memo)
      case 'approval':     return text(i.approval_number)
      case 'biz':          return qDigits.length >= 2 && (i.counterparty_biz_number ?? '').replace(/[^0-9]/g, '').includes(qDigits)
      case 'amount':       return qDigits.length >= 1 && Math.abs(i.total_amount || 0) === Number(qDigits)
      default:
        return text(i.counterparty_name) || text(i.item_name) || text(i.note)
          || text(i.payment_memo) || text(i.approval_number)
          || (qDigits.length >= 4 && Math.abs(i.total_amount || 0) === Number(qDigits))
    }
  }
  // 주문 미연결 — 상계된 취소쌍은 주문에 연결할 필요가 없으므로 뺀다 (2026-12-16)
  const noOrder = (i: TaxInvoice) => i.total_amount > 0 && !(orderLinks[i.id]?.length) && !pairMarks[i.id]
  const matchesAccount = (i: TaxInvoice): boolean =>
    !accountFilter ? true : accountFilter === 'none' ? !i.confirmed_account_id : i.confirmed_account_id === accountFilter
  const filtered = focusId
    ? invoices.filter(i => i.id === focusId)
    : invoices.filter(i => matchesAccount(i) && (!unlinkedOnly || !i.vendor_id) && (!q || matchesSearch(i))
        && (!noOrderOnly || direction !== 'sales' || noOrder(i))
        && (!markFilter || (markFilter === 'pair' ? !!pairMarks[i.id] : manualIds.has(i.id))))
  const noOrderCount = direction === 'sales' ? invoices.filter(noOrder).length : 0
  const pairCount = invoices.filter(i => pairMarks[i.id]).length
  const manualCount = invoices.filter(i => manualIds.has(i.id)).length
  const unlinkedCount = invoices.filter(i => !i.vendor_id).length

  // 체크박스가 보이는(선택 가능한) 행 = 아직 매칭 안 된 건
  const selectableIds = filtered.filter(i => !i.matched_transaction_id).map(i => i.id)

  // ── 요약 통계 ────────────────────────────────────────────────────
  const totalAmt    = filtered.reduce((s, i) => s + (i.total_amount || 0), 0)
  const matchedList = filtered.filter(i => i.payment_status === 'matched')
  const matchedAmt  = matchedList.reduce((s, i) => s + (i.total_amount || 0), 0)
  const remaining   = totalAmt - matchedAmt

  return (
    <div>
      {unlinkDlg.node}
      {priorReasonDlg.node}
      {priorMemoDlg.node}
      <div className="flex items-center gap-2 flex-wrap mb-3">
        <span className="text-xs text-slate-500">구분</span>
        {DIR_CHIPS.map(d => <button key={d.key} onClick={() => switchKind(d.key, taxType)} className={chipCls(d.key === direction)}>{d.label}</button>)}
        <span className="w-px h-5 bg-slate-200 mx-1" />
        <span className="text-xs text-slate-500">종류</span>
        {TAX_CHIPS.map(t => <button key={t.key} onClick={() => switchKind(direction, t.key)} className={chipCls(t.key === taxType)}>{t.label}</button>)}
        {vendorIdFilter && (
          <span className="inline-flex items-center gap-1 px-3 py-1 rounded-full text-sm bg-indigo-50 text-indigo-700 border border-indigo-200">
            거래처 {invoices[0]?.counterparty_name ?? '지정'} 계산서만 (전체 기간)
            <button onClick={() => setVendorIdFilter(null)} className="text-indigo-400 hover:text-indigo-600" title="거래처 필터 해제">✕</button>
          </span>
        )}
      </div>
      <div className="flex items-start justify-between mb-1 flex-wrap gap-3">
        <div>
          <p className={`text-sm ${meta.color} font-medium`}>{meta.label} · {taxLbl} — {meta.sub}</p>
        </div>
        <div className="flex items-center gap-2 flex-wrap justify-end">
          <button
            onClick={handleExport}
            disabled={exporting || loading || invoices.length === 0}
            className="px-3 py-2 border border-emerald-300 rounded-lg text-sm text-emerald-700 hover:bg-emerald-50 disabled:opacity-40 flex items-center gap-1.5"
          >
            ↓ {exporting ? '다운로드 중...' : '엑셀 다운로드'}
          </button>
          <button
            onClick={() => setMatchPreview({ ids: null })}
            disabled={invoices.length === 0}
            className={btnCls('secondary', 'md')}
            title="조회 기간의 미확인 계산서와 통장 내역의 짝을 미리 보고, 체크한 것만 연결합니다"
          >
            매칭 미리보기
          </button>
          {cancelPairIds.size > 0 && (
            <button
              onClick={() => setShowCancelPairs(true)}
              className="px-3 py-2 border border-amber-300 rounded-lg text-sm text-amber-700 hover:bg-amber-50 flex items-center gap-1.5"
              title="원 계산서와 취소(음수) 계산서가 합계 0으로 남은 쌍을 상계 확인합니다"
            >
              취소쌍 상계 ({cancelPairIds.size / 2})
            </button>
          )}
          {/* 원본 업로드는 파일 업로드 단일 창구에서 (2026-10-12) */}
          <Link
            href="/upload?source=tax_invoices"
            className={btnCls('secondary', 'md')}
          >
            ↑ 파일 업로드 →
          </Link>
        </div>
      </div>

      <div className="mt-3 mb-5 px-3 py-2 bg-slate-50 border border-slate-300 rounded-lg text-xs text-slate-600">
        홈택스 &gt; 조회/발급 &gt; 목록조회 파일은 파일 업로드 화면에서 올립니다. 매출/매입·과세/면세는
        파일에서 자동 판별되고, 승인번호 기준으로 중복 없이 저장되며 사업자번호·상호로 거래처가 자동 등록/매칭됩니다.
      </div>

      {/* 특정 계산서 진입 배지 (원본 상세 → 세금계산서 화면으로) */}
      {focusId && (
        <div className="flex items-center gap-3 mb-4 px-4 py-2.5 bg-sky-50 border border-sky-200 rounded-lg text-sm text-sky-800">
          <span>
            연결된 계산서 1건만 표시하고 있습니다.
            {filtered.length === 0 && !loading && ' — 현재 필터(기간·확인 상태)에서는 보이지 않습니다. 전체 보기를 눌러주세요.'}
          </span>
          <button
            onClick={() => { setFocusId(null); setStatusFilter('all'); setDateFrom(''); setDateTo('') }}
            className="ml-auto px-2.5 py-1 border border-sky-300 rounded-md text-xs text-sky-700 hover:bg-sky-100 whitespace-nowrap"
          >
            전체 보기
          </button>
        </div>
      )}

      {/* 요약 카드 */}
      <div className="flex gap-3 flex-wrap mb-5">
        <div className={kpiCls(false, false, 'flex-1 min-w-[160px]')}>
          <p className={kpiLabelCls}>발행 합계</p>
          <p className="text-xl font-extrabold tabular-nums text-slate-900">{won(totalAmt)}</p>
          <p className={kpiLabelCls}>{filtered.length}건</p>
        </div>
        <div className={kpiCls(false, false, 'flex-1 min-w-[160px]')}>
          <p className={kpiLabelCls}>{direction === 'sales' ? '입금 확인' : '출금 확인'}</p>
          <p className="text-xl font-extrabold tabular-nums text-green-600">{won(matchedAmt)}</p>
          <p className={kpiLabelCls}>{matchedList.length}건</p>
        </div>
        <div className={kpiCls(false, false, 'flex-1 min-w-[160px]')}>
          <p className={kpiLabelCls}>{direction === 'sales' ? '미수 잔액' : '미지급 잔액'}</p>
          <p className={`text-xl font-extrabold tabular-nums ${remaining > 0 ? 'text-red-600' : 'text-slate-500'}`}>{won(remaining)}</p>
          <p className={kpiLabelCls}>{filtered.length - matchedList.length}건</p>
        </div>
      </div>

      {/* 기간 빠른 선택 */}
      <PeriodPresets from={dateFrom} to={dateTo} onChange={(f, t) => { setDateFrom(f); setDateTo(t) }} className="mb-2" />

      {/* 필터: 기간 · 검색 · 확인 상태 */}
      <div className="flex items-center gap-2 mb-4 flex-wrap">
        <input type="date" value={dateFrom} onChange={e => setDateFrom(e.target.value)}
          className={fieldBox({ noWidth: true })} />
        <span className="text-slate-500 text-sm">~</span>
        <input type="date" value={dateTo} onChange={e => setDateTo(e.target.value)}
          className={fieldBox({ noWidth: true })} />
        <div className="flex items-center">
          <select value={searchField} onChange={e => setSearchField(e.target.value as typeof searchField)}
            className="border border-slate-400 rounded-l-lg border-r-0 px-2 py-1.5 text-sm bg-slate-50 text-slate-700 focus:outline-none">
            <option value="all">전체 항목</option>
            <option value="counterparty">거래처명</option>
            <option value="item">품목</option>
            <option value="note">비고</option>
            <option value="approval">승인번호</option>
            <option value="biz">사업자번호</option>
            <option value="amount">금액(정확 일치)</option>
            <option value="memo">결제메모</option>
          </select>
          <input
            value={search}
            onChange={e => setSearch(e.target.value)}
            placeholder={searchField === 'amount' ? '예: 364000' : '검색어 입력'}
            className="border border-slate-400 rounded-r-lg px-3 py-1.5 text-sm w-44 focus:outline-none focus:ring-2 focus:ring-slate-900"
          />
        </div>
        {/* 계정과목 필터 — 확정 계정 기준, 미분류 선택 가능 (검색형) */}
        <SearchableSelect
          value={accountFilter}
          onChange={setAccountFilter}
          options={[{ id: 'none', label: '(미분류만)' }, ...accounts.map(a => ({ id: a.id, label: a.name }))]}
          emptyLabel="계정과목: 전체"
          className={`border rounded-lg px-3 py-1.5 text-sm bg-white min-w-[9rem] focus:outline-none focus:ring-2 focus:ring-slate-900 ${
            accountFilter ? 'border-slate-900 text-slate-900 font-medium' : 'border-slate-400 text-slate-700'}`}
        />
        {direction === 'sales' && (
          <button onClick={handleBulkClassifySales} disabled={bulkBusy}
            className="px-3 py-1.5 text-sm border border-blue-300 text-blue-700 rounded-lg hover:bg-blue-50 disabled:opacity-50 whitespace-nowrap"
            title="미분류 매출 세금계산서를 매출 계정으로 일괄 분류하고 분개합니다">
            {bulkBusy ? '처리 중…' : '매출 일괄분류'}
          </button>
        )}
        <div className="flex gap-1">
          {[
            { key: 'all', label: '전체' },
            { key: 'matched', label: '확인됨' },
            { key: 'partial', label: '부분 확인' },
            { key: 'unmatched', label: '미확인' },
          ].map(tab => (
            <button
              key={tab.key}
              onClick={() => setStatusFilter(tab.key as typeof statusFilter)}
              className={`px-3 py-1.5 rounded-lg text-sm font-medium transition-colors ${
                statusFilter === tab.key ? 'bg-slate-900 text-white' : 'bg-slate-100 text-slate-700 hover:bg-slate-200'
              }`}
            >
              {tab.label}
            </button>
          ))}
          <button onClick={() => setUnlinkedOnly(v => !v)}
            title="거래처 마스터에 연결되지 않은 계산서 — 집계·허브·미지급에서 빠진다"
            className={`px-3 py-1.5 rounded-lg text-sm font-medium transition-colors ${
              unlinkedOnly ? 'bg-orange-600 text-white' : unlinkedCount ? 'bg-orange-50 text-orange-700 hover:bg-orange-100' : 'bg-slate-100 text-slate-500'}`}>
            거래처 미연결 {unlinkedCount}
          </button>
          {/* 주문 미연결 (2026-11-17) — 주문이 하나도 연결되지 않은 매출 계산서. 매출 탭만 */}
          {direction === 'sales' && (
            <button onClick={() => setNoOrderOnly(v => !v)}
              title="주문이 하나도 연결되지 않은 매출 계산서 — 계산서에 입금을 붙여도 주문 미수가 줄지 않는다"
              className={`px-3 py-1.5 rounded-lg text-sm font-medium transition-colors ${
                noOrderOnly ? 'bg-indigo-600 text-white' : noOrderCount ? 'bg-indigo-50 text-indigo-700 hover:bg-indigo-100' : 'bg-slate-100 text-slate-500'}`}>
              주문 미연결 {noOrderCount}
            </button>
          )}
          {pairCount > 0 && (
            <button onClick={() => setMarkFilter(v => v === 'pair' ? '' : 'pair')}
              title="취소쌍으로 상계 처리한 계산서(원 계산서 + 취소 계산서)"
              className={`px-3 py-1.5 rounded-lg text-sm font-medium transition-colors ${markFilter === 'pair' ? 'bg-violet-600 text-white' : 'bg-violet-50 text-violet-700 hover:bg-violet-100'}`}>
              취소쌍 {pairCount}
            </button>
          )}
          {manualCount > 0 && (
            <button onClick={() => setMarkFilter(v => v === 'manual' ? '' : 'manual')}
              title="입금 연결도 상계 기록도 없이 사람이 배지를 눌러 확인한 계산서 — 잘못 누른 것인지 확인하세요"
              className={`px-3 py-1.5 rounded-lg text-sm font-medium transition-colors ${markFilter === 'manual' ? 'bg-emerald-700 text-white' : 'bg-emerald-50 text-emerald-800 hover:bg-emerald-100'}`}>
              수동 확인 {manualCount}
            </button>
          )}
        </div>
        {selected.size > 0 && (
          <button
            onClick={() => setMatchPreview({ ids: Array.from(selected) })}
            className="px-3 py-1.5 rounded-lg text-sm font-medium bg-slate-800 text-white hover:bg-slate-700 disabled:opacity-50"
          >
            선택 {selected.size}건 매칭 미리보기
          </button>
        )}
        {selected.size >= 2 && (
          <button
            onClick={() => setSumMatching(true)}
            className="px-3 py-1.5 rounded-lg text-sm font-medium bg-amber-600 text-white hover:bg-amber-700"
          >
            선택 {selected.size}건 합계로 매칭
          </button>
        )}
        {selected.size >= 2 && selectedNetZero && (
          <button
            onClick={handleManualNetting}
            disabled={netting}
            className="px-3 py-1.5 rounded-lg text-sm font-medium bg-amber-100 text-amber-800 border border-amber-300 hover:bg-amber-200 disabled:opacity-50"
            title="선택한 계산서 합계가 0원 — 거래 연결 없이 상계로 확인 처리합니다"
          >
            {netting ? '처리 중...' : `선택 ${selected.size}건 상계 확인 (합계 0원)`}
          </button>
        )}
        {selectableIds.length > 0 && (
          <button onClick={() => setSelected(new Set(selectableIds))}
            className={btnCls('secondary', 'sm')}>
            전체 선택 ({selectableIds.length})
          </button>
        )}
        {selected.size > 0 && (
          <button onClick={handleDeleteSelected} disabled={deleting}
            className={btnCls('danger', 'md')}>
            {deleting ? '삭제 중…' : `선택 ${selected.size}건 삭제`}
          </button>
        )}
        {selected.size > 0 && (
          <button onClick={() => setSelected(new Set())} className="text-xs text-slate-500 hover:text-slate-700">
            선택 해제
          </button>
        )}
      </div>

      {loading ? (
        <div className="text-center py-20 text-slate-500">로딩 중...</div>
      ) : invoices.length === 0 ? (
        <div className="text-center py-20 text-slate-500 text-sm">등록된 세금계산서가 없습니다. 홈택스 파일을 업로드해주세요.</div>
      ) : filtered.length === 0 ? (
        <div className="text-center py-20 text-slate-500 text-sm">검색 결과가 없습니다.</div>
      ) : (
        <div className="bg-white border border-slate-300 rounded-xl overflow-x-auto">
          <table className="w-full text-sm">
            <thead>
              <tr className="text-left text-xs text-slate-500 border-b border-slate-300">
                <th className="py-2.5 px-3 font-medium w-8">
                  <input
                    type="checkbox"
                    className="cursor-pointer"
                    checked={selectableIds.length > 0 && selectableIds.every(id => selected.has(id))}
                    ref={el => { if (el) el.indeterminate = selected.size > 0 && !selectableIds.every(id => selected.has(id)) }}
                    onChange={() => {
                      const all = selectableIds.length > 0 && selectableIds.every(id => selected.has(id))
                      setSelected(all ? new Set() : new Set(selectableIds))
                    }}
                    title="전체 선택/해제"
                  />
                </th>
                <th className="py-2.5 px-3 font-medium whitespace-nowrap">작성일자</th>
                <th className="py-2.5 px-3 font-medium">거래처</th>
                <th className="py-2.5 px-3 font-medium">품목</th>
                <th className="py-2.5 px-3 font-medium text-right whitespace-nowrap">공급가액</th>
                <th className="py-2.5 px-3 font-medium text-right whitespace-nowrap">세액</th>
                <th className="py-2.5 px-3 font-medium text-right whitespace-nowrap">합계금액</th>
                <th className="py-2.5 px-3 font-medium">계정과목</th>
                <th className="py-2.5 px-3 font-medium whitespace-nowrap">{direction === 'sales' ? '입금 확인' : '출금 확인'}</th>
                <th className="py-2.5 px-3 font-medium whitespace-nowrap">매칭된 거래</th>
                {direction === 'sales' && <th className="py-2.5 px-3 font-medium whitespace-nowrap">주문</th>}
              </tr>
            </thead>
            <tbody>
              {filtered.map(inv => (
                <tr key={inv.id} className="border-b border-slate-200 hover:bg-slate-50 align-middle">
                  <td className="py-2.5 px-3">
                    {!inv.matched_transaction_id && (
                      <input
                        type="checkbox"
                        checked={selected.has(inv.id)}
                        onChange={() => toggleSelect(inv.id)}
                        className="cursor-pointer"
                      />
                    )}
                  </td>
                  <td className="py-2.5 px-3 whitespace-nowrap text-slate-700">{inv.issue_date}</td>
                  <td className="py-2.5 px-3 min-w-0">
                    <p className="text-slate-900 truncate max-w-[280px]">{inv.counterparty_name ?? '-'}</p>
                    <p className="text-xs text-slate-500">{inv.counterparty_biz_number ?? ''}</p>
                    {/* 연결된 거래처(마스터) — 상호와 별개. 비어 있으면 집계에서 빠지므로 여기서 바로 붙인다 */}
                    {linkingId === inv.id ? (
                      <div className="mt-0.5" onClick={e => e.stopPropagation()}>
                        <SearchableSelect value={inv.vendor_id ?? ''} onChange={id => linkVendor(inv, id)} options={vendorOptions}
                          emptyLabel="(연결 안 함)" className="text-xs border border-orange-300 rounded px-1.5 py-0.5 bg-white min-w-[160px]" />
                        <button onClick={() => setLinkingId(null)} className="ml-1 text-xs text-slate-500 hover:underline">취소</button>
                      </div>
                    ) : inv.vendor_id ? (
                      <button onClick={e => { e.stopPropagation(); setLinkingId(inv.id) }} title="연결된 거래처 — 클릭해 바꾸기"
                        className="text-xs text-blue-700 hover:underline truncate max-w-[280px] block text-left">
                        연결: {vendorNameOf.get(inv.vendor_id) ?? '(알 수 없는 거래처)'}
                      </button>
                    ) : (
                      <button onClick={e => { e.stopPropagation(); if (direction === 'sales') setVendorLinkFor(inv); else setLinkingId(inv.id) }} title="거래처 마스터에 연결되지 않음 — 클릭해 연결"
                        className="mt-0.5 px-1.5 py-0.5 rounded text-xs font-medium bg-orange-100 text-orange-700 hover:bg-orange-200">
                        거래처 미연결 — 연결하기
                      </button>
                    )}
                  </td>
                  <td className="py-2.5 px-3 text-slate-600 max-w-[360px] truncate">{inv.item_name ?? '-'}</td>
                  {/* 음수(취소 · 수정) 계산서는 빨간색 (2026-12-04) */}
                  <td className={`py-2.5 px-3 text-right whitespace-nowrap ${(inv.supply_amount ?? 0) < 0 ? 'text-red-700' : 'text-slate-700'}`}>{won(inv.supply_amount)}</td>
                  <td className={`py-2.5 px-3 text-right whitespace-nowrap ${(inv.tax_amount ?? 0) < 0 ? 'text-red-700' : 'text-slate-700'}`}>{won(inv.tax_amount)}</td>
                  <td className={`py-2.5 px-3 text-right font-medium whitespace-nowrap ${(inv.total_amount ?? 0) < 0 ? 'text-red-700' : 'text-slate-900'}`}>{won(inv.total_amount)}</td>
                  <td className="px-3 py-2">
                    <SearchableSelect
                      value={inv.confirmed_account_id ?? ''}
                      onChange={id => handleAssignAccount(inv, id)}
                      options={accounts.map(a => ({ id: a.id, label: a.name }))}
                      emptyLabel="(미분류)"
                      className={`min-w-[100px] text-xs border rounded px-1.5 py-1 focus:outline-none focus:ring-1 focus:ring-slate-900 ${
                        inv.confirmed_account_id
                          ? 'border-slate-300 bg-white text-slate-800'
                          : 'border-dashed border-slate-400 bg-slate-50 text-slate-500'
                      }`}
                    />
                    {inv.confirmed_account_id && typeof inv.classified_by === 'string' && inv.classified_by.startsWith('auto:') && (
                      <span className="ml-1 text-xs px-1 py-0.5 rounded bg-amber-50 text-amber-700 border border-amber-200 align-middle"
                        title={`업로드 때 자동 분류 (${inv.classified_by === 'auto:history' ? '거래처 확정 이력' : inv.classified_by === 'auto:default' ? '거래처 기본계정' : '품목 키워드'}) — 검토 후 틀리면 바꾸세요`}>자동</span>
                    )}
                  </td>
                  <td className="py-2.5 px-3">
                    {inv.payment_status === 'matched' && pairMarks[inv.id] ? (() => {
                      const pm = pairMarks[inv.id]
                      return (
                        <span className="inline-flex flex-wrap items-center gap-1">
                          <span className="px-2 py-1 rounded-full text-xs font-semibold bg-violet-100 text-violet-800 cursor-help"
                            title={`취소쌍 상계 — ${PAIR_VIA_LABEL[pm.via]}. 원 계산서와 취소 계산서의 합이 0원이라 주고받을 돈이 없습니다.`}>상계 · 취소쌍</span>
                          {pm.via === 'order'
                            ? <span className="text-xs text-slate-500 cursor-help" title="결제 확인의 취소 확정으로 주문에 연결된 쌍이라 여기서 풀 수 없습니다. ERP 담당에게 요청해 주세요.">해제 불가</span>
                            : <button onClick={() => handleUnpair(inv, pm)} className="text-xs text-slate-600 underline hover:text-red-700" title="두 계산서의 상계를 함께 풉니다 — 상계 메모를 지우고 상태를 입금 기준으로 다시 계산합니다">상계 해제</button>}
                          {pm.paid_original && (
                            <span className="px-1.5 py-0.5 rounded bg-amber-100 text-amber-800 text-xs cursor-help"
                              title="취소된 원 계산서에 입금이 붙어 있습니다 — 그 입금이 재발행 계산서 대금이면 이 계산서에서 풀고 재발행 계산서에 붙이세요.">원 계산서에 입금 있음</span>
                          )}
                          {pm.partner && (
                            <button onClick={() => jumpTo(pm.partner!)} className="text-xs text-slate-700 underline whitespace-nowrap" title="짝이 되는 계산서로 이동합니다">
                              {pm.partner.amount < 0 ? '상대' : '원 계산서'} {pm.partner.date.slice(5, 10)} <span className={pm.partner.amount < 0 ? 'text-red-700' : ''}>{won(pm.partner.amount)}</span>
                            </button>
                          )}
                        </span>
                      )
                    })() : (
                    <button
                      onClick={() => handleToggleStatus(inv)}
                      className={`px-2 py-1 rounded-full text-xs font-medium transition-colors ${
                        inv.payment_status === 'matched' && manualIds.has(inv.id)
                          ? 'bg-white border border-dashed border-green-600 text-green-700 hover:bg-green-50'
                          : inv.payment_status === 'matched'
                          ? 'bg-green-100 text-green-700 hover:bg-green-200'
                          : inv.payment_status === 'partial'
                            ? 'bg-amber-100 text-amber-800 hover:bg-amber-200'
                            : 'bg-slate-100 text-slate-600 hover:bg-slate-200'
                      }`}
                      title={inv.payment_status === 'matched' && manualIds.has(inv.id)
                        ? '입금 연결 없이 사람이 수동으로 확인한 계산서입니다(상계 기록도 없음). 잘못 누른 것이면 눌러서 미확인으로 되돌리세요.'
                        : inv.payment_status === 'partial'
                        ? '입금이 일부만 붙어 있습니다. 클릭하면 수동으로 확인됨 처리합니다(입금을 더 붙여도 유지).'
                        : '클릭하여 수동으로 확인/미확인 전환 — 수동으로 확인한 계산서는 입금을 붙이거나 풀어도 확인됨이 유지됩니다'}
                    >
                      {inv.payment_status === 'matched' ? (manualIds.has(inv.id) ? '확인됨(수동)' : '✓ 확인됨') : inv.payment_status === 'partial' ? '부분 확인' : '미확인'}
                    </button>
                    )}
                    {memoPaidIds.has(inv.id) && (
                      <span className="ml-1 px-1.5 py-0.5 rounded bg-amber-100 text-amber-800 text-xs cursor-help"
                        title={`메모에 '${inv.payment_memo ?? ''}'가 있지만 입금이 붙어 있습니다 — 취소된 계산서가 아니라 재발행분일 가능성이 큽니다. 메모를 지우거나 고쳐 주세요(상계 · 취소쌍으로 보지 않습니다).`}>상계 메모 확인</span>
                    )}
                    {inv.payment_status !== 'matched' && cancelPairIds.has(inv.id) && (() => {
                      const pt = pairOf.get(inv.id)
                      return (
                        <span className="inline-flex flex-wrap items-center gap-1 ml-1">
                          <button
                            onClick={() => setShowCancelPairs(true)}
                            className="px-1.5 py-0.5 rounded bg-amber-100 text-amber-700 text-xs hover:bg-amber-200"
                            title="취소발행 상계 대상 — 클릭하면 취소쌍 목록을 엽니다"
                          >
                            취소쌍
                          </button>
                          {pt && (
                            <button
                              onClick={() => jumpTo(pt)}
                              className="text-xs text-slate-700 underline whitespace-nowrap"
                              title="짝이 되는 계산서로 이동합니다(다른 달 · 다른 과세 탭이면 목록에 안 보일 수 있음)"
                            >
                              상대 {pt.date.slice(5, 10)} <span className={pt.amount < 0 ? 'text-red-700' : ''}>{won(pt.amount)}</span>
                            </button>
                          )}
                        </span>
                      )
                    })()}
                  </td>
                  <td className="py-2.5 px-3 whitespace-nowrap">
                    {inv.matched_transaction_id ? (
                      <div>
                        <p className="text-xs text-slate-800">{formatMatchedAccount(inv)}</p>
                        <div className="flex items-center gap-1.5 mt-0.5">
                          <button onClick={() => setMatchingInvoice(inv)} className="text-xs text-slate-600 hover:text-slate-900 underline">변경</button>
                          <button onClick={() => handleUnlink(inv)} className="text-xs text-slate-500 hover:text-red-600 underline">해제</button>
                        </div>
                      </div>
                    ) : (
                      <button onClick={() => setMatchingInvoice(inv)} className="text-xs text-slate-700 hover:text-slate-900 underline">매칭하기</button>
                    )}
                  </td>
                  {/* 주문 연결 — 매출 탭만. 연결된 주문번호 · 금액, 남은 금액이 있으면 '주문 연결' (수금 · 정산 작업 수정 권한자) */}
                  {direction === 'sales' && (() => {
                    const ls = orderLinks[inv.id] ?? []
                    const linked = ls.reduce((s, l) => s + l.amount, 0)
                    const prior = priorAmt[inv.id] ?? 0
                    const left = inv.total_amount - linked - prior
                    return (
                      <td className="py-2.5 px-3 text-xs whitespace-nowrap">
                        {inv.total_amount <= 0 ? <span className="text-slate-400">—</span> : (<>
                          {ls.length === 0 ? (pairMarks[inv.id] ? <span className="text-slate-600" title="상계된 취소쌍 — 주고받을 돈이 없어 주문에 연결하지 않아도 됩니다">취소쌍 — 주문 연결 불필요</span> : <span className="text-amber-700">주문 미연결</span>) : ls.map(l => (
                            <div key={l.order_id}>
                              <Link href={`/orders/${l.order_id}`} className="text-slate-900 hover:underline tabular-nums">{l.order_no ?? '-'}</Link>
                              <span className="text-slate-600 tabular-nums"> {l.amount.toLocaleString('ko-KR')}</span>
                            </div>
                          ))}
                          {prior > 0 && <div className="text-xs text-slate-600 tabular-nums" title="신규 ERP 이전 주문분으로 표시한 금액 — 결제 확인 › 입금대장 › 이전 처리분 보기에서 풀 수 있습니다">이전 주문분 {prior.toLocaleString('ko-KR')}</div>}
                          {ls.length > 0 && (left > 0
                            ? <div className="text-xs text-amber-700 tabular-nums">{left.toLocaleString('ko-KR')} 남음</div>
                            : <div className="text-xs text-slate-500">{prior > 0 ? '남는 금액 없음' : `전액 연결${ls.length > 1 ? ` · 주문 ${ls.length}건` : ''}`}</div>)}
                          {canLinkOrder && ls.length > 0 && left > 0 && prior === 0 && (
                            <button onClick={() => markPrior(inv, left)}
                              title="주문에 연결하고 남는 금액이 신규 ERP에 없는 이전 주문분일 때 — 다른 주문의 연결 후보에서 빠집니다"
                              className="mt-0.5 mr-1 px-2 py-0.5 rounded border border-slate-400 bg-white text-slate-800 text-xs font-semibold hover:bg-slate-50">
                              이전 주문분
                            </button>
                          )}
                          {canLinkOrder && left > 0 && (
                            <button onClick={() => setOrderLinkFor(inv)} disabled={!inv.vendor_id}
                              title={inv.vendor_id ? '이 계산서를 주문과 연결합니다 (결제 확인 › 계산서 확인과 같은 창)' : '거래처가 연결되지 않은 계산서입니다. 거래처를 먼저 연결하세요.'}
                              className="mt-0.5 px-2 py-0.5 rounded border border-indigo-200 bg-indigo-50 text-indigo-700 text-xs font-semibold hover:bg-indigo-100 disabled:opacity-40">
                              주문 연결
                            </button>
                          )}
                        </>)}
                      </td>
                    )
                  })()}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {vendorLinkFor && (
        <VendorLinkDialog invoice={vendorLinkFor} onClose={() => setVendorLinkFor(null)}
          onLinked={r => {
            setVendorLinkFor(null)
            const ids = new Set(r.linked_ids)
            setInvoices(prev => prev.map(i => ids.has(i.id) ? { ...i, vendor_id: r.vendor.id } : i))
            // 방금 사업자번호 · 다른 이름이 저장된 거래처가 목록에 없을 수 있다(이름 표시용) — 한 번 채워 둔다
            setVendorNames(prev => prev.some(v => v.id === r.vendor.id) ? prev : [...prev, { id: r.vendor.id, name: r.vendor.name }])
            showMsg(`계산서 ${r.linked}건을 ${r.vendor.name}에 연결했습니다${r.remembered ? (r.remember === 'biz' ? ` — 사업자번호 ${r.remembered} 저장` : ` — 다른 이름 '${r.remembered}' 저장`) : ''}${r.post_failed ? ` · 분개 다시 맞추기 실패 ${r.post_failed}건` : ''}`)
          }} />
      )}
      {orderLinkFor && orderLinkFor.vendor_id && (
        <InvoiceLinkModal vendorId={orderLinkFor.vendor_id} vendorName={orderLinkFor.counterparty_name ?? ''} focusInvoiceId={orderLinkFor.id}
          onClose={() => { setOrderLinkFor(null); load() }} onApplied={() => {}} />
      )}

      {matchingInvoice && (
        <MatchPickerModal
          invoice={matchingInvoice}
          canLinkOrder={canLinkOrder}
          onNotice={showMsg}
          onOtherChanged={load}
          onClose={() => setMatchingInvoice(null)}
          onMatched={inv => {
            setInvoices(prev => prev.map(x => x.id === inv.id ? inv : x))
            setSelected(prev => { const next = new Set(prev); next.delete(inv.id); return next })
            showMsg('거래내역과 매칭되었습니다.')
          }}
        />
      )}

      {sumMatching && (
        <SumMatchPickerModal
          invoiceIds={Array.from(selected)}
          onClose={() => setSumMatching(false)}
          onMatched={updated => {
            const byId = new Map(updated.map(u => [u.id, u]))
            setInvoices(prev => prev.map(x => byId.get(x.id) ?? x))
            setSelected(new Set())
            showMsg(`${updated.length}건의 계산서가 하나의 거래내역에 매칭되었습니다.`)
          }}
        />
      )}

      {showCancelPairs && (
        <CancelPairsModal
          direction={direction}
          onClose={() => setShowCancelPairs(false)}
          onApplied={confirmed => {
            setShowCancelPairs(false)
            showMsg(`취소쌍 ${confirmed}쌍(${confirmed * 2}건)을 상계 확인 처리했습니다.`)
            load()
            loadCancelPairs()
          }}
        />
      )}


      {matchPreview && (
        <BankMatchPreview
          direction={direction} taxType={taxType}
          from={dateFrom || null} to={dateTo || null}
          invoiceIds={matchPreview.ids}
          onClose={() => setMatchPreview(null)}
          onApplied={() => { setSelected(new Set()); load() }}
        />
      )}

      {toast && (
        <div className="fixed bottom-6 right-6 bg-slate-900 text-white text-sm px-4 py-2.5 rounded-lg shadow-lg z-50 max-w-md">
          {toast}
        </div>
      )}
    </div>
  )
}
