import { NextRequest, NextResponse } from 'next/server'
import { foreignGroupOf, loadGroups, vendorGroupMismatch } from '@/lib/vendor-group-mismatch'
import { createAdminClient } from '@/lib/supabase-server'
import { buildHubDetail } from '@/lib/vendor-hub'
import { getCurrentUser } from '@/lib/user-role'
import { can } from '@/lib/permissions'
import { buildBillingDetail } from '@/lib/billing'
import { loadIndividualDetail } from '@/lib/individual-customer'
import { findSameNameVendors } from '@/lib/vendor-master'
import { logNameChange } from '@/lib/vendor-names'
import { applyBranchRename, previewBranchRename } from '@/lib/vendor-change'
import { displayOf } from '@/lib/vendor-group-change'
import { previewLabelSync, syncVendorLabels, type SyncResult } from '@/lib/vendor-relabel'

export const dynamic = 'force-dynamic'
export const maxDuration = 120

// GET /api/vendor-hub/[vendorId]?from=&to=  — 거래처 360° 상세 번들 (+can_edit)
export async function GET(
  req: NextRequest,
  { params }: { params: { vendorId: string } },
) {
  const admin = createAdminClient()
  const sp = new URL(req.url).searchParams
  // 정보 수정 저장 전 미리보기 (126) — 새 이름과, 함께 바뀔 주문 · 상담일지 글자 건수
  //   ?rename_preview=1&branch=<새 지점명>  (업체에 속한 매출처)  /  ?rename_preview=1&name=<새 이름>  (업체 없는 매출처 · 개인 고객)
  if (sp.get('rename_preview') === '1') {
    if (sp.has('branch')) {
      const pv = await previewBranchRename(admin, params.vendorId, sp.get('branch') ?? '')
      if ('error' in pv) return NextResponse.json({ error: pv.error }, { status: 400 })
      return NextResponse.json({ new_name: pv.new_name, blockers: pv.blockers, existing: pv.existing, relabel: pv.relabel })
    }
    const name = (sp.get('name') ?? '').trim()
    const { data: gv } = await admin.from('vendors').select('group_id, individual_contact_id, vendor_groups(name)').eq('id', params.vendorId).maybeSingle()
    const gName = (gv?.vendor_groups as unknown as { name: string } | null)?.name ?? null
    // 개인 고객 매출처는 주문에 '개인'으로 찍히고 이름이 바뀌어도 글자는 그대로다
    const next = gv?.individual_contact_id ? null : (({ bank, branch }) => ({ bank, branch }))(displayOf(name, gName))
    return NextResponse.json({ new_name: name, blockers: [], existing: null, relabel: next && name ? await previewLabelSync(admin, params.vendorId, next) : null })
  }
  const result = await buildHubDetail(admin, params.vendorId, sp.get('from'), sp.get('to'))
  if ('error' in result) return NextResponse.json({ error: result.error }, { status: 500 })
  // 과거 매출 스냅샷 (고객관리문서 기준, 111) — 미적용 환경이면 빈 배열
  let docSales: unknown[] = []
  {
    const { data } = await admin.from('doc_sales_snapshot')
      .select('manager_name, daol_staff, total_sales, season, monthly, first_order_date, last_order_date, order_type, source')
      .eq('vendor_id', params.vendorId)
      .order('total_sales', { ascending: false })
      .limit(500)
    docSales = data ?? []
  }
  // 청구처(114) — 미적용이면 available false
  const [billing, individual, sameName] = await Promise.all([
    buildBillingDetail(admin, params.vendorId, sp.get('from'), sp.get('to')),
    loadIndividualDetail(admin, params.vendorId),   // 개인 고객 전용 매출처(115) — 아니면 null
    findSameNameVendors(admin, params.vendorId, result.vendor.name as string),   // 같은 이름 매출처 (중복 안내)
  ])
  const me = await getCurrentUser()
  // 소속 업체와 이름이 어긋났는지(2026-12-17) — 머리 표시 · 소속 업체 변경 창
  const groups = await loadGroups(admin)
  const { data: gv } = await admin.from('vendors').select('group_id').eq('id', params.vendorId).maybeSingle()
  const group = groups.find(g => g.id === gv?.group_id) ?? null
  const groupMismatch = individual ? null : await vendorGroupMismatch(admin, params.vendorId, groups)
  return NextResponse.json({ ...result, doc_sales: docSales, billing_detail: billing, individual, same_name: sameName, can_edit: !!me && can(me, 'customers', 'edit'),
    group, group_mismatch: groupMismatch ? { own: groupMismatch.own, foreign: groupMismatch.foreign } : null })
}

