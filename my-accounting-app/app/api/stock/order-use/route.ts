import { NextRequest, NextResponse } from 'next/server'
import { createAdminClient } from '@/lib/supabase-server'
import { getCurrentUser } from '@/lib/user-role'
import { can } from '@/lib/permissions'
import { resolveReason } from '@/lib/payment-reasons'
import { applyStockUse, loadOrderStockUse, purchaseViaStockDoc, releaseStockUse } from '@/lib/stock-use'

export const dynamic = 'force-dynamic'

// 주문 상세 발주 칸 — 선매입 재고 사용 (재고 관리 트랙 2단계, 2026-12-07)
// GET  ?order_id=  → { candidates: { 줄 id: 품목 남은 재고 }, out_rows, can_edit }
// POST { action: 'use', item_id, qty, reason } | { action: 'release', item_id, reason } | { action: 'buy', item_id, extra, reason }
//      (주문 · 발주 수정 권한 — 미들웨어). buy = 3단계 [선매입으로 발주] → { doc_id, doc_no }
export async function GET(req: NextRequest) {
  const me = await getCurrentUser()
  if (!me) return NextResponse.json({ error: '로그인이 필요합니다.' }, { status: 401 })
  const orderId = new URL(req.url).searchParams.get('order_id') ?? ''
  const r = await loadOrderStockUse(createAdminClient(), orderId)
  if ('error' in r) return NextResponse.json({ error: r.error }, { status: 404 })
  return NextResponse.json({ ...r, can_edit: can(me, 'orders', 'edit') })
}

export async function POST(req: NextRequest) {
  const me = await getCurrentUser()
  if (!me) return NextResponse.json({ error: '로그인이 필요합니다.' }, { status: 401 })
  const b = (await req.json().catch(() => ({}))) as { action?: string; item_id?: string; qty?: number; extra?: number; reason?: unknown }
  if (!b.item_id) return NextResponse.json({ error: '줄을 골라 주세요.' }, { status: 400 })
  const r0 = resolveReason(b.action === 'release' ? 'stock_release' : b.action === 'buy' ? 'stock_buy' : 'stock_out', b.reason)
  if ('error' in r0) return NextResponse.json({ error: r0.error }, { status: 400 })
  const admin = createAdminClient()
  const editor = { employeeId: me.employeeId, employeeName: me.employeeName }
  if (b.action === 'buy') {
    const rb = await purchaseViaStockDoc(admin, b.item_id, Number(b.extra), r0.text, editor)
    if ('error' in rb) return NextResponse.json({ error: rb.error }, { status: rb.status ?? 500 })
    return NextResponse.json({ ok: true, ...rb })
  }
  const r = b.action === 'release'
    ? await releaseStockUse(admin, b.item_id, r0.text, editor)
    : b.action === 'use'
      ? await applyStockUse(admin, b.item_id, Number(b.qty), r0.text, editor)
      : { error: '알 수 없는 처리입니다.', status: 400 }
  if ('error' in r) return NextResponse.json({ error: r.error }, { status: r.status ?? 500 })
  return NextResponse.json({ ok: true, warning: r.warning })
}
