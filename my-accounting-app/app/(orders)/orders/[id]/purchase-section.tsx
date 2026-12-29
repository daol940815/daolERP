'use client'

import { useCanEdit } from '@/components/permissions/perm-context'
import { useCallback, useEffect, useState } from 'react'
import { useOrderStockUse } from './stock-use'
import { useRouter } from 'next/navigation'
import { alertDialog, confirmDialog } from '@/components/ui/confirm-dialog'
import Link from 'next/link'
import PoDetail from '../po-detail'
import PoReviseModal from '../po-revise-modal'

import { btnCls, fieldBox } from '@/components/ui/kit'
import { DONE_LABEL, ORDER_METHOD_LABEL, SOURCE_LABEL, type EffectiveMethod, type MethodSource, type OrderMethod } from '@/lib/order-method'
// 주문 상세의 발주 섹션 (3단계, 시안 v3) — direct 주문 전용, 전 직원 사용 가능.
// 매입처별 미발주 품목을 골라 발주서를 만들고, 엑셀 다운로드·메일 발송·수동
// 발송 기록·취소를 이 자리에서 처리한다. 발주서 1장 = 주문 1건 × 매입처 1곳.

interface GroupItem extends MethodFields {
  id: string; line_no: number; item_code: string | null; item_name: string | null
  order_kind: string | null; quantity: number | null
  purchase_price: number | null; purchase_total: number | null
  sale_price: number | null; line_total: number | null
  memo: string | null
  po_id: string | null; po_no: string | null
  revise_po_id?: string | null; revise_po_no?: string | null   // 수정 반영 대기 — 이 발주서와 짝이 될 줄(발주서 생성 묶음에서 뺀다, 2026-12-10)
  is_fee?: boolean   // 비용 품목(퀵비 · 배송비 등) — 발주 판정 제외, 발주서에 넣는 것은 선택 (2026-11-27)
  po_price?: number; po_total?: number   // 발주서에 찍힐 단가 · 금액(판매가 발주 매입처는 판매가) — 2026-12-07
  is_addon?: boolean                      // 부자재 — 발주서 품목 표엔 들어가고 배송명단에서만 빠짐
  parent_line_no?: number | null
}
// 주문 방법 (1000, 2026-12-02 — lib/order-method.ts): 줄마다 어떻게 끝나는지 · '이 줄만' 지정 · 완료 체크
interface MethodFields {
  method?: EffectiveMethod; method_source?: MethodSource
  row_method?: OrderMethod | null; row_reason?: string | null; row_by?: string | null; row_at?: string | null
  bought_at?: string | null; bought_memo?: string | null; bought_by?: string | null
}
interface OtherItem extends MethodFields {
  id: string; line_no: number; item_code: string | null; item_name: string | null; order_kind: string | null
  purchase_vendor_name: string | null; quantity: number | null; po_no: string | null; done: boolean
}
const METHOD_BADGE: Record<EffectiveMethod, string> = {
  po: 'bg-blue-50 text-blue-700 border-blue-200', online: 'bg-violet-50 text-violet-700 border-violet-200',
  direct: 'bg-orange-50 text-orange-700 border-orange-200', none: 'bg-slate-100 text-slate-600 border-slate-300',
  fee: 'bg-amber-50 text-amber-700 border-amber-200',
}
const MethodBadge = ({ m }: { m: EffectiveMethod }) => (
  <span className={`inline-block whitespace-nowrap px-1.5 py-0.5 rounded-full border text-xs ${METHOD_BADGE[m]}`}>{ORDER_METHOD_LABEL[m]}</span>
)
const fmtAt = (s: string | null | undefined) => s
  ? new Date(s).toLocaleString('ko-KR', { timeZone: 'Asia/Seoul', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false })
  : ''

// '이 줄만' 주문 방법 바꾸기 — 바꿀 때는 사유 필수, '품목 설정대로'는 지정 해제
function RowMethodPicker({ orderId, it, onDone, onError }: {
  orderId: string; it: MethodFields & { id: string }; onDone: (msg: string) => void; onError: (msg: string) => void
}) {
  const [pick, setPick] = useState<OrderMethod | ''>('')
  const [reason, setReason] = useState('')
  const [saving, setSaving] = useState(false)
  const send = async (method: OrderMethod | null) => {
    setSaving(true)
    const res = await fetch(`/api/orders-portal/orders/${orderId}/purchase/method`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ item_id: it.id, action: 'set_method', method, reason }),
    })
    const json = await res.json().catch(() => ({}))
    setSaving(false)
    if (!res.ok) { onError(json.error ?? '저장하지 못했습니다.'); return }
    setPick(''); setReason('')
    onDone(method ? `이 줄을 '${ORDER_METHOD_LABEL[method]}'(으)로 바꿨습니다.` : '이 줄 지정을 풀었습니다 — 품목 · 매입처 설정대로 처리합니다.')
  }
  return (
    <span className="inline-flex items-center gap-1.5 flex-wrap">
      {it.row_method ? (
        <button type="button" onClick={() => send(null)} disabled={saving} className="text-xs text-slate-600 underline"
          title={`이 줄만 지정됨${it.row_reason ? ` — 사유: ${it.row_reason}` : ''}${it.row_by ? ` · ${it.row_by}` : ''} ${fmtAt(it.row_at)}`}>
          지정 풀기
        </button>
      ) : (
        <select value={pick} onChange={e => setPick(e.target.value as OrderMethod | '')} aria-label="이 줄만 주문 방법 바꾸기"
          className="border border-slate-400 rounded px-1.5 py-0.5 text-xs bg-white">
          <option value="">이 줄만 바꾸기</option>
          {(['po', 'online', 'direct', 'none'] as OrderMethod[]).filter(m => m !== it.method).map(m =>
            <option key={m} value={m}>{ORDER_METHOD_LABEL[m]}</option>)}
        </select>
      )}
      {pick && (
        <>
          <input value={reason} onChange={e => setReason(e.target.value)} placeholder="사유 (필수)" autoFocus
            onKeyDown={e => { if (e.key === 'Enter' && reason.trim()) send(pick) }}
            className="w-40 border border-slate-400 rounded px-2 py-0.5 text-xs bg-white" />
          <button type="button" onClick={() => send(pick)} disabled={saving || !reason.trim()} className={btnCls('primary', 'sm')}>저장</button>
          <button type="button" onClick={() => { setPick(''); setReason('') }} className="text-xs text-slate-600">취소</button>
        </>
      )}
    </span>
  )
}
interface Group {
  key: string; alias_id: string | null; vendor_name: string
  vendor_id: string | null; email: string | null; payment_term: string | null
  uses_custom_po: boolean; po_use_sale_price: boolean; items: GroupItem[]
  request?: boolean   // 온라인 구매 · 발주서 없이 주문 품목만 — 발주서 = 구매 요청(자사 메일 발송, 2026-12-03)
}
interface Po {
  id: string; po_no: string; vendor_name: string; total_amount: number
  send_method: string | null; sent_at: string | null; send_error: string | null
  email_to: string | null; status: string; created_at: string
  sender_name: string | null; item_count: number; broken_count: number
  revisions?: { revised_at: string; reviser_name: string | null; summary: string; total_before: number; total_after: number }[]
  uses_custom_po?: boolean; po_use_sale_price?: boolean
  is_request?: boolean   // 구매 요청 — 매입처 대신 자사 메일로 발송 (2026-12-03)
  revision_unsent?: boolean   // 수정 반영 뒤 아직 안 보냄 (2026-12-10)
  revise_wait?: { id: string; item_name: string | null; quantity: number; purchase_total: number; pair_line_no: number | null; diff: string | null }[]
  advance_payment?: boolean   // 선입금 후출고 발주 (610, 2026-12-15)
}