// PATCH — 활동 메모(note) 저장 + 기본정보(name·biz_number·is_active) 수정
// 이름 변경 시 옛 이름은 match_aliases에 보존한다 (별칭 학습 관례 — 기존 업로드 매칭 유지).
export async function PATCH(
  req: NextRequest,
  { params }: { params: { vendorId: string } },
) {
  const admin = createAdminClient()
  const body = await req.json().catch(() => ({})) as {
    note?: string | null; name?: string; biz_number?: string | null; is_active?: boolean
    branch_name?: string; reason?: string
  }
  const patch: Record<string, unknown> = {}
  let renamedFrom: string | null = null
  let relabel: SyncResult | null = null
  let renamedTo: string | null = null

  // 지점명만 바꾸기 (126 — 정보 수정의 업체 / 지점명 두 칸). 전체 이름은 '업체명 + 지점명'으로 서버가 만든다.
  // 같은 이름 검사 · 은행 점포 다시 연결 · 이력 · 주문 · 상담일지 글자 따라가기는 지점 이름 변경과 같은 길(lib/vendor-change.ts)을 탄다.
  if (typeof body.branch_name === 'string') {
    const me = await getCurrentUser()
    const { data: cur } = await admin.from('vendors').select('name, vendor_groups(name)').eq('id', params.vendorId).maybeSingle()
    if (!cur) return NextResponse.json({ error: '매출처를 찾을 수 없습니다.' }, { status: 404 })
    const gName = (cur.vendor_groups as unknown as { name: string } | null)?.name ?? null
    const typed = body.branch_name.replace(/\s+/g, ' ').trim()
    if ((displayOf(cur.name as string, gName).branch ?? '') !== typed) {
      const r = await applyBranchRename(admin, params.vendorId, typed, (body.reason ?? '').trim() || '정보 수정',
        { id: me?.employeeId ?? null, name: me?.employeeName ?? null })
      if ('error' in r) return NextResponse.json({ error: r.error }, { status: 400 })
      relabel = r.relabel; renamedTo = r.name
    }
  }
  if ('note' in body) patch.note = body.note?.trim() || null
  if ('biz_number' in body) patch.biz_number = body.biz_number?.trim() || null
  if ('is_active' in body && typeof body.is_active === 'boolean') patch.is_active = body.is_active

  if ('name' in body) {
    const name = body.name?.trim()
    if (!name) return NextResponse.json({ error: '매출처명은 비울 수 없습니다.' }, { status: 400 })
    const { data: cur, error: ce } = await admin.from('vendors')
      .select('name, match_aliases').eq('id', params.vendorId).single()
    if (ce) return NextResponse.json({ error: ce.message }, { status: 500 })
    if (cur.name !== name) {
      // 새 이름이 다른 업체명으로 시작하면 이름만 바꾸지 않는다(2026-12-17 — 소속 업체와 어긋난 매출처가 된다). 화면이 소속 업체 변경 창을 연다
      {
        const groups = await loadGroups(admin)
        const { data: gv } = await admin.from('vendors').select('group_id, individual_contact_id').eq('id', params.vendorId).maybeSingle()
        const own = groups.find(g => g.id === gv?.group_id) ?? null
        const foreign = gv?.individual_contact_id ? null : foreignGroupOf(name, own, groups)
        if (own && foreign) {
          return NextResponse.json({
            error: `새 이름이 다른 업체 '${foreign.name}'(으)로 시작합니다(지금 소속 업체: ${own.name}). 이름만 바꾸면 주문에 "${own.name} / ${name}"으로 찍힙니다 — 소속 업체를 함께 바꿔 주세요.`,
            group_mismatch: { own, foreign },
          }, { status: 409 })
        }
      }
      patch.name = name
      renamedFrom = cur.name as string
      patch.match_aliases = Array.from(new Set([...((cur.match_aliases as string[] | null) ?? []), cur.name as string]))
        .filter(a => a && a !== name)
    }
  }
  if (Object.keys(patch).length === 0) {
    if (typeof body.branch_name === 'string') return NextResponse.json({ ok: true, name: renamedTo, relabel })
    return NextResponse.json({ error: '수정할 항목이 없습니다.' }, { status: 400 })
  }
  const { error } = await admin.from('vendors').update(patch).eq('id', params.vendorId)
  if (error) return NextResponse.json({ error: error.message }, { status: 500 })
  // 이름 변경 이력(123 — 미적용이면 남지 않는다)
  if (typeof patch.name === 'string' && renamedFrom) {
    const me = await getCurrentUser()
    await logNameChange(admin, params.vendorId, renamedFrom, patch.name, { id: me?.employeeId ?? null, name: me?.employeeName ?? null })
    // 주문 · 상담일지의 업체 · 지점 글자를 새 이름으로 (126)
    relabel = await syncVendorLabels(admin, params.vendorId, { name: me?.employeeName ?? null, employeeId: me?.employeeId ?? null }, 'name')
    renamedTo = patch.name
  }
  return NextResponse.json({ ok: true, name: renamedTo, relabel })
}

