import type { SupabaseClient } from '@supabase/supabase-js'
import { branchOnly, hasPrepayContact } from '@/lib/prepay-owner'
import { fetchAllRows } from '@/lib/fetch-all-rows'
import { displayOf } from '@/lib/vendor-group-change'
import { findVendorByFullName, vendorKey } from '@/lib/vendor-name-check'
import { foreignGroupOf, loadGroups, type GroupLite } from '@/lib/vendor-group-mismatch'
import { syncVendorLabels, type SyncResult } from '@/lib/vendor-relabel'

// ─────────────────────────────────────────────────────────
// 매출처 상세 › 이름 · 연결 (2026-12-17, 기획서 docs/mockups/매출처_담당자_별칭_개편_기획서.html 6장 — 개편 2단계)
//
// "ERP 별칭"이라 부르던 것을 매출처 상세 한곳에서 본다. 화면 용어:
//   옛 이름 · 다른 이름 = vendors.match_aliases (이름 검사 · 계산서 자동 연결에 쓰인다)
//   주문 표기          = erp_vendor_aliases(alias_type customer) — 주문에 찍히는 "업체 + 지점" 글자와 매출처의 연결.
//                        매출 · 미수 집계(hub_vendor_summary · v_erp_order_receivable)와 선결제 원장(erp_prepayments.alias_id)이 여기에 매달린다.
// 조작: 다른 이름 추가 · 지우기 / 주문 표기 지우기(주문 · 원장이 하나도 없을 때만) / 다른 매출처로 옮기기(미리보기 + 사유).
//   해제(어디에도 안 붙임)는 없다 — 주문이 붙은 표기는 항상 어느 매출처에든 붙어 있어야 한다.
// 옮기기가 바꾸는 것(연결 정보 — 금액 · 품목은 건드리지 않는다. 옮겨 간 주문의 업체 · 지점 글자는 옮긴 매출처의 이름을 따라간다 — 126, 2026-12-29):
//   ① 표기의 매출처 연결 ② 그 표기를 쓰는 주문 중 주문처가 옮기기 전 매출처(또는 비어 있음)인 것의 주문처
//   → 그 주문의 매출 · 미수와 표기에 달린 선결제 원장(잔액)이 옮긴 매출처로 넘어간다.
// 이력: vendor_org_changes(field alias_move · alias_delete · alias_add · name, 123) — 미적용이면 조작은 되고 이력만 남지 않는다.
// ─────────────────────────────────────────────────────────

export interface Actor { id: string | null; name: string | null }

export interface LabelRow {
  id: string
  erp_name: string
  is_current: boolean          // 지금 이름에서 나오는 표기(새 주문이 쓰는 것)
  orders: number               // 이 표기를 쓰는 주문(취소 포함)
  live_orders: number
  foreign_orders: number       // 그중 주문처가 다른 매출처로 적힌 주문
  ledger_lines: number
  prepay_balance: number
  created_at: string | null
  can_delete: boolean
}
export interface StrayLabel {    // 이 매출처의 주문이 쓰는데 다른 매출처(또는 어디에도)에 붙어 있는 표기
  id: string
  erp_name: string
  linked: { id: string; name: string } | null
  orders: number
}
export interface NamesView {
  vendor: { id: string; name: string; group_name: string | null }
  current_label: string          // 새 주문에 찍힐 표기
  other_names: { name: string; origin: string | null }[]
  labels: LabelRow[]
  strays: StrayLabel[]
  history: { field: string; old_name: string | null; new_name: string | null; changed_by_name: string | null; changed_at: string; reason: string | null }[]
}

const HISTORY_FIELDS = ['name', 'group', 'alias_move', 'alias_delete', 'alias_add']

type VLite = { id: string; name: string; group_id: string | null; status: string | null; is_active: boolean | null; type: string | null; match_aliases: string[] | null }

async function loadVendorLite(admin: SupabaseClient, id: string): Promise<VLite | null> {
  const { data } = await admin.from('vendors').select('id, name, group_id, status, is_active, type, match_aliases').eq('id', id).maybeSingle()
  return (data as VLite | null) ?? null
}

