import { NextRequest, NextResponse } from 'next/server'
import { createAdminClient } from '@/lib/supabase-server'
import { getCurrentUser } from '@/lib/user-role'
import { can } from '@/lib/permissions'
import { markInvoiceExcess } from '@/lib/payment-invoice-prior'

export const dynamic = 'force-dynamic'

// 계산서의 남는 금액을 "신규 ERP 이전 주문분"으로 표시 (1316, 2026-12-08) — 수금 · 정산 작업 수정 권한자
//   POST { invoice_id, reason: { code, text }, memo }   계산서를 이 기록의 주문에 연결한 뒤에 부른다
const DENY = '결제 확인은 수금 · 정산 작업 수정 권한이 필요합니다. 경영지원팀 오철준 대리 또는 ERP 담당에게 요청해주세요.'

export async function POST(req: NextRequest, { params }: { params: { id: string } }) {
  const me = await getCurrentUser()
  if (!me) return NextResponse.json({ error: '로그인이 필요합니다.' }, { status: 401 })
  if (!can(me, 'collections', 'edit')) return NextResponse.json({ error: DENY }, { status: 403 })
  const b = await req.json().catch(() => ({})) as { invoice_id?: string; reason?: unknown; memo?: string }
  if (!b.invoice_id) return NextResponse.json({ error: '계산서가 없습니다.' }, { status: 400 })
  const r = await markInvoiceExcess(createAdminClient(), params.id, b.invoice_id, b.reason, b.memo, { employeeId: me.employeeId, employeeName: me.employeeName })
  if ('error' in r) return NextResponse.json({ error: r.error }, { status: 400 })
  return NextResponse.json(r)
}
