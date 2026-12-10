// 상담일지 보내는분 그룹 — 서버 전용 (713, 2026-12-10). 규칙 · 모양은 lib/consult-groups.ts
//  · 그룹이 어느 주문으로 갔는지는 저장해 두지 않고 읽을 때 대조한다: 그 상담의 취소 안 된 주문 중 그룹의 본 상품 줄 번호(712)가 들어 있는 주문
//    (+ 줄을 모두 새로 쳐서 번호가 끊긴 경우를 대비해 pay_groups 의 order_id). 주문을 취소하면 그 그룹은 다시 '전환 전'이 된다.
//  · 상담 상태: 그룹이 하나면 지금처럼 첫 주문에서 '주문전환'. 둘 이상이면 모든 그룹이 주문으로 가야 '주문전환' — 그 전에는 '진행중'(부분 전환).
//  · 부분 전환된 상담은 수정 · 종결 · 삭제를 막는다(남은 그룹은 주문서에서 고친다). 남은 그룹을 주문하지 않으려면 '전환 마감'.
import type { SupabaseClient } from '@supabase/supabase-js'
import {
  cleanPayGroups, cleanPayPreset, emptyPayGroup, normSender, payPresetProblem, samePayPreset, senderGroups, senderLabel,
  type PayGroupEntry, type PayRequestPreset, type SenderGroup, type SenderLine,
} from '@/lib/consult-groups'
import { existingCardId } from '@/lib/customer-cards'
import { cardNumberBlock } from '@/lib/card-number-guard'
import { createOrderPaymentRequest } from '@/lib/work-request-payment'

type Row = Record<string, unknown>
const chunk = <T,>(a: T[], n: number) => { const o: T[][] = []; for (let i = 0; i < a.length; i += n) o.push(a.slice(i, i + n)); return o }

export const consultLines = (items: Row[]): SenderLine[] => items.map((it, i) => ({
  line_no: Number(it.line_no) || i + 1,
  parent_line_no: (it.parent_line_no as number | null) ?? null,
  sender_name: (it.sender_name as string | null) ?? null,
  is_shipping: it.is_shipping === true,
  line_key: (it.line_key as string | null) ?? null,
  item_name: (it.item_name as string | null) ?? null,
  quantity: Number(it.quantity) || 0,
  line_total: Number(it.line_total) || 0,
}))

export interface GroupState extends SenderGroup {
  index: number
  label: string
  entry: PayGroupEntry
  orders: { id: string; order_no: string | null }[]   // 이 그룹으로 만든 주문(취소 제외)
  converted: boolean
  card_id: string | null            // 이 그룹이 쓰는 결제 카드(따로 적었으면 그 값, 아니면 상담 공통)
  invoice_email: string | null
}
export interface ConsultGroupState {
  groups: GroupState[]
  multi: boolean                    // 보내는분이 둘 이상
  done: number                      // 주문으로 간 그룹 수
  partial: boolean                  // 진행중인데 일부 그룹만 주문으로 감(수정 잠금)
  live_order_count: number
}

