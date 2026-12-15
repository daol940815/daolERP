import { NextRequest, NextResponse } from 'next/server'
import { createAdminClient } from '@/lib/supabase-server'
import { getCurrentUser } from '@/lib/user-role'
import { can } from '@/lib/permissions'
import { confirmCardBulk } from '@/lib/payment-records'
import { syncInvoicesForOrders } from '@/lib/link-sync'

export const dynamic = 'force-dynamic'
export const maxDuration = 300

// 카드 일괄 확정 (2026-12-10 사용자 승인 — 1단계: 카드만) — 수금 · 정산 작업 수정 권한자
//   POST { units: [{ record_ids: string[], source_id: 카드 매출 승인 id }] }
//   묶음(같은 카드 매출에 붙는 기록들)마다 독립으로 확정하고 묶음별 결과를 돌려준다. 묶음 안은 전부 되거나 전부 안 된다.
//   분개 영향 없음 — 카드 매출 분개는 업로드 때 이미 있다. 수금 매칭만 생긴다.
const DENY = '결제 확인은 수금 · 정산 작업 수정 권한이 필요합니다. 경영지원팀 오철준 대리 또는 ERP 담당에게 요청해주세요.'

export async function POST(req: NextRequest) {
  const me = await getCurrentUser()
  if (!me) return NextResponse.json({ error: '로그인이 필요합니다.' }, { status: 401 })
  if (!can(me, 'collections', 'edit')) return NextResponse.json({ error: DENY }, { status: 403 })
  const body = await req.json().catch(() => ({})) as { units?: unknown }
  const admin = createAdminClient()
  const r = await confirmCardBulk(admin, body.units, { employeeId: me.employeeId, employeeName: me.employeeName })
  if ('error' in r) return NextResponse.json({ error: r.error }, { status: 400 })
  if (r.confirmed.length) {
    // 확정으로 주문 수금이 바뀌면, 그 주문에 연결된 계산서도 맞춘다 (1302)
    const orderIds: string[] = []
    for (let i = 0; i < r.confirmed.length; i += 150) {
      const { data } = await admin.from('order_payment_record_orders').select('order_id').in('record_id', r.confirmed.slice(i, i + 150))
      orderIds.push(...(data ?? []).map(x => x.order_id as string))
    }
    await syncInvoicesForOrders(admin, Array.from(new Set(orderIds)))
  }
  return NextResponse.json(r)
}
