import { NextRequest, NextResponse } from 'next/server'
import { createAdminClient } from '@/lib/supabase-server'
import { getCurrentUser } from '@/lib/user-role'
import { can } from '@/lib/permissions'
import { executeVendorMerge, executeVendorUnmerge, listMergeHistory, previewVendorMerge, previewVendorUnmerge, searchMergeTargets } from '@/lib/vendor-merge'
import { applyRelabel, previewRelabelSnapshot } from '@/lib/vendor-merge-relabel'

export const dynamic = 'force-dynamic'

// 매출처 합치기 (2026-11-16, 시안 docs/mockups/매출처_합치기_시안.html) — 권한: 거래처 관리(customers)
// GET ?q=&exclude=        → 합칠 대상 검색
// GET ?from=&into=        → 미리보기(건수 · 경고 · 막는 이유 · 같은 이름 담당자)
// POST { from_id, into_id } → 전체 병합 실행 (from이 into로 흡수)
// 병합 취소 (119, 2026-11-18):
// GET ?history=<매출처 id>     → 이 매출처로 합쳐진 병합 목록
// GET ?undo_preview=<기록 id>  → 취소하면 돌아갈 건수 · 막는 이유
// POST { action: 'undo', snapshot_id } → 병합 취소 실행
// 주문 · 상담일지 표기 바꾸기 (124, 2026-12-22 — lib/vendor-merge-relabel.ts):
// POST { from_id, into_id }                 → 합치면서 흡수되는 쪽 건의 업체 · 지점 표기도 남는 쪽으로(2026-12-29부터 항상 — 전에는 선택 칸)
// GET ?relabel_preview=<기록 id>            → 이미 합친 병합에서 표기가 다른 건수
// POST { action: 'relabel', snapshot_id }   → 이미 합친 병합의 표기 맞추기
export async function GET(req: NextRequest) {
  const admin = createAdminClient()
  const sp = new URL(req.url).searchParams
  const history = sp.get('history')
  if (history !== null) return NextResponse.json({ history: /^[0-9a-f-]{36}$/i.test(history) ? await listMergeHistory(admin, history) : [] })
  const undo = sp.get('undo_preview')
  if (undo !== null) {
    const u = await previewVendorUnmerge(admin, undo)
    if ('error' in u) return NextResponse.json({ error: u.error }, { status: 400 })
    return NextResponse.json(u)
  }
  const rl = sp.get('relabel_preview')
  if (rl !== null) {
    const r = await previewRelabelSnapshot(admin, rl)
    if ('error' in r) return NextResponse.json({ error: r.error }, { status: 400 })
    return NextResponse.json(r)
  }
  const q = sp.get('q')
  if (q !== null) return NextResponse.json({ vendors: await searchMergeTargets(admin, q, sp.get('exclude') ?? '') })
  const r = await previewVendorMerge(admin, sp.get('from') ?? '', sp.get('into') ?? '')
  if ('error' in r) return NextResponse.json({ error: r.error }, { status: 400 })
  return NextResponse.json(r)
}

export async function POST(req: NextRequest) {
  const me = await getCurrentUser()
  if (!me) return NextResponse.json({ error: '로그인이 필요합니다.' }, { status: 401 })
  if (!can(me, 'customers', 'edit')) {
    return NextResponse.json({ error: '매출처 합치기는 거래처 관리 수정 권한이 필요합니다.' }, { status: 403 })
  }
  const body = await req.json().catch(() => ({})) as { from_id?: string; into_id?: string; action?: string; snapshot_id?: string; relabel?: boolean }
  const admin = createAdminClient()
  if (body.action === 'undo') {
    const u = await executeVendorUnmerge(admin, body.snapshot_id ?? '', `${me.employeeName ?? me.email ?? ''}(병합 취소)`, me.employeeId ?? null)
    if ('error' in u) return NextResponse.json({ error: u.error }, { status: 400 })
    return NextResponse.json(u)
  }
  if (body.action === 'relabel') {
    const r = await applyRelabel(admin, body.snapshot_id ?? '', { name: `${me.employeeName ?? me.email ?? ''}(매출처 합치기)`, employeeId: me.employeeId ?? null })
    if ('error' in r) return NextResponse.json({ error: r.error }, { status: 400 })
    return NextResponse.json(r)
  }
  const r = await executeVendorMerge(admin, body.from_id ?? '', body.into_id ?? '', `${me.employeeName ?? me.email ?? ''}(매출처 합치기)`,
    { relabel: body.relabel !== false, employeeId: me.employeeId ?? null })   // 2026-12-29: 항상 따라간다(끄려면 relabel: false 를 명시)
  if ('error' in r) return NextResponse.json({ error: r.error }, { status: 400 })
  return NextResponse.json(r)
}
