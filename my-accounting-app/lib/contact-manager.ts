// 거래처 담당자 관리 — 집계 라이브러리
//
// 인물 마스터 = contacts (A안). 주문 귀속 규칙:
//   0) 주문에 저장된 인물(erp_orders.contact_id — 주문 입력 · 상담 전환분) 우선 (2026-11-13 사용자 승인):
//      직함이 바뀌어도 · 다른 곳으로 옮겨도 · 같은 이름이 있어도 그 사람에게 정확히 붙는다. 병합된 인물은 남는 쪽으로.
//   아래 이름 규칙은 인물 연결이 없는 주문(예전 ERP 업로드)에만 쓴다.
//   주문 → customer_alias → vendor → 그 거래처의 담당자 중
//   1) contact_name_links 명시 연결(무시 포함) 우선
//   2) 주문 담당자 표기(manager_name)에 인물 이름이 포함되면 귀속
// 커넥션(상담 직원)·상태(미주문 90/180일)는 전부 자동 판정 — 수동 상태 없음.

import type { SupabaseClient } from '@supabase/supabase-js'
import { fetchAllRows } from './fetch-all-rows'

export const NO_ORDER_WARN_DAYS = 90
export const NO_ORDER_ALERT_DAYS = 180
const RECENT_MOVE_DAYS = 30

export type ContactStatus = 'normal' | 'recent_move' | 'no_order_90' | 'no_order_180' | 'unassigned' | 'no_history'

export interface ContactListRow {
  contact_id: string
  name: string
  code: string | null                // 고객코드 (110) — 미적용 환경 null
  phone: string | null
  // 현재 소속 (활성 배정 기준 — 여러 곳이면 대표 소속 + 개수). 대표 소속 = 대표 담당자로 지정된 소속 → 가장 최근 주문 지점 →
  // 최근 시작 순 (2026-12-28 겸임 관리 사용자 확정)
  vendor_id: string | null
  vendor_name: string | null
  title: string | null
  is_representative: boolean
  vendor_count: number
  affiliations: { vendor_id: string; vendor_name: string; title: string | null; is_representative: boolean }[]   // 현재 소속 전부(대표 소속 먼저)
  ended_note: string | null          // 소속 없음일 때 마지막 소속 표기
  staff_names: string[]              // 주 상담 직원 (vendor_staff 기준, 첫 소속 지점 · 주담당 우선 — 현재 소속 지점 전부)
  daol_staff: string | null          // 고객별 다올 담당 (112 — 첫 활성 배정 기준)
  assignment_id: string | null       // 대표 소속 배정 — 목록에서 다올 담당을 바로 지정할 때 (2026-12-29)
  daol_staff_id: string | null
  staff_missing: boolean             // 매출처 활성 배정 중 다올 담당이 빈 곳이 있음 (112 적용 시)
  total_sales: number
  outstanding: number
  last_order_date: string | null
  no_order_days: number | null
  status: ContactStatus
}

export interface GapVendorRow {
  vendor_id: string
  vendor_name: string
  last_contact_name: string | null
  last_contact_note: string | null   // (이동) 등
  gap_start: string | null
  gap_days: number | null
  prev12_sales: number
  after_gap_sales: number
  staff_names: string[]
  never_assigned: boolean
}

export interface UnmatchedRow {
  vendor_id: string
  vendor_name: string
  raw_name: string
  order_count: number
  last_order_date: string
  candidates: { contact_id: string; name: string; vendor_name: string | null; same_vendor: boolean }[]
}

// 같은 휴대폰 번호인데 다른 인물로 등록된 묶음 (2026-12-28 겸임 관리) — 사람이 합치기 · 다른 사람을 고른다(자동으로 합치지 않음)
export interface PhoneDupGroup {
  phone: string
  members: {
    contact_id: string; name: string; code: string | null; order_count: number; last_order_date: string | null
    affiliations: { assignment_id: string; vendor_id: string; vendor_name: string; title: string | null; started_at: string | null; last_order: string | null }[]
  }[]
}

export interface ContactManagerBundle {
  kpi: {
    total: number
    gap_vendors: number
    unmatched: number
    attention90: number
    attention180: number
    recent_moves: number
    staff_missing: number            // 다올 담당 미기입 고객 수 (112 미적용이면 0)
    multi_affiliation: number        // 겸임 고객 (현재 소속 2곳 이상)
    phone_dups: number               // 같은 번호 다른 고객 묶음
  }
  phone_dups: PhoneDupGroup[]
  contacts: ContactListRow[]
  gaps: GapVendorRow[]
  unmatched: UnmatchedRow[]
  staff_options: string[]            // 상담 직원 칩 (배정 빈도순)
  migration105: boolean
}

const norm = (s: string | null | undefined) => (s ?? '').replace(/\s+/g, '').toLowerCase()
const today = () => new Date().toISOString().slice(0, 10)
const daysBetween = (a: string, b: string) =>
  Math.floor((new Date(b).getTime() - new Date(a).getTime()) / 86400000)
const addMonths = (d: string, m: number) => {
  const t = new Date(d); t.setMonth(t.getMonth() + m); return t.toISOString().slice(0, 10)
}

async function fetchAllParallel<T>(
  admin: SupabaseClient,
  countQuery: () => PromiseLike<{ count: number | null; error: { message: string } | null }>,
  pageQuery: (from: number, to: number) => PromiseLike<{ data: T[] | null; error: { message: string } | null }>,
): Promise<{ data: T[] } | { error: string }> {
  const { count, error: ce } = await countQuery()
  if (ce) return { error: ce.message }
  const totalCount = count ?? 0
  const PAGE = 1000
  const pages: [number, number][] = []
  for (let from = 0; from < totalCount; from += PAGE) pages.push([from, from + PAGE - 1])
  const rows: T[] = []
  const CONCURRENCY = 6
  for (let i = 0; i < pages.length; i += CONCURRENCY) {
    const results = await Promise.all(pages.slice(i, i + CONCURRENCY).map(([f, t]) => pageQuery(f, t)))
    for (const r of results) {
      if (r.error) return { error: r.error.message }
      rows.push(...(r.data ?? []))
    }
  }
  return { data: rows }
}

