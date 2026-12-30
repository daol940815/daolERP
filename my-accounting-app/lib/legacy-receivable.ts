// 신규 ERP 이전(2026-11-01 이전) 미수를 주문입력으로 등록한 건 — 가상 매입처 '미수정산용' (2026-12-30 사용자 결정, docs/accounting-track.md)
//
// 옛 미수를 주문 한 줄로 넣을 때 매입처 = '미수정산용', 매입가 = 판매가(가짜 마진 방지)로 적는다. 실제로 줄 돈이 아니므로
// 미지급 · 매입 대조 집계(미지급금 관리 · 결제 예외 · 거래처 정산 대조 매입 쪽)에서 뺀다.
// 주문 · 미수 · 매출 · 마진 원가는 그대로 둔다(원가를 빼면 판매가 전액이 이익으로 잡힌다).
// 미발주에서 빠지는 것은 매입처 관리의 주문 방법 '발주 없음'(vendors.order_method)으로 한다 — 여기서 처리하지 않는다.

export const LEGACY_PURCHASE_VENDOR = '미수정산용'

const norm = (s: string | null | undefined) => (s ?? '').replace(/\s+/g, '')

/** 가상 매입처인가 — 별칭 표기 · 연결 거래처 이름 어느 쪽이든 맞으면 (띄어쓰기 무시, 이름 전체가 같을 때만) */
export const isLegacyPurchaseVendor = (...names: (string | null | undefined)[]) =>
  names.some(n => norm(n) === LEGACY_PURCHASE_VENDOR)

/** 매입 사이클 셀에서 가상 매입처의 ERP 매입을 뺀다. 계산서 · 지급이 있는 달은 그대로 남긴다(있으면 안 되는 값이라 보여야 한다) */
export function withoutLegacyErp<T extends { vendor_id: string; erp_amount: number; erp_items: number; invoice_count: number; paid_amount: number }>(
  cells: T[], nameOf: (vendorId: string) => string | null | undefined,
): T[] {
  return cells.flatMap(c => {
    if (!isLegacyPurchaseVendor(nameOf(c.vendor_id))) return [c]
    return c.invoice_count > 0 || c.paid_amount !== 0 ? [{ ...c, erp_amount: 0, erp_items: 0 }] : []
  })
}