async function isIndividualVendor(admin: SupabaseClient, id: string): Promise<boolean> {
  const { data, error } = await admin.from('vendors').select('individual_contact_id').eq('id', id).maybeSingle()   // 115 미적용이면 아님
  return !error && !!(data as { individual_contact_id?: string | null } | null)?.individual_contact_id
}

// 주문에 찍히는 표기 — lib/orders-portal.ts resolveVendorNames 와 같은 규칙(개인 고객 매출처는 이름 그대로)
function labelOf(v: { name: string }, group: GroupLite | null, individual: boolean): string {
  if (individual || !group) return v.name
  return displayOf(v.name, group.name).alias
}

type OrderLite = { id: string; vendor_id: string | null; customer_alias_id: string | null; canceled_at: string | null }

async function ordersByAlias(admin: SupabaseClient, aliasIds: string[]): Promise<OrderLite[]> {
  const out: OrderLite[] = []
  for (let i = 0; i < aliasIds.length; i += 100) {
    const ch = aliasIds.slice(i, i + 100)
    const r = await fetchAllRows<OrderLite>((f, t) =>
      admin.from('erp_orders').select('id, vendor_id, customer_alias_id, canceled_at').in('customer_alias_id', ch).order('id').range(f, t))
    if (!('error' in r)) out.push(...r.data)
  }
  return out
}

type LedgerLite = { alias_id: string; entry_type: string; amount: number | null }
async function ledgerByAlias(admin: SupabaseClient, aliasIds: string[]): Promise<LedgerLite[]> {
  const out: LedgerLite[] = []
  const pc = await hasPrepayContact(admin)   // 지점 잔액 — 고객 개인 선결제(1320)는 빼고
  for (let i = 0; i < aliasIds.length; i += 100) {
    const ch = aliasIds.slice(i, i + 100)
    const r = await fetchAllRows<LedgerLite>((f, t) =>
      branchOnly(admin.from('erp_prepayments').select('alias_id, entry_type, amount').eq('direction', 'customer').in('alias_id', ch), pc).order('id').range(f, t))
    if (!('error' in r)) out.push(...r.data)
  }
  return out
}

