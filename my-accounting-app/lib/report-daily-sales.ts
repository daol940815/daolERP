// 일일 매출정산 (보고자료 출력 트랙, docs/report-print-track.md — 2026-12-09 사용자 결정)
//
// 옛 엑셀 「매입매출현황표」(매일 전날 매출을 상담자 묶음별로 보는 문서)를 ERP 주문 원본에서 바로 계산한다. 저장하지 않는다.
//   대상    = 주문일이 기간 안인 주문 품목. 취소(품목 · 주문) · VIP · 선결제 품목은 집계에서 뺀다(순매출과 같은 기준) —
//             기간 안 것은 '집계 제외 내역'에 구분과 함께 보여 준다(2026-12-09 사용자 요청: 빠진 것이 보여야 확인할 수 있다).
//   매출    = 품목 합계금액(line_total) / 매입 = 마진 원가 marginCostOf(매입합계 + 재고 원가, 선매입 입고 제외)
//   마진율  = 이익 ÷ |매출| (엑셀과 같은 식, 매출 0이면 없음)
//   상품권  = 품명에 '상품권' — 명세에는 적되 집계에서 뺀다(사용자 결정: 기록만, 매출 집계 안 함)
//   샘플    = 배송 종류 '샘플', 선매입 입고 = stock_role 'in' — 별도 칸, 집계 제외(엑셀과 같음)
//   묶음    = 품목의 상담자(channel, 없으면 주문의 상담자 직원). 홍창의 · 옥광일 · 김재형은 각자, 그 밖의 직원은 영업지원팀,
//             직원 명단에 없는 상담자(예: '사장님')와 ETC_COUNSELORS(영업지원팀이 아닌 직원)는 기타
//   처리자  = 주문을 입력한 직원(created_by_employee_id), 없으면 주문의 '다올직원'(staff_name)
//   신규    = 그 매출처의 ERP 첫 주문이고 고객관리문서 매출이력(doc_sales_snapshot)에도 없을 때. 매출처를 못 찾으면 판정하지 않는다.
//   월 누적 = 기간 끝 날짜가 속한 달 1일 ~ 기간 끝.
//   년정산  = 그해 1월 ~ 기간 끝(이번 달은 진행 중) + 작년 1 ~ 12월 전체. ERP 이전 달은 고정값(lib/report-sales-history.ts).
//             비교는 '같은 범위'(두 해 모두 1월 ~ 지난달)와 달끼리 — 이번 달은 작년 같은 달 전체와(2026-12-10 사용자 결정).

import type { SupabaseClient } from '@supabase/supabase-js'
import { fetchAllRows } from '@/lib/fetch-all-rows'
import { marginCostOf, stockCostPending } from '@/lib/stock-cost'
import { honorify } from '@/lib/contact-label'
import { isOffDate, type HolidayMap } from '@/lib/attendance'
import { fixedMonth } from '@/lib/report-sales-history'

export type GroupKey = 'support' | 'hong' | 'ok' | 'kim' | 'etc'
export const GROUP_LABEL: Record<GroupKey, string> = {
  support: '영업지원팀', hong: '홍창의', ok: '옥광일', kim: '김재형', etc: '기타',
}
const SOLO: { key: GroupKey; name: string }[] = [
  { key: 'hong', name: '홍창의' }, { key: 'ok', name: '옥광일' }, { key: 'kim', name: '김재형' },
]
export const GROUP_ORDER: GroupKey[] = ['support', 'hong', 'ok', 'kim', 'etc']
/** 직원이지만 영업지원팀이 아닌 상담자 — 기타로 묶는다(2026-12-10 사용자 지시) */
export const ETC_COUNSELORS = ['강시현', '오철준', '사장님', '조현수']

export const GIFT_WORD = '상품권'
export const isGiftItem = (name: string | null | undefined) => (name ?? '').includes(GIFT_WORD)

