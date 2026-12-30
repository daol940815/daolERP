import { NextRequest, NextResponse } from 'next/server'
import { createAdminClient } from '@/lib/supabase-server'
import { MATCH_RULES, dateRank, isPrepayVendor, lagDays, makeIdentityScorer } from '@/lib/matching-rules'
import { TAX_INVOICE_SELECT } from '@/lib/tax-invoice-payments.server'
import { describeTxUsage, loadTxUsage, txLeft, type TxUsage } from '@/lib/tx-used.server'
import { bankKeywordsColumnExists, bankKeywordsOf } from '@/lib/vendor-keywords.server'

export const dynamic = 'force-dynamic'

// GET /api/tax-invoices/:id/match-candidates
// 금액이 맞는 거래내역 중, 사업자번호·거래처명·키워드가 적요에 포함되거나 동일 거래처로 태깅된 건을 우선순위로 정렬해 매칭 후보로 제시.
// 정렬은 매칭 공통 규칙(lib/matching-rules.ts)을 따른다:
//   신원 점수 → 발행 후(직전 7일 유예, 선지급 관행 거래처는 31일) 우선 → 발행일 최근접.
// 발행 전 후보도 숨기지 않고 보여준다(선지급 예외는 사용자가 판단) — 화면에서 배지로 구분.
// 2026-12-30(계산서 · 통장 매칭 점검 개선):
//   · 찾는 금액 = 계산서의 남은 금액(일부 입금된 계산서의 나머지 입금도 나온다) + 총액
//   · 내역의 남은 금액 = 계산서 · 주문 수금 · 현금영수증 · 이전 처리분을 모두 뺀 것(lib/tx-used.server.ts)
//   · 다 쓴 같은 금액 내역도 used 로 내려 어디에 쓰였는지 보여 준다 — 주문 수금에 쓰였으면 주문 ↔ 계산서 연결 안내
//   · 키워드 = 계산서 키워드 + 통장 키워드(423 뒤 학습분도 점수에 들어간다)
export async function GET(
  _req: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  const admin = createAdminClient()
  const { id } = await params

  const { data: invoice, error: invErr } = await admin
    .from('tax_invoices')
    .select('id, direction, total_amount, issue_date, vendor_id, counterparty_name, counterparty_biz_number')
    .eq('id', id)
    .single()

  if (invErr || !invoice) {
    return NextResponse.json({ error: invErr?.message ?? '세금계산서를 찾을 수 없습니다.' }, { status: 404 })
  }
  const total = Number(invoice.total_amount)
  const sales = invoice.direction === 'sales'

  const { data: pays } = await admin.from('tax_invoice_payments').select('amount').eq('tax_invoice_id', id)
  const remaining = total - (pays ?? []).reduce((s, p) => s + Number(p.amount ?? 0), 0)
  const target = remaining > 0 && total > 0 ? remaining : total

  // 거래처 키워드 — 계산서 키워드(match_aliases) + 통장 키워드(bank_keywords)
  let aliases: string[] = []
  if (invoice.vendor_id) {
    const has = await bankKeywordsColumnExists(admin)
    const { data: vendor } = await (admin.from('vendors').select((has ? 'match_aliases, bank_keywords' : 'match_aliases') as string).eq('id', invoice.vendor_id).single() as unknown as
      PromiseLike<{ data: { match_aliases: string[] | null; bank_keywords?: string[] | null } | null }>)
    if (vendor) aliases = Array.from(new Set([...(vendor.match_aliases ?? []), ...(has ? bankKeywordsOf(vendor, true) : [])])).filter(Boolean)
  }

  // 매출(받을 돈) → 입금액과 비교 / 매입(줄 돈) → 출금액과 비교
  const amountCol = sales ? 'amount_in' : 'amount_out'
  const amounts = Array.from(new Set([target, total].filter(a => a > 0)))
  if (!amounts.length) return NextResponse.json({ candidates: [], used: [], prepayVendor: false, target })
  const { data: amountMatches, error } = await admin
    .from('transactions')
    .select('id, tx_date, tx_time, description, counterparty_name, amount_in, amount_out, account_alias, vendor_id, confirmed_account_id')
    .in(amountCol, amounts)
    .is('transfer_pair_id', null)
    .order('tx_date', { ascending: false })
    .limit(300)

  if (error) return NextResponse.json({ error: error.message }, { status: 500 })

  // 1~9원 적은 내역(단수 차이 후보, 2026-12-30) — 다 붙이면 계산서가 몇 원 남는 경우. 붙일 때 단수 차이 확인 창이 뜬다
  const { data: nearRows } = target > 9 ? await admin
    .from('transactions')
    .select('id, tx_date, tx_time, description, counterparty_name, amount_in, amount_out, account_alias, vendor_id, confirmed_account_id')
    .gte(amountCol, target - 9).lt(amountCol, target)
    .is('transfer_pair_id', null)
    .order('tx_date', { ascending: false })
    .limit(100) : { data: [] }
  const seen = new Set((amountMatches ?? []).map(t => t.id as string))
  const rows = [...(amountMatches ?? []), ...(nearRows ?? []).filter(t => !seen.has(t.id as string))]
  const usage = await loadTxUsage(admin, rows.map(t => t.id as string))
  const leftOf = (tx: (typeof rows)[number]) => txLeft(Number((sales ? tx.amount_in : tx.amount_out) ?? 0), usage.get(tx.id as string), { invoiceId: id })
  const available = rows.filter(tx => leftOf(tx) >= target)
  // 단수 차이 후보 — 남은 금액이 계산서보다 1~9원 적은 내역(같은 금액 내역은 위 available · spent 에서 다룬다)
  const short = rows.filter(tx => { const l = leftOf(tx); return l > 0 && target - l >= 1 && target - l <= 9 })
  const spent = rows.filter(tx => leftOf(tx) < target && Number((sales ? tx.amount_in : tx.amount_out) ?? 0) === target)

  const scoreOf = makeIdentityScorer(invoice, aliases)
  const prepayVendor = await isPrepayVendor(admin, invoice.vendor_id as string | null)
  const rank = (list: typeof rows) => list.map(tx => {
    const lag = lagDays(tx.tx_date as string, invoice.issue_date as string)
    const score = scoreOf(tx) + (Math.abs(lag) <= MATCH_RULES.SCORE_NEAR_BONUS_DAYS ? 1 : 0)
    return { tx, score, lag }
  }).sort((a, b) =>
    b.score - a.score
    || dateRank(a.lag, prepayVendor) - dateRank(b.lag, prepayVendor)
    || Math.abs(a.lag) - Math.abs(b.lag))

  // 다 쓴 같은 금액 내역 — 어디에 쓰였는지 · 주문 수금이면 그 주문과 이 계산서 연결 안내(매출만)
  const spentUsage = new Map<string, TxUsage>()
  for (const t of spent) { const u = usage.get(t.id as string); if (u) spentUsage.set(t.id as string, u) }
  const labels = await describeTxUsage(admin, spentUsage)
  const orderIds = Array.from(new Set(Array.from(spentUsage.values()).flatMap(u => Array.from(u.order.keys()))))
  const linked = new Set<string>()
  let linkedSum = 0
  if (sales) {
    const { data: links } = await admin.from('erp_order_invoices').select('order_id, amount').eq('tax_invoice_id', id)
    for (const l of links ?? []) { linked.add(l.order_id as string); linkedSum += Number(l.amount ?? 0) }
  }
  const orderNo = new Map<string, string | null>()
  for (let i = 0; i < orderIds.length; i += 150) {
    const { data } = await admin.from('erp_orders').select('id, order_no').in('id', orderIds.slice(i, i + 150))
    for (const o of data ?? []) orderNo.set(o.id as string, (o.order_no as string | null) ?? null)
  }
  const used = rank(spent).slice(0, 20).map(({ tx }) => {
    const u = spentUsage.get(tx.id as string)
    return {
      ...tx, left: Math.max(0, leftOf(tx)),
      uses: labels.get(tx.id as string) ?? [],
      orders: sales && u ? Array.from(u.order).map(([oid, a]) => ({ order_id: oid, order_no: orderNo.get(oid) ?? null, amount: a, linked: linked.has(oid), link_amount: Math.max(0, Math.min(a, total - linkedSum)) })) : [],
    }
  })

  const { data: inv } = await admin.from('tax_invoices').select(TAX_INVOICE_SELECT).eq('id', id).single()
  return NextResponse.json({
    candidates: [...rank(available).map(s => ({ ...s.tx, left: leftOf(s.tx) })), ...rank(short).map(s => ({ ...s.tx, left: leftOf(s.tx), short: target - leftOf(s.tx) }))],
    used, prepayVendor, target, invoice: inv ?? null,
  })
}