export async function loadVendorNames(admin: SupabaseClient, vendorId: string): Promise<NamesView | { error: string }> {
  const v = await loadVendorLite(admin, vendorId)
  if (!v || v.status === 'merged') return { error: '매출처를 찾을 수 없습니다.' }
  const [groups, individual] = await Promise.all([loadGroups(admin), isIndividualVendor(admin, vendorId)])
  const group = groups.find(g => g.id === v.group_id) ?? null
  const current = labelOf(v, group, individual)

  const { data: al } = await admin.from('erp_vendor_aliases').select('*').eq('alias_type', 'customer').eq('vendor_id', vendorId)
  const aliasRows = ((al ?? []) as { id: string; erp_name: string; created_at?: string | null; merged_into_alias_id?: string | null }[])
    .filter(a => !a.merged_into_alias_id)
  const ids = aliasRows.map(a => a.id)
  const [orders, ledger, ownOrders] = await Promise.all([
    ordersByAlias(admin, ids),
    ledgerByAlias(admin, ids),
    fetchAllRows<OrderLite>((f, t) =>
      admin.from('erp_orders').select('id, vendor_id, customer_alias_id, canceled_at').eq('vendor_id', vendorId).order('id').range(f, t)),
  ])

  const labels: LabelRow[] = aliasRows.map(a => {
    const os = orders.filter(o => o.customer_alias_id === a.id)
    const ls = ledger.filter(l => l.alias_id === a.id)
    return {
      id: a.id, erp_name: a.erp_name, is_current: a.erp_name === current,
      orders: os.length, live_orders: os.filter(o => !o.canceled_at).length,
      foreign_orders: os.filter(o => o.vendor_id && o.vendor_id !== vendorId).length,
      ledger_lines: ls.length,
      prepay_balance: ls.reduce((s, l) => s + (l.entry_type === 'deposit' ? 1 : -1) * Number(l.amount ?? 0), 0),
      created_at: a.created_at ?? null,
      can_delete: os.length === 0 && ls.length === 0,
    }
  }).sort((x, y) => Number(y.is_current) - Number(x.is_current) || y.orders - x.orders || x.erp_name.localeCompare(y.erp_name, 'ko'))

  // 이 매출처가 주문처인 주문이 쓰는 표기 중 이 매출처에 붙어 있지 않은 것
  const strays: StrayLabel[] = []
  {
    const mine = new Set(ids)
    const cnt = new Map<string, number>()
    for (const o of 'error' in ownOrders ? [] : ownOrders.data) {
      if (!o.customer_alias_id || mine.has(o.customer_alias_id)) continue
      cnt.set(o.customer_alias_id, (cnt.get(o.customer_alias_id) ?? 0) + 1)
    }
    const sid = Array.from(cnt.keys())
    if (sid.length) {
      const { data: sa } = await admin.from('erp_vendor_aliases').select('id, erp_name, vendor_id').in('id', sid.slice(0, 100))
      const vids = Array.from(new Set((sa ?? []).map(a => a.vendor_id as string | null).filter(Boolean))) as string[]
      const { data: vs } = vids.length ? await admin.from('vendors').select('id, name').in('id', vids) : { data: [] as { id: string; name: string }[] }
      const vn = new Map((vs ?? []).map(x => [x.id as string, x.name as string]))
      for (const a of sa ?? []) {
        strays.push({
          id: a.id as string, erp_name: a.erp_name as string,
          linked: a.vendor_id ? { id: a.vendor_id as string, name: vn.get(a.vendor_id as string) ?? '' } : null,
          orders: cnt.get(a.id as string) ?? 0,
        })
      }
    }
  }

  // 변경 이력(123 — 미적용이면 상위 조직 · 위치 줄만 있고 여기 해당 줄은 없다)
  const { data: ch } = await admin.from('vendor_org_changes').select('*').eq('vendor_id', vendorId).in('field', HISTORY_FIELDS)
    .order('changed_at', { ascending: false }).limit(50)
  const history = ((ch ?? []) as Record<string, unknown>[]).map(c => ({
    field: c.field as string, old_name: (c.old_name as string | null) ?? null, new_name: (c.new_name as string | null) ?? null,
    changed_by_name: (c.changed_by_name as string | null) ?? null, changed_at: (c.changed_at as string | null) ?? '', reason: (c.reason as string | null) ?? null,
  }))
  const originOf = (name: string): string | null => {
    const h = history.find(c => (c.field === 'name' && c.old_name === name) || (c.field === 'alias_add' && c.new_name === name))
    if (!h) return null
    return `${h.field === 'name' ? '이름 변경' : '추가'} ${h.changed_at.slice(0, 10)}${h.changed_by_name ? ` ${h.changed_by_name}` : ''}`
  }
  return {
    vendor: { id: v.id, name: v.name, group_name: group?.name ?? null },
    current_label: current,
    other_names: (v.match_aliases ?? []).filter(Boolean).map(name => ({ name, origin: originOf(name) })),
    labels, strays, history,
  }
}

async function log(admin: SupabaseClient, row: Record<string, unknown>, actor: Actor): Promise<boolean> {
  const { error } = await admin.from('vendor_org_changes').insert({ ...row, changed_by: actor.id, changed_by_name: actor.name })
  return !error
}

/** 이름 변경 이력 한 줄(매출처 상세의 이름 수정에서 부른다). 123 미적용이면 false */
export async function logNameChange(admin: SupabaseClient, vendorId: string, before: string, after: string, actor: Actor): Promise<boolean> {
  return log(admin, { vendor_id: vendorId, field: 'name', old_name: before, new_name: after }, actor)
}

