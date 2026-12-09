import { NextResponse } from 'next/server'
import { createAdminClient } from '@/lib/supabase-server'
import { getCurrentUser } from '@/lib/user-role'
import { loadRecordLogsOfOrder } from '@/lib/payment-record-logs'

export const dynamic = 'force-dynamic'

// 결제 기록 이력 — 주문 상세 (2026-11-30). 조회 권한은 미들웨어(주문 · 발주 조회)
export async function GET(_req: Request, { params }: { params: { id: string } }) {
  if (!(await getCurrentUser())) return NextResponse.json({ error: '로그인이 필요합니다.' }, { status: 401 })
  return NextResponse.json(await loadRecordLogsOfOrder(createAdminClient(), params.id))
}
