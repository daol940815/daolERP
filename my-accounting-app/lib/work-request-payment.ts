// 결제 진행 요청 (906, 2026-12-07 사용자 확정 — docs/work-request-track.md, 시안 docs/mockups/업무요청_유형_결제요청_시안.html) — 서버 전용
//  · 요청은 주문을 "가리키기만" 한다(work_request_refs). 주문 · 결제 기록은 수정하지 않는다.
//  · 금액 · 결제 상태는 저장하지 않고 조회 때 표준 미수(v_erp_order_receivable) · 결제 기록에서 읽는다 — 요청 시점이 아니라 지금 상태.
//  · 요청 금액 상한 = 주문의 미결제 금액(미수 잔액 − 확인 대기 결제 기록). 결제 기록 상한과 같은 규칙(unpaidOfOrders).
//  · 결제 기록 ↔ 요청 연결: 요청을 받은 담당자가, 요청에 묶인 주문에, 요청 생성 뒤 저장한 기록(취소 줄은 netRecordLinks 로 뺀다).
//  · 자동 처리 보고: 연결된 기록 합계가 요청 금액 이상이면 기록을 저장한 담당자의 몫을 처리 보고로 바꾼다(완료 확정은 요청자).
//    기록을 삭제 · 취소 · 수정해 합계가 모자라지면, 마지막 보고가 자동 보고였던 요청만 진행 중으로 되돌린다.
import { notStockDoc } from '@/lib/stock-doc-no'
import type { SupabaseClient } from '@supabase/supabase-js'
import {
  OPEN_STATUSES, PAY_REQ_METHODS, WR_TAG_MAX, payReqIsCard, payReqNeedsCard, payReqNeedsVat, recommendTagIds,
  type PayReqMethod, type PayReqPayload, type PayReqVat, type WrOrderBrief, type WrPayLink, type WrRef, type WrRow,
} from '@/lib/work-requests'
import { ROW_SELECT_KIND, applyAggregate, hintFor, kindReady, loadTags, normalize, type RawRow } from '@/lib/work-requests-server'
import { loadReceivableMap } from '@/lib/orders-portal-list'
import { loadPayStateMap } from '@/lib/pay-state-server'
import { unpaidOfOrders } from '@/lib/payment-records'
import { netRecordLinks } from '@/lib/payment-cancel-meta'
import { kindLabel } from '@/lib/payment-kind'
import { existingCardId } from '@/lib/customer-cards'
import { honorify } from '@/lib/contact-label'
import { broadcastWrChanged } from '@/lib/realtime-broadcast'
import { sendPush } from '@/lib/push-server'

const won = (n: number) => n.toLocaleString('ko-KR')
const chunk = <T,>(a: T[], n: number) => { const o: T[][] = []; for (let i = 0; i < a.length; i += n) o.push(a.slice(i, i + n)); return o }
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
export const PAY_REQ_MAX_ORDERS = 20
export const AUTO_REPORT_PREFIX = '(자동)'

type OrderRow = { id: string; order_no: string | null; order_date: string | null; bank_name: string | null; branch_name: string | null; manager_name: string | null; canceled_at: string | null; vendor_id: string | null; contact_id: string | null; card_id?: string | null }
const ORDER_COLS = 'id, order_no, order_date, bank_name, branch_name, manager_name, canceled_at, vendor_id, contact_id'

// 주문 행 읽기 — card_id(122)가 없는 환경이면 그 칸 없이
async function readOrders(admin: SupabaseClient, build: (cols: string) => PromiseLike<{ data: unknown; error: { message: string } | null }>): Promise<OrderRow[]> {
  let r = await build(`${ORDER_COLS}, card_id`)
  if (r.error) r = await build(ORDER_COLS)
  return r.error ? [] : ((r.data ?? []) as OrderRow[])
}