// ── 옛 이름 · 다른 이름 ─────────────────────────────────
export async function addOtherName(admin: SupabaseClient, vendorId: string, nameIn: string, actor: Actor): Promise<{ ok: true; logged: boolean } | { error: string }> {
  const name = (nameIn ?? '').replace(/\s+/g, ' ').trim()
  if (name.length < 2) return { error: '추가할 이름을 2글자 이상 적어 주세요.' }
  if (name.length > 80) return { error: '이름이 너무 깁니다(80자 이내).' }
  const v = await loadVendorLite(admin, vendorId)
  if (!v || v.status === 'merged') return { error: '매출처를 찾을 수 없습니다.' }
  const key = vendorKey(name)
  if (key === vendorKey(v.name)) return { error: '지금 이름과 같습니다.' }
  if ((v.match_aliases ?? []).some(a => vendorKey(a) === key)) return { error: '이미 있는 이름입니다.' }
  // 다른 매출처가 쓰는 이름이면 막는다(이름 검사가 그쪽으로 이어진다)
  const dup = await findVendorByFullName(admin, name)
  if (dup && dup.id !== vendorId) {
    return { error: `'${name}'은(는) 매출처 '${dup.name}'${dup.via_alias ? '의 옛 이름 · 다른 이름' : '의 이름'}으로 쓰이고 있어 추가할 수 없습니다.` }
  }
  // 다른 업체명으로 시작하는 이름은 받지 않는다 — 남겨 두면 그 업체의 같은 이름 지점을 등록할 때 이 매출처로 이어진다(2026-12-16 사고)
  const groups = await loadGroups(admin)
  const own = groups.find(g => g.id === v.group_id) ?? null
  const foreign = own ? foreignGroupOf(name, own, groups) : null
  if (own && foreign) {
    return { error: `'${name}'은(는) 다른 업체 '${foreign.name}'(으)로 시작합니다(이 매출처의 소속 업체: ${own.name}) — 추가하면 ${foreign.name}의 같은 이름 지점을 등록할 때 이 매출처로 이어집니다.` }
  }
  const { error } = await admin.from('vendors').update({ match_aliases: [...(v.match_aliases ?? []).filter(Boolean), name] }).eq('id', vendorId)
  if (error) return { error: `저장 실패: ${error.message}` }
  const logged = await log(admin, { vendor_id: vendorId, field: 'alias_add', new_name: name, detail: { kind: 'other_name' } }, actor)
  return { ok: true, logged }
}

export async function removeOtherName(admin: SupabaseClient, vendorId: string, name: string, actor: Actor): Promise<{ ok: true; logged: boolean } | { error: string }> {
  const v = await loadVendorLite(admin, vendorId)
  if (!v || v.status === 'merged') return { error: '매출처를 찾을 수 없습니다.' }
  const cur = (v.match_aliases ?? []).filter(Boolean)
  if (!cur.includes(name)) return { error: '이미 지워진 이름입니다. 화면을 새로 고쳐 주세요.' }
  const { error } = await admin.from('vendors').update({ match_aliases: cur.filter(a => a !== name) }).eq('id', vendorId)
  if (error) return { error: `저장 실패: ${error.message}` }
  const logged = await log(admin, { vendor_id: vendorId, field: 'alias_delete', old_name: name, detail: { kind: 'other_name' } }, actor)
  return { ok: true, logged }
}

// ── 주문 표기 ───────────────────────────────────────────
type AliasRow = { id: string; alias_type: string; erp_name: string; vendor_id: string | null; merged_into_alias_id?: string | null }
async function loadAlias(admin: SupabaseClient, id: string): Promise<AliasRow | null> {
  const { data } = await admin.from('erp_vendor_aliases').select('*').eq('id', id).maybeSingle()
  return (data as AliasRow | null) ?? null
}

/** 그 표기를 "지금 이름"으로 쓰는 매출처(이름 주인) — 그 매출처에 새 주문을 넣으면 이 표기가 다시 쓰인다 */
async function labelOwners(admin: SupabaseClient, erpName: string, groups: GroupLite[]): Promise<{ id: string; name: string }[]> {
  const r = await fetchAllRows<Record<string, unknown>>((f, t) => admin.from('vendors').select('*').neq('status', 'merged').order('id').range(f, t))
  if ('error' in r) return []
  const gById = new Map(groups.map(g => [g.id, g]))
  const out: { id: string; name: string }[] = []
  for (const v of r.data) {
    if (v.type === 'vendor') continue
    const g = v.group_id ? gById.get(v.group_id as string) ?? null : null
    if (labelOf({ name: v.name as string }, g, !!v.individual_contact_id) === erpName) out.push({ id: v.id as string, name: v.name as string })
  }
  return out
}