interface OrderRow {
  id: string; order_no: string; order_date: string
  customer_alias_id: string | null; manager_name: string | null
  total_amount: number | null; outstanding_amount: number | null; collect_status: string
  contact_id?: string | null      // 주문에 저장된 인물 (주문 입력 · 상담 전환분)
  bank_name?: string | null; branch_name?: string | null   // 상세 표시용 (주문에 저장된 주문처 표기)
  canceled_at?: string | null     // 511 — 취소 주문은 매출 · 주문 수 · 미수에서 뺀다 (2026-12-29)
  counselor_employee_id?: string | null; vendor_id?: string | null   // 상세의 다올 담당 추천용 (그 고객 주문의 상담자)
}

// 고객 화면의 숫자 기준 (2026-12-29 사용자 승인 — 담당자 상세 검토):
//  - 취소된 주문은 누적 매출 · 주문 수 · 마지막 주문 · 미수에서 뺀다(취소 후 재등록 주문이 두 번 세어졌다).
//  - 미수는 주문 저장 때 값(erp_orders.outstanding_amount)이 아니라 결제 확인이 반영된 값(v_erp_order_receivable)을 쓴다
//    — 주문내역 · 결제 화면과 같은 값. 뷰를 못 읽으면 전처럼 저장 때 값으로 대신한다.
const rawOutstanding = (o: OrderRow) => (o.collect_status !== 'collected' ? (o.outstanding_amount || 0) : 0)
interface AsgnRow {
  id: string; contact_id: string; vendor_id: string; title: string | null
  is_representative: boolean; started_at: string | null; ended_at: string | null; created_at: string
  staff_employee_id?: string | null   // 다올 담당 (112)
}

