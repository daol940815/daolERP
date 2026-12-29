import type { SupabaseClient } from '@supabase/supabase-js'
import { branchKey, linkBranchToVendor } from '@/lib/bank-branches'
import { cleanContactTitle, contactLabel } from '@/lib/contact-label'
import { displayOf } from '@/lib/vendor-group-change'
import { stripGroupPrefix, vendorBranchOf } from '@/lib/vendor-group-names'
import { foreignGroupOf, loadGroups } from '@/lib/vendor-group-mismatch'
import { findVendorByFullName, vendorKey } from '@/lib/vendor-name-check'
import { previewLabelSync, syncVendorLabels, type SyncPreview, type SyncResult } from '@/lib/vendor-relabel'

// ─────────────────────────────────────────────────────────
// 매출처 등록 · 변경 창 2차 (2026-12-18, 개편 4단계 — 기획서 docs/mockups/매출처_담당자_별칭_개편_기획서.html 2 · 3장)
//   가. 담당자 이동 — 다른 지점으로 옮김(이전 소속 종료) 또는 겸임(소속 추가). 전에는 고객 화면에만 있었다
//   나. 지점 이름 변경 — 같은 매출처의 이름만 바꾼다(옛 이름 보존). 새 이름의 매출처가 이미 있으면 합치기로 안내
//   라. 직함 변경 — 담당자를 고를 때 직함이 다르면 함께 바꾼다(117 이력)
//   은행 점포 대조 — 은행 업체에 없는 지점명인데 다른 은행에 같은 이름의 점포가 있으면 경고(막지 않음)
// 모두 연결 · 해석 정보만 바꾼다 — 주문 · 계산서 · 통장 원본은 건드리지 않는다.
// 단 지점 이름을 바꾸면 그 매출처 주문 · 상담일지의 업체 · 지점 글자가 새 이름을 따라간다(126, 2026-12-29 사용자 결정 — lib/vendor-relabel.ts).
// 변경 조작은 거래처 관리 수정 권한자만(부르는 API가 확인). 이력: vendor_org_changes(name · contact_move, 123) · contact_assignment_changes(117).
// ─────────────────────────────────────────────────────────

export interface Actor { id: string | null; name: string | null }
const today = () => new Date().toISOString().slice(0, 10)

type VRow = { id: string; name: string; group_id: string | null; status: string | null; is_active: boolean | null; type: string | null; match_aliases: string[] | null }
async function loadVendor(admin: SupabaseClient, id: string): Promise<VRow | null> {
  const { data } = await admin.from('vendors').select('id, name, group_id, status, is_active, type, match_aliases').eq('id', id).maybeSingle()
  return (data as VRow | null) ?? null
}
async function individualOf(admin: SupabaseClient, ids: string[]): Promise<Set<string>> {
  if (!ids.length) return new Set()
  const { data, error } = await admin.from('vendors').select('id, individual_contact_id').in('id', ids)   // 115 미적용이면 없음
  if (error) return new Set()
  return new Set((data ?? []).filter(v => (v as { individual_contact_id?: string | null }).individual_contact_id).map(v => v.id as string))
}
async function logChange(admin: SupabaseClient, row: Record<string, unknown>, actor: Actor): Promise<boolean> {
  const { error } = await admin.from('vendor_org_changes').insert({ ...row, changed_by: actor.id, changed_by_name: actor.name })
  return !error
}

// ── 나. 지점 이름 변경 ───────────────────────────────────
export interface RenamePreview {
  vendor: { id: string; name: string }
  group_name: string | null
  old_branch: string | null
  new_name: string
  orders: number
  existing: { id: string; name: string } | null     // 새 이름의 매출처가 이미 있다 → 이름을 바꾸지 않고 합치기로
  relink: { id: string; display_name: string } | null   // 은행 점포 목록에 새 이름의 점포가 있으면 그 점포로 다시 연결
  children: number
  blockers: string[]
  relabel: SyncPreview | null      // 함께 바뀔 주문 · 상담일지 글자(126) — 막힌 변경이면 null
}

