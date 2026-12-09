import type { SupabaseClient } from '@supabase/supabase-js'
import { fetchAllRows } from '@/lib/fetch-all-rows'

// 선매입 발주의 매입처 (재고 관리 트랙, 2026-12-08 사용자 결정)
// 같은 품목을 품목 관리 매입처가 아닌 곳에서도 살 수 있다(B 재고 부족 → C에서도 매입).
// 고를 수 있는 매입처 = 매입처 관리 목록 = 매입처 별칭(erp_vendor_aliases, purchase)이 매입처 마스터(vendors)에 연결된 곳.
// 손 입력을 받지 않는 이유: 오타 하나로 새 별칭이 생겨 발주 메일 · 미지급 · 대사가 엉뚱한 곳에 붙는다.
// 주문 품목 행에는 그 매입처의 별칭 이름(erp_name)을 purchase_vendor_name 으로 적는다 — insertOrderItems 의 ensureAlias 가 같은 별칭을 찾는다.

export interface PurchaseVendorOpt { vendor_id: string; name: string; alias_name: string; alias_names: string[] }

export async function listPurchaseVendors(admin: SupabaseClient): Promise<{ data: PurchaseVendorOpt[] } | { error: string }> {
  const al = await fetchAllRows<{ id: string; erp_name: string; vendor_id: string | null; merged_into_alias_id?: string | null }>((f, t) =>
    admin.from('erp_vendor_aliases').select('id, erp_name, vendor_id, merged_into_alias_id')
      .eq('alias_type', 'purchase').not('vendor_id', 'is', null).order('id').range(f, t))
  if ('error' in al) return { error: al.error }
  const live = al.data.filter(a => !a.merged_into_alias_id)
  const vids = Array.from(new Set(live.map(a => a.vendor_id as string)))
  const vendors = new Map<string, { name: string; active: boolean }>()
  for (let i = 0; i < vids.length; i += 150) {
    const { data } = await admin.from('vendors').select('id, name, is_active').in('id', vids.slice(i, i + 150))
    for (const v of data ?? []) vendors.set(v.id as string, { name: v.name as string, active: v.is_active !== false })
  }
  const out: PurchaseVendorOpt[] = []
  for (const vid of vids) {
    const v = vendors.get(vid)
    if (!v || !v.active) continue
    const names = live.filter(a => a.vendor_id === vid).map(a => a.erp_name)
    // 주문 행에 적을 이름: 매입처 이름과 같은 별칭 → 없으면 첫 별칭
    const alias = names.find(n => n.replace(/\s+/g, '') === v.name.replace(/\s+/g, '')) ?? names[0]
    out.push({ vendor_id: vid, name: v.name, alias_name: alias, alias_names: names })
  }
  out.sort((a, b) => a.name.localeCompare(b.name, 'ko'))
  return { data: out }
}

/** 매입처 하나 확인 — 목록에 있으면 주문 행에 적을 별칭 이름 */
export async function resolvePurchaseVendor(admin: SupabaseClient, vendorId: string): Promise<{ alias_name: string; name: string } | { error: string }> {
  const list = await listPurchaseVendors(admin)
  if ('error' in list) return list
  const v = list.data.find(x => x.vendor_id === vendorId)
  if (!v) return { error: '매입처 관리 목록에 있는 매입처만 고를 수 있습니다(비활성 · 미연결 매입처 제외).' }
  return { alias_name: v.alias_name, name: v.name }
}

/** 품목 하나의 매입처별 마지막 매입가 (취소 · 재고 출고 줄 제외, 매입가 0 제외) — 매입가 기본값 */
export async function lastPricesByVendor(admin: SupabaseClient, productId: string): Promise<Record<string, { price: number; date: string }>> {
  const { data } = await admin.from('erp_order_items')
    .select('purchase_price, purchase_alias_id, created_at, stock_role')
    .eq('product_id', productId).eq('is_canceled', false).gt('purchase_price', 0).not('purchase_alias_id', 'is', null)
    .order('created_at', { ascending: false }).limit(300)
  const rows = ((data ?? []) as { purchase_price: number; purchase_alias_id: string; created_at: string; stock_role: string | null }[])
    .filter(r => r.stock_role !== 'out')
  const aliasIds = Array.from(new Set(rows.map(r => r.purchase_alias_id)))
  const vendorOf = new Map<string, string>()
  for (let i = 0; i < aliasIds.length; i += 150) {
    const { data: al } = await admin.from('erp_vendor_aliases').select('id, vendor_id').in('id', aliasIds.slice(i, i + 150))
    for (const a of al ?? []) if (a.vendor_id) vendorOf.set(a.id as string, a.vendor_id as string)
  }
  const out: Record<string, { price: number; date: string }> = {}
  for (const r of rows) {
    const vid = vendorOf.get(r.purchase_alias_id)
    if (!vid || out[vid]) continue
    out[vid] = { price: Number(r.purchase_price) || 0, date: String(r.created_at).slice(0, 10) }
  }
  return out
}

/** 별칭 id → 매입처 관리 이름(vendors.name) — 화면 표시용 (2026-12-09)
 *  주문 행 purchase_vendor_name 은 별칭 글자(옛 ERP 줄임 이름일 수 있음, 예: 'GB컴퍼')라 화면에는 매입처 이름을 보여 준다. 저장값은 그대로. */
export async function vendorNameByAlias(admin: SupabaseClient, aliasIds: (string | null | undefined)[]): Promise<Map<string, string>> {
  const ids = Array.from(new Set(aliasIds.filter(Boolean) as string[]))
  const out = new Map<string, string>()
  for (let i = 0; i < ids.length; i += 150) {
    const { data } = await admin.from('erp_vendor_aliases').select('id, vendor:vendors(name)').in('id', ids.slice(i, i + 150))
    for (const a of (data ?? []) as { id: string; vendor: { name: string } | { name: string }[] | null }[]) {
      const v = Array.isArray(a.vendor) ? a.vendor[0] : a.vendor
      if (v?.name) out.set(a.id, v.name)
    }
  }
  return out
}
