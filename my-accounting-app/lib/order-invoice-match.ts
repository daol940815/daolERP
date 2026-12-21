import { pairCancelInvoices } from './cancel-pair-rule'
import type { SupabaseClient } from '@supabase/supabase-js'
import { addInvoiceSettled } from './source-settle'
import { loadNonInvoiceCover } from './invoice-cover'
import { fetchAllRows } from '@/lib/fetch-all-rows'
import { MATCH_RULES } from '@/lib/matching-rules'
import { loadBillingFamily } from '@/lib/billing'
import { loadCanceledInvoices } from '@/lib/payment-cancel-meta'
import { loadRecordedInvoiceVat, vatCompatible, type OrderVat } from '@/lib/payment-kind-server'

// ── 주문 ↔ 매출 계산서 연결 후보 (매출 사이클 3단 대사의 가운데 변) ──────────
// 한 매출처의 "계산서 미연결 주문"과 "미배분 매출 계산서"를 놓고 조합을 찾는다.
//   A. 1:1 정확 일치 (주문 순매출 = 계산서 합계)
//   B. 합산 발행: 계산서 1장 = 주문 여러 건의 합 (몰아서 발행)
//   C. 분할 발행: 주문 1건 = 계산서 여러 장의 합 (나눠서 발행)
// 원칙: 후보만 만든다 — 연결 확정은 사용자가 한다.
// 날짜: 주문 후 발행이 원칙 — 발행일이 주문일 -7일(유예) ~ +120일 창 (30일 우선).
// 취소쌍(원+취소 합계 0, 90일 이내) 계산서는 발행 자체가 무효라 후보에서 제외한다.
// 과세 구분(1304, 2026-11-18): 주문에 구분을 적은 계산서 발행 기록이 있으면 같은 종류(과세 · 면세)의 계산서하고만 조합한다.
//   목록에는 다른 종류도 내려보내고(vat · tax_type), 화면이 접어서 보여 준다. 저장은 서버가 다시 막는다.
// 청구처(114): 본점 법인으로 계산서가 나가는 부서는 '청구처 가족' 범위에서 찾는다 —
//   부서에서 열면 주문 = 그 부서, 계산서 = 자기 것 + 청구처 법인 것
//   청구처 법인에서 열면 주문 = 법인 + 소속 부서 전부, 계산서 = 법인 것

export interface LinkOrder {
  id: string
  order_no: string
  order_date: string
  net_amount: number
  remaining: number   // 청구 금액 − 카드 · 현금영수증으로 받은 금액 − 기연결 계산서 금액 (2026-11-26)
  vendor_name?: string // 청구처 가족 범위일 때 주문처(부서) 이름
  vat?: OrderVat       // 계산서 발행 기록에 적은 과세 구분 (없으면 미기재 · 기록 없음)
  other_paid?: number  // 카드 · 현금영수증으로 받아 잔액에서 뺀 금액 (2026-11-26)
  records?: LinkOrderRecord[]   // 계산서 발행 기록 (2026-12-08, 연결 창 API가 채운다)
  rec_open?: number             // 기록 금액 중 아직 계산서가 연결되지 않은 금액
}
export interface LinkInvoice {
  id: string
  issue_date: string
  total_amount: number
  item_name: string | null
  remaining: number   // 합계 - 기배분 금액
  vendor_name?: string // 청구처 법인 계산서일 때 발행 법인 이름
  tax_type?: string | null   // taxable | exempt
  // 판단 근거 (2026-12-08) — 품목 · 금액이 같은 계산서를 가르는 자료
  approval?: string            // 승인번호(숫자만 24자리)
  counterparty_name?: string | null
  supply_amount?: number | null
  tax_amount?: number | null
  note?: string | null
  payments?: InvoicePaid[]     // 이 계산서에 이미 붙은 통장 입금
}
export interface InvoicePaid { date: string; name: string | null; amount: number }
// 주문의 계산서 발행 기록 (그 주문 몫 · 그중 계산서가 연결된 금액)
export interface LinkOrderRecord { record_id: string; pay_date: string; vat: string | null; approval: string; amount: number; linked: number }

