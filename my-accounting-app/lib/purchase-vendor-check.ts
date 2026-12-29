import type { SupabaseClient } from '@supabase/supabase-js'
import { fetchAllRows } from '@/lib/fetch-all-rows'
import { ensureAlias } from '@/lib/orders-portal'
import { SELF_PICK, findVendorPick, vendorKey, vendorSaveProblem, type PurchaseVendorPick, type VendorCheckItem } from '@/lib/purchase-vendor-pick'

// 매입처 목록 · 저장 검사 (서버) — 규칙은 lib/purchase-vendor-pick.ts

type AliasRow = { id: string; erp_name: string; vendor_id: string | null; merged_into_alias_id: string | null }
type VendorRow = { id: string; name: string; type: string | null; purchase_kind: string | null; is_active: boolean | null; status: string | null }

export async function loadPurchaseVendorPicks(admin: SupabaseClient): Promise<{ data: PurchaseVendorPick[] } | { error: string }> {
  const COLS = 'id, name, type, purchase_kind, is_active, status'
  const [al, own] = await Promise.all([
    fetchAllRows<AliasRow>((f, t) => admin.from('erp_vendor_aliases').select('id, erp_name, vendor_id, merged_into_alias_id')
      .eq('alias_type', 'purchase').order('id').range(f, t)),
    fetchAllRows<VendorRow>((f, t) => admin.from('vendors').select(COLS).in('type', ['vendor', 'both']).order('id').range(f, t)),
  ])
  if ('error' in al) return { error: al.error }
  if ('error' in own) return { error: own.error }
  const vendors = new Map(own.data.map(v => [v.id, v]))
  const need = Array.from(new Set(al.data.map(a => a.vendor_id).filter((id): id is string => !!id && !vendors.has(id))))
  for (let i = 0; i < need.length; i += 150) {
    const { data, error } = await admin.from('vendors').select(COLS).in('id', need.slice(i, i + 150))
    if (error) return { error: error.message }
    for (const v of (data ?? []) as VendorRow[]) vendors.set(v.id, v)
  }
  const usable = (v: VendorRow | undefined): v is VendorRow => !!v && v.is_active !== false && v.status !== 'merged'
  const byId = new Map(al.data.map(a => [a.id, a]))
  const out: PurchaseVendorPick[] = [SELF_PICK]
  const linked = new Set<string>()
  for (const a of al.data) {
    let cur = a
    for (let i = 0; i < 5 && cur.merged_into_alias_id; i++) { const r = byId.get(cur.merged_into_alias_id); if (!r) break; cur = r }
    const v = cur.vendor_id ? vendors.get(cur.vendor_id) : undefined
    if (!usable(v) || vendorKey(a.erp_name) === vendorKey(SELF_PICK.name)) continue
    linked.add(v.id)
    out.push({ name: a.erp_name, vendor_id: v.id, vendor_name: v.name, kind: v.purchase_kind, ...(a.merged_into_alias_id ? { hidden: true } : {}) })
  }
  // 등록만 하고 아직 주문에 쓰지 않아 별칭이 없는 매입처 (경비성 제외 — 주문 품목을 사는 곳이 아님)
  for (const v of own.data) {
    if (linked.has(v.id) || !usable(v) || v.purchase_kind === 'expense' || vendorKey(v.name) === vendorKey(SELF_PICK.name)) continue
    out.push({ name: v.name, vendor_id: v.id, vendor_name: v.name, kind: v.purchase_kind })
  }
  out.sort((a, b) => a.name.localeCompare(b.name, 'ko'))
  return { data: out }
}

/** 주문서 · 상담일지 · 품목 저장 전 검사. 통과하면 매입처 글자를 목록의 글자로 맞추고, 별칭이 없던 매입처는 여기서 연결한다.
 *  allowBlank = 매입처 빈칸 허용(상담일지 — 상담 중에는 안 정해질 수 있다) */
export async function checkItemVendors(
  admin: SupabaseClient, items: VendorCheckItem[], opts: { allowBlank: boolean },
): Promise<string | null> {
  const named = items.filter(it => it.purchase_vendor_name?.trim())
  const picks = named.length ? await loadPurchaseVendorPicks(admin) : { data: [] as PurchaseVendorPick[] }
  if ('error' in picks) return `매입처 목록을 확인하지 못했습니다: ${picks.error}`

  const products = new Map<string, { is_shipping?: boolean | null; order_method?: string | null }>()
  if (!opts.allowBlank) {
    const ids = Array.from(new Set(items.filter(it => !it.purchase_vendor_name?.trim() && it.product_id).map(it => it.product_id as string)))
    for (let i = 0; i < ids.length; i += 150) {
      const { data, error } = await admin.from('erp_products').select('*').in('id', ids.slice(i, i + 150))   // select * — 703 · 1000 미적용 환경 호환
      if (error) return `품목을 확인하지 못했습니다: ${error.message}`
      for (const p of (data ?? []) as { id: string; is_shipping?: boolean; order_method?: string | null }[]) products.set(p.id, p)
    }
  }
  const problem = vendorSaveProblem(picks.data, items, id => products.get(id), opts.allowBlank)
  if (problem) return problem

  const done = new Set<string>()
  for (const it of named) {
    const v = findVendorPick(picks.data, it.purchase_vendor_name)
    if (!v) continue   // 재고 출고 등 매입처를 보지 않는 줄
    it.purchase_vendor_name = v.name
    if (v.vendor_id && !done.has(v.name)) { done.add(v.name); await ensureAlias(admin, 'purchase', v.name, v.vendor_id) }
  }
  return null
}

/** 등록했거나 이미 있는 거래처를 매입처 칸의 글자로 — 별칭까지 바로 연결한다(같은 이름으로 적힌 지난 주문의 매입도 이 매입처로 잡힌다) */
export async function linkVendorPick(admin: SupabaseClient, vendorId: string): Promise<{ pick: PurchaseVendorPick } | { error: string; status: number }> {
  const { data: v } = await admin.from('vendors').select('id, name, purchase_kind').eq('id', vendorId).maybeSingle()
  if (!v) return { error: '등록한 매입처를 찾을 수 없습니다.', status: 500 }
  const aliasId = await ensureAlias(admin, 'purchase', v.name as string, v.id as string)
  const { data: al } = aliasId ? await admin.from('erp_vendor_aliases').select('vendor_id').eq('id', aliasId).maybeSingle() : { data: null }
  if (al?.vendor_id !== v.id) {
    return { error: `'${v.name}' 이름이 다른 매입처에 연결돼 있습니다. 매입처 연결 키워드에서 확인해 주세요.`, status: 409 }
  }
  return { pick: { name: v.name as string, vendor_id: v.id as string, vendor_name: v.name as string, kind: v.purchase_kind as string | null } }
}
