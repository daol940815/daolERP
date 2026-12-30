import { NextRequest, NextResponse } from 'next/server'
import { createAdminClient } from '@/lib/supabase-server'
import { getCurrentUser } from '@/lib/user-role'
import { can } from '@/lib/permissions'
import { applyPrepayUse, listPrepaySources, loadPrepayLedgerFor, releasePrepay } from '@/lib/prepay'
import { resolveReason } from '@/lib/payment-reasons'

export const dynamic = 'force-dynamic'

// 선결제 사용 / 해제 (514, 2026-11-05 사용자 확정) — 영업지원팀(주문 수정 권한) 처리
//   GET    → 사용할 수 있는 잔액 목록 — 이 주문의 매출처 + 같은 업체의 다른 매출처 중 잔액이 있는 곳(1317, 2026-12-08)
//   GET 응답의 personal = 이 주문 고객의 개인 선결제 잔액(1320 — 있을 때만). POST from_contact: true = 그 개인 잔액으로 사용
//   POST   { amount, memo?, from_vendor_id?, agree_note?, from_contact? }  → 원장 차감 + 수금 매칭(prepay). from_vendor_id = 다른 부서 잔액으로 사용(협의 내용 필수)
//   DELETE ?match_id=  { reason: { code, text } }  → 둘 다 삭제 (잔액 복원). 사유 필수(1307, 2026-11-18)
//   GET ?ledger=personal | <매출처 id>  → 그 잔액의 원장(사용 창 [원장 보기], 2026-12-30) — 이 주문의 사용 창 목록에 나올 수 있는 곳만
export async function GET(req: NextRequest, { params }: { params: { id: string } }) {
  const me = await getCurrentUser()
  if (!me) return NextResponse.json({ error: '로그인이 필요합니다.' }, { status: 401 })
  const ledger = new URL(req.url).searchParams.get('ledger')
  if (ledger) {
    const lr = await loadPrepayLedgerFor(createAdminClient(), params.id, ledger)
    if ('error' in lr) return NextResponse.json({ error: lr.error }, { status: 400 })
    return NextResponse.json(lr)
  }
  const r = await listPrepaySources(createAdminClient(), params.id)
  if ('error' in r) return NextResponse.json({ error: r.error }, { status: 400 })
  return NextResponse.json(r)
}

export async function POST(req: NextRequest, { params }: { params: { id: string } }) {
  const me = await getCurrentUser()
  if (!me) return NextResponse.json({ error: '로그인이 필요합니다.' }, { status: 401 })
  if (!can(me, 'orders', 'edit')) {
    return NextResponse.json({ error: '선결제 사용은 주문 · 발주 수정 권한이 필요합니다. 영업지원팀 홍창의 부장 또는 ERP 담당에게 요청해주세요.' }, { status: 403 })
  }
  const body = await req.json().catch(() => ({})) as { amount?: unknown; memo?: string | null; from_vendor_id?: string | null; agree_note?: string | null; from_contact?: boolean }
  const r = await applyPrepayUse(createAdminClient(), params.id, body.amount, body.memo ?? null,
    { employeeId: me.employeeId, employeeName: me.employeeName },
    { fromVendorId: typeof body.from_vendor_id === 'string' ? body.from_vendor_id : null, agreeNote: body.agree_note ?? null, fromContact: body.from_contact === true })
  if ('error' in r) return NextResponse.json({ error: r.error }, { status: 400 })
  return NextResponse.json(r)
}

export async function DELETE(req: NextRequest, { params }: { params: { id: string } }) {
  const me = await getCurrentUser()
  if (!me) return NextResponse.json({ error: '로그인이 필요합니다.' }, { status: 401 })
  if (!can(me, 'orders', 'edit')) {
    return NextResponse.json({ error: '선결제 사용 해제는 주문 · 발주 수정 권한이 필요합니다. 영업지원팀 홍창의 부장 또는 ERP 담당에게 요청해주세요.' }, { status: 403 })
  }
  const matchId = new URL(req.url).searchParams.get('match_id')
  if (!matchId) return NextResponse.json({ error: 'match_id가 필요합니다.' }, { status: 400 })
  const reason = resolveReason('release', ((await req.json().catch(() => ({}))) as { reason?: unknown }).reason)
  if ('error' in reason) return NextResponse.json({ error: reason.error }, { status: 400 })
  const r = await releasePrepay(createAdminClient(), params.id, matchId,
    { employeeId: me.employeeId, employeeName: me.employeeName }, reason)
  if ('error' in r) return NextResponse.json({ error: r.error }, { status: 400 })
  return NextResponse.json(r)
}