// 주문 요약 붙이기 — 청구 금액 · 미수 잔액 · 미결제 금액 · 결제 상태
async function briefsOf(admin: SupabaseClient, orders: OrderRow[], requested?: Map<string, number | null>): Promise<WrOrderBrief[]> {
  if (!orders.length) return []
  const ids = orders.map(o => o.id)
  const [recv, unpaid] = await Promise.all([loadReceivableMap(admin, ids), unpaidOfOrders(admin, ids)])
  const pay = recv ? await loadPayStateMap(admin, orders.map(o => ({ id: o.id, canceled: !!o.canceled_at })), recv) : new Map()
  const up = 'error' in unpaid ? null : unpaid
  return orders.map(o => {
    const rv = recv?.get(o.id), u = up?.get(o.id)
    const canceled = !!o.canceled_at
    return {
      id: o.id, order_no: o.order_no, order_date: o.order_date, where: [o.bank_name, o.branch_name].filter(Boolean).join(' ') || '주문',
      contact: o.manager_name ? honorify(o.manager_name) : null, vendor_id: o.vendor_id, contact_id: o.contact_id, card_id: o.card_id ?? null, canceled,
      billable: rv?.billable ?? 0, outstanding: canceled ? 0 : (rv?.outstanding ?? 0), pending: canceled ? 0 : (u?.pending ?? 0),
      unpaid: canceled ? 0 : (u?.unpaid ?? rv?.outstanding ?? 0), stage: (pay.get(o.id)?.stage as string | undefined) ?? null,
      requested: requested?.get(o.id) ?? null,
    }
  })
}

// 요청들이 가리키는 주문 요약을 한 번에 (목록 · 상세 공용). requested = 요청별 몫이 다르므로 호출 측이 refs 로 붙인다.
export async function loadOrderBriefMap(admin: SupabaseClient, orderIds: string[]): Promise<Map<string, WrOrderBrief>> {
  const ids = Array.from(new Set(orderIds.filter(id => UUID.test(id))))
  const out = new Map<string, WrOrderBrief>()
  if (!ids.length) return out
  const rows: OrderRow[] = []
  for (const ch of chunk(ids, 150)) rows.push(...await readOrders(admin, cols => admin.from('erp_orders').select(cols).in('id', ch)))
  for (const b of await briefsOf(admin, rows)) out.set(b.id, b)
  return out
}
export const briefsForRefs = (refs: WrRef[], map: Map<string, WrOrderBrief>): WrOrderBrief[] =>
  refs.filter(r => r.ref_type === 'order').map(r => { const b = map.get(r.ref_id); return b ? { ...b, requested: r.amount } : null }).filter((b): b is WrOrderBrief => !!b)

// 요청 작성 화면의 주문 검색 — 주문번호 · 은행 · 지점 · 고객명. 띄어 쓴 단어는 모두 들어 있어야 한다. 최근 주문 먼저, 취소 주문 제외.
export async function searchOrders(admin: SupabaseClient, q: string): Promise<WrOrderBrief[]> {
  const tokens = q.split(/\s+/).map(t => t.replace(/[,()%*\\]/g, '').trim()).filter(Boolean).slice(0, 5)
  if (!tokens.length) return []
  const rows = await readOrders(admin, cols => {
    let b = notStockDoc(admin.from('erp_orders').select(cols).is('canceled_at', null))   // 선매입 문서 제외
    for (const t of tokens) b = b.or(`order_no.ilike.%${t}%,bank_name.ilike.%${t}%,branch_name.ilike.%${t}%,manager_name.ilike.%${t}%`)
    return b.order('order_date', { ascending: false }).order('created_at', { ascending: false }).limit(30)
  })
  return briefsOf(admin, rows)
}

