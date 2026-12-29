import { NextRequest, NextResponse } from 'next/server'
import { createAdminClient } from '@/lib/supabase-server'
import { getCurrentUser } from '@/lib/user-role'
import { prepayBalanceOf } from '@/lib/prepay'
import { contactPrepayBalance, hasPrepayContact } from '@/lib/prepay-owner'

export const dynamic = 'force-dynamic'

// 주문처 선결제 잔액 (주문서 안내용, 2026-11-05) — GET ?vendor_id=[&contact_id=]
//   owner_ready = 고객 개인 선결제(1320)를 쓸 수 있는 환경인가 — 주문서가 "누구 선결제인가요?" 칸을 보여 줄지 정한다
//   personal_balance = 그 고객의 개인 선결제 잔액(contact_id 를 줬을 때)
export async function GET(req: NextRequest) {
  const me = await getCurrentUser()
  if (!me) return NextResponse.json({ error: '로그인이 필요합니다.' }, { status: 401 })
  const sp = new URL(req.url).searchParams
  const vendorId = sp.get('vendor_id'), contactId = sp.get('contact_id')
  const admin = createAdminClient()
  const [bal, ready, personal] = await Promise.all([
    vendorId ? prepayBalanceOf(admin, vendorId) : Promise.resolve({ vendor_id: null, balance: 0, deposit: 0, deduction: 0 }),
    hasPrepayContact(admin),
    contactPrepayBalance(admin, contactId),
  ])
  return NextResponse.json({ ...bal, owner_ready: ready, personal_balance: personal?.balance ?? 0 })
}
