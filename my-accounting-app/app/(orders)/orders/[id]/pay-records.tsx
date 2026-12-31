'use client'

import { Fragment, useEffect, useRef, useState } from 'react'
import Link from 'next/link'
import { WR_STATUS_LABEL, payReqRecordMethod, type PayReqPayload, type WrRef, type WrStatus } from '@/lib/work-requests'
import ReasonPicker, { reasonReady, type ReasonValue } from '@/components/payments/ReasonPicker'
import { CARD_ENTRIES, CARD_ENTRY_LABEL, REC_VATS, REC_VAT_LABEL, kindLabel, type CardEntry, type RecVat } from '@/lib/payment-kind'

import { btnCls, fieldBox, labelCls } from '@/components/ui/kit'
import CardPicker from '@/components/customer-cards/card-picker'
import { confirmDialog, alertDialog } from '@/components/ui/confirm-dialog'
// 결제 기록 (1300, 2026-11-13 사용자 확정 — 시안 docs/mockups/결제처리_시안.html)
// 1차 수기 입력: 카드결제 / 계좌이체 / 계산서 발행. 기록만으로는 미수가 줄지 않는다('확인 대기').
// 2차 결제 확인(수금 · 정산 작업 › 결제 확인)에서 원본과 대조해 확정하면 미수가 줄고 기록은 잠긴다.
// 방식 · 과세 구분(1304, 2026-11-18): 카드 = 단말기 · 수기 + 과세 · 면세, 계산서 발행 = 과세 · 면세, 계좌이체 = 없음.
//   새 기록은 필수, 이전 기록은 '미기재'(수정 때 채울 수 있으나 강제하지 않음). 매칭된 미기재 기록은 원본에서 읽은 값을 옆에 보여 준다.
// 취소(1305, 2026-11-18): 실제로 실행한 결제를 되돌린 것 — 삭제와 다르다. 원 기록 아래에 취소 줄로 남기고(부분 취소 가능), 회계가 원본과 매칭한다.
//   취소 · 삭제는 사유 필수, 수정은 금액 · 수단 · 승인번호 · 주문 배분 · 구분을 바꿀 때 필수. 사유는 상태에 마우스를 올리면 보인다.
// 이 화면에서 통장 · 카드 원본 화면으로 가는 링크는 두지 않는다(주문 화면 → 회계 이동 불가 원칙).
// 결제 진행 요청(906, 2026-12-07): 주소에 ?payreq=<업무 요청 id> 로 들어오면 그 요청 내용(수단 · 방식 · 과세 구분 · 금액 · 카드)을 미리 채워 입력 칸을 연다.
//   이 주문에 열려 있는 결제 진행 요청을 한 줄로 보여 주고, 여기서 새 결제 진행 요청을 보낼 수도 있다. 기록을 저장하면 서버가 요청에 연결한다.

export type PayMethod = 'card' | 'transfer' | 'invoice'
export interface PayRecord {
  id: string; method: PayMethod; pay_date: string; amount: number
  approval_number: string | null; card_last4: string | null; depositor_name: string | null; due_date: string | null
  card_id?: string | null; card_name?: string | null   // 등록 카드 연결(122) — 이름만(번호는 싣지 않는다)
  memo: string | null; created_by_name: string | null; created_at: string
  confirmed_by_name: string | null; confirmed_at: string | null
  card_entry?: CardEntry | null; vat_kind?: RecVat | null; source_kind?: string | null
  cancels?: CancelLine[]; canceled?: number; reason_text?: string | null
  last_release?: { text: string; by: string | null; at: string } | null
  orders: { order_id: string; order_no: string | null; amount: number }[]
}
export interface CancelLine {
  id: string; amount: number; pay_date: string; reason_text: string | null
  created_by_name: string | null; created_at: string; confirmed_by_name: string | null; confirmed_at: string | null
  orders: { order_id: string; amount: number }[]
}
export interface PayRecordsData { available: boolean; kinds?: boolean; cancelable?: boolean; records: PayRecord[]; can_record: boolean }
interface Cand { order_id: string; order_no: string | null; order_date: string; customer_name: string; unpaid: number }

const METHODS: { key: PayMethod; label: string }[] = [
  { key: 'card', label: '카드결제' }, { key: 'transfer', label: '계좌이체' }, { key: 'invoice', label: '계산서 발행' },
]
const BADGE: Record<PayMethod, string> = {
  card: 'bg-violet-50 text-violet-700', transfer: 'bg-blue-50 text-blue-700', invoice: 'bg-indigo-50 text-indigo-700',
}
const SHORT: Record<PayMethod, string> = { card: '카드', transfer: '계좌이체', invoice: '계산서 발행' }
// 확인 해제 요청(907) — 무엇이 잘못됐나 (lib/work-request-release.ts RELEASE_ASK_REASONS 와 같게)
const RELEASE_REASONS = ['다른 주문의 결제였습니다', '금액을 잘못 적었습니다', '날짜를 잘못 적었습니다', '중복으로 적었습니다', '결제 수단을 잘못 골랐습니다', '기타']
// 결제 취소 저장 전 확인 체크 — 수단별 문구
const DID_IT: Record<PayMethod, string> = { card: '카드사 승인 취소를 실제로 마쳤습니다.', invoice: '홈택스에서 취소(마이너스) 계산서 발행을 실제로 마쳤습니다.', transfer: '고객에게 돈을 실제로 돌려보냈습니다.' }
const won = (n: number) => n.toLocaleString('ko-KR')
const num = (s: string) => Number(s.replace(/[^\d]/g, '')) || 0
const today = () => new Date(Date.now() + 9 * 3600000).toISOString().slice(0, 10)
const stamp = (iso: string) => {
  const d = new Date(new Date(iso).getTime() + 9 * 3600000).toISOString()
  return `${d.slice(5, 10)} ${d.slice(11, 16)}`
}

// 계산서 승인번호 입력 — 숫자만 받고(24자리까지) 8-8-8 구분 줄을 자동으로 넣는다 (2026-12-08 사용자 결정: 승인번호 칸은 숫자 외 입력 불가)
const fmtInvoiceApproval = (v: string) => { const d = v.replace(/\D/g, '').slice(0, 24); return [d.slice(0, 8), d.slice(8, 16), d.slice(16, 24)].filter(Boolean).join('-') }

export function clueOf(r: Pick<PayRecord, 'method' | 'approval_number' | 'card_last4' | 'depositor_name' | 'due_date'> & { card_name?: string | null }) {
  if (r.method === 'card') return [r.approval_number && `승인 ${r.approval_number}`, r.card_last4 && `카드 뒤 ${r.card_last4}${r.card_name ? `(${r.card_name})` : ''}`].filter(Boolean).join(' · ')
  if (r.method === 'transfer') return r.depositor_name ? `입금자 ${r.depositor_name}` : '입금자 미기재'
  return [r.approval_number && `계산서 승인 ${r.approval_number}`, r.due_date ? `입금 예정 ${r.due_date}` : '입금 예정일 미기재'].filter(Boolean).join(' · ')
}

