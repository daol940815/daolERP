import { NextRequest, NextResponse } from 'next/server'
import { createAdminClient } from '@/lib/supabase-server'
import { getCurrentUser } from '@/lib/user-role'
import { can } from '@/lib/permissions'
import { addOtherName, applyLabelMove, deleteLabel, loadUnlinkedLabels, loadVendorNames, previewLabelMove, removeOtherName } from '@/lib/vendor-names'

export const dynamic = 'force-dynamic'
export const maxDuration = 60

// 매출처 상세 › 이름 · 연결 (2026-12-17 — 개편 2단계, lib/vendor-names.ts)
// GET  ?vendor_id=                 그 매출처의 옛 이름 · 다른 이름 / 주문 표기 / 변경 이력
// GET  ?move=<표기 id>&to=<매출처>   옮기기 미리보기(넘어가는 주문 · 선결제 잔액 · 막는 사유)
// GET  ?unlinked=1                  어느 매출처에도 안 붙은 표기(주문 · 원장이 달린 것만)
// POST { action: add_name | remove_name | move_label | delete_label, ... }   거래처 관리 수정 권한(미들웨어 + 여기서 한 번 더)
const NO_EDIT = '이 조작은 거래처 관리 수정 권한이 필요합니다. 영업지원팀 홍창의 부장 또는 ERP 담당에게 요청해 주세요.'

export async function GET(req: NextRequest) {
  const me = await getCurrentUser()
  if (!me) return NextResponse.json({ error: '로그인이 필요합니다.' }, { status: 401 })
  const sp = new URL(req.url).searchParams
  const admin = createAdminClient()
  const canEdit = can(me, 'customers', 'edit')
  const noStore = { headers: { 'Cache-Control': 'no-store' } }

  if (sp.get('unlinked')) {
    return NextResponse.json({ labels: await loadUnlinkedLabels(admin), can_edit: canEdit }, noStore)
  }
  const move = sp.get('move'), to = sp.get('to')
  if (move) {
    if (!to) return NextResponse.json({ error: '옮길 매출처를 골라 주세요.' }, { status: 400 })
    const pv = await previewLabelMove(admin, move, to)
    if ('error' in pv) return NextResponse.json({ error: pv.error }, { status: 400 })
    return NextResponse.json({ preview: pv, can_edit: canEdit }, noStore)
  }
  const vendorId = sp.get('vendor_id')
  if (!vendorId) return NextResponse.json({ error: 'vendor_id가 필요합니다.' }, { status: 400 })
  const view = await loadVendorNames(admin, vendorId)
  if ('error' in view) return NextResponse.json({ error: view.error }, { status: 400 })
  return NextResponse.json({ ...view, can_edit: canEdit }, noStore)
}

export async function POST(req: NextRequest) {
  const me = await getCurrentUser()
  if (!me) return NextResponse.json({ error: '로그인이 필요합니다.' }, { status: 401 })
  if (!can(me, 'customers', 'edit')) return NextResponse.json({ error: NO_EDIT }, { status: 403 })
  const body = await req.json().catch(() => ({})) as {
    action?: string; vendor_id?: string; name?: string; alias_id?: string; to_vendor_id?: string; reason?: string
  }
  const admin = createAdminClient()
  const actor = { id: me.employeeId ?? null, name: me.employeeName ?? null }
  let r: { error: string } | Record<string, unknown>
  switch (body.action) {
    case 'add_name':
      if (!body.vendor_id) return NextResponse.json({ error: 'vendor_id가 필요합니다.' }, { status: 400 })
      r = await addOtherName(admin, body.vendor_id, body.name ?? '', actor); break
    case 'remove_name':
      if (!body.vendor_id || !body.name) return NextResponse.json({ error: '매출처와 이름이 필요합니다.' }, { status: 400 })
      r = await removeOtherName(admin, body.vendor_id, body.name, actor); break
    case 'move_label':
      if (!body.alias_id || !body.to_vendor_id) return NextResponse.json({ error: '표기와 옮길 매출처가 필요합니다.' }, { status: 400 })
      r = await applyLabelMove(admin, body.alias_id, body.to_vendor_id, body.reason ?? '', actor); break
    case 'delete_label':
      if (!body.alias_id) return NextResponse.json({ error: '표기가 필요합니다.' }, { status: 400 })
      r = await deleteLabel(admin, body.alias_id, actor); break
    default:
      return NextResponse.json({ error: '알 수 없는 조작입니다.' }, { status: 400 })
  }
  if ('error' in r) return NextResponse.json({ error: r.error }, { status: 400 })
  return NextResponse.json(r)
}