export async function buildContactManagerBundle(admin: SupabaseClient): Promise<ContactManagerBundle | { error: string }> {
  const [contactsR, asgnR, vendorsR, aliasR, staffR, empR, ordersR, codesR] = await Promise.all([
    fetchAllRows<{ id: string; name: string; phone: string | null; merged_into_id: string | null }>(
      (f, t) => admin.from('contacts').select('id, name, phone, merged_into_id').range(f, t)),
    // 다올 담당(112) 포함 — 미적용이면 없이 재조회
    fetchAllRows<AsgnRow>(
      (f, t) => admin.from('contact_assignments')
        .select('id, contact_id, vendor_id, title, is_representative, started_at, ended_at, created_at, staff_employee_id').range(f, t))
      .then(r => ('error' in r && /staff_employee_id/.test(r.error)
        ? fetchAllRows<AsgnRow>((f, t) => admin.from('contact_assignments')
            .select('id, contact_id, vendor_id, title, is_representative, started_at, ended_at, created_at').range(f, t))
        : r)),
    fetchAllRows<{ id: string; name: string; type: string; status: string | null }>(
      (f, t) => admin.from('vendors').select('id, name, type, status').in('type', ['customer', 'both']).range(f, t)),
    fetchAllRows<{ id: string; vendor_id: string | null }>(
      (f, t) => admin.from('erp_vendor_aliases').select('id, vendor_id').eq('alias_type', 'customer').range(f, t)),
    fetchAllRows<{ vendor_id: string; employee_id: string; is_primary: boolean; ended_at: string | null }>(
      (f, t) => admin.from('vendor_staff').select('vendor_id, employee_id, is_primary, ended_at').is('ended_at', null).range(f, t)),
    fetchAllRows<{ id: string; name: string }>(
      (f, t) => admin.from('employees').select('id, name').range(f, t)),
    // 취소 표시(511) 포함 — 미적용이면 없이 재조회
    fetchAllParallel<OrderRow>(admin,
      () => admin.from('erp_orders').select('id', { count: 'exact', head: true }),
      (f, t) => admin.from('erp_orders')
        .select('id, order_no, order_date, customer_alias_id, manager_name, total_amount, outstanding_amount, collect_status, contact_id, canceled_at')
        .range(f, t))
      .then(r => ('error' in r && /canceled_at/.test(r.error)
        ? fetchAllParallel<OrderRow>(admin,
            () => admin.from('erp_orders').select('id', { count: 'exact', head: true }),
            (f, t) => admin.from('erp_orders')
              .select('id, order_no, order_date, customer_alias_id, manager_name, total_amount, outstanding_amount, collect_status, contact_id')
              .range(f, t))
        : r)),
    // 고객코드 (110) — 미적용 환경이면 실패해도 번들은 유지 (code null)
    fetchAllRows<{ id: string; code: string | null }>(
      (f, t) => admin.from('contacts').select('id, code').range(f, t)),
  ])
  for (const r of [contactsR, asgnR, vendorsR, aliasR, staffR, empR, ordersR]) {
    if ('error' in r) return { error: r.error }
  }
  const codeMap = new Map<string, string | null>(
    'error' in codesR ? [] : codesR.data.map(c => [c.id, c.code]))
  const allContacts = (contactsR as { data: { id: string; name: string; phone: string | null; merged_into_id: string | null }[] }).data
  const contacts = allContacts.filter(c => !c.merged_into_id)
  // 병합된 인물 → 남는 인물 (주문에 저장된 인물이 병합됐으면 따라간다)
  const mergedInto = new Map(allContacts.filter(c => c.merged_into_id).map(c => [c.id, c.merged_into_id as string]))
  const liveContact = (id: string) => { let cur = id; for (let i = 0; i < 5 && mergedInto.has(cur); i++) cur = mergedInto.get(cur)!; return cur }
  const asgns = (asgnR as { data: AsgnRow[] }).data
  const has112 = asgns.some(a => 'staff_employee_id' in a)   // 112 적용 여부 (열이 오면 적용)
  const vendors = (vendorsR as { data: { id: string; name: string; type: string; status: string | null }[] }).data
    .filter(v => v.status !== 'merged')
  const aliases = (aliasR as { data: { id: string; vendor_id: string | null }[] }).data
  const staff = (staffR as { data: { vendor_id: string; employee_id: string; is_primary: boolean }[] }).data
  const emps = (empR as { data: { id: string; name: string }[] }).data
  const orders = (ordersR as { data: OrderRow[] }).data
  // 결제 확인이 반영된 미수 (뷰 전체 — 못 읽으면 null, 저장 때 값으로 대신)
  let recvAll: Map<string, number> | null = null
  {
    const r = await fetchAllRows<{ order_id: string; outstanding: number | null }>((f, t) =>
      admin.from('v_erp_order_receivable').select('order_id, outstanding').order('order_id').range(f, t))
    if (!('error' in r)) recvAll = new Map(r.data.map(v => [v.order_id, Number(v.outstanding ?? 0)]))
  }
  const outOf = (o: OrderRow) => recvAll?.get(o.id) ?? rawOutstanding(o)

  // 명시 연결 (105 미적용 시 빈 맵으로 폴백)
  let migration105 = true
  const links = new Map<string, string | null>()   // `${vendor_id}|${raw}` -> contact_id|null(무시)
  {
    const r = await fetchAllRows<{ vendor_id: string; raw_name: string; contact_id: string | null }>(
      (f, t) => admin.from('contact_name_links').select('vendor_id, raw_name, contact_id').range(f, t))
    if ('error' in r) {
      if (/contact_name_links/.test(r.error)) migration105 = false
      else return { error: r.error }
    } else {
      for (const l of r.data) links.set(`${l.vendor_id}|${l.raw_name.trim()}`, l.contact_id)
    }
  }

  const vendorName = new Map(vendors.map(v => [v.id, v.name]))
  const aliasToVendor = new Map<string, string>()
  for (const a of aliases) if (a.vendor_id) aliasToVendor.set(a.id, a.vendor_id)
  const empName = new Map(emps.map(e => [e.id, e.name]))

  // 거래처별 상담 직원 (주담당 우선 정렬)
  const vendorStaff = new Map<string, string[]>()
  for (const s of staff.sort((a, b) => Number(b.is_primary) - Number(a.is_primary))) {
    const n = empName.get(s.employee_id)
    if (!n) continue
    const list = vendorStaff.get(s.vendor_id) ?? []
    if (!list.includes(n)) list.push(n)
    vendorStaff.set(s.vendor_id, list)
  }

  // 거래처별 활성 담당자 (이름 매칭용)
  const activeByVendor = new Map<string, { contact_id: string; name: string; nname: string }[]>()
  const asgnByContact = new Map<string, AsgnRow[]>()
  for (const a of asgns) {
    const list = asgnByContact.get(a.contact_id) ?? []
    list.push(a); asgnByContact.set(a.contact_id, list)
    if (!a.ended_at) {
      const c = contacts.find(x => x.id === a.contact_id)
      if (!c) continue
      const v = activeByVendor.get(a.vendor_id) ?? []
      v.push({ contact_id: c.id, name: c.name, nname: norm(c.name) })
      activeByVendor.set(a.vendor_id, v)
    }
  }
  // contacts.find 반복 회피용 맵 재구성 (위 루프는 소규모지만 안전하게 교체)
  const contactById = new Map(contacts.map(c => [c.id, c]))
  activeByVendor.clear()
  for (const a of asgns) {
    if (a.ended_at) continue
    const c = contactById.get(a.contact_id)
    if (!c) continue
    const v = activeByVendor.get(a.vendor_id) ?? []
    v.push({ contact_id: c.id, name: c.name, nname: norm(c.name) })
    activeByVendor.set(a.vendor_id, v)
  }

  // ── 주문 귀속 ──
  const statByContact = new Map<string, { sales: number; outstanding: number; last: string | null; count: number }>()
  const lastByCV = new Map<string, string>()   // `${contact}|${vendor}` → 그 지점에서의 최근 주문일 (대표 소속 판정)
  const vendorOrders = new Map<string, { date: string; amount: number }[]>()
  const unmatchedMap = new Map<string, { vendor_id: string; raw: string; count: number; last: string }>()
  for (const o of orders) {
    const vid = o.customer_alias_id ? aliasToVendor.get(o.customer_alias_id) : undefined
    if (!vid) continue
    const canceled = !!o.canceled_at
    if (!canceled) {
      const vo = vendorOrders.get(vid) ?? []
      vo.push({ date: o.order_date, amount: o.total_amount || 0 })
      vendorOrders.set(vid, vo)
    }

    const raw = (o.manager_name ?? '').trim()
    let cid: string | null | undefined = o.contact_id ? liveContact(o.contact_id) : undefined   // 0) 저장된 인물
    if (cid === undefined && raw && links.has(`${vid}|${raw}`)) cid = links.get(`${vid}|${raw}`)   // null=무시
    if (cid === undefined && raw) {
      const nraw = norm(raw)
      const cands = activeByVendor.get(vid) ?? []
      const hit = cands.find(c => nraw.includes(c.nname))
      cid = hit ? hit.contact_id : undefined
    }
    if (cid) {
      if (canceled) continue   // 취소 주문은 집계에서 뺀다
      const s = statByContact.get(cid) ?? { sales: 0, outstanding: 0, last: null, count: 0 }
      s.sales += o.total_amount || 0
      s.outstanding += outOf(o)
      if (!s.last || o.order_date > s.last) s.last = o.order_date
      s.count += 1
      statByContact.set(cid, s)
      const cvk = `${cid}|${vid}`
      if (!lastByCV.has(cvk) || o.order_date > lastByCV.get(cvk)!) lastByCV.set(cvk, o.order_date)
    } else if (cid === undefined && raw) {
      // 미확인 큐 (무시 연결은 제외)
      const key = `${vid}|${raw}`
      const u = unmatchedMap.get(key) ?? { vendor_id: vid, raw, count: 0, last: o.order_date }
      u.count += 1
      if (o.order_date > u.last) u.last = o.order_date
      unmatchedMap.set(key, u)
    }
  }

  // ── 목록 행 ──
  const t = today()
  const rows: ContactListRow[] = []
  let attention90 = 0, attention180 = 0, recentMoves = 0
  for (const c of contacts) {
    const my = (asgnByContact.get(c.id) ?? []).sort((a, b) =>
      (b.started_at ?? b.created_at).localeCompare(a.started_at ?? a.created_at))
    // 대표 소속 먼저: 대표 담당자 지정 → 그 지점 최근 주문 → 최근 시작 (my 가 이미 최근 시작 순)
    const active = my.filter(a => !a.ended_at).sort((a, b) =>
      Number(b.is_representative) - Number(a.is_representative)
      || (lastByCV.get(`${c.id}|${b.vendor_id}`) ?? '').localeCompare(lastByCV.get(`${c.id}|${a.vendor_id}`) ?? ''))
    const first = active[0] ?? null
    const lastEnded = my.find(a => a.ended_at)
    const stat = statByContact.get(c.id)

    // 최근 이동: 시작/종료가 30일 내 (대량 적재분은 started_at NULL → 제외)
    const moved = my.some(a =>
      (a.started_at && daysBetween(a.started_at, t) <= RECENT_MOVE_DAYS) ||
      (a.ended_at && daysBetween(a.ended_at, t) <= RECENT_MOVE_DAYS))

    let status: ContactStatus
    const noDays = stat?.last ? daysBetween(stat.last, t) : null
    if (!active.length) status = 'unassigned'
    else if (moved) status = 'recent_move'
    else if (!stat || !stat.last) status = 'no_history'
    else if (noDays! > NO_ORDER_ALERT_DAYS) status = 'no_order_180'
    else if (noDays! > NO_ORDER_WARN_DAYS) status = 'no_order_90'
    else status = 'normal'
    if (status === 'no_order_90') attention90 += 1
    if (status === 'no_order_180') { attention90 += 1; attention180 += 1 }
    if (moved) recentMoves += 1

    rows.push({
      contact_id: c.id,
      name: c.name,
      code: codeMap.get(c.id) ?? null,
      phone: c.phone,
      vendor_id: first?.vendor_id ?? null,
      vendor_name: first ? (vendorName.get(first.vendor_id) ?? null) : null,
      title: first?.title ?? null,
      is_representative: first?.is_representative ?? false,
      vendor_count: active.length,
      affiliations: active.map(a => ({ vendor_id: a.vendor_id, vendor_name: vendorName.get(a.vendor_id) ?? '', title: a.title, is_representative: a.is_representative })),
      ended_note: !active.length && lastEnded
        ? `${vendorName.get(lastEnded.vendor_id) ?? ''} (~${lastEnded.ended_at})` : null,
      // 현재 소속 지점 전부의 담당 직원(첫 소속 먼저) — 여러 지점에 걸친 고객도 각 지점 담당의 '담당 고객'으로 걸린다 (2026-12-03)
      staff_names: Array.from(new Set(active.flatMap(a => vendorStaff.get(a.vendor_id) ?? []))),
      daol_staff: first?.staff_employee_id ? empName.get(first.staff_employee_id) ?? null : null,
      assignment_id: first?.id ?? null,
      daol_staff_id: first?.staff_employee_id ?? null,
      staff_missing: has112 && active.some(a => vendorName.has(a.vendor_id) && !a.staff_employee_id),
      total_sales: stat?.sales ?? 0,
      outstanding: stat?.outstanding ?? 0,
      last_order_date: stat?.last ?? null,
      no_order_days: noDays,
      status,
    })
  }
  rows.sort((a, b) => b.total_sales - a.total_sales)

  // ── 담당 공백 거래처 ──
  const gaps: GapVendorRow[] = []
  const asgnByVendor = new Map<string, AsgnRow[]>()
  for (const a of asgns) {
    const list = asgnByVendor.get(a.vendor_id) ?? []
    list.push(a); asgnByVendor.set(a.vendor_id, list)
  }
  const cutoff12 = addMonths(t, -12)
  for (const v of vendors) {
    const va = asgnByVendor.get(v.id) ?? []
    if (va.some(a => !a.ended_at)) continue
    const vo = vendorOrders.get(v.id) ?? []
    const prev12 = vo.filter(o => o.date >= cutoff12).reduce((s, o) => s + o.amount, 0)
    const everAssigned = va.length > 0
    if (!everAssigned && prev12 <= 0) continue   // 잠재도 매출도 없으면 제외
    const lastEnded = va.filter(a => a.ended_at).sort((a, b) => b.ended_at!.localeCompare(a.ended_at!))[0]
    const lastContact = lastEnded ? contactById.get(lastEnded.contact_id) : null
    // 이동 여부: 그 인물이 다른 곳에 활성 배정이 있는가
    let note: string | null = null
    if (lastContact) {
      const nowActive = (asgnByContact.get(lastContact.id) ?? []).find(a => !a.ended_at)
      note = nowActive ? `${vendorName.get(nowActive.vendor_id) ?? ''}(으)로 이동` : '후임 미지정'
    }
    const afterGap = lastEnded
      ? vo.filter(o => o.date > lastEnded.ended_at!).reduce((s, o) => s + o.amount, 0)
      : 0
    gaps.push({
      vendor_id: v.id,
      vendor_name: v.name,
      last_contact_name: lastContact?.name ?? null,
      last_contact_note: note,
      gap_start: lastEnded?.ended_at ?? null,
      gap_days: lastEnded ? daysBetween(lastEnded.ended_at!, t) : null,
      prev12_sales: prev12,
      after_gap_sales: afterGap,
      staff_names: vendorStaff.get(v.id) ?? [],
      never_assigned: !everAssigned,
    })
  }
  gaps.sort((a, b) => b.prev12_sales - a.prev12_sales)

  // ── 미확인 담당자명 큐 ──
  const nameToContacts = new Map<string, { contact_id: string; vendor_id: string | null }[]>()
  for (const c of contacts) {
    const first = (asgnByContact.get(c.id) ?? []).find(a => !a.ended_at)
    const list = nameToContacts.get(norm(c.name)) ?? []
    list.push({ contact_id: c.id, vendor_id: first?.vendor_id ?? null })
    nameToContacts.set(norm(c.name), list)
  }
  const stripTitle = (raw: string) => {
    const s = raw.replace(/님$/, '').trim()
    const toks = s.split(/\s+/)
    return toks.length >= 2 ? toks.slice(0, -1).join(' ') : s
  }
  const unmatched: UnmatchedRow[] = Array.from(unmatchedMap.values())
    .sort((a, b) => b.count - a.count)
    .slice(0, 300)
    .map(u => {
      const cand = (nameToContacts.get(norm(stripTitle(u.raw))) ?? []).slice(0, 3).map(c => ({
        contact_id: c.contact_id,
        name: contactById.get(c.contact_id)?.name ?? '',
        vendor_name: c.vendor_id ? (vendorName.get(c.vendor_id) ?? null) : null,
        same_vendor: c.vendor_id === u.vendor_id,
      }))
      return {
        vendor_id: u.vendor_id,
        vendor_name: vendorName.get(u.vendor_id) ?? '',
        raw_name: u.raw,
        order_count: u.count,
        last_order_date: u.last,
        candidates: cand,
      }
    })

  // 상담 직원 옵션 (배정 빈도순)
  const staffFreq = new Map<string, number>()
  for (const r of rows) for (const n of r.staff_names) staffFreq.set(n, (staffFreq.get(n) ?? 0) + 1)
  const staff_options = Array.from(staffFreq.entries()).sort((a, b) => b[1] - a[1]).map(([n]) => n)

  // ── 같은 번호 다른 고객 (2026-12-28) — 휴대폰 숫자 9자리 이상이 같고 둘 다 살아 있는 인물. 교육 · 테스트 데이터와 '다른 사람'으로 확인한 쌍은 뺀다
  const distinct = new Set<string>()
  {
    const r = await admin.from('contact_distinct_pairs').select('contact_a, contact_b')   // 611 — 미적용이면 빈 목록
    if (!r.error) for (const p of r.data ?? []) distinct.add([p.contact_a, p.contact_b].sort().join('|'))
  }
  const digits = (x: string | null | undefined) => (x ?? '').replace(/\D/g, '')
  const byPhone = new Map<string, typeof contacts>()
  for (const c of contacts) {
    const d = digits(c.phone)
    if (d.length < 9 || /테스트|교육/.test(c.name)) continue
    const list = byPhone.get(d) ?? []
    list.push(c); byPhone.set(d, list)
  }
  const phone_dups: PhoneDupGroup[] = []
  for (const [d, list] of Array.from(byPhone.entries())) {
    if (list.length < 2) continue
    // 모든 쌍이 '다른 사람'으로 확인됐으면 뺀다
    let open = false
    for (let i = 0; i < list.length && !open; i++) for (let j = i + 1; j < list.length; j++) {
      if (!distinct.has([list[i].id, list[j].id].sort().join('|'))) { open = true; break }
    }
    if (!open) continue
    phone_dups.push({
      phone: list[0].phone ?? d,
      members: list.map(c => {
        const st = statByContact.get(c.id)
        return {
          contact_id: c.id, name: c.name, code: codeMap.get(c.id) ?? null, order_count: st?.count ?? 0, last_order_date: st?.last ?? null,
          affiliations: (asgnByContact.get(c.id) ?? []).filter(a => !a.ended_at).map(a => ({
            assignment_id: a.id, vendor_id: a.vendor_id, vendor_name: vendorName.get(a.vendor_id) ?? '', title: a.title,
            started_at: a.started_at, last_order: lastByCV.get(`${c.id}|${a.vendor_id}`) ?? null,
          })),
        }
      }),
    })
  }

  return {
    kpi: {
      total: rows.length,
      gap_vendors: gaps.length,
      unmatched: unmatched.length,
      attention90,
      attention180,
      recent_moves: recentMoves,
      staff_missing: rows.filter(r => r.staff_missing).length,
      multi_affiliation: rows.filter(r => r.vendor_count > 1).length,
      phone_dups: phone_dups.length,
    },
    phone_dups,
    contacts: rows,
    gaps,
    unmatched,
    staff_options,
    migration105,
  }
}

