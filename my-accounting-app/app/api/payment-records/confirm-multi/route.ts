import { NextRequest, NextResponse } from 'next/server'
import { createAdminClient } from '@/lib/supabase-server'
import { getCurrentUser } from '@/lib/user-role'
import { can } from '@/lib/permissions'
import { confirmRecordBankGroup } from '@/lib/payment-records'
import { syncInvoicesForOrders } from '@/lib/link-sync'

export const dynamic = 'force-dynamic'

// 여러 주문 합계 입금 함께 확정 (2026-12-08 사용자 결정) — 수금 · 정산 작업 수정 권한자
//   POST { record_ids: string[], source_id: 통장 입금 id }   기록 합계 = 입금에 남은 금액일 때만. 전부 되거나 전부 안 된다.
//   2026-12-08 확장: source_ids(입금 여러 건) · allow_left(입금 합계가 더 클 때 남는 금액을 마지막 입금에 남김) — 기록 1건 ↔ 입금 여러 건, 여러 건 ↔ 여러 건
const DENY = '결제 확인은 수금 · 정산 작업 수정 권한이 필요합니다. 경영지원팀 오철준 대리 또는 ERP 담당에게 요청해주세요.'

export async function POST(req: NextRequest) {
  const me = await getCurrentUser()
  if (!me) return NextResponse.json({ error: '로그인이 필요합니다.' }, { status: 401 })
  if (!can(me, 'collections', 'edit')) return NextResponse.json({ error: DENY }, { status: 403 })
  const body = await req.json().catch(() => ({})) as { record_ids?: unknown; source_id?: string; source_ids?: string[]; allow_left?: boolean }
  const txIds = Array.isArray(body.source_ids) && body.source_ids.length ? body.source_ids : body.source_id ? [body.source_id] : []
  if (!txIds.length) return NextResponse.json({ error: '대조할 통장 입금이 없습니다.' }, { status: 400 })
  const admin = createAdminClient()
  const r = await confirmRecordBankGroup(admin, body.record_ids, txIds, { employeeId: me.employeeId, employeeName: me.employeeName }, { allowLeft: body.allow_left === true })
  if ('error' in r) return NextResponse.json({ error: r.error }, { status: 400 })
  // 확정으로 주문 수금이 바뀌면, 그 주문에 연결된 계산서의 입금도 맞춘다 (1302)
  const { data } = await admin.from('order_payment_record_orders').select('order_id').in('record_id', r.confirmed)
  await syncInvoicesForOrders(admin, Array.from(new Set((data ?? []).map(x => x.order_id as string))))
  const { loadInvoiceRest } = await import('@/lib/journal/bank-invoice-confirm')
  return NextResponse.json({ ...r, need_rest: await loadInvoiceRest(admin, txIds) })
}
