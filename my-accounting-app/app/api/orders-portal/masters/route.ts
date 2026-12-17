import { NextRequest, NextResponse } from 'next/server'
import { can } from '@/lib/permissions'
import { registerBranch, searchUnlinkedBranches } from '@/lib/bank-branches'
import { cleanContactName } from '@/lib/contact-label'
import { createAdminClient } from '@/lib/supabase-server'
import { getCurrentUser } from '@/lib/user-role'
import { fetchAllRows } from '@/lib/fetch-all-rows'
import { STAFF_REQUIRED_MSG } from '@/lib/customer-staff'
import { loadBillingFamily } from '@/lib/billing'
import { listIndividualCustomers, createIndividualCustomer, ensureIndividualVendor } from '@/lib/individual-customer'
import { standardizeGroupName, stripGroupPrefix } from '@/lib/vendor-group-names'
import { checkVendorName, findGroupByName, findVendorByFullName, reuseMismatch } from '@/lib/vendor-name-check'
import { foreignGroupOf } from '@/lib/vendor-group-mismatch'

export const dynamic = 'force-dynamic'

// 상담 · 주문의 업체 · 지점 목록 = 매출처관리와 같은 기준 (2026-11-19 — 매입처 457곳 · 매입처만 있는 업체가 섞여 있었음)
const SALES_TYPES = ['customer', 'both']

