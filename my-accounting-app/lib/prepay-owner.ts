import type { SupabaseClient } from '@supabase/supabase-js'
import { fetchAllRows } from '@/lib/fetch-all-rows'

// ─────────────────────────────────────────────────────────
// 고객 개인 선결제 (1320, 2026-12-29 사용자 결정 — 시안 docs/mockups/선결제_사용창_시안.html · 선결제_고객개인_적립_시안.html · 선결제_고객개인_원장표시_시안.html)
//   erp_prepayments.contact_id — 비어 있으면 지점 선결제, 채워져 있으면 그 고객 개인 선결제.
//   · 지점 잔액을 읽는 코드는 반드시 contact_id 가 빈 줄만 합산한다 → 조회에 branchOnly() 를 거칠 것(select '*' 면 isBranchRow 로 거른다).
//   · 개인 잔액은 contact_id 로 합산한다 — 어느 지점(별칭) 줄이든 상관없다(고객이 지점을 옮겨도 따라간다).
//   · 개인 선결제는 그 고객이 고객 칸에 있는 주문(erp_orders.contact_id)에서만 쓴다.
//   · 받는 방식은 그대로(주문서의 품명 '선결제' 줄). 누구 것인지는 주문 1건에 한 번 — erp_orders.prepay_contact_id.
// 1320 미적용 환경에서는 전부 지점 선결제로 동작한다(칸이 없으면 거르지 않는다).
// ─────────────────────────────────────────────────────────
export const MIGRATION_1320_MSG = '1320 마이그레이션(고객 개인 선결제)이 아직 적용되지 않았습니다. SQL 편집기에서 실행해주세요.'

let ready = false   // 한 번 확인되면 다시 묻지 않는다(칸이 생긴 뒤 사라지지 않는다)
export async function hasPrepayContact(admin: SupabaseClient): Promise<boolean> {
  if (ready) return true
  const { error } = await admin.from('erp_prepayments').select('contact_id').limit(1)
  ready = !error
  return ready
}

// 지점 선결제만 — 조회 빌더에 붙인다. on = hasPrepayContact 결과
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function branchOnly<Q>(q: Q, on: boolean): Q { return on ? (q as any).is('contact_id', null) : q }
export const isBranchRow = (r: { contact_id?: string | null }) => !r.contact_id

export interface ContactPrepay { contact_id: string; deposit: number; deduction: number; balance: number }
export async function contactPrepayBalance(admin: SupabaseClient, contactId: string | null | undefined): Promise<ContactPrepay | null> {
  if (!contactId || !(await hasPrepayContact(admin))) return null
  const r = await fetchAllRows<{ entry_type: string; amount: number | null }>((f, t) =>
    admin.from('erp_prepayments').select('entry_type, amount').eq('direction', 'customer').eq('contact_id', contactId).order('id').range(f, t))
  if ('error' in r) return null
  const out: ContactPrepay = { contact_id: contactId, deposit: 0, deduction: 0, balance: 0 }
  for (const e of r.data) { const a = Number(e.amount ?? 0); if (e.entry_type === 'deposit') out.deposit += a; else out.deduction += a }
  out.balance = out.deposit - out.deduction
  return out
}

