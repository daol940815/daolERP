import { NextRequest, NextResponse } from 'next/server'
import { createAdminClient, createClient } from '@/lib/supabase-server'
import { getCurrentUser } from '@/lib/user-role'
import { applyInvoiceRest, loadInvoiceRestItems } from '@/lib/invoice-rest'

export const dynamic = 'force-dynamic'

// 계산서 매칭 창 — 남은 금액 처리 (2026-12-21, lib/invoice-rest.ts)
//   GET  → 이 계산서에 붙인 통장 거래 중 금액이 남은 것 + 처리 후보(같은 거래처의 다른 계산서 · 환불 거래)
//   POST { kind: 'invoices', tx_id, invoice_ids } | { kind: 'refund', tx_id, refund_tx_id, account_id } | { kind: 'account', tx_id, account_id }
// 권한: 회계 원본 수정(미들웨어 — /api/tax-invoices, GET 외 = 수정).
export async function GET(_req: NextRequest, { params }: { params: { id: string } }) {
  const me = await getCurrentUser()
  if (!me) return NextResponse.json({ error: '로그인이 필요합니다.' }, { status: 401 })
  const items = await loadInvoiceRestItems(createAdminClient(), params.id)
  if ('error' in items) return NextResponse.json({ error: items.error }, { status: 400 })
  return NextResponse.json({ items })
}

export async function POST(req: NextRequest, { params }: { params: { id: string } }) {
  const me = await getCurrentUser()
  if (!me) return NextResponse.json({ error: '로그인이 필요합니다.' }, { status: 401 })
  const body = await req.json().catch(() => ({}))
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  const admin = createAdminClient()
  const r = await applyInvoiceRest(admin, params.id, body, user?.id ?? null)
  if ('error' in r) return NextResponse.json({ error: r.error }, { status: 400 })
  const items = await loadInvoiceRestItems(admin, params.id)
  return NextResponse.json({ ok: true, message: r.message, items: 'error' in items ? [] : items })
}
