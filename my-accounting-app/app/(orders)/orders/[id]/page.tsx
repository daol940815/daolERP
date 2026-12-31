'use client'

import { useCanEdit } from '@/components/permissions/perm-context'
import { useCallback, useEffect, useMemo, useState } from 'react'
import PayRecordLogs from '@/components/payments/PayRecordLogs'
import { useParams } from 'next/navigation'
import Link from 'next/link'
import { useRouter } from 'next/navigation'
import PurchaseSection from './purchase-section'
import ContactChip from './contact-chip'
import { hasShip, needsShip, shipText } from '@/lib/ship-address'
import RosterCard, { useRoster, type RosterLine } from '../roster-card'
import ReplyCard, { type ReplyData } from './reply-card'
import ProjectCell, { type OrderProject } from './project-cell'
import { Modal } from '@/components/ui/modal'
import PayRecords, { type PayRecordsData } from './pay-records'
import InvoiceLinkModal from '@/app/(dashboard)/sales-cycle/invoice-link-modal'
import { PAY_METHOD_TAG_LABEL, PAY_STAGE_LABEL, showMethodTag, type PayState } from '@/lib/pay-state'
import ReasonPicker from '@/components/ui/ReasonPicker'
import { ORDER_CANCEL_REASONS, composeReason } from '@/lib/cancel-reasons'
import { ORDERS_LIST_URL_KEY } from '@/lib/order-search-fields'
import { useReasonDialog } from '@/components/payments/ReasonDialog'
import { STOCK_ROLE_LABEL, marginCostOf, stockCostPending } from '@/lib/stock-cost'
import { isStockDocNo } from '@/lib/stock-doc-no'

import { btnCls, fieldBox } from '@/components/ui/kit'
import { alertDialog } from '@/components/ui/confirm-dialog'
// 주문 상세 (2단계) — 업로드·직접입력 공통 조회.
// direct 주문 (2026-08-25 취소·재등록 확정): 당일(본인)·관리자는 직접 수정(변경 로그),
// 익일 이후는 취소·재등록. 삭제는 취소 처리로 통일 — 승인 절차 없음, 이력 보존.

interface Item {
  id: string; line_no: number; is_canceled: boolean; is_prepayment: boolean; is_vip?: boolean
  parent_line_no: number | null
  item_code: string | null; item_name: string | null; order_kind: string | null
  purchase_vendor_name: string | null; sale_price: number; quantity: number
  shipping_fee: number; discount_amount: number; discount_mode?: string | null; discount_unit?: number | null; line_total: number
  purchase_price: number; purchase_shipping: number; purchase_total: number
  purchase_discount?: number | null; purchase_discount_mode?: string | null; purchase_discount_unit?: number | null   // 708
  order_season?: string | null                                                                                     // 708 주문시기
  channel: string | null; memo: string | null
  is_cost?: boolean   // 비용 품목 (품목 마스터 체크) — 배송지 판정 제외
  stock_role?: 'in' | 'out' | null   // 재고 칸 (1400)
  stock_cost?: number | null         // 재고 원가 (1400, 선입선출 · 저장 시 고정)
  line_key?: string | null           // 품목 줄 번호 (712) — 배송명단이 붙는 키
  product_id?: string | null
}
interface ChangeRequest {
  id: string; request_type: string; reason: string; status: string
  decision_memo: string | null; created_at: string; decided_at: string | null
}
interface EditLog {
  id: string; employee_name: string | null; field_label: string
  before_text: string | null; after_text: string | null; created_at: string
}
// 결제 내역 (2026-11-04 — 표기 전용, 회계 화면 링크 없음)
interface PaymentMatch {
  id: string; source_type: 'bank' | 'card' | 'cash' | 'prepay'; amount: number; paid_date: string; record_id?: string | null; from_invoice?: boolean
  matched_by: string; memo: string | null
  source: { label: string; total: number } | null
}
interface PaymentInvoice {
  id: string; amount: number; issue_date: string
  invoice_total: number | null; paid_sum: number; paid_last_date: string | null
}
interface Payments { matches: PaymentMatch[]; invoices: PaymentInvoice[] }
// 선결제 사용 (514, 2026-11-05) — 주문처 잔액 · 사용 가능 여부
const PERSONAL = '__personal'   // 선결제 사용 창 — 고객 개인 잔액을 고른 표시(1320)
interface PrepayInfo { balance: number; deposit: number; deduction: number; can_use: boolean; personal?: { contact_id: string; label: string; balance: number } | null; owner_label?: string | null }
// 표준 미수(회계 트랙 v_erp_order_receivable — 수금 매칭 반영). 뷰 미적용이면 null → 원본값 폴백
interface Receivable { net_sales: number; billable?: number; prepay?: number; collected: number; outstanding: number; collect_status: string }

const won = (n: number) => (n ?? 0).toLocaleString('ko-KR')
const STATUS_KO: Record<string, string> = {
  collected: '수금완료', outstanding: '미수금', in_progress: '수금진행중',
}
const REQ_STATUS: Record<string, { label: string; cls: string }> = {
  pending:   { label: '승인 대기', cls: 'bg-amber-100 text-amber-800' },
  approved:  { label: '승인됨',   cls: 'bg-emerald-100 text-emerald-700' },
  rejected:  { label: '반려됨',   cls: 'bg-red-100 text-red-700' },
  withdrawn: { label: '철회됨',   cls: 'bg-slate-100 text-slate-600' },
}