// 주문 입력용 마스터 조회
// GET                     → { vendors, employees }  (폼 최초 로드)
// GET ?vendor_id=<id>     → { contacts }            (주문처 선택 시 담당자 목록)
// GET ?individual_group=<id> → { customers }        (개인 고객 업체의 고객 목록, 115)
// GET ?name_check=1&group=&branch=&group_id= → 신규 지점 등록 입력 확인 (업체명 자동 표준화, 2026-11-19)
// POST { action: 'create_individual', group_id, name, title?, phone?, staff_employee_id, force_new? }
//   → 개인 고객 등록(인물 + 고객 전용 매출처). 같은 이름이 있으면 409 { duplicates, need_phone }
// POST { action: 'reactivate_vendor', vendor_id } → 비활성 매출처를 다시 사용 (지점 검색의 회색 항목, 2026-11-19)
// POST { action: 'create_contact', vendor_id, name, phone?, title? }
//   → 담당자 마스터에 없는 인물을 그 자리에서 등록 (contacts + 현재 배정)
// POST { action: 'create_sales_vendor', group_id?, group_name?, branch_name?,
//        contact_name?, contact_title?, contact_phone? }
//   → 상담일지 인라인 등록 (2026-08-26 사용자 확정): 자유 입력한 업체·지점·담당자를
//     매출처 마스터에 그 자리에서 등록. 정규화 이름이 같은 기존 지점·담당자가 있으면
//     새로 만들지 않고 연결(reused) — 중복 오염 방지.
export async function GET(req: NextRequest) {
  const me = await getCurrentUser()
  if (!me) return NextResponse.json({ error: '로그인이 필요합니다.' }, { status: 401 })
  const admin = createAdminClient()
  const vendorId = new URL(req.url).searchParams.get('vendor_id')
  const individualGroup = new URL(req.url).searchParams.get('individual_group')
  {
    const sp = new URL(req.url).searchParams
    if (sp.get('name_check') === '1') {
      return NextResponse.json(await checkVendorName(admin, sp.get('group') ?? '', sp.get('branch') ?? '', sp.get('group_id') || null))
    }
    // 은행 점포(121) — 지점 칸 아래 "미등록 점포"(2026-11-23). 표가 없으면 빈 목록
    if (sp.has('bank_q')) {
      return NextResponse.json({ items: await searchUnlinkedBranches(admin, sp.get('bank_q') ?? '', sp.get('group_name') || null, 5) })
    }
  }
  if (individualGroup) {
    return NextResponse.json({ customers: await listIndividualCustomers(admin, individualGroup) })
  }

  if (vendorId) {
    // 고객별 다올 담당(112) 포함 — 미적용이면 없이 재조회
    // 유선 번호(116) 포함 — 미적용이면 없이 재조회
    const sel = (withStaff: boolean, withTel: boolean) => admin
      .from('contact_assignments')
      .select(`contact_id, title, is_representative${withStaff ? ', staff_employee_id' : ''}, contacts(id, name, phone${withTel ? ', tel' : ''})`)
      .eq('vendor_id', vendorId)
      .is('ended_at', null)
    let res = await sel(true, true)
    if (res.error && /\btel\b/.test(res.error.message)) res = await sel(true, false)
    if (res.error && /staff_employee_id/.test(res.error.message)) res = await sel(false, false)
    const { data, error } = res as unknown as { data: Record<string, unknown>[] | null; error: { message: string } | null }
    if (error) return NextResponse.json({ error: error.message }, { status: 500 })
    const contacts = (data ?? [])
      .map(a => {
        const c = a.contacts as unknown as { id: string; name: string; phone: string | null; tel?: string | null } | null
        return c && {
          contact_id: c.id, name: c.name, phone: c.phone, tel: c.tel ?? null,
          title: a.title as string | null,
          is_representative: !!a.is_representative,
          staff_employee_id: (a.staff_employee_id as string | null | undefined) ?? null,   // 다올 담당 = 상담자 (112)
        }
      })
      .filter(Boolean)
      .sort((a, b) => Number(b!.is_representative) - Number(a!.is_representative))
    // 계산서 발행처(청구처, 114) — 주문처 아래 안내용. 미적용·미지정이면 null
    const fam = await loadBillingFamily(admin, vendorId)
    return NextResponse.json({ contacts, billing: fam.billing })
  }

  // 505 미적용 폴백: group_id 없이 재시도
  // 115: 개인 고객 전용 매출처 표시(individual_contact_id) — 미적용이면 없이 재조회
  let vendorsResult = await fetchAllRows<{ id: string; name: string; type: string | null; group_id?: string | null; individual_contact_id?: string | null }>(
    (from, to) => admin.from('vendors').select('id, name, type, group_id, individual_contact_id')
      .eq('is_active', true).in('type', SALES_TYPES).neq('status', 'merged').order('name').range(from, to),
  )
  if ('error' in vendorsResult) {
    vendorsResult = await fetchAllRows<{ id: string; name: string; type: string | null; group_id?: string | null }>(
      (from, to) => admin.from('vendors').select('id, name, type, group_id')
        .eq('is_active', true).in('type', SALES_TYPES).neq('status', 'merged').order('name').range(from, to),
    )
  }
  if ('error' in vendorsResult) {
    vendorsResult = await fetchAllRows<{ id: string; name: string; type: string | null }>(
      (from, to) => admin.from('vendors').select('id, name, type')
        .eq('is_active', true).in('type', SALES_TYPES).neq('status', 'merged').order('name').range(from, to),
    )
  }
  const groupSel = async () => {
    const r = await admin.from('vendor_groups').select('id, name, is_individual').eq('is_active', true).order('name')
    return r.error ? admin.from('vendor_groups').select('id, name').eq('is_active', true).order('name') : r
  }
  // 주문시기(708) 드롭다운 제안용 — 최근 품목에서 쓴 값. 708 미적용이면 오류 → 빈 목록
  const seasonSel = (table: string) =>
    admin.from(table).select('order_season').not('order_season', 'is', null)
      .order('created_at', { ascending: false }).limit(1000)
  // 비활성 매출처 — 지점 검색에서 검색어가 있을 때만 회색으로 보여 주고, 고르면 다시 활성화한다 (2026-11-19). 개인 고객 전용 제외.
  const inactiveSel = () => fetchAllRows<{ id: string; name: string; group_id: string | null }>((f, t) =>
    admin.from('vendors').select('id, name, group_id').eq('is_active', false).in('type', SALES_TYPES).neq('status', 'merged')
      .is('individual_contact_id', null).order('name').range(f, t))
  const [groupsResult, employeesResult, cSeasons, oSeasons, inactiveResult] = await Promise.all([
    groupSel(),
    admin.from('employees').select('id, name, position, team, employment_type')
      .eq('is_active', true).order('name'),
    seasonSel('erp_consultation_items'),
    seasonSel('erp_order_items'),
    inactiveSel(),
  ])
  const seasons = Array.from(new Set(
    [...(cSeasons.error ? [] : cSeasons.data ?? []), ...(oSeasons.error ? [] : oSeasons.data ?? [])]
      .map(r => String((r as { order_season: string | null }).order_season ?? '').trim()).filter(Boolean),
  ))
  if ('error' in vendorsResult) return NextResponse.json({ error: vendorsResult.error }, { status: 500 })
  if (employeesResult.error) return NextResponse.json({ error: employeesResult.error.message }, { status: 500 })

  // 업체 목록 = 활성 지점이 1곳 이상인 업체 + 개인 고객 업체 (2026-11-18 — 지점 없는 업체 42곳이 상담 · 주문 목록에만
  // 남아 오타 업체('푸본헌대생명')가 보이던 문제. DB는 그대로, 목록 조건만. 점검: supabase/checks/vendor_group_orphans_check.sql)
  const groupsWithBranch = new Set(vendorsResult.data.map(v => (v as { group_id?: string | null }).group_id).filter(Boolean) as string[])
  const groupsAll = (groupsResult.error ? [] : (groupsResult.data ?? [])) as { id: string; name: string; is_individual?: boolean }[]
  // 하위 조직(120): 상위 조직 id — 지점 검색 결과에 경로를 붙이는 데만 쓴다. 미적용이면 없음.
  const parentOf = new Map<string, string>()
  {
    const r = await fetchAllRows<{ id: string; parent_vendor_id: string | null }>((f, t) =>
      admin.from('vendors').select('id, parent_vendor_id').not('parent_vendor_id', 'is', null).neq('status', 'merged').range(f, t))
    if (!('error' in r)) for (const v of r.data) if (v.parent_vendor_id) parentOf.set(v.id, v.parent_vendor_id)
  }
  // 이름과 소속 업체가 어긋난 매출처 표시(2026-12-17) — 지점 목록의 '업체 불일치' · 고르면 안내. 저장은 서버가 막는다
  const groupById = new Map(groupsAll.map(g => [g.id, g]))
  const mismatchOf = (v: { name: string; group_id?: string | null; individual_contact_id?: string | null }) => {
    if (!v.group_id || v.individual_contact_id) return null
    const own = groupById.get(v.group_id)
    return own ? foreignGroupOf(v.name, own, groupsAll)?.name ?? null : null
  }
  return NextResponse.json({
    vendors: vendorsResult.data.map(v => {
      const mm = mismatchOf(v)
      return { ...v, ...(parentOf.has(v.id) ? { parent_vendor_id: parentOf.get(v.id) } : {}), ...(mm ? { group_mismatch: mm } : {}) }
    }),
    inactive_vendors: 'error' in inactiveResult ? [] : inactiveResult.data,
    groups: groupsAll.filter(g => g.is_individual || groupsWithBranch.has(g.id)),   // 505 미적용 시 빈 배열
    employees: employeesResult.data ?? [],
    seasons,
    me: {
      employee_id: me.employeeId, name: me.employeeName, role: me.role,
      // 아르바이트: 신규 거래처·담당자 인라인 등록 버튼 숨김용 ((b) 정책 — API는 미들웨어가 403)
      is_parttime: me.employmentType === 'parttime',
      // 매출처 등록 · 변경 창의 변경 조작(이전 담당자 종료 · 대표 지정) 노출용 — 거래처 관리 수정 권한(2026-12-17)
      can_edit_customers: can(me, 'customers', 'edit'),
    },
  })
}