// ── 상세 ─────────────────────────────────────────────
export interface ContactDetail {
  contact: { id: string; name: string; code?: string | null; phone: string | null; email: string | null; note: string | null }
  assignments: {
    id: string; vendor_id: string; vendor_name: string; title: string | null
    is_representative: boolean; started_at: string | null; ended_at: string | null
    vendor_gap: boolean            // 종료 후 그 거래처에 후임이 없는가
    changes: { field: string; old_value: string | null; new_value: string | null; changed_at: string; changed_by_name: string | null }[]   // 직함 · 역할 변경 이력 (117)
    // 2026-12-29 — 담당자 상세에서 다올 담당을 보고 바로 지정한다
    staff_employee_id: string | null; staff_name: string | null     // 고객별 다올 담당 (112)
    branch_staff: { name: string; primary: boolean }[]             // 그 지점의 지점 담당 전원 (주담당 먼저)
    staff_suggestion: { employee_id: string; name: string; orders: number } | null   // 비어 있을 때만: 이 고객의 그 지점 주문 상담자 (추천 — 지정은 사람이)
    is_sales_vendor: boolean       // 매출처(customer · both) — 다올 담당은 매출처에서만 받는다
  }[]
  connections: { name: string; count: number; sales: number }[]
  orders: {
    id: string; order_no: string; order_date: string; vendor_name: string
    total_amount: number; outstanding: number
    canceled: boolean              // 취소 주문 — 목록에는 흐리게 보이고 집계에서는 빠진다
  }[]
  stats: { total_sales: number; outstanding: number; last_order_date: string | null; order_count: number; canceled_count: number }
  has_staff_column: boolean        // 112 적용 여부
  activities: {
    id: string; activity_date: string; activity_type: string; content: string
    next_action: string | null; employee_name: string | null; vendor_name: string | null
  }[]
  same_name: { contact_id: string; name: string; vendor_name: string | null; code: string | null; phone: string | null; title: string | null; last_vendor: { name: string | null; ended_at: string } | null }[]
  employees: { id: string; name: string }[]
  migration105: boolean
}

