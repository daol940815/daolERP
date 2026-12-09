import { NextRequest, NextResponse } from 'next/server'
import { createAdminClient } from '@/lib/supabase-server'
import { getCurrentUser } from '@/lib/user-role'
import { can } from '@/lib/permissions'
import { attachRecordDeposit, syncRecordsForOrders } from '@/lib/payment-records'
import { syncInvoicesForOrders } from '@/lib/link-sync'
import { loadInvoiceRest } from '@/lib/journal/bank-invoice-confirm'

export const dynamic = 'force-dynamic'

// 일부 입금으로 붙이기 (2026-12-08 사용자 승인) — 수금 · 정산 작업 수정 권한자
//   POST { source_id: 통장 입금 id }
//   입금에 남은 금액만큼(기록의 남은 금액까지) 기록의 주문에 직접 수금으로 붙인다. 기록은 매칭 대기에 남고,
//   붙인 합계가 기록 금액과 같아지면 기록이 자동 확정된다(confirmed = true). 주문에 계산서가 연결돼 있으면 계산서 입금으로도 넘어간다(1302).
const DENY = '결제 확인은 수금 · 정산 작업 수정 권한이 필요합니다. 경영지원팀 오철준 대리 또는 ERP 담당에게 요청해주세요.'

export async function POST(req: NextRequest, { params }: { params: { id: string } }) {
  const me = await getCurrentUser()
  if (!me) return NextResponse.json({ error: '로그인이 필요합니다.' }, { status: 401 })
  if (!can(me, 'collections', 'edit')) return NextResponse.json({ error: DENY }, { status: 403 })
  const body = await req.json().catch(() => ({})) as { source_id?: string }
  if (!body.source_id) return NextResponse.json({ error: '붙일 통장 입금이 없습니다.' }, { status: 400 })
  const admin = createAdminClient()
  const editor = { employeeId: me.employeeId, employeeName: me.employeeName }
  const r = await attachRecordDeposit(admin, params.id, body.source_id, editor)
  if ('error' in r) return NextResponse.json({ error: r.error }, { status: 400 })
  const sync = await syncRecordsForOrders(admin, r.order_ids, editor, '결제 확인 — 일부 입금')
  await syncInvoicesForOrders(admin, r.order_ids)
  const { data: after } = await admin.from('order_payment_records').select('confirmed_at').eq('id', params.id).maybeSingle()
  return NextResponse.json({ ok: true, attached: r.attached, rest: r.rest, confirmed: !!after?.confirmed_at, records_confirmed: sync.confirmed, need_rest: await loadInvoiceRest(admin, [body.source_id]) })
}