export interface Sum { sales: number; cost: number; count: number }
const zero = (): Sum => ({ sales: 0, cost: 0, count: 0 })
const add = (s: Sum, sales: number, cost: number) => { s.sales += sales; s.cost += cost; s.count += 1 }
export const profitOf = (s: { sales: number; cost: number }) => s.sales - s.cost
export const marginOf = (sales: number, cost: number): number | null => (sales ? (sales - cost) / Math.abs(sales) : null)

export type LineFlag = 'gift' | 'sample' | 'stock_in' | 'vip' | 'prepay' | 'canceled' | null
export const FLAG_LABEL: Record<Exclude<LineFlag, null>, string> = {
  gift: '상품권', sample: '샘플', stock_in: '선매입 입고', vip: 'VIP', prepay: '선결제', canceled: '취소',
}
export const EXCLUDED_ORDER: Exclude<LineFlag, null>[] = ['canceled', 'vip', 'prepay', 'sample', 'stock_in']

export interface DailyLine {
  order_id: string
  order_no: string
  order_date: string
  customer: string          // 업체명 + 지점명
  bank: string              // 업체명
  branch: string            // 지점명
  manager: string
  is_new: boolean
  counselor: string
  processor: string
  item_name: string
  kind: string
  qty: number
  discount: number
  sale_price: number
  shipping: number
  sales: number
  purchase_vendor: string
  purchase_shipping: number
  purchase_price: number
  cost: number
  profit: number
  margin: number | null
  memo: string
  flag: LineFlag
  flag_note: string        // 제외 사유 자세히 — 주문 취소 · 품목 취소 / 선결제 받음 · 선결제 사용(마이너스)
  cost_pending: boolean    // 재고 출고인데 재고 원가가 아직 없음
}

export interface PersonRow { name: string; day: Sum; mtd: Sum }
export interface GroupBlock {
  key: GroupKey
  label: string
  day: Sum
  mtd: Sum
  people: PersonRow[]       // 영업지원팀 · 기타만 (상담자별)
  lines: DailyLine[]        // 기간 안 품목 (상품권 줄 포함 — flag 로 구분)
}
export type MonthSource = 'fixed' | 'erp'
export interface MonthCell { month: number; cur: Sum | null; prev: Sum | null; partial: boolean; curSrc: MonthSource | null; prevSrc: MonthSource | null }

export interface DailySalesReport {
  from: string
  to: string
  monthStart: string
  groups: GroupBlock[]
  day: Sum
  mtd: Sum
  gift: { count: number; sales: number }
  excluded: DailyLine[]     // 집계 제외 내역(상품권은 묶음 명세에 표시) — 취소 · VIP · 선결제 · 샘플 · 선매입 입고 순
  monthly: {
    year: number
    months: MonthCell[]     // 1 ~ 12월 (올해는 기간 끝 달까지만 값)
    cur: Sum                // 올해 1월 ~ 기간 끝
    prev: Sum               // 작년 1 ~ 12월 전체
    sameTo: number          // 같은 범위 = 1월 ~ sameTo월 (기간 끝 달의 지난달, 1월이면 0)
    curSame: Sum
    prevSame: Sum
  }
}

// ── 날짜 ────────────────────────────────────────────────
const shift = (d: string, days: number) => {
  const t = new Date(`${d}T00:00:00Z`); t.setUTCDate(t.getUTCDate() + days); return t.toISOString().slice(0, 10)
}
/** 작년 같은 날 (2/29 → 2/28) */
export const lastYearOf = (d: string) => {
  const y = Number(d.slice(0, 4)) - 1
  const md = d.slice(5) === '02-29' ? '02-28' : d.slice(5)
  return `${y}-${md}`
}
/** 어제 */
export const yesterdayOf = (today: string) => shift(today, -1)
/** 전 영업일 기간 — 어제가 근무일이면 어제 하루, 주말 · 공휴일이면 그 앞 근무일 ~ 어제 (월요일 = 금 ~ 일) */
export function prevBizRange(today: string, holidays: HolidayMap): { from: string; to: string } {
  const to = shift(today, -1)
  let from = to
  for (let i = 0; i < 14 && isOffDate(from, holidays); i++) from = shift(from, -1)
  return { from, to }
}

