import { NextRequest, NextResponse } from 'next/server'
import { createAdminClient } from '@/lib/supabase-server'
import { getCurrentUser } from '@/lib/user-role'
import { can } from '@/lib/permissions'
import { resolveReason } from '@/lib/payment-reasons'
import { prepayBalanceOf } from '@/lib/prepay'
import { createLegacyDeduction, deleteLegacyDeduction, LEGACY_BEFORE } from '@/lib/prepay-legacy'

export const dynamic = 'force-dynamic'

// 선결제 — 기존 ERP 주문 미수 차감 (1314, 2026-12-04) — 매출처 상세 › 선결제 내역. 권한: 수금 · 정산 작업(미들웨어 — GET 조회, 그 외 수정)
//   GET    ?vendor_id=                                             → { can_edit, balance, before }
//   POST   { vendor_id, order_date, order_no?, amount, memo, force? } → 차감 줄 기록(잔액 초과 · 2026-11-01 이후 주문일 거부, 같은 주문번호는 409 로 한 번 묻는다)
//   DELETE { id, reason }                                          → 삭제(사유 필수, 이력)
const DENY = '기존 ERP 미수 차감은 수금 · 정산 작업 수정 권한이 필요합니다. 경영지원팀 오철준 대리 또는 ERP 담당에게 요청해주세요.'

export async function GET(req: NextRequest) {
  const me = await getCurrentUser()
  if (!me) return NextResponse.json({ error: '로그인이 필요합니다.' }, { status: 401 })
  const vendorId = new URL(req.url).searchParams.get('vendor_id')
  const bal = vendorId ? await prepayBalanceOf(createAdminClient(), vendorId) : null
  return NextResponse.json({ can_edit: can(me, 'collections', 'edit'), balance: bal?.balance ?? 0, before: LEGACY_BEFORE })
}

async function guard() {
  const me = await getCurrentUser()
  if (!me) return { res: NextResponse.json({ error: '로그인이 필요합니다.' }, { status: 401 }) }
  if (!can(me, 'collections', 'edit')) return { res: NextResponse.json({ error: DENY }, { status: 403 }) }
  return { editor: { employeeId: me.employeeId, employeeName: me.employeeName } }
}

export async function POST(req: NextRequest) {
  const g = await guard(); if ('res' in g) return g.res
  const b = await req.json().catch(() => ({})) as Record<string, unknown>
  const vendorId = typeof b.vendor_id === 'string' ? b.vendor_id : ''
  if (!vendorId) return NextResponse.json({ error: '매출처가 없습니다.' }, { status: 400 })
  const r = await createLegacyDeduction(createAdminClient(), vendorId, b, g.editor)
  if ('duplicate' in r) return NextResponse.json({ duplicate: r.duplicate }, { status: 409 })
  if ('error' in r) return NextResponse.json({ error: r.error }, { status: 400 })
  return NextResponse.json(r)
}

export async function DELETE(req: NextRequest) {
  const g = await guard(); if ('res' in g) return g.res
  const b = await req.json().catch(() => ({})) as { id?: string; reason?: unknown }
  const reason = resolveReason('prepay_legacy_delete', b.reason)
  if ('error' in reason) return NextResponse.json({ error: reason.error }, { status: 400 })
  if (!b.id) return NextResponse.json({ error: '삭제할 줄이 없습니다.' }, { status: 400 })
  const r = await deleteLegacyDeduction(createAdminClient(), b.id, reason, g.editor)
  if ('error' in r) return NextResponse.json({ error: r.error }, { status: 400 })
  return NextResponse.json(r)
}
