import type { SupabaseClient } from '@supabase/supabase-js'
import { fetchAllRows } from '@/lib/fetch-all-rows'
import { pairCancelInvoices } from '@/lib/cancel-pair-rule'

// 계산서 내역 — 취소쌍 · 수동 확인 표기 (2026-12-16 사용자 승인 — 시안 docs/mockups/계산서내역_취소쌍_표기_시안.html)
//  DB 변경 없이 남아 있는 근거로 판단한다:
//   · 상계 · 취소쌍 = 주문 연결에 '이 계산서를 취소함'(erp_order_invoices.cancels_invoice_id, 1305)이 기록된 쌍
//                    또는 메모가 '취소발행 상계…'로 시작하는 계산서(취소쌍 상계 버튼 · 직접 골라 상계 · 결제 확인 취소 확정 — 세 경로 모두 남김)
//     상대 계산서: 주문 연결의 짝이 있으면 그대로, 없으면 상계 메모가 있는 계산서끼리 같은 거래처 · 반대 금액 · 90일 이내 · 가장 가까운 것
//   · 확인됨(수동) = 확인됨 + 수동 확인(payment_manual) + 붙은 입금 없음 + 상계 아님
export type PairVia = 'order' | 'tool' | 'direct'
export interface PairMark { partner: { id: string; date: string; amount: number; tax: string | null } | null; via: PairVia; paid_original?: boolean }   // paid_original = 원 계산서에 입금이 붙어 있음(확인 필요)
export const PAIR_VIA_LABEL: Record<PairVia, string> = {
  order: '결제 확인에서 취소 확정 — 주문의 결제 기록 취소와 연결',
  tool: '계산서 내역 [취소쌍 상계]에서 처리',
  direct: '계산서 내역에서 두 장을 직접 골라 상계',
}
const MEMO = '취소발행 상계'
type Inv = { id: string; issue_date: string; total_amount: number; vendor_id: string | null; counterparty_name: string | null; counterparty_biz_number: string | null; tax_type: string | null; payment_memo: string | null; item_name?: string | null }
const viaOf = (memo: string | null): PairVia => (memo ?? '').includes('주문 취소 기록') ? 'order' : (memo ?? '').includes('직접 선택') ? 'direct' : 'tool'
const keyOf = (r: Inv) => r.vendor_id ?? (r.counterparty_biz_number ? `b:${r.counterparty_biz_number}` : `n:${(r.counterparty_name ?? '').trim()}`)
const chunk = <T,>(a: T[], n = 150) => { const o: T[][] = []; for (let i = 0; i < a.length; i += n) o.push(a.slice(i, i + n)); return o }

