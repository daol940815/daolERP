import { autoRelinkAfterEdit } from '@/lib/po-revise'
import { loadOrderRequesters } from '@/lib/order-people'
import { checkItemVendors } from '@/lib/purchase-vendor-check'
import { NextRequest, NextResponse } from 'next/server'
import { loadOrderProjects, setOrderProject } from '@/lib/projects-server'
import { reopenConsultAfterOrderCancel } from '@/lib/order-request'
import { createAdminClient } from '@/lib/supabase-server'
import { resolveIndividualVendorForSave } from '@/lib/individual-customer'
import { mismatchBlockMessage, vendorGroupMismatch } from '@/lib/vendor-group-mismatch'
import { MISMATCH_SAVE_BLOCK } from '@/lib/vendor-mismatch-policy'
import type { SupabaseClient } from '@supabase/supabase-js'
import { getCurrentUser, type CurrentUser } from '@/lib/user-role'
import { fillContactPhonesIfEmpty } from '@/lib/contact-phone-sync'
import {
  validateOrderInput, applyOrderEdit, resolveDisplayNames, loadOrderSnapshot,
  cancelOrder, canCancelReissue, writeEditLogs, kstToday, kstDateOf, lineTotal,
} from '@/lib/orders-portal'
import { stockCancelBlock, stockPrecheck, syncOrderStock } from '@/lib/stock'
import { recordWorkLog, orderContent } from '@/lib/work-log'
import { loadReceivableMap, collectStatusFrom } from '@/lib/orders-portal-list'
import { can } from '@/lib/permissions'
import { prepayBalanceOf, prepayUsedOf, vendorOfOrder, prepayReductionBlock, personalPrepayOf } from '@/lib/prepay'
import { contactLabel } from '@/lib/contact-label'
import { fillCustomerStaffIfEmpty, fillVendorStaffIfEmpty } from '@/lib/customer-staff'
import { loadOrderReplyDetail } from '@/lib/order-reply'
import { loadRecordsOfOrder } from '@/lib/payment-records'
import { loadPayStateMap } from '@/lib/pay-state-server'
import { listContacts } from '@/lib/payment-guide'
import { cardBrief, cardLine } from '@/lib/customer-cards'

export const dynamic = 'force-dynamic'

// 주문 상세 / 당일 직접 수정 / 취소 (홈택스 방식 — 2026-08-25 확정)
//  - 당일(KST, created_at 기준) 입력자 본인 · 마스터 계정: 직접 수정 (변경 로그 기록)
//    (2026-12-24 사용자 결정 — 전에는 manager/admin 역할이면 며칠이 지나도 직접 수정이 열려 '취소 · 재등록'이 안 보였다. 역할(role) 판정 폐지)
//  - 익일 이후: 직접 수정 불가 → 취소·재등록 (승인 없음, 이력 보존)
//  - 삭제(DELETE)는 물리 삭제 폐지 → 취소 처리 (집계 제외로 상계)
type OrderRow = Record<string, unknown>

function editability(order: OrderRow, me: CurrentUser) {
  if (order.source !== 'direct' || order.canceled_at) return { canEdit: false }
  const isOwner = !!me.employeeId && order.created_by_employee_id === me.employeeId
  const isToday = kstDateOf(String(order.created_at)) === kstToday()
  return { canEdit: isToday && (isOwner || me.isMaster) }
}