// opts.compose(매출처 상세 › 정보 수정의 업체 / 지점명 두 칸, 2026-12-29): 새 이름을 항상 '업체명 + 지점명'으로 만든다.
//   기본(주문서 · 상담일지의 지점 이름 변경)은 업체명 없이 쓰던 매출처('EMC실')의 이름을 업체명 없이 둔다(2026-12-18 결정 그대로).
export async function previewBranchRename(admin: SupabaseClient, vendorId: string, newBranchIn: string, opts: { compose?: boolean } = {}): Promise<RenamePreview | { error: string }> {
  const v = await loadVendor(admin, vendorId)
  if (!v || v.status === 'merged') return { error: '매출처를 찾을 수 없습니다.' }
  const groups = await loadGroups(admin)
  const own = groups.find(g => g.id === v.group_id) ?? null
  const blockers: string[] = []
  if ((await individualOf(admin, [v.id])).has(v.id)) blockers.push('개인 고객 매출처의 이름은 고객 이름을 따라갑니다 — 고객 화면에서 이름을 고치세요.')
  const typed = (newBranchIn ?? '').replace(/\s+/g, ' ').trim()
  // 지점명 앞에 업체명을 함께 적었으면 뗀다. 업체명 없이 쓰던 매출처('EMC실')는 새 이름도 업체명 없이 둔다
  const branch = own ? stripGroupPrefix(own.name, typed, own.name).branch : typed
  // 이름이 업체명을 따르는가 — 글자 그대로 시작하거나, 법인 표기 · 띄어쓰기만 다른 업체 본체('주식회사 기프트넷')이거나(규칙 vendorBranchOf)
  const hadPrefix = !!own && (!!opts.compose || v.name.startsWith(own.name) || vendorBranchOf(v.name, own.name) !== v.name.trim())
  const new_name = own && hadPrefix ? [own.name, branch].filter(Boolean).join(' ') : branch
  const old_branch = own ? displayOf(v.name, own.name).branch : null
  if (!typed) blockers.push('새 지점명을 적어 주세요.')
  else if (!new_name) blockers.push('새 이름이 비어 있습니다.')
  else if (vendorKey(new_name) === vendorKey(v.name)) blockers.push('지금 이름과 같습니다.')

  let existing: RenamePreview['existing'] = null
  if (new_name && vendorKey(new_name) !== vendorKey(v.name)) {
    const dup = await findVendorByFullName(admin, new_name)
    if (dup && dup.id !== v.id) {
      existing = { id: dup.id, name: dup.name }
      blockers.push(`'${new_name}' 이름의 매출처가 이미 있습니다${dup.via_alias ? `(옛 이름 ${dup.via_alias})` : ''} — 이름을 바꾸지 않고 두 매출처를 합쳐야 합니다(매출처 상세 › 다른 매출처와 합치기 · 되돌리기 가능).`)
    }
    const foreign = own ? foreignGroupOf(new_name, own, groups) : null
    if (own && foreign) blockers.push(`새 이름이 다른 업체 '${foreign.name}'(으)로 시작합니다(소속 업체: ${own.name}) — 소속 업체가 바뀐 것이면 매출처 상세 › 소속 업체 변경을 쓰세요.`)
  }

  const [{ count: orders }, kids] = await Promise.all([
    admin.from('erp_orders').select('id', { count: 'exact', head: true }).eq('vendor_id', v.id),
    admin.from('vendors').select('id', { count: 'exact', head: true }).eq('parent_vendor_id', v.id).neq('status', 'merged'),
  ])
  // 은행 점포(121) — 새 지점명과 같은 미연결 점포가 그 은행에 하나뿐이면 다시 연결한다. 표가 없으면 건너뜀
  let relink: RenamePreview['relink'] = null
  if (own && branch && !blockers.length) {
    const { data, error } = await admin.from('bank_branches').select('id, display_name, vendor_id').eq('group_name', own.name).eq('is_current', true)
      .ilike('display_name', `${branch.replace(/\s+/g, '').slice(0, 2)}%`).limit(200)
    if (!error) {
      const hits = (data ?? []).filter(b => branchKey(b.display_name as string) === branchKey(branch) && !b.vendor_id)
      if (hits.length === 1) relink = { id: hits[0].id as string, display_name: hits[0].display_name as string }
    }
  }
  // 함께 바뀔 주문 · 상담일지 글자 (126) — 새 이름이 주문에 찍힐 모양으로 센다
  const relabel = !blockers.length && new_name
    ? await previewLabelSync(admin, v.id, (({ bank, branch: br }) => ({ bank, branch: br }))(displayOf(new_name, own?.name ?? null)))
    : null
  return {
    vendor: { id: v.id, name: v.name }, group_name: own?.name ?? null, old_branch, new_name,
    orders: orders ?? 0, existing, relink, children: kids.error ? 0 : kids.count ?? 0, blockers, relabel,
  }
}

