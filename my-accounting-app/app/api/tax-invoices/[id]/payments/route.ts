import { NextRequest, NextResponse } from 'next/server'
import { loadInvoiceRest } from '@/lib/journal/bank-invoice-confirm'
import { createAdminClient } from '@/lib/supabase-server'
import { TAX_INVOICE_SELECT, addInvoicePayment, removeInvoicePayment, clearInvoicePayments } from '@/lib/tax-invoice-payments.server'
import { logLink } from '@/lib/match-log'
import { resolveReason } from '@/lib/payment-reasons'

export const dynamic = 'force-dynamic'

// GET /api/tax-invoices/:id/payments — 이 계산서에 연결된 결제(거래내역) 내역 목록
export async function GET(
  _req: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  const admin = createAdminClient()
  const { id } = await params

  const { data, error } = await admin
    .from('tax_invoice_payments')
    .select(`
      id, amount, transaction_id, created_at,
      transaction:transactions (
        tx_date, description, counterparty_name, amount_in, amount_out, account_alias,
        bank_accounts ( bank_name, account_number, alias )
      )
    `)
    .eq('tax_invoice_id', id)
    .order('created_at', { ascending: false })

  if (error) return NextResponse.json({ error: error.message }, { status: 500 })

  // 붙어 있는 거래 중 계산서 대금이 일부인데 나머지 계정이 아직 없는 것(1319) — 매칭 창이 '나머지 금액 계정 지정'을 다시 열 수 있게
  const need_rest = await loadInvoiceRest(admin, (data ?? []).map(p => p.transaction_id as string))
  return NextResponse.json({ data: data ?? [], need_rest })
}

// POST /api/tax-invoices/:id/payments — body: { transactionId, amount }
// 거래내역 1건을 지정한 금액만큼 이 계산서에 연결한다. (분할입금/합산입금 공용)
export async function POST(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  const admin = createAdminClient()
  const { id } = await params
  const body = await req.json().catch(() => null) as { transactionId?: string; amount?: number; roundOff?: boolean } | null

  if (!body?.transactionId || !body.amount) {
    return NextResponse.json({ error: '거래내역과 연결할 금액이 필요합니다.' }, { status: 400 })
  }

  // 서버가 방향 · 내역의 남은 금액을 다시 검사한다(2026-12-30). 막히면 code 로 화면이 단수 차이 확인 · 주문 ↔ 계산서 연결 안내를 띄운다
  const result = await addInvoicePayment(admin, id, body.transactionId, body.amount, { roundOff: typeof body.roundOff === 'boolean' ? body.roundOff : undefined, askShort: true })
  if (!result.ok) return NextResponse.json({ error: result.error, code: result.code ?? null, kind: result.kind ?? null, left: result.left ?? null, diff: result.diff ?? null, orders: result.orders ?? [] }, { status: 400 })
  const linkedAmount = result.amount ?? body.amount
  // 누가 · 언제 붙였는지 이력에 남긴다 (1307)
  await logLink(admin, 'match', [{ source_type: 'invoice_payment', source_id: body.transactionId, amount: linkedAmount }], result.round_off ? `계산서 입금 연결 — 단수 차이 ${result.round_off}원` : '계산서 입금 연결')

  const { data, error } = await admin.from('tax_invoices').select(TAX_INVOICE_SELECT).eq('id', id).single()
  if (error) return NextResponse.json({ error: error.message }, { status: 500 })

  // 계산서 대금이 입금 · 출금의 일부면 화면이 창을 띄워 나머지 금액의 계정을 받는다(1319)
  const need_rest = await loadInvoiceRest(admin, [body.transactionId])
  return NextResponse.json({ data, need_rest, learn: result.learn ?? null, round_off: result.round_off ?? null })
}

// 매출 계산서의 입금 해제는 사유 필수(1307, 2026-11-18) — body.reason { code, text }. 매입 계산서는 받지 않는다(결제처리 범위 밖).
// DELETE /api/tax-invoices/:id/payments — body: { paymentId?, reason? }
// paymentId가 있으면 해당 연결 1건만 해제, 없으면 이 계산서의 연결을 전부 해제
export async function DELETE(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  const admin = createAdminClient()
  const { id } = await params
  const body = await req.json().catch(() => ({})) as { paymentId?: string; reason?: unknown }
  const { data: inv } = await admin.from('tax_invoices').select('direction').eq('id', id).maybeSingle()
  let reason: { code: string; text: string } | null = null
  if (inv?.direction === 'sales') {
    const rr = resolveReason('release', body.reason)
    if ('error' in rr) return NextResponse.json({ error: rr.error }, { status: 400 })
    reason = rr
  }

  // 주문 수금에서 넘어온 입금은 여기서 풀 수 없다 — 사유를 함께 돌려준다(data 는 최신 상태)
  const r = body.paymentId ? await removeInvoicePayment(admin, id, body.paymentId, reason) : await clearInvoicePayments(admin, id, reason)

  const { data, error } = await admin.from('tax_invoices').select(TAX_INVOICE_SELECT).eq('id', id).single()
  if (error) return NextResponse.json({ error: error.message }, { status: 500 })

  if (!r.ok) return NextResponse.json({ error: r.error, data }, { status: 409 })
  return NextResponse.json({ data })
}