// 같은 매출처가 이미 있는지 — 업체 그룹과 무관하게 매출처 전체의 이름 · 옛 이름(별칭)을 법인 표기 · 공백 무시로 비교한다
// (`findVendorByFullName`, 활성 우선). 그룹 안에서만 찾으면 그룹 미지정 거래처를 못 찾아 같은 지점이 중복 생성된다(2026-11-03~04 실제 6쌍).
// **비활성 매출처도 찾는다 — 찾으면 다시 활성화해서 쓴다**(2026-11-19 사용자 원칙: 같은 이름의 매출처는 활성 · 비활성을 통틀어 하나만).
// 전에는 활성만 찾아 비활성과 같은 이름의 새 매출처를 만들었고, 새 주문의 표기 별칭이 비활성 쪽에 붙어 매출이 갈렸다.
async function findSalesVendor(admin: ReturnType<typeof createAdminClient>, fullName: string)
  : Promise<{ id: string; name: string; group_id: string | null; reactivated: boolean } | null> {
  const e = await findVendorByFullName(admin, fullName)
  if (!e) return null
  let reactivated = false
  if (!e.is_active) {
    const { error } = await admin.from('vendors').update({ is_active: true }).eq('id', e.id).neq('status', 'merged')
    reactivated = !error
  }
  return { id: e.id, name: e.name, group_id: e.group_id, reactivated }
}

