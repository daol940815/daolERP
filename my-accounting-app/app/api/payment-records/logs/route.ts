import { NextRequest, NextResponse } from 'next/server'
import { createAdminClient } from '@/lib/supabase-server'
import { getCurrentUser } from '@/lib/user-role'
import { loadRecordLogsOfOrder } from '@/lib/payment-record-logs'

export const dynamic = 'force-dynamic'

// 결제 기록 이력 — 결제 확인 › 전체 현황 펼침 (2026-11-30). 조회 권한은 미들웨어(수금 · 정산 조회)
export async function GET(req: NextRequest) {
  if (!(await getCurrentUser())) return NextResponse.json({ error: '로그인이 필요합니다.' }, { status: 401 })
  const orderId = new URL(req.url).searchParams.get('order_id')
  if (!orderId) return NextResponse.json({ error: 'order_id가 필요합니다.' }, { status: 400 })
  return NextResponse.json(await loadRecordLogsOfOrder(createAdminClient(), orderId))
}
