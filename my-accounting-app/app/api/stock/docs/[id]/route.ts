import { NextRequest, NextResponse } from 'next/server'
import { createAdminClient } from '@/lib/supabase-server'
import { resolvePurchaseVendor } from '@/lib/stock-vendor'
import { getCurrentUser } from '@/lib/user-role'
import { can } from '@/lib/permissions'
import { cancelStockDoc, editStockDoc, loadStockDoc, validateStockDocInput } from '@/lib/stock-doc'

export const dynamic = 'force-dynamic'

// GET    /api/stock/docs/[id] — 선매입 문서 상세
// PATCH  /api/stock/docs/[id] — 수정 (발주서가 있어도 됨 — 바뀐 줄만 다시 등록, 발주서에 '주문 수정됨')
// DELETE /api/stock/docs/[id]?reason=&cancel_pos=1 — 취소 (고객 주문에서 쓴 재고가 없을 때, 살아 있는 발주서는 cancel_pos=1 이면 함께 취소)
export async function GET(_req: NextRequest, { params }: { params: { id: string } }) {
  const me = await getCurrentUser()
  if (!me) return NextResponse.json({ error: '로그인이 필요합니다.' }, { status: 401 })
  const r = await loadStockDoc(createAdminClient(), params.id)
  if ('error' in r) return NextResponse.json({ error: r.error }, { status: 404 })
  return NextResponse.json({ ...r, can_edit: can(me, 'orders', 'edit') })
}

export async function PATCH(req: NextRequest, { params }: { params: { id: string } }) {
  const me = await getCurrentUser()
  if (!me) return NextResponse.json({ error: '로그인이 필요합니다.' }, { status: 401 })
  // 매입처는 매입처 관리 목록에서 고른 것만(2026-12-08) — 품목 관리 매입처와 달라도 된다. 모든 줄에 그 매입처 별칭 이름을 적는다
  const body = (await req.json().catch(() => null)) as Record<string, unknown> | null
  const vid = String(body?.purchase_vendor_id ?? '')
  if (!vid) return NextResponse.json({ error: '매입처를 골라 주세요(매입처 관리 목록).' }, { status: 400 })
  const pv = await resolvePurchaseVendor(createAdminClient(), vid)
  if ('error' in pv) return NextResponse.json({ error: pv.error }, { status: 400 })
  if (Array.isArray(body?.items)) for (const it of body!.items as Record<string, unknown>[]) it.purchase_vendor_name = pv.alias_name
  const parsed = validateStockDocInput(body)
  if ('error' in parsed) return NextResponse.json({ error: parsed.error }, { status: 400 })
  const r = await editStockDoc(createAdminClient(), params.id, parsed.input, { employeeId: me.employeeId, employeeName: me.employeeName })
  if ('error' in r) return NextResponse.json({ error: r.error }, { status: r.status ?? 500 })
  return NextResponse.json({ ok: true, warning: r.warning })
}

export async function DELETE(req: NextRequest, { params }: { params: { id: string } }) {
  const me = await getCurrentUser()
  if (!me) return NextResponse.json({ error: '로그인이 필요합니다.' }, { status: 401 })
  const reason = (new URL(req.url).searchParams.get('reason') ?? '').trim().slice(0, 300)
  if (!reason) return NextResponse.json({ error: '취소 사유를 적어 주세요.' }, { status: 400 })
  const cancelPos = new URL(req.url).searchParams.get('cancel_pos') === '1'
  const err = await cancelStockDoc(createAdminClient(), params.id, reason, { employeeId: me.employeeId, employeeName: me.employeeName }, { cancelPos })
  return err ? NextResponse.json({ error: err }, { status: 409 }) : NextResponse.json({ ok: true })
}