// 새 결제 진행 요청의 입력 검증 → 저장할 payload · refs · card_id
export async function validatePaymentRequest(admin: SupabaseClient, raw: unknown): Promise<{ error: string } | { payload: PayReqPayload; refs: WrRef[]; card_id: string | null; briefs: WrOrderBrief[] }> {
  if (!(await kindReady(admin))) return { error: '906 마이그레이션(업무 요청 유형 · 결제 진행 요청)이 아직 적용되지 않았습니다. SQL 편집기에서 906_work_request_kind.sql을 실행해주세요.' }
  const b = (raw ?? {}) as { method?: string; vat_kind?: string | null; orders?: { id?: string; amount?: number }[]; card_id?: string | null }
  const method = PAY_REQ_METHODS.includes(b.method as PayReqMethod) ? b.method as PayReqMethod : null
  if (!method) return { error: '결제 방식을 고르세요.' }
  const vat: PayReqVat | null = payReqNeedsVat(method) ? (b.vat_kind === 'taxable' || b.vat_kind === 'exempt' ? b.vat_kind : null) : null
  if (payReqNeedsVat(method) && !vat) return { error: '과세 구분(과세 · 면세)을 고르세요.' }
  const list = (Array.isArray(b.orders) ? b.orders : []).filter(o => o && typeof o.id === 'string' && UUID.test(o.id))
  if (!list.length) return { error: '결제할 주문을 고르세요.' }
  if (list.length > PAY_REQ_MAX_ORDERS) return { error: `주문은 ${PAY_REQ_MAX_ORDERS}건까지 묶을 수 있습니다.` }
  if (new Set(list.map(o => o.id)).size !== list.length) return { error: '같은 주문이 두 번 들어 있습니다.' }
  const map = await loadOrderBriefMap(admin, list.map(o => o.id as string))
  const refs: WrRef[] = []
  for (const o of list) {
    const br = map.get(o.id as string)
    if (!br) return { error: '주문을 찾을 수 없습니다.' }
    if (br.canceled) return { error: `취소된 주문(${br.order_no ?? ''})은 결제를 요청할 수 없습니다.` }
    const amount = Math.round(Number(o.amount ?? 0))
    if (!(amount > 0)) return { error: `주문 ${br.order_no ?? ''}의 요청 금액을 입력하세요.` }
    // 요청 금액은 미결제 금액보다 클 수 없다 (2026-12-07 사용자 결정 ④)
    if (amount > br.unpaid) return { error: `주문 ${br.order_no ?? ''}의 미결제 금액은 ${won(br.unpaid)}원입니다. ${won(amount)}원은 요청할 수 없습니다.${br.pending > 0 ? ` (미수 잔액 ${won(br.outstanding)}원 중 ${won(br.pending)}원은 이미 결제 기록이 있습니다)` : ''}` }
    refs.push({ ref_type: 'order', ref_id: br.id, amount })
  }
  let card_id: string | null = null
  if (payReqIsCard(method)) {
    card_id = b.card_id ? await existingCardId(admin, b.card_id) : null
    if (payReqNeedsCard(method) && !card_id) return { error: '수기 결제는 결제 카드를 골라야 합니다. 고객 카드 목록에서 고르거나 "새 카드 입력"으로 등록하세요.' }
  }
  const amount = refs.reduce((s, r) => s + (r.amount ?? 0), 0)
  return { payload: { method, vat_kind: vat, amount }, refs, card_id, briefs: briefsForRefs(refs, map) }
}

// 같은 주문에 이미 열려 있는 결제 진행 요청 (겹쳐 보내지 않게 안내 · 주문 상세 표시)
export async function openPaymentRequestsOfOrders(admin: SupabaseClient, orderIds: string[]): Promise<{ id: string; title: string; status: string; requester: string | null; assignees: string[]; order_ids: string[] }[]> {
  const ids = Array.from(new Set(orderIds.filter(id => UUID.test(id))))
  if (!ids.length || !(await kindReady(admin))) return []
  const { data: refs, error } = await admin.from('work_request_refs').select('request_id, ref_id').eq('ref_type', 'order').in('ref_id', ids.slice(0, 150))
  if (error || !refs?.length) return []
  const byReq = new Map<string, string[]>()
  for (const r of refs) byReq.set(r.request_id as string, [...(byReq.get(r.request_id as string) ?? []), r.ref_id as string])
  const { data: rows } = await admin.from('work_requests')
    .select('id, title, status, is_private, requester:employees!work_requests_requester_id_fkey(name), assignees:work_request_assignees(status, employee:employees!work_request_assignees_employee_id_fkey(name))')
    .in('id', Array.from(byReq.keys()).slice(0, 150)).eq('kind', 'payment').in('status', OPEN_STATUSES)
  const one = <T,>(v: T | T[] | null | undefined): T | null => (Array.isArray(v) ? v[0] ?? null : v ?? null)
  type R = { id: string; title: string; status: string; is_private: boolean | null; requester: { name: string } | { name: string }[] | null; assignees: { status: string; employee: { name: string } | { name: string }[] | null }[] | null }
  return ((rows ?? []) as unknown as R[]).map(r => ({
    id: r.id, title: r.is_private ? '비공개 결제 진행 요청' : r.title, status: r.status, requester: one(r.requester)?.name ?? null,
    assignees: (r.assignees ?? []).filter(a => a.status !== 'rejected' && a.status !== 'released').map(a => one(a.employee)?.name ?? '').filter(Boolean),
    order_ids: byReq.get(r.id) ?? [],
  }))
}

