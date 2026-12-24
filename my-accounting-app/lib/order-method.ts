// 품목 주문 방법 · 발주 판정 (1000, 품목관리 트랙 2026-12-02 사용자 승인 — docs/product-master-track.md 미결 13)
// 시안 docs/mockups/주문방법_발주제외_시안.html
//
// 주문 품목 한 줄이 '무엇으로 끝나는지'를 한 곳에서 정한다 — 발주 상태(주문 목록 · 상담 완료) · 주문 상세 발주 칸이 같이 쓴다.
//   po     발주서 — 유효 발주서에 담기면 끝
//   online 온라인 구매(스마트스토어 · 쿠팡) — 발주서(구매 요청)를 자사 메일로 발송하면 끝 (2026-12-03, 아래 완료 기준)
//   direct 발주서 없이 주문(전화 · 문자 · 카톡) — 매입처에 발주서는 안 보내지만 구매 요청 발주서를 자사 메일로 발송하면 끝 (2026-12-03)
//   none   발주 없음 — 자동으로 끝 (VIP 서비스 · 조정 줄 · 사무실 재고 출고 · 경비성)
//   fee    비용 품목(품목 관리 '비용 품목' 체크) — 판정에서 빠짐, 발주서에 함께 넣는 것은 선택 (2026-11-27 규칙 유지)
//
// 정하는 순서(앞이 이김):
//   1. 선결제 · 재고 출고(stock_role out) · 품명 VIP → none
//   2. 줄 단위 지정(erp_order_items.order_method) — 주문 상세 '이 줄만'
//   3. 비용 품목 → fee
//   4. 매입처가 우리 회사(다올커머스) → none (사무실 재고에서 출고 — 2026-12-02 사용자 확인, 재고 기능 교육 전)
//   5. 품목 관리에서 직접 고른 주문 방법(발주서 포함) — NULL = '매입처 기본값'이라 다음으로 (1005, 2026-12-24)
//   6. 매입처 관리의 '주문 방법'(vendors.order_method) — NULL = 자동이라 다음으로 (1005)
//   7. 자동 규칙: 매입처명 '온라인' 또는 매입처 관리 구분 '별도 구매처'(retail) → online / '경비성'(expense) → none
//   8. 그 외 po
// 1005 적용 전 DB(ctx.legacyPo): 품목의 'po'는 '정하지 않음'과 같은 뜻이라 5에서 건너뛴다(그전 규칙 그대로).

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

export type MethodSource = 'prepay' | 'stock' | 'vip' | 'row' | 'fee' | 'self' | 'product' | 'vendor_method' | 'vendor_online' | 'vendor_retail' | 'vendor_expense' | 'default'
export const SOURCE_LABEL: Record<MethodSource, string> = {
  prepay: '선결제', stock: '재고 출고', vip: 'VIP 서비스', row: '이 줄만 지정', fee: '비용 품목', self: '사무실 재고(다올커머스)',
  product: '품목 설정', vendor_method: '매입처 기본값', vendor_online: "매입처 '온라인'", vendor_retail: '매입처 구분: 별도 구매처', vendor_expense: '매입처 구분: 경비성', default: '기본',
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
  vendorMethod?: Map<string, string | null>   // purchase_alias_id → vendors.order_method (NULL = 자동, 1005)
  legacyPo?: boolean                          // 1005 적용 전 — 품목 'po'를 '정하지 않음'으로 본다
}

