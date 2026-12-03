// 주문 방법 판정에 필요한 품목 · 매입처 구분 읽기 (1000, 품목관리 트랙 — lib/order-method.ts 참고)
import type { SupabaseClient } from '@supabase/supabase-js'
import type { MethodContext } from '@/lib/order-method'

const chunk = <T,>(a: T[], n: number) => Array.from({ length: Math.ceil(a.length / n) }, (_, i) => a.slice(i * n, i * n + n))

/** 품목(주문 방법 · 비용 품목)과 매입 별칭 → 매입처 구분(purchase_kind)을 읽는다. 1000 · 703 · 602 미적용이면 그 칸 없이 */
export async function loadMethodContext(
  admin: SupabaseClient,
  items: { product_id?: string | null; purchase_alias_id?: string | null }[],
): Promise<MethodContext> {
  const products: MethodContext['products'] = new Map()
  const vendorKind: MethodContext['vendorKind'] = new Map()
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
      const { data, error } = await admin.from('erp_vendor_aliases').select('id, vendors(purchase_kind)').in('id', ch)
      if (error) return
      for (const a of (data ?? []) as unknown as { id: string; vendors: { purchase_kind?: string | null } | null }[]) {
        vendorKind.set(a.id, a.vendors?.purchase_kind ?? null)
      }
    }),
  ])
  return { products, vendorKind }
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
  const { resolveMethod } = await import('@/lib/order-method')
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
