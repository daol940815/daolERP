import { NextRequest, NextResponse } from 'next/server'
import { createAdminClient } from '@/lib/supabase-server'
import { buildMatchPreview } from '@/lib/invoice-bank-match'

export const dynamic = 'force-dynamic'
export const maxDuration = 120

// POST /api/tax-invoices/match-preview — 계산서 · 통장 매칭 미리보기(추천만, 저장 없음 — 2026-12-14)
// body: { direction, taxType?, from?, to?, invoiceIds? }  계산서 내역에서 / { direction, txIds }  통장 내역에서
export async function POST(req: NextRequest) {
  const body = await req.json().catch(() => ({})) as { direction?: string; taxType?: string; from?: string; to?: string; invoiceIds?: string[]; txIds?: string[] }
  const direction = body.direction === 'purchase' ? 'purchase' : 'sales'
  const r = await buildMatchPreview(createAdminClient(), {
    direction, taxType: body.taxType ?? null, from: body.from ?? null, to: body.to ?? null,
    invoiceIds: Array.isArray(body.invoiceIds) ? body.invoiceIds : null, txIds: Array.isArray(body.txIds) ? body.txIds : null,
  })
  if ('error' in r) return NextResponse.json({ error: r.error }, { status: 400 })
  return NextResponse.json(r)
}
