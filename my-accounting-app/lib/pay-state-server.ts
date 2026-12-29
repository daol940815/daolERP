import type { SupabaseClient } from '@supabase/supabase-js'
import { methodTagOf, payStageOf, type PayState } from './pay-state'
import { netLinksWith } from './payment-cancel-meta'

const chunk = <T,>(a: T[], n: number) => { const o: T[][] = []; for (let i = 0; i < a.length; i += n) o.push(a.slice(i, i + n)); return o }

// ── 주문별 결제 상태 (목록 · 엑셀 · 상세 공용, lib/pay-state.ts 규칙) ─────────────────
// recv: 표준 미수 맵(loadReceivableMap). 1300 미적용이면 기록 0으로 계산된다(매칭만으로 판정).
// 읽기(loadPayFacts — 미수 맵이 필요 없다)와 계산(payStatesFrom)으로 나뉜다 (2026-12-29 주문내역 속도 개선 — 미수 조회와 함께 읽으려고).
type RecvMap = Map<string, { outstanding: number; net_sales: number; billable?: number }> | null
type PayOrder = { id: string; canceled: boolean }
export interface PayFacts {
  pending: Map<string, number>          // 주문별 아직 확정 안 된 기록 금액
  methods: Map<string, Set<string>>     // 주문별 결제 수단
  invRecorded: Map<string, number>      // 주문별 계산서 발행 기록 금액
  invLinked: Map<string, number>        // 주문별 연결된 홈택스 계산서 금액
}

export async function loadPayFacts(admin: SupabaseClient, orders: PayOrder[]): Promise<PayFacts> {
  const ids = orders.filter(o => !o.canceled).map(o => o.id)
  const pending = new Map<string, number>()
  const methods = new Map<string, Set<string>>()
  const addMethod = (orderId: string, m: string) => { const s = methods.get(orderId) ?? new Set<string>(); s.add(m); methods.set(orderId, s) }

  const chunks = chunk(ids, 150)
  const [linkRes, matchRes, invRes] = await Promise.all([
    Promise.all(chunks.map(ch => admin.from('order_payment_record_orders').select('order_id, amount, record_id').in('order_id', ch))),
    Promise.all(chunks.map(ch => admin.from('erp_payment_matches').select('order_id, source_type, record_id').in('order_id', ch))),
    Promise.all(chunks.map(ch => admin.from('erp_order_invoices').select('order_id, amount').in('order_id', ch))),
  ])
  // 계산서 표시용: 주문별 계산서 발행 기록 금액 · 연결된 홈택스 계산서 금액
  const invRecorded = new Map<string, number>()
  const invLinked = new Map<string, number>()
  for (const r of invRes) for (const x of (r.error ? [] : (r.data ?? []))) invLinked.set(x.order_id as string, (invLinked.get(x.order_id as string) ?? 0) + Number(x.amount ?? 0))
  // 결제 기록은 한 번에 읽는다 — 수단 · 확정 여부 + 취소 줄 여부(cancel_of, 1305). 전에는 취소 줄 조회 → 기록 조회로 두 번 다녀왔다.
  //  1305 미적용이면 cancel_of 없이 다시 읽고 "취소 줄 없음"으로 계산(전과 같음)
  const rawLinks = linkRes.flatMap(r => (r.error ? [] : (r.data ?? []))) as { order_id: string; amount: number; record_id: string }[]
  const rawRecIds = Array.from(new Set(rawLinks.map(l => l.record_id).filter(Boolean)))
  type Rec = { id: string; method: string; confirmed_at: string | null; cancel_of?: string | null }
  const readRecs = (cols: string) => Promise.all(chunk(rawRecIds, 150).map(ch => admin.from('order_payment_records').select(cols).in('id', ch)))
  let recRes = await readRecs('id, method, confirmed_at, cancel_of')
  const withCancel = !recRes.some(r => r.error)
  if (!withCancel) recRes = await readRecs('id, method, confirmed_at')
  const cancelOf = new Map<string, string>()
  const recInfo = new Map<string, { method: string; confirmed: boolean }>()
  for (const r of recRes) for (const x of (r.data ?? []) as unknown as Rec[]) {
    recInfo.set(x.id, { method: x.method, confirmed: !!x.confirmed_at })
    if (withCancel && x.cancel_of) cancelOf.set(x.id, x.cancel_of)
  }
  // 취소 줄(1305)은 원 기록 금액에서 뺀다 — 취소한 금액은 기록 금액 · 계산서 발행 기록 금액에서 빠진다
  const links = netLinksWith(rawLinks, cancelOf)
  for (const l of links) {
    const info = recInfo.get(l.record_id)
    if (!info) continue
    addMethod(l.order_id, info.method)
    if (info.method === 'invoice') invRecorded.set(l.order_id, (invRecorded.get(l.order_id) ?? 0) + Number(l.amount ?? 0))
    if (!info.confirmed) pending.set(l.order_id, (pending.get(l.order_id) ?? 0) + Number(l.amount ?? 0))
  }
  // 기록 없이 붙인 매칭의 수단은 원본에서: 통장 = 이체, 카드 매출 = 카드, 선결제 사용 = 선결제
  const SRC: Record<string, string> = { bank: 'transfer', cash: 'transfer', card: 'card', prepay: 'prepay' }
  for (const r of matchRes) {
    for (const m of (r.error ? [] : (r.data ?? []))) {
      if (m.record_id) continue
      const tag = SRC[m.source_type as string]
      if (tag) addMethod(m.order_id as string, tag)
    }
  }
  return { pending, methods, invRecorded, invLinked }
}

export function payStatesFrom(orders: PayOrder[], recv: RecvMap, facts: PayFacts): Map<string, PayState> {
  const { pending, methods, invRecorded, invLinked } = facts
  const out = new Map<string, PayState>()
  for (const o of orders) {
    const rv = recv?.get(o.id)
    const st = payStageOf({ canceled: o.canceled, net: rv?.billable ?? rv?.net_sales ?? 0,   // 받을 돈 = 청구 금액(선결제 포함, 1308)
      outstanding: rv?.outstanding ?? 0, pending: pending.get(o.id) ?? 0 })
    const rec = invRecorded.get(o.id) ?? 0, lk = invLinked.get(o.id) ?? 0
    const invoice_flag = o.canceled || rec <= 0 || rec === lk ? null : lk === 0 ? 'unlinked' as const : 'diff' as const
    out.set(o.id, { ...st, method: methodTagOf(methods.get(o.id) ?? []), invoice_flag })
  }
  return out
}

export async function loadPayStateMap(admin: SupabaseClient, orders: PayOrder[], recv: RecvMap): Promise<Map<string, PayState>> {
  return payStatesFrom(orders, recv, await loadPayFacts(admin, orders))
}
