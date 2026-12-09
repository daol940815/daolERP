import { NextRequest, NextResponse } from 'next/server'
import { createAdminClient } from '@/lib/supabase-server'
import { getCurrentUser } from '@/lib/user-role'
import { loadOrderRequestList, type ReqTab } from '@/lib/order-request-list'

export const dynamic = 'force-dynamic'

// 주문 진행 요청 목록 (2026-12-02) — 화면 /orders/requests
// GET ?tab=inbox(내가 받은, 기본)|outbox(내가 보낸) → { rows, counts: { inbox, outbox } }
//   counts = 탭 이름 옆 숫자(받은 = 진행 대기, 보낸 = 처리 불가로 되돌아온 것 — 내가 할 일)
export async function GET(req: NextRequest) {
  const me = await getCurrentUser()
  if (!me) return NextResponse.json({ error: '로그인이 필요합니다.' }, { status: 401 })
  if (!me.employeeId) return NextResponse.json({ rows: [], counts: { inbox: 0, outbox: 0 } })
  const tab: ReqTab = new URL(req.url).searchParams.get('tab') === 'outbox' ? 'outbox' : 'inbox'
  const admin = createAdminClient()
  try {
    const other: ReqTab = tab === 'inbox' ? 'outbox' : 'inbox'
    const [rows, otherRows] = await Promise.all([
      loadOrderRequestList(admin, me.employeeId, tab),
      loadOrderRequestList(admin, me.employeeId, other),
    ])
    const todo = (t: ReqTab, rs: typeof rows) => rs.filter(r => r.group === (t === 'inbox' ? 'requested' : 'unable')).length
    const counts = { [tab]: todo(tab, rows), [other]: todo(other, otherRows) } as { inbox: number; outbox: number }
    return NextResponse.json({ rows, counts })
  } catch (e) {
    const msg = e instanceof Error ? e.message : '조회 실패'
    const missing = /order_assignee_id|order_requested_by|relationship|does not exist/i.test(msg)
    return NextResponse.json({ error: missing ? '주문 진행 요청(705) 마이그레이션이 적용되지 않았습니다.' : msg }, { status: 500 })
  }
}
