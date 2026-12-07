import { NextRequest, NextResponse } from 'next/server'
import { createAdminClient } from '@/lib/supabase-server'
import { getCurrentUser } from '@/lib/user-role'
import { can } from '@/lib/permissions'
import { cancelStockDoc, editStockDoc, loadStockDoc, validateStockDocInput } from '@/lib/stock-doc'

export const dynamic = 'force-dynamic'

// GET    /api/stock/docs/[id] — 선매입 문서 상세
// PATCH  /api/stock/docs/[id] — 수정 (발주서 만들기 전에만)
// DELETE /api/stock/docs/[id]?reason= — 취소 (발주서 취소 · 고객 주문에서 쓴 재고 정리 후)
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
  const parsed = validateStockDocInput(await req.json().catch(() => null))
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
  const err = await cancelStockDoc(createAdminClient(), params.id, reason, { employeeId: me.employeeId, employeeName: me.employeeName })
  return err ? NextResponse.json({ error: err }, { status: 409 }) : NextResponse.json({ ok: true })
}