// DELETE — 연결 데이터가 전혀 없을 때만 완전 삭제. 있으면 409 + 연결 요약을 돌려주고,
// 화면이 비활성 처리(PATCH is_active=false)를 제안한다 (이력 보존 원칙).
export async function DELETE(
  _req: NextRequest,
  { params }: { params: { vendorId: string } },
) {
  const admin = createAdminClient()
  const vid = params.vendorId

  const count = async (table: string, col: string) => {
    const { count: n, error } = await admin.from(table).select('id', { count: 'exact', head: true }).eq(col, vid)
    if (error) throw new Error(`${table}: ${error.message}`)
    return n ?? 0
  }
  try {
    const [aliases, taxInvoices, journal, transactions, assignments, staff, links] = await Promise.all([
      count('erp_vendor_aliases', 'vendor_id'),
      count('tax_invoices', 'vendor_id'),
      count('journal_lines', 'vendor_id'),
      count('transactions', 'vendor_id'),
      count('contact_assignments', 'vendor_id'),
      count('vendor_staff', 'vendor_id'),
      count('contact_name_links', 'vendor_id'),
    ])
    const linked = { 주문별칭: aliases, 계산서: taxInvoices, 분개: journal, 통장거래: transactions, 담당자배정: assignments, 담당직원: staff, 표기연결: links }
    const total = Object.values(linked).reduce((s, n) => s + n, 0)
    if (total > 0) {
      return NextResponse.json({
        error: '연결된 데이터가 있어 삭제할 수 없습니다. 비활성 처리를 사용하세요.',
        linked: Object.fromEntries(Object.entries(linked).filter(([, n]) => n > 0)),
      }, { status: 409 })
    }
  } catch (e) {
    return NextResponse.json({ error: e instanceof Error ? e.message : '연결 검사 실패' }, { status: 500 })
  }

  const { error } = await admin.from('vendors').delete().eq('id', vid)
  if (error) return NextResponse.json({ error: error.message }, { status: 500 })
  return NextResponse.json({ ok: true, deleted: true })
}