// ── 원본 읽기 ────────────────────────────────────────────
interface RawItem {
  id: string
  order_id: string
  line_no: number | null
  item_name: string | null
  order_kind: string | null
  quantity: number | null
  sale_price: number | null
  shipping_fee: number | null
  discount_amount: number | null
  line_total: number | null
  purchase_vendor_name: string | null
  purchase_price: number | null
  purchase_shipping: number | null
  purchase_total: number | null
  stock_role: string | null
  stock_cost: number | null
  channel: string | null
  memo: string | null
  is_canceled: boolean | null
  is_vip: boolean | null
  is_prepayment: boolean | null
  erp_orders: unknown
}
interface RawOrder {
  order_no: string
  order_date: string
  bank_name: string | null
  branch_name: string | null
  manager_name: string | null
  staff_name: string | null
  vendor_id: string | null
  customer_alias_id: string | null
  counselor_employee_id: string | null
  created_by_employee_id: string | null
  canceled_at: string | null
}

const ITEM_COLS = 'id, order_id, line_no, item_name, order_kind, quantity, sale_price, shipping_fee, discount_amount, line_total, purchase_vendor_name, purchase_price, purchase_shipping, purchase_total, stock_role, stock_cost, channel, memo, is_canceled, is_vip, is_prepayment'
const ORDER_COLS = 'order_no, order_date, bank_name, branch_name, manager_name, staff_name, vendor_id, customer_alias_id, counselor_employee_id, created_by_employee_id, canceled_at'

type LoadedRow = { it: RawItem; o: RawOrder; drop: 'canceled' | 'vip' | 'prepay' | null }

async function loadItems(admin: SupabaseClient, from: string, to: string) {
  const r = await fetchAllRows<RawItem>((f, t) => admin.from('erp_order_items')
    .select(`${ITEM_COLS}, erp_orders!inner(${ORDER_COLS})`)
    .gte('erp_orders.order_date', from).lte('erp_orders.order_date', to)
    .order('id').range(f, t))
  if ('error' in r) return r
  const out: LoadedRow[] = []
  for (const it of r.data) {
    const o = (Array.isArray(it.erp_orders) ? it.erp_orders[0] : it.erp_orders) as RawOrder | null
    if (!o) continue
    const drop = o.canceled_at || it.is_canceled ? 'canceled' : it.is_vip ? 'vip' : it.is_prepayment ? 'prepay' : null
    out.push({ it, o, drop })
  }
  return { data: out }
}

const chunk = <T,>(arr: T[], n: number) => { const o: T[][] = []; for (let i = 0; i < arr.length; i += n) o.push(arr.slice(i, i + n)); return o }

type Kind = 'main' | 'gift' | 'sample' | 'stock_in'
const kindOf = (it: RawItem): Kind =>
  it.stock_role === 'in' ? 'stock_in' : (it.order_kind ?? '').trim() === '샘플' ? 'sample' : isGiftItem(it.item_name) ? 'gift' : 'main'

const n = (v: unknown) => Number(v) || 0