// 결제 내역 (2026-11-04 사용자 확정 — 1단계 표기만): 수금 매칭·계산서 연결을
// 읽기 전용으로 모아 내려준다. 주문 상세는 표기만 하고 회계 화면 링크·조작은 없다.
// 연결 자체는 회계·수금 쪽(erp_payment_matches·erp_order_invoices·tax_invoice_payments)이 원천.
async function loadPayments(admin: SupabaseClient, orderId: string) {
  const empty = { matches: [] as unknown[], invoices: [] as unknown[] }
  const { data: matchRows, error: mErr } = await admin.from('erp_payment_matches')
    .select('id, source_type, source_id, amount, paid_date, matched_by, memo')
    .eq('order_id', orderId).order('paid_date')
  if (mErr) return empty   // 미적용·권한 등 — 섹션만 비워 보낸다
  const matches = (matchRows ?? []) as (NonNullable<typeof matchRows>[number] & { record_id?: string | null })[]
  // 결제 기록(1300)으로 확정된 매칭 표시 — 미적용이면 조회가 실패하고 표시만 생략된다
  const { data: recLinks } = await admin.from('erp_payment_matches').select('id, record_id').eq('order_id', orderId).not('record_id', 'is', null)
  const recOf = new Map((recLinks ?? []).map(r => [r.id as string, r.record_id as string]))
  for (const m of matches) m.record_id = recOf.get(m.id as string) ?? null
  // 계산서 입금에서 넘어온 수금(1302) 표시 — 칸이 없으면 조회가 실패하고 표시만 생략
  const { data: fromInv } = await admin.from('erp_payment_matches').select('id').eq('order_id', orderId).not('from_invoice_id', 'is', null)
  const fromInvoice = new Set((fromInv ?? []).map(r => r.id as string))

  // 출처 요약 — "카드매출 1,000,000원 중 300,000원 분배" 표시용
  const ids = (t: string) => matches.filter(m => m.source_type === t).map(m => m.source_id as string)
  const srcInfo = new Map<string, { label: string; total: number }>()
  const bankIds = ids('bank'), cardIds = ids('card'), cashIds = ids('cash')
  const prepayMs = matches.filter(x => x.source_type === 'prepay')
  // 고객 개인 선결제(1320)로 쓴 것은 따로 표시 — 칸이 없는 환경이면 전부 지점
  const personalLed = new Set<string>()
  if (prepayMs.length) {
    const { data: leds } = await admin.from('erp_prepayments').select('*').in('id', prepayMs.map(m => m.source_id as string))
    for (const l of leds ?? []) if ((l as { contact_id?: string | null }).contact_id) personalLed.add(l.id as string)
  }
  for (const m of prepayMs) {
    srcInfo.set(m.source_id as string, { label: personalLed.has(m.source_id as string) ? '고객 개인 선결제에서 사용' : '선결제 잔액에서 사용', total: Number(m.amount ?? 0) })
  }
  if (bankIds.length) {
    const { data } = await admin.from('transactions')
      .select('id, counterparty_name, description, amount_in').in('id', bankIds)
    for (const t of data ?? []) {
      const who = String(t.counterparty_name || t.description || '').slice(0, 20)
      srcInfo.set(t.id as string, { label: who ? `통장 입금 (${who})` : '통장 입금', total: Number(t.amount_in ?? 0) })
    }
  }
  if (cardIds.length) {
    // 원거래 금액은 회계 쪽 매칭(lib/erp-order-collect.ts)과 같은 순액 = 승인 − 같은 승인번호의 취소
    const { data } = await admin.from('card_sales')
      .select('id, acquirer, card_number, amount, approval_number').in('id', cardIds)
    const nos = (data ?? []).map(c => c.approval_number as string).filter(Boolean)
    const cancel = new Map<string, number>()
    if (nos.length) {
      const { data: cs } = await admin.from('card_sales').select('approval_number, amount')
        .eq('transaction_type', 'cancel').in('approval_number', nos)
      for (const x of cs ?? []) {
        cancel.set(x.approval_number as string, (cancel.get(x.approval_number as string) ?? 0) + Math.abs(Number(x.amount ?? 0)))
      }
    }
    for (const c of data ?? []) {
      const tail = c.card_number ? String(c.card_number).replace(/\D/g, '').slice(-4) : ''
      const desc = [c.acquirer, tail && `끝 ${tail}`].filter(Boolean).join(' · ')
      srcInfo.set(c.id as string, {
        label: `카드 결제${desc ? ` (${desc})` : ''}`,
        total: Math.abs(Number(c.amount ?? 0)) - (cancel.get(c.approval_number as string) ?? 0),
      })
    }
  }
  if (cashIds.length) {
    const { data } = await admin.from('cash_receipts').select('id, amount').in('id', cashIds)
    for (const c of data ?? []) srcInfo.set(c.id as string, { label: '현금영수증', total: Number(c.amount ?? 0) })
  }

  // 계산서 연결 + 그 계산서의 통장 입금 상태 (tax_invoice_payments)
  const { data: invLinks } = await admin.from('erp_order_invoices')
    .select('id, tax_invoice_id, amount, issue_date')
    .eq('order_id', orderId).order('issue_date')
  const links = invLinks ?? []
  const invIds = Array.from(new Set(links.map(l => l.tax_invoice_id as string)))
  const invTotal = new Map<string, number>()
  const invPaid = new Map<string, { sum: number; last: string | null }>()
  if (invIds.length) {
    const [invRes, payRes] = await Promise.all([
      admin.from('tax_invoices').select('id, total_amount').in('id', invIds),
      admin.from('tax_invoice_payments')
        .select('tax_invoice_id, amount, transaction:transactions(tx_date)').in('tax_invoice_id', invIds),
    ])
    for (const v of invRes.data ?? []) invTotal.set(v.id as string, Number(v.total_amount ?? 0))
    for (const p of payRes.data ?? []) {
      const key = p.tax_invoice_id as string
      const cur = invPaid.get(key) ?? { sum: 0, last: null }
      cur.sum += Number(p.amount ?? 0)
      const d = (p.transaction as unknown as { tx_date: string } | null)?.tx_date ?? null
      if (d && (!cur.last || d > cur.last)) cur.last = d
      invPaid.set(key, cur)
    }
  }

  return {
    matches: matches.map(m => ({
      id: m.id, source_type: m.source_type, amount: m.amount, paid_date: m.paid_date,
      matched_by: m.matched_by, memo: m.memo, record_id: m.record_id ?? null,
      from_invoice: fromInvoice.has(m.id as string),
      source: srcInfo.get(m.source_id as string) ?? null,
    })),
    invoices: links.map(l => ({
      id: l.id, amount: l.amount, issue_date: l.issue_date,
      invoice_total: invTotal.get(l.tax_invoice_id as string) ?? null,
      paid_sum: invPaid.get(l.tax_invoice_id as string)?.sum ?? 0,
      paid_last_date: invPaid.get(l.tax_invoice_id as string)?.last ?? null,
    })),
  }
}

