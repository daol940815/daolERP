import type { SupabaseClient } from '@supabase/supabase-js'
import { fetchAllRows } from '@/lib/fetch-all-rows'
import { isLegalTail } from '@/lib/vendor-group-names'
import { findVendorByFullName, vendorKey } from '@/lib/vendor-name-check'
import { foreignGroupOf, loadGroups, swapGroupPrefix, type GroupLite } from '@/lib/vendor-group-mismatch'
import { previewLabelSync, syncVendorLabels, type SyncPreview, type SyncResult } from '@/lib/vendor-relabel'

// ─────────────────────────────────────────────────────────
// 매출처 소속 업체 변경 (2026-12-17, 시안 docs/mockups/매출처_소속업체_재발방지_시안.html 3번 탭)
//
// 처음에 업체를 잘못 골라 등록한 매출처를 화면에서 고친다(전에는 방법이 없어 SQL로 고쳤다 — 2026-12-16 우리은행 장위지점).
// 바꾸는 것(모두 연결 · 해석 정보 — 주문 · 계산서 · 통장 원본은 건드리지 않는다):
//   ① vendors.group_id ② 매출처 이름(옛 업체명으로 시작하면 새 업체명으로) ③ 옛 이름(match_aliases) 중 고른 것 제거
//   ④ 주문 표기(erp_vendor_aliases) 하나를 새 표기로 ⑤ 상담일지의 업체 연결 ⑥ 옛 업체 쪽을 가리키는 상위 조직 · 위치 · 청구처 · 은행 점포 연결
// 저장된 주문 · 상담일지의 업체 · 지점 글자도 새 이름으로 따라간다(126, 2026-12-29 사용자 결정 — lib/vendor-relabel.ts. 전에는 저장 당시 글자 그대로였다).
// 이력: vendor_org_changes(field 'group', 123) — 123 미적용이면 변경은 되고 이력만 남지 않는다.
// ─────────────────────────────────────────────────────────

const squash = (s: string) => s.replace(/^\s*(\(주\)|㈜|주식회사)\s*/, '').replace(/\s+/g, '').toLowerCase()

// 주문에 찍히는 업체 / 지점 (lib/orders-portal.ts resolveVendorNames 와 같은 규칙)
export function displayOf(name: string, groupName: string | null): { bank: string; branch: string | null; alias: string } {
  if (!groupName) return { bank: name, branch: null, alias: name }
  let branch = name
  if (name.startsWith(groupName)) branch = name.slice(groupName.length).trim()
  if (name.startsWith(groupName) && isLegalTail(branch)) return { bank: groupName, branch: null, alias: name }
  return { bank: groupName, branch: branch || null, alias: [groupName, branch].filter(Boolean).join(' ') }
}

export interface GroupChangePreview {
  vendor: { id: string; name: string }
  from: GroupLite | null
  to: GroupLite | null
  suggested: GroupLite | null            // 이름이 가리키는 업체(어긋난 매출처일 때)
  new_name: string
  before: { bank: string; branch: string | null }
  after: { bank: string; branch: string | null } | null
  old_names: { name: string; remove_default: boolean; why: string }[]
  aliases: { id: string; erp_name: string; new_name: string | null; orders: number }[]
  consults: number
  clears: string[]
  orders: { total: number; live: string[] }
  blockers: string[]
  child_count: number                    // 하위 조직(아래 단계 모두) 수 — 있으면 "하위 조직도 함께" 를 켜야 바꿀 수 있다
  children: { id: string; name: string; new_name: string; blockers: string[] }[]   // 함께 옮길 하위 조직(켰을 때만)
  relabel: SyncPreview | null            // 함께 바뀔 주문 · 상담일지 글자(126, 이 매출처분 — 하위 조직은 실행 결과에 합산)
}

// 하위 조직 전체(아래 단계 모두, 위에서 아래 순서) — 120 미적용이면 없음
async function descendantsOf(admin: SupabaseClient, rootId: string): Promise<{ id: string; name: string }[]> {
  const out: { id: string; name: string }[] = []
  let level = [rootId]
  for (let depth = 0; depth < 8 && level.length; depth++) {
    const { data, error } = await admin.from('vendors').select('id, name, status').in('parent_vendor_id', level.slice(0, 200))
    if (error) break
    const rows = (data ?? []).filter(r => r.status !== 'merged' && !out.some(o => o.id === r.id) && r.id !== rootId)
    out.push(...rows.map(r => ({ id: r.id as string, name: r.name as string })))
    level = rows.map(r => r.id as string)
  }
  return out
}

