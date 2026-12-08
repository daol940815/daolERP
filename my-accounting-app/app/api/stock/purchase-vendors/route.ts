import { NextRequest, NextResponse } from 'next/server'
import { createAdminClient } from '@/lib/supabase-server'
import { getCurrentUser } from '@/lib/user-role'
import { lastPricesByVendor, listPurchaseVendors } from '@/lib/stock-vendor'

export const dynamic = 'force-dynamic'

// GET /api/stock/purchase-vendors            — 선매입 발주 매입처 목록(매입처 관리 목록)
// GET /api/stock/purchase-vendors?product_id= — 그 품목의 매입처별 마지막 매입가 { last: { vendor_id: { price, date } } }
export async function GET(req: NextRequest) {
  const me = await getCurrentUser()
  if (!me) return NextResponse.json({ error: '로그인이 필요합니다.' }, { status: 401 })
  const admin = createAdminClient()
  const pid = new URL(req.url).searchParams.get('product_id')
  if (pid) return NextResponse.json({ last: await lastPricesByVendor(admin, pid) })
  const r = await listPurchaseVendors(admin)
  if ('error' in r) return NextResponse.json({ error: r.error }, { status: 500 })
  return NextResponse.json({ vendors: r.data })
}