const digits = (v: string | null | undefined) => String(v ?? '').replace(/\D/g, '')
// 계산서에 붙은 통장 입금 — 입금일 · 입금자 · 금액
export async function loadInvoicePayments(admin: SupabaseClient, invoiceIds: string[]): Promise<Map<string, InvoicePaid[]>> {
  const out = new Map<string, InvoicePaid[]>()
  const ids = Array.from(new Set(invoiceIds))
  for (let i = 0; i < ids.length; i += 100) {
    const { data } = await admin.from('tax_invoice_payments')
      .select('tax_invoice_id, amount, transaction:transactions(tx_date, counterparty_name)').in('tax_invoice_id', ids.slice(i, i + 100))
    for (const p of (data ?? []) as unknown as { tax_invoice_id: string; amount: number | null; transaction: { tx_date: string; counterparty_name: string | null } | { tx_date: string; counterparty_name: string | null }[] | null }[]) {
      const t = Array.isArray(p.transaction) ? p.transaction[0] : p.transaction
      const a = out.get(p.tax_invoice_id) ?? []
      a.push({ date: String(t?.tx_date ?? '').slice(0, 10), name: t?.counterparty_name ?? null, amount: Number(p.amount ?? 0) })
      out.set(p.tax_invoice_id, a)
    }
  }
  return out
}
export interface LinkGroup {
  type: 'exact' | 'combined_orders' | 'split_invoices'
  label: string
  orders: LinkOrder[]
  invoices: LinkInvoice[]
  amount: number
  links: { orderId: string; taxInvoiceId: string; amount: number; issueDate: string }[]
}

const MAX_COMBO = 8
const MAX_NODES = 30000
const FAR = MATCH_RULES.SPLIT_MAX_WINDOW_DAYS   // 주문 후 최대 탐색 일수 (120)
const NEAR = MATCH_RULES.SPLIT_NEAR_WINDOW_DAYS // 1차 탐색 창 (30)
const PRE_GRACE = MATCH_RULES.MANUAL_PRE_GRACE_DAYS // 발행이 주문보다 이른 유예 (7)
const CANCEL_PAIR_DAYS = 90

export const isMissingOrderInvoiceTable = (msg: string | null | undefined) =>
  !!msg && (/42P01/.test(msg) || /erp_order_invoices/.test(msg))

const dayDiff = (a: string, b: string) =>
  (new Date(a.slice(0, 10)).getTime() - new Date(b.slice(0, 10)).getTime()) / 86_400_000

function findSubset(items: { id: string; amount: number }[], target: number): string[] | null {
  const sorted = [...items].sort((a, b) => b.amount - a.amount)
  const suffix: number[] = new Array(sorted.length + 1).fill(0)
  for (let i = sorted.length - 1; i >= 0; i--) suffix[i] = suffix[i + 1] + sorted[i].amount
  let nodes = 0
  const pick: string[] = []
  const dfs = (idx: number, remain: number, depth: number): boolean => {
    if (remain === 0) return depth >= 2
    if (idx >= sorted.length || depth >= MAX_COMBO) return false
    if (remain < 0 || suffix[idx] < remain) return false
    if (++nodes > MAX_NODES) return false
    pick.push(sorted[idx].id)
    if (dfs(idx + 1, remain - sorted[idx].amount, depth + 1)) return true
    pick.pop()
    return dfs(idx + 1, remain, depth)
  }
  return dfs(0, target, 0) ? [...pick] : null
}

// 취소쌍 제외 — 같은 매출처 계산서 안에서 +A와 -A(90일 이내)를 짝지어 둘 다 제외
function excludeCancelPairs<T extends { id: string; issue_date: string; total_amount: number; item_name?: string | null }>(rows: T[]): T[] {
  // 짝짓기 규칙은 lib/cancel-pair-rule.ts — 취소 계산서보다 먼저 발행된 원 계산서 우선(같은 날 재발행분을 숨기지 않게, 2026-12-21)
  const m = pairCancelInvoices(rows.map(r => ({ id: r.id, issue_date: r.issue_date, total_amount: r.total_amount, group: 'g', item: r.item_name ?? null })), CANCEL_PAIR_DAYS)
  const excluded = new Set<string>(Array.from(m).flat())
  return rows.filter(r => r.total_amount > 0 && !excluded.has(r.id))
}