export interface LabelMovePreview {
  label: { id: string; erp_name: string }
  from: { id: string; name: string } | null
  to: { id: string; name: string; group_name: string | null }
  orders: { total: number; live: number; of_from: number; of_to: number; of_other: number; unset: number }
  moves_orders: number          // 주문처가 함께 바뀌는 주문 수
  ledger_lines: number
  prepay_balance: number
  warnings: string[]
  blockers: string[]
}

export async function previewLabelMove(admin: SupabaseClient, aliasId: string, toVendorId: string): Promise<LabelMovePreview | { error: string }> {
  const a = await loadAlias(admin, aliasId)
  if (!a || a.alias_type !== 'customer') return { error: '주문 표기를 찾을 수 없습니다.' }
  const [to, from, groups] = await Promise.all([
    loadVendorLite(admin, toVendorId),
    a.vendor_id ? loadVendorLite(admin, a.vendor_id) : Promise.resolve(null),
    loadGroups(admin),
  ])
  if (!to) return { error: '옮길 매출처를 찾을 수 없습니다.' }
  const blockers: string[] = []
  const warnings: string[] = []
  if (a.merged_into_alias_id) blockers.push('다른 표기에 합쳐진 표기라 옮길 수 없습니다.')
  if (to.status === 'merged') blockers.push(`'${to.name}'은(는) 다른 매출처에 병합된 매출처입니다.`)
  if (to.type === 'vendor') blockers.push(`'${to.name}'은(는) 매입처입니다 — 매출처로만 옮길 수 있습니다.`)
  if (to.is_active === false) blockers.push(`'${to.name}'이(가) 비활성입니다 — 먼저 다시 활성으로 바꾸세요.`)
  if (a.vendor_id && a.vendor_id === to.id) blockers.push('이미 이 매출처에 붙어 있습니다.')

  // 이름 주인 — 이 표기가 어떤 매출처의 지금 이름에서 나오는 것이면 그 매출처에만 붙어 있어야 한다
  const owners = await labelOwners(admin, a.erp_name, groups)
  if (owners.length && !owners.some(o => o.id === to.id)) {
    const o = owners[0]
    blockers.push(a.vendor_id === o.id
      ? `'${a.erp_name}'은(는) '${o.name}'의 지금 이름에서 나오는 표기입니다 — 옮겨도 '${o.name}'에 주문을 넣으면 다시 이 표기가 쓰여 옮긴 매출처로 잡힙니다. 매출처 자체가 같은 곳이면 "다른 매출처와 합치기"를 쓰세요.`
      : `'${a.erp_name}'은(는) 매출처 '${o.name}'의 이름에서 나오는 표기입니다 — '${o.name}'(으)로만 옮길 수 있습니다.`)
  }

  const [os, ls] = await Promise.all([ordersByAlias(admin, [a.id]), ledgerByAlias(admin, [a.id])])
  const of_from = from ? os.filter(o => o.vendor_id === from.id).length : 0
  const of_to = os.filter(o => o.vendor_id === to.id).length
  const unset = os.filter(o => !o.vendor_id).length
  const of_other = os.length - of_from - of_to - unset
  if (from && of_from > 0 && of_to > 0) {
    warnings.push(`'${from.name}'과(와) '${to.name}'의 주문이 이 표기를 함께 쓰고 있습니다 — 옮기면 '${from.name}' 주문 ${of_from}건도 '${to.name}'(으)로 넘어갑니다. 그 주문을 남겨야 하면 옮기지 말고 ERP 담당에게 요청하세요.`)
  }
  if (of_other > 0) warnings.push(`주문처가 또 다른 매출처로 적힌 주문 ${of_other}건이 이 표기를 쓰고 있습니다 — 그 주문의 주문처 칸은 그대로 두지만 매출 · 미수 집계는 표기를 따라 '${to.name}'(으)로 잡힙니다.`)
  const balance = ls.reduce((s, l) => s + (l.entry_type === 'deposit' ? 1 : -1) * Number(l.amount ?? 0), 0)
  return {
    label: { id: a.id, erp_name: a.erp_name },
    from: from ? { id: from.id, name: from.name } : null,
    to: { id: to.id, name: to.name, group_name: groups.find(g => g.id === to.group_id)?.name ?? null },
    orders: { total: os.length, live: os.filter(o => !o.canceled_at).length, of_from, of_to, of_other, unset },
    moves_orders: of_from + unset,
    ledger_lines: ls.length, prepay_balance: balance,
    warnings, blockers,
  }
}

