// 주문 방법 판정에 필요한 품목 · 매입처 구분 읽기 (1000, 품목관리 트랙 — lib/order-method.ts 참고)
import type { SupabaseClient } from '@supabase/supabase-js'
import { isDone, isRequestMethod, productMethodOf, resolveMethod, type MethodContext, type MethodItem, type OrderMethod } from '@/lib/order-method'
import { fetchAllRows } from '@/lib/fetch-all-rows'

const chunk = <T,>(a: T[], n: number) => Array.from({ length: Math.ceil(a.length / n) }, (_, i) => a.slice(i * n, i * n + n))

/** 품목(주문 방법 · 비용 품목)과 매입 별칭 → 매입처 구분(purchase_kind) · 기본 주문 방법(order_method, 1005)을 읽는다. 1000 · 703 · 602 · 1005 미적용이면 그 칸 없이 */
export async function loadMethodContext(
  admin: SupabaseClient,
  items: { product_id?: string | null; purchase_alias_id?: string | null }[],
): Promise<MethodContext> {
  const products: MethodContext['products'] = new Map()
  const vendorKind: MethodContext['vendorKind'] = new Map()
  const vendorMethod = new Map<string, string | null>()
  let legacyPo = false   // vendors.order_method 칸이 없음 = 1005 적용 전(1005가 칸 추가와 품목 po → NULL 을 한 번에 한다)
  const pids = Array.from(new Set(items.map(i => i.product_id).filter(Boolean))) as string[]
  const aids = Array.from(new Set(items.map(i => i.purchase_alias_id).filter(Boolean))) as string[]

  await Promise.all([
    ...chunk(pids, 150).map(async ch => {
      for (const cols of ['id, order_method, is_shipping', 'id, is_shipping', 'id']) {
        const { data, error } = await admin.from('erp_products').select(cols).in('id', ch)
        if (error) continue
        for (const p of (data ?? []) as unknown as { id: string; order_method?: string; is_shipping?: boolean }[]) {
          products.set(p.id, { order_method: p.order_method ?? null, is_shipping: p.is_shipping ?? false })
        }
        break
      }
    }),
    ...chunk(aids, 150).map(async ch => {
      for (const cols of ['id, vendors(purchase_kind, order_method)', 'id, vendors(purchase_kind)']) {
        const { data, error } = await admin.from('erp_vendor_aliases').select(cols).in('id', ch)
        if (error) { if (/order_method/i.test(error.message)) legacyPo = true; continue }
        for (const a of (data ?? []) as unknown as { id: string; vendors: { purchase_kind?: string | null; order_method?: string | null } | null }[]) {
          vendorKind.set(a.id, a.vendors?.purchase_kind ?? null)
          vendorMethod.set(a.id, a.vendors?.order_method ?? null)
        }
        break
      }
    }),
    // 별칭이 하나도 없으면 위에서 칸 유무를 알 수 없으니 따로 확인
    (async () => {
      if (aids.length) return
      const { error } = await admin.from('vendors').select('order_method').limit(1)
      if (error && /order_method/i.test(error.message)) legacyPo = true
    })(),
  ])
  return { products, vendorKind, vendorMethod, legacyPo }
}

/** 품목 목록에 실제 주문 방법(method_effective)을 붙인다 — 품목 '매입처 기본값'(NULL)은 매입처를 따른 결과. 1005 적용 전이면 품목 'po'를 NULL로 보여 준다 */
export async function attachProductMethods(admin: SupabaseClient, rows: Record<string, unknown>[]): Promise<void> {
  const ctx = await loadMethodContext(admin, rows.map(r => ({ purchase_alias_id: r.purchase_alias_id as string | null })))
  for (const r of rows) {
    if (ctx.legacyPo && r.order_method === 'po') r.order_method = null
    r.method_effective = productMethodOf(r as unknown as Parameters<typeof productMethodOf>[0], ctx).method
  }
}

/** 매입처의 기본 주문 방법을 next(NULL = 자동)로 바꾸면 달라지는 주문 줄 수 — 바꾸기 전 확인 창용 (2026-12-24).
 *  to_request = 아직 안 보낸 줄이 구매 요청으로 / to_po = 발주서로 / to_none = 발주 없음으로 / reopened = 끝난 줄이 다시 할 일로 */