// 요청에 연결된 결제 기록 — 요청을 받은 담당자가 요청 생성 뒤 그 주문에 저장한 기록 (취소 줄을 뺀 금액)
export async function loadPayLinks(admin: SupabaseClient, row: Pick<WrRow, 'created_at' | 'refs' | 'assignees'>): Promise<{ links: WrPayLink[]; total: number }> {
  const orderIds = row.refs.filter(r => r.ref_type === 'order').map(r => r.ref_id)
  const who = new Set(row.assignees.filter(a => a.status !== 'rejected' && a.status !== 'released').map(a => a.employee?.id).filter((x): x is string => !!x))
  if (!orderIds.length || !who.size) return { links: [], total: 0 }
  const { data: raw, error } = await admin.from('order_payment_record_orders').select('record_id, order_id, amount').in('order_id', orderIds.slice(0, 150))
  if (error || !raw?.length) return { links: [], total: 0 }
  const net = await netRecordLinks(admin, raw as { record_id: string; order_id: string; amount: number }[])
  const recIds = Array.from(new Set(net.map(l => l.record_id)))
  if (!recIds.length) return { links: [], total: 0 }
  const BASE = 'id, method, pay_date, approval_number, card_last4, depositor_name, due_date, created_by, created_by_name, created_at, confirmed_at'
  let rr = await admin.from('order_payment_records').select(`${BASE}, card_entry, vat_kind`).in('id', recIds.slice(0, 150))
  if (rr.error) rr = await admin.from('order_payment_records').select(BASE).in('id', recIds.slice(0, 150)) as unknown as typeof rr
  const recs = new Map(((rr.data ?? []) as unknown as Record<string, string | null>[]).map(x => [x.id as string, x]))
  const links: WrPayLink[] = []
  const since = new Date(row.created_at).getTime()
  for (const l of net) {
    const x = recs.get(l.record_id)
    if (!x || !x.created_by || !who.has(x.created_by) || new Date(x.created_at ?? 0).getTime() < since) continue
    const tail = (s: string | null) => (s ?? '').replace(/\s/g, '').slice(-4)
    links.push({
      record_id: l.record_id, order_id: l.order_id, method: x.method as string, kind: kindLabel({ card_entry: (x.card_entry ?? null) as never, vat_kind: (x.vat_kind ?? null) as never }),
      pay_date: x.pay_date as string, amount: Number(l.amount ?? 0),
      clue: x.method === 'card' ? (x.approval_number ? `승인 끝 ${tail(x.approval_number)}` : '승인번호 미기재') : x.method === 'transfer' ? `입금자 ${x.depositor_name ?? '미기재'}` : `입금 예정 ${x.due_date ?? '미기재'}`,
      by: x.created_by_name, at: x.created_at as string, confirmed: !!x.confirmed_at,
    })
  }
  links.sort((a, b) => a.at.localeCompare(b.at))
  return { links, total: links.reduce((s, l) => s + l.amount, 0) }
}

