import { nameSimilarity } from '@/lib/name-similarity'

// 매입처 칸 = 매입처 목록에서 고르기 (2026-12-28 사용자 결정, 시안 docs/mockups/매입처칸_목록선택_등록창_시안.html)
// 목록에 없는 이름은 매입처 등록을 해야 저장된다. 화면(purchase-vendor-cell.tsx)과 서버(purchase-vendor-check.ts)가 같은 규칙을 쓴다.
// 목록 = 매입처에 연결된 매입 별칭(주문 줄에 적히는 글자) + 별칭이 아직 없는 매입처 + 다올커머스(사무실 재고, lib/order-method.ts 4번 규칙)

export interface PurchaseVendorPick {
  name: string                 // 주문 줄에 적을 글자
  vendor_id: string | null     // null = 다올커머스(사무실 재고 — 매입처가 아님)
  vendor_name: string
  kind: string | null          // partner · retail · expense
  hidden?: boolean             // 병합된 옛 별칭 — 이미 적힌 값으로는 인정, 목록에는 안 보임
}

export const SELF_PICK: PurchaseVendorPick = { name: '다올커머스', vendor_id: null, vendor_name: '사무실 재고', kind: null }
export const PICK_KIND_LABEL: Record<string, string> = { partner: '상품 매입처', retail: '별도 구매처', expense: '경비성' }

export const vendorKey = (s: string | null | undefined) =>
  (s ?? '').replace(/^\s*(\(주\)|㈜|주식회사)\s*/, '').replace(/\s+/g, '').toLowerCase()

/** 적은 글자 → 목록의 매입처. 똑같은 글자 먼저, 없으면 법인 표기 · 띄어쓰기만 다른 것(한 곳으로 정해질 때만) */
export function findVendorPick(list: PurchaseVendorPick[], text: string | null | undefined): PurchaseVendorPick | null {
  const t = (text ?? '').trim()
  if (!t) return null
  const exact = list.find(v => v.name === t)
  if (exact) return exact
  const k = vendorKey(t)
  if (!k) return null
  const near = list.filter(v => vendorKey(v.name) === k)
  const hits = near.length ? near : list.filter(v => vendorKey(v.vendor_name) === k && v.vendor_id)
  if (!hits.length || new Set(hits.map(v => v.vendor_id)).size > 1) return null
  return hits.find(v => !v.hidden) ?? hits[0]
}

/** 이름이 비슷한 매입처(매입처당 하나, 최대 3곳) — 같은 곳을 두 번 등록하지 않게 */
export function similarVendorPicks(list: PurchaseVendorPick[], text: string): PurchaseVendorPick[] {
  const t = text.trim()
  if (vendorKey(t).length < 2) return []
  const best = new Map<string, { v: PurchaseVendorPick; score: number }>()
  for (const v of list) {
    if (v.hidden) continue
    const score = Math.max(nameSimilarity(t, v.name), nameSimilarity(t, v.vendor_name))
    const id = v.vendor_id ?? 'self'
    if (score >= 0.6 && score > (best.get(id)?.score ?? 0)) best.set(id, { v, score })
  }
  return Array.from(best.values()).sort((a, b) => b.score - a.score).slice(0, 3).map(x => x.v)
}

export interface VendorCheckItem {
  item_name: string | null
  purchase_vendor_name?: string | null
  product_id?: string | null
  stock_role?: string | null
  is_shipping?: boolean
}
/** 매입처를 보지 않는 줄 — 재고 출고 · 선결제 · VIP */
export const vendorExempt = (it: VendorCheckItem) => {
  const n = (it.item_name ?? '').replace(/\s+/g, '')
  return it.stock_role === 'out' || n === '선결제' || n === 'VIP'
}
/** 매입처를 비워도 되는 줄 — 위 + 비용 품목(배송비 등) · 주문 방법 '발주 없음' 품목(조정 줄) */
export const vendorBlankOk = (it: VendorCheckItem, product?: { is_shipping?: boolean | null; order_method?: string | null } | null) =>
  vendorExempt(it) || !!it.is_shipping || !!product?.is_shipping || product?.order_method === 'none'
  || ['배송비(카톤단위)', '배송비(카톤외)'].includes((it.item_name ?? '').trim())

const rowList = (labels: string[]) => labels.slice(0, 5).join(', ') + (labels.length > 5 ? ` 외 ${labels.length - 5}줄` : '')

/** 저장 전 검사 — 문제가 있으면 안내 문구, 없으면 null. list 가 null(목록을 못 불러옴)이면 이름 검사는 서버에 맡긴다 */
export function vendorSaveProblem(
  list: PurchaseVendorPick[] | null, items: VendorCheckItem[],
  product: (id: string) => { is_shipping?: boolean | null; order_method?: string | null } | null | undefined,
  allowBlank: boolean,
): string | null {
  const all = items.filter(it => (it.item_name ?? '').trim())
  const rows = all.map((it, i) => ({ it, label: all.length > 1 ? `${i + 1}번 줄 ${it.item_name}` : `${it.item_name}` })).filter(r => !vendorExempt(r.it))
  const bad = list ? rows.filter(({ it }) => (it.purchase_vendor_name ?? '').trim() && !findVendorPick(list, it.purchase_vendor_name)) : []
  if (bad.length) {
    return `매입처 목록에 없는 이름이 있습니다: ${rowList(bad.map(r => `${r.label} (${r.it.purchase_vendor_name})`))}. 매입처 칸에서 [매입처 등록]을 하거나 목록에서 골라 주세요.`
  }
  if (allowBlank) return null
  const blank = rows.filter(({ it }) => !(it.purchase_vendor_name ?? '').trim() && !vendorBlankOk(it, it.product_id ? product(it.product_id) : null))
  return blank.length ? `매입처가 비어 있습니다: ${rowList(blank.map(r => r.label))}. 매입처를 골라 주세요(사무실 재고에서 나가면 다올커머스).` : null
}
