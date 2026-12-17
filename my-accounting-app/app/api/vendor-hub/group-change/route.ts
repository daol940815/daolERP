import { NextRequest, NextResponse } from 'next/server'
import { createAdminClient } from '@/lib/supabase-server'
import { getCurrentUser } from '@/lib/user-role'
import { can } from '@/lib/permissions'
import { applyGroupChange, previewGroupChange } from '@/lib/vendor-group-change'
import { loadGroups } from '@/lib/vendor-group-mismatch'

export const dynamic = 'force-dynamic'

// 매출처 소속 업체 변경 (2026-12-17 — 시안 docs/mockups/매출처_소속업체_재발방지_시안.html 3번 탭)
// GET  ?vendor_id=&to=&name=&children=1   미리보기(children=1 이면 하위 조직도 함께)(바뀌는 것 · 막는 사유) + 업체 목록
// POST { vendor_id, to_group_id, reason, remove_names?, new_name? }   변경 — 거래처 관리 수정 권한(미들웨어) · 사유 필수
export async function GET(req: NextRequest) {
  const me = await getCurrentUser()
  if (!me) return NextResponse.json({ error: '로그인이 필요합니다.' }, { status: 401 })
  const sp = new URL(req.url).searchParams
  const vendorId = sp.get('vendor_id')
  if (!vendorId) return NextResponse.json({ error: 'vendor_id가 필요합니다.' }, { status: 400 })
  const admin = createAdminClient()
  const [pv, groups] = await Promise.all([
    previewGroupChange(admin, vendorId, sp.get('to') || null, sp.get('name'), { withChildren: sp.get('children') === '1' }),
    loadGroups(admin),
  ])
  if ('error' in pv) return NextResponse.json({ error: pv.error }, { status: 400 })
  return NextResponse.json({
    preview: pv, can_edit: can(me, 'customers', 'edit'),
    groups: groups.sort((a, b) => a.name.localeCompare(b.name, 'ko')),
  }, { headers: { 'Cache-Control': 'no-store' } })
}

export async function POST(req: NextRequest) {
  const me = await getCurrentUser()
  if (!me) return NextResponse.json({ error: '로그인이 필요합니다.' }, { status: 401 })
  if (!can(me, 'customers', 'edit')) {
    return NextResponse.json({ error: '소속 업체 변경은 거래처 관리 수정 권한이 필요합니다. 영업지원팀 홍창의 부장 또는 ERP 담당에게 요청해 주세요.' }, { status: 403 })
  }
  const body = await req.json().catch(() => ({})) as { vendor_id?: string; to_group_id?: string; reason?: string; remove_names?: string[]; new_name?: string; with_children?: boolean }
  if (!body.vendor_id || !body.to_group_id) return NextResponse.json({ error: '매출처와 바꿀 업체가 필요합니다.' }, { status: 400 })
  const r = await applyGroupChange(createAdminClient(), body.vendor_id, body.to_group_id,
    { reason: body.reason ?? '', removeNames: Array.isArray(body.remove_names) ? body.remove_names : null, newName: body.new_name ?? null, withChildren: !!body.with_children },
    { id: me.employeeId ?? null, name: me.employeeName ?? null })
  if ('error' in r) return NextResponse.json({ error: r.error }, { status: 400 })
  return NextResponse.json(r)
}