const won = (n: number | null) => (n ?? 0).toLocaleString('ko-KR')

export default function PurchaseSection({ orderId }: { orderId: string }) {
  const router = useRouter()
  // '별도 발주서로 만들기'로 수정 반영 대기에서 뺀 줄 (화면에만 — 저장 안 함, 2026-12-10)
  const [separate, setSeparate] = useState<Set<string>>(new Set())
  const [groups, setGroups] = useState<Group[]>([])
  const [others, setOthers] = useState<OtherItem[]>([])   // 직접 구매 · 주문 / 발주 없음 줄 (1000)
  const canWrite = useCanEdit('orders')   // 조회 계정에는 발주서 만들기 · 바꾸기를 숨긴다 (2026-12-29)
  const [memos, setMemos] = useState<Record<string, string>>({})   // 완료 체크 메모
  const [pos, setPos] = useState<Po[]>([])
  // 선입금 후출고 체크 (610) — 매입처별, 일정산 매입처면 기본 체크
  const [advance, setAdvance] = useState<Record<string, boolean>>({})
  const [smtpReady, setSmtpReady] = useState(false)
  const [deliveryNote, setDeliveryNote] = useState('')
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  // 그룹별 선택 품목·이메일 입력
  const [checked, setChecked] = useState<Record<string, boolean>>({})
  const [emails, setEmails] = useState<Record<string, string>>({})   // group.key → email
  const [openPo, setOpenPo] = useState<string | null>(null)   // 내용 펼친 발주서
  const [revisePo, setRevisePo] = useState<string | null>(null)   // '수정 내용 반영' 창을 연 발주서 (519)
  // 선매입 재고 사용 (재고 관리 트랙 2단계, 2026-12-07) — 미발주 줄의 [재고 사용] · 재고 출고 줄 목록
  const stockUse = useOrderStockUse(orderId, setError)
  useEffect(() => {
    try {
      const m = sessionStorage.getItem('daol:stock-use-notice')
      if (m) { setNotice(m); sessionStorage.removeItem('daol:stock-use-notice') }
    } catch { /* 저장소를 못 쓰면 안내만 생략 */ }
  }, [])

  const load = useCallback(async () => {
    setLoading(true); setError(null)
    const res = await fetch(`/api/orders-portal/orders/${orderId}/purchase`)
    const json = await res.json()
    if (!res.ok) { setError(json.error ?? '조회 실패'); setLoading(false); return }
    setGroups(json.groups ?? [])
    setOthers(json.others ?? [])
    setPos(json.pos ?? [])
    setSmtpReady(!!json.smtp_ready)
    setDeliveryNote(prev => prev || (json.delivery_note ?? ''))
    // 미발주 품목은 기본 전체 선택, 이메일은 매입처 마스터 값 프리필
    const ck: Record<string, boolean> = {}
    const em: Record<string, string> = {}
    const adv: Record<string, boolean> = {}
    for (const g of (json.groups ?? []) as Group[]) {
      for (const it of g.items) if (!it.po_id) ck[it.id] = true
      em[g.key] = g.email ?? ''
      adv[g.key] = g.payment_term === 'advance'
    }
    setAdvance(prev => ({ ...adv, ...prev }))
    setChecked(prev => ({ ...ck, ...prev }))
    setEmails(prev => ({ ...em, ...prev }))
    setLoading(false)
  }, [orderId])
  useEffect(() => { load() }, [load])

  // 온라인 구매 · 발주서 없이 주문 — 완료 체크 / 되돌리기
  const markBought = async (it: OtherItem, done: boolean) => {
    setBusy(true); setError(null); setNotice(null)
    const res = await fetch(`/api/orders-portal/orders/${orderId}/purchase/method`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ item_id: it.id, action: 'mark_bought', done, memo: memos[it.id] ?? '' }),
    })
    const json = await res.json().catch(() => ({}))
    setBusy(false)
    if (!res.ok) { setError(json.error ?? '저장하지 못했습니다.'); return }
    setNotice(done ? `${it.item_name} — ${DONE_LABEL[it.method!] ?? '완료'} 처리했습니다.` : `${it.item_name} — 완료 체크를 되돌렸습니다.`)
    load(); router.refresh()
  }
  const methodDone = (msg: string) => { setError(null); setNotice(msg); load(); router.refresh() }

  const createPo = async (g: Group, confirmSeparate?: boolean) => {
    const itemIds = g.items.filter(it => !it.po_id && checked[it.id] && (!it.revise_po_id || separate.has(it.id))).map(it => it.id)
    if (!itemIds.length) { setError('발주할 품목을 선택해주세요.'); return }
    const isAdvance = !!advance[g.key]
    // 선입금 후출고로 체크했는데 매입처가 아직 월정산이면 일정산으로 저장할지 묻는다 (2026-12-15 사용자 요청).
    // 저장은 매입처 관리 API(거래처 관리 수정 권한) — 권한이 없거나 실패해도 발주서는 선입금 후출고로 만든다.
    if (isAdvance && !confirmSeparate && g.vendor_id && g.payment_term !== 'advance') {
      const save = await confirmDialog(
        `${g.vendor_name}은(는) 지금 월정산 매입처입니다.\n이 매입처를 일정산(선입금 후출고)으로 저장할까요?\n\n저장하지 않아도 이 발주서는 선입금 후출고로 표시됩니다.`,
        { title: '매입처 정산유형', confirmLabel: '일정산으로 저장', cancelLabel: '이 발주서만' })
      if (save) {
        const r = await fetch(`/api/purchase-hub/${g.vendor_id}`, {
          method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ settlement_type: 'advance' }),
        })
        if (!r.ok) {   // 저장 실패만 알린다 — 발주서는 그대로 선입금 후출고로 만든다
          await alertDialog(r.status === 403
            ? '매입처 정산유형은 저장하지 못했습니다 — 거래처 관리 수정 권한이 필요합니다(매입처 관리에서 바꿀 수 있는 분께 요청). 발주서는 선입금 후출고로 만듭니다.'
            : '매입처 정산유형은 저장하지 못했습니다 — 매입처 관리에서 바꿔 주세요. 발주서는 선입금 후출고로 만듭니다.')
        }
      }
    }
    setBusy(true); setError(null); setNotice(null)
    const res = await fetch(`/api/orders-portal/orders/${orderId}/purchase`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        item_ids: itemIds,
        email_to: emails[g.key] || null,
        delivery_note: deliveryNote || null,
        // '별도 발주서로 만들기'로 뺀 줄이면 이미 확인한 것 (2026-12-10)
        confirm_separate: confirmSeparate || itemIds.some(id => separate.has(id)),
        advance_payment: isAdvance,
      }),
    })
    const json = await res.json()
    setBusy(false)
    if (res.status === 409 && json.need_confirm) {   // 수정 반영 대기 줄 — 서버 확인
      if (await confirmDialog(json.error)) return createPo(g, true)
      return
    }
    if (!res.ok) { setError(json.error ?? '발주서 만들기 실패'); return }
    // 생성 즉시 발송 페이지로 — 다운로드 확인 → 첨부 → 메일 작성 → 발송 (시안 v3)
    router.push(`/orders/purchase/${json.po_id}?from=order`)
  }

  const downloadExcel = (po: Po) => {
    const a = document.createElement('a')
    a.href = `/api/orders-portal/purchase-orders/${po.id}?excel=1`
    a.click()
  }

  const sendBadge = (p: Po) => {
    if (p.status === 'canceled')
      return <span className="inline-block whitespace-nowrap px-1.5 py-0.5 rounded text-xs font-medium bg-slate-100 text-slate-500">취소됨</span>
    if (p.status === 'active' && p.revision_unsent)   // 수정 반영 뒤 아직 안 보냄 — 보내기 전까지 발주완료 아님 (2026-12-10)
      return <span className="inline-block whitespace-nowrap px-1.5 py-0.5 rounded text-xs font-medium bg-amber-100 text-amber-800" title="수정 내용을 반영했지만 아직 업체에 보내지 않았습니다">수정본 미발송</span>
    if (p.is_request && p.status === 'active')   // 구매 요청 — 자사 메일로 발송 (2026-12-03 실무자 회의)
      return p.sent_at
        ? <span className="inline-block whitespace-nowrap px-1.5 py-0.5 rounded text-xs font-medium bg-emerald-100 text-emerald-700">자사 메일 발송됨</span>
        : <span className="inline-block whitespace-nowrap px-1.5 py-0.5 rounded text-xs font-medium bg-amber-100 text-amber-800">미발송</span>
    if (p.sent_at && p.send_method === 'email')
      return <span className="inline-block whitespace-nowrap px-1.5 py-0.5 rounded text-xs font-medium bg-emerald-100 text-emerald-700">메일 발송됨</span>
    if (p.sent_at)
      return <span className="inline-block whitespace-nowrap px-1.5 py-0.5 rounded text-xs font-medium bg-emerald-100 text-emerald-700">수동 발송됨</span>
    return <span className="inline-block whitespace-nowrap px-1.5 py-0.5 rounded text-xs font-medium bg-amber-100 text-amber-800">미발송</span>
  }

  // 수정 반영 대기 줄은 '발주서 생성'에서 뺀다 — 그 발주서 카드 아래에서 처리('별도 발주서로 만들기'로 뺀 줄만 여기로, 2026-12-10)
  const pendingGroups = groups
    .map(g => ({ ...g, pending: g.items.filter(it => !it.po_id && (!it.revise_po_id || separate.has(it.id))) }))
    .filter(g => g.pending.length > 0)

  if (loading) {
    return (
      <div className="bg-white border border-slate-300 rounded-xl p-4 mt-3">
        <div className="text-sm font-bold text-slate-900">발주</div>
        <div className="text-sm text-slate-500 mt-2">불러오는 중...</div>
      </div>
    )
  }

  return (
    <div className="bg-white border border-slate-300 rounded-xl p-4 mt-3">
      <div className="flex items-center gap-2.5 flex-wrap">
        <div className="text-sm font-bold text-slate-900">발주</div>
        <span className="text-xs text-slate-500">발주서 1장 = 이 주문 × 매입처 1곳 · 발송 후 대금결제는 매입처 정산에서</span>
        {!smtpReady && (
          <span className="ml-auto text-xs text-amber-700 bg-amber-50 px-2 py-0.5 rounded">
            메일 발송 미설정 — 엑셀 다운로드 후 수동 발송 기록으로 처리
          </span>
        )}
      </div>

      {error && <div className="mt-3 px-3.5 py-2 bg-red-50 text-red-700 text-sm rounded-lg">{error}</div>}
      {notice && <div className="mt-3 px-3.5 py-2 bg-emerald-50 text-emerald-700 text-sm rounded-lg">{notice}</div>}
      {stockUse.node}
      {stockUse.outList}

      {/* 작성된 발주서 */}
      {pos.length > 0 && (
        <div className="mt-3 space-y-2">
          {pos.map(p => (
            <div key={p.id}
              className={`border rounded-lg px-3.5 py-2.5 ${p.status === 'canceled' ? 'border-slate-200 bg-slate-50/60' : 'border-slate-300'}`}>
              <div className="flex items-center gap-2.5 flex-wrap text-sm">
                <button type="button" onClick={() => setOpenPo(v => v === p.id ? null : p.id)}
                  title="발주서 내용 펼치기/접기"
                  className="flex items-center gap-1.5 hover:opacity-70">
                  <span className="text-slate-500 text-xs">{openPo === p.id ? '▾' : '▸'}</span>
                  <span className="font-semibold tabular-nums">{p.po_no}</span>
                  <span className={p.status === 'canceled' ? 'text-slate-500' : 'text-slate-800'}>{p.vendor_name}</span>
                </button>
                <span className="text-xs text-slate-500">품목 {p.item_count}건 · {won(p.total_amount)}원</span>
                {p.advance_payment && p.status === 'active' && (
                  <span className="inline-block whitespace-nowrap px-1.5 py-0.5 rounded text-xs font-medium bg-amber-100 text-amber-800"
                    title="선입금 후출고 발주 — 입금해야 매입처가 출고합니다">선입금 후출고</span>
                )}
                {p.uses_custom_po && (
                  <span className="inline-block whitespace-nowrap px-1.5 py-0.5 rounded text-xs font-medium bg-violet-50 text-violet-600"
                    title="자체 발주서 양식을 쓰는 매입처 — 자사 양식은 참고용, 수동 발송 기록 권장">자체 양식</span>
                )}
                {p.po_use_sale_price && (
                  <span className="inline-block whitespace-nowrap px-1.5 py-0.5 rounded text-xs font-medium bg-blue-50 text-blue-600"
                    title="발주서 금액이 매입가 대신 판매가로 기재되는 매입처 (요아럽)">판매가 발주</span>
                )}
                {p.is_request && p.status === 'active' && (
                  <span className="inline-block whitespace-nowrap px-1.5 py-0.5 rounded-full border text-xs bg-violet-50 text-violet-700 border-violet-200">구매 요청</span>
                )}
                {sendBadge(p)}
                {p.sent_at && (
                  <span className="text-xs text-slate-500 tabular-nums">
                    {p.sent_at.slice(0, 16).replace('T', ' ')}{p.sender_name ? ` · ${p.sender_name}` : ''}
                  </span>
                )}
                {(p.revisions?.length ?? 0) > 0 && (
                  <span className="inline-block whitespace-nowrap px-1.5 py-0.5 rounded text-xs font-medium bg-blue-50 text-blue-700"
                    title="주문 수정 뒤 고친 내용을 업체에 다시 보내고 발주서에 반영한 기록이 있습니다">수정 반영</span>
                )}
                <span className="ml-auto flex items-center gap-1.5">
                  <button onClick={() => setOpenPo(v => v === p.id ? null : p.id)}
                    className={btnCls('secondary', 'sm')}>
                    {openPo === p.id ? '내용 접기' : '내용 보기'}
                  </button>
                  <button onClick={() => downloadExcel(p)} disabled={busy}
                    className={btnCls('secondary', 'sm')}>엑셀</button>
                  {/* 발송·첨부·수동 기록은 발송 페이지에서 (시안 v3 — 화면 분리) */}
                  <Link href={`/orders/purchase/${p.id}?from=order`}
                    className={btnCls('primary', 'sm')}>
                    {canWrite && p.status === 'active' && (!p.sent_at || p.revision_unsent) ? '발송 페이지' : '발송 상세'}
                  </Link>
                </span>
              </div>
              {p.status === 'active' && (p.broken_count > 0 || (p.revise_wait ?? []).filter(w => !separate.has(w.id)).length > 0) && (
                <div className={`mt-2 px-3 py-2 rounded-lg border ${p.broken_count > 0 ? 'bg-red-50 border-red-200' : 'bg-amber-50 border-amber-200'}`}>
                  {/* 수정 반영 대기 (2026-12-10 사용자 승인 — 시안 docs/mockups/발주서_수정반영_발송흐름_시안.html):
                      이 발주서와 짝이 될 줄은 '발주서 생성'에서 빼고 여기 모은다 → 반영하면 발송 화면으로 */}
                  <div className="flex items-center gap-2 flex-wrap">
                    {p.broken_count > 0 ? (<>
                      <span className="text-sm font-semibold text-red-700">주문 수정됨 — 품목 {p.broken_count}건 바뀜</span>
                      {(p.revise_wait ?? []).length > 0 && <span className="text-xs text-red-700">· 수정 반영 대기 {(p.revise_wait ?? []).filter(w => !separate.has(w.id)).length}줄</span>}
                    </>) : (
                      // 품목만 추가 (2026-12-24 사용자 승인 — 시안 발주서_품목추가_수정본): 발주서를 만든 뒤 추가한 같은 매입처 품목
                      <span className="text-sm font-semibold text-amber-800">
                        품목 추가됨 — 이 발주서를 {p.sent_at ? '보낸' : '만든'} 뒤 같은 매입처 품목 {(p.revise_wait ?? []).filter(w => !separate.has(w.id)).length}건 추가
                      </span>
                    )}
                    {canWrite && <button onClick={() => setRevisePo(p.id)}
                      className="ml-auto px-3 py-1.5 bg-blue-700 text-white rounded-lg text-xs font-semibold">
                      {p.broken_count === 0 && !p.sent_at ? '이 발주서에 넣기' : '수정 내용 반영'}
                    </button>}
                  </div>
                  {(p.revise_wait ?? []).filter(w => !separate.has(w.id)).length > 0 && (
                    <div className="mt-2 overflow-x-auto bg-white rounded-md border border-red-100">
                      <table className="w-full text-xs">
                        <thead><tr>
                          <th className="py-1.5 px-2 text-left">주문 품목</th>
                          <th className="py-1.5 px-2 text-left">바뀐 것</th>
                          <th className="py-1.5 px-2 text-right">수량</th>
                          <th className="py-1.5 px-2 text-right">금액</th>
                          <th className="py-1.5 px-2" />
                        </tr></thead>
                        <tbody>
                          {(p.revise_wait ?? []).filter(w => !separate.has(w.id)).map(w => (
                            <tr key={w.id} className="border-t border-slate-200">
                              <td className="py-1.5 px-2 font-medium">{w.item_name ?? '-'}</td>
                              <td className="py-1.5 px-2 text-slate-700">{w.pair_line_no ? `${w.diff ?? '바뀜'} (발주서 ${w.pair_line_no}줄과 짝)` : '새로 추가'}</td>
                              <td className="py-1.5 px-2 text-right tabular-nums">{w.quantity}</td>
                              <td className="py-1.5 px-2 text-right tabular-nums">{won(w.purchase_total)}원</td>
                              <td className="py-1.5 px-2 text-right">
                                {canWrite && !w.pair_line_no && (
                                  <button type="button" className={btnCls('secondary', 'sm')}
                                    title="이 품목은 기존 발주서에 넣지 않고 아래 '미발주 품목'에서 새 발주서로 만듭니다"
                                    onClick={() => setSeparate(prev => new Set(prev).add(w.id))}>별도 발주서로 만들기</button>
                                )}
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  )}
                  <div className="mt-1.5 text-xs text-slate-700">
                    {p.broken_count === 0 && !p.sent_at
                      ? <>아직 보내지 않은 발주서입니다 — &lsquo;이 발주서에 넣기&rsquo;로 추가 품목을 넣은 뒤 평소처럼 발송하세요. 따로 보내려면 &lsquo;별도 발주서로 만들기&rsquo;.</>
                      : p.broken_count === 0
                        ? <>&lsquo;수정 내용 반영&rsquo;을 누르면 추가 품목이 이 발주서(같은 번호)에 들어가고 발송 화면으로 넘어갑니다 — 이전 발주서 삭제를 요청하는 수정본으로 다시 보냅니다. 추가 품목을 따로 보내려면(추가 발주) &lsquo;별도 발주서로 만들기&rsquo;를 누르면 아래 미발주 묶음으로 내려갑니다.</>
                        : <>&lsquo;수정 내용 반영&rsquo;을 누르면 이 발주서가 고친 내용으로 바뀌고 발송 화면으로 넘어갑니다. 다시 보내지 않을 거면 발주 취소 후 재발주.</>}
                  </div>
                </div>
              )}
              {(p.revisions ?? []).map((r, i) => (
                <div key={i} className="mt-1.5 text-xs text-slate-700">
                  {new Date(r.revised_at).toLocaleString('ko-KR', { timeZone: 'Asia/Seoul', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false })} 수정 반영{r.reviser_name ? ` · ${r.reviser_name}` : ''} — {r.summary}
                  {r.total_before !== r.total_after ? ` (합계 ${won(r.total_before)} → ${won(r.total_after)}원)` : ''}
                </div>
              ))}
              {p.send_error && p.status === 'active' && (
                <div className="mt-1.5 text-xs text-red-600">최근 발송 실패: {p.send_error} — 발송 페이지에서 재시도하세요</div>
              )}
              {openPo === p.id && <div className="mt-2.5"><PoDetail poId={p.id} /></div>}
            </div>
          ))}
        </div>
      )}

      {/* 미발주 품목 — 매입처별 */}
      {pendingGroups.length > 0 ? (
        <div className="mt-3">
          <div className="text-xs text-slate-600 mb-1.5">{canWrite ? '미발주 품목 — 매입처별로 선택해 발주서를 만드세요' : '미발주 품목 — 발주서는 주문 · 발주 수정 권한자가 만듭니다'}</div>
          <div className="mb-2">
            <label className="block text-xs text-slate-500 mb-1">배송 참고 (발주서에 함께 인쇄 — 주문 메모·상담일지에서 자동 취합, 수정 가능)</label>
            <textarea value={deliveryNote} onChange={e => setDeliveryNote(e.target.value)} rows={2} disabled={!canWrite}
              className={fieldBox({ area: true })} />
          </div>
          <div className="space-y-2.5">
            {pendingGroups.map(g => {
              const selected = g.pending.filter(it => checked[it.id])
              // 판매가 발주 매입처(요아럽)는 발주서에 기재될 판매 금액으로 집계
              const amountOf = (it: GroupItem) =>
                it.po_total ?? (g.po_use_sale_price ? it.line_total : it.purchase_total) ?? 0
              const allOn = g.pending.length > 0 && g.pending.every(it => checked[it.id])
              const setAll = (on: boolean) => setChecked(prev => { const n = { ...prev }; for (const it of g.pending) n[it.id] = on; return n })
              const sum = selected.reduce((s, it) => s + amountOf(it), 0)
              return (
                <div key={g.key} className="border border-slate-300 rounded-lg overflow-hidden">
                  <div className="flex items-center gap-2 px-3.5 py-2 bg-slate-50 border-b border-slate-200 flex-wrap">
                    <span className="text-sm font-semibold">{g.vendor_name}</span>
                    {g.request && (
                      <span className="inline-block whitespace-nowrap px-1.5 py-0.5 rounded-full border text-xs bg-violet-50 text-violet-700 border-violet-200"
                        title="온라인 구매 · 발주서 없이 주문 품목 — 매입처에 보내지 않고 발주서를 자사 메일로 보내 구매 요청합니다(받는 메일이 자사 메일로 채워짐). 발송까지 해야 끝납니다.">
                        구매 요청 — 자사 메일 발송
                      </span>
                    )}
                    {/* 정산유형(608, 매입처 관리에서 지정 — 별칭 payment_term에 함께 맞춰짐). 일정산은 입금해야 출고되므로 발주 단계에서 알린다 */}
                    {g.payment_term === 'advance'
                      ? <span className="inline-block whitespace-nowrap px-1.5 py-0.5 rounded text-xs font-medium bg-amber-100 text-amber-800"
                          title="일정산(선입금 후출고) 매입처 — 입금해야 출고됩니다. 발주서를 보낸 뒤 입금 일정을 확인하세요(계산서는 발주 후 또는 입금 후에 옵니다).">
                          일정산 — 입금 후 출고
                        </span>
                      : g.payment_term === 'monthly' ? <span className="text-xs text-slate-500">월정산</span> : null}
                    {g.uses_custom_po && (
                      <span className="inline-block whitespace-nowrap px-1.5 py-0.5 rounded text-xs font-medium bg-violet-50 text-violet-600"
                        title="자체 발주서 양식을 쓰는 매입처 — 자사 양식은 참고용, 발송 후 수동 발송 기록 권장">자체 양식</span>
                    )}
                    {g.po_use_sale_price && (
                      <span className="inline-block whitespace-nowrap px-1.5 py-0.5 rounded text-xs font-medium bg-blue-50 text-blue-600"
                        title="발주서 금액이 매입가 대신 판매가로 기재됩니다 (요아럽 — 사용자 확정)">판매가 발주</span>
                    )}
                    {!g.alias_id && (
                      <span className="text-xs text-red-500">매입처 미연결 — 발주서에 매입처 정보가 비어 나갑니다</span>
                    )}
                    {/* 별칭은 있으나 매입처 관리에 연결 안 됨 — 이메일 · 매입처 정보 없음 (2026-12-24, 구매 요청은 자사 메일이라 제외) */}
                    {g.alias_id && !g.vendor_id && !g.request && (
                      <span className="text-xs text-red-500">매입처 관리에 연결되지 않음 — 이메일이 비어 있으니 받는 메일을 직접 적거나 매입처 관리에서 연결하세요</span>
                    )}
                    <input value={emails[g.key] ?? ''} disabled={!canWrite} onChange={e => setEmails(prev => ({ ...prev, [g.key]: e.target.value }))}
                      placeholder="발주 이메일 (매입처 마스터에서 프리필)" type="email"
                      className="ml-auto w-64 border border-slate-400 rounded px-2.5 py-1 text-xs bg-white" />
                  </div>
                  {/* 미발주 줄 표 (2026-12-07 사용자 확정 — 시안 docs/mockups/부자재체크_발주칸머리줄_시안.html) */}
                  <div className="overflow-x-auto">
                    <table className="w-full text-xs">
                      <thead>
                        <tr>
                          <th className="py-1.5 px-2 w-28 text-center"
                            title="체크한 줄만 이번 발주서에 들어갑니다. 저장되지 않으며, 발주하지 않을 줄은 '이 줄만 바꾸기 › 발주 없음'으로 바꾸세요.">
                            <label className="inline-flex items-center gap-1.5 cursor-pointer whitespace-nowrap">
                              <input type="checkbox" checked={allOn} disabled={!canWrite} onChange={e => setAll(e.target.checked)} />발주서 포함
                            </label>
                          </th>
                          <th className="py-1.5 px-2 w-20 text-left">품번</th>
                          <th className="py-1.5 px-2 text-left">품명</th>
                          <th className="py-1.5 px-2 w-20 text-left">배송종류</th>
                          <th className="py-1.5 px-2 w-32 text-right whitespace-nowrap">{g.po_use_sale_price ? '발주 단가(판매가)' : '매입가'}</th>
                          <th className="py-1.5 px-2 w-16 text-right">수량</th>
                          <th className="py-1.5 px-2 w-32 text-right whitespace-nowrap">{g.po_use_sale_price ? '발주 금액(판매가)' : '매입합계'}</th>
                          <th className="py-1.5 px-2 text-left">재고</th>
                          <th className="py-1.5 px-2 text-left">주문 방법</th>
                        </tr>
                      </thead>
                      <tbody>
                        {g.pending.map(it => (
                          <tr key={it.id} className="border-t border-slate-200 align-middle">
                            <td className="py-1.5 px-2 text-center">
                              <input type="checkbox" checked={!!checked[it.id]} disabled={!canWrite} aria-label="발주서 포함"
                                onChange={e => setChecked(prev => ({ ...prev, [it.id]: e.target.checked }))} />
                            </td>
                            <td className="py-1.5 px-2 text-slate-600 tabular-nums">{it.item_code ?? '-'}</td>
                            <td className="py-1.5 px-2">
                              <span className="inline-flex items-center gap-1.5 flex-wrap">
                                {it.parent_line_no ? <span className="text-slate-500">└</span> : null}
                                <span className="font-medium">{it.item_name}</span>
                                {it.is_addon && (
                                  <span className="inline-block whitespace-nowrap px-1.5 py-0.5 rounded-full border text-xs bg-blue-50 text-blue-800 border-blue-200"
                                    title="부자재 — 발주서 품목 표에는 들어가고 배송명단에서만 빠집니다">부자재 · 배송명단 제외</span>
                                )}
                                {it.is_fee && (
                                  <span className="inline-block whitespace-nowrap px-1.5 py-0.5 rounded text-xs font-medium bg-slate-100 text-slate-600"
                                    title="퀵비 · 배송비 같은 비용 품목은 주문할 물건이 아니라서 발주완료 판정에 넣지 않습니다. 매입처가 청구하는 비용이면 발주서에 함께 넣으세요.">
                                    비용 품목 · 발주 선택
                                  </span>
                                )}
                              </span>
                            </td>
                            <td className="py-1.5 px-2 text-slate-700">{it.order_kind ?? '-'}</td>
                            <td className="py-1.5 px-2 text-right tabular-nums">{won(it.po_price ?? (g.po_use_sale_price ? it.sale_price : it.purchase_price) ?? 0)}</td>
                            <td className="py-1.5 px-2 text-right tabular-nums">{it.quantity ?? 0}</td>
                            <td className="py-1.5 px-2 text-right tabular-nums">{won(amountOf(it))}원</td>
                            <td className="py-1.5 px-2">
                              <span className="inline-flex items-center gap-1.5">
                                {stockUse.canEdit && (stockUse.candidates[it.id] ?? 0) > 0 && (
                                  <button type="button" onClick={() => stockUse.openUse(it)}
                                    title="사무실 선매입 재고에서 내보냅니다 — 발주 대상에서 빠지고 원가는 재고 원가로"
                                    className="px-2 py-0.5 rounded border border-teal-600 bg-teal-50 text-teal-800 text-xs font-semibold whitespace-nowrap hover:bg-teal-100">
                                    재고 사용 <span className="tabular-nums">({stockUse.candidates[it.id]})</span>
                                  </button>
                                )}
                                {stockUse.canEdit && stockUse.buyable.has(it.id) && (
                                  <button type="button" onClick={() => stockUse.openBuy(it)}
                                    title="이 주문분 + 추가로 사 둘 수량을 선매입 문서(사무실 배송)로 한 번에 발주하고, 이 줄은 재고 사용으로 바꿉니다"
                                    className="px-2 py-0.5 rounded border border-slate-400 bg-white text-slate-800 text-xs font-semibold whitespace-nowrap hover:bg-slate-50">
                                    선매입으로 발주
                                  </button>
                                )}
                              </span>
                            </td>
                            <td className="py-1.5 px-2">
                              <span className="inline-flex items-center gap-1.5 flex-wrap">
                                {it.method && it.method !== 'po' && it.method !== 'fee' && <MethodBadge m={it.method} />}
                                {canWrite && <RowMethodPicker orderId={orderId} it={it} onDone={methodDone} onError={setError} />}
                              </span>
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                  <div className="flex items-center gap-3 px-3.5 py-2 border-t border-slate-200 text-xs">
                    <span className="text-slate-600">
                      선택 {selected.length}건 · {g.po_use_sale_price ? '판매가 합계(발주서 기재액)' : '매입 합계'}{' '}
                      <b className="tabular-nums">{won(sum)}원</b>
                    </span>
                    {/* 구매 요청 묶음 — '발주서 없이 주문'인데 버튼이 '발주서 생성'이라 헷갈린다는 지적(2026-12-23 사용자) → 버튼은 모든 묶음 공통 '발주 진행'(사용자 제안), 구매 요청 묶음엔 안내 한 줄 */}
                    {g.request && (
                      <span className="text-violet-700">매입처에는 보내지 않습니다 — 카톡 · 전화 · 온라인으로 주문한 뒤 [발주 진행]으로 구매 요청서를 자사 메일로 보내면 발주완료</span>
                    )}
                    {canWrite && <><label className="ml-auto flex items-center gap-1.5 text-slate-800 cursor-pointer"
                      title="입금해야 매입처가 출고하는 발주입니다. 발주서에 표시되고, 매입처가 월정산이면 일정산으로 저장할지 묻습니다.">
                      <input type="checkbox" checked={!!advance[g.key]} onChange={e => setAdvance(prev => ({ ...prev, [g.key]: e.target.checked }))} />
                      <span className={advance[g.key] ? 'font-semibold text-amber-800' : ''}>선입금 후출고</span>
                    </label>
                    <button onClick={() => createPo(g)} disabled={busy || !selected.length}
                      className={btnCls('primary', 'sm')}>
                      발주 진행
                    </button></>}
                  </div>
                </div>
              )
            })}
          </div>
        </div>
      ) : (
        !error && (
          <div className="mt-3 text-sm text-slate-500">
            {pos.some(p => p.status === 'active')
              ? '모든 품목이 발주서에 담겼습니다.'
              : '발주할 품목이 없습니다.'}
          </div>
        )
      )}
      {/* 직접 구매 · 주문할 품목 (온라인 구매 · 발주서 없이 주문) — 사거나 주문하면 체크 (1000, 2026-12-02) */}
      {others.some(o => o.method === 'online' || o.method === 'direct') && (
        <div className="mt-3 border border-slate-300 rounded-lg overflow-hidden">
          <div className="px-3.5 py-2 bg-slate-50 border-b border-slate-200 text-sm font-semibold">
            완료 처리된 구매 요청 품목 <span className="text-xs font-normal text-slate-600">— 이전에 &lsquo;완료&rsquo; 체크로 끝낸 줄입니다. 되돌리면 발주서 묶음으로 돌아갑니다</span>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-xs">
              <thead>
                <tr>
                  <th className="py-1.5 px-2 w-20 text-left">품번</th>
                  <th className="py-1.5 px-2 text-left">품명</th>
                  <th className="py-1.5 px-2 text-left">매입처</th>
                  <th className="py-1.5 px-2 w-16 text-right">수량</th>
                  <th className="py-1.5 px-2 text-left">주문 방법</th>
                  <th className="py-1.5 px-2 text-left">완료</th>
                  <th className="py-1.5 px-2 text-left">바꾸기</th>
                </tr>
              </thead>
              <tbody>
                {others.filter(o => o.method === 'online' || o.method === 'direct').map(it => (
                  <tr key={it.id} className="border-t border-slate-200 align-middle">
                    <td className="py-1.5 px-2 text-slate-600 tabular-nums">{it.item_code ?? '-'}</td>
                    <td className="py-1.5 px-2 font-medium" title={`주문 방법을 정한 근거: ${SOURCE_LABEL[it.method_source!]}`}>{it.item_name}</td>
                    <td className="py-1.5 px-2 text-slate-700">{it.purchase_vendor_name ?? '-'}</td>
                    <td className="py-1.5 px-2 text-right tabular-nums">{it.quantity ?? 0}</td>
                    <td className="py-1.5 px-2"><MethodBadge m={it.method!} /></td>
                    <td className="py-1.5 px-2">
                      <span className="inline-flex items-center gap-2 flex-wrap">
                        {it.bought_at ? (
                          <>
                            <span className="inline-block whitespace-nowrap px-1.5 py-0.5 rounded text-xs font-medium bg-emerald-100 text-emerald-700">{DONE_LABEL[it.method!]}</span>
                            <span className="text-slate-600">{[it.bought_by, fmtAt(it.bought_at), it.bought_memo].filter(Boolean).join(' · ')}</span>
                            {canWrite && <button type="button" onClick={() => markBought(it, false)} disabled={busy} className="text-xs text-slate-600 underline">되돌리기</button>}
                          </>
                        ) : it.po_no ? (
                          <span className="text-slate-600">발주서 {it.po_no}에 담김</span>
                        ) : canWrite && (
                          <>
                            <input value={memos[it.id] ?? ''} onChange={e => setMemos(prev => ({ ...prev, [it.id]: e.target.value }))}
                              placeholder={it.method === 'online' ? '구매처 주문번호 (선택)' : '메모 (선택)'}
                              className="w-44 border border-slate-400 rounded px-2 py-0.5 text-xs bg-white" />
                            <button type="button" onClick={() => markBought(it, true)} disabled={busy} className={btnCls('primary', 'sm')}>
                              {DONE_LABEL[it.method!]}
                            </button>
                          </>
                        )}
                      </span>
                    </td>
                    <td className="py-1.5 px-2">{canWrite && <RowMethodPicker orderId={orderId} it={it} onDone={methodDone} onError={setError} />}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* 발주 · 구매가 없는 줄 (VIP 서비스 · 사무실 재고 · 조정 줄 · 경비성) — 자동으로 끝 */}
      {others.some(o => o.method === 'none') && (
        <div className="mt-3 border border-slate-300 rounded-lg overflow-hidden">
          <div className="px-3.5 py-2 bg-slate-50 border-b border-slate-200 text-sm font-semibold">
            발주 · 구매가 없는 줄 <span className="text-xs font-normal text-slate-600">— 발주 상태 판정에서 빠집니다</span>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-xs">
              <thead>
                <tr>
                  <th className="py-1.5 px-2 w-20 text-left">품번</th>
                  <th className="py-1.5 px-2 text-left">품명</th>
                  <th className="py-1.5 px-2 text-left">매입처</th>
                  <th className="py-1.5 px-2 w-16 text-right">수량</th>
                  <th className="py-1.5 px-2 text-left">바꾸기</th>
                </tr>
              </thead>
              <tbody>
                {others.filter(o => o.method === 'none').map(it => (
                  <tr key={it.id} className="border-t border-slate-200 align-middle">
                    <td className="py-1.5 px-2 text-slate-600 tabular-nums">{it.item_code ?? '-'}</td>
                    {/* 근거 칸은 두지 않는다(2026-12-07 사용자 결정) — 이유는 품명에 마우스를 올리면 */}
                    <td className="py-1.5 px-2 font-medium"
                      title={`발주 없음 근거: ${SOURCE_LABEL[it.method_source!]}${it.method_source === 'row' ? ' — ' + [it.row_reason, it.row_by, fmtAt(it.row_at)].filter(Boolean).join(' · ') : ''}`}>
                      {it.item_name}
                    </td>
                    <td className="py-1.5 px-2 text-slate-700">{it.purchase_vendor_name ?? '-'}</td>
                    <td className="py-1.5 px-2 text-right tabular-nums">{it.quantity ?? 0}</td>
                    <td className="py-1.5 px-2">
                      {/* VIP · 선결제 · 재고 출고는 '이 줄만' 지정보다 먼저 정해져 바꿔도 효과가 없다 — 칸을 숨김 (2026-12-07) */}
                      {it.method_source !== 'vip' && it.method_source !== 'prepay' && it.method_source !== 'stock' && canWrite && (
                        <RowMethodPicker orderId={orderId} it={it} onDone={methodDone} onError={setError} />
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {revisePo && (
        <PoReviseModal poId={revisePo} sendHref={`/orders/purchase/${revisePo}?from=order`}
          separateIds={Array.from(separate)}
          onClose={() => setRevisePo(null)}
          onDone={(msg, needsSend) => {
            const id = revisePo
            setRevisePo(null); setNotice(msg)
            // 아직 안 보낸 수정본 → 발송 화면으로 (2026-12-10 사용자 결정)
            if (needsSend) { router.push(`/orders/purchase/${id}?from=order`); return }
            load(); router.refresh()
          }} />
      )}
    </div>
  )
}
