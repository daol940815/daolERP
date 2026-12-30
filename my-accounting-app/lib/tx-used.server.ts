import type { SupabaseClient } from '@supabase/supabase-js'

// ── 통장 내역 한 건에서 "이미 쓴 금액" — 모든 매칭 화면이 같은 계산 (2026-12-30 사용자 승인, docs/accounting-track.md '계산서 · 통장 매칭 점검') ──
// 같은 입금 · 출금이 계산서 · 주문 수금 · 현금영수증 · 이전 처리분에 따로 붙어 실제 금액보다 많이 쓰이지 않게, 남은 금액은 여기서만 센다.
//   계산서에 직접 붙인 금액(tax_invoice_payments, from_order_sync = false — 부호 그대로: 수정(음수) 계산서 상계는 빼 준다)
//   + 주문 수금에 직접 붙인 금액(erp_payment_matches · 통장, from_invoice_id 없음 — 절댓값: 계좌이체 환불 출금은 음수로 붙는다)
//   + 현금영수증에 붙인 금액(cash_receipt_payments, 절댓값)
//   + 이전 처리분(payment_source_settlements · 통장 — 일부는 금액, 전체는 다 쓴 것)
// 넘어온 행(주문 → 계산서 from_order_sync · 계산서 → 주문 from_invoice_id)은 원래 붙인 쪽에서 이미 셌으므로 세지 않는다.

export interface TxUsage {
  used: number                      // 쓴 금액 합
  full: boolean                     // 이전 처리분(전체)으로 표시 — 남은 금액 0
  invoice: Map<string, number>      // 계산서 id → 직접 붙인 금액
  order: Map<string, number>        // 주문 id → 직접 붙인 금액(절댓값)
  receipt: number
  settle: number
}

const chunk = <T,>(a: T[], n = 150) => { const o: T[][] = []; for (let i = 0; i < a.length; i += n) o.push(a.slice(i, i + n)); return o }
const blank = (): TxUsage => ({ used: 0, full: false, invoice: new Map(), order: new Map(), receipt: 0, settle: 0 })

export async function loadTxUsage(admin: SupabaseClient, txIdsIn: (string | null | undefined)[]): Promise<Map<string, TxUsage>> {
  const out = new Map<string, TxUsage>()
  const ids = Array.from(new Set(txIdsIn.filter((x): x is string => !!x)))
  const get = (id: string) => { let u = out.get(id); if (!u) { u = blank(); out.set(id, u) } return u }
  for (const c of chunk(ids)) {
    const [inv, ord, rc, st0] = await Promise.all([
      admin.from('tax_invoice_payments').select('transaction_id, tax_invoice_id, amount, from_order_sync').in('transaction_id', c),
      admin.from('erp_payment_matches').select('source_id, order_id, amount, from_invoice_id').eq('source_type', 'bank').in('source_id', c),
      admin.from('cash_receipt_payments').select('transaction_id, amount').in('transaction_id', c),
      admin.from('payment_source_settlements').select('source_id, amount, partial').eq('source_type', 'bank').is('released_at', null).in('source_id', c),
    ])
    for (const p of inv.data ?? []) {
      if (p.from_order_sync) continue
      const u = get(p.transaction_id as string), a = Number(p.amount ?? 0)
      u.invoice.set(p.tax_invoice_id as string, (u.invoice.get(p.tax_invoice_id as string) ?? 0) + a); u.used += a
    }
    // 1302 전(from_invoice_id 칸 없음) — 칸 없이 다시 읽는다
    const ordRows = ord.error
      ? (await admin.from('erp_payment_matches').select('source_id, order_id, amount').eq('source_type', 'bank').in('source_id', c)).data ?? []
      : ord.data ?? []
    for (const m of ordRows as { source_id: string; order_id: string; amount: number; from_invoice_id?: string | null }[]) {
      if (m.from_invoice_id) continue
      const u = get(m.source_id), a = Math.abs(Number(m.amount ?? 0))
      u.order.set(m.order_id, (u.order.get(m.order_id) ?? 0) + a); u.used += a
    }
    for (const r of rc.data ?? []) { const u = get(r.transaction_id as string), a = Math.abs(Number(r.amount ?? 0)); u.receipt += a; u.used += a }
    const st = st0.error
      ? (await admin.from('payment_source_settlements').select('source_id, amount').eq('source_type', 'bank').is('released_at', null).in('source_id', c)).data ?? []
      : st0.data ?? []
    for (const s of st as { source_id: string; amount: number; partial?: boolean }[]) {
      const u = get(s.source_id)
      if (s.partial) { u.settle += Number(s.amount ?? 0); u.used += Number(s.amount ?? 0) } else u.full = true
    }
  }
  return out
}

// 남은 금액 — amt = 그 내역의 입금(또는 출금) 금액. except = 이번에 다시 쓰는 연결(같은 계산서 · 같은 주문의 기존 행은 덮어쓰므로 뺀다)
export function txLeft(amt: number, u: TxUsage | undefined, except: { invoiceId?: string | null; orderId?: string | null } = {}): number {
  if (!u) return amt
  if (u.full) return 0
  const own = (except.invoiceId ? u.invoice.get(except.invoiceId) ?? 0 : 0) + (except.orderId ? u.order.get(except.orderId) ?? 0 : 0)
  return amt - (u.used - own)
}

// 어디에 쓰였는지 — 화면에 "주문 D… 수금 · 계산서 … · 현금영수증 · 이전 처리분" 으로 보여 준다
export interface TxUseLabel { kind: 'invoice' | 'order' | 'receipt' | 'settle'; id: string | null; label: string; amount: number }
export async function describeTxUsage(admin: SupabaseClient, usage: Map<string, TxUsage>): Promise<Map<string, TxUseLabel[]>> {
  const invIds = new Set<string>(), ordIds = new Set<string>()
  for (const u of Array.from(usage.values())) { for (const k of Array.from(u.invoice.keys())) invIds.add(k); for (const k of Array.from(u.order.keys())) ordIds.add(k) }
  const invName = new Map<string, string>(), ordName = new Map<string, string>()
  for (const c of chunk(Array.from(invIds))) {
    const { data } = await admin.from('tax_invoices').select('id, issue_date, counterparty_name').in('id', c)
    for (const i of data ?? []) invName.set(i.id as string, `계산서 ${String(i.issue_date).slice(0, 10)} ${i.counterparty_name ?? ''}`.trim())
  }
  for (const c of chunk(Array.from(ordIds))) {
    const { data } = await admin.from('erp_orders').select('id, order_no, bank_name, branch_name').in('id', c)
    for (const o of data ?? []) ordName.set(o.id as string, `주문 ${o.order_no ?? ''} ${[o.bank_name, o.branch_name].filter(Boolean).join(' ')}`.trim())
  }
  const out = new Map<string, TxUseLabel[]>()
  for (const [tx, u] of Array.from(usage)) {
    const l: TxUseLabel[] = []
    for (const [id, a] of Array.from(u.order)) l.push({ kind: 'order', id, label: `${ordName.get(id) ?? '주문'} 수금`, amount: a })
    for (const [id, a] of Array.from(u.invoice)) l.push({ kind: 'invoice', id, label: invName.get(id) ?? '계산서', amount: a })
    if (u.receipt) l.push({ kind: 'receipt', id: null, label: '현금영수증', amount: u.receipt })
    if (u.full) l.push({ kind: 'settle', id: null, label: '이전 처리분(전체)', amount: 0 })
    else if (u.settle) l.push({ kind: 'settle', id: null, label: '이전 처리분', amount: u.settle })
    out.set(tx, l)
  }
  return out
}
