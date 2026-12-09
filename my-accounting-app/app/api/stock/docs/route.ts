import { NextRequest, NextResponse } from 'next/server'
import { createAdminClient } from '@/lib/supabase-server'
import { resolvePurchaseVendor } from '@/lib/stock-vendor'
import { getCurrentUser } from '@/lib/user-role'
import { can } from '@/lib/permissions'
import { createStockDoc, lastStockShip, listStockDocs, validateStockDocInput } from '@/lib/stock-doc'
import { kstToday } from '@/lib/orders-portal'

export const dynamic = 'force-dynamic'

// GET  /api/stock/docs[?canceled=1] — 선매입 문서 목록 (+ 새 문서 배송지 기본값)
// POST /api/stock/docs — 선매입 발주 저장 → { id, order_no } (발주서는 문서 상세의 발주 칸에서)
export async function GET(req: NextRequest) {
  const me = await getCurrentUser()
  if (!me) return NextResponse.json({ error: '로그인이 필요합니다.' }, { status: 401 })
  const admin = createAdminClient()
  const r = await listStockDocs(admin, { includeCanceled: new URL(req.url).searchParams.get('canceled') === '1' })
  if ('error' in r) return NextResponse.json({ error: r.error }, { status: 500 })
  return NextResponse.json({ rows: r.rows, last_ship: await lastStockShip(admin), can_edit: can(me, 'orders', 'edit'), today: kstToday() })
}

export async function POST(req: NextRequest) {
  const me = await getCurrentUser()
  if (!me) return NextResponse.json({ error: '로그인이 필요합니다.' }, { status: 401 })
  // 매입처는 매입처 관리 목록에서 고른 것만(2026-12-08) — 품목 관리 매입처와 달라도 된다. 모든 줄에 그 매입처 별칭 이름을 적는다
  const body = (await req.json().catch(() => null)) as Record<string, unknown> | null
  const vid = String(body?.purchase_vendor_id ?? '')
  if (!vid) return NextResponse.json({ error: '매입처를 골라 주세요(매입처 관리 목록).' }, { status: 400 })
  const pv = await resolvePurchaseVendor(createAdminClient(), vid)
  if ('error' in pv) return NextResponse.json({ error: pv.error }, { status: 400 })
  if (Array.isArray(body?.items)) for (const it of body!.items as Record<string, unknown>[]) it.purchase_vendor_name = pv.alias_name
  const parsed = validateStockDocInput(body)
  if ('error' in parsed) return NextResponse.json({ error: parsed.error }, { status: 400 })
  const r = await createStockDoc(createAdminClient(), parsed.input, { employeeId: me.employeeId, employeeName: me.employeeName })
  if ('error' in r) return NextResponse.json({ error: r.error }, { status: 500 })
  return NextResponse.json({ ok: true, ...r })
}
