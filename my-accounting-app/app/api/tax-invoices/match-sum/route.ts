import { NextRequest, NextResponse } from 'next/server'
import { createAdminClient } from '@/lib/supabase-server'
import { TAX_INVOICE_SELECT, addInvoicePayment, removeInvoicePayment } from '@/lib/tax-invoice-payments.server'
import { MATCH_RULES, dateRank, isPrepayVendor, lagDays, makeIdentityScorer } from '@/lib/matching-rules'
import { loadTxUsage, txLeft } from '@/lib/tx-used.server'
import { bankKeywordsColumnExists, bankKeywordsOf } from '@/lib/vendor-keywords.server'

export const dynamic = 'force-dynamic'

// 계산서마다 남은 금액(총액 − 붙은 입금) — 일부 입금된 계산서도 나머지로 합계를 맞춘다 (2026-12-30)
async function remainingOf(admin: ReturnType<typeof createAdminClient>, ids: string[], totals: Map<string, number>) {
  const paid = new Map<string, number>()
  for (let i = 0; i < ids.length; i += 150) {
    const { data } = await admin.from('tax_invoice_payments').select('tax_invoice_id, amount').in('tax_invoice_id', ids.slice(i, i + 150))
    for (const p of data ?? []) paid.set(p.tax_invoice_id as string, (paid.get(p.tax_invoice_id as string) ?? 0) + Number(p.amount ?? 0))
  }
  return new Map(ids.map(id => { const t = totals.get(id) ?? 0; return [id, t - (paid.get(id) ?? 0)] as [string, number] }))
}

// 거래처 키워드 — 계산서 키워드 + 통장 키워드
async function vendorKeywords(admin: ReturnType<typeof createAdminClient>, vendorId: string | null): Promise<string[]> {
  if (!vendorId) return []
  const has = await bankKeywordsColumnExists(admin)
  const { data: v } = await (admin.from('vendors').select((has ? 'match_aliases, bank_keywords' : 'match_aliases') as string).eq('id', vendorId).single() as unknown as
    PromiseLike<{ data: { match_aliases: string[] | null; bank_keywords?: string[] | null } | null }>)
  return v ? Array.from(new Set([...(v.match_aliases ?? []), ...(has ? bankKeywordsOf(v, true) : [])])).filter(Boolean) : []
}