type Resolved = { method: OrderMethod; source: MethodSource }
/** 매입처가 정하는 주문 방법 — 매입처 기본값(1005) → 자동 규칙(매입처명 '온라인' · 매입처 구분) → 발주서 */
export function vendorMethodOf(it: { purchase_vendor_name: string | null; purchase_alias_id?: string | null }, ctx: MethodContext): Resolved {
  const own = it.purchase_alias_id ? ctx.vendorMethod?.get(it.purchase_alias_id) : null
  if (isOrderMethod(own)) return { method: own, source: 'vendor_method' }
  if (norm(it.purchase_vendor_name) === '온라인') return { method: 'online', source: 'vendor_online' }
  const kind = it.purchase_alias_id ? ctx.vendorKind.get(it.purchase_alias_id) : null
  if (kind === 'retail') return { method: 'online', source: 'vendor_retail' }
  if (kind === 'expense') return { method: 'none', source: 'vendor_expense' }
  return { method: 'po', source: 'default' }
}
/** 품목 한 개의 주문 방법 — 품목에서 직접 고른 값, 없으면 매입처를 따름. 품목 목록 표시 · 필터 · 주문 판정이 같이 쓴다 */
export function productMethodOf(
  p: { order_method?: string | null; purchase_vendor_name: string | null; purchase_alias_id?: string | null }, ctx: MethodContext,
): Resolved {
  if (isOrderMethod(p.order_method) && !(ctx.legacyPo && p.order_method === 'po')) return { method: p.order_method, source: 'product' }
  return vendorMethodOf(p, ctx)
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
  return productMethodOf({ ...it, order_method: prod?.order_method ?? null }, ctx)
}

// 완료 기준 (2026-12-03 실무자 회의 · 사용자 결정 "발송까지 해야 완료"):
//  발주서 · 온라인 구매 · 발주서 없이 주문 모두 발주서를 만들고 **발송**까지 해야 끝.
//  매입처에 보내는 발주서 = 메일 발송 또는 수동 발송 기록, 매입처에 보내지 않는 발주서(구매 요청) = 자사 메일(REQUEST_PO_EMAIL) 발송.
//  예외: 이전에 '완료' 체크(bought_at)로 끝낸 줄은 그대로 끝(1001 · 1002 정리분).
export const REQUEST_PO_EMAIL = 'daol825@naver.com'   // 구매 요청 발주서 받는 자사 메일 (2026-12-03 사용자 지정)
/** 구매 요청 메일 제목 · 본문 틀 ({변수}는 lib/po-form.ts poMailVars) — 자사 메일함에서 구매 요청을 바로 가리게 (2026-12-03 사용자 확정) */
export const REQUEST_MAIL_SUBJECT = '[구매요청] {주문번호} · {주문처} · {상품명}'
export const REQUEST_MAIL_BODY = '구매 요청 발주서입니다(매입처에 보내지 않음 — 공용 네트워크 폴더에 올려 구매 요청).\n\n주문번호: {주문번호}\n주문처: {주문처}\n구매처: {매입처명}\n품목:\n{품목목록}\n합계: {합계금액}원\n담당: {발주담당자}'
/** 매입처에 보내지 않는(구매 요청) 방법 — 발주서는 자사 메일로 발송 */
export const isRequestMethod = (m: EffectiveMethod) => m === 'online' || m === 'direct'
/** 발주서 종류 — po = 매입처에 보내는 발주서(발주서 · 비용 품목), req = 구매 요청(자사 메일), null = 발주서에 담지 않음(발주 없음).
 *  한 발주서에는 같은 종류만 담는다 — 섞이면 구매 요청 줄이 매입처 발주서에 실려 나간다 (2026-12-07 사용자 승인) */
export type PoClass = 'po' | 'req'
export const poClassOf = (m: EffectiveMethod): PoClass | null => (m === 'po' || m === 'fee' ? 'po' : isRequestMethod(m) ? 'req' : null)

export type LineStage = 'todo' | 'unsent' | 'done'
/** 줄 단계 — todo 발주서 없음 / unsent 발주서에 담겼지만 아직 안 보냄 / done 끝 */
export function lineStage(method: EffectiveMethod, opts: { inPo: boolean; poSent?: boolean; boughtAt?: string | null }): LineStage {
  if (!needsAction(method)) return 'done'
  if (isRequestMethod(method) && opts.boughtAt) return 'done'
  if (!opts.inPo) return 'todo'
  return opts.poSent ? 'done' : 'unsent'
}
/** 이 줄이 끝났는지 (lineStage === 'done') */
export const isDone = (method: EffectiveMethod, opts: { inPo: boolean; poSent?: boolean; boughtAt?: string | null }) =>
  lineStage(method, opts) === 'done'
/** 할 일이 있는 줄인지(발주 상태 분모) — none · fee는 아님 */
export const needsAction = (m: EffectiveMethod) => m === 'po' || m === 'online' || m === 'direct'
