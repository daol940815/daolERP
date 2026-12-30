import { NextRequest, NextResponse } from 'next/server'
import { createAdminClient } from '@/lib/supabase-server'
import { addInvoicePayment } from '@/lib/tax-invoice-payments.server'
import { loadInvoiceRest } from '@/lib/journal/bank-invoice-confirm'
import { logLink } from '@/lib/match-log'
import { loadTxUsage, txLeft } from '@/lib/tx-used.server'

export const dynamic = 'force-dynamic'
export const maxDuration = 300

// POST /api/tax-invoices/match-apply — 미리보기에서 사람이 체크한 연결만 저장한다 (2026-12-14)
// body: { links: [{ invoice_id, transaction_id, amount }] }
// 한 건씩 계산서 입금 연결(addInvoicePayment — 사람이 붙인 것: 전액이 계산서 대금인 내역은 계정 자동 확정, 1319)을 거친다.
// 금액 검사(계산서 남은 금액 · 입금 남은 금액)는 연결 함수 · 여기서 다시 한다 — 미리보기 뒤에 바뀐 것이 있으면 그 건만 실패로 돌려준다.
export async function POST(req: NextRequest) {
  const admin = createAdminClient()
  const body = await req.json().catch(() => null) as { links?: { invoice_id?: string; transaction_id?: string; amount?: number }[] } | null
  const links = (body?.links ?? []).filter(l => l?.invoice_id && l?.transaction_id && Number(l.amount) > 0)
    .map(l => ({ invoice_id: l.invoice_id!, transaction_id: l.transaction_id!, amount: Math.round(Number(l.amount)) }))
  if (!links.length) return NextResponse.json({ error: '연결할 것이 없습니다.' }, { status: 400 })

  // 입금 · 출금 남은 금액 검사 — 이번에 붙일 합이 내역의 남은 금액(계산서 · 주문 수금 · 현금영수증 · 이전 처리분을 뺀 것, lib/tx-used.server.ts)을 넘지 않게
  const txIds = Array.from(new Set(links.map(l => l.transaction_id)))
  const cap = new Map<string, number>()
  const usage = await loadTxUsage(admin, txIds)
  for (let i = 0; i < txIds.length; i += 150) {
    const { data: txs } = await admin.from('transactions').select('id, amount_in, amount_out').in('id', txIds.slice(i, i + 150))
    for (const t of txs ?? []) {
      const u = usage.get(t.id as string)
      // 이번에 다시 붙이는 같은 계산서의 기존 행은 덮어쓰므로 쓴 금액에서 뺀다
      const again = links.filter(l => l.transaction_id === t.id).reduce((x, l) => x + (u?.invoice.get(l.invoice_id) ?? 0), 0)
      cap.set(t.id as string, txLeft(Math.max(Number(t.amount_in ?? 0), Number(t.amount_out ?? 0)), u) + again)
    }
  }

  const failed: { invoice_id: string; transaction_id: string; error: string }[] = []
  const done: typeof links = []
  for (const l of links) {
    const left = cap.get(l.transaction_id) ?? 0
    if (l.amount > left) { failed.push({ ...l, error: `내역의 남은 금액(${left.toLocaleString('ko-KR')}원)을 넘습니다.` }); continue }
    const r = await addInvoicePayment(admin, l.invoice_id, l.transaction_id, l.amount)
    if (!r.ok) { failed.push({ ...l, error: r.error }); continue }
    cap.set(l.transaction_id, left - l.amount)
    done.push(l)
  }
  if (done.length) await logLink(admin, 'match', done.map(l => ({ source_type: 'invoice_payment', source_id: l.transaction_id, amount: l.amount })), '계산서 매칭 미리보기')

  // 계산서 대금이 입금 · 출금의 일부면 화면이 창을 띄워 나머지 금액의 계정을 받는다(1319)
  const need_rest = await loadInvoiceRest(admin, Array.from(new Set(done.map(l => l.transaction_id))))
  return NextResponse.json({ linked: done.length, amount: done.reduce((s, l) => s + l.amount, 0), failed, need_rest })
}