export async function buildInvoiceLinkCandidates(
  admin: SupabaseClient,
  vendorId: string,
  fromDate?: string | null,  // 주문일 하한 — 화면의 조회 기간과 연동 (과거는 기간을 넓혀 실행)
): Promise<{ orders: LinkOrder[]; invoices: LinkInvoice[]; groups: LinkGroup[] } | { error: string; missingTable?: boolean }> {

  // 청구처 가족 범위 — 114 미적용이거나 지정이 없으면 이 매출처 하나
  const fam = await loadBillingFamily(admin, vendorId)
  const isRoot = fam.root === vendorId && fam.members.length > 1
  const orderVendorIds = isRoot ? fam.members : [vendorId]
  const invoiceVendorIds = fam.root !== vendorId ? [vendorId, fam.root] : [vendorId]
  const nameOf = new Map<string, string>()
  if (orderVendorIds.length > 1 || invoiceVendorIds.length > 1) {
    const ids = Array.from(new Set([...orderVendorIds, ...invoiceVendorIds]))
    for (let i = 0; i < ids.length; i += 150) {
      const { data } = await admin.from('vendors').select('id, name').in('id', ids.slice(i, i + 150))
      for (const v of data ?? []) nameOf.set(v.id as string, v.name as string)
    }
  }

  // 대상 매출처의 ERP 별칭 → 주문
  const aliasVendor = new Map<string, string>()
  for (let i = 0; i < orderVendorIds.length; i += 150) {
    const r = await fetchAllRows<{ id: string; vendor_id: string }>((f, t) =>
      admin.from('erp_vendor_aliases').select('id, vendor_id').eq('alias_type', 'customer')
        .in('vendor_id', orderVendorIds.slice(i, i + 150)).range(f, t))
    if ('error' in r) return { error: r.error }
    for (const a of r.data) aliasVendor.set(a.id, a.vendor_id)
  }
  const aliasIds = Array.from(aliasVendor.keys())

  const orderRows: { id: string; order_no: string; order_date: string; total_amount: number | null; customer_alias_id: string | null }[] = []
  for (let i = 0; i < aliasIds.length; i += 50) {
    const r = await fetchAllRows<typeof orderRows[number]>((f, t) => {
      let q = admin.from('erp_orders')
        .select('id, order_no, order_date, total_amount, customer_alias_id')
        .in('customer_alias_id', aliasIds.slice(i, i + 50))
      if (fromDate) q = q.gte('order_date', fromDate)
      return q.range(f, t)
    })
    if ('error' in r) return { error: r.error }
    orderRows.push(...r.data)
  }

  // 순매출 = 취소 · VIP · 선결제가 아닌 품목 합 (lib/receivable.ts 표준, 2026-11-18)
  //   '총액 − 제외 품목'은 쓰지 않는다 — 직접 입력 주문은 수정할 때 바뀐 품목을 취소 행으로 남기고 총액에서는 이미 빼므로
  //   취소 행을 한 번 더 빼면 순매출이 0 이하가 되어 미연결 목록에서 사라졌다(기프트 광개토 사례).
  const orderIds = orderRows.map(o => o.id)
  const netByOrder = new Map<string, number>()
  for (let i = 0; i < orderIds.length; i += 100) {
    const r = await fetchAllRows<{ order_id: string; line_total: number | null; is_canceled: boolean | null; is_vip: boolean | null; is_prepayment: boolean | null }>((f, t) =>
      admin.from('erp_order_items')
        .select('order_id, line_total, is_canceled, is_vip, is_prepayment')
        .in('order_id', orderIds.slice(i, i + 100))
        .range(f, t))
    if ('error' in r) return { error: r.error }
    for (const it of r.data) {
      // 계산서는 선결제분까지 포함해 발행한다 (1308, 2026-11-19 사용자 결정) — 연결 금액 = 청구 금액
      if (it.is_canceled) continue   // 계산서는 선결제(1308) · VIP(1312)까지 포함 — 청구 금액
      netByOrder.set(it.order_id, (netByOrder.get(it.order_id) ?? 0) + (it.line_total ?? 0))
    }
  }

  // 매출 계산서 (양수, 취소쌍 제외) — 부서면 자기 것 + 청구처 법인 것
  const invResult = await fetchAllRows<{ id: string; issue_date: string; total_amount: number; item_name: string | null; vendor_id: string; tax_type: string | null; approval_number: string | null; counterparty_name: string | null; supply_amount: number | null; tax_amount: number | null; note: string | null }>((f, t) =>
    admin.from('tax_invoices')
      .select('id, issue_date, total_amount, item_name, vendor_id, tax_type, approval_number, counterparty_name, supply_amount, tax_amount, note')
      .eq('direction', 'sales')
      .in('vendor_id', invoiceVendorIds)
      .range(f, t))
  if ('error' in invResult) return { error: invResult.error }
  // 주문에 이미 연결된 취소쌍(원 계산서 · 취소 계산서, 1305)은 먼저 뺀다 — 남겨 두면 아래 추정이 취소 계산서를 재발행 계산서와 짝지어 재발행분을 숨긴다
  const known = await loadCanceledInvoices(admin, invResult.data.map(r => r.id))
  // 취소쌍은 발행 법인 안에서만 짝짓는다
  const invoiceRows = invoiceVendorIds.flatMap(vid =>
    excludeCancelPairs(invResult.data.filter(r => r.vendor_id === vid && !known.originals.has(r.id) && !known.cancels.has(r.id)).map(r => ({ ...r, total_amount: r.total_amount ?? 0 }))))

  // 기존 연결(배분) — 주문·계산서 양쪽 잔액 계산
  const allocByOrder = new Map<string, number>()
  const allocByInvoice = new Map<string, number>()
  for (let i = 0; i < orderIds.length; i += 100) {
    const { data, error } = await admin
      .from('erp_order_invoices')
      .select('order_id, tax_invoice_id, amount')
      .in('order_id', orderIds.slice(i, i + 100))
    if (error) return { error: error.message, missingTable: isMissingOrderInvoiceTable(error.message) || error.code === '42P01' }
    for (const m of data ?? []) {
      allocByOrder.set(m.order_id as string, (allocByOrder.get(m.order_id as string) ?? 0) + (m.amount as number))
    }
  }
  const invoiceIds = invoiceRows.map(r => r.id)
  for (let i = 0; i < invoiceIds.length; i += 100) {
    const { data, error } = await admin
      .from('erp_order_invoices')
      .select('tax_invoice_id, amount')
      .in('tax_invoice_id', invoiceIds.slice(i, i + 100))
    if (error) return { error: error.message, missingTable: isMissingOrderInvoiceTable(error.message) || error.code === '42P01' }
    for (const m of data ?? []) {
      allocByInvoice.set(m.tax_invoice_id as string, (allocByInvoice.get(m.tax_invoice_id as string) ?? 0) + (m.amount as number))
    }
  }
  await addInvoiceSettled(admin, allocByInvoice)   // 이전 주문분으로 표시한 금액(1316)은 연결할 수 있는 금액에서 뺀다

  const recVat = await loadRecordedInvoiceVat(admin, orderIds)
  // 카드 · 현금영수증으로 받은 금액은 계산서로 덮을 금액이 아니다 (2026-11-26)
  const cover = await loadNonInvoiceCover(admin, orderIds)
  const orders: LinkOrder[] = orderRows
    .map(o => {
      const net = netByOrder.get(o.id) ?? 0
      const ov = o.customer_alias_id ? aliasVendor.get(o.customer_alias_id) : undefined
      return {
        id: o.id, order_no: o.order_no, order_date: o.order_date, net_amount: net, remaining: net - (cover.get(o.id)?.total ?? 0) - (allocByOrder.get(o.id) ?? 0),
        ...(isRoot && ov ? { vendor_name: nameOf.get(ov) } : {}),
        ...(recVat.has(o.id) ? { vat: recVat.get(o.id) } : {}),
        ...(cover.get(o.id) ? { other_paid: cover.get(o.id)!.total } : {}),
      }
    })
    .filter(o => o.remaining > 0)
    .sort((a, b) => a.order_date.localeCompare(b.order_date))

  const invoices: LinkInvoice[] = invoiceRows
    .map(r => ({
      id: r.id, issue_date: r.issue_date, total_amount: r.total_amount, item_name: r.item_name,
      remaining: r.total_amount - (allocByInvoice.get(r.id) ?? 0), tax_type: r.tax_type,
      approval: digits(r.approval_number), counterparty_name: r.counterparty_name, supply_amount: r.supply_amount, tax_amount: r.tax_amount, note: r.note,
      ...(r.vendor_id !== vendorId ? { vendor_name: nameOf.get(r.vendor_id) } : {}),
    }))
    .filter(r => r.remaining > 0)
    .sort((a, b) => a.issue_date.localeCompare(b.issue_date))
  const paid = await loadInvoicePayments(admin, invoices.map(v => v.id))
  for (const v of invoices) if (paid.has(v.id)) v.payments = paid.get(v.id)

  // ── 조합 탐색 (수금후보와 동일한 골격) ──
  const groups: LinkGroup[] = []
  const usedOrd = new Set<string>()
  const usedInv = new Set<string>()
  // 발행일 - 주문일 = lag, 허용 창: -PRE_GRACE ~ maxDays
  const invWindow = (o: LinkOrder, maxDays: number) => invoices.filter(v =>
    !usedInv.has(v.id) && vatCompatible(o.vat, v.tax_type) &&
    dayDiff(v.issue_date, o.order_date) >= -PRE_GRACE &&
    dayDiff(v.issue_date, o.order_date) <= maxDays)

  // A. 1:1 정확 일치 (주문일에서 가장 가까운 계산서)
  for (const o of orders) {
    const cands = invWindow(o, FAR).filter(v => v.remaining === o.remaining)
    if (!cands.length) continue
    const v = cands.sort((a, b) => Math.abs(dayDiff(a.issue_date, o.order_date)) - Math.abs(dayDiff(b.issue_date, o.order_date)))[0]
    usedOrd.add(o.id); usedInv.add(v.id)
    groups.push({
      type: 'exact', label: '1:1 정확 일치',
      orders: [o], invoices: [v], amount: o.remaining,
      links: [{ orderId: o.id, taxInvoiceId: v.id, amount: o.remaining, issueDate: v.issue_date }],
    })
  }

  // C. 주문 1건 = 계산서 여러 장 합 (분할 발행) — 30일 우선, 없으면 120일
  for (const o of orders) {
    if (usedOrd.has(o.id)) continue
    let picked: string[] | null = null
    for (const maxDays of [NEAR, FAR]) {
      const pool = invWindow(o, maxDays).map(v => ({ id: v.id, amount: v.remaining }))
      if (pool.length < 2) continue
      picked = findSubset(pool, o.remaining)
      if (picked) break
    }
    if (!picked) continue
    const chosen = invoices.filter(v => picked!.includes(v.id))
    usedOrd.add(o.id); chosen.forEach(v => usedInv.add(v.id))
    groups.push({
      type: 'split_invoices', label: `분할 발행 (계산서 ${chosen.length}장 합산)`,
      orders: [o], invoices: chosen, amount: o.remaining,
      links: chosen.map(v => ({ orderId: o.id, taxInvoiceId: v.id, amount: v.remaining, issueDate: v.issue_date })),
    })
  }

  // B. 계산서 1장 = 주문 여러 건 합 (합산 발행)
  for (const v of invoices) {
    if (usedInv.has(v.id)) continue
    const pool = orders
      .filter(o => !usedOrd.has(o.id) && vatCompatible(o.vat, v.tax_type) &&
        dayDiff(v.issue_date, o.order_date) >= -PRE_GRACE &&
        dayDiff(v.issue_date, o.order_date) <= FAR)
      .map(o => ({ id: o.id, amount: o.remaining }))
    if (pool.length < 2) continue
    const picked = findSubset(pool, v.remaining)
    if (!picked) continue
    const chosen = orders.filter(o => picked.includes(o.id))
    usedInv.add(v.id); chosen.forEach(o => usedOrd.add(o.id))
    groups.push({
      type: 'combined_orders', label: `합산 발행 (주문 ${chosen.length}건)`,
      orders: chosen, invoices: [v], amount: v.remaining,
      links: chosen.map(o => ({ orderId: o.id, taxInvoiceId: v.id, amount: o.remaining, issueDate: v.issue_date })),
    })
  }

  return { orders, invoices, groups }
}