// POST /api/tax-invoices/match-sum
// body: { invoiceIds: string[] }
// 한 거래처가 발행한 계산서 여러 건을 한 번에 입금/출금한 경우를 위해,
// 선택한 계산서들의 합계금액과 정확히 일치하는 거래내역을 후보로 찾는다.
export async function POST(req: NextRequest) {
  const admin = createAdminClient()
  const body = await req.json().catch(() => null) as { invoiceIds?: string[] } | null
  const invoiceIds = body?.invoiceIds ?? []

  if (!Array.isArray(invoiceIds) || invoiceIds.length < 2) {
    return NextResponse.json({ error: '계산서를 2건 이상 선택해주세요.' }, { status: 400 })
  }

  const { data: invoices, error: invErr } = await admin
    .from('tax_invoices')
    .select('id, direction, total_amount, issue_date, vendor_id, counterparty_name, counterparty_biz_number')
    .in('id', invoiceIds)

  if (invErr) return NextResponse.json({ error: invErr.message }, { status: 500 })
  if (!invoices || invoices.length !== invoiceIds.length) {
    return NextResponse.json({ error: '일부 계산서를 찾을 수 없습니다.' }, { status: 404 })
  }

  const directions = new Set(invoices.map(i => i.direction))
  if (directions.size > 1) {
    return NextResponse.json({ error: '매출/매입 방향이 같은 계산서만 함께 매칭할 수 있습니다.' }, { status: 400 })
  }
  const vendorIds = new Set(invoices.map(i => i.vendor_id).filter(Boolean))
  if (vendorIds.size > 1) {
    return NextResponse.json({ error: '같은 거래처의 계산서만 함께 매칭할 수 있습니다.' }, { status: 400 })
  }

  const direction = invoices[0].direction as 'sales' | 'purchase'
  const vendorId  = invoices[0].vendor_id as string | null
  // 수정(음수) 계산서가 섞이면 순액으로 거래를 찾는다 (예: 319,500 - 297,500 = 22,000 출금). 양수 계산서는 남은 금액으로
  const rem = await remainingOf(admin, invoices.map(i => i.id as string), new Map(invoices.map(i => [i.id as string, Number(i.total_amount)])))
  const sumAmount = invoices.reduce((s, i) => s + (Number(i.total_amount) < 0 ? Number(i.total_amount) : Math.max(0, rem.get(i.id as string) ?? 0)), 0)
  if (sumAmount <= 0) {
    return NextResponse.json(
      { error: '선택한 계산서의 합계가 0원 이하입니다. 전액 취소 상계(합계 0)는 거래 연결 없이 상태 배지 클릭으로 확인 처리하세요.' },
      { status: 400 },
    )
  }

  const aliases = await vendorKeywords(admin, vendorId)

  const amountCol = direction === 'sales' ? 'amount_in' : 'amount_out'
  const { data: amountMatches, error } = await admin
    .from('transactions')
    .select('id, tx_date, tx_time, description, counterparty_name, amount_in, amount_out, account_alias, vendor_id, confirmed_account_id')
    .eq(amountCol, sumAmount)
    .is('transfer_pair_id', null)
    .order('tx_date', { ascending: false })
    .limit(200)

  if (error) return NextResponse.json({ error: error.message }, { status: 500 })

  // 내역의 남은 금액(계산서 · 주문 수금 · 현금영수증 · 이전 처리분을 뺀 것)이 합계보다 적으면 후보에서 뺀다
  const usage = await loadTxUsage(admin, (amountMatches ?? []).map(t => t.id as string))
  const available = (amountMatches ?? []).filter(tx => txLeft(Number((direction === 'sales' ? tx.amount_in : tx.amount_out) ?? 0), usage.get(tx.id as string)) >= sumAmount)

  // 여러 장 합계 매칭은 가장 늦게 발행된 계산서를 기준일로 본다 (그 이후에 몰아서 지급)
  const latestIssueDate = invoices.map(i => i.issue_date as string).sort().at(-1) as string
  // 상호명은 계산서마다 표기가 다를 수 있어 스코어러 밖에서 이름 목록으로 검사
  const scoreOf = makeIdentityScorer(
    { vendor_id: vendorId, counterparty_biz_number: invoices.find(i => i.counterparty_biz_number)?.counterparty_biz_number ?? null, counterparty_name: null },
    aliases,
  )
  const names = Array.from(new Set(invoices.map(i => i.counterparty_name?.trim()).filter(Boolean))) as string[]
  const prepayVendor = await isPrepayVendor(admin, vendorId)

  const scored = available.map(tx => {
    const haystack = `${(tx.description as string) ?? ''} ${(tx.counterparty_name as string | null) ?? ''}`
    const lag = lagDays(tx.tx_date as string, latestIssueDate)
    let score = scoreOf(tx)
    if (names.some(name => name && haystack.includes(name))) score += 2
    if (Math.abs(lag) <= MATCH_RULES.SCORE_NEAR_BONUS_DAYS) score += 1
    return { tx, score, lag }
  })

  scored.sort((a, b) =>
    b.score - a.score
    || dateRank(a.lag, prepayVendor) - dateRank(b.lag, prepayVendor)
    || Math.abs(a.lag) - Math.abs(b.lag))

  return NextResponse.json({ sumAmount, candidates: scored.map(s => s.tx), prepayVendor, latestIssueDate })
}