/** 상담 1건의 그룹 상태 — consult 는 erp_consultations 행(sender_name · pay_groups · card_id · invoice_email · status), items 는 상담 품목 행 */
export async function loadConsultGroupState(admin: SupabaseClient, consult: Row, items: Row[]): Promise<ConsultGroupState> {
  const base = senderGroups(consultLines(items), consult.sender_name as string | null)
  const entries = cleanPayGroups(consult.pay_groups)
  const { data: os } = await admin.from('erp_orders').select('id, order_no, canceled_at').eq('consultation_id', consult.id as string)
  const live = ((os ?? []) as { id: string; order_no: string | null; canceled_at: string | null }[]).filter(o => !o.canceled_at)
  const keyOrders = new Map<string, Set<string>>()   // 줄 번호 → 주문 id
  for (const ch of chunk(live.map(o => o.id), 150)) {
    const { data, error } = await admin.from('erp_order_items').select('order_id, line_key').in('order_id', ch).not('line_key', 'is', null).limit(5000)
    if (error) break   // 712 미적용 — 줄 번호 대조 없이
    for (const r of data ?? []) {
      const k = String(r.line_key)
      keyOrders.set(k, (keyOrders.get(k) ?? new Set()).add(r.order_id as string))
    }
  }
  const liveById = new Map(live.map(o => [o.id, o]))
  const groups: GroupState[] = base.map((g, index) => {
    const entry = entries.find(e => e.sender === g.sender) ?? emptyPayGroup(g.sender)
    const ids = new Set<string>()
    for (const k of g.main_line_keys) for (const id of Array.from(keyOrders.get(k) ?? [])) ids.add(id)
    if (entry.order_id && liveById.has(entry.order_id)) ids.add(entry.order_id)
    if (entry.sent?.order_id && liveById.has(entry.sent.order_id)) ids.add(entry.sent.order_id)
    const orders = Array.from(ids).map(id => liveById.get(id)!).map(o => ({ id: o.id, order_no: o.order_no }))
      .sort((a, b) => String(a.order_no ?? '').localeCompare(String(b.order_no ?? '')))
    return {
      ...g, index, label: senderLabel(g.sender), entry, orders, converted: orders.length > 0,
      card_id: entry.own ? entry.card_id : ((consult.card_id as string | null) ?? null),
      invoice_email: entry.own ? entry.invoice_email : ((consult.invoice_email as string | null) ?? null),
    }
  })
  const multi = groups.length > 1
  const done = groups.filter(g => g.converted).length
  return { groups, multi, done, partial: multi && consult.status === '진행중' && done > 0 && done < groups.length, live_order_count: live.length }
}

/** 상담 목록용 — 진행중인데 주문이 있는 상담(= 부분 전환 후보)의 그룹 진행을 한 번에. 주문이 없는 상담은 넣지 말 것 */
export async function loadPartialMap(admin: SupabaseClient, consultIds: string[]): Promise<Map<string, { done: number; total: number }>> {
  const out = new Map<string, { done: number; total: number }>()
  if (!consultIds.length) return out
  for (const ch of chunk(consultIds, 100)) {
    const [c, it] = await Promise.all([
      admin.from('erp_consultations').select('*').in('id', ch),
      admin.from('erp_consultation_items').select('*').in('consultation_id', ch).order('line_no').limit(5000),
    ])
    if (c.error || it.error) continue
    const byConsult = new Map<string, Row[]>()
    for (const r of (it.data ?? []) as Row[]) byConsult.set(r.consultation_id as string, [...(byConsult.get(r.consultation_id as string) ?? []), r])
    for (const row of (c.data ?? []) as Row[]) {
      const st = await loadConsultGroupState(admin, row, byConsult.get(row.id as string) ?? [])
      if (st.multi) out.set(row.id as string, { done: st.done, total: st.groups.length })
    }
  }
  return out
}