export async function vendorMethodImpact(admin: SupabaseClient, vendorId: string, next: OrderMethod | null) {
  const { data: al, error: aErr } = await admin.from('erp_vendor_aliases').select('id').eq('vendor_id', vendorId).eq('alias_type', 'purchase')
  if (aErr) return { error: aErr.message }
  const aids = (al ?? []).map(a => a.id as string)
  type Row = MethodItem & { id: string; order_id: string; is_canceled: boolean; bought_at?: string | null }
  const items: Row[] = []
  for (const ch of chunk(aids, 100)) {
    let err = ''
    for (const cols of METHOD_ITEM_COLS) {
      const r = await fetchAllRows<Row>((f, t) => admin.from('erp_order_items').select(cols).in('purchase_alias_id', ch).order('id').range(f, t) as unknown as PromiseLike<{ data: Row[] | null; error: { message: string } | null }>)
      if ('error' in r) { err = r.error; continue }
      err = ''; items.push(...r.data.filter(x => !x.is_canceled)); break
    }
    if (err) return { error: err }
  }
  // 취소된 주문 · 업로드 원본 주문은 뺀다(발주 상태는 직접 입력 주문에만 있음)
  const live = new Set<string>()
  for (const ch of chunk(Array.from(new Set(items.map(i => i.order_id))), 150)) {
    const { data, error } = await admin.from('erp_orders').select('id').in('id', ch).eq('source', 'direct').is('canceled_at', null)
    if (error) return { error: error.message }
    for (const o of data ?? []) live.add(o.id as string)
  }
  const rows = items.filter(i => live.has(i.order_id))
  // 줄 → 담긴 유효 발주서가 발송됐는지 (주문 목록 발주 상태와 같은 기준 — 수정 반영 뒤 안 보낸 발주서는 '안 보냄')
  const poIds = new Map<string, boolean>()
  for (const ch of chunk(Array.from(live), 150)) {
    const { data, error } = await admin.from('erp_purchase_orders').select('id, sent_at').eq('status', 'active').in('order_id', ch)
    if (error) return { error: error.message }
    for (const p of data ?? []) poIds.set(p.id as string, !!p.sent_at)
  }
  const { loadUnsentRevisions } = await import('@/lib/po-revise')
  const sentIds = Array.from(poIds).filter(([, s]) => s).map(([id]) => id)
  if (sentIds.length) for (const id of Array.from(await loadUnsentRevisions(admin, sentIds))) poIds.set(id, false)
  const linked = new Map<string, boolean>()
  for (const ch of chunk(Array.from(poIds.keys()), 150)) {
    const r = await fetchAllRows<{ po_id: string; order_item_id: string }>((f, t) =>
      admin.from('erp_purchase_order_items').select('po_id, order_item_id').in('po_id', ch).not('order_item_id', 'is', null).order('id').range(f, t))
    if ('error' in r) return { error: r.error }
    for (const x of r.data) linked.set(x.order_item_id, (linked.get(x.order_item_id) ?? false) || poIds.get(x.po_id) === true)
  }

  const before = await loadMethodContext(admin, rows)
  if (before.legacyPo) return { error: '1005 마이그레이션(매입처 기본 주문 방법)이 아직 적용되지 않았습니다. SQL 편집기에서 실행해주세요.' }
  const after: MethodContext = { ...before, vendorMethod: new Map(aids.map(id => [id, next])) }
  const orders = { to_request: new Set<string>(), to_po: new Set<string>(), to_none: new Set<string>(), reopened: new Set<string>() }
  for (const it of rows) {
    const a = resolveMethod(it, before).method, b = resolveMethod(it, after).method
    if (a === b) continue
    const opts = { inPo: linked.has(it.id), poSent: linked.get(it.id) === true, boughtAt: it.bought_at }
    const wasDone = isDone(a, opts), nowDone = isDone(b, opts)
    if (wasDone && nowDone) continue
    if (wasDone) { orders.reopened.add(it.order_id); continue }
    if (b === 'none') orders.to_none.add(it.order_id)
    else if (isRequestMethod(b) && !isRequestMethod(a)) orders.to_request.add(it.order_id)
    else if (b === 'po') orders.to_po.add(it.order_id)
  }
  return { to_request: orders.to_request.size, to_po: orders.to_po.size, to_none: orders.to_none.size, reopened: orders.reopened.size }
}

/** 주문 품목을 읽을 때 쓰는 열 — 1000 미적용이면 order_method · bought_at 없이, 1400 미적용이면 stock_role 없이 */
export const METHOD_ITEM_COLS = [
  'id, order_id, is_canceled, is_prepayment, is_vip, stock_role, product_id, purchase_alias_id, purchase_vendor_name, item_name, order_method, bought_at',
  'id, order_id, is_canceled, is_prepayment, is_vip, stock_role, product_id, purchase_alias_id, purchase_vendor_name, item_name',
  'id, order_id, is_canceled, is_prepayment, is_vip, product_id, purchase_alias_id, purchase_vendor_name, item_name',
]

/** 주문 품목 id 중 구매 요청 방법(온라인 구매 · 발주서 없이 주문)으로 판정되는 것 — 발주서가 구매 요청(자사 메일 발송)용인지 가릴 때 (2026-12-03) */
export async function onlineItemIds(admin: SupabaseClient, itemIds: string[]): Promise<Set<string>> {
  const out = new Set<string>()
  const ids = Array.from(new Set(itemIds.filter(Boolean)))
  if (!ids.length) return out
  type Row = { id: string; item_name: string | null; purchase_vendor_name: string | null; purchase_alias_id?: string | null; product_id?: string | null; is_prepayment?: boolean | null; is_vip?: boolean | null; stock_role?: string | null; order_method?: string | null }
  const rows: Row[] = []
  for (const ch of chunk(ids, 150)) {
    for (const cols of METHOD_ITEM_COLS) {
      const { data, error } = await admin.from('erp_order_items').select(cols).in('id', ch)
      if (error) continue
      rows.push(...((data ?? []) as unknown as Row[]))
      break
    }
  }
  const ctx = await loadMethodContext(admin, rows)
  for (const r of rows) { const m = resolveMethod(r, ctx).method; if (m === 'online' || m === 'direct') out.add(r.id) }   // 구매 요청 방법(2026-12-03 — 발주서 없이 주문 포함)
  return out
}

/** 발주서가 '구매 요청'(온라인 구매 · 발주서 없이 주문 품목만 담김)인지 — 매입처 대신 자사 메일로 발송. 담긴 품목이 없으면 false */
export async function isRequestPo(admin: SupabaseClient, orderItemIds: (string | null)[]): Promise<boolean> {
  const ids = orderItemIds.filter(Boolean) as string[]
  if (!ids.length) return false
  const online = await onlineItemIds(admin, ids)
  return ids.every(id => online.has(id))
}