// ── 다른 거래처 명의 계산서 찾기 (2026-11-17 사용자 승인 — 시안 docs/mockups/계산서연결_다른거래처_시안.html) ──
// 출장소 주문의 계산서가 지점 명의로 발행되는 경우처럼, 계산서가 주문의 매출처 · 청구처가 아닌 거래처에 붙어 있으면
// 연결 창 목록에 나오지 않는다. 금액 · 발행일 · 상호로 전체 매출 계산서에서 찾는다(후보만 — 연결 확정은 사용자).
//   · 양수 계산서, 남은 금액(합계 − 기배분) > 0, 취소쌍(같은 거래처의 −같은 금액, 90일 이내) 제외
//   · amounts: 남은 금액이 이 중 하나와 같은 것만(합계로 1차 조회 후 잔액으로 거른다) / 없으면 금액 조건 없음
export interface FoundInvoice extends LinkInvoice {
  counterparty_name: string | null
  vendor_id: string | null
  own?: boolean       // 이 매출처 · 청구처 명의
  blocked?: string    // 연결할 수 없는 이유 (withBlocked 일 때만 내려간다)
}

// 2026-12-08 (계산서 직접 연결 개선): 검색어가 상대 상호뿐 아니라 우리 매출처 이름 · 품목 · 비고 · 승인번호를 본다(띄어 쓴 낱말은 모두 맞아야 함).
//   ownVendorIds = 이 매출처 · 청구처 — 결과에 넣고 own 으로 표시. withBlocked = 연결할 수 없는 계산서도 사유와 함께 내려보낸다.
export async function searchSalesInvoices(
  admin: SupabaseClient,
  opts: { amounts?: number[]; from?: string | null; to?: string | null; q?: string | null; excludeVendorIds?: string[]; ownVendorIds?: string[]; withBlocked?: boolean; limit?: number },
): Promise<{ data: FoundInvoice[] } | { error: string }> {
  type Row = { id: string; issue_date: string; total_amount: number | null; item_name: string | null; vendor_id: string | null; counterparty_name: string | null; tax_type: string | null; approval_number: string | null; supply_amount: number | null; tax_amount: number | null; note: string | null }
  const COLS = 'id, issue_date, total_amount, item_name, vendor_id, counterparty_name, tax_type, approval_number, supply_amount, tax_amount, note'
  const amounts = Array.from(new Set((opts.amounts ?? []).filter(a => a > 0)))
  // PostgREST or 필터 문법을 깨는 글자는 뺀다
  const tokens = (opts.q ?? '').trim().split(/\s+/).map(t => t.replace(/[,()%*\\"]/g, '')).filter(Boolean).slice(0, 5)
  // 이름에 낱말이 모두 든 우리 매출처 — 은행 지점 계산서는 상호가 법인명이라 지점 이름은 매출처 이름에만 있다
  const nameVendorIds: string[] = []
  if (tokens.length) {
    let vq = admin.from('vendors').select('id')
    for (const t of tokens) vq = vq.ilike('name', `%${t}%`)
    const { data } = await vq.limit(300)
    nameVendorIds.push(...(data ?? []).map(v => v.id as string))
  }
  const byId = new Map<string, Row>()
  const amountChunks = amounts.length ? Array.from({ length: Math.ceil(amounts.length / 100) }, (_, i) => amounts.slice(i * 100, i * 100 + 100)) : [null]
  const run = async (ch: number[] | null, narrow: 'text' | string[] | null) => {
    const r = await fetchAllRows<Row>((f, t) => {
      let s = admin.from('tax_invoices').select(COLS)
        .eq('direction', 'sales').gt('total_amount', 0).order('issue_date', { ascending: false })
      if (ch) s = s.in('total_amount', ch)
      if (opts.from) s = s.gte('issue_date', opts.from)
      if (opts.to) s = s.lte('issue_date', opts.to)
      if (narrow === 'text') for (const tk of tokens) {
        const num = tk.replace(/\D/g, '')
        s = s.or(`counterparty_name.ilike.%${tk}%,item_name.ilike.%${tk}%,note.ilike.%${tk}%${num.length >= 4 ? `,approval_number.ilike.%${num}%` : ''}`)
      } else if (narrow) s = s.in('vendor_id', narrow)
      return s.range(f, t)
    })
    if ('error' in r) return r.error
    for (const x of r.data) byId.set(x.id, x)
    return null
  }
  for (const ch of amountChunks) {
    if (!tokens.length) { const e = await run(ch, null); if (e) return { error: e } }
    else {
      const e = await run(ch, 'text'); if (e) return { error: e }
      for (let i = 0; i < nameVendorIds.length; i += 100) { const e2 = await run(ch, nameVendorIds.slice(i, i + 100)); if (e2) return { error: e2 } }
    }
    if (!ch && byId.size > 2000) break
  }
  const rows = Array.from(byId.values()).sort((a, b) => b.issue_date.localeCompare(a.issue_date))
  const exclude = new Set(opts.excludeVendorIds ?? [])
  const own = new Set(opts.ownVendorIds ?? [])
  let cand = rows.filter(r => !(r.vendor_id && exclude.has(r.vendor_id)))
  if (!amounts.length) cand = cand.slice(0, 500)   // 금액 조건이 없으면 최근 것부터 상한
  const blocked = new Map<string, string>()

  // 취소쌍 제외
  const totals = Array.from(new Set(cand.map(r => -(r.total_amount ?? 0))))
  const negs: { id: string; vendor_id: string | null; total_amount: number; issue_date: string; item_name?: string | null }[] = []
  for (let i = 0; i < totals.length; i += 100) {
    const { data, error } = await admin.from('tax_invoices').select('id, vendor_id, total_amount, issue_date, item_name')
      .eq('direction', 'sales').in('total_amount', totals.slice(i, i + 100))
    if (error) return { error: error.message }
    negs.push(...((data ?? []) as typeof negs))
  }
  // 이미 주문에 연결된 취소쌍(1305)은 짝이 정해져 있다 — 그 취소 계산서로 다른 계산서(재발행분)를 지우지 않는다
  const knownPairs = await loadCanceledInvoices(admin, [...cand.map(r => r.id), ...negs.map(n => n.id)])
  for (const r of cand) if (knownPairs.originals.has(r.id)) blocked.set(r.id, '취소된 계산서(취소 계산서와 짝)')
  // 취소 계산서 하나에 원 계산서 하나만 막는다(1:1 — 예전에는 같은 금액 + 계산서를 모두 막아 재발행분까지 숨겼다, 2026-12-21)
  {
    const free = cand.filter(r => !blocked.has(r.id))
    const negFree = negs.filter(x => !knownPairs.cancels.has(x.id))
    const negById = new Map(negFree.map(n => [n.id, n]))
    const m = pairCancelInvoices([
      ...free.map(r => ({ id: r.id, issue_date: r.issue_date, total_amount: r.total_amount ?? 0, group: r.vendor_id ?? '', item: (r as { item_name?: string | null }).item_name ?? null })),
      ...negFree.map(n => ({ id: n.id, issue_date: n.issue_date, total_amount: Number(n.total_amount), group: n.vendor_id ?? '', item: n.item_name ?? null })),
    ], CANCEL_PAIR_DAYS)
    for (const [negId, posId] of Array.from(m)) { const n = negById.get(negId)!; blocked.set(posId, `취소 계산서와 짝(${n.issue_date.slice(5, 10)} ${Number(n.total_amount).toLocaleString('ko-KR')})`) }
  }
  if (!opts.withBlocked) cand = cand.filter(r => !blocked.has(r.id))

  // 남은 금액
  const alloc = new Map<string, number>()
  const linkedOrders = new Map<string, string[]>()
  const ids = cand.map(r => r.id)
  for (let i = 0; i < ids.length; i += 100) {
    const { data, error } = await admin.from('erp_order_invoices').select('tax_invoice_id, order_id, amount').in('tax_invoice_id', ids.slice(i, i + 100))
    if (error) return { error: error.message }
    for (const m of data ?? []) {
      alloc.set(m.tax_invoice_id as string, (alloc.get(m.tax_invoice_id as string) ?? 0) + Number(m.amount ?? 0))
      const a = linkedOrders.get(m.tax_invoice_id as string) ?? []; a.push(m.order_id as string); linkedOrders.set(m.tax_invoice_id as string, a)
    }
  }
  const linkAlloc = new Map(alloc)
  await addInvoiceSettled(admin, alloc)   // 이전 주문분으로 표시한 금액(1316)
  const want = amounts.length ? new Set(amounts) : null
  const remainOf = (r: Row) => (r.total_amount ?? 0) - (alloc.get(r.id) ?? 0)
  if (opts.withBlocked) {
    // 전액 연결 · 이전 주문분 — 금액 조건이 있으면 합계가 그 금액인 것만 보여 준다
    const full = cand.filter(r => !blocked.has(r.id) && remainOf(r) <= 0 && (!want || want.has(r.total_amount ?? 0)))
    const oIds = Array.from(new Set(full.flatMap(r => linkedOrders.get(r.id) ?? [])))
    const orderNo = new Map<string, string>()
    for (let i = 0; i < oIds.length; i += 150) {
      const { data } = await admin.from('erp_orders').select('id, order_no').in('id', oIds.slice(i, i + 150))
      for (const o of data ?? []) orderNo.set(o.id as string, o.order_no as string)
    }
    for (const r of full) {
      const nos = Array.from(new Set((linkedOrders.get(r.id) ?? []).map(o => orderNo.get(o)).filter((x): x is string => !!x)))
      const settled = (alloc.get(r.id) ?? 0) - (linkAlloc.get(r.id) ?? 0)
      blocked.set(r.id, nos.length
        ? `이미 ${nos[0]}${nos.length > 1 ? ` 외 ${nos.length - 1}건` : ''}에 ${settled > 0 ? '연결 · 나머지는 이전 주문분' : '전액 연결됨'}`
        : '이전 주문분으로 표시됨')
    }
  }
  const vIds = Array.from(new Set(cand.map(r => r.vendor_id).filter((x): x is string => !!x)))
  const vName = new Map<string, string>()
  for (let i = 0; i < vIds.length; i += 150) {
    const { data } = await admin.from('vendors').select('id, name').in('id', vIds.slice(i, i + 150))
    for (const v of data ?? []) vName.set(v.id as string, v.name as string)
  }
  const out: FoundInvoice[] = cand
    .map(r => ({
      id: r.id, issue_date: r.issue_date, total_amount: r.total_amount ?? 0, item_name: r.item_name,
      remaining: Math.max(0, remainOf(r)),
      counterparty_name: r.counterparty_name, vendor_id: r.vendor_id, tax_type: r.tax_type,
      approval: digits(r.approval_number), supply_amount: r.supply_amount, tax_amount: r.tax_amount, note: r.note,
      vendor_name: r.vendor_id ? vName.get(r.vendor_id) ?? r.counterparty_name ?? '(이름 없음)' : `${r.counterparty_name ?? '상호 없음'} (거래처 미연결)`,
      ...(r.vendor_id && own.has(r.vendor_id) ? { own: true } : {}),
      ...(blocked.has(r.id) ? { blocked: blocked.get(r.id) } : {}),
    }))
    .filter(r => r.blocked
      ? (!want || want.has(r.total_amount))
      : r.remaining > 0 && (!want || want.has(r.remaining)))
    .sort((a, b) => Number(!!a.blocked) - Number(!!b.blocked))
  const res = out.slice(0, opts.limit ?? 100)
  if (opts.withBlocked) {
    const paid = await loadInvoicePayments(admin, res.filter(r => !r.blocked).map(r => r.id))
    for (const r of res) if (paid.has(r.id)) r.payments = paid.get(r.id)
  }
  return { data: res }
}

// 발행일이 주문일 기준 추천 창(−7일 ~ +120일) 안인지 — 계산서 확인 탭의 후보 판정이 연결 창 추천과 같은 기준을 쓴다
export const inInvoiceWindow = (issueDate: string, orderDate: string) => {
  const lag = dayDiff(issueDate, orderDate)
  return lag >= -PRE_GRACE && lag <= FAR
}