// 계산서 연결 버튼용 — 연결 창(lib/order-invoice-match.ts)은 주문을 "별칭의 거래처"로 찾으므로 같은 기준으로 매출처를 정한다
async function invoiceLinkInfo(admin: SupabaseClient, order: OrderRow, allowed: boolean) {
  const none = { can_link: false, vendor_id: null as string | null, vendor_name: null as string | null, reason: null as string | null }
  if (!allowed || order.source !== 'direct' || order.canceled_at) return none
  let vendorId: string | null = null
  if (order.customer_alias_id) {
    const { data } = await admin.from('erp_vendor_aliases').select('vendor_id').eq('id', order.customer_alias_id as string).maybeSingle()
    vendorId = (data?.vendor_id as string | null) ?? null
  }
  if (!vendorId) return { ...none, reason: '이 주문의 매출처가 거래처에 연결되지 않아 계산서를 연결할 수 없습니다. 매출처 연결 키워드에서 먼저 연결하세요.' }
  const { data: v } = await admin.from('vendors').select('name').eq('id', vendorId).maybeSingle()
  return { can_link: true, vendor_id: vendorId, vendor_name: (v?.name as string | null) ?? '', reason: null }
}

export async function GET(_req: NextRequest, { params }: { params: { id: string } }) {
  const me = await getCurrentUser()
  if (!me) return NextResponse.json({ error: '로그인이 필요합니다.' }, { status: 401 })
  const admin = createAdminClient()

  const snap = await loadOrderSnapshot(admin, params.id)
  if (!snap) return NextResponse.json({ error: '주문을 찾을 수 없습니다.' }, { status: 404 })

  // 변경 로그 (511 미적용이면 빈 목록) + 재등록 링크 주문번호
  const { data: logs } = await admin.from('erp_order_edit_logs')
    .select('id, employee_name, field_label, before_text, after_text, created_at')
    .eq('order_id', params.id).order('created_at', { ascending: false })
  const linkIds = [snap.order.reissued_to_order_id, snap.order.reissued_from_order_id]
    .filter(Boolean) as string[]
  const linkNos = new Map<string, string>()
  if (linkIds.length) {
    const { data } = await admin.from('erp_orders').select('id, order_no').in('id', linkIds)
    for (const o of data ?? []) linkNos.set(o.id as string, (o.order_no as string) ?? '')
  }

  // 과거 수정요청 이력 (제도 폐지 — 남은 기록 열람용)
  const { data: requests } = await admin
    .from('erp_order_change_requests')
    .select('id, request_type, reason, status, decision_memo, created_at, decided_at')
    .eq('order_id', params.id)
    .order('created_at', { ascending: false })

  // 비용 품목(품목 마스터 '비용 품목' 체크) 표시 — 배송지 판정에서 제외 (2026-11-05)
  const pids = Array.from(new Set((snap.items as Record<string, unknown>[]).map(it => it.product_id).filter(Boolean))) as string[]
  const costIds = new Set<string>()
  if (pids.length) {
    const { data, error } = await admin.from('erp_products').select('id, is_shipping').in('id', pids)
    if (!error) for (const p of data ?? []) if (p.is_shipping) costIds.add(p.id as string)
  }
  const items = (snap.items as Record<string, unknown>[]).map(it => ({ ...it, is_cost: costIds.has(it.product_id as string) }))

  // 상담일지 주문 진행 요청으로 전환된 주문이면 "요청자 → 입력자" 안내 (705)
  let consultRequest: { requested_by_name: string | null; assignee_name: string | null } | null = null
  if (snap.order.consultation_id) {
    const { data: cr, error: crErr } = await admin.from('erp_consultations')
      .select('order_assignee_id, order_requested_by').eq('id', snap.order.consultation_id as string).maybeSingle()
    if (!crErr && cr?.order_assignee_id) {
      const ids = [cr.order_assignee_id, cr.order_requested_by].filter(Boolean) as string[]
      const { data: emps } = await admin.from('employees').select('id, name').in('id', ids)
      const nm = new Map((emps ?? []).map(e => [e.id as string, e.name as string]))
      consultRequest = {
        requested_by_name: cr.order_requested_by ? nm.get(cr.order_requested_by as string) ?? null : null,
        assignee_name: nm.get(cr.order_assignee_id as string) ?? null,
      }
    }
  }

  const edit = editability(snap.order, me)
  const prepayVendor = await vendorOfOrder(admin, snap.order)
  const [payments, payRecords, payContacts, recvMap, prepayBal, reply] = await Promise.all([
    loadPayments(admin, params.id),
    loadRecordsOfOrder(admin, params.id),
    listContacts(admin, params.id),
    loadReceivableMap(admin, [params.id]),
    prepayBalanceOf(admin, prepayVendor, (snap.order.customer_alias_id as string | null) ?? null),
    loadOrderReplyDetail(admin, params.id),
  ])
  // 표준 미수(매칭 반영) — erp_orders.outstanding_amount는 매칭 전 원본값이라 표시에 쓰지 않는다
  const recv = recvMap?.get(params.id)
  const receivable = snap.order.canceled_at
    ? { net_sales: 0, billable: 0, prepay: 0, collected: 0, outstanding: 0, collect_status: String(snap.order.collect_status ?? '') }
    : recv
      ? {
          net_sales: recv.net_sales,
          billable: recv.billable, prepay: recv.prepay,   // 받을 돈 = 순매출 + 선결제 (1308)
          collected: Math.max(0, recv.billable - recv.outstanding),
          outstanding: recv.outstanding,
          collect_status: collectStatusFrom(snap.order.collect_status as string | null, recv),
        }
      : null
  // 결제 상태 한 칸 표기 (목록과 같은 규칙 — lib/pay-state.ts)
  const payState = (await loadPayStateMap(admin, [{ id: params.id, canceled: !!snap.order.canceled_at }], recvMap)).get(params.id) ?? null
  // 취소한 직원 이름 (상세 안내줄)
  let canceledByName: string | null = null
  if (snap.order.canceled_by) {
    const { data: ce } = await admin.from('employees').select('name').eq('id', snap.order.canceled_by as string).maybeSingle()
    canceledByName = (ce?.name as string | undefined) ?? null
  }
  // 주문진행 / 주문요청 / 다올담당 (2026-12-02 — 주문내역과 같은 기준, lib/order-people.ts). 다올담당은 주문의 상담자 이름(품목 channel과 같음)
  const requester = (await loadOrderRequesters(admin, [{ id: params.id, consultation_id: (snap.order.consultation_id as string | null) ?? null, staff_name: (snap.order.staff_name as string | null) ?? null }])).get(params.id) ?? null
  let counselorName = ((snap.items as Record<string, unknown>[]).find(it => it.channel)?.channel as string | undefined) ?? null
  if (!counselorName && snap.order.counselor_employee_id) {   // 목록과 같이 저장된 이름(주문 당시) 먼저, 없을 때만 직원 마스터
    const { data: ce } = await admin.from('employees').select('name').eq('id', snap.order.counselor_employee_id as string).maybeSingle()
    counselorName = (ce?.name as string | undefined) ?? null
  }
  return NextResponse.json({
    order: snap.order,
    canceled_by_name: canceledByName,
    people: { requester_name: requester, counselor_name: counselorName },
    // 결제 카드(122) — 번호는 이 계정의 보기 단계에 맞는 것만(비공개 계정은 이름만)
    card_line: await (async () => { const c = await cardBrief(admin, (snap.order.card_id as string | null) ?? null, me.cardView); return c ? cardLine(c) : null })(),
    items,
    payments,
    receivable,
    pay_state: payState,
    // 계산서 연결 (2026-11-17 주문시스템 트랙 요청): 수금 · 정산 작업 수정 권한자만. 연결 창은 매출처 기준이라 그 매출처를 함께 내려 준다
    invoice_link: await invoiceLinkInfo(admin, snap.order, can(me, 'collections', 'edit')),
    can_unmatch: can(me, 'collections', 'edit'),   // 통장 · 카드 수금 매칭 해제 버튼(2026-12-03) — 수금 · 정산 수정 권한
    // 결제 안내 연락 기록 (1301) — 입력은 결제 확인 › 결제 안내 대상, 여기는 표시만
    pay_contacts: payContacts.contacts,
    consult_request: consultRequest,
    // 완료 회신 (515): 대상 · 상태 · 받는 사람 · 이력 · 발주 요약. 회신은 주문 수정 권한자 누구나 (사용자 결정)
    reply: { ...reply, can_reply: reply.target && can(me, 'orders', 'edit') },
    // 결제 기록 (1300): 1차 수기 입력분. 확인 대기 금액은 미수에서 빼지 않고 따로 보여 준다
    pay_records: {
      available: payRecords.available,
      kinds: payRecords.kinds,   // 1304 적용 여부 — 방식 · 과세 구분 칸을 보여 줄지
      cancelable: !!payRecords.cancelable,   // 1305 적용 여부 — 취소 · 사유를 보여 줄지
      records: payRecords.records,
      can_record: payRecords.available && can(me, 'orders', 'edit') && snap.order.source === 'direct' && !snap.order.canceled_at,
    },
    // 선결제 사용 (514): 잔액 · 사용 가능 여부 (주문 수정 권한 + direct + 미취소)
    prepay: {
      balance: prepayBal.balance, deposit: prepayBal.deposit, deduction: prepayBal.deduction,
      can_use: can(me, 'orders', 'edit') && snap.order.source === 'direct' && !snap.order.canceled_at,
      // 고객 개인 선결제(1320): 이 주문 고객의 개인 잔액(있을 때만) · 이 주문의 선결제 품목이 누구 것인지
      personal: await personalPrepayOf(admin, snap.order as { contact_id?: unknown; vendor_id?: unknown }),
      owner_label: await (async () => {
        const cid = ((snap.order as Record<string, unknown>).prepay_contact_id as string | null) ?? null
        if (!cid) return null
        const { data: c } = await admin.from('contacts').select('name').eq('id', cid).maybeSingle()
        return c ? contactLabel(c.name as string, null) : null
      })(),
    },
    // 프로젝트 (1600 2단계): 연결된 프로젝트 · 바꿀 수 있는지(주문 수정 권한, 취소 주문은 해제만)
    project: (await loadOrderProjects(admin, [params.id])).get(params.id) ?? null,
    can_set_project: can(me, 'orders', 'edit'),
    change_requests: requests ?? [],
    edit_logs: logs ?? [],
    can_edit: edit.canEdit,
    // 취소·재등록: 입력자 본인 + manager/admin (2026-08-25 제한 확정 — 승인은 없음)
    can_reissue: canCancelReissue(snap.order, me),
    canceled: !!snap.order.canceled_at,
    reissued_to_no: snap.order.reissued_to_order_id
      ? linkNos.get(snap.order.reissued_to_order_id as string) ?? null : null,
    reissued_from_no: snap.order.reissued_from_order_id
      ? linkNos.get(snap.order.reissued_from_order_id as string) ?? null : null,
    role: me.role,   // 매입가·마진은 전 직원 공개로 전환 (2026-08-13) — role은 참고용
  })
}

