// 거래명세서 — 주문에서 기본 내용 만들기 (서버 전용). 주문 그대로 내려받기 · 발행 화면 · 발송이 같은 기준을 쓴다.
//  - 상품 행: 판매금액 = 품목 합계 − 배송비(할인 반영), 단가 = 금액 ÷ 수량(나누어떨어지지 않으면 소수 유지)
//  - 배송비는 '택배비' 한 줄로, 금액 0원 품목은 싣지 않는다(2026-11-12 사용자 확정)
import type { SupabaseClient } from '@supabase/supabase-js'
import { loadOrderSnapshot } from '@/lib/orders-portal'
import type { StatementData, StatementItem } from '@/lib/trade-statement'
import type { StatementLine } from '@/lib/statement-adjust'

export interface StatementBase {
  head: Omit<StatementData, 'items' | 'total_amount'>
  lines: StatementLine[]
  total: number
  order: Record<string, unknown>
}

export async function loadStatementBase(admin: SupabaseClient, orderId: string): Promise<StatementBase | { error: string; status: number }> {
  const snap = await loadOrderSnapshot(admin, orderId)
  if (!snap) return { error: '주문을 찾을 수 없습니다.', status: 404 }
  const active = snap.items.filter(it => !it.is_canceled)
  if (active.length === 0) return { error: '출력할 품목이 없습니다.', status: 400 }
  const lines: StatementLine[] = active.map(it => {
    const qty = Number(it.quantity ?? 0)
    const amount = Number(it.line_total ?? 0) - Number(it.shipping_fee ?? 0)
    const name = String(it.item_name ?? '')
    return { item_name: name, orig_name: name, quantity: qty, unit_price: qty > 0 ? amount / qty : amount, amount, memo: (it.memo as string | null) ?? null, tax: 'taxable' as const }
  }).filter(l => l.amount !== 0)
  const shipping = active.reduce((s, it) => s + Number(it.shipping_fee ?? 0), 0)
  if (shipping > 0) lines.push({ item_name: '택배비', orig_name: '택배비', quantity: 1, unit_price: shipping, amount: shipping, memo: null, tax: 'taxable' })
  if (lines.length === 0) return { error: '금액이 있는 품목이 없어 거래명세서를 만들 수 없습니다. (0원 품목은 거래명세서에 싣지 않습니다)', status: 400 }
  const o = snap.order
  return {
    head: {
      order_date: (o.order_date as string | null) ?? null,
      bank_name: (o.bank_name as string | null) ?? null,
      branch_name: (o.branch_name as string | null) ?? null,
      manager_name: (o.manager_name as string | null) ?? null,
      phone: (o.phone as string | null) || (o.contact as string | null) || null,   // 담당자 연락처 = 핸드폰 → 없으면 유선 (2026-12-07)
    },
    lines,
    total: lines.reduce((s, l) => s + l.amount, 0),
    order: o,
  }
}

/** 파일용 데이터 — 원래 품명은 넣지 않는다 */
export function toStatementData(base: StatementBase, lines: StatementLine[]): StatementData {
  const items: StatementItem[] = lines.map(l => ({ item_name: l.item_name, quantity: l.quantity, unit_price: l.unit_price, amount: l.amount, memo: l.memo, tax_exempt: l.tax === 'exempt' }))
  return { ...base.head, items, total_amount: items.reduce((s, it) => s + it.amount, 0) }
}