export default function PayRecords({ orderId, data, outstanding, onChanged, vendorId = null, contactId = null, orderCardId = null }: {
  orderId: string; data: PayRecordsData; outstanding: number; onChanged: () => void
  vendorId?: string | null; contactId?: string | null   // 이 주문의 지점 · 고객 — 등록 카드 목록(122)
  orderCardId?: string | null                            // 주문서에서 골라 둔 결제 카드 — 새 카드 기록에 미리 선택
}) {
  const [open, setOpen] = useState(false)
  const [editId, setEditId] = useState<string | null>(null)
  const [method, setMethod] = useState<PayMethod>('card')
  const [payDate, setPayDate] = useState(today())
  const [approval, setApproval] = useState('')
  const [last4, setLast4] = useState('')
  const [cardId, setCardId] = useState<string | null>(null)        // 등록 카드(122) — 고르면 뒤 4자리는 그 카드 것
  const [cardTail, setCardTail] = useState<string | null>(null)   // 고른 카드의 뒤 4자리(번호 비공개 계정은 null — 서버가 채운다)
  const [cardTemp, setCardTemp] = useState(false)                  // 고른 카드가 이번 결제용 임시 카드인가(1318)
  const [keepCard, setKeepCard] = useState(false)                  // 이 카드로 다른 주문도 결제 — 저장해도 번호를 지우지 않는다(2026-12-22)
  const [cardHasNumber, setCardHasNumber] = useState(true)         // 고른 카드에 전체 번호가 등록돼 있는가
  const [cardUnknown, setCardUnknown] = useState(false)            // 단말기 결제 — 카드번호를 모름(전표의 뒤 4자리만)
  const [entry, setEntry] = useState<CardEntry | null>(null)
  const [vat, setVat] = useState<RecVat | null>(null)
  const [depositor, setDepositor] = useState('')
  const [dueDate, setDueDate] = useState('')
  const [memo, setMemo] = useState('')
  const [cands, setCands] = useState<Cand[]>([])
  const [alloc, setAlloc] = useState<Record<string, string>>({})   // 주문별 금액 (선택된 주문만 키가 있다)
  const [showOthers, setShowOthers] = useState(false)
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState<string | null>(null)
  const [reason, setReason] = useState<ReasonValue | null>(null)   // 수정 사유 (주요 항목을 바꿀 때만)
  // 취소 · 삭제 창 (기록 한 건에 대해 하나만 연다)
  const [act, setAct] = useState<{ type: 'cancel' | 'delete'; rec: PayRecord; lineId?: string } | null>(null)
  const [actReason, setActReason] = useState<ReasonValue | null>(null)
  const [cancelDate, setCancelDate] = useState(today())
  const [cancelFull, setCancelFull] = useState(true)
  const [cancelAlloc, setCancelAlloc] = useState<Record<string, string>>({})
  const [actBusy, setActBusy] = useState(false)
  const [actErr, setActErr] = useState<string | null>(null)
  // 결제 취소 오인 방지 (2026-12-16 사용자 결정 — 시안 docs/mockups/결제기록_취소_오인방지_시안.html)
  //  [결제 취소] → 먼저 상황을 묻는다: (가) 실제로 되돌림 → 취소 양식(실제로 마쳤다는 체크 필수) / (나) 잘못 적음 → 확인 전이면 수정 · 삭제, 확인됐으면 확인 해제 요청
  const [choose, setChoose] = useState<PayRecord | null>(null)
  const [chooseWrong, setChooseWrong] = useState(false)   // (나)를 골랐고 확인 전 기록 — 수정 · 삭제 안내
  const [didIt, setDidIt] = useState(false)
  const [rel, setRel] = useState<{ rec: PayRecord; to: { name: string; fallback: boolean } | null; open: { id: string; created_at: string; assignee: string | null } | null; loaded: boolean } | null>(null)
  const [relReason, setRelReason] = useState(RELEASE_REASONS[0])
  const [relEtc, setRelEtc] = useState('')
  const [relNote, setRelNote] = useState('')
  const [relBusy, setRelBusy] = useState(false)
  const [relMsg, setRelMsg] = useState<{ ok: boolean; text: string } | null>(null)

  // 이 주문 몫: 기록 금액 − 취소 줄 금액
  const canceledOf = (r: PayRecord, oid: string) => (r.cancels ?? []).reduce((s, c) => s + (c.orders.find(o => o.order_id === oid)?.amount ?? 0), 0)
  const pendingHere = data.records.filter(r => !r.confirmed_at)
    .reduce((s, r) => s + Math.max(0, (r.orders.find(o => o.order_id === orderId)?.amount ?? 0) - canceledOf(r, orderId)), 0)
  // 취소 대기(2026-12-23) — 확정된 카드 · 계산서 기록의 미확정 취소 줄. 취소 확정 전에는 미수가 0원이라, 다시 결제한 기록을 남길 수 있게 그만큼 더한다(서버 unpaidOfOrders 와 같은 규칙)
  const cancelWaitHere = data.records.filter(r => r.confirmed_at && r.method !== 'transfer')
    .reduce((s, r) => s + (r.cancels ?? []).filter(c => !c.confirmed_at).reduce((x, c) => x + (c.orders.find(o => o.order_id === orderId)?.amount ?? 0), 0), 0)
  const unpaidHere = Math.max(0, outstanding + cancelWaitHere - pendingHere)

  // 결제 진행 요청에서 넘어온 값 (906) — pre 가 있으면 새 기록 칸을 그 값으로 채운다
  const [fromReq, setFromReq] = useState<{ id: string; title: string } | null>(null)
  const [openReqs, setOpenReqs] = useState<{ id: string; title: string; status: string; requester: string | null; assignees: string[] }[]>([])
  const formRef = useRef<HTMLDivElement>(null)

  const openForm = async (rec?: PayRecord, pre?: { payload: PayReqPayload; refs: WrRef[]; cardId: string | null }) => {
    setErr(null); setEditId(rec?.id ?? null); setReason(null); setAct(null)
    if (!pre) setFromReq(null)
    setMethod(rec?.method ?? (pre ? payReqRecordMethod(pre.payload.method).method : 'card')); setPayDate(rec?.pay_date ?? today())
    // 승인번호는 숫자만(2026-12-08) — 예전에 글자가 섞여 저장된 기록을 열면 숫자만 남겨 보여 준다
    setApproval(rec?.method === 'invoice' ? fmtInvoiceApproval(rec.approval_number ?? '') : (rec?.approval_number ?? '').replace(/\D/g, '')); setLast4(rec?.card_last4 ?? '')
    setCardId(rec ? rec.card_id ?? null : pre?.cardId ?? orderCardId); setCardTail(null); setCardHasNumber(true); setCardUnknown(false); setCardTemp(false); setKeepCard(false)
    setEntry(rec?.card_entry ?? (pre ? payReqRecordMethod(pre.payload.method).entry : null)); setVat(rec?.vat_kind ?? pre?.payload.vat_kind ?? null)
    setDepositor(rec?.depositor_name ?? ''); setDueDate(rec?.due_date ?? ''); setMemo(rec?.memo ?? '')
    setOpen(true)
    const res = await fetch(`/api/orders-portal/orders/${orderId}/pay-records${rec ? `?exclude=${rec.id}` : ''}`)
    const json = await res.json().catch(() => ({}))
    if (!res.ok) { setErr(json.error ?? '주문 목록을 불러오지 못했습니다.'); setCands([]); return }
    const list = (json.orders ?? []) as Cand[]
    setCands(list)
    if (rec) {
      setAlloc(Object.fromEntries(rec.orders.map(o => [o.order_id, String(o.amount)])))
      setShowOthers(rec.orders.length > 1)
    } else if (pre) {
      // 요청에 묶인 주문 중 함께 기록할 수 있는 것만, 요청 금액과 미결제 금액 중 작은 쪽으로
      const next: Record<string, string> = {}
      for (const ref of pre.refs) {
        const c = list.find(x => x.order_id === ref.ref_id)
        if (c && c.unpaid > 0) next[c.order_id] = String(Math.min(c.unpaid, ref.amount ?? c.unpaid))
      }
      if (!(orderId in next)) { const me = list.find(c => c.order_id === orderId); next[orderId] = String(me?.unpaid ?? 0) }
      setAlloc(next); setShowOthers(Object.keys(next).length > 1)
    } else {
      const me = list.find(c => c.order_id === orderId)
      setAlloc({ [orderId]: String(me?.unpaid ?? 0) }); setShowOthers(false)
    }
  }

  // 이 주문에 열려 있는 결제 진행 요청 (906 미적용 · 권한 없음이면 조용히 비움)
  useEffect(() => {
    let alive = true
    fetch(`/api/work-requests/orders?open=${orderId}`, { cache: 'no-store' }).then(r => r.ok ? r.json() : null)
      .then(j => { if (alive && j?.requests) setOpenReqs(j.requests) }).catch(() => null)
    return () => { alive = false }
  }, [orderId, data.records.length])

  // ?payreq=<업무 요청 id> — 요청에서 "결제 기록 입력"으로 들어온 경우 한 번만 미리 채워 연다
  const prefilled = useRef(false)
  useEffect(() => {
    if (prefilled.current || !data.available || !data.can_record) return
    const reqId = new URLSearchParams(window.location.search).get('payreq')
    if (!reqId) return
    prefilled.current = true
    ;(async () => {
      const res = await fetch(`/api/work-requests/${reqId}`, { cache: 'no-store' })
      const j = await res.json().catch(() => null)
      const row = j?.row as { id: string; title: string; kind?: string; payload?: PayReqPayload | null; refs?: WrRef[]; card_id?: string | null } | undefined
      if (!res.ok || !row || row.kind !== 'payment' || !row.payload) return
      setFromReq({ id: row.id, title: row.title })
      await openForm(undefined, { payload: row.payload, refs: row.refs ?? [], cardId: row.card_id ?? null })
      formRef.current?.scrollIntoView({ behavior: 'smooth', block: 'center' })
    })()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [data.available, data.can_record])

  const total = Object.values(alloc).reduce((s, v) => s + num(v), 0)
  const picked = cands.filter(c => c.order_id in alloc)
  const others = cands.filter(c => !(c.order_id in alloc))

  // 수정 사유가 필요한 변경인가 — 금액 · 수단 · 승인번호 · 주문 배분 · 구분 (메모 · 날짜 · 입금자만 고치면 받지 않는다)
  const editing = editId ? data.records.find(r => r.id === editId) ?? null : null
  const majorChanged = !!editing && !!data.cancelable && (
    editing.method !== method || editing.amount !== total
    || (editing.approval_number ?? '').replace(/\D/g, '') !== (method === 'transfer' ? '' : approval.replace(/\D/g, ''))
    || (editing.card_entry ?? null) !== (method === 'card' ? entry : null)
    || (editing.vat_kind ?? null) !== (method === 'transfer' ? null : vat)
    || editing.orders.length !== Object.values(alloc).filter(v => num(v) > 0).length
    || editing.orders.some(o => num(alloc[o.order_id] ?? '') !== o.amount))

  const openAct = (type: 'cancel' | 'delete', rec: PayRecord, lineId?: string) => {
    setOpen(false); setChoose(null); setRel(null); setAct({ type, rec, lineId }); setActReason(null); setActErr(null); setDidIt(false)
    setCancelDate(today()); setCancelFull(true)
    setCancelAlloc(Object.fromEntries(rec.orders.map(o => [o.order_id, String(Math.max(0, o.amount - canceledOf(rec, o.order_id)))])))
  }
  const submitAct = async () => {
    if (!act) return
    setActBusy(true); setActErr(null)
    const base = `/api/orders-portal/orders/${orderId}/pay-records`
    const res = act.type === 'cancel'
      ? await fetch(`${base}?cancel_of=${act.rec.id}`, {
          method: 'POST', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            cancel_date: cancelDate, full: cancelFull, reason: actReason,
            allocations: Object.entries(cancelAlloc).map(([order_id, v]) => ({ order_id, amount: num(v) })).filter(a => a.amount > 0),
          }),
        })
      : await fetch(`${base}?record_id=${act.lineId ?? act.rec.id}`, {
          method: 'DELETE', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ reason: actReason }),
        })
    const json = await res.json().catch(() => ({}))
    setActBusy(false)
    if (!res.ok) { setActErr(json.error ?? '처리 실패'); return }
    setAct(null); onChanged()
  }

  const submit = async () => {
    setBusy(true); setErr(null)
    const body = {
      ...(majorChanged ? { reason } : {}),
      method, pay_date: payDate, amount: total,
      card_entry: method === 'card' ? entry : null, vat_kind: method === 'transfer' ? null : vat,
      approval_number: approval, card_last4: last4, card_id: method === 'card' ? cardId : null, card_unknown: method === 'card' && !cardId && cardUnknown, keep_card: method === 'card' && !!cardId && cardTemp && keepCard, depositor_name: depositor, due_date: dueDate || null, memo,
      allocations: Object.entries(alloc).map(([order_id, v]) => ({ order_id, amount: num(v) })).filter(a => a.amount > 0),
    }
    const res = await fetch(`/api/orders-portal/orders/${orderId}/pay-records${editId ? `?record_id=${editId}` : ''}`, {
      method: editId ? 'PATCH' : 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
    })
    const json = await res.json().catch(() => ({}))
    setBusy(false)
    if (!res.ok) { setErr(json.error ?? '저장 실패'); return }
    setOpen(false); onChanged()
  }

  const openChoose = (r: PayRecord) => { setOpen(false); setAct(null); setRel(null); setRelMsg(null); setChooseWrong(false); setChoose(r) }
  const openRelease = async (r: PayRecord) => {
    setOpen(false); setAct(null); setChoose(null); setRelMsg(null); setRelReason(RELEASE_REASONS[0]); setRelEtc(''); setRelNote('')
    setRel({ rec: r, to: null, open: null, loaded: false })
    const res = await fetch(`/api/orders-portal/orders/${orderId}/pay-records?release_to=${r.id}`, { cache: 'no-store' })
    const j = await res.json().catch(() => ({}))
    setRel({ rec: r, to: j.assignee ?? null, open: j.open ?? null, loaded: true })
  }
  const sendRelease = async () => {
    if (!rel) return
    const reasonText = relReason === '기타' ? relEtc.trim() : relReason
    if (!reasonText) return
    setRelBusy(true); setRelMsg(null)
    const res = await fetch(`/api/orders-portal/orders/${orderId}/pay-records?release_request=${rel.rec.id}`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ reason: reasonText, note: relNote.trim() || null }),
    })
    const j = await res.json().catch(() => ({}))
    setRelBusy(false)
    if (!res.ok) { setRelMsg({ ok: false, text: j.error ?? '요청을 보내지 못했습니다.' }); return }
    setRelMsg({ ok: true, text: j.existing ? `이미 보낸 요청이 있습니다 — ${j.assignee || '담당자'}님이 처리하면 알림이 옵니다.` : `${j.assignee}님에게 확인 해제를 요청했습니다. 해제되면 알림이 오고, 그때 이 기록을 고치거나 지울 수 있습니다.` })
    setRel(r => r ? { ...r, open: { id: j.id, created_at: new Date().toISOString(), assignee: j.assignee ?? null } } : r)
  }

  const remove = async (r: PayRecord) => {
    if (data.cancelable) { openAct('delete', r); return }   // 1305 적용 뒤에는 사유를 받는다
    if (!(await confirmDialog(`${SHORT[r.method]} ${won(r.amount)}원 결제 기록을 삭제할까요?${r.orders.length > 1 ? `\n주문 ${r.orders.length}건에 걸친 기록이며 모두에서 지워집니다.` : ''}`))) return
    const res = await fetch(`/api/orders-portal/orders/${orderId}/pay-records?record_id=${r.id}`, { method: 'DELETE' })
    const json = await res.json().catch(() => ({}))
    if (!res.ok) { await alertDialog(json.error ?? '삭제 실패'); return }
    onChanged()
  }

  if (!data.available) return null   // 1300 미적용 — 기존 화면 그대로

  const kinds = !!data.kinds
  // 새 기록은 구분 필수. 이전 기록(미기재) 수정은 비워 둬도 저장된다 — 판정은 아래 blockList
  // 카드 결제 기록은 결제 카드(카드번호 전체 · 유효기간 등록) 필수 (2026-12-04 사용자 결정) — 번호는 고객 카드 목록에 암호화 저장, 기록에는 연결만.
  // 예외: 단말기 결제인데 카드번호를 모르면 체크하고 전표의 뒤 4자리만. 이전 기록 수정은 그대로 저장된다.
  const canPickCard = !!(vendorId || contactId)
  const unknownOk = method === 'card' && !cardId && cardUnknown && entry === 'terminal' && /^\d{4}$/.test(last4)
  // 보관 동의가 없거나 자동 파기된 카드는 가려진 번호만 있다(1315) — 그런 카드도 결제 기록에는 연결할 수 있다
  const cardNeeded = method === 'card' && !editId && !cardId && !unknownOk
  const cardNeedText = !cardNeeded ? undefined
    : cardUnknown && entry === 'terminal' ? '전표의 카드 뒤 4자리를 입력하세요'
        : '결제 카드를 고르거나 새 카드 입력으로 카드번호 전체 · 유효기간을 입력하세요'
  // 지금 저장할 수 없는 이유 — 없으면 저장 가능
  const blockList = [
    kinds && !editId && method === 'card' && !entry ? '카드 결제 방식(단말기 · 수기)' : null,
    kinds && !editId && method !== 'transfer' && !vat ? '과세 구분(과세 · 면세)' : null,
    cardNeeded ? (cardUnknown && entry === 'terminal' ? '전표의 카드 뒤 4자리' : '결제 카드') : null,
    total <= 0 ? '주문별 금액' : null,
    majorChanged && !reasonReady(reason) ? '수정 사유' : null,
  ].filter(Boolean)
  const blockText = blockList.length ? `저장하려면 ${blockList.join(' · ')}을(를) 입력하세요` : null
  const pick = <T extends string>(cur: T | null, list: T[], label: Record<T, string>, set: (v: T) => void) => (
    <div className="flex gap-1">
      {list.map(v => (
        <button key={v} type="button" onClick={() => set(v)}
          className={`px-3 py-1.5 rounded-lg text-xs border ${cur === v ? 'bg-slate-900 text-white border-slate-900 font-semibold' : 'bg-white border-slate-400 text-slate-700 hover:bg-slate-50'}`}>
          {label[v]}
        </button>
      ))}
    </div>
  )

  const inputCls = fieldBox()

  return (
    <div className="mb-3 pb-3 border-b border-slate-200">
      <div className="flex items-center gap-2 flex-wrap mb-2">
        <span className="text-xs font-semibold text-slate-800">결제 기록</span>
        <span className="text-xs text-slate-500">결제한 내용을 적어 두면 회계에서 실제 입금 · 카드 매출과 매칭합니다</span>
        {pendingHere > 0 && (
          <span className="text-xs px-2 py-0.5 rounded-lg bg-amber-50 border border-amber-200 text-amber-800">
            매칭 대기 <b className="tabular-nums">{won(pendingHere)}원</b>
          </span>
        )}
        {data.can_record && !open && (
          <span className="ml-auto flex items-center gap-1.5">
            {unpaidHere > 0 && <Link href={`/me/requests/new?kind=payment&order=${orderId}`} className="text-xs px-2.5 py-1 rounded-lg border border-slate-400 bg-white text-slate-800 hover:bg-slate-50"
              title="다른 직원에게 이 주문의 결제를 부탁합니다(업무 요청)">결제 진행 요청</Link>}
            <button onClick={() => openForm()} disabled={unpaidHere <= 0}
              title={unpaidHere <= 0 ? '미결제 금액이 없습니다 (수금 완료이거나 이미 전액 기록됨)' : undefined}
              className="text-xs px-2.5 py-1 rounded-lg bg-slate-900 text-white font-semibold hover:bg-slate-700 disabled:opacity-40">
              결제 기록 추가
            </button>
          </span>
        )}
      </div>

      {openReqs.length > 0 && (
        <div className="mb-2 flex flex-wrap gap-x-3 gap-y-1 text-xs">
          {openReqs.map(q => (
            <Link key={q.id} href={`/me/requests/${q.id}`} className="px-2 py-0.5 rounded-lg bg-amber-50 border border-amber-200 text-amber-800 hover:bg-amber-100"
              title={q.title}>결제 진행 요청 중 — {q.requester ?? ''} → {q.assignees.join(' · ') || '담당자'} ({WR_STATUS_LABEL[q.status as WrStatus] ?? q.status})</Link>
          ))}
        </div>
      )}

      {open && (
        <div ref={formRef} className="mb-3 p-3 rounded-xl border border-slate-400 bg-slate-50">
          {fromReq && !editId && (
            <div className="mb-2 px-2.5 py-1.5 rounded-lg bg-blue-50 border border-blue-200 text-xs text-blue-800">
              결제 진행 요청에서 미리 채웠습니다 — <Link href={`/me/requests/${fromReq.id}`} className="underline">{fromReq.title}</Link>. 승인번호 등 나머지를 적고 저장하면 요청에 연결됩니다.
            </div>
          )}
          {cancelWaitHere > 0 && !editId && (
            <div className="mb-2 px-2.5 py-1.5 rounded-lg bg-amber-50 border border-amber-300 text-xs text-amber-900">
              취소 대기 <b className="tabular-nums">{won(cancelWaitHere)}원</b>이 있습니다 — 그만큼 다시 결제한 기록을 남길 수 있습니다. 미수는 회계가 취소를 확정하면 되살아나고, 이 기록은 그 뒤에 매칭됩니다.
            </div>
          )}
          <div className="flex gap-1 flex-wrap mb-3">
            {METHODS.map(m => (
              <button key={m.key} type="button" onClick={() => { if (m.key !== method) setApproval(''); setMethod(m.key) }}
                className={`px-3 py-1.5 rounded-lg text-xs border ${method === m.key ? 'bg-slate-900 text-white border-slate-900 font-semibold' : 'bg-white border-slate-400 text-slate-700 hover:bg-slate-50'}`}>
                {m.label}
              </button>
            ))}
          </div>
          {kinds && method !== 'transfer' && (
            <div className="mb-3 p-2.5 rounded-lg border border-slate-300 bg-white">
              <div className="flex gap-x-6 gap-y-2 flex-wrap">
                {method === 'card' && (
                  <div>
                    <label className={labelCls}>카드 결제 방식{!editId && <span className="text-red-600"> *</span>}</label>
                    {pick(entry, CARD_ENTRIES, CARD_ENTRY_LABEL, setEntry)}
                  </div>
                )}
                <div>
                  <label className={labelCls}>과세 구분{!editId && <span className="text-red-600"> *</span>}</label>
                  {pick(vat, REC_VATS, REC_VAT_LABEL, setVat)}
                </div>
              </div>
              <div className="mt-1.5 text-xs text-slate-500">
                {method === 'card'
                  ? '단말기 = 카드 단말기로 결제 · 수기 = 카드번호를 받아 결제 창구에서 입력. 과세와 면세 품목이 섞여 결제가 둘로 나뉘었으면 기록도 두 건으로 남깁니다.'
                  : '과세 = 세금계산서 · 면세 = 계산서. 둘 다 발행했으면 기록도 두 건으로 남깁니다.'}
                {' '}실제 결제(발행)와 구분이 다르면 매칭되지 않습니다.
              </div>
            </div>
          )}
          <div className="grid grid-cols-2 lg:grid-cols-4 gap-2.5 mb-2.5">
            <div>
              <label className={labelCls}>{method === 'invoice' ? '발행일' : '결제일'}</label>
              <input type="date" value={payDate} onChange={e => setPayDate(e.target.value)} className={inputCls} />
            </div>
            {method === 'card' && (<>
              <div>
                <label className={labelCls}>승인번호</label>
                <input value={approval} onChange={e => setApproval(e.target.value.replace(/\D/g, '').slice(0, 20))} inputMode="numeric" autoComplete="off" placeholder="숫자만 (카드 전표의 승인번호)" className={inputCls} />
              </div>
              <div>
                <label className={labelCls}>카드 뒤 4자리{cardId && <span className="font-normal text-slate-500"> 자동</span>}</label>
                {cardId
                  ? <input value={cardTail ?? ''} readOnly placeholder="등록 카드에서 자동" className={fieldBox({ kind: 'auto' })} />
                  : (editId || (cardUnknown && entry === 'terminal'))
                    ? <input value={last4} onChange={e => setLast4(e.target.value.replace(/\D/g, '').slice(0, 4))} inputMode="numeric" placeholder="0000" className={inputCls} />
                    : <input value="" readOnly placeholder="결제 카드에서 자동" className={fieldBox({ kind: 'auto' })} />}
              </div>
            </>)}
            {method === 'card' && (
              <div className="col-span-2 lg:col-span-4">
                <label className={labelCls}>결제 카드{!editId && <span className="text-red-600"> *</span>} <span className="font-normal text-slate-500">등록된 카드를 고르거나 &quot;새 카드 입력 …&quot;으로 카드번호 전체 · 유효기간을 입력합니다(고객 카드 목록에 암호화 저장 — 결제 기록에는 연결만). 고르면 뒤 4자리가 자동으로 들어갑니다</span></label>
                {canPickCard
                  ? <CardPicker vendorId={vendorId ?? null} contactId={contactId ?? null} value={cardId} onChange={setCardId} from="payrecord" autoReveal
                      onPicked={c => { setCardTail(c?.masked ? c.masked.replace(/\D/g, '').slice(-4) : null); setCardHasNumber(c ? c.has_number : true); setCardTemp(c?.keep === 'temp'); if (c?.keep !== 'temp') setKeepCard(false) }} />
                  : <div className="text-xs text-amber-700">이 주문에 매출처 · 고객이 연결돼 있지 않아 카드를 등록할 수 없습니다 — 주문에 매출처를 먼저 연결하세요.</div>}
                {!cardId && !editId && (
                  <label className={`mt-1.5 flex items-center gap-1.5 text-xs ${entry === 'terminal' ? 'text-slate-800' : 'text-slate-500'}`}>
                    <input type="checkbox" checked={cardUnknown && entry === 'terminal'} disabled={entry !== 'terminal'} onChange={e => setCardUnknown(e.target.checked)} />
                    카드번호를 모름 — 단말기 결제(전표의 뒤 4자리만 입력){entry !== 'terminal' && ' · 결제 방식이 단말기일 때만'}
                  </label>
                )}
                {cardId && cardTemp && (
                  <label className="mt-1.5 flex items-start gap-1.5 text-xs text-slate-800">
                    <input type="checkbox" className="mt-0.5" checked={keepCard} onChange={e => setKeepCard(e.target.checked)} />
                    <span>이 카드로 다른 주문도 결제합니다 — 저장해도 카드번호를 지우지 않음 <span className="text-slate-500">(임시 기한이 되면 자동으로 지워집니다. 마지막 주문을 결제할 때는 체크하지 마세요)</span></span>
                  </label>
                )}
                {cardNeedText && <div className="mt-1 text-xs text-red-700">{cardNeedText}</div>}
                {cardId && !cardHasNumber && <div className="mt-1 text-xs text-amber-700">이 카드는 전체 번호가 없습니다(결제 뒤 지웠거나 기한이 지남) — 결제에 쓸 번호는 고객에게 다시 받아 &quot;새 카드 입력 …&quot;으로 등록하세요.</div>}
              </div>
            )}
            {method === 'transfer' && (
              <div className="col-span-2">
                <label className={labelCls}>입금자명</label>
                <input value={depositor} onChange={e => setDepositor(e.target.value)} placeholder="통장에 찍히는 이름 (모르면 비워 두기)" className={inputCls} />
              </div>
            )}
            {method === 'invoice' && (
              <div>
                <label className={labelCls}>계산서 승인번호 (선택)</label>
                <input value={approval} onChange={e => setApproval(fmtInvoiceApproval(e.target.value))} inputMode="numeric" autoComplete="off" placeholder="숫자 24자리 (구분 줄은 자동)" className={inputCls} />
              </div>
            )}
            {method === 'invoice' && (
              <div>
                <label className={labelCls}>입금 예정일 (선택)</label>
                <input type="date" value={dueDate} onChange={e => setDueDate(e.target.value)} className={inputCls} />
              </div>
            )}
          </div>
          <div className="mb-2.5">
            <label className={labelCls}>메모</label>
            <input value={memo} onChange={e => setMemo(e.target.value)} placeholder="예: 2차분. 잔액은 다음 주 이체 예정" className={inputCls} />
          </div>

          <label className={labelCls}>주문별 금액 — 합계가 결제 금액이 됩니다</label>
          <div className="rounded-lg border border-slate-300 bg-white divide-y divide-slate-200">
            {picked.map(c => (
              <div key={c.order_id} className="flex items-center gap-2 px-2.5 py-1.5 text-sm flex-wrap">
                <b className="tabular-nums">{c.order_no ?? '-'}</b>
                {c.order_id !== orderId && <span className="text-xs text-slate-600 truncate max-w-[12rem]">{c.customer_name}</span>}
                <span className="text-xs text-slate-500">미결제 {won(c.unpaid)}</span>
                <span className="ml-auto flex items-center gap-1.5">
                  <input value={alloc[c.order_id] ? won(num(alloc[c.order_id])) : ''} inputMode="numeric"
                    onChange={e => setAlloc(a => ({ ...a, [c.order_id]: e.target.value.replace(/[^\d]/g, '') }))}
                    className="w-28 border border-amber-300 bg-amber-50 rounded-lg px-2 py-1 text-sm text-right font-semibold tabular-nums focus:outline-none focus:ring-2 focus:ring-slate-900" />
                  <button type="button" onClick={() => setAlloc(a => ({ ...a, [c.order_id]: String(c.unpaid) }))}
                    className={btnCls('secondary', 'sm')}>전액</button>
                  {c.order_id !== orderId && (
                    <button type="button" onClick={() => setAlloc(a => { const n = { ...a }; delete n[c.order_id]; return n })}
                      className={btnCls('secondary', 'sm')}>빼기</button>
                  )}
                </span>
              </div>
            ))}
          </div>
          <div className="flex items-center gap-2 mt-2 flex-wrap">
            {others.length > 0 && (
              <button type="button" onClick={() => setShowOthers(v => !v)}
                className={btnCls('secondary', 'sm')}>
                {showOthers ? '다른 주문 접기' : `같은 매출처의 다른 주문 추가 (${others.length}건)`}
              </button>
            )}
            <span className="ml-auto text-sm text-slate-800">결제 금액 <b className="tabular-nums">{won(total)}원</b>
              {picked.length > 1 && <span className="text-xs text-slate-500"> · 주문 {picked.length}건</span>}</span>
          </div>
          {showOthers && others.length > 0 && (
            <div className="mt-2 rounded-lg border border-slate-300 bg-white divide-y divide-slate-200 max-h-48 overflow-y-auto">
              {others.map(c => (
                <button key={c.order_id} type="button" onClick={() => setAlloc(a => ({ ...a, [c.order_id]: String(c.unpaid) }))}
                  className="w-full flex items-center gap-2 px-2.5 py-1.5 text-sm text-left hover:bg-slate-50">
                  <b className="tabular-nums">{c.order_no ?? '-'}</b>
                  <span className="text-xs text-slate-500 tabular-nums">{c.order_date}</span>
                  <span className="text-xs text-slate-600 truncate">{c.customer_name}</span>
                  <span className="ml-auto text-xs text-slate-700 tabular-nums">미결제 {won(c.unpaid)}</span>
                </button>
              ))}
            </div>
          )}
          <div className="mt-2 text-xs text-slate-500">
            카드번호 전체 · 유효기간은 적지 않습니다(승인번호와 뒤 4자리로 대조). 기록만으로는 미수가 줄지 않고, 매칭된 뒤에 줄어듭니다.
          </div>
          {majorChanged && (
            <div className="mt-2.5 p-2.5 rounded-lg border border-amber-200 bg-amber-50">
              <ReasonPicker kind="update" value={reason} onChange={setReason} label="수정 사유 — 금액 · 수단 · 승인번호 · 주문 배분 · 구분을 바꿀 때 필요합니다" />
            </div>
          )}
          {err && <div className="mt-1.5 text-xs text-red-600">{err}</div>}
          {/* 저장 버튼이 꺼져 있는 이유를 항상 글로 보여 준다(2026-12-22 — 마우스를 올려야만 보여 원인을 알 수 없다는 피드백) */}
          {blockText && <div className="mt-2 text-right text-xs font-semibold text-red-700">{blockText}</div>}
          <div className="flex justify-end gap-2 mt-2.5">
            <button onClick={() => setOpen(false)} className="px-3 py-1.5 border border-slate-400 rounded-lg text-sm bg-white">취소</button>
            <button onClick={submit} disabled={busy || !!blockText}
              title={blockText ?? undefined}
              className="px-3 py-1.5 rounded-lg text-sm bg-slate-900 text-white font-semibold hover:bg-slate-700 disabled:opacity-40">
              {busy ? '저장 중...' : editId ? '기록 수정' : '기록 저장'}
            </button>
          </div>
        </div>
      )}

      {choose && (
        <div className="mb-3 p-3 rounded-xl border border-slate-400 bg-white">
          <div className="flex items-center gap-2 flex-wrap mb-2">
            <b className="text-sm text-slate-900">결제 취소 — 어떤 상황인가요?</b>
            <span className="text-xs text-slate-700">{SHORT[choose.method]} {choose.pay_date} · {clueOf(choose)} · {won(choose.amount)}원 · {choose.confirmed_at ? '매칭 완료' : '매칭 대기'}</span>
          </div>
          {/* 2026-12-31 — 주문을 고치려고(취소 · 재등록) 결제 취소를 누른 사례 안내 */}
          <div className="mb-2 px-3 py-2 rounded-lg border border-slate-300 bg-slate-50 text-xs text-slate-800">
            주문 내용(품목 · 금액 · 매입가)을 고치려는 것이라면 <b>결제 취소가 필요 없습니다</b> — 위쪽 [취소·재등록]을 누르면 결제 기록과 매칭이 새 주문으로 그대로 옮겨집니다.
          </div>
          <button type="button" onClick={() => openAct('cancel', choose)}
            className="block w-full text-left mb-2 px-3 py-2.5 rounded-xl border-2 border-orange-300 bg-orange-50 hover:border-orange-500">
            <b className="block text-sm text-slate-900">(가) 고객 결제를 실제로 되돌렸습니다</b>
            <span className="text-xs text-slate-700">카드사에 승인 취소를 했다 · 홈택스에서 취소(마이너스) 계산서를 발행했다 · 고객에게 돈을 돌려보냈다 → 결제 취소 기록을 남깁니다(기록은 지워지지 않고 취소 줄이 붙습니다).</span>
          </button>
          <button type="button" onClick={() => { if (choose.confirmed_at) openRelease(choose); else setChooseWrong(true) }}
            className="block w-full text-left px-3 py-2.5 rounded-xl border-2 border-blue-300 bg-blue-50 hover:border-blue-500">
            <b className="block text-sm text-slate-900">(나) 기록을 잘못 적었습니다 · 지우고 다시 쓰려고 합니다</b>
            <span className="text-xs text-slate-700">금액 · 날짜 · 주문을 잘못 골랐다 · 다른 주문의 결제였다 · 중복으로 적었다 → 결제는 그대로입니다. 결제 취소가 아니라 수정 · 삭제입니다.</span>
          </button>
          {chooseWrong && (() => {
            const orig = choose
            return (
              <div className="mt-2 px-3 py-2 rounded-lg border border-blue-300 bg-white text-sm text-slate-900 flex items-center gap-2 flex-wrap">
                <span>이 기록은 아직 확인 전이라 바로 고치거나 지울 수 있습니다.</span>
                <span className="flex-1" />
                <button onClick={() => { setChoose(null); openForm(orig) }} className={btnCls('secondary', 'sm')}>수정</button>
                <button onClick={() => { setChoose(null); remove(orig) }} className={btnCls('secondary', 'sm')}>삭제</button>
              </div>
            )
          })()}
          <div className="flex justify-end mt-2"><button onClick={() => setChoose(null)} className="px-3 py-1.5 border border-slate-400 rounded-lg text-sm bg-white">닫기</button></div>
        </div>
      )}

      {rel && (
        <div className="mb-3 p-3 rounded-xl border border-blue-300 bg-blue-50">
          <div className="flex items-center gap-2 flex-wrap mb-2">
            <b className="text-sm text-slate-900">잘못 입력 — 확인 해제 요청</b>
            <span className="text-xs text-slate-700">{SHORT[rel.rec.method]} {rel.rec.pay_date} · {clueOf(rel.rec)} · {won(rel.rec.amount)}원</span>
          </div>
          <div className="mb-2 px-3 py-2 rounded-lg border border-slate-300 bg-white text-sm text-slate-900 leading-relaxed">
            이 기록은 <b>{rel.rec.confirmed_by_name ?? '시스템'}</b>{rel.rec.confirmed_by_name ? ' 님이' : '이'} {rel.rec.confirmed_at ? rel.rec.confirmed_at.slice(5, 16).replace('T', ' ') : ''}에 확인(매칭 완료)해서 잠겨 있습니다. 확인을 풀어야 수정 · 삭제할 수 있습니다.
            <div className="text-slate-700">받는 사람: {!rel.loaded ? '확인 중…' : rel.to ? <><b>{rel.to.name}</b>{rel.to.fallback ? ' (이 기록을 확인한 사람에게 보낼 수 없어 대신 받는 사람)' : ' (이 기록을 확인한 사람)'}</> : '찾지 못함 — ERP 담당에게 알려 주세요'}</div>
          </div>
          {rel.open ? (
            <div className="px-3 py-2 rounded-lg border border-amber-300 bg-amber-50 text-sm text-amber-900">
              이미 보낸 확인 해제 요청이 있습니다({rel.open.created_at.slice(5, 16).replace('T', ' ')} · {rel.open.assignee ?? ''}). <Link href={`/me/requests/${rel.open.id}`} className="underline">요청 보기</Link>
            </div>
          ) : (<>
            <label className={labelCls}>무엇이 잘못됐나요? <span className="text-red-600">*</span></label>
            <select value={relReason} onChange={e => setRelReason(e.target.value)} className={`${fieldBox({ kind: 'pick' })} mb-2`}>
              {RELEASE_REASONS.map(x => <option key={x} value={x}>{x === '기타' ? '기타 (직접 입력)' : x}</option>)}
            </select>
            {relReason === '기타' && <input value={relEtc} onChange={e => setRelEtc(e.target.value)} placeholder="무엇이 잘못됐는지 적어 주세요" className={`${fieldBox()} mb-2`} />}
            <label className={labelCls}>바르게는 (선택)</label>
            <input value={relNote} onChange={e => setRelNote(e.target.value)} placeholder="예: D261123-007 주문 결제입니다 / 금액 110,000원" className={fieldBox()} />
          </>)}
          {relMsg && <div className={`mt-2 text-xs ${relMsg.ok ? 'text-emerald-800' : 'text-red-600'}`}>{relMsg.text}</div>}
          <div className="flex justify-end gap-2 mt-2.5">
            <button onClick={() => setRel(null)} className="px-3 py-1.5 border border-slate-400 rounded-lg text-sm bg-white">닫기</button>
            {!rel.open && <button onClick={sendRelease} disabled={relBusy || !rel.loaded || !rel.to || (relReason === '기타' && !relEtc.trim())}
              className="px-3 py-1.5 rounded-lg text-sm bg-slate-900 text-white font-semibold hover:bg-slate-700 disabled:opacity-40">{relBusy ? '보내는 중…' : '요청 보내기'}</button>}
          </div>
        </div>
      )}

      {act && (() => {
        const line = act.lineId ? act.rec.cancels?.find(c => c.id === act.lineId) : null
        const cancelTotal = cancelFull
          ? act.rec.orders.reduce((s, o) => s + Math.max(0, o.amount - canceledOf(act.rec, o.order_id)), 0)
          : Object.values(cancelAlloc).reduce((s, v) => s + num(v), 0)
        return (
          <div className="mb-3 p-3 rounded-xl border border-orange-300 bg-orange-50">
            <div className="flex items-center gap-2 flex-wrap mb-2">
              <b className="text-sm text-slate-900">{act.type === 'cancel' ? '결제 취소 기록 — 실제로 되돌린 결제' : line ? '취소 줄 삭제' : '결제 기록 삭제'}</b>
              <span className="text-xs text-slate-700">{SHORT[act.rec.method]} {act.rec.pay_date} · {clueOf(act.rec)} · {won(line ? line.amount : act.rec.amount)}원</span>
            </div>
            {act.type === 'cancel' ? (<>
              <div className="flex items-end gap-3 flex-wrap mb-2.5">
                <div>
                  <label className={labelCls}>취소일 <span className="text-red-600">*</span></label>
                  <input type="date" value={cancelDate} onChange={e => setCancelDate(e.target.value)} className={`${inputCls} w-40`} />
                </div>
                <div className="flex gap-1">
                  {([[true, '전액 취소'], [false, '부분 취소']] as const).map(([v, label]) => (
                    <button key={label} type="button" onClick={() => setCancelFull(v)}
                      className={`px-3 py-1.5 rounded-lg text-xs border ${cancelFull === v ? 'bg-slate-900 text-white border-slate-900 font-semibold' : 'bg-white border-slate-400 text-slate-700 hover:bg-slate-50'}`}>{label}</button>
                  ))}
                </div>
                <span className="text-sm text-slate-800">취소 금액 <b className="tabular-nums text-red-700">−{won(cancelTotal)}원</b></span>
              </div>
              {!cancelFull && (
                <div className="mb-2.5 rounded-lg border border-slate-300 bg-white divide-y divide-slate-200">
                  {act.rec.orders.map(o => {
                    const left = Math.max(0, o.amount - canceledOf(act.rec, o.order_id))
                    return (
                      <div key={o.order_id} className="flex items-center gap-2 px-2.5 py-1.5 text-sm flex-wrap">
                        <b className="tabular-nums">{o.order_no ?? '-'}</b>
                        <span className="text-xs text-slate-500">취소 가능 {won(left)}</span>
                        <input value={cancelAlloc[o.order_id] ? won(num(cancelAlloc[o.order_id])) : ''} inputMode="numeric"
                          onChange={e => setCancelAlloc(a => ({ ...a, [o.order_id]: e.target.value.replace(/[^\d]/g, '') }))}
                          className="ml-auto w-28 border border-amber-300 bg-amber-50 rounded-lg px-2 py-1 text-sm text-right font-semibold tabular-nums focus:outline-none focus:ring-2 focus:ring-slate-900" />
                      </div>
                    )
                  })}
                </div>
              )}
              <ReasonPicker kind="cancel" value={actReason} onChange={setActReason} label="취소 사유" />
              <label className="mt-2 flex items-start gap-2 px-3 py-2 rounded-lg border border-orange-300 bg-white text-sm text-slate-900 cursor-pointer">
                <input type="checkbox" className="mt-0.5 h-4 w-4" checked={didIt} onChange={e => setDidIt(e.target.checked)} />
                <span><b>{DID_IT[act.rec.method]}</b> <span className="text-xs text-slate-600">체크해야 저장됩니다.</span></span>
              </label>
              <div className="mt-2 text-xs text-slate-600">
                실제로 {act.rec.method === 'card' ? '카드 승인을 취소' : act.rec.method === 'invoice' ? '취소 계산서를 발행' : '돈을 돌려준'}한 경우에만 남깁니다. 아직 하지 않았다면 한 뒤에 남기세요. 기록을 잘못 적은 것이면 <button type="button" onClick={() => { const r = act.rec; setAct(null); if (r.confirmed_at) openRelease(r); else { setChoose(r); setChooseWrong(true) } }} className="underline text-blue-700">여기</button> — 결제 취소가 아닙니다.
                취소만으로는 미수가 바뀌지 않고, 회계가 {act.rec.method === 'card' ? '카드 매출의 취소 내역' : act.rec.method === 'invoice' ? '홈택스 취소 계산서' : '통장 출금'}과 매칭하면 바뀝니다.
              </div>
            </>) : (<>
              <ReasonPicker kind="delete" value={actReason} onChange={setActReason} label="삭제 사유" />
              <div className="mt-2 text-xs text-slate-600">
                {line ? '잘못 남긴 취소 줄을 없앱니다.' : '잘못 적은 기록을 없앱니다. 실제로 결제했다가 되돌린 것이면 삭제가 아니라 "취소"를 쓰세요.'}
                {!line && act.rec.orders.length > 1 && ` 주문 ${act.rec.orders.length}건에 걸친 기록이며 모두에서 지워집니다.`}
              </div>
            </>)}
            {actErr && <div className="mt-1.5 text-xs text-red-600">{actErr}</div>}
            <div className="flex justify-end gap-2 mt-2.5">
              <button onClick={() => setAct(null)} className="px-3 py-1.5 border border-slate-400 rounded-lg text-sm bg-white">닫기</button>
              <button onClick={submitAct} disabled={actBusy || !reasonReady(actReason) || (act.type === 'cancel' && (cancelTotal <= 0 || !didIt))}
                className="px-3 py-1.5 rounded-lg text-sm bg-slate-900 text-white font-semibold hover:bg-slate-700 disabled:opacity-40">
                {actBusy ? '처리 중...' : act.type === 'cancel' ? '취소 기록 저장' : '삭제'}
              </button>
            </div>
          </div>
        )
      })()}

      {data.records.length === 0 ? (
        !open && <div className="text-xs text-slate-500 py-1">결제 기록이 아직 없습니다.</div>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full text-sm min-w-[40rem]">
            <thead>
              <tr className="text-left text-xs text-slate-600 border-b border-slate-300">
                <th className="py-1.5 pr-2 font-normal">결제일</th>
                <th className="py-1.5 pr-2 font-normal">수단</th>
                {kinds && <th className="py-1.5 pr-2 font-normal">구분</th>}
                <th className="py-1.5 pr-2 font-normal">대조 단서</th>
                <th className="py-1.5 pr-2 font-normal text-right">이 주문 금액</th>
                <th className="py-1.5 pr-2 font-normal">기록</th>
                <th className="py-1.5 pr-2 font-normal">상태</th>
                <th className="py-1.5 font-normal"></th>
              </tr>
            </thead>
            <tbody>
              {data.records.map(r => {
                const mine = r.orders.find(o => o.order_id === orderId)?.amount ?? 0
                const otherNos = r.orders.filter(o => o.order_id !== orderId).map(o => o.order_no).filter(Boolean)
                const canceled = r.canceled ?? 0
                const dead = canceled >= r.amount && canceled > 0
                const cancelTip = (r.cancels ?? []).map(c => `취소 ${c.pay_date} −${won(c.amount)}원 · ${c.reason_text ?? '사유 없음'} · ${c.created_by_name ?? ''}`).join('\n')
                return (
                  <Fragment key={r.id}>
                  <tr className={`border-b border-slate-200 align-middle ${dead ? 'text-slate-500' : ''}`}>
                    <td className="py-1.5 pr-2 tabular-nums whitespace-nowrap">{r.pay_date}</td>
                    <td className="py-1.5 pr-2">
                      <span className={`inline-block whitespace-nowrap px-1.5 py-0.5 rounded text-xs font-medium ${BADGE[r.method]}`}>{SHORT[r.method]}</span>
                    </td>
                    {kinds && (
                      <td className="py-1.5 pr-2 text-xs text-slate-800 whitespace-nowrap">
                        {r.method === 'transfer' ? <span className="text-slate-400">-</span>
                          : kindLabel(r) ?? (<>
                            <span className="inline-block px-1.5 py-0.5 rounded border border-slate-300 bg-slate-50 text-xs text-slate-600">미기재</span>
                            {r.confirmed_at && r.source_kind && <div className="text-xs text-emerald-700 mt-0.5">원본: {r.source_kind}</div>}
                          </>)}
                      </td>
                    )}
                    <td className="py-1.5 pr-2 text-xs text-slate-800">
                      {clueOf(r)}
                      {r.memo && <div className="text-xs text-slate-500">{r.memo}</div>}
                    </td>
                    <td className="py-1.5 pr-2 text-right tabular-nums whitespace-nowrap">
                      <b className={dead ? 'line-through font-normal' : ''}>{won(mine)}</b>
                      {otherNos.length > 0 && (
                        <div className="text-xs text-slate-500" title={otherNos.join(', ')}>결제 {won(r.amount)}원 · 다른 주문 {otherNos.length}건 포함</div>
                      )}
                    </td>
                    <td className="py-1.5 pr-2 text-xs text-slate-800 whitespace-nowrap">
                      {r.created_by_name ?? '-'}
                      <div className="text-xs text-slate-500 tabular-nums">{stamp(r.created_at)}</div>
                    </td>
                    <td className="py-1.5 pr-2 text-xs whitespace-nowrap">
                      {dead ? (
                        <span title={cancelTip} className="inline-block px-1.5 py-0.5 rounded text-xs font-semibold bg-slate-200 text-slate-700 cursor-help">취소됨</span>
                      ) : r.confirmed_at ? (<>
                        <span className="inline-block px-1.5 py-0.5 rounded text-xs font-semibold bg-green-100 text-green-800">매칭 완료</span>
                        <div className="text-xs text-slate-500 tabular-nums">{r.confirmed_by_name ?? ''} {stamp(r.confirmed_at)}</div>
                      </>) : (
                        <span className="inline-block px-1.5 py-0.5 rounded text-xs font-semibold bg-amber-100 text-amber-800">매칭 대기</span>
                      )}
                      {!r.confirmed_at && r.last_release && (
                        <div><span title={`매칭 해제 사유: ${r.last_release.text}\n${r.last_release.by ?? ''} · ${stamp(r.last_release.at)}`}
                          className="inline-block mt-0.5 px-1.5 py-0.5 rounded border border-slate-300 text-xs text-slate-600 cursor-help">매칭 해제됨</span></div>
                      )}
                      {!dead && canceled > 0 && (
                        <div><span title={cancelTip} className="inline-block mt-0.5 px-1.5 py-0.5 rounded text-xs font-semibold bg-orange-100 text-orange-800 cursor-help">부분 취소 · 남은 {won(r.amount - canceled)}</span></div>
                      )}
                      {r.reason_text && (
                        <div><span title={`수정 사유: ${r.reason_text}`} className="inline-block mt-0.5 px-1.5 py-0.5 rounded border border-slate-300 text-xs text-slate-600 cursor-help">수정됨</span></div>
                      )}
                    </td>
                    <td className="py-1.5 text-right whitespace-nowrap">
                      {data.can_record && !r.confirmed_at && canceled === 0 && (<>
                        <button onClick={() => openForm(r)} className={btnCls('secondary', 'sm', 'mr-1')}>수정</button>
                        <button onClick={() => remove(r)} title="잘못 적은 기록을 없앱니다" className={btnCls('secondary', 'sm', 'mr-1')}>삭제</button>
                      </>)}
                      {data.can_record && r.confirmed_at && !dead && (
                        <button onClick={() => openRelease(r)} title="확인된 기록을 잘못 적었을 때 — 확인한 사람에게 확인 해제를 요청합니다"
                          className={btnCls('secondary', 'sm', 'mr-1')}>잘못 입력</button>
                      )}
                      {data.can_record && data.cancelable && !dead && (
                        <button onClick={() => openChoose(r)} title="카드 승인 취소 · 취소 계산서 발행 · 환불한 경우 — 기록은 지워지지 않고 취소 줄이 남습니다"
                          className="text-xs px-2 py-0.5 border border-orange-300 rounded text-orange-700 hover:bg-orange-50">결제 취소</button>
                      )}
                      {r.confirmed_at && !data.cancelable && <span className="text-xs text-slate-500">잠김</span>}
                    </td>
                  </tr>
                  {(r.cancels ?? []).map(c => {
                    const cMine = c.orders.find(o => o.order_id === orderId)?.amount ?? 0
                    const tip = `취소 사유: ${c.reason_text ?? '없음'}\n기록: ${c.created_by_name ?? ''} ${stamp(c.created_at)}${c.confirmed_at ? `\n매칭: ${c.confirmed_by_name ?? ''} ${stamp(c.confirmed_at)}` : ''}`
                    return (
                      <tr key={c.id} className="border-b border-slate-200 align-middle bg-orange-50/60">
                        <td className="py-1.5 pr-2 pl-3 tabular-nums whitespace-nowrap text-slate-700">└ {c.pay_date}</td>
                        <td className="py-1.5 pr-2"><span className="inline-block whitespace-nowrap px-1.5 py-0.5 rounded text-xs font-semibold bg-orange-100 text-orange-800">취소</span></td>
                        {kinds && <td className="py-1.5 pr-2"></td>}
                        <td className="py-1.5 pr-2 text-xs text-slate-700">{c.reason_text ?? ''}</td>
                        <td className="py-1.5 pr-2 text-right tabular-nums whitespace-nowrap text-red-700"><b>−{won(cMine)}</b>
                          {c.amount !== cMine && <div className="text-xs text-slate-500">취소 {won(c.amount)}원 중</div>}
                        </td>
                        <td className="py-1.5 pr-2 text-xs text-slate-800 whitespace-nowrap">{c.created_by_name ?? '-'}<div className="text-xs text-slate-500 tabular-nums">{stamp(c.created_at)}</div></td>
                        <td className="py-1.5 pr-2 text-xs whitespace-nowrap">
                          <span title={tip} className={`inline-block px-1.5 py-0.5 rounded text-xs font-semibold cursor-help ${c.confirmed_at ? 'bg-green-100 text-green-800' : 'bg-amber-100 text-amber-800'}`}>{c.confirmed_at ? '취소 매칭 완료' : '취소 대기'}</span>
                        </td>
                        <td className="py-1.5 text-right whitespace-nowrap">
                          {data.can_record && !c.confirmed_at && (
                            <button onClick={() => openAct('delete', r, c.id)} className={btnCls('secondary', 'sm')}>삭제</button>
                          )}
                        </td>
                      </tr>
                    )
                  })}
                  </Fragment>
                )
              })}
            </tbody>
          </table>
        </div>
      )}
    </div>
  )
}