// PATCH /api/tax-invoices/match-sum
// body: { invoiceIds: string[], transactionId: string }
// 선택한 계산서 전부를 같은 거래내역 하나에 연결한다 (합계 매칭 확정).
export async function PATCH(req: NextRequest) {
  const admin = createAdminClient()
  const body = await req.json().catch(() => null) as { invoiceIds?: string[]; transactionId?: string } | null
  const invoiceIds   = body?.invoiceIds ?? []
  const transactionId = body?.transactionId

  if (!Array.isArray(invoiceIds) || invoiceIds.length < 2 || !transactionId) {
    return NextResponse.json({ error: '계산서 목록과 거래내역이 필요합니다.' }, { status: 400 })
  }

  const { data: invoices, error: invErr } = await admin
    .from('tax_invoices')
    .select('id, total_amount, direction, issue_date')
    .in('id', invoiceIds)

  if (invErr) return NextResponse.json({ error: invErr.message }, { status: 500 })
  if (!invoices || invoices.length !== invoiceIds.length) {
    return NextResponse.json({ error: '일부 계산서를 찾을 수 없습니다.' }, { status: 404 })
  }

  // 저장 전에 전부 검사(2026-12-30) — 하나라도 안 되면 아무것도 붙이지 않는다(예전: 중간에 막히면 앞 계산서만 붙은 채 남았다)
  const won = (n: number) => n.toLocaleString('ko-KR')
  const sales = invoices[0].direction === 'sales'
  if (invoices.some(i => i.direction !== invoices[0].direction)) return NextResponse.json({ error: '매출/매입 방향이 같은 계산서만 함께 매칭할 수 있습니다.' }, { status: 400 })
  const rem = await remainingOf(admin, invoices.map(i => i.id as string), new Map(invoices.map(i => [i.id as string, Number(i.total_amount)])))
  const plan = invoices.map(i => ({ id: i.id as string, issue: String(i.issue_date).slice(0, 10), amount: Number(i.total_amount) < 0 ? Number(i.total_amount) : rem.get(i.id as string) ?? 0 }))
  const done = plan.find(p => p.amount === 0 || (p.amount > 0 && (rem.get(p.id) ?? 0) <= 0))
  if (done) return NextResponse.json({ error: `${done.issue} 계산서는 남은 금액이 없습니다. 목록을 새로 고친 뒤 다시 고르세요.` }, { status: 409 })
  const sum = plan.reduce((x, p) => x + p.amount, 0)
  const { data: tx } = await admin.from('transactions').select('amount_in, amount_out').eq('id', transactionId).maybeSingle()
  if (!tx) return NextResponse.json({ error: '통장 내역을 찾을 수 없습니다.' }, { status: 404 })
  const txAmt = Number((sales ? tx.amount_in : tx.amount_out) ?? 0)
  if (!(txAmt > 0)) return NextResponse.json({ error: sales ? '매출 계산서에는 통장 입금만 붙일 수 있습니다.' : '매입 계산서에는 통장 출금만 붙일 수 있습니다.' }, { status: 400 })
  const u = (await loadTxUsage(admin, [transactionId])).get(transactionId)
  const again = plan.reduce((x, p) => x + (u?.invoice.get(p.id) ?? 0), 0)
  const left = txLeft(txAmt, u) + again
  if (sum > left) return NextResponse.json({ error: `내역의 남은 금액(${won(Math.max(0, left))}원)이 계산서 합계(${won(sum)}원)보다 적습니다. 아무것도 붙이지 않았습니다.` }, { status: 409 })

  // 음수(상계) 계산서를 먼저 붙여야 양수 계산서가 남은 금액 검사를 통과한다
  const linked: { invoice: string; amount: number }[] = []
  for (const p of [...plan].sort((a, b) => a.amount - b.amount)) {
    const result = await addInvoicePayment(admin, p.id, transactionId, p.amount)
    if (!result.ok) {
      // 검사 뒤에 누가 바꿨다 — 이번에 붙인 것을 되돌린다
      for (const l of linked) {
        const { data: row } = await admin.from('tax_invoice_payments').select('id').eq('tax_invoice_id', l.invoice).eq('transaction_id', transactionId).eq('from_order_sync', false).maybeSingle()
        if (row?.id) await removeInvoicePayment(admin, l.invoice, row.id as string, { code: 'etc', text: '기타: 합계 매칭이 중간에 막혀 자동으로 되돌림' })
      }
      return NextResponse.json({ error: `${p.issue} 계산서: ${result.error} 아무것도 붙이지 않았습니다.` }, { status: 400 })
    }
    linked.push({ invoice: p.id, amount: p.amount })
  }

  const { data, error } = await admin
    .from('tax_invoices')
    .select(TAX_INVOICE_SELECT)
    .in('id', invoiceIds)

  if (error) return NextResponse.json({ error: error.message }, { status: 500 })

  return NextResponse.json({ data })
}