export async function applyBranchRename(
  admin: SupabaseClient, vendorId: string, newBranch: string, reasonIn: string, actor: Actor, opts: { compose?: boolean } = {},
): Promise<{ ok: true; name: string; old_name: string; relinked: string | null; logged: boolean; relabel: SyncResult } | { error: string }> {
  const reason = (reasonIn ?? '').trim()
  if (reason.length < 2) return { error: '변경 사유를 적어 주세요.' }
  const pv = await previewBranchRename(admin, vendorId, newBranch, opts)
  if ('error' in pv) return pv
  if (pv.blockers.length) return { error: pv.blockers[0] }
  const v = await loadVendor(admin, vendorId)
  if (!v) return { error: '매출처를 찾을 수 없습니다.' }
  // 옛 이름은 옛 이름 · 다른 이름(match_aliases)에 남긴다 — 검색 · 계산서 자동 연결 · 같은 이름 검사가 이 매출처로 이어진다
  const aliases = Array.from(new Set([...(v.match_aliases ?? []), v.name])).filter(a => a && vendorKey(a) !== vendorKey(pv.new_name))
  const { error } = await admin.from('vendors').update({ name: pv.new_name, match_aliases: aliases }).eq('id', vendorId)
  if (error) return { error: `이름 변경 실패: ${error.message}` }
  let relinked: string | null = null
  if (pv.relink) {
    await admin.from('bank_branches').update({ vendor_id: null, linked_by: null, linked_at: null }).eq('vendor_id', vendorId).eq('is_current', true)
    const r = await linkBranchToVendor(admin, pv.relink.id, vendorId, actor.name ?? '지점 이름 변경')
    if (!('error' in r)) relinked = pv.relink.display_name
  }
  const logged = await logChange(admin, { vendor_id: vendorId, field: 'name', old_name: v.name, new_name: pv.new_name, reason, detail: { via: 'register_dialog', relinked } }, actor)
  // 주문 · 상담일지의 업체 · 지점 글자를 새 이름으로 (126)
  const relabel = await syncVendorLabels(admin, vendorId, { name: actor.name, employeeId: actor.id }, 'name')
  return { ok: true, name: pv.new_name, old_name: v.name, relinked, logged, relabel }
}

// ── 가. 담당자 이동 ──────────────────────────────────────
export interface MoveAssignment {
  assignment_id: string; vendor_id: string; vendor_name: string; title: string | null; is_representative: boolean
  started_at: string | null; staff_employee_id: string | null; individual: boolean; orders: number
}
export interface MovePreview {
  contact: { id: string; name: string; phone: string | null }
  to: { id: string; name: string }
  current: MoveAssignment[]        // 지금 소속(진행 중)
  ends: string[]                   // '옮김'을 고르면 끝나는 소속(assignment_id) — 개인 고객 매출처 · 옮긴 곳은 빼고
  already: boolean                 // 옮긴 곳에 이미 소속이 있다
  blockers: string[]
}

export async function previewContactMove(admin: SupabaseClient, contactId: string, toVendorId: string): Promise<MovePreview | { error: string }> {
  const [{ data: c }, to] = await Promise.all([
    admin.from('contacts').select('id, name, phone').eq('id', contactId).maybeSingle(),
    loadVendor(admin, toVendorId),
  ])
  if (!c) return { error: '담당자를 찾을 수 없습니다.' }
  if (!to) return { error: '옮긴 곳(지점)을 찾을 수 없습니다.' }
  const blockers: string[] = []
  if (to.status === 'merged') blockers.push(`'${to.name}'은(는) 다른 매출처에 병합된 매출처입니다.`)
  if (to.type === 'vendor') blockers.push(`'${to.name}'은(는) 매입처입니다.`)
  if (to.is_active === false) blockers.push(`'${to.name}'이(가) 비활성입니다 — 먼저 다시 활성으로 바꾸세요.`)
  const { data: asg, error } = await admin.from('contact_assignments').select('*, vendors(name)').eq('contact_id', contactId).is('ended_at', null)
  if (error) return { error: error.message }
  const rows = (asg ?? []) as Record<string, unknown>[]
  const ind = await individualOf(admin, [...rows.map(r => r.vendor_id as string), toVendorId])
  if (ind.has(toVendorId)) blockers.push('개인 고객 매출처로는 옮길 수 없습니다 — 개인 고객은 "새 지점 등록"에서 업체를 \'개인\'으로 골라 등록하세요.')
  const current: MoveAssignment[] = await Promise.all(rows.map(async r => {
    const { count } = await admin.from('erp_orders').select('id', { count: 'exact', head: true }).eq('vendor_id', r.vendor_id as string).eq('contact_id', contactId)
    return {
      assignment_id: r.id as string, vendor_id: r.vendor_id as string, vendor_name: ((r.vendors as { name?: string } | null)?.name) ?? '',
      title: (r.title as string | null) ?? null, is_representative: !!r.is_representative, started_at: (r.started_at as string | null) ?? null,
      staff_employee_id: (r.staff_employee_id as string | null | undefined) ?? null, individual: ind.has(r.vendor_id as string), orders: count ?? 0,
    }
  }))
  const already = current.some(a => a.vendor_id === toVendorId)
  const ends = current.filter(a => a.vendor_id !== toVendorId && !a.individual).map(a => a.assignment_id)
  return { contact: { id: c.id as string, name: c.name as string, phone: (c.phone as string | null) ?? null }, to: { id: to.id, name: to.name }, current, ends, already, blockers }
}

