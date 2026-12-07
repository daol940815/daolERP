import { NextRequest, NextResponse } from 'next/server'
import { createAdminClient } from '@/lib/supabase-server'
import { getCurrentUser } from '@/lib/user-role'
import { can } from '@/lib/permissions'
import { createStockDoc, lastStockShip, listStockDocs, validateStockDocInput } from '@/lib/stock-doc'

export const dynamic = 'force-dynamic'

// GET  /api/stock/docs[?canceled=1] — 선매입 문서 목록 (+ 새 문서 배송지 기본값)
// POST /api/stock/docs — 선매입 발주 저장 → { id, order_no } (발주서는 문서 상세의 발주 칸에서)
export async function GET(req: NextRequest) {
  const me = await getCurrentUser()
  if (!me) return NextResponse.json({ error: '로그인이 필요합니다.' }, { status: 401 })
  const admin = createAdminClient()
  const r = await listStockDocs(admin, { includeCanceled: new URL(req.url).searchParams.get('canceled') === '1' })
  if ('error' in r) return NextResponse.json({ error: r.error }, { status: 500 })
  return NextResponse.json({ rows: r.rows, last_ship: await lastStockShip(admin), can_edit: can(me, 'orders', 'edit') })
}

export async function POST(req: NextRequest) {
  const me = await getCurrentUser()
  if (!me) return NextResponse.json({ error: '로그인이 필요합니다.' }, { status: 401 })
  const parsed = validateStockDocInput(await req.json().catch(() => null))
  if ('error' in parsed) return NextResponse.json({ error: parsed.error }, { status: 400 })
  const r = await createStockDoc(createAdminClient(), parsed.input, { employeeId: me.employeeId, employeeName: me.employeeName })
  if ('error' in r) return NextResponse.json({ error: r.error }, { status: 500 })
  return NextResponse.json({ ok: true, ...r })
}
