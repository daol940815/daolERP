import { NextRequest, NextResponse } from 'next/server'
import { createAdminClient } from '@/lib/supabase-server'
import { getCurrentUser } from '@/lib/user-role'
import { can } from '@/lib/permissions'
import { loadOrderBriefMap, openPaymentRequestsOfOrders, searchOrders } from '@/lib/work-request-payment'
import { kindReady, MIGRATION_HINT_906 } from '@/lib/work-requests-server'

export const dynamic = 'force-dynamic'

// 결제 진행 요청용 주문 조회 (906, 2026-12-07) — API_OWNERS: /api/work-requests → my. 주문 금액이 실리므로 여기서 주문 조회 권한을 본다.
//  GET ?q=<검색어>        주문번호 · 은행 · 지점 · 고객명 검색(최근 30건, 취소 제외) + 금액 · 미결제 · 결제 상태
//  GET ?ids=<id,id>       주문 요약 (작성 화면에 미리 채울 주문 · 주문 상세에서 넘어올 때)
//  GET ?open=<id,id>      그 주문들에 이미 열려 있는 결제 진행 요청 (겹쳐 보내지 않게 · 주문 상세 표시)
const DENY = '주문 조회 권한이 필요합니다. 영업지원팀 홍창의 부장 또는 ERP 담당에게 요청해주세요.'

export async function GET(req: NextRequest) {
  const me = await getCurrentUser()
  if (!me) return NextResponse.json({ error: '로그인이 필요합니다.' }, { status: 401 })
  if (!can(me, 'orders', 'view')) return NextResponse.json({ error: DENY }, { status: 403 })
  const admin = createAdminClient()
  const sp = req.nextUrl.searchParams
  const list = (v: string | null) => (v ?? '').split(',').map(x => x.trim()).filter(Boolean).slice(0, 50)

  const open = sp.get('open')
  if (open !== null) return NextResponse.json({ requests: await openPaymentRequestsOfOrders(admin, list(open)), ready: await kindReady(admin) })

  if (!(await kindReady(admin))) return NextResponse.json({ error: MIGRATION_HINT_906, ready: false }, { status: 400 })
  const ids = sp.get('ids')
  if (ids !== null) {
    const want = list(ids)
    const map = await loadOrderBriefMap(admin, want)
    return NextResponse.json({ orders: want.map(id => map.get(id)).filter(Boolean) })
  }
  const q = (sp.get('q') ?? '').trim()
  if (q.length < 2) return NextResponse.json({ orders: [] })
  return NextResponse.json({ orders: await searchOrders(admin, q) })
}