export default function OrderDetailPage() {
  const router = useRouter()
  // '← 주문내역' = 마지막으로 보던 목록 주소(필터 · 페이지 포함, 2026-11-11). 없으면 /orders
  const [listHref, setListHref] = useState('/orders')
  useEffect(() => {
    try { const u = sessionStorage.getItem(ORDERS_LIST_URL_KEY); if (u && u.startsWith('/orders')) setListHref(u) } catch { /* 무시 */ }
  }, [])
  const { id } = useParams<{ id: string }>()
  const [order, setOrder] = useState<Record<string, unknown> | null>(null)
  const [cardLine, setCardLine] = useState<string | null>(null)   // 결제 카드(122) — 서버가 보기 단계에 맞춰 만든 한 줄
  const [items, setItems] = useState<Item[]>([])
  const [requests, setRequests] = useState<ChangeRequest[]>([])
  const [editLogs, setEditLogs] = useState<EditLog[]>([])
  const [payments, setPayments] = useState<Payments>({ matches: [], invoices: [] })
  const [receivable, setReceivable] = useState<Receivable | null>(null)
  const [prepay, setPrepay] = useState<PrepayInfo | null>(null)
  const [payState, setPayState] = useState<PayState | null>(null)   // 목록과 같은 결제 상태 표기
  // 계산서 연결 (2026-11-17) — 수금 · 정산 작업 수정 권한자에게만 버튼이 보인다. 창은 결제 확인 › 계산서 확인과 같은 것
  const [canUnmatch, setCanUnmatch] = useState(false)   // 통장 · 카드 수금 매칭 해제 (2026-12-03)
  const [invoiceLink, setInvoiceLink] = useState<{ can_link: boolean; vendor_id: string | null; vendor_name: string | null; reason: string | null } | null>(null)
  const [invoiceOpen, setInvoiceOpen] = useState(false)
  const [payContacts, setPayContacts] = useState<{ id: string; contact_date: string; method: string; memo: string | null; promise_date: string | null; created_by_name: string | null }[]>([])
  const [payRecords, setPayRecords] = useState<PayRecordsData>({ available: false, records: [], can_record: false })   // 결제 기록 (1300)
  const [consultRequest, setConsultRequest] = useState<{ requested_by_name: string | null; assignee_name: string | null } | null>(null)
  const [people, setPeople] = useState<{ requester_name: string | null; counselor_name: string | null } | null>(null)   // 주문요청 · 다올담당 (2026-12-02)
  const [reply, setReply] = useState<ReplyData | null>(null)   // 완료 회신 (515)
  const [project, setProject] = useState<OrderProject | null>(null)   // 프로젝트 (1600 2단계)
  const [canSetProject, setCanSetProject] = useState(false)
  const [prepayOpen, setPrepayOpen] = useState(false)
  const [prepayAmt, setPrepayAmt] = useState('')
  const [prepayMemo, setPrepayMemo] = useState('')
  const [prepayBusy, setPrepayBusy] = useState(false)
  const [prepayErr, setPrepayErr] = useState<string | null>(null)
  // 다른 부서 잔액으로 사용(1317, 2026-12-08) — 창을 열 때 같은 업체의 잔액 목록을 불러온다. prepayFrom = 고른 매출처(이 주문의 매출처면 지금과 같은 사용)
  const [prepaySources, setPrepaySources] = useState<{ vendor_id: string; name: string; balance: number; self: boolean }[] | null>(null)
  const [prepayFrom, setPrepayFrom] = useState<string | null>(null)
  const [prepayAgree, setPrepayAgree] = useState('')
  const [prepayShowOthers, setPrepayShowOthers] = useState(false)   // 다른 부서 목록 펼침(창 안 — 기본은 접힘)
  const [prepayQ, setPrepayQ] = useState('')
  // 고객 개인 선결제(1320) — 이 주문 고객의 개인 잔액. prepayFrom === PERSONAL 이면 개인 잔액으로 쓴다
  const [prepayPersonal, setPrepayPersonal] = useState<{ contact_id: string; label: string; balance: number } | null>(null)
  // [원장 보기](2026-12-30) — 고른 잔액의 원장을 창 안에서 펼친다. key = PERSONAL 또는 매출처 id
  type LedgerLine = { id: string; entry_date: string; entry_type: 'deposit' | 'deduction'; amount: number; balance: number; order_id: string | null; order_no: string | null; memo: string | null }
  const [prepayLedger, setPrepayLedger] = useState<{ key: string; lines: LedgerLine[] | null; deposit: number; deduction: number; balance: number; err: string | null } | null>(null)
  const toggleLedger = async (key: string) => {
    if (prepayLedger?.key === key) { setPrepayLedger(null); return }
    setPrepayLedger({ key, lines: null, deposit: 0, deduction: 0, balance: 0, err: null })
    const res = await fetch(`/api/orders-portal/orders/${id}/prepay?ledger=${key === PERSONAL ? 'personal' : key}`, { cache: 'no-store' })
    const j = await res.json().catch(() => ({}))
    setPrepayLedger(cur => cur?.key !== key ? cur : res.ok
      ? { key, lines: (j.lines ?? []) as LedgerLine[], deposit: Number(j.deposit ?? 0), deduction: Number(j.deduction ?? 0), balance: Number(j.balance ?? 0), err: null }
      : { key, lines: [], deposit: 0, deduction: 0, balance: 0, err: j.error ?? '원장을 불러오지 못했습니다.' })
  }
  const [showLogs, setShowLogs] = useState(false)
  const [canEdit, setCanEdit] = useState(false)
  const [canReissue, setCanReissue] = useState(false)
  const canWrite = useCanEdit('orders')   // 주문 · 발주 수정 권한 — 조회 계정에는 수정 · 취소 · 명단 입력을 숨긴다 (2026-12-29)
  const [canceled, setCanceled] = useState(false)
  const [reissuedToNo, setReissuedToNo] = useState<string | null>(null)
  const [reissuedFromNo, setReissuedFromNo] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [loading, setLoading] = useState(true)
  const [cancelReason, setCancelReason] = useState('')
  const [cancelPick, setCancelPick] = useState<string | null>(null)
  const [askingCancel, setAskingCancel] = useState(false)
  const [canceledByName, setCanceledByName] = useState<string | null>(null)

  const load = useCallback(async () => {
    setLoading(true)
    const res = await fetch(`/api/orders-portal/orders/${id}`)
    const json = await res.json()
    if (!res.ok) setError(json.error ?? '조회 실패')
    else {
      // 선매입 문서(S…)는 재고 관리의 문서 화면에서 본다 (2026-12-07)
      if (isStockDocNo(json.order?.order_no)) { router.replace(`/orders/stock/doc/${id}`); return }
      setOrder(json.order); setItems(json.items)
      setPayments(json.payments ?? { matches: [], invoices: [] })
      setReceivable(json.receivable ?? null)
      setPrepay(json.prepay ?? null)
      setPayState(json.pay_state ?? null)
      setInvoiceLink(json.invoice_link ?? null)
      setCanUnmatch(!!json.can_unmatch)
      setPayContacts(json.pay_contacts ?? [])
      setPayRecords(json.pay_records ?? { available: false, records: [], can_record: false })
      setConsultRequest(json.consult_request ?? null)
      setPeople(json.people ?? null)
      setCardLine(json.card_line ?? null)
      setReply(json.reply ?? null)
      setProject(json.project ?? null)
      setCanSetProject(!!json.can_set_project)
      setRequests(json.change_requests ?? [])
      setEditLogs(json.edit_logs ?? [])
      setCanEdit(json.can_edit)
      setCanReissue(json.can_reissue ?? false)
      setCanceled(json.canceled ?? false)
      setCanceledByName(json.canceled_by_name ?? null)
      setReissuedToNo(json.reissued_to_no ?? null)
      setReissuedFromNo(json.reissued_from_no ?? null)
    }
    setLoading(false)
  }, [id])
  useEffect(() => { load() }, [load])

  // 주문 ↔ 계산서 연결 해제 (2026-11-17) — 수금 · 정산 작업 수정 권한자. 이 연결로 넘어온 수금도 함께 풀린다
  // 해제 사유 필수 (1307, 2026-11-18) — 사유 · 사람 · 시각이 이력에 남는다
  const reasonDlg = useReasonDialog()
  const unlinkInvoice = async (linkId: string, amount: number) => {
    const reason = await reasonDlg.ask('release', `계산서 연결 ${won(amount)}원 해제`, '이 연결로 계산서 입금에서 넘어온 수금이 있으면 함께 풀리고 미수가 되돌아옵니다.')
    if (!reason) return
    const res = await fetch(`/api/sales-cycle/invoice-candidates?linkId=${linkId}`, { method: 'DELETE', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ reason }) })
    const json = await res.json().catch(() => ({}))
    if (!res.ok) { await alertDialog(json.error ?? '연결 해제 실패'); return }
    load()
  }

  // 선결제 사용 / 해제 (514) — 원장 차감 + 수금 매칭, 해제는 둘 다 삭제
  const openPrepay = async (out: number) => {
    setPrepayOpen(true); setPrepayErr(null); setPrepayAgree(''); setPrepaySources(null); setPrepayFrom(null); setPrepayShowOthers(false); setPrepayQ(''); setPrepayPersonal(null); setPrepayLedger(null)
    setPrepayAmt(String(Math.max(0, Math.min(prepay?.balance ?? 0, out))))
    const res = await fetch(`/api/orders-portal/orders/${id}/prepay`, { cache: 'no-store' })
    const json = await res.json().catch(() => ({}))
    const list = (json.sources ?? []) as { vendor_id: string; name: string; balance: number; self: boolean }[]
    setPrepaySources(list)
    const personal = (json.personal ?? null) as { contact_id: string; label: string; balance: number } | null
    setPrepayPersonal(personal && personal.balance > 0 ? personal : null)
    // 고객 개인 잔액이 있으면 그것부터(그 고객의 주문에서만 쓸 수 있는 돈), 없으면 이 주문의 매출처 잔액, 그것도 없으면 다른 부서 잔액 중 첫 곳
    if (personal && personal.balance > 0) { setPrepayFrom(PERSONAL); setPrepayAmt(String(Math.min(personal.balance, out))); return }
    const first = list.find(x => x.self && x.balance > 0) ?? list.find(x => !x.self && x.balance > 0) ?? null
    setPrepayFrom(first?.vendor_id ?? null)
    if (first) setPrepayAmt(String(Math.min(first.balance, out)))
  }
  const submitPrepay = async () => {
    const usePersonal = prepayFrom === PERSONAL
    const src = prepaySources?.find(x => x.vendor_id === prepayFrom) ?? null
    if (src && !src.self && prepayAgree.trim().length < 2) { setPrepayErr('다른 부서의 잔액을 쓸 때는 협의 내용을 적어야 합니다(누구와 협의했는지).'); return }
    setPrepayBusy(true); setPrepayErr(null)
    const res = await fetch(`/api/orders-portal/orders/${id}/prepay`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ amount: prepayAmt.replace(/,/g, ''), memo: prepayMemo.trim() || null, ...(usePersonal ? { from_contact: true } : src && !src.self ? { from_vendor_id: src.vendor_id, agree_note: prepayAgree.trim() } : {}) }),
    })
    const json = await res.json().catch(() => ({}))
    setPrepayBusy(false)
    if (!res.ok) { setPrepayErr(json.error ?? '선결제 사용 실패'); return }
    setPrepayOpen(false); setPrepayAmt(''); setPrepayMemo(''); setPrepayAgree('')
    load()
  }
  // 통장 · 카드 수금 매칭 해제 (2026-12-03 사용자 요청) — 결제 확인 › 전체 현황과 같은 API · 사유 필수. 결제 기록 매칭분이면 그 기록은 매칭 대기로 돌아간다
  const unmatchPayment = async (matchId: string, amount: number, label: string, fromRecord: boolean) => {
    const reason = await reasonDlg.ask('release', `${label} ${won(amount)}원 매칭 해제`,
      fromRecord ? '이 주문 수금에서 빠지고 미수가 되돌아옵니다. 결제 기록은 매칭 대기로 돌아갑니다.' : '이 주문 수금에서 빠지고 미수가 되돌아옵니다. 입금은 입금대장의 주문에 붙일 입금으로 돌아갑니다.')
    if (!reason) return
    const res = await fetch(`/api/erp-matching?id=${matchId}`, { method: 'DELETE', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ reason }) })
    const json = await res.json().catch(() => ({}))
    if (!res.ok) { await alertDialog(json.error ?? '매칭 해제 실패'); return }
    load()
  }
  const releasePrepay = async (matchId: string, amount: number) => {
    const reason = await reasonDlg.ask('release', `선결제 사용 ${won(amount)}원 해제`, '선결제 잔액으로 되돌아갑니다.')
    if (!reason) return
    const res = await fetch(`/api/orders-portal/orders/${id}/prepay?match_id=${matchId}`, { method: 'DELETE', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ reason }) })
    const json = await res.json().catch(() => ({}))
    if (!res.ok) { await alertDialog(json.error ?? '해제 실패'); return }
    load()
  }

  // 주문 취소 (삭제 대체) — 물리 삭제 없이 취소 처리, 집계에서 제외 (상계)
  //  사유 필수 (2026-11-10) — 빠른 선택 또는 직접 입력, '기타'는 직접 입력 필수
  const cancelText = composeReason(cancelPick, cancelReason)
  const cancelOrder = async () => {
    if (!cancelText) return
    const res = await fetch(
      `/api/orders-portal/orders/${id}?reason=${encodeURIComponent(cancelText)}`,
      { method: 'DELETE' },
    )
    const json = await res.json()
    if (!res.ok) { setError(json.error); return }
    setAskingCancel(false); setCancelReason(''); setCancelPick(null)
    // 상담에서 전환한 주문이 모두 취소되면 상담이 진행중으로 돌아간다 (2026-12-02)
    // 이미 보낸 발주서는 남는다 — 매입처에 취소를 알려야 한다 (2026-12-24)
    if (Array.isArray(json.sent_pos) && json.sent_pos.length) {
      await alertDialog(`이미 보낸 발주서 ${json.sent_pos.length}건은 이력으로 남습니다 — 매입처에 주문 취소를 알려주세요.\n${json.sent_pos.map((p: { po_no: string; vendor_name: string }) => `${p.po_no} ${p.vendor_name}`).join('\n')}\n\n알린 뒤 발주서 이력에서 그 발주서를 열어 [발주 취소]로 정리하면 됩니다. 취소된 주문의 발주서는 다시 보낼 수 없습니다.`)
    }
    if (json.consult_reopened) await alertDialog('이 주문의 상담일지가 진행중으로 돌아갔습니다. 상담일지에서 종결 · 수정 · 다시 전환할 수 있습니다. 주문 진행 요청이 있던 상담은 진행자의 \'나에게 요청됨\'에 다시 올라갑니다.')
    load()
  }

  // 품목별 배송명단 (712) — 명단 편집은 주문 수정 가능 여부(당일)와 별개, 취소된 주문만 잠근다
  const rosterLines = useMemo<RosterLine[]>(() => items
    .filter(it => !it.is_canceled && !it.is_cost && !it.parent_line_no && !it.is_prepayment && (it.item_name ?? '').trim())
    .map(it => ({
      line_key: it.line_key ?? it.id, item_name: (it.item_name ?? '').trim(), option: (it.memo ?? '').trim() || null, order_season: it.order_season ?? null,
      order_kind: it.order_kind, quantity: it.quantity, product_id: it.product_id ?? null, item_code: it.item_code,
    })), [items])
  const roster = useRoster({
    orderId: order && order.source === 'direct' ? String(id) : null,
    lines: rosterLines, docSender: typeof order?.sender_name === 'string' && order.sender_name.trim() ? order.sender_name.trim() : null,
    disabled: canceled || !canWrite,
  })

  if (loading) return <div className="text-center py-16 text-slate-500">로딩 중...</div>
  if (error && !order) return <div className="px-4 py-3 bg-red-50 text-red-700 text-sm rounded-lg">{error}</div>
  if (!order) return null

  const isDirect = order.source === 'direct'
  const showCost = true   // 매입가·마진 전 직원 공개 (2026-08-13 사용자 결정)
  const activeItems = items.filter(it => !it.is_canceled)
  const cost = activeItems.reduce((s, it) => s + (it.purchase_total ?? 0), 0)
  const costShipping = activeItems.reduce((s, it) => s + (it.purchase_shipping ?? 0), 0)   // 매입합계에 포함된 매입배송비
  const costDiscount = activeItems.reduce((s, it) => s + (it.purchase_discount ?? 0), 0)   // 매입합계에서 뺀 매입할인 (708)
  // 마진 원가 = 매입합계 + 재고 원가, 선매입 입고 행 제외 (1400 — lib/stock-cost.ts)
  const stockCost = activeItems.reduce((s, it) => s + (it.stock_role === 'out' ? Number(it.stock_cost) || 0 : 0), 0)
  const stockInCost = activeItems.reduce((s, it) => s + (it.stock_role === 'in' ? it.purchase_total ?? 0 : 0), 0)
  const marginCost = activeItems.reduce((s, it) => s + marginCostOf(it), 0)
  const total = order.total_amount as number
  const outstanding = receivable ? receivable.outstanding : Number(order.outstanding_amount ?? 0)
  const collectStatus = receivable ? receivable.collect_status : String(order.collect_status ?? '')
  // 받을 돈 = 청구 금액(순매출 + 선결제 1308 + VIP 1312). 1308 미적용이면 순매출
  const salesBase = receivable ? (receivable.billable ?? receivable.net_sales) : total
  const prepayInBill = receivable?.prepay ?? 0   // 청구 금액 중 선결제
  // 청구 금액 중 VIP (1312 — 매출은 아니지만 받을 돈). 1312 미적용이면 0
  const vipInBill = receivable && receivable.billable != null ? Math.max(0, receivable.billable - (receivable.net_sales ?? 0) - prepayInBill) : 0
  const collectedAmt = receivable ? receivable.collected : Math.max(0, total - outstanding)

  return (
    <div>
      {reasonDlg.node}
      <div className="flex items-center gap-3 flex-wrap">
        <Link href={listHref} className="text-sm text-slate-500 hover:text-slate-700">← 주문내역</Link>
        <h1 className="text-2xl font-bold text-slate-900">주문 상세</h1>
        <span className="text-sm text-slate-500 tabular-nums">{String(order.order_no ?? '')}</span>
        <span className={`inline-block whitespace-nowrap px-1.5 py-0.5 rounded text-xs font-medium ${isDirect ? 'bg-blue-100 text-blue-700' : 'bg-slate-100 text-slate-600'}`}>
          {isDirect ? '직접입력' : '업로드'}
        </span>
        {canceled && (
          <span className="inline-block whitespace-nowrap px-1.5 py-0.5 rounded text-xs font-medium bg-red-100 text-red-700">취소됨</span>
        )}
        <span className="ml-auto flex gap-2">
          {/* 거래명세서 — 발행 화면(조정 · 내려받기 · 첨부 · 메일, 2026-12-07). 주문 그대로 받기는 그 화면 위쪽 */}
          <Link href={`/orders/${id}/statement`}
            className="px-3.5 py-1.5 border border-emerald-300 text-emerald-700 rounded-lg text-sm hover:bg-emerald-50">
            거래명세서
          </Link>
          {isDirect && canWrite && canEdit && (
            <Link href={`/orders/${id}/edit`}
              className={btnCls('primary', 'md')}>수정</Link>
          )}
          {isDirect && canWrite && !canEdit && canReissue && (
            <Link href={`/orders/new?reissue=${id}`}
              className={btnCls('primary', 'md')}
              title="원본을 취소 처리하고 내용을 프리필해 새 주문으로 등록합니다">취소·재등록</Link>
          )}
          {isDirect && canWrite && canReissue && (
            <button onClick={() => setAskingCancel(v => !v)}
              className={btnCls('danger', 'md')}>주문 취소</button>
          )}
        </span>
      </div>

      {error && <div className="mt-3 px-4 py-2.5 bg-red-50 text-red-700 text-sm rounded-lg">{error}</div>}

      {/* 취소·재등록 링크 안내 */}
      {canceled && (
        <div className="mt-3 px-4 py-2.5 bg-red-50 border border-red-200 text-red-700 text-sm rounded-lg">
          취소된 주문입니다 — 매출·미수 집계에서 제외됩니다.
          {typeof order.cancel_reason === 'string' && order.cancel_reason && (
            <span className="text-red-500"> (사유: {order.cancel_reason})</span>
          )}
          {reissuedToNo && <span className="ml-2">재등록 주문: <b className="tabular-nums">{reissuedToNo}</b></span>}
          {typeof order.canceled_at === 'string' && (
            <div className="text-xs text-red-500 mt-0.5 tabular-nums">
              {[canceledByName, new Date(order.canceled_at).toLocaleString('ko-KR', { timeZone: 'Asia/Seoul', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false })].filter(Boolean).join(' · ')} 취소
            </div>
          )}
        </div>
      )}
      {reissuedFromNo && !canceled && (
        <div className="mt-3 px-4 py-2.5 bg-blue-50 border border-blue-200 text-blue-800 text-sm rounded-lg">
          취소·재등록으로 만들어진 주문입니다 — 원본: <b className="tabular-nums">{reissuedFromNo}</b> (취소 처리됨)
        </div>
      )}

      {askingCancel && (
        <div className="mt-3 p-3 bg-red-50/60 border border-red-200 rounded-lg space-y-2">
          <div className="text-sm font-bold text-slate-900">주문 취소 사유</div>
          <ReasonPicker options={ORDER_CANCEL_REASONS} picked={cancelPick} onPick={setCancelPick}
            text={cancelReason} onText={setCancelReason} />
          <div className="flex items-center gap-2 flex-wrap">
            <button onClick={cancelOrder} disabled={!cancelText}
              className="px-3.5 py-1.5 bg-red-600 text-white rounded-lg text-sm disabled:opacity-40 disabled:cursor-not-allowed">주문 취소 확정</button>
            <button onClick={() => setAskingCancel(false)} className={btnCls('secondary', 'md')}>닫기</button>
            <span className="text-xs text-slate-600">
              사유를 고르거나 적어야 취소됩니다. 삭제 대신 취소로 처리되어 원본은 보존되고 집계에서만 빠집니다 (되돌리려면 재등록).
              아직 보내지 않은 발주서는 함께 취소되고, 이미 보낸 발주서는 남으니 매입처에 따로 알려야 합니다
            </span>
          </div>
        </div>
      )}

      {/* 주문 정보 */}
      <div className="bg-white border border-slate-300 rounded-xl p-4 mt-4">
        <div className="grid grid-cols-2 md:grid-cols-4 gap-x-6 gap-y-2 text-sm">
          {[
            ['주문일', String(order.order_date ?? '-')],
            ['주문처', order.vendor_id
              ? <Link href={`/sales-hub/${order.vendor_id}`} className="text-blue-700 hover:underline">{[order.bank_name, order.branch_name].filter(Boolean).join(' ') || '-'}</Link>
              : ([order.bank_name, order.branch_name].filter(Boolean).join(' ') || '-')],
            // 담당자: 주문 표기는 원본 그대로 + 고객코드 · 정보 카드 (2026-11-13)
            ['담당자(거래처)', <ContactChip key="c" label={String(order.manager_name ?? '')} contactId={(order.contact_id as string | null) ?? null} orderId={String(order.id)} />],
            // 주문진행 / 주문요청 / 다올담당 (2026-12-02 사용자 결정 — 주문내역 '진행 / 요청 / 담당'과 같은 기준, lib/order-people.ts)
            ['주문진행', String(order.staff_name ?? '-')],
            ['주문요청', String(people?.requester_name ?? order.staff_name ?? '-')],
            ['다올담당', String(people?.counselor_name ?? '-')],
            ['연락처', String(order.contact ?? '-')],
            ['핸드폰', String(order.phone ?? '-')],
            // 소개자·책임자는 direct 입력에서 제거된 항목 — 값이 있는 기존 업로드 주문만 표시
            ...(order.introducer ? [['소개자', String(order.introducer)]] : []),
            ...(order.supervisor || order.supervisor_contact
              ? [['책임자', [order.supervisor, order.supervisor_contact].filter(Boolean).join(' / ')]] : []),
            ['결제 상태', payState
              ? `${payState.method && showMethodTag(payState.stage) ? `${PAY_METHOD_TAG_LABEL[payState.method]} · ` : ''}${PAY_STAGE_LABEL[payState.stage]}`
              : STATUS_KO[collectStatus] ?? (collectStatus || '-')],
            ['총금액', `${won(total)}원`],
            ['미수금', `${won(outstanding)}원`],
            ['결제 카드', cardLine ?? '-'],
            ['계산서 이메일', String(order.invoice_email ?? '-')],
            ['메모', String(order.memo ?? '-')],
            ['보내는분 명의', typeof order.sender_name === 'string' && order.sender_name ? order.sender_name : '- (발주서 발송인: 상시 품목 다올커머스 · 명절 품목 빈칸)'],
            // 프로젝트 (1600 2단계) — 내부 행사 · 홍보 프로젝트 주문이면 주문 현황 기본 목록에서 빠진다(고객 의뢰 프로젝트는 남음, 2026-12-10)
            ['프로젝트', <ProjectCell key="p" orderId={String(id)} project={project} canSet={canSetProject} canceled={canceled} onSaved={load} />],
          ].map(([k, v]) => (
            <div key={String(k)}>
              <div className="text-xs text-slate-500">{k}</div>
              <div className="text-slate-900">{v}</div>
            </div>
          ))}
        </div>
        {/* 배송지 (513) — 지점·샘플 품목용. 컬럼이 있는(513 적용) DB에서만 표시 */}
        {'ship_addr1' in order && (() => {
          const filled = hasShip(order as Record<string, unknown>)
          const shipItems = activeItems.filter(it => !it.is_cost && !it.parent_line_no && !it.is_prepayment)
          const missing = !filled && isDirect && !canceled && shipItems.length > 0 && needsShip(shipItems.map(it => it.order_kind))
          if (!filled && !missing) return null
          return (
            <div className={`mt-3 rounded-lg px-3 py-2 text-sm ${missing ? 'bg-amber-50 border border-amber-200' : 'bg-slate-50'}`}>
              <div className="text-xs text-slate-500">배송지 (지점 · 샘플 배송)</div>
              {missing
                ? <div className="text-amber-800 text-xs mt-0.5">배송지 미입력 — 발주서 배송명단에 주소가 비어서 나갑니다. 당일은 수정, 익일 이후는 취소 · 재등록으로 입력하세요.</div>
                : <div className="text-slate-900">{shipText(order as Record<string, unknown>)}</div>}
            </div>
          )
        })()}
        {/* 상담일지 주문 진행 요청으로 입력된 주문 (705) */}
        {consultRequest && (
          <div className="mt-2 text-xs text-emerald-800 bg-emerald-50 border border-emerald-200 rounded-lg px-3 py-1.5 inline-block">
            상담일지에서 전환 · {consultRequest.requested_by_name ?? '-'} 요청 → {consultRequest.assignee_name ?? '-'} 진행
          </div>
        )}
        {typeof order.etc === 'string' && order.etc && (
          <div className="mt-2 text-xs text-red-600">{order.etc}</div>
        )}
      </div>

      {/* 품목별 배송명단 (712, 2026-12-08) — 품목 줄마다 명단 · 배송지 여러 곳. 상담 전환분은 상담 명단이 연결되어 보인다 */}
      {isDirect && (
        <RosterCard roster={roster} subject={[order.order_no, order.order_date].filter(Boolean).map(String).join(' · ') || undefined} />
      )}

      {/* 품목 */}
      <div className="bg-white border border-slate-300 rounded-xl mt-3 overflow-x-auto">
        <table className="w-full text-xs min-w-[900px]">
          <thead>
            <tr className="bg-slate-50 text-slate-600 border-b border-slate-300">
              <th className="py-2 px-2.5 text-left font-medium">#</th>
              <th className="py-2 px-2.5 text-left font-medium">품번</th>
              <th className="py-2 px-2.5 text-left font-medium">품명</th>
              <th className="py-2 px-2.5 text-left font-medium">배송종류</th>
              <th className="py-2 px-2.5 text-left font-medium">주문시기</th>
              <th className="py-2 px-2.5 text-left font-medium">매입처</th>
              <th className="py-2 px-2.5 text-right font-medium">판매가</th>
              <th className="py-2 px-2.5 text-right font-medium">갯수</th>
              <th className="py-2 px-2.5 text-right font-medium">배송비</th>
              <th className="py-2 px-2.5 text-right font-medium">판매할인</th>
              <th className="py-2 px-2.5 text-right font-medium">합계</th>
              {showCost && <th className="py-2 px-2.5 text-right font-medium">매입가</th>}
              {showCost && <th className="py-2 px-2.5 text-right font-medium">매입할인</th>}
              {showCost && <th className="py-2 px-2.5 text-right font-medium">매입배송비</th>}
              {showCost && <th className="py-2 px-2.5 text-right font-medium" title="매입처에 줄 돈">매입합계</th>}
              <th className="py-2 px-2.5 text-left font-medium">다올담당</th>
              <th className="py-2 px-2.5 text-left font-medium">메모</th>
            </tr>
          </thead>
          <tbody>
            {items.map(it => (
              <tr key={it.id} className={`border-b border-slate-200 ${it.is_canceled ? 'text-slate-400 line-through' : ''}`}>
                <td className="py-1.5 px-2.5 tabular-nums">{it.line_no}</td>
                <td className="py-1.5 px-2.5">{it.item_code ?? '-'}</td>
                <td className={`py-1.5 px-2.5 font-medium ${it.parent_line_no ? 'pl-6' : ''}`}>
                  {it.parent_line_no && <span className="text-slate-500 mr-1 font-normal" title={`${it.parent_line_no}번 행의 옵션`}>└</span>}
                  {it.item_name}
                  {it.is_canceled && <span className="ml-1.5 no-underline text-xs text-red-400">취소</span>}
                  {it.is_prepayment && <span className="ml-1.5 text-xs text-violet-700">선결제{prepay?.owner_label ? ` · 고객 개인(${prepay.owner_label})` : ''}</span>}
                  {it.is_vip && <span className="ml-1.5 text-xs text-rose-500" title="품명 'VIP' — 매출 · 미수 집계에서 빠짐">VIP</span>}
                  {it.stock_role === 'in' && <span className="ml-1.5 text-xs text-violet-600" title="선매입 입고 — 판매가 0, 재고에 쌓임, 마진 집계 제외">{STOCK_ROLE_LABEL.in}</span>}
                  {it.stock_role === 'out' && <span className="ml-1.5 text-xs text-teal-700" title="재고 출고 — 발주 제외, 원가는 재고 원가">{STOCK_ROLE_LABEL.out}</span>}
                </td>
                <td className="py-1.5 px-2.5">{it.order_kind ?? '-'}</td>
                <td className="py-1.5 px-2.5 whitespace-nowrap">{it.order_season || '-'}</td>
                <td className="py-1.5 px-2.5">{it.purchase_vendor_name ?? '-'}</td>
                <td className="py-1.5 px-2.5 text-right tabular-nums">{won(it.sale_price)}</td>
                <td className="py-1.5 px-2.5 text-right tabular-nums">{it.quantity}</td>
                <td className="py-1.5 px-2.5 text-right tabular-nums">{won(it.shipping_fee)}</td>
                <td className="py-1.5 px-2.5 text-right tabular-nums">
                  {won(it.discount_amount)}
                  {/* 할인 종류 구분 표기 (704) — 단가 할인은 개당 금액 병기 */}
                  {it.discount_mode === '단가' && (it.discount_unit ?? 0) > 0 && (
                    <div className="text-xs text-slate-500">{won(it.discount_unit!)} /개</div>
                  )}
                </td>
                <td className="py-1.5 px-2.5 text-right tabular-nums font-semibold">{won(it.line_total)}</td>
                {/* 재고 출고 줄: 매입가 · 매입합계 칸에 재고 단가 · 재고 원가를 청록색으로 보여주기만 한다(저장은 매입가 0 · 매입합계 0 = 매입처에 줄 돈 없음, 2026-12-07 사용자 결정) */}
                {showCost && <td className="py-1.5 px-2.5 text-right tabular-nums">
                  {it.stock_role === 'out' && !stockCostPending(it)
                    ? <span className="text-teal-700 font-semibold" title="재고 단가(먼저 들어온 입고분 단가, 두 입고분이면 평균) — 매입처에 줄 돈이 아님">{won(Math.round((Number(it.stock_cost) || 0) / Math.max(1, it.quantity)))}</span>
                    : won(it.purchase_price)}
                </td>}
                {showCost && (
                  <td className="py-1.5 px-2.5 text-right tabular-nums">
                    {won(it.purchase_discount ?? 0)}
                    {it.purchase_discount_mode === '단가' && (it.purchase_discount_unit ?? 0) > 0 && (
                      <div className="text-xs text-slate-500">{won(it.purchase_discount_unit!)} /개</div>
                    )}
                  </td>
                )}
                {showCost && <td className="py-1.5 px-2.5 text-right tabular-nums">{won(it.purchase_shipping ?? 0)}</td>}
                {showCost && <td className="py-1.5 px-2.5 text-right tabular-nums">
                  {it.stock_role === 'out'
                    ? (stockCostPending(it) && !it.is_canceled
                      ? <span className="text-red-600 text-xs" title="재고가 모자라 아직 배정되지 않았습니다 — 재고 관리 › 확인 필요">재고 미배정</span>
                      : <span className="text-teal-700 font-semibold" title="재고 원가 — 매입처에 줄 돈이 아님(선매입 문서에서 이미 잡힘)">{won(Number(it.stock_cost) || 0)}<span className="ml-1 text-xs font-normal">재고</span></span>)
                    : won(it.purchase_total)}
                </td>}
                <td className="py-1.5 px-2.5 whitespace-nowrap">{it.channel ?? '-'}</td>
                <td className="py-1.5 px-2.5">
                  <div className="max-w-[11rem] truncate" title={it.memo ?? undefined}>{it.memo ?? '-'}</div>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        <div className="flex gap-6 px-4 py-2.5 text-sm border-t border-slate-200">
          <span>총금액 <b className="tabular-nums">{won(total)}원</b></span>
          {showCost && (
            <span className="text-slate-600">
              매입처에 줄 돈 <span className="tabular-nums">{won(cost)}원</span>
              {costShipping > 0 && <span className="text-slate-500"> (매입배송비 <span className="tabular-nums">{won(costShipping)}원</span> 포함)</span>}
              {costDiscount > 0 && <span className="text-slate-500"> (매입할인 <span className="tabular-nums">-{won(costDiscount)}원</span> 반영)</span>}
            </span>
          )}
          {showCost && stockCost > 0 && <span className="text-teal-700">재고 원가 <b className="tabular-nums">{won(stockCost)}원</b></span>}
          {showCost && <span className="text-emerald-700" title="합계 − 매입합계(선매입 입고 제외) − 재고 원가">예상 마진 <b className="tabular-nums">{won(total - marginCost)}원</b></span>}
          {showCost && stockInCost > 0 && <span className="text-violet-700 text-xs self-center">선매입 입고 {won(stockInCost)}원은 재고로 보관 (마진 제외)</span>}
        </div>
      </div>

      {/* 결제 내역 (2026-11-04 사용자 확정 — 1단계): 수금 매칭·계산서 연결 표기 전용.
          회계 화면으로의 링크·조작은 두지 않는다 (주문 화면에서 회계 영역 이동 불가 결정) */}
      <div className="bg-white border border-slate-300 rounded-xl p-4 mt-3">
        <div className="flex items-center gap-3 flex-wrap mb-2">
          <div className="text-sm font-bold text-slate-900">결제 내역</div>
          <span className="text-xs text-slate-500">수금 · 계산서 연결이 자동으로 표시됩니다 · 선결제 사용은 여기서 처리</span>
          <span className="ml-auto text-sm text-slate-800">
            <span title="받을 돈 = 순매출(취소 · VIP · 선결제 제외) + 선결제 품목 + VIP 품목. 선결제 · VIP는 매출이 아니지만 고객이 내야 할 돈이라 미수에 포함됩니다">{receivable ? '청구 금액' : '총금액'}</span>{' '}
            <b className="tabular-nums">{won(salesBase)}원</b>
            {(prepayInBill > 0 || vipInBill > 0) && <span className="text-xs text-violet-700"> (순매출 {won(receivable?.net_sales ?? 0)}{prepayInBill > 0 && ` + 선결제 ${won(prepayInBill)}`}{vipInBill > 0 && ` + VIP ${won(vipInBill)}`})</span>}
            <span className="mx-1 text-slate-400">·</span>
            수금 <b className="tabular-nums text-emerald-700">{won(collectedAmt)}원</b>
            <span className="mx-1 text-slate-400">·</span>
            미수 <b className={`tabular-nums ${outstanding > 0 ? 'text-red-600' : 'text-slate-500'}`}>
              {won(outstanding)}원</b>
          </span>
          {/* 계산서 연결 — 수금 · 정산 작업 수정 권한자만. 매출처가 연결 안 된 주문은 이유를 보여 주고 끈다 */}
          {invoiceLink && (invoiceLink.can_link || invoiceLink.reason) && (
            <button onClick={() => setInvoiceOpen(true)} disabled={!invoiceLink.can_link}
              title={invoiceLink.reason ?? '이 주문에 매출 세금계산서를 연결합니다 (결제 확인 › 계산서 확인과 같은 창)'}
              className="text-xs px-2.5 py-1 rounded-lg border border-indigo-200 bg-indigo-50 text-indigo-700 font-semibold hover:bg-indigo-100 disabled:opacity-40">
              계산서 연결
            </button>
          )}
          {/* 선결제 사용 (514) — 잔액이 있을 때만. 한도 = 잔액 · 미수 중 작은 값 */}
          {prepay && (prepay.balance > 0 || (prepay.personal?.balance ?? 0) > 0) && (
            <span className="flex items-center gap-2">
              <span className="text-xs px-2 py-1 rounded-lg bg-fuchsia-50 border border-fuchsia-200 text-fuchsia-800">
                선결제 잔액 {prepay.personal && prepay.personal.balance > 0
                  ? <>지점 <b className="tabular-nums">{won(Math.max(0, prepay.balance))}원</b> · {prepay.personal.label} 개인 <b className="tabular-nums">{won(prepay.personal.balance)}원</b></>
                  : <b className="tabular-nums">{won(prepay.balance)}원</b>}
              </span>
              {prepay.can_use && outstanding > 0 && (
                <button onClick={() => openPrepay(outstanding)}
                  className="text-xs px-2.5 py-1 rounded-lg border border-violet-200 bg-violet-50 text-violet-700 font-semibold hover:bg-violet-100">
                  선결제 사용
                </button>
              )}
            </span>
          )}
          {/* 이 매출처에 잔액이 없어도 같은 업체 다른 부서의 잔액으로 결제할 수 있다(1317) */}
          {prepay && prepay.balance <= 0 && !((prepay.personal?.balance ?? 0) > 0) && prepay.can_use && outstanding > 0 && (
            <button onClick={() => openPrepay(outstanding)} title="같은 업체의 다른 부서가 낸 선결제 잔액으로 이 주문을 결제합니다(부서끼리 협의한 경우)"
              className="text-xs px-2.5 py-1 rounded-lg border border-slate-400 bg-white text-slate-700 hover:bg-slate-50">
              다른 부서 선결제 잔액으로 결제
            </button>
          )}
        </div>
        {/* 선결제 사용 창 (2026-12-29 사용자 요청 — 화면 안에 펼치던 것을 창으로. 다른 부서 목록이 길어 불편하다는 의견: 다른 부서는 접어 두고 눌러서 펼친다 · 검색) */}
        {prepayOpen && prepay && (() => {
          const usePersonal = prepayFrom === PERSONAL && !!prepayPersonal
          const src = prepaySources?.find(x => x.vendor_id === prepayFrom) ?? null
          const srcBal = usePersonal ? prepayPersonal!.balance : src ? src.balance : prepay.balance
          const cross = !!src && !src.self
          const cap = Math.max(0, Math.min(srcBal, outstanding))
          const amt = Number(prepayAmt.replace(/,/g, '')) || 0
          const others = (prepaySources ?? []).filter(x => !x.self)
          const self = (prepaySources ?? []).find(x => x.self) ?? null
          const q = prepayQ.replace(/\s/g, '').toLowerCase()
          const shownOthers = others.filter(x => !q || x.name.replace(/\s/g, '').toLowerCase().includes(q))
          const showOthers = prepayShowOthers || cross || (!prepayPersonal && (!self || self.balance <= 0))
          const orderName = [order.bank_name, order.branch_name].filter(Boolean).join(' ')
          // [원장 보기] 버튼 · 펼친 원장(한 줄에 한 건 — 긴 메모는 끝을 줄이고 마우스를 올리면 전체)
          const ledgerBtn = (key: string) => (
            <button type="button" onClick={e => { e.preventDefault(); e.stopPropagation(); toggleLedger(key) }}
              className="text-xs text-blue-700 underline hover:text-blue-900 whitespace-nowrap">{prepayLedger?.key === key ? '원장 접기' : '원장 보기'}</button>
          )
          const ledgerBox = (key: string) => prepayLedger?.key !== key ? null : (
            <div className="rounded-lg border border-slate-300 overflow-hidden bg-white">
              {prepayLedger.lines == null ? <div className="px-2.5 py-2 text-xs text-slate-500">원장 불러오는 중…</div>
                : prepayLedger.err ? <div className="px-2.5 py-2 text-xs text-red-700">{prepayLedger.err}</div>
                : !prepayLedger.lines.length ? <div className="px-2.5 py-2 text-xs text-slate-500">원장 줄이 없습니다.</div> : (
                <>
                  <div className="max-h-52 overflow-auto">
                    <table className="w-full text-xs table-fixed min-w-[34rem]">
                      <thead>
                        <tr className="text-left">
                          <th className="py-1 px-2 w-14 whitespace-nowrap">일자</th>
                          <th className="py-1 px-2 w-12 whitespace-nowrap">구분</th>
                          <th className="py-1 px-2 w-28 whitespace-nowrap">주문</th>
                          <th className="py-1 px-2">메모</th>
                          <th className="py-1 px-2 w-24 text-right whitespace-nowrap">금액</th>
                          <th className="py-1 px-2 w-24 text-right whitespace-nowrap">잔액</th>
                        </tr>
                      </thead>
                      <tbody>
                        {prepayLedger.lines.map(l => (
                          <tr key={l.id} className="border-t border-slate-200">
                            <td className="py-1 px-2 whitespace-nowrap tabular-nums text-slate-700" title={l.entry_date}>{l.entry_date.slice(5)}</td>
                            <td className="py-1 px-2 whitespace-nowrap"><span className={`px-1.5 py-0.5 rounded font-bold ${l.entry_type === 'deposit' ? 'bg-blue-100 text-blue-700' : 'bg-orange-100 text-orange-700'}`}>{l.entry_type === 'deposit' ? '입금' : '사용'}</span></td>
                            <td className="py-1 px-2 whitespace-nowrap font-mono truncate">{l.order_id ? <a href={`/orders/${l.order_id}`} target="_blank" rel="noreferrer" className="text-blue-700 hover:underline">{l.order_no ?? '주문'}</a> : <span className="text-slate-400">-</span>}</td>
                            <td className="py-1 px-2 whitespace-nowrap truncate font-semibold text-slate-900" title={l.memo ?? undefined}>{l.memo ?? <span className="font-normal text-slate-400">-</span>}</td>
                            <td className={`py-1 px-2 text-right whitespace-nowrap tabular-nums ${l.entry_type === 'deposit' ? 'text-blue-700' : 'text-orange-700'}`}>{won(l.amount)}</td>
                            <td className={`py-1 px-2 text-right whitespace-nowrap tabular-nums font-semibold ${l.balance < 0 ? 'text-red-700' : 'text-slate-900'}`}>{won(l.balance)}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                  <div className="px-2.5 py-1 text-xs text-slate-600 bg-slate-50 border-t border-slate-200">입금 {won(prepayLedger.deposit)} · 사용 {won(prepayLedger.deduction)} · 잔액 <b>{won(prepayLedger.balance)}</b> — 메모가 길면 마우스를 올리면 전체가 보입니다</div>
                </>
              )}
            </div>
          )
          return (
          <Modal title="선결제 사용" desc={<>{orderName} · 이 주문 미수 <b className="tabular-nums text-red-600">{won(outstanding)}원</b></>} size={prepayLedger ? 'xl' : 'lg'} onClose={() => { if (!prepayBusy) setPrepayOpen(false) }}
            footer={<>
              <button onClick={() => setPrepayOpen(false)} disabled={prepayBusy} className={btnCls('secondary', 'md')}>취소</button>
              <button onClick={submitPrepay} disabled={prepayBusy || (!src && !usePersonal) || cap <= 0 || amt <= 0 || amt > cap || (cross && prepayAgree.trim().length < 2)} className={btnCls('primary', 'md')}>
                {prepayBusy ? '처리 중...' : `사용 (${won(amt)}원)`}
              </button>
            </>}>
            <div className="space-y-3 text-sm text-slate-900">
              {/* 어느 잔액에서 쓰나요? — 이 주문의 매출처가 기본. 같은 업체의 다른 부서는 접어 둔다 */}
              <div>
                <div className="text-xs font-semibold text-slate-700 mb-1">어느 잔액에서 쓰나요?</div>
                {prepaySources == null ? <div className="text-xs text-slate-500">잔액 목록 불러오는 중…</div> : (
                  <div className="space-y-1.5">
                    {prepayPersonal && (
                      <label className={`flex items-center gap-2 rounded-lg border px-2.5 py-2 cursor-pointer ${usePersonal ? 'border-slate-900 bg-slate-50' : 'border-slate-300 bg-white'}`}>
                        <input type="radio" name="prepay-src" checked={usePersonal}
                          onChange={() => { setPrepayFrom(PERSONAL); setPrepayAmt(String(Math.min(prepayPersonal.balance, outstanding))) }} />
                        <b>{prepayPersonal.label}</b><span className="text-xs px-1.5 py-0.5 rounded bg-fuchsia-100 text-fuchsia-800">고객 개인 선결제</span>
                        {ledgerBtn(PERSONAL)}
                        <span className="ml-auto tabular-nums">잔액 <b>{won(prepayPersonal.balance)}</b></span>
                      </label>
                    )}
                    {prepayPersonal && ledgerBox(PERSONAL)}
                    {self && (
                      <label className={`flex items-center gap-2 rounded-lg border px-2.5 py-2 ${prepayFrom === self.vendor_id ? 'border-slate-900 bg-slate-50' : 'border-slate-300 bg-white'} ${self.balance <= 0 ? 'opacity-50' : 'cursor-pointer'}`}>
                        <input type="radio" name="prepay-src" disabled={self.balance <= 0} checked={prepayFrom === self.vendor_id}
                          onChange={() => { setPrepayFrom(self.vendor_id); setPrepayAmt(String(Math.min(self.balance, outstanding))) }} />
                        <b>{self.name}</b><span className="text-xs px-1.5 py-0.5 rounded bg-slate-200 text-slate-700">{prepayPersonal ? '지점 선결제' : '이 주문의 매출처'}</span>
                        {ledgerBtn(self.vendor_id)}
                        <span className="ml-auto tabular-nums">잔액 <b>{won(self.balance)}</b></span>
                      </label>
                    )}
                    {self && ledgerBox(self.vendor_id)}
                    {others.length > 0 && !showOthers && (
                      <button type="button" onClick={() => setPrepayShowOthers(true)} className="text-xs text-slate-700 underline hover:text-slate-900">
                        같은 업체의 다른 부서 잔액에서 쓰기 ({others.length}곳) — 부서끼리 협의한 경우
                      </button>
                    )}
                    {others.length > 0 && showOthers && (
                      <div className="rounded-lg border border-slate-300">
                        <div className="flex items-center gap-2 px-2.5 py-1.5 border-b border-slate-200 bg-slate-50">
                          <span className="text-xs text-slate-700">같은 업체의 다른 부서 잔액 <b>{others.length}곳</b> — 부서끼리 협의한 경우에만 고릅니다</span>
                          {others.length > 6 && <input value={prepayQ} onChange={e => setPrepayQ(e.target.value)} placeholder="부서 이름 검색" className="ml-auto w-40 border border-slate-400 rounded px-2 py-0.5 text-xs bg-white" />}
                        </div>
                        <div className="max-h-48 overflow-y-auto divide-y divide-slate-200">
                          {shownOthers.map(x => (
                            <div key={x.vendor_id}>
                              <label className={`flex items-center gap-2 px-2.5 py-1.5 cursor-pointer ${prepayFrom === x.vendor_id ? 'bg-slate-100' : 'bg-white hover:bg-slate-50'}`}>
                                <input type="radio" name="prepay-src" checked={prepayFrom === x.vendor_id}
                                  onChange={() => { setPrepayFrom(x.vendor_id); setPrepayAmt(String(Math.min(x.balance, outstanding))) }} />
                                <span className={prepayFrom === x.vendor_id ? 'font-semibold' : ''}>{x.name}</span>
                                {ledgerBtn(x.vendor_id)}
                                <span className="ml-auto tabular-nums">잔액 <b>{won(x.balance)}</b></span>
                              </label>
                              {prepayLedger?.key === x.vendor_id && <div className="px-2.5 pb-2 bg-white">{ledgerBox(x.vendor_id)}</div>}
                            </div>
                          ))}
                          {!shownOthers.length && <div className="px-2.5 py-2 text-xs text-slate-500">검색 결과가 없습니다.</div>}
                        </div>
                      </div>
                    )}
                    {!others.length && !prepayPersonal && (!self || self.balance <= 0) && <div className="text-xs text-slate-500">쓸 수 있는 선결제 잔액이 없습니다 — 이 매출처와 같은 업체의 다른 부서에도 잔액이 없습니다.</div>}
                  </div>
                )}
              </div>

              <div className="flex gap-x-4 gap-y-1 flex-wrap text-xs text-slate-700 rounded-lg bg-slate-50 border border-slate-200 px-2.5 py-1.5">
                <span>{usePersonal ? `${prepayPersonal!.label} 개인 ` : cross ? `${src!.name} ` : ''}선결제 잔액 <b className="tabular-nums text-slate-900">{won(srcBal)}원</b>
                  {!cross && !usePersonal && <span className="text-slate-500"> (입금 {won(prepay.deposit)} · 사용 {won(prepay.deduction)})</span>}</span>
                <span>사용 후 잔액 <b className="tabular-nums text-slate-900">{won(Math.max(0, srcBal - amt))}원</b></span>
                <span>사용 후 이 주문 미수 <b className="tabular-nums text-slate-900">{won(Math.max(0, outstanding - amt))}원</b></span>
              </div>

              <div className="flex items-end gap-2 flex-wrap">
                <div>
                  <label className="block text-xs text-slate-600 mb-0.5">사용 금액 <span className="text-red-600">*</span></label>
                  <div className="flex gap-1">
                    <input value={prepayAmt} onChange={e => setPrepayAmt(e.target.value.replace(/[^\d,]/g, ''))}
                      className="w-36 border border-amber-300 bg-amber-50 rounded-lg px-2.5 py-1.5 text-sm text-right font-semibold tabular-nums" />
                    <button type="button" onClick={() => setPrepayAmt(String(cap))} className={btnCls('secondary', 'sm')}>전액</button>
                  </div>
                </div>
                <div className="flex-1 min-w-[12rem]">
                  <label className="block text-xs text-slate-600 mb-0.5">메모 (선택) <span className="text-slate-500">— 무슨 돈을 쓰는지 적어 두면 원장에 남습니다</span></label>
                  <input value={prepayMemo} onChange={e => setPrepayMemo(e.target.value)} placeholder="예: 1월 생일선물 초과분 차감" className={fieldBox()} />
                </div>
              </div>
              {amt > cap && cap > 0 && <div className="text-xs text-red-700">최대 {won(cap)}원까지 쓸 수 있습니다(고른 잔액과 미수 중 작은 값).</div>}

              {cross && (
                <div>
                  <label className="block text-xs text-slate-600 mb-0.5">협의 내용 <span className="text-red-600">*</span> <span className="text-slate-500">다른 부서 잔액을 쓸 때 필수 — 누구와 협의했는지</span></label>
                  <input value={prepayAgree} onChange={e => setPrepayAgree(e.target.value)} placeholder="예: B부서 ○○○ 과장님과 협의(12-08 통화)" className={fieldBox()} />
                  <div className="mt-1.5 text-xs text-amber-900 bg-amber-50 border border-amber-300 rounded-lg px-2.5 py-1.5">
                    <b>{src!.name}</b>의 선결제 잔액을 이 주문({orderName})에 씁니다. {src!.name} 원장에 &quot;다른 부서 사용&quot;으로 남습니다.
                  </div>
                </div>
              )}
              <div className="text-xs text-slate-500">최대 {won(cap)}원 (고른 잔액과 미수 중 작은 값). 사용분은 수금으로 계산되고 {usePersonal ? `${prepayPersonal!.label}의 개인 선결제 원장에 '사용'으로 남습니다 — 지점 잔액은 줄지 않습니다.` : <>잔액을 낸 매출처의 선결제 원장에 &lsquo;사용&rsquo;으로 남습니다.</>}</div>
              {prepayErr && <div className="text-xs text-red-700">{prepayErr}</div>}
            </div>
          </Modal>
          )
        })()}
        {/* 결제 기록 (1300) — 1차 수기 입력. 아래 목록은 실제 수금(2차 확인 · 직접 매칭)과 계산서 연결 */}
        {!canceled && <PayRecords orderId={String(id)} data={payRecords} outstanding={outstanding} onChanged={load}
          vendorId={(order.vendor_id as string | null) ?? null} contactId={(order.contact_id as string | null) ?? null} orderCardId={(order.card_id as string | null) ?? null} />}
        {/* 결제 기록 이력 (2026-11-30) — 입력 · 수정 · 삭제 · 취소 · 매칭 확정 · 해제, 지운 기록 포함(1311) */}
        <PayRecordLogs src={`/api/orders-portal/orders/${id}/pay-record-logs`} refreshKey={payRecords} />
        {/* 결제 안내 연락 기록 (1301) — 표시만. 입력은 결제 확인 › 결제 안내 대상 */}
        {payContacts.length > 0 && (
          <div className="mb-3 pb-3 border-b border-slate-200">
            <div className="text-xs font-semibold text-slate-800 mb-1">결제 안내 연락 기록</div>
            <div className="text-xs text-slate-700 leading-relaxed">
              {payContacts.slice(0, 5).map(c => (
                <div key={c.id}>
                  <span className="tabular-nums text-slate-500">{c.contact_date}</span>{' '}
                  {({ phone: '전화', sms: '문자', email: '메일', visit: '방문', etc: '기타' } as Record<string, string>)[c.method] ?? c.method} · {c.created_by_name ?? ''}
                  {c.memo ? ` — ${c.memo}` : ''}{c.promise_date ? <span className="text-amber-700"> (입금 약속 {c.promise_date})</span> : null}
                </div>
              ))}
              {payContacts.length > 5 && <div className="text-slate-500">외 {payContacts.length - 5}건</div>}
            </div>
          </div>
        )}
        {payRecords.available && <div className="text-xs font-semibold text-slate-800 mb-1.5">실제 수금 · 계산서</div>}
        {payments.matches.length === 0 && payments.invoices.length === 0 ? (
          <div className="text-xs text-slate-500 py-1.5">연결된 결제 내역이 아직 없습니다.</div>
        ) : (
          <div className="space-y-1.5 text-sm">
            {payments.matches.map(m => (
              <div key={m.id} className="flex items-center gap-2.5 flex-wrap">
                <span className="text-xs text-slate-500 tabular-nums w-20">{m.paid_date}</span>
                <span className={`inline-block whitespace-nowrap px-1.5 py-0.5 rounded text-xs font-medium ${
                  m.source_type === 'bank' ? 'bg-blue-50 text-blue-700'
                    : m.source_type === 'card' ? 'bg-violet-50 text-violet-700'
                      : m.source_type === 'prepay' ? 'bg-fuchsia-50 text-fuchsia-700 border border-fuchsia-200'
                        : 'bg-emerald-50 text-emerald-700'}`}>
                  {m.source_type === 'bank' ? '통장' : m.source_type === 'card' ? '카드' : m.source_type === 'prepay' ? '선결제' : '현금'}
                </span>
                <b className="tabular-nums">{won(m.amount)}원</b>
                {m.source && (
                  <span className="text-xs text-slate-600">
                    {m.source.label}
                    {m.source.total > 0 && m.source.total !== m.amount && (
                      <span className="text-slate-500"> — 원거래 {won(m.source.total)}원 중 이 주문 분배분</span>
                    )}
                  </span>
                )}
                {m.matched_by === 'auto' && <span className="text-xs text-slate-500">자동 매칭</span>}
                {m.record_id && <span className="text-xs px-1 py-0.5 rounded bg-green-50 text-green-700">결제 기록 매칭분</span>}
                {m.from_invoice && (
                  <span className="text-xs px-1 py-0.5 rounded bg-sky-50 text-sky-700 border border-sky-200"
                    title="연결된 계산서에 회계가 붙인 입금이 이 주문 수금으로 자동으로 넘어온 것입니다. 계산서 쪽에서 입금 연결을 풀거나 아래 계산서 연결을 해제하면 함께 풀립니다.">
                    계산서 입금에서 넘어옴
                  </span>
                )}
                {m.memo && <span className="text-xs text-slate-500">{m.memo}</span>}
                {canUnmatch && (m.source_type === 'bank' || m.source_type === 'card') && !m.from_invoice && m.amount > 0 && (
                  <button onClick={() => unmatchPayment(m.id, m.amount, m.source_type === 'bank' ? '통장 입금' : '카드 결제', !!m.record_id)}
                    className={btnCls('secondary', 'sm', 'ml-auto')}>매칭 해제</button>
                )}
                {m.source_type === 'prepay' && prepay?.can_use && (
                  <button onClick={() => releasePrepay(m.id, m.amount)}
                    className={btnCls('secondary', 'sm', 'ml-auto')}>해제</button>
                )}
              </div>
            ))}
            {payments.invoices.map(v => (
              <div key={v.id} className="flex items-center gap-2.5 flex-wrap">
                <span className="text-xs text-slate-500 tabular-nums w-20">{v.issue_date}</span>
                <span className="inline-block whitespace-nowrap px-1.5 py-0.5 rounded text-xs font-medium bg-amber-50 text-amber-700">계산서</span>
                <b className="tabular-nums">{won(v.amount)}원</b>
                {v.invoice_total != null && v.invoice_total !== v.amount && (
                  <span className="text-xs text-slate-500">발행 {won(v.invoice_total)}원 중 이 주문 분배분</span>
                )}
                {/* 취소(마이너스) 계산서는 입금을 받는 계산서가 아니다 — 금액 비교(0 >= 음수)로 '입금 완료'라고 나오던 것을 고침(2026-12-31) */}
                {(v.invoice_total ?? v.amount) < 0 ? (
                  <span className="text-xs text-slate-600">취소 계산서 — 입금 대상 아님</span>
                ) : (
                <span className={`text-xs ${
                  v.invoice_total != null && v.paid_sum >= v.invoice_total ? 'text-emerald-700'
                    : v.paid_sum > 0 ? 'text-amber-600' : 'text-slate-500'}`}>
                  {/* 계산서 자체의 입금 상태 — 주문의 결제 상태(위 머리)와 다른 것임이 드러나게 '계산서'를 붙인다 (2026-11-17) */}
                  {v.invoice_total != null && v.paid_sum >= v.invoice_total
                    ? `계산서 입금 완료${v.paid_last_date ? ` (${v.paid_last_date})` : ''}`
                    : v.paid_sum > 0 ? `계산서 부분 입금 ${won(v.paid_sum)}원` : '계산서 입금 대기'}
                </span>
                )}
                {invoiceLink?.can_link && (
                  <button onClick={() => unlinkInvoice(v.id, v.amount)}
                    title="이 주문과 계산서의 연결을 풉니다. 이 연결로 계산서 입금에서 넘어온 수금도 함께 풀리고, 직접 붙인 수금은 그대로 남습니다."
                    className={btnCls('secondary', 'sm', 'ml-auto')}>연결 해제</button>
                )}
              </div>
            ))}
          </div>
        )}
      </div>

      {/* 발주 (3단계) — direct 주문만. 업로드 주문은 기존 ERP에서 발주 완료된 건.
          취소 주문은 새 발주를 막기 위해 숨긴다 (기존 발주서는 발주서 이력에서 확인) */}
      {isDirect && showCost && !canceled && <PurchaseSection orderId={String(id)} />}

      {/* 완료 회신 (515) — 요청 건 · 상담자 ≠ 입력자 주문. 처리한 직원이 요청자 · 상담자에게 결과 회신 */}
      {reply?.target && !canceled && (
        <ReplyCard orderId={String(id)} reply={reply} onSaved={load} summary={{
          orderNo: String(order.order_no ?? ''),
          where: [order.bank_name, order.branch_name].filter(Boolean).join(' '),
          customer: String(order.manager_name ?? ''),
          total,
          ship: hasShip(order as Record<string, unknown>) ? shipText(order as Record<string, unknown>) : '',
        }} />
      )}

      {/* 변경 이력 (511) — 접이식: 누가·언제·무엇을 어떻게 바꿨는지 */}
      {editLogs.length > 0 && (
        <div className="bg-white border border-slate-300 rounded-xl p-4 mt-3">
          <button onClick={() => setShowLogs(v => !v)}
            className="text-sm font-bold text-slate-900 flex items-center gap-1.5">
            변경 이력 <span className="text-xs font-normal text-slate-500">{editLogs.length}건</span>
            <span className="text-slate-500 text-xs">{showLogs ? '▾' : '▸'}</span>
          </button>
          {showLogs && (
            <table className="w-full text-xs mt-2.5">
              <thead>
                <tr className="text-slate-500 border-b border-slate-200">
                  <th className="py-1.5 pr-3 text-left font-medium whitespace-nowrap">일시</th>
                  <th className="py-1.5 pr-3 text-left font-medium whitespace-nowrap">직원</th>
                  <th className="py-1.5 pr-3 text-left font-medium whitespace-nowrap">항목</th>
                  <th className="py-1.5 text-left font-medium">변경 내용</th>
                </tr>
              </thead>
              <tbody>
                {editLogs.map(l => (
                  <tr key={l.id} className="border-b border-slate-200 align-middle">
                    <td className="py-1.5 pr-3 tabular-nums text-slate-500 whitespace-nowrap">
                      {l.created_at.slice(0, 16).replace('T', ' ')}
                    </td>
                    <td className="py-1.5 pr-3 whitespace-nowrap">{l.employee_name ?? '-'}</td>
                    <td className="py-1.5 pr-3 whitespace-nowrap font-medium text-slate-800">{l.field_label}</td>
                    <td className="py-1.5 text-slate-700">
                      {l.before_text && l.after_text
                        ? <>{l.before_text} <span className="text-slate-400">→</span> {l.after_text}</>
                        : l.after_text ?? l.before_text ?? '-'}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
      )}

      {/* 수정 요청 이력 */}
      {requests.length > 0 && (
        <div className="bg-white border border-slate-300 rounded-xl p-4 mt-3">
          <div className="text-sm font-bold text-slate-900 mb-2">
            수정·취소 요청 이력 <span className="text-xs font-normal text-slate-500">과거 승인 제도 기록 — 현재는 취소·재등록 방식</span>
          </div>
          <div className="space-y-1.5">
            {requests.map(r => {
              const s = REQ_STATUS[r.status] ?? { label: r.status, cls: 'bg-slate-100 text-slate-600' }
              return (
                <div key={r.id} className="flex items-center gap-2.5 text-sm flex-wrap">
                  <span className={`inline-block whitespace-nowrap px-1.5 py-0.5 rounded text-xs font-medium ${s.cls}`}>{s.label}</span>
                  <span className="text-xs text-slate-500">{r.request_type === 'cancel' ? '취소' : '수정'}</span>
                  <span className="text-slate-800">{r.reason}</span>
                  {r.decision_memo && <span className="text-xs text-slate-500">→ {r.decision_memo}</span>}
                  <span className="text-xs text-slate-400 tabular-nums ml-auto">{r.created_at.slice(0, 10)}</span>
                </div>
              )
            })}
          </div>
        </div>
      )}
      {invoiceOpen && invoiceLink?.can_link && invoiceLink.vendor_id && (
        <InvoiceLinkModal vendorId={invoiceLink.vendor_id} vendorName={invoiceLink.vendor_name ?? ''} focusOrderId={String(id)}
          // 다시 불러오기는 창을 닫을 때만 — 불러오는 동안 화면이 '로딩 중'으로 바뀌어 창이 함께 닫히기 때문
          onClose={() => { setInvoiceOpen(false); load() }} onApplied={() => {}} />
      )}
    </div>
  )
}