export async function applyLabelMove(
  admin: SupabaseClient, aliasId: string, toVendorId: string, reasonIn: string, actor: Actor,
): Promise<{ ok: true; logged: boolean; moved_orders: number; preview: LabelMovePreview; relabel: SyncResult | null } | { error: string }> {
  const reason = (reasonIn ?? '').trim()
  if (reason.length < 2) return { error: '옮기는 사유를 적어 주세요.' }
  const pv = await previewLabelMove(admin, aliasId, toVendorId)
  if ('error' in pv) return pv
  if (pv.blockers.length) return { error: pv.blockers[0] }

  // ① 표기의 매출처 연결
  const { error: ue } = await admin.from('erp_vendor_aliases').update({ vendor_id: toVendorId, updated_at: new Date().toISOString() }).eq('id', aliasId)
  if (ue) return { error: `옮기기 실패: ${ue.message}` }
  // ② 그 표기를 쓰는 주문 중 주문처가 옮기기 전 매출처 · 비어 있는 것의 주문처 (주문의 업체 · 지점 글자는 그대로)
  let moved = 0
  if (pv.from) {
    const { data, error } = await admin.from('erp_orders').update({ vendor_id: toVendorId }).eq('customer_alias_id', aliasId).eq('vendor_id', pv.from.id).select('id')
    if (error) {
      await admin.from('erp_vendor_aliases').update({ vendor_id: pv.from.id }).eq('id', aliasId)   // 되돌림
      return { error: `주문의 주문처를 옮기지 못해 되돌렸습니다: ${error.message}` }
    }
    moved += (data ?? []).length
  }
  {
    const { data } = await admin.from('erp_orders').update({ vendor_id: toVendorId }).eq('customer_alias_id', aliasId).is('vendor_id', null).select('id')
    moved += (data ?? []).length
  }
  // ③ 이력 — 양쪽 매출처에 한 줄씩(어느 쪽 상세에서 봐도 보이게)
  const detail = { alias_id: aliasId, orders: pv.orders, moved_orders: moved, ledger_lines: pv.ledger_lines, prepay_balance: pv.prepay_balance, from_vendor_id: pv.from?.id ?? null, to_vendor_id: pv.to.id }
  const base = { field: 'alias_move', old_vendor_id: pv.from?.id ?? null, new_vendor_id: pv.to.id, old_name: pv.from?.name ?? '(미연결)', new_name: `${pv.to.name} ← ${pv.label.erp_name}`, reason, detail }
  let logged = await log(admin, { ...base, vendor_id: pv.to.id }, actor)
  if (pv.from) logged = (await log(admin, { ...base, vendor_id: pv.from.id }, actor)) && logged
  // ④ 옮겨 간 주문의 업체 · 지점 글자를 옮긴 매출처의 이름으로 (126)
  const relabel = moved ? await syncVendorLabels(admin, toVendorId, { name: actor.name, employeeId: actor.id }, 'alias_move') : null
  return { ok: true, logged, moved_orders: moved, preview: pv, relabel }
}