export async function POST(req: NextRequest) {
  const me = await getCurrentUser()
  if (!me) return NextResponse.json({ error: '로그인이 필요합니다.' }, { status: 401 })
  const admin = createAdminClient()
  const body = await req.json().catch(() => ({})) as Record<string, string | undefined>

  // 개인 고객 등록 (115) — 인물 + 고객 전용 매출처. 같은 이름이 있으면 고르거나 전화번호로 구분.
  if (body.action === 'create_individual') {
    const groupId = (body.group_id ?? '').trim()
    const staffId = (body.staff_employee_id ?? '').trim()
    if (!groupId || (!(body.name ?? '').trim() && !(body.existing_contact_id ?? '').trim())) return NextResponse.json({ error: '업체와 고객 이름이 필요합니다.' }, { status: 400 })
    if (!staffId) return NextResponse.json({ error: STAFF_REQUIRED_MSG }, { status: 400 })
    // 지점 담당자로 이미 등록된 같은 분(2026-12-17, 등록 · 변경 창) — 인물을 새로 만들지 않고 그 인물의 개인 고객 매출처를 만든다.
    // 지점 매출과 개인 매출이 고객 화면에서 한 사람으로 모인다(12-14 보고한 같은 사람 2명 문제).
    const existingContact = (body.existing_contact_id ?? '').trim()
    if (existingContact) {
      const ev = await ensureIndividualVendor(admin, { groupId, contactId: existingContact, title: cleanContactName(body.name, body.title).title, staffEmployeeId: staffId })
      if ('error' in ev) return NextResponse.json({ error: ev.error }, { status: 400 })
      return NextResponse.json({ vendor_id: ev.vendorId, vendor_name: ev.vendorName, contact_id: existingContact, linked_existing: true })
    }
    const r = await createIndividualCustomer(admin, {
      groupId, ...cleanContactName(body.name, body.title), phone: body.phone ?? null,
      staffEmployeeId: staffId, forceNew: String(body.force_new) === 'true',
    })
    if ('error' in r) return NextResponse.json({ error: r.error }, { status: 400 })
    if ('duplicates' in r) {
      return NextResponse.json({
        error: r.needPhone ? '같은 이름의 개인 고객이 있습니다 — 같은 분이면 그 고객을 선택하고, 다른 분이면 전화번호를 넣어 주세요.' : '같은 이름의 개인 고객이 있습니다.',
        duplicates: r.duplicates, need_phone: r.needPhone,
      }, { status: 409 })
    }
    return NextResponse.json({ vendor_id: r.vendorId, vendor_name: r.vendorName, contact_id: r.contactId })
  }

  if (body.action === 'create_sales_vendor') {
    // 정규화: 법인 접두·공백 제거 후 비교 (branchLabel·702 보정과 동일 규칙)
    const norm = (s: string) =>
      s.replace(/^\s*(\(주\)|㈜|주식회사)\s*/, '').replace(/\s+/g, '').toLowerCase()
    const groupIdIn = (body.group_id ?? '').trim() || null
    const typedGroup = (body.group_name ?? '').trim()
    // 업체명 자동 표준화 (2026-11-19, lib/vendor-group-names.ts) — 옛 업체명은 표준명으로
    const groupName = standardizeGroupName(typedGroup).name
    let branchName = (body.branch_name ?? '').trim()
    if (!groupIdIn && !groupName) {
      return NextResponse.json({ error: '업체명을 입력해주세요.' }, { status: 400 })
    }

    // 1) 업체(그룹) — 업체명 = 업체(2026-11-05 사용자 확정: 고객관리문서 은행명 칸 = 업체, 지점명 칸 = 지점).
    //    지점명이 없는 단독 업체도 같은 이름의 업체에 연결한다 (업체별 통계에서 빠지지 않도록).
    let groupId = groupIdIn
    let groupLabel = groupName
    if (groupIdIn) {
      const { data: g } = await admin.from('vendor_groups').select('id, name').eq('id', groupIdIn).maybeSingle()
      if (!g) return NextResponse.json({ error: '선택한 업체를 찾을 수 없습니다.' }, { status: 400 })
      groupLabel = g.name as string
    } else {
      const { data: groups } = await admin.from('vendor_groups')
        .select('id, name').eq('is_active', true)
      const hit = (groups ?? []).find(g => norm(g.name as string) === norm(groupName))
      if (hit) { groupId = hit.id as string; groupLabel = hit.name as string }
    }

    // 2) 지점(vendors) — 정규화 동일명이 있으면 재사용 (매출처 목록 오염 방지). 지점명 앞 은행명은 뗀다(2026-11-19).
    branchName = stripGroupPrefix(groupLabel, branchName, typedGroup).branch
    const vendorName = branchName ? `${groupLabel} ${branchName}` : groupLabel
    // 같은 이름의 기존 매출처가 다른 업체 소속이면 다시 쓰지 않는다(2026-12-17 — 말없이 다시 써서 주문이 다른 업체로 찍혔다).
    // 새 업체를 만들기 전에 확인한다(막힐 등록 때문에 빈 업체가 생기지 않게).
    {
      const pre = await findVendorByFullName(admin, vendorName)
      const mm = pre ? await reuseMismatch(admin, pre, { id: groupId, name: groupLabel }) : null
      if (mm) return NextResponse.json({ error: mm.message, mismatch: mm }, { status: 409 })
    }
    if (!groupId) {
      const { data: created, error } = await admin.from('vendor_groups')
        .insert({ name: groupName }).select('id').single()
      if (error) return NextResponse.json({ error: `업체 등록 실패: ${error.message}` }, { status: 500 })
      groupId = created.id as string
    }
    const existing = await findSalesVendor(admin, vendorName)
    let vendorId = existing?.id as string | undefined
    const vendorReused = !!existing
    // 그룹 미지정 거래처를 재사용하면 이번에 고른 업체 그룹에 연결해 둔다 (업체별 통계 · 2단 선택에 나오도록)
    if (existing && !existing.group_id && groupId) {
      await admin.from('vendors').update({ group_id: groupId }).eq('id', existing.id)
    }
    if (!vendorId) {
      const { data: created, error } = await admin.from('vendors')
        .insert({ name: vendorName, type: 'customer', group_id: groupId }).select('id').single()
      if (error) return NextResponse.json({ error: `지점 등록 실패: ${error.message}` }, { status: 500 })
      vendorId = created.id as string
    }

    // 3) 담당자(선택) — 같은 지점에 정규화 동일명이 배정되어 있으면 재사용
    const cleaned = cleanContactName(body.contact_name, body.contact_title)
    const contactName = cleaned.name
    let contactId: string | null = null
    let contactReused = false
    if (contactName) {
      const { data: asgn } = await admin.from('contact_assignments')
        .select('contact_id, ended_at, contacts(name)')
        .eq('vendor_id', vendorId).is('ended_at', null)
      const hit = (asgn ?? []).find(a => {
        const n = (a.contacts as unknown as { name: string } | null)?.name ?? ''
        return norm(n) === norm(contactName)
      })
      if (hit) { contactId = hit.contact_id as string; contactReused = true }
      else {
        const phone = (body.contact_phone ?? '').trim() || null
        const title = cleaned.title
        // 매출처 고객 신규 배정 — 다올 담당 필수 (112, 2026-11-05)
        const staffId = (body.staff_employee_id ?? '').trim() || null
        if (!staffId) return NextResponse.json({ error: STAFF_REQUIRED_MSG }, { status: 400 })
        const { data: contact, error: cErr } = await admin
          .from('contacts').insert({ name: contactName, phone }).select('id').single()
        if (cErr) return NextResponse.json({ error: `담당자 등록 실패: ${cErr.message}` }, { status: 500 })
        const { error: aErr } = await admin.from('contact_assignments').insert({
          contact_id: contact.id, vendor_id: vendorId, title, staff_employee_id: staffId,
          started_at: new Date().toISOString().slice(0, 10),
        })
        if (aErr) return NextResponse.json({ error: `담당자 배정 실패: ${aErr.message}` }, { status: 500 })
        contactId = contact.id as string
      }
    }

    return NextResponse.json({
      group_id: groupId, group_name: groupLabel || null,
      vendor_id: vendorId, vendor_name: vendorName,
      vendor_reused: vendorReused, vendor_reactivated: !!existing?.reactivated,
      contact_id: contactId, contact_reused: contactReused,
    })
  }

  // 매출처 등록 · 변경 창 › 담당자 추가 · 교체 (2026-12-17, 개편 3단계 — components/vendors/vendor-register-dialog.tsx)
  //   새 담당자를 그 지점에 붙이고(같은 지점의 같은 이름은 다시 쓴다), 고르면 이전 담당자의 소속을 끝내고 대표 담당자로 지정한다.
  //   existing_contact_id = 다른 지점에 이미 있는 같은 분 — 인물을 새로 만들지 않고 소속만 하나 더 붙인다(겸임. 옮김은 4단계 '담당자 이동').
  //   이전 담당자 종료 · 대표 지정은 다른 직원의 화면에도 영향을 주는 변경이라 거래처 관리 수정 권한자만.
  if (body.action === 'add_contact') {
    const raw = body as unknown as Record<string, unknown>
    const vendorId = String(raw.vendor_id ?? '').trim()
    const existingId = String(raw.existing_contact_id ?? '').trim() || null
    const endIds = Array.isArray(raw.end_contact_ids) ? (raw.end_contact_ids as unknown[]).map(String).filter(Boolean) : []
    const makeRep = raw.make_representative === true || raw.make_representative === 'true'
    const { name, title } = cleanContactName(body.name, body.title)
    if (!vendorId || (!existingId && !name)) return NextResponse.json({ error: '지점과 담당자 이름이 필요합니다.' }, { status: 400 })
    if ((endIds.length || makeRep) && !can(me, 'customers', 'edit')) {
      return NextResponse.json({ error: '이전 담당자 종료 · 대표 담당자 지정은 거래처 관리 수정 권한이 필요합니다. 영업지원팀 홍창의 부장 또는 ERP 담당에게 요청해 주세요.' }, { status: 403 })
    }
    const { data: v } = await admin.from('vendors').select('id, type, status').eq('id', vendorId).maybeSingle()
    if (!v || v.status === 'merged' || !SALES_TYPES.includes(String(v.type))) return NextResponse.json({ error: '담당자를 붙일 수 없는 매출처입니다.' }, { status: 400 })
    const norm = (x: string) => x.replace(/\s+/g, '').toLowerCase()
    const today = new Date().toISOString().slice(0, 10)
    const { data: cur, error: curErr } = await admin.from('contact_assignments')
      .select('id, contact_id, contacts(name)').eq('vendor_id', vendorId).is('ended_at', null)
    if (curErr) return NextResponse.json({ error: curErr.message }, { status: 500 })
    const rows = (cur ?? []) as unknown as { id: string; contact_id: string; contacts: { name: string } | null }[]

    let contactId: string | null = null
    let reused = false
    const hit = existingId ? rows.find(r => r.contact_id === existingId) : rows.find(r => norm(r.contacts?.name ?? '') === norm(name))
    if (hit) { contactId = hit.contact_id; reused = true }
    else {
      const staffId = (body.staff_employee_id ?? '').trim() || null
      if (!staffId) return NextResponse.json({ error: STAFF_REQUIRED_MSG }, { status: 400 })
      if (existingId) {
        const { data: c } = await admin.from('contacts').select('id').eq('id', existingId).maybeSingle()
        if (!c) return NextResponse.json({ error: '고른 담당자를 찾을 수 없습니다.' }, { status: 400 })
        contactId = existingId
      } else {
        const phone = (body.phone ?? '').trim() || null
        const { data: c, error: cErr } = await admin.from('contacts').insert({ name, phone }).select('id').single()
        if (cErr) return NextResponse.json({ error: `담당자 등록 실패: ${cErr.message}` }, { status: 500 })
        contactId = c.id as string
      }
      const { error: aErr } = await admin.from('contact_assignments').insert({
        contact_id: contactId, vendor_id: vendorId, title, staff_employee_id: staffId, started_at: today,
      })
      if (aErr) return NextResponse.json({ error: `담당자 배정 실패: ${aErr.message}` }, { status: 500 })
    }
    // 이전 담당자 소속 종료(이 지점의 현재 소속만 — 새 담당자 본인은 빼고)
    let ended = 0
    const toEnd = rows.filter(r => endIds.includes(r.contact_id) && r.contact_id !== contactId)
    if (toEnd.length) {
      const { error } = await admin.from('contact_assignments').update({ ended_at: today, is_representative: false }).in('id', toEnd.map(r => r.id))
      if (error) return NextResponse.json({ error: `이전 담당자 종료 실패: ${error.message}`, contact_id: contactId }, { status: 500 })
      ended = toEnd.length
    }
    let representative = false
    if (makeRep) {
      await admin.from('contact_assignments').update({ is_representative: false }).eq('vendor_id', vendorId).eq('is_representative', true).is('ended_at', null)
      const { error } = await admin.from('contact_assignments').update({ is_representative: true }).eq('vendor_id', vendorId).eq('contact_id', contactId).is('ended_at', null)
      representative = !error
    }
    return NextResponse.json({ contact_id: contactId, reused, ended, representative })
  }

  if (body.action === 'create_contact') {
    const vendorId = body.vendor_id
    const { name, title } = cleanContactName(body.name, body.title)
    if (!vendorId || !name) return NextResponse.json({ error: '거래처와 이름이 필요합니다.' }, { status: 400 })
    const phone = (body.phone ?? '').trim() || null
    // 다올 담당 필수 (112, 2026-11-05 — 은행 · 지점 · 고객마다 담당 기입)
    const staffId = (body.staff_employee_id ?? '').trim() || null
    if (!staffId) return NextResponse.json({ error: STAFF_REQUIRED_MSG }, { status: 400 })

    const { data: contact, error: cErr } = await admin
      .from('contacts').insert({ name, phone }).select('id').single()
    if (cErr) return NextResponse.json({ error: `담당자 등록 실패: ${cErr.message}` }, { status: 500 })

    const { error: aErr } = await admin.from('contact_assignments').insert({
      contact_id: contact.id, vendor_id: vendorId, title, staff_employee_id: staffId, started_at: new Date().toISOString().slice(0, 10),
    })
    if (aErr) return NextResponse.json({ error: `담당자 배정 실패: ${aErr.message}` }, { status: 500 })
    return NextResponse.json({ contact_id: contact.id })
  }

  // 비활성 매출처 다시 사용 (2026-11-19) — 상담 · 주문의 지점 검색에서 회색 '비활성' 항목을 고르면 그 자리에서 활성화한다.
  // 같은 이름의 새 매출처를 만들지 않게 하는 것이 목적(같은 이름 매출처는 하나만). 매출처 유형 · 병합 안 된 것만.
  if (body.action === 'reactivate_vendor') {
    const id = (body.vendor_id ?? '').trim()
    if (!id) return NextResponse.json({ error: '매출처가 필요합니다.' }, { status: 400 })
    const { data: v } = await admin.from('vendors').select('id, name, type, status, is_active, group_id').eq('id', id).maybeSingle()
    if (!v || v.status === 'merged' || !SALES_TYPES.includes(String(v.type))) {
      return NextResponse.json({ error: '다시 사용할 수 없는 매출처입니다(병합됨 또는 매입처).' }, { status: 400 })
    }
    if (!v.is_active) {
      const { error } = await admin.from('vendors').update({ is_active: true }).eq('id', id)
      if (error) return NextResponse.json({ error: `활성화 실패: ${error.message}` }, { status: 500 })
    }
    return NextResponse.json({ vendor_id: v.id, group_id: (v.group_id as string | null) ?? null, name: v.name, reactivated: !v.is_active })
  }

  // 신규 매출처 인라인 등록 (2026-08-25 확정) — 데이터는 vendors 마스터 단일 원천에
  // 쓴다 (허브에서도 즉시 보임). 같은 이름이 이미 있으면 만들지 않고 그걸 선택한다.
  // 미등록 은행 점포를 골랐을 때 매출처로 등록(121, 2026-11-23 사용자 결정: 주문 입력자 누구나 — 아르바이트는 미들웨어가 막음)
  if (body.action === 'register_bank_branch') {
    if (!body.branch_id) return NextResponse.json({ error: 'branch_id가 필요합니다.' }, { status: 400 })
    const r = await registerBranch(admin, body.branch_id, me.employeeName ?? '주문 입력')
    return 'error' in r ? NextResponse.json(r, { status: 400 }) : NextResponse.json(r)
  }

  if (body.action === 'create_vendor') {
    // 업체명 자동 표준화 (2026-11-19) — 옛 업체명은 표준명으로, 지점명 앞 은행명은 뗀다
    const typedGroup = (body.group_name ?? '').trim()
    const groupName = standardizeGroupName(typedGroup).name    // 업체명
    const branchName = stripGroupPrefix(groupName, body.branch_name ?? '', typedGroup).branch  // 지점명 (선택 — 단일 업체는 비움)
    if (!groupName) return NextResponse.json({ error: '업체명을 입력해주세요.' }, { status: 400 })
    const fullName = [groupName, branchName].filter(Boolean).join(' ')

    // 같은 이름의 기존 매출처가 다른 업체 소속이면 다시 쓰지 않는다(2026-12-17)
    {
      const pre = await findVendorByFullName(admin, fullName)
      if (pre) {
        const g0 = await findGroupByName(admin, groupName)
        const mm = await reuseMismatch(admin, pre, { id: g0?.id ?? null, name: g0?.name ?? groupName })
        if (mm) return NextResponse.json({ error: mm.message, mismatch: mm }, { status: 409 })
      }
    }
    const existing = await findSalesVendor(admin, fullName)
    if (existing) {
      return NextResponse.json({ vendor_id: existing.id, group_id: existing.group_id ?? null, existed: true, reactivated: existing.reactivated })
    }

    // 업체 그룹 연결 (없으면 생성) — 지점명이 없는 단독 업체도 같은 이름의 업체에 연결(2026-11-05 규칙).
    // 505 미적용 환경은 그룹 없이 등록.
    let groupId: string | null = null
    {
      const g = await admin.from('vendor_groups').select('id').eq('name', groupName).maybeSingle()
      if (g.data) groupId = g.data.id as string
      else if (!g.error) {
        const ins = await admin.from('vendor_groups').insert({ name: groupName }).select('id').single()
        if (!ins.error) groupId = ins.data.id as string
      }
    }

    let created = await admin.from('vendors')
      .insert({ name: fullName, type: 'customer', is_active: true, ...(groupId ? { group_id: groupId } : {}) })
      .select('id').single()
    if (created.error && groupId && /group_id/i.test(created.error.message)) {
      created = await admin.from('vendors')
        .insert({ name: fullName, type: 'customer', is_active: true }).select('id').single()
    }
    if (created.error) {
      return NextResponse.json({ error: `매출처 등록 실패: ${created.error.message}` }, { status: 500 })
    }
    return NextResponse.json({ vendor_id: created.data.id, group_id: groupId, existed: false })
  }

  return NextResponse.json({ error: '알 수 없는 요청입니다.' }, { status: 400 })
}
