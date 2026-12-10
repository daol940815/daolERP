import type { SupabaseClient } from '@supabase/supabase-js'
import { fetchAllRows } from './fetch-all-rows'
import { loadConsultReqMap, CONSULT_REQ_LABEL, type ConsultReqRow, type ConsultReqState } from './order-reply'
import { loadPartialMap } from './consult-groups-server'

// 주문 진행 요청 목록 (2026-12-02 실무자 요청 · 사용자 승인) — 화면 /orders/requests
// 상담일지 목록 위 요청 카드 4개(내 상담 · 나에게 요청됨 · 내가 요청함 · 주문 입력됨)를 떼어 별도 메뉴로.
// 한 요청 = 한 줄(상담 단위). 요청 상태는 상담일지와 같은 판정(lib/order-reply.ts loadConsultReqMap)을 쓴다.
//   내가 받은 = order_assignee_id = 나 (처리 불가로 돌려보내거나 전달하면 진행자가 바뀌어 빠진다)
//   내가 보낸 = order_requested_by = 나 (재요청 · 전달해도 요청자는 처음 요청한 사람 — lib/order-request.ts)
// 요청 취소는 요청 칸을 모두 비우므로 양쪽에서 사라진다. 숨김 삭제된 상담은 뺀다.

// 요청 상태 → 묶음. 상담일지 '주문 진행' 칩과 같은 묶음(상담일지 목록 API 도 이것을 쓴다).
// converted(주문 입력됨) = 회신 받을 사람이 없는 주문(요청자가 직접 입력 등) — 회신이 오지 않으므로 완료로 본다.
export type ReqGroup = 'requested' | 'unable' | 'waiting' | 'done'
export const REQ_GROUP: Record<ConsultReqState, ReqGroup> = {
  requested: 'requested', returned: 'unable', unable: 'unable',
  waiting: 'waiting', converted: 'done', done: 'done', changed: 'done',
}

export type ReqTab = 'inbox' | 'outbox'
// 목록 묶음 — 진행 대기 / 처리 불가 / 회신 대기 / 완료 / 종결(요청 중 상담을 손으로 종결)
export type ReqListGroup = ReqGroup | 'closed'

export interface ReqListRow {
  id: string
  consult_date: string
  bank_name: string | null
  branch_name: string | null
  manager_name: string | null
  status: string
  writer_name: string | null
  requester_name: string | null
  assignee_name: string | null
  requested_at: string | null
  request_memo: string | null
  item_name: string | null       // 첫 본 상품
  item_more: number              // 그 외 본 상품 수
  consult_total: number
  master_linked: boolean
  state: ConsultReqState | null
  state_label: string
  group: ReqListGroup
  last_by: string | null         // 최근 회신 (처리 불가 · 완료 회신)
  last_memo: string | null
  last_at: string | null
  orders: { id: string; order_no: string | null }[]
}

const nm = (v: unknown): string | null =>
  (Array.isArray(v) ? (v[0] as { name?: string } | undefined)?.name : (v as { name?: string } | null)?.name) ?? null
const chunk = <T,>(a: T[], n: number) => Array.from({ length: Math.ceil(a.length / n) }, (_, i) => a.slice(i * n, i * n + n))