interface ChangeScope { withChildren?: boolean; subtree?: Set<string> }   // subtree = 함께 옮기는 매출처들(서로를 가리키는 연결은 막지 않는다)

type VRow = {
  id: string; name: string; group_id: string | null; status: string | null; match_aliases: string[] | null
  parent_vendor_id?: string | null; location_vendor_id?: string | null; billing_vendor_id?: string | null; individual_contact_id?: string | null
}

async function loadVendor(admin: SupabaseClient, id: string): Promise<VRow | null> {
  const full = await admin.from('vendors')
    .select('id, name, group_id, status, match_aliases, parent_vendor_id, location_vendor_id, billing_vendor_id, individual_contact_id').eq('id', id).maybeSingle()
  if (!full.error) return (full.data as VRow | null) ?? null
  const plain = await admin.from('vendors').select('id, name, group_id, status, match_aliases').eq('id', id).maybeSingle()   // 114 · 115 · 120 미적용 환경
  return (plain.data as VRow | null) ?? null
}

export async function previewGroupChange(
  admin: SupabaseClient, vendorId: string, toGroupId: string | null, newNameIn?: string | null, scope: ChangeScope = {},
): Promise<GroupChangePreview | { error: string }> {
  const v = await loadVendor(admin, vendorId)
  if (!v || v.status === 'merged') return { error: '매출처를 찾을 수 없습니다.' }
  const groups = await loadGroups(admin)
  const from = groups.find(g => g.id === v.group_id) ?? null
  const suggested = foreignGroupOf(v.name, from, groups)
  const to = groups.find(g => g.id === (toGroupId ?? suggested?.id)) ?? null
  const blockers: string[] = []
  if (v.individual_contact_id) blockers.push('개인 고객 전용 매출처는 소속 업체를 바꿀 수 없습니다.')
  if (to && from && to.id === from.id) blockers.push('지금 소속 업체와 같습니다.')

  // 바꾼 뒤 이름: 옛 업체명으로 시작하면 새 업체명으로 바꿔 끼운다. 직접 준 이름이 있으면 그 이름
  const new_name = (newNameIn ?? '').trim() || (to && from ? swapGroupPrefix(v.name, from.name, to.name) : v.name)
  if (to) {
    const still = foreignGroupOf(new_name, to, groups)
    if (still) blockers.push(`바꾼 뒤 이름 '${new_name}'이(가) 또 다른 업체 '${still.name}'(으)로 시작합니다 — 이름을 고쳐 주세요.`)
    const dup = await findVendorByFullName(admin, new_name)
    if (dup && dup.id !== v.id) {
      blockers.push(`같은 이름의 매출처 '${dup.name}'이(가) 이미 있습니다${dup.via_alias ? `(옛 이름 ${dup.via_alias})` : ''} — 소속 업체를 바꾸지 말고 "다른 매출처와 합치기"를 쓰세요.`)
    }
  }

  // 하위 조직은 "하위 조직도 함께"를 켜면 같이 옮긴다. 이 매출처를 위치 · 청구처로 쓰는 곳(함께 옮기는 것 제외)이 있으면 막는다
  const inSub = scope.subtree ?? new Set<string>()
  const desc = inSub.size ? [] : await descendantsOf(admin, v.id)   // 하위 조직으로 불린 경우에는 다시 내려가지 않는다(맨 위에서 한 번에 구한다)
  const subtree = inSub.size ? inSub : new Set([v.id, ...desc.map(d => d.id)])
  const children: GroupChangePreview['children'] = []
  {
    const [loc, bill] = await Promise.all([
      admin.from('vendors').select('id, status').eq('location_vendor_id', v.id),
      admin.from('vendors').select('id, status').eq('billing_vendor_id', v.id),
    ])
    const outside = (r: { data: { id: unknown; status: unknown }[] | null; error: unknown }) =>
      r.error ? 0 : (r.data ?? []).filter(x => x.status !== 'merged' && !subtree.has(x.id as string)).length   // 하위 조직은 아래에서 따로 다룬다
    const nLoc = outside(loc), nBill = outside(bill)
    const parts = [nLoc ? `이 지점에 자리한 조직 ${nLoc}곳` : '', nBill ? `이 매출처를 청구처로 쓰는 곳 ${nBill}곳` : ''].filter(Boolean)
    if (parts.length) blockers.push(`${parts.join(' · ')}이 있어 소속 업체만 바꿀 수 없습니다 — 그 연결을 먼저 정리하거나 ERP 담당에게 요청하세요.`)
    if (desc.length && !scope.withChildren) {
      blockers.push(`하위 조직 ${desc.length}곳이 있습니다 — 아래 "하위 조직도 함께 옮기기"를 켜면 같이 바뀝니다.`)
    }
    if (desc.length && scope.withChildren && to) {
      for (const d of desc) {
        const cp = await previewGroupChange(admin, d.id, to.id, null, { subtree })
        if ('error' in cp) { children.push({ id: d.id, name: d.name, new_name: d.name, blockers: [cp.error] }); continue }
        // 이미 그 업체 소속인 하위 조직은 그대로 둔다
        const same = cp.from?.id === to.id
        children.push({ id: d.id, name: d.name, new_name: same ? d.name : cp.new_name, blockers: same ? [] : cp.blockers })
      }
      const bad = children.filter(c => c.blockers.length)
      if (bad.length) blockers.push(`하위 조직 ${bad.map(c => `'${c.name}'`).join(', ')}을(를) 함께 옮길 수 없습니다 — ${bad[0].blockers[0]}`)
    }
  }

  // 옛 이름 — 옛 업체명이 들어간 것 · 업체명 없는 지점 이름은 빼는 쪽이 기본
  const afterDisp = to ? displayOf(new_name, to.name) : null
  const branchKeys = new Set([afterDisp?.branch, from ? displayOf(v.name, from.name).branch : null].filter(Boolean).map(b => squash(b as string)))
  const old_names = (v.match_aliases ?? []).filter(a => a && vendorKey(a) !== vendorKey(new_name)).map(a => {
    if (from && squash(a).startsWith(squash(from.name))) return { name: a, remove_default: true, why: `옛 업체명(${from.name})이 들어간 이름 — 남겨 두면 진짜 ${a}을(를) 등록할 때 이 매출처로 이어집니다` }
    if (branchKeys.has(squash(a))) return { name: a, remove_default: true, why: '업체명 없는 지점 이름 — 다른 업체의 같은 지점명과 섞일 수 있습니다' }
    return { name: a, remove_default: false, why: '그대로 둡니다(계산서 상호 · 다른 이름)' }
  })

  // 주문 표기(ERP 별칭) — 옛 업체명으로 시작하는 것 중 하나를 새 표기로 바꾼다(새 표기가 비어 있을 때만). 나머지는 그대로 이 매출처에 붙어 있다
  const { data: al } = await admin.from('erp_vendor_aliases').select('id, erp_name').eq('alias_type', 'customer').eq('vendor_id', v.id)
  const aliasRows = (al ?? []) as { id: string; erp_name: string }[]
  const counts = new Map<string, number>()
  await Promise.all(aliasRows.map(async a => {
    const { count } = await admin.from('erp_orders').select('id', { count: 'exact', head: true }).eq('customer_alias_id', a.id)
    counts.set(a.id, count ?? 0)
  }))
  let renameId: string | null = null
  if (afterDisp && from) {
    // 먼저 '옛 업체명 + 지점명'(진짜 그 업체의 같은 지점과 겹칠 이름)을, 없으면 주문이 가장 많은 것을 바꾼다
    const trap = squash([from.name, afterDisp.branch].filter(Boolean).join(' '))
    const cands = aliasRows.filter(a => squash(a.erp_name).startsWith(squash(from.name)) && a.erp_name !== afterDisp.alias)
      .sort((x, y) => Number(squash(y.erp_name) === trap) - Number(squash(x.erp_name) === trap) || (counts.get(y.id) ?? 0) - (counts.get(x.id) ?? 0))
    if (cands.length && !aliasRows.some(a => a.erp_name === afterDisp.alias)) {
      const { data: taken } = await admin.from('erp_vendor_aliases').select('id').eq('alias_type', 'customer').eq('erp_name', afterDisp.alias).limit(1)
      if (!taken?.length) renameId = cands[0].id
    }
  }
  const aliases = aliasRows.map(a => ({ id: a.id, erp_name: a.erp_name, new_name: a.id === renameId ? afterDisp!.alias : null, orders: counts.get(a.id) ?? 0 }))

  // 상담일지의 업체 연결 · 비울 연결
  let consults = 0
  if (from) {
    const { count, error } = await admin.from('erp_consultations').select('id', { count: 'exact', head: true }).eq('vendor_id', v.id).eq('vendor_group_id', from.id)
    if (!error) consults = count ?? 0
  }
  const clears: string[] = []
  if (to) {
    const refs = [['상위 조직', v.parent_vendor_id], ['위치', v.location_vendor_id], ['청구처', v.billing_vendor_id]] as const
    for (const [label, id] of refs) {
      if (!id) continue
      const { data: r } = await admin.from('vendors').select('name, group_id').eq('id', id).maybeSingle()
      if (r && r.group_id !== to.id) clears.push(`${label} ${r.name}`)
    }
    const { data: bb, error: be } = await admin.from('bank_branches').select('group_name, display_name').eq('vendor_id', v.id).eq('is_current', true).limit(3)
    if (!be) for (const b of bb ?? []) if (b.group_name !== to.name) clears.push(`은행 점포 연결 ${b.group_name} ${b.display_name}`)
  }

  // 이미 저장된 주문 — 표기는 그대로 남는다. 진행 중(취소 아님) 주문 번호를 알려 준다
  const or = await fetchAllRows<{ order_no: string | null; canceled_at: string | null }>((f, t) =>
    admin.from('erp_orders').select('order_no, canceled_at').eq('vendor_id', v.id).order('order_date', { ascending: false }).range(f, t))
  const ords = 'error' in or ? [] : or.data
  return {
    vendor: { id: v.id, name: v.name }, from, to, suggested, new_name,
    before: (({ bank, branch }) => ({ bank, branch }))(displayOf(v.name, from?.name ?? null)),
    after: afterDisp ? { bank: afterDisp.bank, branch: afterDisp.branch } : null,
    old_names, aliases, consults, clears,
    orders: { total: ords.length, live: ords.filter(o => !o.canceled_at).map(o => o.order_no ?? '').filter(Boolean).slice(0, 8) },
    blockers,
    child_count: desc.length, children,
    relabel: afterDisp && !blockers.length ? await previewLabelSync(admin, v.id, { bank: afterDisp.bank, branch: afterDisp.branch }) : null,
  }
}

