import { NextRequest, NextResponse } from 'next/server'
import { createAdminClient } from '@/lib/supabase-server'
import { getCurrentUser } from '@/lib/user-role'
import { can } from '@/lib/permissions'
import { confirmRecordGroup, type ExcessChoice } from '@/lib/payment-records'
import { syncInvoicesForOrders } from '@/lib/link-sync'

export const dynamic = 'force-dynamic'

// 같은 승인번호 결제 기록 함께 확정 (2026-12-08 사용자 결정) — 수금 · 정산 작업 수정 권한자
//   POST { record_ids: string[], source_id: 카드 매출 승인 id, excess?: { kind: 'prior', reason, memo } | { kind: 'other' } }
//   전부 되거나 전부 안 된다. 남는 카드 금액이 있으면 excess 가 필요하다(묶음 전체에 대해 한 번).
const DENY = '결제 확인은 수금 · 정산 작업 수정 권한이 필요합니다. 경영지원팀 오철준 대리 또는 ERP 담당에게 요청해주세요.'

export async function POST(req: NextRequest) {
  const me = await getCurrentUser()
  if (!me) return NextResponse.json({ error: '로그인이 필요합니다.' }, { status: 401 })
  if (!can(me, 'collections', 'edit')) return NextResponse.json({ error: DENY }, { status: 403 })
  const body = await req.json().catch(() => ({})) as { record_ids?: unknown; source_id?: string; excess?: ExcessChoice | null }
  if (!body.source_id) return NextResponse.json({ error: '대조할 카드 매출이 없습니다.' }, { status: 400 })
  const ex = body.excess && (body.excess.kind === 'prior' || body.excess.kind === 'other') ? body.excess : null
  const admin = createAdminClient()
  const r = await confirmRecordGroup(admin, body.record_ids, body.source_id, { employeeId: me.employeeId, employeeName: me.employeeName }, ex)
  if ('error' in r) return NextResponse.json({ error: r.error }, { status: 400 })
  // 확정으로 주문 수금이 바뀌면, 그 주문에 연결된 계산서의 입금도 맞춘다 (1302)
  const { data } = await admin.from('order_payment_record_orders').select('order_id').in('record_id', r.confirmed)
  await syncInvoicesForOrders(admin, Array.from(new Set((data ?? []).map(x => x.order_id as string))))
  return NextResponse.json(r)
}