export async function loadOrderRequestList(admin: SupabaseClient, employeeId: string, tab: ReqTab): Promise<ReqListRow[]> {
  const col = tab === 'inbox' ? 'order_assignee_id' : 'order_requested_by'
  const res = await fetchAllRows<Record<string, unknown>>((from, to) => admin.from('erp_consultations')
    .select('id, consult_date, bank_name, branch_name, manager_name, status, vendor_id, contact_id, created_at, '
      + 'order_assignee_id, order_requested_by, order_requested_at, order_request_memo, '
      + 'writer:employees!erp_consultations_employee_id_fkey(name), '
      + 'assignee:employees!erp_consultations_order_assignee_id_fkey(name), '
      + 'requester:employees!erp_consultations_order_requested_by_fkey(name)')
    .eq(col, employeeId).is('deleted_at', null)
    .order('order_requested_at', { ascending: false, nullsFirst: false })
    .order('id')
    .range(from, to) as unknown as PromiseLike<{ data: Record<string, unknown>[] | null; error: { message: string } | null }>)
  if ('error' in res) throw new Error(res.error)
  const data = res.data
  if (!data.length) return []
  const ids = data.map(r => r.id as string)

  // 품목 요약(본 상품만 — 부자재 · 비용 품목 제외, 상담일지 목록과 같은 기준) · 상담 합계
  type It = { consultation_id: string; line_no: number; parent_line_no: number | null; item_name: string | null; line_total: number | null; is_shipping: boolean | null }
  const mains = new Map<string, string[]>()
  const totals = new Map<string, number>()
  await Promise.all(chunk(ids, 150).map(async ch => {
    const { data: items } = await admin.from('erp_consultation_items')
      .select('consultation_id, line_no, parent_line_no, item_name, line_total, is_shipping')
      .in('consultation_id', ch).order('line_no')
    for (const it of (items ?? []) as unknown as It[]) {
      totals.set(it.consultation_id, (totals.get(it.consultation_id) ?? 0) + (it.line_total ?? 0))
      if (it.parent_line_no == null && it.is_shipping !== true) mains.set(it.consultation_id, [...(mains.get(it.consultation_id) ?? []), it.item_name ?? ''])
    }
  }))

  const reqMap = await loadConsultReqMap(admin, data.map(r => ({
    id: r.id as string, status: (r.status as string | null) ?? null,
    order_assignee_id: (r.order_assignee_id as string | null) ?? null,
    order_requested_by: (r.order_requested_by as string | null) ?? null,
    order_requested_at: (r.order_requested_at as string | null) ?? null,
  }) as ConsultReqRow))

  // 연결 주문 번호 (취소 제외 — reqMap 이 이미 거른 id)
  const orderIds = Array.from(new Set(Array.from(reqMap.values()).flatMap(v => v.order_ids)))
  const orderNo = new Map<string, string | null>()
  await Promise.all(chunk(orderIds, 150).map(async ch => {
    const { data: os } = await admin.from('erp_orders').select('id, order_no').in('id', ch)
    for (const o of os ?? []) orderNo.set(o.id as string, (o.order_no as string | null) ?? null)
  }))

  // 부분 전환 (713) — 진행중인데 이미 쓴 주문이 있는 요청: 남은 보내는분 그룹이 있다
  const partialMap = await loadPartialMap(admin, data.filter(r => r.status === '진행중' && (reqMap.get(r.id as string)?.order_ids.length ?? 0) > 0).map(r => r.id as string))
    .catch(() => new Map<string, { done: number; total: number }>())

  return data.map(r => {
    const id = r.id as string
    const info = reqMap.get(id) ?? null
    const status = (r.status as string) ?? '진행중'
    const part = partialMap.get(id)
    // 손으로 종결한 상담은 요청 상태와 상관없이 '종결'. 요청 표시가 없는(드문) 행은 진행 대기로 둔다.
    const group: ReqListGroup = status === '종결' ? 'closed' : info ? REQ_GROUP[info.state] : 'requested'
    const names = mains.get(id) ?? []
    return {
      id,
      consult_date: r.consult_date as string,
      bank_name: (r.bank_name as string | null) ?? null,
      branch_name: (r.branch_name as string | null) ?? null,
      manager_name: (r.manager_name as string | null) ?? null,
      status,
      writer_name: nm(r.writer),
      requester_name: nm(r.requester),
      assignee_name: nm(r.assignee),
      requested_at: (r.order_requested_at as string | null) ?? null,
      request_memo: (r.order_request_memo as string | null) ?? null,
      item_name: names[0] ?? null,
      item_more: Math.max(0, names.length - 1),
      consult_total: totals.get(id) ?? 0,
      master_linked: !!r.vendor_id && !!r.contact_id,
      state: info?.state ?? null,
      state_label: group === 'closed' ? '종결' : part && part.done < part.total ? `부분 전환 ${part.done}/${part.total}` : info ? CONSULT_REQ_LABEL[info.state] : CONSULT_REQ_LABEL.requested,
      group,
      last_by: info?.last_by ?? null,
      last_memo: info?.last_memo ?? null,
      last_at: info?.last_at ?? null,
      orders: (info?.order_ids ?? []).map(oid => ({ id: oid, order_no: orderNo.get(oid) ?? null })),
    }
  })
}