export async function applyContactMove(
  admin: SupabaseClient,
  input: {
    contactId: string; toVendorId: string; mode: 'move' | 'add'; title?: string | null; staffEmployeeId?: string | null
    // 옮김일 때 끝낼 소속(assignment_id) — 주면 그중 끝낼 수 있는 것만, 안 주면 끝낼 수 있는 소속 전부(종전 동작). 2026-12-28 겸임 관리
    endIds?: string[]
    makeRepresentative?: boolean   // 옮긴 곳(추가한 곳)의 대표 담당자로 지정
  },
  actor: Actor,
): Promise<{ ok: true; ended: number; added: boolean; title: string | null; staff_employee_id: string | null; logged: boolean } | { error: string }> {
  const pv = await previewContactMove(admin, input.contactId, input.toVendorId)
  if ('error' in pv) return pv
  if (pv.blockers.length) return { error: pv.blockers[0] }
  if (input.mode === 'add' && pv.already) return { error: `이미 '${pv.to.name}' 소속입니다.` }
  if (input.mode === 'move' && pv.already && !pv.ends.length) return { error: `이미 '${pv.to.name}' 소속이고 끝낼 다른 소속이 없습니다.` }
  // 끝낼 소속을 골랐으면 그것만 (끝낼 수 있는 소속 안에서) — 겸임 중 한 곳만 옮기는 경우
  const ends = input.mode === 'move' && input.endIds ? pv.ends.filter(id => input.endIds!.includes(id)) : pv.ends
  if (input.mode === 'move' && input.endIds && !ends.length) return { error: '끝낼 소속을 하나 이상 골라 주세요 — 지금 소속을 모두 두려면 소속 추가(겸임)를 쓰세요.' }
  const title = cleanContactTitle(input.title ?? null)
  const at = pv.current.find(a => a.vendor_id === input.toVendorId) ?? null
  const staff = (input.staffEmployeeId ?? '').trim() || at?.staff_employee_id || null
  if (!at && !staff) return { error: '다올 담당(자사 영업 직원)을 골라 주세요.' }

  // ① 옮긴 곳의 소속(없으면 만든다) — 먼저 만들고 나서 이전 소속을 끝낸다(도중에 실패해도 소속이 하나도 없는 상태가 되지 않게)
  let added = false
  if (!at) {
    const { error } = await admin.from('contact_assignments').insert({
      contact_id: input.contactId, vendor_id: input.toVendorId, title, staff_employee_id: staff, started_at: today(),
    })
    if (error) return { error: `소속 추가 실패: ${error.message}` }
    added = true
  } else if (title && title !== (at.title ?? null)) {
    await changeAssignmentTitle(admin, input.toVendorId, input.contactId, title, actor)
  }
  // ② 옮김이면 이전 소속 종료
  let ended = 0
  if (input.mode === 'move' && ends.length) {
    const { error } = await admin.from('contact_assignments').update({ ended_at: today(), is_representative: false }).in('id', ends)
    if (error) return { error: `옮긴 곳 소속은 만들었지만 이전 소속을 끝내지 못했습니다: ${error.message}` }
    ended = ends.length
  }
  // 대표 담당자 지정 — 그 지점의 다른 대표는 내린다(거래처당 대표 1명)
  if (input.makeRepresentative) {
    await admin.from('contact_assignments').update({ is_representative: false })
      .eq('vendor_id', input.toVendorId).eq('is_representative', true).is('ended_at', null).neq('contact_id', input.contactId)
    await admin.from('contact_assignments').update({ is_representative: true })
      .eq('vendor_id', input.toVendorId).eq('contact_id', input.contactId).is('ended_at', null)
  }
  // ③ 이력 — 옮긴 곳과 떠난 곳 양쪽에(123 미적용이면 남지 않는다)
  const fromRows = pv.current.filter(a => ends.includes(a.assignment_id))
  const label = contactLabel(pv.contact.name, title ?? at?.title ?? fromRows[0]?.title ?? null)
  const base = {
    field: 'contact_move', old_name: input.mode === 'move' ? (fromRows.map(a => a.vendor_name).join(', ') || null) : null,
    new_name: `${label} → ${pv.to.name}${input.mode === 'add' ? ' (겸임)' : ''}`,
    detail: { contact_id: input.contactId, mode: input.mode, from_vendor_ids: fromRows.map(a => a.vendor_id), to_vendor_id: input.toVendorId },
  }
  let logged = await logChange(admin, { ...base, vendor_id: input.toVendorId }, actor)
  if (input.mode === 'move') for (const a of fromRows) logged = (await logChange(admin, { ...base, vendor_id: a.vendor_id }, actor)) && logged
  return { ok: true, ended, added, title: title ?? at?.title ?? null, staff_employee_id: staff, logged }
}

