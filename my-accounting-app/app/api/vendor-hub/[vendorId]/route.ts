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
import { contactLabel } from '@/lib/contact-label'
import { keepEndedContactTrace, loadEmptyLabels, loadEndedContacts, removeEmptyLabels, vendorLinkedCounts, type EmptyLabel } from '@/lib/vendor-delete-guard'
import { applyBranchRename, previewBranchRename } from '@/lib/vendor-change'
import { displayOf } from '@/lib/vendor-group-change'
import { vendorBranchOf } from '@/lib/vendor-group-names'
import { findVendorByFullName } from '@/lib/vendor-name-check'
import { previewLabelSync, syncVendorLabels, type SyncResult } from '@/lib/vendor-relabel'

export const dynamic = 'force-dynamic'
export const maxDuration = 120

// 이름을 통째로 바꿀 때의 검사 (정보 수정 — 업체 없는 매출처의 이름, 업체 본체의 이름) — 미리보기와 저장이 같은 검사를 쓴다.
//   asBody: 업체에 속한 매출처에서 지점명을 비운 경우(업체 본체) — 이름은 업체명에 법인 표기만 붙인 모양이어야 한다(2026-12-29).
async function nameBlockers(
  admin: ReturnType<typeof createAdminClient>, vendorId: string, name: string, groupName: string | null, asBody: boolean,
): Promise<string[]> {
  const out: string[] = []
  if (!name) { out.push('매출처명은 비울 수 없습니다.'); return out }
  if (asBody && groupName && vendorBranchOf(name, groupName) !== null) {
    out.push(`지점명을 비우면 업체 본체입니다 — 이름은 업체명 '${groupName}'에 법인 표기(주식회사 · (주))만 붙일 수 있습니다. 다른 이름이면 지점명 칸에 적거나 [업체 변경]으로 소속 업체를 바꿔 주세요.`)
  }
  const dup = await findVendorByFullName(admin, name)
  if (dup && dup.id !== vendorId) {
    out.push(`'${name}' 이름의 매출처가 이미 있습니다${dup.via_alias ? `(옛 이름 ${dup.via_alias})` : dup.name !== name ? `(${dup.name})` : ''} — 이름을 바꾸지 않고 두 매출처를 합쳐야 합니다(다른 매출처와 합치기 · 되돌리기 가능).`)
  }
  return out
}

