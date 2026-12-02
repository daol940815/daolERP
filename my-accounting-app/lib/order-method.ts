// 품목 주문 방법 · 발주 판정 (1000, 품목관리 트랙 2026-12-02 사용자 승인 — docs/product-master-track.md 미결 13)
// 시안 docs/mockups/주문방법_발주제외_시안.html
//
// 주문 품목 한 줄이 '무엇으로 끝나는지'를 한 곳에서 정한다 — 발주 상태(주문 목록 · 상담 완료) · 주문 상세 발주 칸이 같이 쓴다.
//   po     발주서 — 유효 발주서에 담기면 끝
//   online 온라인 구매(스마트스토어 · 쿠팡) — '구매 완료' 체크로 끝
//   direct 발주서 없이 주문(전화 · 문자 · 카톡) — '주문 완료' 체크로 끝
//   none   발주 없음 — 자동으로 끝 (VIP 서비스 · 조정 줄 · 사무실 재고 출고 · 경비성)
//   fee    비용 품목(품목 관리 '비용 품목' 체크) — 판정에서 빠짐, 발주서에 함께 넣는 것은 선택 (2026-11-27 규칙 유지)
//
// 정하는 순서(앞이 이김):
//   1. 선결제 · 재고 출고(stock_role out) · 품명 VIP → none
//   2. 줄 단위 지정(erp_order_items.order_method) — 주문 상세 '이 줄만'
//   3. 비용 품목 → fee
//   4. 매입처가 우리 회사(다올커머스) → none (사무실 재고에서 출고 — 2026-12-02 사용자 확인, 재고 기능 교육 전)
//   5. 품목 관리 주문 방법이 po가 아니면 그 방법
//   6. 매입처 규칙: 매입처명 '온라인' 또는 매입처 관리 구분 '별도 구매처'(retail) → online / '경비성'(expense) → none
//   7. 그 외 po

// 우리 회사명 — lib/po-form.ts COMPANY_NAME과 같은 값(그 파일은 발주서 양식 · 엑셀용이라 화면 부품에서 불러오지 않으려고 따로 둠)
const COMPANY_NAME = '다올커머스'

export type OrderMethod = 'po' | 'online' | 'direct' | 'none'
export type EffectiveMethod = OrderMethod | 'fee'
export const ORDER_METHODS: OrderMethod[] = ['po', 'online', 'direct', 'none']
export const ORDER_METHOD_LABEL: Record<EffectiveMethod, string> = {
  po: '발주서', online: '온라인 구매', direct: '발주서 없이 주문', none: '발주 없음', fee: '비용',
}
/** 완료 체크 문구 — 온라인은 '구매 완료', 발주서 없이 주문은 '주문 완료' */
export const DONE_LABEL: Partial<Record<EffectiveMethod, string>> = { online: '구매 완료', direct: '주문 완료' }

export type MethodSource = 'prepay' | 'stock' | 'vip' | 'row' | 'fee' | 'self' | 'product' | 'vendor_online' | 'vendor_retail' | 'vendor_expense' | 'default'
export const SOURCE_LABEL: Record<MethodSource, string> = {
  prepay: '선결제', stock: '재고 출고', vip: 'VIP 서비스', row: '이 줄만 지정', fee: '비용 품목', self: '사무실 재고(다올커머스)',
  product: '품목 설정', vendor_online: "매입처 '온라인'", vendor_retail: '매입처 구분: 별도 구매처', vendor_expense: '매입처 구분: 경비성', default: '기본',
}

export const isOrderMethod = (v: unknown): v is OrderMethod => typeof v === 'string' && (ORDER_METHODS as string[]).includes(v)
const norm = (s: string | null | undefined) => (s ?? '').replace(/\s+/g, '')

export interface MethodItem {
  item_name: string | null
  purchase_vendor_name: string | null
  purchase_alias_id?: string | null
  product_id?: string | null
  is_prepayment?: boolean | null
  is_vip?: boolean | null
  stock_role?: string | null
  order_method?: string | null      // 줄 단위 지정 (1000)
}
export interface MethodContext {
  products: Map<string, { order_method?: string | null; is_shipping?: boolean | null }>
  vendorKind: Map<string, string | null>   // purchase_alias_id → vendors.purchase_kind (partner · retail · expense)
}

export function resolveMethod(it: MethodItem, ctx: MethodContext): { method: EffectiveMethod; source: MethodSource } {
  if (it.is_prepayment) return { method: 'none', source: 'prepay' }
  if (it.stock_role === 'out') return { method: 'none', source: 'stock' }
  if (it.is_vip || norm(it.item_name) === 'VIP') return { method: 'none', source: 'vip' }
  if (isOrderMethod(it.order_method)) return { method: it.order_method, source: 'row' }
  const prod = it.product_id ? ctx.products.get(it.product_id) : undefined
  if (prod?.is_shipping) return { method: 'fee', source: 'fee' }
  const vendor = norm(it.purchase_vendor_name)
  if (vendor && vendor === norm(COMPANY_NAME)) return { method: 'none', source: 'self' }
  if (prod && isOrderMethod(prod.order_method) && prod.order_method !== 'po') return { method: prod.order_method, source: 'product' }
  if (vendor === '온라인') return { method: 'online', source: 'vendor_online' }
  const kind = it.purchase_alias_id ? ctx.vendorKind.get(it.purchase_alias_id) : null
  if (kind === 'retail') return { method: 'online', source: 'vendor_retail' }
  if (kind === 'expense') return { method: 'none', source: 'vendor_expense' }
  return { method: 'po', source: prod ? 'product' : 'default' }
}

/** 이 줄이 끝났는지 — po는 유효 발주서에 담김, online · direct는 완료 체크, none · fee는 처음부터 끝 */
export function isDone(method: EffectiveMethod, opts: { inPo: boolean; boughtAt?: string | null }): boolean {
  if (method === 'po') return opts.inPo
  if (method === 'online' || method === 'direct') return !!opts.boughtAt || opts.inPo
  return true
}
/** 할 일이 있는 줄인지(발주 상태 분모) — none · fee는 아님 */
export const needsAction = (m: EffectiveMethod) => m === 'po' || m === 'online' || m === 'direct'