async function needsMove(admin: SupabaseClient, vendorId: string, toGroupId: string): Promise<boolean> {
  const { data } = await admin.from('vendors').select('group_id').eq('id', vendorId).maybeSingle()
  return !!data && data.group_id !== toGroupId
}

export async function applyGroupChange(
  admin: SupabaseClient, vendorId: string, toGroupId: string,
  opts: { reason: string; removeNames?: string[] | null; newName?: string | null; withChildren?: boolean },
  actor: { id: string | null; name: string | null },
  scope: ChangeScope = {},
): Promise<{ error: string } | { ok: true; name: string; group: GroupLite; renamed_alias: string | null; removed_names: string[]; logged: boolean; live_orders: string[]; children_moved: string[]; children_failed: string[]; relabel: SyncResult }> {
  const reason = (opts.reason ?? '').trim()
  if (reason.length < 2) return { error: '변경 사유를 적어 주세요.' }
  const pv = await previewGroupChange(admin, vendorId, toGroupId, opts.newName, scope.subtree ? scope : { withChildren: !!opts.withChildren })
  if ('error' in pv) return pv
  if (!pv.to) return { error: '바꿀 업체를 골라 주세요.' }
  if (pv.blockers.length) return { error: pv.blockers[0] }
  const v = await loadVendor(admin, vendorId)
  if (!v) return { error: '매출처를 찾을 수 없습니다.' }

  const removeSet = new Set((opts.removeNames ?? pv.old_names.filter(o => o.remove_default).map(o => o.name)).map(vendorKey))
  const kept = (v.match_aliases ?? []).filter(a => a && !removeSet.has(vendorKey(a)) && vendorKey(a) !== vendorKey(pv.new_name))
  const removed = (v.match_aliases ?? []).filter(a => a && removeSet.has(vendorKey(a)))

  // ① 매출처 — 소속 업체 · 이름 · 옛 이름 · 옛 업체 쪽 연결
  const patch: Record<string, unknown> = { group_id: pv.to.id, match_aliases: kept }
  if (pv.new_name !== v.name) patch.name = pv.new_name
  for (const [col, id] of [['parent_vendor_id', v.parent_vendor_id], ['location_vendor_id', v.location_vendor_id], ['billing_vendor_id', v.billing_vendor_id]] as const) {
    if (!id) continue
    const { data: r } = await admin.from('vendors').select('group_id').eq('id', id).maybeSingle()
    if (r && r.group_id !== pv.to.id) patch[col] = null
  }
  const { error: ue } = await admin.from('vendors').update(patch).eq('id', vendorId)
  if (ue) return { error: `변경 실패: ${ue.message}` }

  // ② 주문 표기 하나를 새 표기로(유일 제약에 걸리면 그대로 둔다)
  let renamedAlias: string | null = null
  const ra = pv.aliases.find(a => a.new_name)
  if (ra) {
    const { error } = await admin.from('erp_vendor_aliases').update({ erp_name: ra.new_name, updated_at: new Date().toISOString() }).eq('id', ra.id)
    if (!error) renamedAlias = ra.new_name
  }
  // ③ 상담일지의 업체 연결
  if (pv.from) await admin.from('erp_consultations').update({ vendor_group_id: pv.to.id }).eq('vendor_id', vendorId).eq('vendor_group_id', pv.from.id)
  // ④ 다른 은행 점포와의 연결은 푼다(121 — 표가 없으면 건너뜀)
  await admin.from('bank_branches').update({ vendor_id: null, linked_by: null, linked_at: null }).eq('vendor_id', vendorId).neq('group_name', pv.to.name)

  // ⑤ 이력 (123 미적용이면 남지 않는다)
  const { error: le } = await admin.from('vendor_org_changes').insert({
    vendor_id: vendorId, field: 'group', old_name: pv.from?.name ?? null, new_name: pv.to.name,
    changed_by: actor.id, changed_by_name: actor.name, reason,
    detail: { name_before: v.name, name_after: pv.new_name, removed_names: removed, renamed_alias: ra ? { from: ra.erp_name, to: ra.new_name } : null, cleared: pv.clears },
  })
  // ⑤-2 주문 · 상담일지의 업체 · 지점 글자를 새 소속 · 새 이름으로 (126)
  const relabel = await syncVendorLabels(admin, vendorId, { name: actor.name, employeeId: actor.id }, 'group')
  // ⑥ 하위 조직 — 위에서 아래 순서로 같은 변경(상위가 먼저 옮겨져 있어 상위 조직 연결은 그대로 남는다)
  const childrenMoved: string[] = [], childrenFailed: string[] = []
  const liveOrders = [...pv.orders.live]
  if (opts.withChildren && !scope.subtree && pv.children.length) {
    const subtree = new Set([vendorId, ...pv.children.map(c => c.id)])
    for (const c of pv.children) {
      if (c.new_name === c.name && !(await needsMove(admin, c.id, pv.to.id))) continue
      const r = await applyGroupChange(admin, c.id, pv.to.id, { reason: `${reason} (상위 조직 ${pv.new_name}과 함께)` }, actor, { subtree })
      if ('error' in r) childrenFailed.push(`${c.name}: ${r.error}`)
      else { childrenMoved.push(r.name); liveOrders.push(...r.live_orders); relabel.orders += r.relabel.orders; relabel.consultations += r.relabel.consultations }
    }
  }
  return { ok: true, name: pv.new_name, group: pv.to, renamed_alias: renamedAlias, removed_names: removed, logged: !le, live_orders: liveOrders, children_moved: childrenMoved, children_failed: childrenFailed, relabel }
}