// GET /api/vendor-hub/[vendorId]?from=&to=  — 거래처 360° 상세 번들 (+can_edit)
export async function GET(
  req: NextRequest,
  { params }: { params: { vendorId: string } },
) {
  const admin = createAdminClient()
  const sp = new URL(req.url).searchParams
  // 삭제 전 미리보기 (2026-12-29) — 지울 수 있는가(막는 연결)와 함께 지워지는 것. 화면이 삭제 확인 창에 그대로 보여 준다
  if (sp.get('delete_preview') === '1') {
    try {
      const [{ data: v }, linked, emptyLabels, ended, staff, links] = await Promise.all([
        admin.from('vendors').select('name').eq('id', params.vendorId).maybeSingle(),
        vendorLinkedCounts(admin, params.vendorId),
        loadEmptyLabels(admin, params.vendorId),
        loadEndedContacts(admin, params.vendorId),
        admin.from('vendor_staff').select('id', { count: 'exact', head: true }).eq('vendor_id', params.vendorId).not('ended_at', 'is', null),
        admin.from('contact_name_links').select('id', { count: 'exact', head: true }).eq('vendor_id', params.vendorId),
      ])
      if (!v) return NextResponse.json({ error: '매출처를 찾을 수 없습니다.' }, { status: 404 })
      return NextResponse.json({
        name: v.name, linked,
        ended_contacts: ended.map(e => contactLabel(e.name, e.title)),
        ended_staff: staff.error ? 0 : staff.count ?? 0,
        name_links: links.error ? 0 : links.count ?? 0,
        empty_labels: emptyLabels.map(l => l.erp_name),   // 함께 지워지는 주문 표기(주문 · 선결제 원장 없음)
      })
    } catch (e) {
      return NextResponse.json({ error: e instanceof Error ? e.message : '연결 검사 실패' }, { status: 500 })
    }
  }
  // 정보 수정 저장 전 미리보기 (126) — 새 이름과, 함께 바뀔 주문 · 상담일지 글자 건수
  //   ?rename_preview=1&branch=<새 지점명>  (업체에 속한 매출처 — 새 이름 = 업체명 + 지점명)
  //   ?rename_preview=1&name=<새 이름>[&body=1]  (업체 없는 매출처 · 개인 고객 / body=1 = 지점명을 비운 업체 본체)
  if (sp.get('rename_preview') === '1') {
    if (sp.has('branch')) {
      const pv = await previewBranchRename(admin, params.vendorId, sp.get('branch') ?? '', { compose: true })
      if ('error' in pv) return NextResponse.json({ error: pv.error }, { status: 400 })
      return NextResponse.json({ new_name: pv.new_name, blockers: pv.blockers, existing: pv.existing, relabel: pv.relabel })
    }
    const name = (sp.get('name') ?? '').trim()
    const { data: gv } = await admin.from('vendors').select('group_id, individual_contact_id, vendor_groups(name)').eq('id', params.vendorId).maybeSingle()
    const gName = (gv?.vendor_groups as unknown as { name: string } | null)?.name ?? null
    // 개인 고객 매출처는 주문에 '개인'으로 찍히고 이름이 바뀌어도 글자는 그대로다
    const next = gv?.individual_contact_id ? null : (({ bank, branch }) => ({ bank, branch }))(displayOf(name, gName))
    const blockers = await nameBlockers(admin, params.vendorId, name, gName, sp.get('body') === '1' && !gv?.individual_contact_id)
    return NextResponse.json({ new_name: name, blockers, existing: null, relabel: next && name && !blockers.length ? await previewLabelSync(admin, params.vendorId, next) : null })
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
  // 지점명을 비운 채 온 이름 = 업체 본체의 이름(법인 표기만 붙인 모양이어야 한다 — 아래 이름 검사)
  const asBody = typeof body.branch_name === 'string' && !body.branch_name.trim() && 'name' in body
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
    // 지점명이 비어 있으면 여기서는 아무것도 하지 않는다 — 업체 본체의 이름은 아래 이름 검사를 거쳐 통째로 바꾼다
    if (typed && (displayOf(cur.name as string, gName).branch ?? '') !== typed) {
      const r = await applyBranchRename(admin, params.vendorId, typed, (body.reason ?? '').trim() || '정보 수정',
        { id: me?.employeeId ?? null, name: me?.employeeName ?? null }, { compose: true })
      if ('error' in r) return NextResponse.json({ error: r.error }, { status: 400 })
      relabel = r.relabel; renamedTo = r.name
    }
  }
  if ('note' in body) patch.note = body.note?.trim() || null
  if ('biz_number' in body) patch.biz_number = body.biz_number?.trim() || null
  if ('is_active' in body && typeof body.is_active === 'boolean') patch.is_active = body.is_active

  // 지점명을 적어 보낸 요청이면 이름은 위에서 '업체명 + 지점명'으로 이미 정해졌다 — 함께 온 name 은 쓰지 않는다
  if ('name' in body && !(typeof body.branch_name === 'string' && body.branch_name.trim())) {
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
      // 같은 이름의 매출처가 이미 있으면 바꾸지 않는다 · 업체 본체는 법인 표기만 (2026-12-29 — 전에는 이 길에 같은 이름 검사가 없었다)
      {
        const { data: gv2 } = await admin.from('vendors').select('individual_contact_id, vendor_groups(name)').eq('id', params.vendorId).maybeSingle()
        const gName2 = (gv2?.vendor_groups as unknown as { name: string } | null)?.name ?? null
        const bl = await nameBlockers(admin, params.vendorId, name, gName2, asBody && !gv2?.individual_contact_id)
        if (bl.length) return NextResponse.json({ error: bl[0] }, { status: 400 })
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
// 화면이 비활성 처리(PATCH is_active=false)를 제안한다 (이력 보존 원칙). 검사 기준은 lib/vendor-delete-guard.ts 한 곳.
export async function DELETE(
  _req: NextRequest,
  { params }: { params: { vendorId: string } },
) {
  const admin = createAdminClient()
  const vid = params.vendorId

  let emptyLabels: EmptyLabel[] = []
  try {
    const linked = await vendorLinkedCounts(admin, vid)
    if (Object.keys(linked).length) {
      return NextResponse.json({
        error: '연결된 데이터가 있어 삭제할 수 없습니다. 비활성 처리를 사용하세요.',
        linked,
      }, { status: 409 })
    }
    emptyLabels = await loadEmptyLabels(admin, vid)   // 주문 없는 주문 표기 — 매출처와 함께 지운다(2026-12-31)
  } catch (e) {
    return NextResponse.json({ error: e instanceof Error ? e.message : '연결 검사 실패' }, { status: 500 })
  }

  // 끝난 거래처 담당자 소속은 삭제를 막지 않는다(2026-12-29) — 함께 지워지므로 먼저 읽어 두고, 지운 뒤 고객 메모에 이전 소속을 남긴다
  const { data: v0 } = await admin.from('vendors').select('name').eq('id', vid).maybeSingle()
  const ended = await loadEndedContacts(admin, vid)
  const { error } = await admin.from('vendors').delete().eq('id', vid)
  if (error) return NextResponse.json({ error: error.message }, { status: 500 })
  const traced = ended.length ? await keepEndedContactTrace(admin, (v0?.name as string | undefined) ?? '', ended) : 0
  const labels = await removeEmptyLabels(admin, emptyLabels)
  return NextResponse.json({ ok: true, deleted: true, ended_contacts: ended.length, traced, labels_removed: labels.removed, labels_left: labels.left })
}
