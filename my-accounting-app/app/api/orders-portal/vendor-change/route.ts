import { NextRequest, NextResponse } from 'next/server'
import { createAdminClient } from '@/lib/supabase-server'
import { getCurrentUser } from '@/lib/user-role'
import { can } from '@/lib/permissions'
import { applyBranchRename, applyContactMove, bankBranchCheck, changeAssignmentTitle, previewBranchRename, previewContactMove } from '@/lib/vendor-change'

export const dynamic = 'force-dynamic'

// 매출처 등록 · 변경 창 2차 (2026-12-18, 개편 4단계 — lib/vendor-change.ts). 상담일지 · 주문서의 창이 부른다.
// GET  ?bank_check=1&group=&branch=        은행 점포 대조(경고용 — 막지 않는다)
// GET  ?rename=<매출처>&branch=<새 지점명>   지점 이름 변경 미리보기
// GET  ?move=<담당자>&to=<매출처>            담당자 이동 미리보기(지금 소속 · 끝나는 소속)
// POST { action: rename_branch | move_contact | change_title, ... }
//   변경 조작은 다른 직원의 화면에도 영향을 주므로 거래처 관리 수정 권한자만 — 권한이 없으면 화면이 "변경 요청"(업무 요청)으로 바뀐다.
const NO_EDIT = '담당자 이동 · 지점 이름 변경 · 직함 변경은 거래처 관리 수정 권한이 필요합니다. 영업지원팀 홍창의 부장 또는 ERP 담당에게 요청해 주세요.'

export async function GET(req: NextRequest) {
  const me = await getCurrentUser()
  if (!me) return NextResponse.json({ error: '로그인이 필요합니다.' }, { status: 401 })
  const sp = new URL(req.url).searchParams
  const admin = createAdminClient()
  const noStore = { headers: { 'Cache-Control': 'no-store' } }
  if (sp.get('bank_check')) return NextResponse.json(await bankBranchCheck(admin, sp.get('group') ?? '', sp.get('branch') ?? ''), noStore)
  const rename = sp.get('rename')
  if (rename) {
    const pv = await previewBranchRename(admin, rename, sp.get('branch') ?? '')
    if ('error' in pv) return NextResponse.json({ error: pv.error }, { status: 400 })
    return NextResponse.json({ preview: pv }, noStore)
  }
  const move = sp.get('move'), to = sp.get('to')
  if (move && to) {
    const pv = await previewContactMove(admin, move, to)
    if ('error' in pv) return NextResponse.json({ error: pv.error }, { status: 400 })
    return NextResponse.json({ preview: pv }, noStore)
  }
  return NextResponse.json({ error: '알 수 없는 요청입니다.' }, { status: 400 })
}

export async function POST(req: NextRequest) {
  const me = await getCurrentUser()
  if (!me) return NextResponse.json({ error: '로그인이 필요합니다.' }, { status: 401 })
  if (!can(me, 'customers', 'edit')) return NextResponse.json({ error: NO_EDIT }, { status: 403 })
  const body = await req.json().catch(() => ({})) as {
    action?: string; vendor_id?: string; branch?: string; reason?: string
    contact_id?: string; to_vendor_id?: string; mode?: string; title?: string; staff_employee_id?: string
  }
  const admin = createAdminClient()
  const actor = { id: me.employeeId ?? null, name: me.employeeName ?? null }
  let r: { error: string } | Record<string, unknown>
  switch (body.action) {
    case 'rename_branch':
      if (!body.vendor_id) return NextResponse.json({ error: '지점이 필요합니다.' }, { status: 400 })
      r = await applyBranchRename(admin, body.vendor_id, body.branch ?? '', body.reason ?? '', actor); break
    case 'move_contact':
      if (!body.contact_id || !body.to_vendor_id) return NextResponse.json({ error: '담당자와 옮긴 곳이 필요합니다.' }, { status: 400 })
      if (body.mode !== 'move' && body.mode !== 'add') return NextResponse.json({ error: '옮김인지 겸임인지 골라 주세요.' }, { status: 400 })
      r = await applyContactMove(admin, { contactId: body.contact_id, toVendorId: body.to_vendor_id, mode: body.mode, title: body.title ?? null, staffEmployeeId: body.staff_employee_id ?? null }, actor); break
    case 'change_title':
      if (!body.vendor_id || !body.contact_id) return NextResponse.json({ error: '지점과 담당자가 필요합니다.' }, { status: 400 })
      r = await changeAssignmentTitle(admin, body.vendor_id, body.contact_id, body.title ?? '', actor); break
    default:
      return NextResponse.json({ error: '알 수 없는 조작입니다.' }, { status: 400 })
  }
  if ('error' in r) return NextResponse.json({ error: r.error }, { status: 400 })
  return NextResponse.json(r)
}