export async function PATCH(req: NextRequest, { params }: { params: { id: string } }) {
  const me = await getCurrentUser()
  if (!me) return NextResponse.json({ error: '로그인이 필요합니다.' }, { status: 401 })
  const admin = createAdminClient()

  const snap = await loadOrderSnapshot(admin, params.id)
  if (!snap) return NextResponse.json({ error: '주문을 찾을 수 없습니다.' }, { status: 404 })
  if (snap.order.source !== 'direct') {
    return NextResponse.json({ error: '업로드 주문은 수정할 수 없습니다. (원본 보존)' }, { status: 403 })
  }
  if (snap.order.canceled_at) {
    return NextResponse.json({ error: '취소된 주문입니다. 재등록 주문에서 수정해주세요.' }, { status: 403 })
  }
  const edit = editability(snap.order, me)
  if (!edit.canEdit) {
    return NextResponse.json({
      error: '입력 당일이 지난 주문은 직접 수정 대신 취소·재등록으로 진행해주세요.',
    }, { status: 403 })
  }

  const body: unknown = await req.json().catch(() => null)
  const parsed = validateOrderInput(body)
  if ('error' in parsed) return NextResponse.json({ error: parsed.error }, { status: 400 })

  // 매입처 = 매입처 목록에 있는 곳만 (2026-12-28)
  const vendorProblem = await checkItemVendors(admin, parsed.input.items, { allowBlank: false })
  if (vendorProblem) return NextResponse.json({ error: vendorProblem }, { status: 400 })

  // 개인 고객(115): 업체 '개인' 입력 창구 → 고객 전용 매출처
  const ind = await resolveIndividualVendorForSave(admin, { vendorId: parsed.input.vendor_id, contactId: parsed.input.contact_id, eventDate: parsed.input.order_date })
  if (ind) { parsed.input.vendor_id = ind.vendorId; parsed.input.contact_id = ind.contactId }

  // 이름과 소속 업체가 어긋난 매출처로는 주문을 저장하지 않는다(2026-12-17)
  {
    const mm = await vendorGroupMismatch(admin, parsed.input.vendor_id)
    if (mm && MISMATCH_SAVE_BLOCK) return NextResponse.json({ error: mismatchBlockMessage(mm, '주문'), group_mismatch: mm }, { status: 409 })
  }

  const names = await resolveDisplayNames(admin, parsed.input)
  if (names.error) return NextResponse.json({ error: names.error }, { status: 400 })

  // 선결제 품목 금액을 줄이거나 빼서 잔액이 마이너스가 되면 차단 (주문처를 바꾸면 원래 거래처 기준)
  const newPrepay = parsed.input.items.filter(it => it.item_name === '선결제').reduce((s, it) => s + lineTotal(it), 0)
  // 1320: 선결제 주인(지점 ↔ 고객 개인)을 바꾸는 것도 같은 검사 — 옛 주인 잔액에서 이미 썼으면 막는다
  if (parsed.input.prepay_owner === 'contact' && newPrepay !== 0 && !parsed.input.contact_id) return NextResponse.json({ error: '고객 개인 선결제로 받으려면 주문의 고객을 먼저 골라야 합니다.' }, { status: 400 })
  const newOwner = parsed.input.prepay_owner === undefined ? undefined : (parsed.input.prepay_owner === 'contact' && newPrepay !== 0 ? parsed.input.contact_id ?? null : null)
  const prepayBlock = await prepayReductionBlock(admin, params.id, newPrepay, parsed.input.vendor_id, newOwner)
  if (prepayBlock) return NextResponse.json({ error: prepayBlock }, { status: 409 })

  // 선매입 재고 (1400): 이 주문의 입고 · 출고는 새 입력으로 바뀐다고 보고 검사
  const stockBlock = await stockPrecheck(admin, parsed.input.items, [params.id])
  if (stockBlock) return NextResponse.json({ error: stockBlock }, { status: 409 })

  const result = await applyOrderEdit(admin, params.id, parsed.input, {
    managerName: names.managerName,
    counselorName: names.counselorName,
  }, { employeeId: me.employeeId, employeeName: me.employeeName })
  if ('error' in result) return NextResponse.json({ error: result.error }, { status: 500 })
  const stockWarn = await syncOrderStock(admin, params.id, result.released)
  // 발주서 자동 재연결 (2026-12-10) — 발주서에 적힐 값이 그대로인 줄은 새 품목 줄로 옮겨 '주문 수정됨'이 뜨지 않게(lib/po-revise.ts)
  await autoRelinkAfterEdit(admin, params.id, result.released, { employeeId: me.employeeId, employeeName: me.employeeName }).catch(() => 0)
  // 고객 다올 담당이 비어 있으면 상담자로 자동 저장 (112 — 빈 경우만)
  await fillCustomerStaffIfEmpty(admin, parsed.input.vendor_id, parsed.input.contact_id, parsed.input.counselor_employee_id)
  // 담당직원이 한 명도 없는 매출처면 이 주문의 다올담당을 지점 담당직원으로 (2026-12-31 — 빈 경우만)
  await fillVendorStaffIfEmpty(admin, parsed.input.vendor_id, parsed.input.counselor_employee_id)
  // 담당자 연락처 → 인물 마스터 (116, 빈 칸만)
  await fillContactPhonesIfEmpty(admin, parsed.input.contact_id, { phone: parsed.input.phone, tel: parsed.input.contact })

  await recordWorkLog(admin, {
    employeeId: me.employeeId,
    action: '주문수정',
    content: orderContent({
      customer: [snap.order.bank_name, snap.order.branch_name].filter(Boolean).join(' '),
      orderNo: (snap.order.order_no as string) ?? null,
      itemCount: parsed.input.items.length,
    }, '주문서 수정'),
    refType: 'order',
    refId: params.id,
  })
  // 선결제 사용분이 수정 후 주문 금액(순매출)보다 크면 경고 — 사용분은 그대로 유지
  let warning = [result.warning, stockWarn].filter(Boolean).join(' / ') || null
  const used = await prepayUsedOf(admin, params.id)
  if (used > 0) {
    const rv = (await loadReceivableMap(admin, [params.id]))?.get(params.id)
    const net = rv?.billable ?? rv?.net_sales ?? 0
    if (used > net) {
      warning = [warning, `선결제 사용(${used.toLocaleString('ko-KR')}원)이 주문 금액(${net.toLocaleString('ko-KR')}원)보다 큽니다 — 결제 내역에서 해제 후 다시 사용하세요.`]
        .filter(Boolean).join(' / ')
    }
  }
  // 프로젝트 칸 (1600 2단계) — 본문에 project_id 키가 있을 때만(null = 해제)
  if (body && typeof body === 'object' && 'project_id' in body) {
    const raw = (body as Record<string, unknown>).project_id
    const pr = await setOrderProject(admin, params.id, typeof raw === 'string' && raw ? raw : null, { employeeId: me.employeeId, employeeName: me.employeeName })
    if ('error' in pr) warning = [warning, `프로젝트 연결 실패: ${pr.error}`].filter(Boolean).join(' / ')
  }
  return NextResponse.json({ ok: true, warning })
}