export async function buildDailySales(admin: SupabaseClient, from: string, to: string): Promise<DailySalesReport | { error: string }> {
  const year = Number(to.slice(0, 4))
  const monthStart = `${to.slice(0, 7)}-01`
  const yearStart = `${year}-01-01`
  const prevFrom = `${year - 1}-01-01`
  const prevTo = `${year - 1}-12-31`
  const detailFrom = from < monthStart ? from : monthStart

  // 고정값이 있는 달은 ERP를 읽지 않는다(그해 첫 '고정값 없는 달'부터)
  let firstErpMonth = 1
  while (firstErpMonth <= 12 && fixedMonth(year, firstErpMonth)) firstErpMonth++
  const curLoadFrom = firstErpMonth > 12 ? detailFrom : `${year}-${String(firstErpMonth).padStart(2, '0')}-01`
  const prevAllFixed = Array.from({ length: 12 }, (_, i) => i + 1).every(m => fixedMonth(year - 1, m))
  const [cur, prev, emps] = await Promise.all([
    loadItems(admin, curLoadFrom < detailFrom ? curLoadFrom : detailFrom, to),
    prevAllFixed ? Promise.resolve({ data: [] as LoadedRow[] }) : loadItems(admin, prevFrom, prevTo),
    fetchAllRows<{ id: string; name: string }>((f, t) => admin.from('employees').select('id, name').order('id').range(f, t)),
  ])
  if ('error' in cur) return { error: cur.error }
  if ('error' in prev) return { error: prev.error }
  if ('error' in emps) return { error: emps.error }

  const empName = new Map(emps.data.map(e => [e.id, (e.name ?? '').trim()]))
  const empNames = new Set(emps.data.map(e => (e.name ?? '').trim()).filter(Boolean))

  const counselorOf = (it: RawItem, o: RawOrder) =>
    (it.channel ?? '').trim() || (o.counselor_employee_id ? empName.get(o.counselor_employee_id) ?? '' : '')
  const baseName = (s: string) => s.replace(/\s+/g, ' ').trim().split(' ')[0] ?? ''
  const groupOf = (counselor: string): GroupKey => {
    const nm = baseName(counselor)
    const solo = SOLO.find(s => nm === s.name || counselor.replace(/\s/g, '').startsWith(s.name))
    if (solo) return solo.key
    if (ETC_COUNSELORS.some(x => nm === x || counselor.replace(/\s/g, '').startsWith(x))) return 'etc'
    return nm && empNames.has(nm) ? 'support' : 'etc'
  }

  // ── 월별 총괄 (상품권 · 샘플 · 선매입 입고 제외) ──
  const monthCur = new Map<number, Sum>()
  const monthPrev = new Map<number, Sum>()
  for (const { it, o, drop } of cur.data) {
    if (drop || o.order_date < yearStart || kindOf(it) !== 'main') continue
    const m = Number(o.order_date.slice(5, 7))
    if (!monthCur.has(m)) monthCur.set(m, zero())
    add(monthCur.get(m)!, n(it.line_total), marginCostOf(it))
  }
  for (const { it, o, drop } of prev.data) {
    if (drop || kindOf(it) !== 'main') continue
    const m = Number(o.order_date.slice(5, 7))
    if (!monthPrev.has(m)) monthPrev.set(m, zero())
    add(monthPrev.get(m)!, n(it.line_total), marginCostOf(it))
  }
  const toMonth = Number(to.slice(5, 7))
  const sameTo = toMonth - 1
  const months: MonthCell[] = []
  const curTot = zero(); const prevTot = zero(); const curSame = zero(); const prevSame = zero()
  const plus = (t: Sum, x: Sum) => { t.sales += x.sales; t.cost += x.cost; t.count += x.count }
  const pick = (y: number, m: number, erp: Sum | undefined): [Sum | null, MonthSource | null] => {
    const f = fixedMonth(y, m)
    if (f) return [{ sales: f.sales, cost: f.cost, count: 1 }, 'fixed']
    return erp ? [erp, 'erp'] : [null, null]
  }
  for (let m = 1; m <= 12; m++) {
    const [c, cs] = m <= toMonth ? pick(year, m, monthCur.get(m)) : [null, null]
    const [p, ps] = pick(year - 1, m, monthPrev.get(m))
    if (c) { plus(curTot, c); if (m <= sameTo) plus(curSame, c) }
    if (p) { plus(prevTot, p); if (m <= sameTo) plus(prevSame, p) }
    months.push({ month: m, cur: c, prev: p, partial: m === toMonth, curSrc: cs, prevSrc: ps })
  }

  // ── 신규 판정 준비: 기간 안 주문의 매출처 ──
  const inRange = cur.data.filter(x => !x.drop && x.o.order_date >= from && x.o.order_date <= to)
  const aliasIds = Array.from(new Set(inRange.map(x => x.o.customer_alias_id).filter(Boolean) as string[]))
  const aliasVendor = new Map<string, string>()
  for (const ch of chunk(aliasIds, 150)) {
    const { data } = await admin.from('erp_vendor_aliases').select('id, vendor_id').in('id', ch)
    for (const a of data ?? []) if (a.vendor_id) aliasVendor.set(a.id as string, a.vendor_id as string)
  }
  const vendorOf = (o: RawOrder) => o.vendor_id ?? (o.customer_alias_id ? aliasVendor.get(o.customer_alias_id) ?? null : null)
  const vendorIds = Array.from(new Set(inRange.map(x => vendorOf(x.o)).filter(Boolean) as string[]))
  // 매출처별 ERP 첫 주문 (취소 제외, 주문일 → 주문번호 순)
  const firstOrder = new Map<string, { date: string; no: string }>()
  const hasDocHistory = new Set<string>()
  const allAliasOfVendor = new Map<string, string>()   // alias → vendor (매출처의 모든 별칭)
  for (const ch of chunk(vendorIds, 150)) {
    const [direct, aliases, docs] = await Promise.all([
      admin.from('erp_orders').select('order_no, order_date, vendor_id, canceled_at').in('vendor_id', ch).lte('order_date', to).limit(5000),
      admin.from('erp_vendor_aliases').select('id, vendor_id').eq('alias_type', 'customer').in('vendor_id', ch),
      admin.from('doc_sales_snapshot').select('vendor_id, total_sales, first_order_date').in('vendor_id', ch),
    ])
    const consider = (vid: string, date: string, no: string) => {
      const f = firstOrder.get(vid)
      if (!f || date < f.date || (date === f.date && no < f.no)) firstOrder.set(vid, { date, no })
    }
    for (const r of direct.data ?? []) if (!r.canceled_at && r.vendor_id) consider(r.vendor_id as string, r.order_date as string, r.order_no as string)
    for (const a of aliases.data ?? []) if (a.vendor_id) allAliasOfVendor.set(a.id as string, a.vendor_id as string)
    for (const d of docs.data ?? []) if (d.vendor_id && (n(d.total_sales) !== 0 || d.first_order_date)) hasDocHistory.add(d.vendor_id as string)
  }
  for (const ch of chunk(Array.from(allAliasOfVendor.keys()), 150)) {
    const { data } = await admin.from('erp_orders').select('order_no, order_date, customer_alias_id, canceled_at').in('customer_alias_id', ch).lte('order_date', to).limit(5000)
    for (const r of data ?? []) {
      if (r.canceled_at) continue
      const vid = allAliasOfVendor.get(r.customer_alias_id as string)
      if (!vid) continue
      const f = firstOrder.get(vid)
      const date = r.order_date as string, no = r.order_no as string
      if (!f || date < f.date || (date === f.date && no < f.no)) firstOrder.set(vid, { date, no })
    }
  }
  const isNewOrder = (o: RawOrder) => {
    const vid = vendorOf(o)
    if (!vid || hasDocHistory.has(vid)) return false
    const f = firstOrder.get(vid)
    return !!f && f.no === o.order_no
  }

  // ── 묶음 ──
  const groups = new Map<GroupKey, GroupBlock>()
  const getGroup = (k: GroupKey) => {
    let g = groups.get(k)
    if (!g) { g = { key: k, label: GROUP_LABEL[k], day: zero(), mtd: zero(), people: [], lines: [] }; groups.set(k, g) }
    return g
  }
  const person = (g: GroupBlock, name: string) => {
    let p = g.people.find(x => x.name === name)
    if (!p) { p = { name, day: zero(), mtd: zero() }; g.people.push(p) }
    return p
  }
  const day = zero(); const mtd = zero()
  const gift = { count: 0, sales: 0 }
  const excluded: DailyLine[] = []

  const sorted = [...cur.data].sort((a, b) =>
    a.o.order_date.localeCompare(b.o.order_date) || a.o.order_no.localeCompare(b.o.order_no) || n(a.it.line_no) - n(b.it.line_no))
  for (const { it, o, drop } of sorted) {
    if (o.order_date < monthStart && o.order_date < from) continue
    const kind = kindOf(it)
    const counselor = counselorOf(it, o) || '(상담자 없음)'
    const gk = groupOf(counselor)
    const sales = n(it.line_total)
    const cost = marginCostOf(it)
    const inDay = o.order_date >= from && o.order_date <= to
    const inMtd = o.order_date >= monthStart && o.order_date <= to

    if (kind === 'main' && !drop) {
      const g = getGroup(gk)
      const pName = baseName(counselor) || counselor
      if (inMtd) { add(g.mtd, sales, cost); add(mtd, sales, cost); if (gk === 'support' || gk === 'etc') add(person(g, pName).mtd, sales, cost) }
      if (inDay) { add(g.day, sales, cost); add(day, sales, cost); if (gk === 'support' || gk === 'etc') add(person(g, pName).day, sales, cost) }
    }
    if (!inDay) continue
    const processor = (o.created_by_employee_id ? empName.get(o.created_by_employee_id) : '') || (o.staff_name ?? '').trim()
    const customer = [o.bank_name, o.branch_name].map(s => (s ?? '').trim()).filter(Boolean).join(' ')
    const kindText = (it.order_kind ?? '').trim()
    const line: DailyLine = {
      order_id: it.order_id, order_no: o.order_no, order_date: o.order_date,
      customer, bank: (o.bank_name ?? '').trim(), branch: (o.branch_name ?? '').trim(), manager: honorify(o.manager_name), is_new: drop ? false : isNewOrder(o),
      counselor, processor, item_name: it.item_name ?? '', kind: kindText,
      qty: n(it.quantity), discount: n(it.discount_amount), sale_price: n(it.sale_price), shipping: n(it.shipping_fee), sales,
      purchase_vendor: (it.purchase_vendor_name ?? '').trim(), purchase_shipping: n(it.purchase_shipping),
      purchase_price: n(it.purchase_price), cost,
      profit: sales - cost, margin: marginOf(sales, cost),
      memo: (it.memo ?? '').trim(),
      flag: drop ?? (kind === 'main' ? null : kind),
      flag_note: drop === 'canceled' ? (o.canceled_at ? '주문 취소' : '품목 취소')
        : drop === 'prepay' ? (sales < 0 ? '선결제 사용(마이너스 줄) — 이 주문의 상품은 집계' : '선결제 받음 — 상품이 나갈 때 매출로 집계') : '',
      cost_pending: stockCostPending(it),
    }
    if (drop || kind === 'sample' || kind === 'stock_in') excluded.push(line)
    else {
      if (kind === 'gift') { gift.count += 1; gift.sales += sales }
      getGroup(gk).lines.push(line)
    }
  }
  excluded.sort((a, b) => EXCLUDED_ORDER.indexOf(a.flag as Exclude<LineFlag, null>) - EXCLUDED_ORDER.indexOf(b.flag as Exclude<LineFlag, null>))   // 안정 정렬 — 같은 구분 안은 주문일 · 주문번호 순
  for (const g of Array.from(groups.values())) g.people.sort((a, b) => b.mtd.sales - a.mtd.sales || a.name.localeCompare(b.name))
  // 다섯 묶음 모두 실적이 없어도 보여 준다(누적표 가로 배열 — 2026-12-10)
  for (const k of GROUP_ORDER) getGroup(k)

  return {
    from, to, monthStart,
    groups: GROUP_ORDER.filter(k => groups.has(k)).map(k => groups.get(k)!),
    day, mtd, gift, excluded,
    monthly: { year, months, cur: curTot, prev: prevTot, sameTo, curSame, prevSame },
  }
}
