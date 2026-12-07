// 선매입 문서 판정 — 화면 · 서버 공용, 다른 모듈을 불러오지 않는다 (재고 관리 트랙, 2026-12-07)
// 선매입 문서 = 주문 표의 내부 문서, 문서 번호가 'S'로 시작(주문은 'D'). 주문번호는 모두 우리 코드가 발번한다.
// 날짜 전체를 훑는 주문 목록 · 집계는 notStockDoc 으로 뺄 것. 매출처 · 별칭 · 담당자로 거르는 조회는 해당 없음(선매입 문서는 매출처 없음).

export const STOCK_DOC_PREFIX = 'S'
export const isStockDocNo = (no: string | null | undefined) => String(no ?? '').startsWith(STOCK_DOC_PREFIX)

/** q.not('order_no', 'like', 'S%') */
export function notStockDoc<T extends { not: (col: string, op: string, v: string) => T }>(q: T): T {
  return q.not('order_no', 'like', `${STOCK_DOC_PREFIX}%`)
}

/** 선매입 문서면 문서 상세, 아니면 주문 상세 */
export const orderHref = (id: string, no: string | null | undefined) =>
  isStockDocNo(no) ? `/orders/stock/doc/${id}` : `/orders/${id}`