export async function deleteLabel(admin: SupabaseClient, aliasId: string, actor: Actor): Promise<{ ok: true; logged: boolean } | { error: string }> {
  const a = await loadAlias(admin, aliasId)
  if (!a || a.alias_type !== 'customer') return { error: '주문 표기를 찾을 수 없습니다.' }
  // 주문 · 선결제 원장이 하나라도 있으면 지우지 않는다(원장은 표기를 지우면 함께 지워진다 — ON DELETE CASCADE)
  const [o, p, m] = await Promise.all([
    admin.from('erp_orders').select('id', { count: 'exact', head: true }).eq('customer_alias_id', aliasId),
    admin.from('erp_prepayments').select('id', { count: 'exact', head: true }).eq('alias_id', aliasId),
    admin.from('erp_vendor_aliases').select('id', { count: 'exact', head: true }).eq('merged_into_alias_id', aliasId),
  ])
  if (o.error || p.error) return { error: `확인 실패: ${(o.error ?? p.error)!.message}` }
  if ((o.count ?? 0) > 0 || (p.count ?? 0) > 0) {
    return { error: `'${a.erp_name}'에는 ${[(o.count ?? 0) ? `주문 ${o.count}건` : '', (p.count ?? 0) ? `선결제 원장 ${p.count}줄` : ''].filter(Boolean).join(' · ')}이 붙어 있어 지울 수 없습니다 — 잘못 붙은 것이면 "다른 매출처로 옮기기"를 쓰세요.` }
  }
  if (!m.error && (m.count ?? 0) > 0) return { error: '다른 표기가 이 표기로 합쳐져 있어 지울 수 없습니다.' }
  const { error } = await admin.from('erp_vendor_aliases').delete().eq('id', aliasId)
  if (error) return { error: `지우기 실패: ${error.message}` }
  const logged = a.vendor_id
    ? await log(admin, { vendor_id: a.vendor_id, field: 'alias_delete', old_name: a.erp_name, detail: { kind: 'label', alias_id: aliasId } }, actor)
    : false
  return { ok: true, logged }
}

// ── 미연결 표기 (점검) — 어느 매출처에도 안 붙었는데 주문 · 선결제 원장이 달린 표기 ──────────
export interface UnlinkedLabel { id: string; erp_name: string; orders: number; live_orders: number; ledger_lines: number; last_order_date: string | null }

export async function loadUnlinkedLabels(admin: SupabaseClient): Promise<UnlinkedLabel[]> {
  const r = await fetchAllRows<{ id: string; erp_name: string; merged_into_alias_id?: string | null }>((f, t) =>
    admin.from('erp_vendor_aliases').select('*').eq('alias_type', 'customer').is('vendor_id', null).order('id').range(f, t))
  if ('error' in r) return []
  const rows = r.data.filter(a => !a.merged_into_alias_id)
  if (!rows.length) return []
  const want = new Set(rows.map(a => a.id))
  // 미연결 표기가 많을 수 있어(옛 ERP 엑셀의 흔적) 주문 쪽에서 거꾸로 센다
  const [or, lr] = await Promise.all([
    fetchAllRows<{ customer_alias_id: string | null; canceled_at: string | null; order_date: string | null }>((f, t) =>
      admin.from('erp_orders').select('customer_alias_id, canceled_at, order_date').not('customer_alias_id', 'is', null).order('id').range(f, t)),
    fetchAllRows<{ alias_id: string }>((f, t) =>
      admin.from('erp_prepayments').select('alias_id').eq('direction', 'customer').order('id').range(f, t)),
  ])
  const stat = new Map<string, { orders: number; live: number; ledger: number; last: string | null }>()
  const get = (id: string) => { let s = stat.get(id); if (!s) { s = { orders: 0, live: 0, ledger: 0, last: null }; stat.set(id, s) } return s }
  for (const o of 'error' in or ? [] : or.data) {
    if (!o.customer_alias_id || !want.has(o.customer_alias_id)) continue
    const s = get(o.customer_alias_id); s.orders++; if (!o.canceled_at) s.live++
    if (o.order_date && (!s.last || o.order_date > s.last)) s.last = o.order_date
  }
  for (const l of 'error' in lr ? [] : lr.data) if (want.has(l.alias_id)) get(l.alias_id).ledger++
  return rows.filter(a => stat.has(a.id)).map(a => {
    const s = stat.get(a.id)!
    return { id: a.id, erp_name: a.erp_name, orders: s.orders, live_orders: s.live, ledger_lines: s.ledger, last_order_date: s.last }
  }).sort((x, y) => (y.last_order_date ?? '').localeCompare(x.last_order_date ?? '') || y.orders - x.orders)
}