// 결제 기록이 저장 · 수정 · 삭제 · 취소된 뒤 호출 — 열려 있는 결제 진행 요청을 다시 맞춘다(자동 처리 보고 · 되돌림).
//  actor = 방금 기록을 건드린 사람. 실패해도 결제 기록 저장은 그대로 둔다(호출 측에서 try/catch).
export async function syncPaymentRequests(admin: SupabaseClient, actor: { employeeId: string | null; employeeName: string | null }): Promise<{ reported: number; reverted: number }> {
  const out = { reported: 0, reverted: 0 }
  if (!(await kindReady(admin))) return out
  const { data, error } = await admin.from('work_requests').select(ROW_SELECT_KIND).eq('kind', 'payment').in('status', OPEN_STATUSES).limit(300)
  if (error || !data?.length) return out
  const rows = (data as unknown as RawRow[]).map(normalize).filter(r => r.payload && r.refs.length)
  const now = new Date().toISOString()
  for (const row of rows) {
    const need = row.payload!.amount
    const { total } = await loadPayLinks(admin, row)
    const mine = actor.employeeId ? row.assignees.find(a => a.employee?.id === actor.employeeId) ?? null : null
    const ids = [row.requester?.id, ...row.assignees.map(a => a.employee?.id)]
    if (total >= need) {
      // 자동 처리 보고 — 기록을 저장한 담당자의 몫만 (선착은 아직 아무도 수락하지 않았으면 저장한 사람이 맡은 것으로 본다)
      if (!mine || !['invited', 'accepted', 'in_progress'].includes(mine.status)) continue
      if (row.assign_mode === 'first' && mine.status === 'invited') {
        // 선착 — 수락 규칙과 같게: 아직 requested 인 요청만 수락자로 기록하고(동시 처리 방지) 나머지 초대는 해제한다
        const { data: took, error: tErr } = await admin.from('work_requests').update({ status: 'accepted', assignee_id: actor.employeeId, accepted_at: now })
          .eq('id', row.id).eq('status', 'requested').select('id')
        if (tErr || !took?.length) continue   // 다른 사람이 이미 수락함
        await admin.from('work_request_assignees').update({ status: 'released' }).eq('request_id', row.id).eq('status', 'invited').neq('id', mine.id)
      }
      const memo = `${AUTO_REPORT_PREFIX} 결제 기록 저장 — ${won(total)}원 기록 / 요청 ${won(need)}원`
      const { error: e1 } = await admin.from('work_request_assignees')
        .update({ status: 'done_reported', reported_at: now, accepted_at: mine.accepted_at ?? now, last_memo: memo, last_memo_at: now }).eq('id', mine.id)
      if (e1) continue
      await admin.from('work_requests').update({ last_memo: row.assignees.length > 1 ? `${actor.employeeName ?? ''}: ${memo}` : memo, last_memo_at: now }).eq('id', row.id)
      await applyAggregate(admin, row, now)
      await admin.from('work_request_events').insert({ request_id: row.id, actor_id: actor.employeeId, event: 'reported', memo })
      out.reported++
      await broadcastWrChanged(row.id, ids)
      if (row.requester?.id && row.requester.id !== actor.employeeId) {
        await sendPush(admin, [row.requester.id], {
          kind: 'wr_result', title: `처리 보고 — ${actor.employeeName ?? '담당자'}`,
          body: `${row.is_private ? '비공개 업무 요청' : row.title} · 결제 기록 저장 · 완료 확정을 기다립니다`, url: `/me/requests/${row.id}`, tag: `wr:${row.id}`,
        })
      }
    } else {
      // 되돌림 — 마지막 보고가 자동 보고였던 요청만 (사람이 직접 보고한 것은 건드리지 않는다)
      const reportedRows = row.assignees.filter(a => a.status === 'done_reported')
      if (!reportedRows.length) continue
      const { data: last } = await admin.from('work_request_events').select('memo').eq('request_id', row.id).eq('event', 'reported').order('created_at', { ascending: false }).limit(1)
      if (!((last?.[0]?.memo as string | null) ?? '').startsWith(AUTO_REPORT_PREFIX)) continue
      const { error: e1 } = await admin.from('work_request_assignees').update({ status: 'in_progress', reported_at: null }).in('id', reportedRows.map(a => a.id))
      if (e1) continue
      const memo = `${AUTO_REPORT_PREFIX} 결제 기록이 삭제 · 취소 · 수정되어 진행 중으로 되돌렸습니다 — ${won(total)}원 기록 / 요청 ${won(need)}원`
      await admin.from('work_requests').update({ last_memo: memo, last_memo_at: now }).eq('id', row.id)
      await applyAggregate(admin, row, now)
      await admin.from('work_request_events').insert({ request_id: row.id, actor_id: actor.employeeId, event: 'memo', memo })
      out.reverted++
      await broadcastWrChanged(row.id, ids)
    }
  }
  return out
}