/** 상담 저장 때 받은 pay_groups → 저장할 값. 이미 나간 요청(sent) · 주문 연결(order_id)은 화면 값이 아니라 저장된 값을 지킨다 */
export async function buildPayGroupsForSave(admin: SupabaseClient, a: {
  raw: unknown
  lines: SenderLine[]; docSender: string | null
  commonCardId: string | null
  prev: unknown
  me: { employeeId: string | null; employeeName: string | null }
}): Promise<{ entries: PayGroupEntry[] } | { error: string }> {
  const groups = senderGroups(a.lines, a.docSender)
  const incoming = cleanPayGroups(a.raw)
  const prev = cleanPayGroups(a.prev)
  const now = new Date().toISOString()
  const out: PayGroupEntry[] = []
  const assigneeIds = new Set<string>()
  for (const g of groups) {
    const inc = incoming.find(e => e.sender === g.sender)
    const old = prev.find(e => e.sender === g.sender)
    const e: PayGroupEntry = { ...emptyPayGroup(g.sender), sent: old?.sent ?? null, order_id: old?.order_id ?? null }
    if (inc?.own) {
      e.own = true
      e.card_id = inc.card_id ? await existingCardId(admin, inc.card_id) : null
      e.invoice_email = inc.invoice_email
    }
    if (old?.sent) e.pay_request = old.pay_request   // 나간 요청은 고치지 않는다 — 업무 요청 화면에서 관리
    else if (inc?.pay_request) {
      const p: PayRequestPreset = inc.pay_request
      const block = cardNumberBlock(p.memo)
      if (block) return { error: block }
      const where = groups.length > 1 ? `${senderLabel(g.sender)} 그룹` : undefined
      const prob = payPresetProblem(p, { hasCard: !!(e.own ? e.card_id : a.commonCardId), total: g.total, where })
      if (prob) return { error: prob }
      const keep = old?.pay_request && samePayPreset(old.pay_request, p) && old.pay_request.set_by
      e.pay_request = keep
        ? { ...p, set_by: old!.pay_request!.set_by, set_by_name: old!.pay_request!.set_by_name ?? null, set_at: old!.pay_request!.set_at ?? null }
        : { ...p, set_by: a.me.employeeId, set_by_name: a.me.employeeName, set_at: now }
      for (const id of p.assignee_ids) assigneeIds.add(id)
    }
    if (e.own || e.pay_request || e.sent || e.order_id) out.push(e)
  }
  if (assigneeIds.size) {
    const { data, error } = await admin.from('employees').select('id, is_active').in('id', Array.from(assigneeIds))
    if (error) return { error: error.message }
    if ((data ?? []).filter(x => x.is_active).length !== assigneeIds.size) return { error: '결제 진행 담당 중 찾을 수 없거나 비활성인 직원이 있습니다.' }
  }
  return { entries: out }
}

/** 주문이 상담에서 저장된 뒤 — 그룹에 주문을 적고, 상담 상태를 맞춘다(그룹 하나 = 바로 '주문전환', 둘 이상 = 모두 끝나야). */
export async function recordConsultOrder(admin: SupabaseClient, consultationId: string, orderId: string, groupSender: string | null | undefined):
  Promise<{ sender: string | null; entry: PayGroupEntry | null; multi: boolean; remaining: number; has713: boolean }> {
  const { data: consult } = await admin.from('erp_consultations').select('*').eq('id', consultationId).maybeSingle()
  const has713 = !!consult && 'pay_groups' in (consult as Row)
  if (!consult || !has713) {
    await admin.from('erp_consultations').update({ status: '주문전환' }).eq('id', consultationId)
    return { sender: null, entry: null, multi: false, remaining: 0, has713 }
  }
  const { data: items } = await admin.from('erp_consultation_items').select('*').eq('consultation_id', consultationId).order('line_no')
  const c = consult as Row
  const base = senderGroups(consultLines((items ?? []) as Row[]), c.sender_name as string | null)
  const want = groupSender == null ? null : normSender(groupSender)
  // 어느 그룹의 주문인지: 화면이 알려 준 그룹(있을 때) → 그룹이 하나면 그 그룹 → 모름(줄 번호 대조에 맡김)
  const sender = want != null && base.some(g => g.sender === want) ? want : base.length === 1 ? base[0].sender : null
  let entries = cleanPayGroups(c.pay_groups)
  let entry: PayGroupEntry | null = null
  if (sender != null) {
    entry = entries.find(e => e.sender === sender) ?? null
    if (!entry) { entry = emptyPayGroup(sender); entries = [...entries, entry] }
    // 적혀 있던 주문이 취소됐으면(상담이 '진행중'으로 돌아온 뒤 다시 전환) 새 주문으로 바꾼다
    let stale = false
    if (entry.order_id && entry.order_id !== orderId) {
      const { data: old } = await admin.from('erp_orders').select('id, canceled_at').eq('id', entry.order_id).maybeSingle()
      stale = !old || !!(old as Row).canceled_at
    }
    if (!entry.order_id || stale) {
      entry.order_id = orderId
      await admin.from('erp_consultations').update({ pay_groups: entries }).eq('id', consultationId)
    }
  }
  const st = await loadConsultGroupState(admin, { ...c, pay_groups: entries }, (items ?? []) as Row[])
  const remaining = st.groups.filter(g => !g.converted).length
  if (!st.multi || remaining === 0) await admin.from('erp_consultations').update({ status: '주문전환' }).eq('id', consultationId)
  return { sender, entry, multi: st.multi, remaining, has713 }
}