export async function buildContactDetail(admin: SupabaseClient, contactId: string): Promise<ContactDetail | { error: string }> {
  // 유선 번호(116) 포함 — 미적용이면 없이 재조회
  let { data: contact, error: ce } = await admin
    .from('contacts').select('id, name, phone, tel, email, note').eq('id', contactId).single()
  if (ce && /\btel\b/i.test(ce.message)) {
    ;({ data: contact, error: ce } = await admin.from('contacts').select('id, name, phone, email, note').eq('id', contactId).single())
  }
  if (ce || !contact) return { error: ce?.message ?? '인물을 찾을 수 없습니다.' }
  // 고객코드 (110) — 미적용 환경이면 null
  {
    const { data: codeRow } = await admin.from('contacts').select('code').eq('id', contactId).maybeSingle()
    ;(contact as { code?: string | null }).code = (codeRow as { code?: string | null } | null)?.code ?? null
  }

  const [asgnR, empR] = await Promise.all([
    fetchAllRows<AsgnRow>((f, t) => admin.from('contact_assignments')
      .select('id, contact_id, vendor_id, title, is_representative, started_at, ended_at, created_at, staff_employee_id')
      .eq('contact_id', contactId).range(f, t))
      .then(r => ('error' in r && /staff_employee_id/.test(r.error)
        ? fetchAllRows<AsgnRow>((f, t) => admin.from('contact_assignments')
            .select('id, contact_id, vendor_id, title, is_representative, started_at, ended_at, created_at')
            .eq('contact_id', contactId).range(f, t))
        : r)),
    fetchAllRows<{ id: string; name: string }>((f, t) =>
      admin.from('employees').select('id, name').eq('is_active', true).range(f, t)),
  ])
  if ('error' in asgnR) return { error: asgnR.error }
  if ('error' in empR) return { error: empR.error }
  // 현재 소속 먼저(대표 소속 맨 위) → 이전 소속, 같은 묶음 안은 최근 시작 순 (2026-12-28 겸임 관리)
  const my = asgnR.data.sort((a, b) =>
    Number(!!a.ended_at) - Number(!!b.ended_at)
    || Number(!b.ended_at && b.is_representative) - Number(!a.ended_at && a.is_representative)
    || (b.started_at ?? b.created_at).localeCompare(a.started_at ?? a.created_at))

  const vendorIds = Array.from(new Set(my.map(a => a.vendor_id)))
  const [vendorsR, aliasR, otherAsgnR] = await Promise.all([
    vendorIds.length
      ? admin.from('vendors').select('id, name, type').in('id', vendorIds)
      : Promise.resolve({ data: [], error: null }),
    vendorIds.length
      ? fetchAllRows<{ id: string; vendor_id: string }>((f, t) => admin.from('erp_vendor_aliases')
          .select('id, vendor_id').eq('alias_type', 'customer').in('vendor_id', vendorIds).range(f, t))
      : Promise.resolve({ data: [] as { id: string; vendor_id: string }[] }),
    vendorIds.length
      ? fetchAllRows<{ vendor_id: string; ended_at: string | null }>((f, t) => admin.from('contact_assignments')
          .select('vendor_id, ended_at').in('vendor_id', vendorIds).range(f, t))
      : Promise.resolve({ data: [] as { vendor_id: string; ended_at: string | null }[] }),
  ])
  if (vendorsR.error) return { error: vendorsR.error.message }
  if ('error' in aliasR) return { error: aliasR.error }
  if ('error' in otherAsgnR) return { error: otherAsgnR.error }
  const vName = new Map((vendorsR.data ?? []).map(v => [v.id as string, v.name as string]))
  const salesVendor = new Set((vendorsR.data ?? []).filter(v => ['customer', 'both'].includes((v as { type?: string }).type ?? 'customer')).map(v => v.id as string))
  const aliasIds = aliasR.data.map(a => a.id)
  const aliasVendor = new Map(aliasR.data.map(a => [a.id, a.vendor_id]))
  const vendorHasActive = new Set(otherAsgnR.data.filter(a => !a.ended_at).map(a => a.vendor_id))

  // 배정 거래처들의 주문 → 이름/연결 매칭
  // 취소 표시(511) · 상담자 · 주문처(500) 포함 — 미적용 환경이면 없이 재조회
  const ORDER_COLS = 'id, order_no, order_date, customer_alias_id, manager_name, total_amount, outstanding_amount, collect_status, contact_id, bank_name, branch_name'
  const ORDER_COLS_X = `${ORDER_COLS}, canceled_at, counselor_employee_id, vendor_id`
  const nname = norm(contact.name)
  let orders: OrderRow[] = []
  for (let i = 0; i < aliasIds.length; i += 100) {
    const chunk = aliasIds.slice(i, i + 100)
    let r = await fetchAllRows<OrderRow>((f, t) => admin.from('erp_orders').select(ORDER_COLS_X).in('customer_alias_id', chunk).range(f, t))
    if ('error' in r) r = await fetchAllRows<OrderRow>((f, t) => admin.from('erp_orders').select(ORDER_COLS).in('customer_alias_id', chunk).range(f, t))
    if ('error' in r) return { error: r.error }
    orders = orders.concat(r.data)
  }
  // 이 인물(+ 이 인물로 병합된 인물)이 저장된 주문 — 배정 거래처 밖(별칭 미연결 등)의 주문도 포함
  const { data: absorbed } = await admin.from('contacts').select('id').eq('merged_into_id', contactId)
  const selfIds = new Set([contactId, ...((absorbed ?? []).map(a => a.id as string))])
  {
    const ids = Array.from(selfIds)
    let r = await fetchAllRows<OrderRow>((f, t) => admin.from('erp_orders').select(ORDER_COLS_X).in('contact_id', ids).range(f, t))
    if ('error' in r) r = await fetchAllRows<OrderRow>((f, t) => admin.from('erp_orders').select(ORDER_COLS).in('contact_id', ids).range(f, t))
    if ('error' in r) return { error: r.error }
    const seenIds = new Set(orders.map(o => o.id))
    for (const o of r.data) if (!seenIds.has(o.id)) orders.push(o)
  }
  let migration105 = true
  const links = new Map<string, string | null>()
  if (vendorIds.length) {
    const r = await fetchAllRows<{ vendor_id: string; raw_name: string; contact_id: string | null }>(
      (f, t) => admin.from('contact_name_links').select('vendor_id, raw_name, contact_id')
        .in('vendor_id', vendorIds).range(f, t))
    if ('error' in r) {
      if (/contact_name_links/.test(r.error)) migration105 = false
      else return { error: r.error }
    } else for (const l of r.data) links.set(`${l.vendor_id}|${l.raw_name.trim()}`, l.contact_id)
  }
  const mine = orders.filter(o => {
    // 0) 주문에 저장된 인물이 있으면 그것만 본다 — 같은 이름의 다른 사람 주문이 섞이지 않는다
    if (o.contact_id) return selfIds.has(o.contact_id)
    const vid = o.customer_alias_id ? aliasVendor.get(o.customer_alias_id) : undefined
    if (!vid) return false
    const raw = (o.manager_name ?? '').trim()
    if (raw && links.has(`${vid}|${raw}`)) return links.get(`${vid}|${raw}`) === contactId
    return raw ? norm(raw).includes(nname) : false
  }).sort((a, b) => b.order_date.localeCompare(a.order_date))

  // 취소 주문은 목록에는 남기되(흐리게) 집계에서 뺀다. 미수는 결제 확인이 반영된 값(뷰) — 못 읽으면 저장 때 값
  const live = mine.filter(o => !o.canceled_at)
  let recv: Map<string, number> | null = new Map()
  for (let i = 0; i < live.length && recv; i += 150) {
    const { data, error } = await admin.from('v_erp_order_receivable').select('order_id, outstanding').in('order_id', live.slice(i, i + 150).map(o => o.id))
    if (error) { recv = null; break }
    for (const v of data ?? []) recv.set(v.order_id as string, Number(v.outstanding ?? 0))
  }
  const outOf = (o: OrderRow) => (o.canceled_at ? 0 : recv?.get(o.id) ?? rawOutstanding(o))

  // 커넥션: 품목의 상담자(channel) 집계 — 취소된 주문 · 취소된 품목 줄 제외(주문을 고치면 옛 줄이 취소로 남아 금액이 부풀었다)
  const conn = new Map<string, { count: number; sales: number }>()
  const seen = new Map<string, Set<string>>()
  const mineIds = live.map(o => o.id)
  for (let i = 0; i < mineIds.length; i += 150) {
    const chunk = mineIds.slice(i, i + 150)
    const r = await fetchAllRows<{ order_id: string; channel: string | null; line_total: number | null; is_canceled?: boolean | null }>(
      (f, t) => admin.from('erp_order_items').select('order_id, channel, line_total, is_canceled')
        .in('order_id', chunk).range(f, t))
    if ('error' in r) return { error: r.error }
    for (const it of r.data) {
      if (it.is_canceled) continue
      const ch = (it.channel ?? '').trim()
      if (!ch) continue
      const c = conn.get(ch) ?? { count: 0, sales: 0 }
      c.sales += it.line_total || 0
      const s = seen.get(ch) ?? new Set<string>()
      if (!s.has(it.order_id)) { c.count += 1; s.add(it.order_id) }
      seen.set(ch, s)
      conn.set(ch, c)
    }
  }
  const connections = Array.from(conn.entries())
    .map(([name, v]) => ({ name, ...v }))
    .sort((a, b) => b.sales - a.sales).slice(0, 8)

  // 직함 · 역할 변경 이력 (117 — 미적용이면 빈 목록)
  const changesByAsg = new Map<string, ContactDetail['assignments'][number]['changes']>()
  {
    const { data, error } = await admin.from('contact_assignment_changes')
      .select('assignment_id, field, old_value, new_value, changed_at, changed_by_name')
      .eq('contact_id', contactId).order('changed_at', { ascending: false }).limit(200)
    if (!error) for (const c of data ?? []) {
      const list = changesByAsg.get(c.assignment_id as string) ?? []
      list.push({ field: c.field as string, old_value: (c.old_value as string | null) ?? null, new_value: (c.new_value as string | null) ?? null,
        changed_at: c.changed_at as string, changed_by_name: (c.changed_by_name as string | null) ?? null })
      changesByAsg.set(c.assignment_id as string, list)
    }
  }

  // 영업일지 (105 미적용 폴백)
  let activities: ContactDetail['activities'] = []
  {
    const r = await admin.from('contact_activities')
      .select('id, activity_date, activity_type, content, next_action, vendor_id, employees(name)')
      .eq('contact_id', contactId).order('activity_date', { ascending: false }).limit(200)
    if (r.error) {
      if (!/contact_activities/.test(r.error.message)) return { error: r.error.message }
      migration105 = false
    } else {
      activities = (r.data ?? []).map(a => ({
        id: a.id as string,
        activity_date: a.activity_date as string,
        activity_type: a.activity_type as string,
        content: a.content as string,
        next_action: (a.next_action as string | null) ?? null,
        employee_name: (a.employees as unknown as { name: string } | null)?.name ?? null,
        vendor_name: a.vendor_id ? (vName.get(a.vendor_id as string) ?? null) : null,
      }))
    }
  }

  // 동명이인 후보 (병합용) — 소속 없는 사람이 여럿이면 구분이 안 돼 고객코드 · 핸드폰 · 마지막(끝난) 소속을 함께 준다(2026-12-29)
  type SameAsg = { vendor_id: string; title: string | null; ended_at: string | null }
  type SameRow = { id: string; name: string; code?: string | null; phone: string | null; contact_assignments: unknown }
  let sameQ = await admin.from('contacts')
    .select('id, name, code, phone, contact_assignments(vendor_id, title, ended_at)')
    .eq('name', contact.name).neq('id', contactId).is('merged_into_id', null).limit(10)
  if (sameQ.error && /code/.test(sameQ.error.message)) {   // 110 미적용 — 고객코드 없이
    sameQ = await admin.from('contacts')
      .select('id, name, phone, contact_assignments(vendor_id, title, ended_at)')
      .eq('name', contact.name).neq('id', contactId).is('merged_into_id', null).limit(10) as unknown as typeof sameQ
  }
  const sameRaw = (sameQ.data ?? []) as unknown as SameRow[]
  const asgOf = (s: SameRow) => (s.contact_assignments as SameAsg[] | null) ?? []
  const sameVendorIds = Array.from(new Set(sameRaw.flatMap(s => asgOf(s).map(a => a.vendor_id))))
  const svNames = new Map<string, string>()
  for (let i = 0; i < sameVendorIds.length; i += 150) {
    const { data } = await admin.from('vendors').select('id, name').in('id', sameVendorIds.slice(i, i + 150))
    for (const v of data ?? []) svNames.set(v.id, v.name)
  }
  const same_name = sameRaw.map(s => {
    const act = asgOf(s).find(a => !a.ended_at)
    const last = asgOf(s).filter(a => a.ended_at).sort((x, y) => y.ended_at!.localeCompare(x.ended_at!))[0]
    return { contact_id: s.id, name: s.name,
      vendor_name: act ? (svNames.get(act.vendor_id) ?? null) : null,
      code: s.code ?? null, phone: s.phone ?? null, title: act?.title ?? null,
      last_vendor: !act && last ? { name: svNames.get(last.vendor_id) ?? null, ended_at: last.ended_at as string } : null }
  })

  const totalSales = live.reduce((s, o) => s + (o.total_amount || 0), 0)
  const outstanding = live.reduce((s, o) => s + outOf(o), 0)

  // ── 다올 담당 · 지점 담당 (2026-12-29) ──
  const has112 = my.some(a => 'staff_employee_id' in a)
  const branchStaff = new Map<string, { name: string; primary: boolean }[]>()
  const nameOf = new Map(empR.data.map(e => [e.id, e.name]))
  if (vendorIds.length) {
    const { data: vs } = await admin.from('vendor_staff').select('vendor_id, employee_id, is_primary').in('vendor_id', vendorIds).is('ended_at', null)
    // 퇴사 · 비활성 직원 이름도 보여 줄 수 있게 필요한 이름만 더 읽는다
    const need = Array.from(new Set([
      ...(vs ?? []).map(x => x.employee_id as string),
      ...my.map(a => a.staff_employee_id).filter((x): x is string => !!x),
      ...live.map(o => o.counselor_employee_id).filter((x): x is string => !!x),
    ])).filter(id => !nameOf.has(id))
    for (let i = 0; i < need.length; i += 100) {
      const { data } = await admin.from('employees').select('id, name').in('id', need.slice(i, i + 100))
      for (const e of data ?? []) nameOf.set(e.id as string, e.name as string)
    }
    for (const x of (vs ?? []).sort((a, b) => Number(b.is_primary) - Number(a.is_primary))) {
      const n = nameOf.get(x.employee_id as string)
      if (!n) continue
      const list = branchStaff.get(x.vendor_id as string) ?? []
      if (!list.some(y => y.name === n)) list.push({ name: n, primary: !!x.is_primary })
      branchStaff.set(x.vendor_id as string, list)
    }
  }
  // 추천: 이 고객의 그 지점 주문에서 가장 많이 나온 상담자(재직 중인 직원만) — 추천만 하고 지정은 사람이 누른다
  const active = new Set(empR.data.map(e => e.id))
  const suggestFor = (vendorId: string) => {
    const cnt = new Map<string, number>()
    for (const o of live) {
      const vid = (o.customer_alias_id ? aliasVendor.get(o.customer_alias_id) : undefined) ?? o.vendor_id ?? null
      if (vid !== vendorId || !o.counselor_employee_id || !active.has(o.counselor_employee_id)) continue
      cnt.set(o.counselor_employee_id, (cnt.get(o.counselor_employee_id) ?? 0) + 1)
    }
    const top = Array.from(cnt.entries()).sort((a, b) => b[1] - a[1])[0]
    return top ? { employee_id: top[0], name: nameOf.get(top[0]) ?? '', orders: top[1] } : null
  }

  return {
    contact,
    assignments: my.map(a => ({
      id: a.id, vendor_id: a.vendor_id, vendor_name: vName.get(a.vendor_id) ?? '',
      title: a.title, is_representative: a.is_representative,
      started_at: a.started_at, ended_at: a.ended_at,
      vendor_gap: !!a.ended_at && !vendorHasActive.has(a.vendor_id),
      changes: changesByAsg.get(a.id) ?? [],
      staff_employee_id: a.staff_employee_id ?? null,
      staff_name: a.staff_employee_id ? nameOf.get(a.staff_employee_id) ?? null : null,
      branch_staff: branchStaff.get(a.vendor_id) ?? [],
      staff_suggestion: !a.ended_at && !a.staff_employee_id ? suggestFor(a.vendor_id) : null,
      is_sales_vendor: salesVendor.has(a.vendor_id),
    })),
    connections,
    orders: mine.slice(0, 100).map(o => ({
      id: o.id, order_no: o.order_no, order_date: o.order_date,
      vendor_name: (o.customer_alias_id ? vName.get(aliasVendor.get(o.customer_alias_id) ?? '') : undefined)
        ?? ([o.bank_name, o.branch_name].filter(Boolean).join(' ') || ''),
      total_amount: o.total_amount || 0,
      outstanding: outOf(o),
      canceled: !!o.canceled_at,
    })),
    stats: {
      total_sales: totalSales, outstanding,
      last_order_date: live[0]?.order_date ?? null, order_count: live.length, canceled_count: mine.length - live.length,
    },
    has_staff_column: has112,
    activities,
    same_name,
    employees: empR.data,
    migration105,
  }
}