// 고객 개인 선결제 원장 (고객 상세 › 개인 선결제 탭) — 일자 순, 주문번호 · 지점 이름 포함
export interface ContactPrepayRow {
  id: string; entry_date: string; entry_type: 'deposit' | 'deduction'; amount: number; memo: string | null
  order_id: string | null; order_no: string | null; vendor_id: string | null; vendor_name: string | null; balance: number
}
export async function loadContactPrepayLedger(admin: SupabaseClient, contactId: string): Promise<{ ready: boolean; rows: ContactPrepayRow[]; deposit: number; deduction: number; balance: number }> {
  const empty = { ready: false, rows: [] as ContactPrepayRow[], deposit: 0, deduction: 0, balance: 0 }
  if (!(await hasPrepayContact(admin))) return empty
  const r = await fetchAllRows<{ id: string; entry_date: string; entry_type: 'deposit' | 'deduction'; amount: number | null; memo: string | null; order_id: string | null; alias_id: string; created_at: string | null }>((f, t) =>
    admin.from('erp_prepayments').select('id, entry_date, entry_type, amount, memo, order_id, alias_id, created_at').eq('direction', 'customer').eq('contact_id', contactId).order('id').range(f, t))
  if ('error' in r) return empty
  const rows = r.data.slice().sort((a, b) => a.entry_date.localeCompare(b.entry_date) || (a.entry_type === b.entry_type ? String(a.created_at ?? '').localeCompare(String(b.created_at ?? '')) : a.entry_type === 'deposit' ? -1 : 1))
  const orderIds = Array.from(new Set(rows.map(x => x.order_id).filter((x): x is string => !!x)))
  const aliasIds = Array.from(new Set(rows.map(x => x.alias_id)))
  const orderNo = new Map<string, { no: string | null; vendor_id: string | null }>()
  for (let i = 0; i < orderIds.length; i += 150) {
    const { data } = await admin.from('erp_orders').select('id, order_no, vendor_id').in('id', orderIds.slice(i, i + 150))
    for (const o of data ?? []) orderNo.set(o.id as string, { no: (o.order_no as string | null) ?? null, vendor_id: (o.vendor_id as string | null) ?? null })
  }
  const aliasVendor = new Map<string, string | null>()
  for (let i = 0; i < aliasIds.length; i += 150) {
    const { data } = await admin.from('erp_vendor_aliases').select('id, vendor_id').in('id', aliasIds.slice(i, i + 150))
    for (const a of data ?? []) aliasVendor.set(a.id as string, (a.vendor_id as string | null) ?? null)
  }
  const vendorIds = Array.from(new Set([...Array.from(orderNo.values()).map(o => o.vendor_id), ...Array.from(aliasVendor.values())].filter((x): x is string => !!x)))
  const vname = new Map<string, string>()
  for (let i = 0; i < vendorIds.length; i += 150) {
    const { data } = await admin.from('vendors').select('id, name').in('id', vendorIds.slice(i, i + 150))
    for (const v of data ?? []) vname.set(v.id as string, v.name as string)
  }
  let bal = 0, deposit = 0, deduction = 0
  const out: ContactPrepayRow[] = rows.map(x => {
    const a = Number(x.amount ?? 0)
    if (x.entry_type === 'deposit') { bal += a; deposit += a } else { bal -= a; deduction += a }
    const o = x.order_id ? orderNo.get(x.order_id) : undefined
    const vid = o?.vendor_id ?? aliasVendor.get(x.alias_id) ?? null
    return { id: x.id, entry_date: x.entry_date, entry_type: x.entry_type, amount: a, memo: x.memo, order_id: x.order_id, order_no: o?.no ?? null, vendor_id: vid, vendor_name: vid ? vname.get(vid) ?? null : null, balance: bal }
  })
  return { ready: true, rows: out, deposit, deduction, balance: bal }
}

// 지점 상세 › 선결제 내역 — 이 지점에서 받았거나 이 지점 주문에 쓴 개인 선결제가 있는 고객별 요약(잔액은 그 고객의 전체 개인 잔액)
export interface VendorContactPrepay { contact_id: string; name: string; title: string | null; here: boolean; home: string | null; deposit: number; deduction: number; balance: number; last: string | null }
export async function loadVendorContactPrepay(admin: SupabaseClient, vendorId: string, aliasIds: string[]): Promise<VendorContactPrepay[]> {
  if (!aliasIds.length || !(await hasPrepayContact(admin))) return []
  const ids = new Set<string>()
  for (let i = 0; i < aliasIds.length; i += 100) {
    const r = await fetchAllRows<{ contact_id: string }>((f, t) =>
      admin.from('erp_prepayments').select('contact_id').eq('direction', 'customer').in('alias_id', aliasIds.slice(i, i + 100)).not('contact_id', 'is', null).order('id').range(f, t))
    if (!('error' in r)) for (const x of r.data) ids.add(x.contact_id)
  }
  if (!ids.size) return []
  const cids = Array.from(ids)
  const stat = new Map<string, { deposit: number; deduction: number; last: string | null }>()
  for (let i = 0; i < cids.length; i += 100) {
    const r = await fetchAllRows<{ contact_id: string; entry_type: string; amount: number | null; entry_date: string }>((f, t) =>
      admin.from('erp_prepayments').select('contact_id, entry_type, amount, entry_date').eq('direction', 'customer').in('contact_id', cids.slice(i, i + 100)).order('id').range(f, t))
    if ('error' in r) continue
    for (const e of r.data) {
      const s = stat.get(e.contact_id) ?? { deposit: 0, deduction: 0, last: null }
      if (e.entry_type === 'deposit') s.deposit += Number(e.amount ?? 0); else s.deduction += Number(e.amount ?? 0)
      if (!s.last || e.entry_date > s.last) s.last = e.entry_date
      stat.set(e.contact_id, s)
    }
  }
  const [{ data: cs }, { data: as }] = await Promise.all([
    admin.from('contacts').select('id, name').in('id', cids),
    admin.from('contact_assignments').select('contact_id, vendor_id, title, vendors(name)').in('contact_id', cids).is('ended_at', null),
  ])
  type A = { contact_id: string; vendor_id: string; title: string | null; vendors: { name: string } | { name: string }[] | null }
  const cur = new Map<string, A[]>()
  for (const a of (as ?? []) as unknown as A[]) cur.set(a.contact_id, [...(cur.get(a.contact_id) ?? []), a])
  return (cs ?? []).map(c => {
    const s = stat.get(c.id as string) ?? { deposit: 0, deduction: 0, last: null }
    const mine = cur.get(c.id as string) ?? []
    const hereA = mine.find(a => a.vendor_id === vendorId)
    const other = mine.find(a => a.vendor_id !== vendorId)
    const vn = (a: A | undefined) => { const v = a?.vendors; return (Array.isArray(v) ? v[0]?.name : v?.name) ?? null }
    return { contact_id: c.id as string, name: c.name as string, title: (hereA ?? other)?.title ?? null, here: !!hereA, home: hereA ? null : vn(other), deposit: s.deposit, deduction: s.deduction, balance: s.deposit - s.deduction, last: s.last }
  }).sort((a, b) => b.balance - a.balance || a.name.localeCompare(b.name, 'ko'))
}

