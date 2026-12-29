import { NextRequest, NextResponse } from 'next/server'
import { createAdminClient } from '@/lib/supabase-server'
import { isOrderMethod } from '@/lib/order-method'
import { vendorMethodImpact } from '@/lib/order-method-server'

export const dynamic = 'force-dynamic'

// GET /api/purchase-hub/[vendorId]/order-method?to=direct (빈 값 = 자동) — 매입처 기본 주문 방법을 바꾸면 달라지는 주문 건수 (1005).
// 읽기만 한다. 저장은 PATCH /api/purchase-hub/[vendorId] { order_method }. 권한은 미들웨어(거래처 관리 조회).
export async function GET(req: NextRequest, { params }: { params: { vendorId: string } }) {
  const to = req.nextUrl.searchParams.get('to') || null
  if (to !== null && !isOrderMethod(to)) return NextResponse.json({ error: '알 수 없는 주문 방법입니다.' }, { status: 400 })
  const r = await vendorMethodImpact(createAdminClient(), params.vendorId, to)
  if ('error' in r) return NextResponse.json({ error: r.error }, { status: 500 })
  return NextResponse.json(r)
}