// ── 라. 직함 변경(117 이력) ──────────────────────────────
export async function changeAssignmentTitle(admin: SupabaseClient, vendorId: string, contactId: string, titleIn: string, actor: Actor): Promise<{ ok: true; changed: boolean } | { error: string }> {
  const title = cleanContactTitle(titleIn)
  if (!title) return { error: '직함을 적어 주세요.' }
  const { data: row, error } = await admin.from('contact_assignments').select('id, title').eq('vendor_id', vendorId).eq('contact_id', contactId).is('ended_at', null).limit(1).maybeSingle()
  if (error || !row) return { error: '이 지점의 현재 소속을 찾을 수 없습니다.' }
  const oldTitle = (row.title as string | null) ?? null
  if (oldTitle === title) return { ok: true, changed: false }
  const { error: ue } = await admin.from('contact_assignments').update({ title }).eq('id', row.id)
  if (ue) return { error: `직함 변경 실패: ${ue.message}` }
  // 변경 이력(117) — 미적용 환경이면 조용히 건너뛴다
  await admin.from('contact_assignment_changes').insert({
    assignment_id: row.id, contact_id: contactId, vendor_id: vendorId, field: 'title', old_value: oldTitle, new_value: title,
    changed_by: actor.id, changed_by_name: actor.name,
  })
  return { ok: true, changed: true }
}

// ── 은행 점포 대조(121) ──────────────────────────────────
export interface BankCheck {
  is_bank: boolean                 // 그 업체가 은행 점포 목록에 있는 은행인가
  found: boolean                   // 그 은행에 같은 이름의 점포가 있는가
  elsewhere: { group_name: string; display_name: string; address: string | null }[]   // 같은 이름의 점포가 있는 다른 은행
}

export async function bankBranchCheck(admin: SupabaseClient, groupName: string, branchIn: string): Promise<BankCheck> {
  const none: BankCheck = { is_bank: false, found: false, elsewhere: [] }
  const group = (groupName ?? '').trim()
  const branch = stripGroupPrefix(group, (branchIn ?? '').trim(), group).branch
  const key = branchKey(branch)
  if (!group || key.length < 2) return none
  const { count, error } = await admin.from('bank_branches').select('id', { count: 'exact', head: true }).eq('group_name', group).eq('is_current', true)
  if (error || !count) return none   // 표가 없거나(121 미적용) 은행이 아님
  const { data } = await admin.from('bank_branches').select('group_name, display_name, address').eq('is_current', true)
    .ilike('display_name', `${branch.replace(/\s+/g, '').slice(0, 2)}%`).limit(500)
  const same = (data ?? []).filter(b => branchKey(b.display_name as string) === key)
  const found = same.some(b => b.group_name === group)
  const seen = new Set<string>()
  const elsewhere = found ? [] : same.filter(b => b.group_name !== group && !seen.has(b.group_name as string) && seen.add(b.group_name as string))
    .slice(0, 4).map(b => ({ group_name: b.group_name as string, display_name: b.display_name as string, address: (b.address as string | null) ?? null }))
  return { is_bank: true, found, elsewhere }
}