// 주문 취소 (삭제 대체) — 물리 삭제 없이 취소 처리, 원본·이력 보존
export async function DELETE(req: NextRequest, { params }: { params: { id: string } }) {
  const me = await getCurrentUser()
  if (!me) return NextResponse.json({ error: '로그인이 필요합니다.' }, { status: 401 })
  const admin = createAdminClient()

  const snap = await loadOrderSnapshot(admin, params.id)
  if (!snap) return NextResponse.json({ error: '주문을 찾을 수 없습니다.' }, { status: 404 })
  if (snap.order.source !== 'direct') {
    return NextResponse.json({ error: '업로드 주문은 취소할 수 없습니다. (원본 보존)' }, { status: 403 })
  }
  if (snap.order.canceled_at) {
    return NextResponse.json({ error: '이미 취소된 주문입니다.' }, { status: 400 })
  }
  if (!canCancelReissue(snap.order, me)) {
    return NextResponse.json({ error: '본인이 입력한 주문만 취소할 수 있습니다. (관리자 제외)' }, { status: 403 })
  }

  // 수금 매칭·계산서 연결이 있으면 결제가 취소 주문에 묶인다 — 취소·재등록(연결 승계)으로 안내
  const [{ count: matchCnt }, { count: invCnt }] = await Promise.all([
    admin.from('erp_payment_matches').select('id', { count: 'exact', head: true }).eq('order_id', params.id),
    admin.from('erp_order_invoices').select('id', { count: 'exact', head: true }).eq('order_id', params.id),
  ])
  if ((matchCnt ?? 0) > 0 || (invCnt ?? 0) > 0) {
    return NextResponse.json({
      error: '수금 매칭(선결제 사용 포함) 또는 계산서가 연결된 주문은 단순 취소할 수 없습니다. '
        + '내용을 바꾸려면 취소·재등록(연결이 새 주문으로 넘어감)을, 주문 자체를 없애려면 선결제 사용은 결제 내역에서 해제하고 '
        + '통장·카드 매칭·계산서 연결은 회계·재무 담당자에게 해제를 먼저 요청해주세요.',
    }, { status: 409 })
  }

  // 결제 기록(1300)이 남아 있으면 기록이 취소 주문에 묶인다 — 먼저 삭제하거나 취소·재등록 (미적용이면 count null)
  const { count: recCnt } = await admin.from('order_payment_record_orders').select('id', { count: 'exact', head: true }).eq('order_id', params.id)
  if ((recCnt ?? 0) > 0) {
    return NextResponse.json({
      error: '결제 기록이 남아 있는 주문은 단순 취소할 수 없습니다. 주문 상세 › 결제 내역에서 기록을 먼저 삭제하거나, 내용을 바꾸려면 취소·재등록(기록이 새 주문으로 넘어감)을 이용하세요.',
    }, { status: 409 })
  }

  // 선매입 입고분이 이미 다른 주문에서 출고됐으면 취소 차단 (1400)
  const stockBlock = await stockCancelBlock(admin, params.id)
  if (stockBlock) return NextResponse.json({ error: stockBlock }, { status: 409 })

  // 받은 선결제가 이미 다른 주문에서 쓰였으면 취소 차단 (잔액 마이너스 방지)
  const prepayBlock = await prepayReductionBlock(admin, params.id, 0)
  if (prepayBlock) return NextResponse.json({ error: prepayBlock }, { status: 409 })

  // 취소 사유 필수 (2026-11-10 사용자 결정)
  const reason = (new URL(req.url).searchParams.get('reason') ?? '').trim().slice(0, 300)
  if (!reason) return NextResponse.json({ error: '취소 사유를 고르거나 적어주세요.' }, { status: 400 })
  const err = await cancelOrder(admin, params.id, {
    employeeId: me.employeeId, employeeName: me.employeeName,
  }, reason)
  if (err) return NextResponse.json({ error: err }, { status: 500 })

  await recordWorkLog(admin, {
    employeeId: me.employeeId,
    // erp_work_logs.action CHECK(700 트랙) 범위 내에서 기재 — 내용으로 취소를 구분
    action: '주문수정',
    content: orderContent({
      customer: [snap.order.bank_name, snap.order.branch_name].filter(Boolean).join(' '),
      orderNo: (snap.order.order_no as string) ?? null,
      itemCount: snap.items.length,
    }, `주문 취소 (${reason})`),
    refType: 'order',
    refId: params.id,
  })
  // 상담에서 전환한 주문이고 그 상담의 유효 주문이 더 없으면 상담을 진행중으로 되돌린다 (2026-12-02)
  let consultReopened = false
  if (snap.order.consultation_id) {
    consultReopened = await reopenConsultAfterOrderCancel(admin, snap.order.consultation_id as string,
      (snap.order.order_no as string) ?? '', reason, { employeeId: me.employeeId, employeeName: me.employeeName }).catch(() => false)
    if (consultReopened) {
      await recordWorkLog(admin, {
        employeeId: me.employeeId, action: '상담수정',
        content: `${[snap.order.bank_name, snap.order.branch_name].filter(Boolean).join(' ')} 주문 취소로 상담 재개 (${snap.order.order_no ?? ''} · ${reason})`,
        refType: 'consultation', refId: snap.order.consultation_id as string,
      })
    }
  }
  // 발주서 정리 (2026-12-24 사용자 결정 — 교육 트랙 점검 1번): 주문만 취소되고 발주서는 유효로 남아 메일 발송까지 가능했다.
  //  아직 안 보낸 발주서는 함께 취소, 이미 보낸 발주서는 이력으로 남기고(발송은 막힘) 매입처에 취소를 알리도록 안내한다.
  //  재등록 취소는 이 경로가 아니다 — 발주서가 새 주문으로 넘어간다(inheritToReissued).
  const { data: pos } = await admin.from('erp_purchase_orders').select('id, po_no, vendor_name, sent_at')
    .eq('order_id', params.id).eq('status', 'active')
  const unsentPos = (pos ?? []).filter(p => !p.sent_at)
  const sentPos = (pos ?? []).filter(p => !!p.sent_at).map(p => ({ po_no: String(p.po_no ?? ''), vendor_name: String(p.vendor_name ?? '') }))
  if (unsentPos.length) {
    const { error: poErr } = await admin.from('erp_purchase_orders').update({ status: 'canceled' }).in('id', unsentPos.map(p => p.id as string))
    if (!poErr) {
      await writeEditLogs(admin, params.id, { employeeId: me.employeeId, employeeName: me.employeeName }, unsentPos.map(p => ({
        field: '발주서 취소 (주문 취소)', before: `${p.po_no ?? ''} ${p.vendor_name ?? ''}`.trim(), after: '발송 전이라 함께 취소',
      })))
    }
  }
  return NextResponse.json({ ok: true, consult_reopened: consultReopened, canceled_pos: unsentPos.length, sent_pos: sentPos })
}