// ── 주문 저장과 함께 보내는 결제 진행 요청 (713, 2026-12-10 사용자 결정 — 상담일지 · 주문서의 결제 진행 요청 상자) ──
//  새 요청 화면(POST /api/work-requests)과 같은 검증(validatePaymentRequest) · 같은 모양으로 한 건을 만든다.
//  화면에서 받지 않는 값은 자동: 제목 = "결제 진행 — 주문처 주문번호 · 금액", 마감 = 오늘 18시(지났으면 다음 날 18시),
//  업무 계열 = 제목의 단어로 추천된 태그(없으면 수금 · 계산서 → 회계 · 자금 → 첫 태그). 금액 '전액' = 저장 시점의 미결제 금액.
export async function createOrderPaymentRequest(admin: SupabaseClient, a: {
  orderId: string
  requester: { id: string; name: string | null }
  assigneeIds: string[]
  method: PayReqMethod; vatKind: PayReqVat | null
  amountMode: 'full' | 'part'; amount: number
  memo: string | null
  cardId: string | null
}): Promise<{ ok: true; id: string; amount: number; title: string } | { error: string }> {
  const ids = Array.from(new Set(a.assigneeIds.filter(id => UUID.test(id))))
  if (!ids.length) return { error: '결제 진행 담당을 고르세요.' }
  const { data: emps, error: eErr } = await admin.from('employees').select('id, name, is_active').in('id', ids)
  if (eErr) return { error: eErr.message }
  if ((emps ?? []).filter(e => e.is_active).length !== ids.length) return { error: '결제 진행 담당 중 찾을 수 없거나 비활성인 직원이 있습니다.' }
  const brief = (await loadOrderBriefMap(admin, [a.orderId])).get(a.orderId)
  if (!brief) return { error: '주문을 찾을 수 없습니다.' }
  const amount = a.amountMode === 'full' ? brief.unpaid : Math.round(a.amount)
  if (!(amount > 0)) return { error: a.amountMode === 'full' ? '이 주문은 미결제 금액이 없습니다(선결제 사용 · 0원 주문 등).' : '요청 금액을 입력하세요.' }
  const pay = await validatePaymentRequest(admin, { method: a.method, vat_kind: a.vatKind, orders: [{ id: a.orderId, amount }], card_id: a.cardId })
  if ('error' in pay) return { error: pay.error }

  const title = `결제 진행 — ${brief.where} ${brief.order_no ?? ''} · ${won(amount)}원`
  const now = new Date()
  const kst = (d: Date) => new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Seoul' }).format(d)
  let due = new Date(`${kst(now)}T18:00:00+09:00`)
  if (due.getTime() <= now.getTime() + 30 * 60 * 1000) due = new Date(`${kst(new Date(now.getTime() + 24 * 3600 * 1000))}T18:00:00+09:00`)
  // 업무 계열(904) — 태그 마스터가 있으면 1개 이상 필요
  const tags = (await loadTags(admin)).filter(t => t.active)
  let tagIds: string[] = []
  if (tags.length) {
    tagIds = recommendTagIds(title, tags).slice(0, WR_TAG_MAX)
    if (!tagIds.length) tagIds = [(tags.find(t => t.code === 'collect') ?? tags.find(t => t.code === 'acct') ?? tags[0]).id]
  }

  const r = await admin.from('work_requests').insert({
    kind: 'payment', payload: pay.payload, card_id: pay.card_id,
    requester_id: a.requester.id, assignee_id: ids.length === 1 ? ids[0] : null, assign_mode: ids.length > 1 ? 'first' : 'single', title,
    content: a.memo, link: null, due_at: due.toISOString(), is_urgent: false, is_private: false,
  }).select('id').single()
  if (r.error) return { error: hintFor(r.error.message) }
  const reqId = r.data.id as string
  const undo = async (msg: string) => { await admin.from('work_requests').delete().eq('id', reqId); return { error: hintFor(msg) } }
  const { error: asgErr } = await admin.from('work_request_assignees').insert(ids.map(id => ({ request_id: reqId, employee_id: id, status: 'invited' })))
  if (asgErr) return undo(asgErr.message)
  if (tagIds.length) {
    const { error: tagErr } = await admin.from('work_request_tag_links').insert(tagIds.map(tag_id => ({ request_id: reqId, tag_id })))
    if (tagErr) return undo(tagErr.message)
  }
  const { error: refErr } = await admin.from('work_request_refs').insert(pay.refs.map(x => ({ request_id: reqId, ref_type: x.ref_type, ref_id: x.ref_id, amount: x.amount })))
  if (refErr) return undo(refErr.message)
  await admin.from('work_request_events').insert({ request_id: reqId, actor_id: a.requester.id, event: 'created', memo: `결제 진행 · 주문 1건 · ${won(amount)}원 · 주문 저장과 함께 보냄` })
  await broadcastWrChanged(reqId, [a.requester.id, ...ids])
  await sendPush(admin, ids.filter(id => id !== a.requester.id), {
    kind: 'wr_new', title: `새 업무 요청 — ${a.requester.name ?? '요청자'}`, body: `${title} · 결제 진행`, url: `/me/requests/${reqId}`, tag: `wr:${reqId}`,
  })
  return { ok: true, id: reqId, amount, title }
}