export async function loadPairMarks(admin: SupabaseClient, rows: { id: string; direction: string; payment_status: string; payment_memo?: string | null; payments?: unknown[] | null }[]):
  Promise<{ pairs: Record<string, PairMark>; manual: string[]; memo_paid: string[] }> {
  const pairs: Record<string, PairMark> = {}
  if (!rows.length) return { pairs, manual: [], memo_paid: [] }
  const ids = rows.map(r => r.id)
  const INV_COLS = 'id, issue_date, total_amount, vendor_id, counterparty_name, counterparty_biz_number, tax_type, payment_memo, item_name'
  const invById = new Map<string, Inv>()
  const toInv = (v: Inv): Inv => ({ ...v, total_amount: Number(v.total_amount ?? 0) })

  // ① 주문 연결의 취소 짝(1305) — 정확한 짝
  const links: { tax_invoice_id: string; cancels_invoice_id: string }[] = []
  for (const col of ['tax_invoice_id', 'cancels_invoice_id'] as const) {
    for (const ch of chunk(ids)) {
      const { data, error } = await admin.from('erp_order_invoices').select('tax_invoice_id, cancels_invoice_id').not('cancels_invoice_id', 'is', null).in(col, ch)
      if (error) break
      links.push(...((data ?? []) as typeof links))
    }
  }
  const need = Array.from(new Set(links.flatMap(l => [l.tax_invoice_id, l.cancels_invoice_id])))
  for (const ch of chunk(need)) {
    const { data } = await admin.from('tax_invoices').select(INV_COLS).in('id', ch)
    for (const v of (data ?? []) as Inv[]) invById.set(v.id, toInv(v))
  }
  const brief = (v: Inv | undefined) => v ? { id: v.id, date: v.issue_date.slice(0, 10), amount: v.total_amount, tax: v.tax_type } : null
  for (const l of links) {
    const neg = invById.get(l.tax_invoice_id), pos = invById.get(l.cancels_invoice_id)
    pairs[l.cancels_invoice_id] = { partner: brief(neg), via: 'order' }
    pairs[l.tax_invoice_id] = { partner: brief(pos), via: 'order' }
  }

  // ② 상계 메모가 있는 계산서 — 같은 방향의 메모 계산서끼리 다시 짝짓는다(상대가 다른 달 · 다른 과세 탭이어도)
  const suspect = new Set<string>()   // 상계 메모가 있는데 입금이 붙은 + 계산서
  const memoRows = rows.filter(r => (r.payment_memo ?? '').startsWith(MEMO) && !pairs[r.id])
  if (memoRows.length) {
    const dirs = Array.from(new Set(memoRows.map(r => r.direction)))
    for (const dir of dirs) {
      const all = await fetchAllRows<Inv>((f, t) => admin.from('tax_invoices').select(INV_COLS).eq('direction', dir).like('payment_memo', `${MEMO}%`).order('id').range(f, t))
      if ('error' in all) continue
      const pool = all.data.map(toInv).filter(v => !pairs[v.id])
      // 입금이 붙은 + 계산서는 원 계산서 후보에서 뺀다(재발행분) — 짝짓기 규칙은 lib/cancel-pair-rule.ts
      const paid = new Set<string>()
      for (const ch of chunk(pool.filter(v => v.total_amount > 0).map(v => v.id))) {
        const { data } = await admin.from('tax_invoice_payments').select('tax_invoice_id, amount').in('tax_invoice_id', ch).gt('amount', 0)
        for (const x of data ?? []) paid.add(x.tax_invoice_id as string)
      }
      const byId = new Map(pool.map(v => [v.id, v]))
      for (const [negId, posId] of Array.from(pairCancelInvoices(pool.map(v => ({ id: v.id, issue_date: v.issue_date, total_amount: v.total_amount, group: keyOf(v), paid: paid.has(v.id), item: v.item_name ?? null }))))) {
        const neg = byId.get(negId)!, pos = byId.get(posId)!
        const po = paid.has(pos.id)
        pairs[pos.id] = { partner: brief(neg), via: viaOf(pos.payment_memo), paid_original: po }
        pairs[neg.id] = { partner: brief(pos), via: viaOf(neg.payment_memo), paid_original: po }
      }
      // 상계 메모가 있지만 입금이 붙고 원 계산서로도 짝지어지지 않은 + 계산서 — 재발행분에 잘못 붙은 메모. 따로 알린다
      for (const v of pool) if (v.total_amount > 0 && paid.has(v.id) && !pairs[v.id]) suspect.add(v.id)
    }
    // 짝을 못 찾은 메모 계산서도 상계로는 표시(상대 비움)
    for (const r of memoRows) if (!pairs[r.id] && !suspect.has(r.id)) pairs[r.id] = { partner: null, via: viaOf(r.payment_memo ?? null) }
  }

  // 수동 확인 — 확인됨 + payment_manual + 붙은 입금 없음 + 상계 아님 (1302 미적용이면 없음)
  const manual: string[] = []
  const cand = rows.filter(r => r.payment_status === 'matched' && !pairs[r.id] && !(r.payments?.length)).map(r => r.id)
  for (const ch of chunk(cand)) {
    const { data, error } = await admin.from('tax_invoices').select('id').eq('payment_manual', true).in('id', ch)
    if (error) break
    manual.push(...(data ?? []).map(x => x.id as string))
  }
  // 응답 크기를 줄이려고 목록에 있는 계산서만 돌려준다
  const inList = new Set(ids)
  return { pairs: Object.fromEntries(Object.entries(pairs).filter(([id]) => inList.has(id))), manual, memo_paid: Array.from(suspect).filter(id => inList.has(id)) }
}