// 다른 부서의 선결제 잔액으로 결제한 내역 (1317) — 쓴 쪽 매출처 상세 › 선결제 내역에 보여 준다(2026-12-30 사용자 지적: 쓴 부서에도 기록이 보여야 한다).
//   원장 줄은 돈을 낸 부서 원장에만 있고(used_for_vendor_id = 쓴 부서), 여기서는 그 줄을 읽어 보여 주기만 한다 — 쓴 부서의 잔액 · 원장 합계에는 들어가지 않는다.
export interface BorrowedPrepay { id: string; entry_date: string; amount: number; from_vendor_id: string | null; from_vendor_name: string | null; order_id: string | null; order_no: string | null; agree_note: string | null; created_by_name: string | null }
export async function loadBorrowedPrepay(admin: SupabaseClient, vendorId: string): Promise<BorrowedPrepay[]> {
  const r = await fetchAllRows<Record<string, unknown>>((f, t) =>
    admin.from('erp_prepayments').select('*').eq('direction', 'customer').eq('entry_type', 'deduction').eq('used_for_vendor_id', vendorId).order('id').range(f, t))
  if ('error' in r || !r.data.length) return []   // 1317 미적용이면 칸이 없어 오류 → 빈 목록
  const aliasIds = Array.from(new Set(r.data.map(x => x.alias_id as string)))
  const orderIds = Array.from(new Set(r.data.map(x => x.order_id as string | null).filter((x): x is string => !!x)))
  const aliasVendor = new Map<string, string | null>()
  for (let i = 0; i < aliasIds.length; i += 150) {
    const { data } = await admin.from('erp_vendor_aliases').select('id, vendor_id').in('id', aliasIds.slice(i, i + 150))
    for (const a of data ?? []) aliasVendor.set(a.id as string, (a.vendor_id as string | null) ?? null)
  }
  const vIds = Array.from(new Set(Array.from(aliasVendor.values()).filter((x): x is string => !!x)))
  const vname = new Map<string, string>()
  for (let i = 0; i < vIds.length; i += 150) {
    const { data } = await admin.from('vendors').select('id, name').in('id', vIds.slice(i, i + 150))
    for (const v of data ?? []) vname.set(v.id as string, v.name as string)
  }
  const ono = new Map<string, string | null>()
  for (let i = 0; i < orderIds.length; i += 150) {
    const { data } = await admin.from('erp_orders').select('id, order_no').in('id', orderIds.slice(i, i + 150))
    for (const o of data ?? []) ono.set(o.id as string, (o.order_no as string | null) ?? null)
  }
  return r.data.map(x => {
    const from = aliasVendor.get(x.alias_id as string) ?? null
    const oid = (x.order_id as string | null) ?? null
    return {
      id: x.id as string, entry_date: String(x.entry_date).slice(0, 10), amount: Number(x.amount ?? 0),
      from_vendor_id: from, from_vendor_name: from ? vname.get(from) ?? null : null,
      order_id: oid, order_no: oid ? ono.get(oid) ?? null : ((x.legacy_order_no as string | null) ? `기존 ${x.legacy_order_no}` : null),
      agree_note: (x.agree_note as string | null) ?? null, created_by_name: (x.created_by_name as string | null) ?? null,
    }
  }).sort((a, b) => a.entry_date.localeCompare(b.entry_date))
}
