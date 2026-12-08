import { NextRequest, NextResponse } from 'next/server'
import { createAdminClient } from '@/lib/supabase-server'
import { getCurrentUser } from '@/lib/user-role'
import { can } from '@/lib/permissions'
import { confirmViaInvoice } from '@/lib/payment-invoice-prior'

export const dynamic = 'force-dynamic'

// 계산서 합계와 같은 입금으로 확정 (1316, 2026-12-08) — 그 입금을 계산서에 붙인다(주문에는 연결 금액만 수금으로 넘어간다)
//   POST { transaction_id, invoice_id }
const DENY = '결제 확인은 수금 · 정산 작업 수정 권한이 필요합니다. 경영지원팀 오철준 대리 또는 ERP 담당에게 요청해주세요.'

export async function POST(req: NextRequest, { params }: { params: { id: string } }) {
  const me = await getCurrentUser()
  if (!me) return NextResponse.json({ error: '로그인이 필요합니다.' }, { status: 401 })
  if (!can(me, 'collections', 'edit')) return NextResponse.json({ error: DENY }, { status: 403 })
  const b = await req.json().catch(() => ({})) as { transaction_id?: string; invoice_id?: string }
  if (!b.transaction_id || !b.invoice_id) return NextResponse.json({ error: '입금과 계산서가 필요합니다.' }, { status: 400 })
  const r = await confirmViaInvoice(createAdminClient(), params.id, b.transaction_id, b.invoice_id, { employeeId: me.employeeId, employeeName: me.employeeName })
  if ('error' in r) return NextResponse.json({ error: r.error }, { status: 400 })
  return NextResponse.json(r)
}