/** 주문 저장과 함께 결제 진행 요청 보내기 — 실패해도 주문은 그대로(문구만 돌려준다). 상담 그룹이 있으면 나간 요청을 적는다. */
export async function sendOrderPayRequest(admin: SupabaseClient, a: {
  orderId: string
  raw: unknown                                     // 주문서의 결제 진행 요청 상자 값
  cardId: string | null                            // 주문의 결제 카드
  me: { employeeId: string | null; employeeName: string | null }
  consultationId?: string | null
  groupSender?: string | null                      // recordConsultOrder 가 정한 그룹
}): Promise<{ sent: { id: string; amount: number } | null; warning: string | null }> {
  const p = cleanPayPreset(a.raw)
  if (!p) return { sent: null, warning: null }
  const fail = (m: string) => ({ sent: null, warning: `결제 진행 요청은 보내지 못했습니다: ${m} — 주문 상세의 결제 기록 줄 '결제 진행 요청'에서 다시 보내 주세요.` })
  if (!a.me.employeeId) return fail('직원 정보와 연결되지 않은 계정입니다')
  const block = cardNumberBlock(p.memo)
  if (block) return fail(block)
  // 요청자: 상담에서 정한 값 그대로면 상담에서 정한 사람, 주문서에서 고쳤거나 새로 정했으면 주문서를 저장한 사람
  let requester = { id: a.me.employeeId, name: a.me.employeeName }
  let entries: PayGroupEntry[] = []
  let entry: PayGroupEntry | null = null
  if (a.consultationId && a.groupSender != null) {
    const { data: c } = await admin.from('erp_consultations').select('pay_groups').eq('id', a.consultationId).maybeSingle()
    entries = cleanPayGroups((c as Row | null)?.pay_groups)
    entry = entries.find(e => e.sender === a.groupSender) ?? null
    const preset = entry && !entry.sent ? entry.pay_request : null
    if (preset?.set_by && preset.set_by !== a.me.employeeId && samePayPreset(preset, p)) {
      const { data: emp } = await admin.from('employees').select('id, name, is_active').eq('id', preset.set_by).maybeSingle()
      if (emp?.is_active) requester = { id: emp.id as string, name: (emp.name as string | null) ?? null }
    }
  }
  const made = await createOrderPaymentRequest(admin, {
    orderId: a.orderId, requester, assigneeIds: p.assignee_ids, method: p.method, vatKind: p.vat_kind,
    amountMode: p.amount_mode, amount: p.amount, memo: p.memo, cardId: a.cardId,
  })
  if ('error' in made) return fail(made.error)
  if (a.consultationId && a.groupSender != null) {
    if (!entry) { entry = emptyPayGroup(a.groupSender); entries.push(entry) }
    if (!entry.sent) {
      entry.sent = { request_id: made.id, order_id: a.orderId, at: new Date().toISOString() }
      if (!entry.pay_request) entry.pay_request = { ...p, set_by: a.me.employeeId, set_by_name: a.me.employeeName, set_at: entry.sent.at }
      if (!entry.order_id) entry.order_id = a.orderId
      await admin.from('erp_consultations').update({ pay_groups: entries }).eq('id', a.consultationId)
    }
  }
  return { sent: { id: made.id, amount: made.amount }, warning: null }
}
