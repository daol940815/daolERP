import type { SupabaseClient } from '@supabase/supabase-js'
import { branchOnly, hasPrepayContact } from '@/lib/prepay-owner'
import type { ErpReceivableRow, ErpPayableRow, ErpPaymentTerm, ErpAgingRow, AgingBuckets } from '@/types/erp'
import { isMissingMatchTable } from '@/lib/erp-matching'
import { isLegacyPurchaseVendor } from '@/lib/legacy-receivable'
import { cutoffAlloc, outstandingOf, type ReceivableOrderLike } from '@/lib/receivable'

const PAGE_SIZE = 1000

// Supabase 프로젝트의 PostgREST 설정(max-rows, 기본 1000)을 넘는 .limit() 요청은
// 서버가 조용히 잘라서 반환한다 — 데이터가 늘어나면 큰 .limit() 한 번으로는 전체를
// 못 읽어와 합계가 실제보다 적게 집계되는 문제가 생긴다. range()로 페이지를 나눠
// 끝까지 읽어와야 안전하다.
async function fetchAllRows<T>(
  buildPage: (from: number, to: number) => PromiseLike<{ data: T[] | null; error: { message: string } | null }>,
): Promise<{ data: T[] } | { error: string }> {
  const rows: T[] = []
  let from = 0
  while (true) {
    const { data, error } = await buildPage(from, from + PAGE_SIZE - 1)
    if (error) return { error: error.message }
    rows.push(...(data ?? []))
    if (!data || data.length < PAGE_SIZE) break
    from += PAGE_SIZE
  }
  return { data: rows }
}

type PayableItemAgg = { purchase_alias_id: string; settlement_month: string | null; item_count: number; purchase_total: number }

// 정산월×매입처 품목 집계 — DB 집계 RPC(erp_payable_item_summary) 우선,
// 마이그레이션 036 미적용 시 앱-사이드 품목 스캔으로 폴백.
async function loadPayableItemSummary(
  admin: SupabaseClient,
  monthFrom: string | null,
  monthTo: string | null,
): Promise<{ rows: PayableItemAgg[] } | { error: string }> {
  const rpc = await fetchAllRows<{ purchase_alias_id: string; settlement_month: string | null; item_count: number | string; purchase_total: number | string }>((f, t) =>
    admin.rpc('erp_payable_item_summary', { p_from: monthFrom, p_to: monthTo }).range(f, t),
  )
  if (!('error' in rpc)) {
    return {
      rows: rpc.data.map(r => ({
        purchase_alias_id: r.purchase_alias_id,
        settlement_month: r.settlement_month,
        item_count: Number(r.item_count) || 0,
        purchase_total: Number(r.purchase_total) || 0,
      })),
    }
  }
  if (!/erp_payable_item_summary/.test(rpc.error)) return { error: rpc.error }

  const itemsResult = await fetchAllRows<{ purchase_alias_id: string; settlement_month: string | null; purchase_total: number | null }>((rFrom, rTo) => {
    let iq = admin
      .from('erp_order_items')
      .select('purchase_alias_id, settlement_month, purchase_total')
      .eq('is_canceled', false)
      .eq('is_vip', false)
      .eq('is_prepayment', false)
      .not('purchase_alias_id', 'is', null)
      .range(rFrom, rTo)
    if (monthFrom) iq = iq.gte('settlement_month', monthFrom)
    if (monthTo)   iq = iq.lte('settlement_month', monthTo)
    return iq
  })
  if ('error' in itemsResult) return { error: itemsResult.error }
  const m = new Map<string, PayableItemAgg>()
  for (const it of itemsResult.data) {
    const key = `${it.purchase_alias_id}|${it.settlement_month ?? ''}`
    let a = m.get(key)
    if (!a) { a = { purchase_alias_id: it.purchase_alias_id, settlement_month: it.settlement_month, item_count: 0, purchase_total: 0 }; m.set(key, a) }
    a.item_count += 1
    a.purchase_total += it.purchase_total ?? 0
  }
  return { rows: Array.from(m.values()) }
}

// ── 매출처(은행·지점)별 미수금 현황 집계 ──────────────
// 취소/VIP/선결제 품목은 순매출에서 제외, 미수금은 ERP 주문 단위 값 사용
// staff(다올직원) 지정 시 해당 직원이 담당자로 기재된 주문만 집계
//
// 1순위: DB 집계 RPC(erp_receivable_summary/erp_receivable_staff_names).
// 폴백: 마이그레이션 037 미적용 시 앱-사이드 집계(buildReceivableFromOrders).
export async function buildReceivableRows(
  admin: SupabaseClient,
  from: string | null,
  to: string | null,
  staff?: string | null,
): Promise<{ rows: ErpReceivableRow[]; staffNames: string[] } | { error: string }> {
  const staffArg = staff && staff.trim() ? staff : null

  const sumResp = await admin.rpc('erp_receivable_summary', { p_from: from, p_to: to, p_staff: staffArg })
  if (sumResp.error) {
    const missing = sumResp.error.code === 'PGRST202' || /erp_receivable_summary/.test(sumResp.error.message ?? '')
    if (!missing) return { error: sumResp.error.message }
    return buildReceivableFromOrders(admin, from, to, staff)
  }

  const staffResp = await admin.rpc('erp_receivable_staff_names', { p_from: from, p_to: to })
  if (staffResp.error) return { error: staffResp.error.message }
  const staffNames = ((staffResp.data ?? []) as { staff_name: string }[])
    .map(r => r.staff_name)
    .sort((a, b) => a.localeCompare(b, 'ko'))

  const aliasesResult = await fetchAllRows<{ id: string; erp_name: string | null; vendor_id: string | null; vendors: unknown }>((rFrom, rTo) =>
    admin.from('erp_vendor_aliases').select('id, erp_name, vendor_id, vendors(name)').eq('alias_type', 'customer').range(rFrom, rTo),
  )
  if ('error' in aliasesResult) return { error: aliasesResult.error }
  const aliasInfo = new Map(aliasesResult.data.map(a => [a.id, a]))

  const pcA = await hasPrepayContact(admin)   // 지점 잔액 — 고객 개인 선결제(1320)는 빼고
  const prepaysResult = await fetchAllRows<{ alias_id: string; entry_type: string; amount: number }>((rFrom, rTo) =>
    branchOnly(admin.from('erp_prepayments').select('alias_id, entry_type, amount').eq('direction', 'customer'), pcA).order('id').range(rFrom, rTo),
  )
  if ('error' in prepaysResult) return { error: prepaysResult.error }
  const prepayBalance = new Map<string, number>()
  for (const e of prepaysResult.data) {
    prepayBalance.set(e.alias_id, (prepayBalance.get(e.alias_id) ?? 0) + (e.entry_type === 'deposit' ? e.amount : -e.amount))
  }

  type SumRow = {
    alias_id: string | null; order_count: number | string; total_amount: number | string; excluded_amount: number | string
    outstanding_amount: number | string; outstanding_count: number | string; staff_names: string[] | null
  }
  const rows: ErpReceivableRow[] = ((sumResp.data ?? []) as SumRow[]).map(s => {
    const alias = s.alias_id ? aliasInfo.get(s.alias_id) : null
    return {
      alias_id: s.alias_id ?? null,
      erp_name: (alias?.erp_name as string | undefined) ?? '매출처 미지정',
      vendor_id: (alias?.vendor_id as string | null) ?? null,
      vendor_name: (alias?.vendors as { name?: string } | null)?.name ?? null,
      order_count: Number(s.order_count) || 0,
      total_amount: Number(s.total_amount) || 0,
      excluded_amount: Number(s.excluded_amount) || 0,
      outstanding_amount: Number(s.outstanding_amount) || 0,
      outstanding_count: Number(s.outstanding_count) || 0,
      prepay_balance: prepayBalance.get(s.alias_id ?? '') ?? 0,
      staff_names: (s.staff_names ?? []).slice().sort((a, b) => a.localeCompare(b, 'ko')),
    }
  })
  rows.sort((a, b) => b.outstanding_amount - a.outstanding_amount || b.total_amount - a.total_amount)
  return { rows, staffNames }
}

// ── 폴백: 앱-사이드 미수금 집계 (RPC 미적용 시) ──
async function buildReceivableFromOrders(
  admin: SupabaseClient,
  from: string | null,
  to: string | null,
  staff?: string | null,
): Promise<{ rows: ErpReceivableRow[]; staffNames: string[] } | { error: string }> {
  const ordersResult = await fetchAllRows((rFrom, rTo) => {
    let oq = admin
      .from('erp_orders')
      .select('id, customer_alias_id, bank_name, branch_name, total_amount, outstanding_amount, collect_status, staff_name, source, updated_at')
      .not('order_no', 'like', 'S%')   // 선매입 문서 제외 (lib/stock-doc.ts)
      .range(rFrom, rTo)
    if (from) oq = oq.gte('order_date', from)
    if (to)   oq = oq.lte('order_date', to)
    return oq
  })
  if ('error' in ordersResult) return { error: ordersResult.error }
  const allOrders = ordersResult.data

  // 기간 내 전체 담당직원 목록 (필터 드롭다운용)
  const staffSet = new Set<string>()
  for (const o of allOrders ?? []) {
    const s = (o.staff_name as string | null)?.trim()
    if (s) staffSet.add(s)
  }
  const staffNames = Array.from(staffSet).sort((a, b) => a.localeCompare(b, 'ko'))

  const orders = staff
    ? (allOrders ?? []).filter(o => ((o.staff_name as string | null)?.trim() ?? '') === staff)
    : (allOrders ?? [])

  const orderIds = orders.map(o => o.id as string)

  // 주문별 제외 금액(취소/VIP/선결제 품목 합계) — 화면 표시용
  // RPC(POST body로 order_id 배열 전달)로 일괄 조회 — .in()으로 나눠 조회하면
  // 조회 기간이 길어져 주문 건수가 많을 때 URL이 비대해져 fetch가 실패할 수 있음
  const excludedByOrder = new Map<string, number>()
  if (orderIds.length > 0) {
    const { data: exclusions, error: ie } = await admin
      .rpc('erp_order_item_exclusions', { p_order_ids: orderIds })
    if (ie) return { error: ie.message }
    for (const row of exclusions ?? []) {
      excludedByOrder.set(row.order_id as string, (row.excluded_amount as number) || 0)
    }
  }

  // 순매출은 비제외 품목 합(lib/receivable.ts 표준) — 품목 전체를 청크로 읽는다
  const netByOrder = new Map<string, number>()
  const prepayByOrder = new Map<string, number>()   // 유효 선결제 — 미수 상한에 더한다(1308)
  for (let i = 0; i < orderIds.length; i += 300) {
    const chunk = orderIds.slice(i, i + 300)
    const itRes = await fetchAllRows<{ order_id: string; line_total: number | null; is_canceled: boolean | null; is_vip: boolean | null; is_prepayment: boolean | null }>((rFrom, rTo) =>
      admin
        .from('erp_order_items')
        .select('order_id, line_total, is_canceled, is_vip, is_prepayment')
        .in('order_id', chunk)
        .range(rFrom, rTo),
    )
    if ('error' in itRes) return { error: itRes.error }
    for (const it of itRes.data) {
      if ((it.is_prepayment || it.is_vip) && !it.is_canceled) prepayByOrder.set(it.order_id, (prepayByOrder.get(it.order_id) ?? 0) + (it.line_total || 0))   // 받을 돈 = 순매출 + 선결제 + VIP(1312)
      if (it.is_canceled || it.is_vip || it.is_prepayment) continue
      netByOrder.set(it.order_id, (netByOrder.get(it.order_id) ?? 0) + (it.line_total || 0))
    }
  }

  // 주문별 매칭 입금 — 표준 미수(lib/receivable.ts)는 업로드 컷오프를 보려고
  // 입금일(paid_date)이 필요하므로 집계 RPC 대신 원본을 청크로 읽는다.
  const matchesByOrder = new Map<string, { amount: number; paid_date: string | null }[]>()
  for (let i = 0; i < orderIds.length; i += 300) {
    const chunk = orderIds.slice(i, i + 300)
    const mRes = await fetchAllRows<{ order_id: string; amount: number; paid_date: string | null }>((rFrom, rTo) =>
      admin
        .from('erp_payment_matches')
        .select('order_id, amount, paid_date')
        .in('order_id', chunk)
        .range(rFrom, rTo),
    )
    if ('error' in mRes) {
      if (!isMissingMatchTable({ message: mRes.error })) return { error: mRes.error }
      break
    }
    for (const m of mRes.data) {
      const arr = matchesByOrder.get(m.order_id)
      if (arr) arr.push(m)
      else matchesByOrder.set(m.order_id, [m])
    }
  }

  // 별칭 정보 + 거래처명
  const aliasesResult = await fetchAllRows<{ id: string; erp_name: string | null; vendor_id: string | null; vendors: unknown }>((rFrom, rTo) =>
    admin
      .from('erp_vendor_aliases')
      .select('id, erp_name, vendor_id, vendors(name)')
      .eq('alias_type', 'customer')
      .range(rFrom, rTo),
  )
  if ('error' in aliasesResult) return { error: aliasesResult.error }
  const aliasInfo = new Map(aliasesResult.data.map(a => [a.id, a]))

  // 선결제 잔액 (매출처)
  const pcB = await hasPrepayContact(admin)
  const prepaysResult = await fetchAllRows<{ alias_id: string; entry_type: string; amount: number }>((rFrom, rTo) =>
    branchOnly(admin
      .from('erp_prepayments')
      .select('alias_id, entry_type, amount')
      .eq('direction', 'customer'), pcB)   // 지점 잔액 — 고객 개인 선결제(1320)는 빼고
      .order('id').range(rFrom, rTo),
  )
  if ('error' in prepaysResult) return { error: prepaysResult.error }
  const prepayBalance = new Map<string, number>()
  for (const e of prepaysResult.data) {
    const cur = prepayBalance.get(e.alias_id as string) ?? 0
    prepayBalance.set(e.alias_id as string, cur + (e.entry_type === 'deposit' ? e.amount : -e.amount))
  }

  const groups = new Map<string, ErpReceivableRow>()
  const staffByGroup = new Map<string, Set<string>>()
  for (const o of orders) {
    const key = (o.customer_alias_id as string | null) ?? '__none__'
    let g = groups.get(key)
    if (!g) {
      const alias = key === '__none__' ? null : aliasInfo.get(key)
      g = {
        alias_id: key === '__none__' ? null : key,
        erp_name: (alias?.erp_name as string | undefined)
          ?? [o.bank_name, o.branch_name].filter(Boolean).join(' ')
          ?? '매출처 미지정',
        vendor_id: (alias?.vendor_id as string | null) ?? null,
        vendor_name: (alias?.vendors as { name?: string } | null)?.name ?? null,
        order_count: 0,
        total_amount: 0,
        excluded_amount: 0,
        outstanding_amount: 0,
        outstanding_count: 0,
        prepay_balance: prepayBalance.get(key) ?? 0,
        staff_names: [],
      }
      groups.set(key, g)
      staffByGroup.set(key, new Set())
    }
    const staffName = (o.staff_name as string | null)?.trim()
    if (staffName) staffByGroup.get(key)!.add(staffName)
    const excluded = excludedByOrder.get(o.id as string) ?? 0
    const order = o as ReceivableOrderLike
    const net = netByOrder.get(o.id as string) ?? 0
    g.order_count += 1
    g.total_amount += net
    g.excluded_amount += excluded
    const remaining = outstandingOf(order, {
      net, prepay: prepayByOrder.get(o.id as string) ?? 0,
      alloc: cutoffAlloc(order, matchesByOrder.get(o.id as string)),
    })
    g.outstanding_amount += remaining
    if (remaining > 0) g.outstanding_count += 1
  }
  for (const [key, g] of Array.from(groups.entries())) {
    g.staff_names = Array.from(staffByGroup.get(key) ?? []).sort((a, b) => a.localeCompare(b, 'ko'))
  }

  const rows = Array.from(groups.values())
  rows.sort((a, b) => b.outstanding_amount - a.outstanding_amount || b.total_amount - a.total_amount)
  return { rows, staffNames }
}

// ── 매입처 × 정산월별 미결제 현황 집계 ─────────────────
// 취소/VIP/선결제 품목 제외, 정산월(settlement_month) 기준 그룹핑
export async function buildPayableRows(
  admin: SupabaseClient,
  monthFrom: string | null,  // 'YYYY-MM'
  monthTo: string | null,
): Promise<{ rows: ErpPayableRow[] } | { error: string }> {
  // 정산월×매입처 품목 집계 — DB 집계 RPC 우선, 미적용 시 앱-사이드 스캔 폴백
  const summary = await loadPayableItemSummary(admin, monthFrom, monthTo)
  if ('error' in summary) return { error: summary.error }

  const aliasesResult = await fetchAllRows<{ id: string; erp_name: string | null; vendor_id: string | null; payment_term: string | null; vendors: unknown }>((rFrom, rTo) =>
    admin
      .from('erp_vendor_aliases')
      .select('id, erp_name, vendor_id, payment_term, vendors(name)')
      .eq('alias_type', 'purchase')
      .range(rFrom, rTo),
  )
  if ('error' in aliasesResult) return { error: aliasesResult.error }
  const aliasInfo = new Map(aliasesResult.data.map(a => [a.id, a]))

  const settlementsResult = await fetchAllRows<{ id: string; purchase_alias_id: string; settlement_month: string; status: string; paid_date: string | null; paid_amount: number | null; memo: string | null }>((rFrom, rTo) =>
    admin
      .from('erp_purchase_settlements')
      .select('id, purchase_alias_id, settlement_month, status, paid_date, paid_amount, memo')
      .range(rFrom, rTo),
  )
  if ('error' in settlementsResult) return { error: settlementsResult.error }
  const settleMap = new Map(
    settlementsResult.data.map(s => [`${s.purchase_alias_id}|${s.settlement_month}`, s]))

  const prepaysResult = await fetchAllRows<{ alias_id: string; entry_type: string; amount: number }>((rFrom, rTo) =>
    admin
      .from('erp_prepayments')
      .select('alias_id, entry_type, amount')
      .eq('direction', 'purchase')
      .range(rFrom, rTo),
  )
  if ('error' in prepaysResult) return { error: prepaysResult.error }
  const prepayBalance = new Map<string, number>()
  for (const e of prepaysResult.data) {
    const cur = prepayBalance.get(e.alias_id as string) ?? 0
    prepayBalance.set(e.alias_id as string, cur + (e.entry_type === 'deposit' ? e.amount : -e.amount))
  }

  const groups = new Map<string, ErpPayableRow>()
  for (const it of summary.rows) {
    const aliasId = it.purchase_alias_id
    const month   = it.settlement_month ?? '미지정'
    const key     = `${aliasId}|${month}`
    const alias  = aliasInfo.get(aliasId)
    if (isLegacyPurchaseVendor(alias?.erp_name, (alias?.vendors as { name?: string } | null)?.name)) continue   // 옛 미수 등록용 가상 매입처 — 줄 돈이 아님 (2026-12-30)
    const settle = settleMap.get(key)
    groups.set(key, {
      alias_id: aliasId,
      erp_name: (alias?.erp_name as string | undefined) ?? '매입처 미지정',
      vendor_id: (alias?.vendor_id as string | null) ?? null,
      vendor_name: (alias?.vendors as { name?: string } | null)?.name ?? null,
      payment_term: ((alias?.payment_term as ErpPaymentTerm | undefined) ?? 'monthly'),
      settlement_month: month,
      item_count: it.item_count,
      purchase_total: it.purchase_total,
      settlement_id: (settle?.id as string | undefined) ?? null,
      status: ((settle?.status as 'unpaid' | 'paid' | undefined) ?? 'unpaid'),
      paid_date: (settle?.paid_date as string | null) ?? null,
      paid_amount: (settle?.paid_amount as number | null) ?? null,
      settlement_memo: (settle?.memo as string | null) ?? null,
      prepay_balance: prepayBalance.get(aliasId) ?? 0,
    })
  }

  const rows = Array.from(groups.values())
  rows.sort((a, b) =>
    b.settlement_month.localeCompare(a.settlement_month) ||
    (a.status === 'unpaid' ? -1 : 1) - (b.status === 'unpaid' ? -1 : 1) ||
    b.purchase_total - a.purchase_total)
  return { rows }
}

// ── Aging 분석 공통 유틸 ────────────────────────────────
function daysBetween(from: string, to: string): number {
  const a = new Date(`${from}T00:00:00`).getTime()
  const b = new Date(`${to}T00:00:00`).getTime()
  return Math.floor((b - a) / 86400000)
}

function agingBucketKey(days: number): keyof AgingBuckets {
  if (days <= 30) return 'bucket_30'
  if (days <= 60) return 'bucket_60'
  if (days <= 90) return 'bucket_90'
  return 'bucket_over'
}

function emptyBuckets(): AgingBuckets {
  return { bucket_30: 0, bucket_60: 0, bucket_90: 0, bucket_over: 0, total: 0 }
}

function sumAgingBuckets(rows: AgingBuckets[]): AgingBuckets {
  const total = emptyBuckets()
  for (const r of rows) {
    total.bucket_30   += r.bucket_30
    total.bucket_60   += r.bucket_60
    total.bucket_90   += r.bucket_90
    total.bucket_over += r.bucket_over
    total.total       += r.total
  }
  return total
}

function lastDayOfMonth(yyyyMm: string): string {
  const [y, m] = yyyyMm.split('-').map(Number)
  const d = new Date(y, m, 0)
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}

// ── 미수금 Aging 분석: 매출처별 미수금을 발생일(주문일) 기준 구간별로 집계 ──
// 거래처별 기초잔액(전기이월, 048)을 Aging에 합산 — 양수=미수, 음수=미지급.
// 기초분의 회수/지급 누계(collected_amount, 068)를 차감한 잔여만 표시한다.
// 원장의 전월이월은 amount 그대로 쓰므로(회수는 통장 분개가 처리) 이중 차감이 없다.
// 테이블이 비어 있으면 아무 영향 없음 — 기초잔액 입력이 시작되는 순간부터 반영된다.
async function mergeOpeningBalances(
  admin: SupabaseClient,
  groups: Map<string, ErpAgingRow>,
  asOf: string,
  side: 'receivable' | 'payable',
): Promise<void> {
  const first = await admin
    .from('vendor_opening_balances')
    .select('vendor_id, amount, collected_amount, as_of_date, vendors(name)')
    .lte('as_of_date', asOf)
  let data = first.data
  if (first.error) {
    // 068 미적용 환경 폴백 — 회수 누계 없이 동작
    const legacy = await admin
      .from('vendor_opening_balances')
      .select('vendor_id, amount, as_of_date, vendors(name)')
      .lte('as_of_date', asOf)
    if (legacy.error) return
    data = legacy.data as typeof data
  }
  if (!data?.length) return

  const byVendor = new Map<string, ErpAgingRow>()
  for (const g of Array.from(groups.values())) {
    if (g.vendor_id && !byVendor.has(g.vendor_id)) byVendor.set(g.vendor_id, g)
  }
  for (const o of data) {
    const raw = (o.amount as number) || 0
    const collected = ((o as { collected_amount?: number }).collected_amount as number) || 0
    const gross = side === 'receivable' ? raw : -raw
    const amount = gross - collected
    if (gross <= 0 || amount <= 0) continue
    const vendorName = (o.vendors as { name?: string } | null)?.name ?? null
    let g = byVendor.get(o.vendor_id as string)
    if (!g) {
      g = {
        alias_id: null,
        erp_name: `${vendorName ?? '(거래처)'} (기초이월)`,
        vendor_id: o.vendor_id as string,
        vendor_name: vendorName,
        ...emptyBuckets(),
      }
      groups.set(`open:${o.vendor_id}`, g)
      byVendor.set(o.vendor_id as string, g)
    }
    const days = Math.max(daysBetween(o.as_of_date as string, asOf), 0)
    const bucket = agingBucketKey(days)
    g[bucket] += amount
    g.total += amount
  }
}

export async function buildReceivableAgingRows(
  admin: SupabaseClient,
  asOfDate?: string | null,
): Promise<{ rows: ErpAgingRow[]; total: AgingBuckets; as_of: string } | { error: string }> {
  const asOf = asOfDate ?? new Date().toISOString().slice(0, 10)

  const ordersResult = await fetchAllRows((rFrom, rTo) =>
    admin
      .from('erp_orders')
      .select('id, customer_alias_id, bank_name, branch_name, order_date, total_amount, outstanding_amount, collect_status, source, updated_at')
      .neq('collect_status', 'collected')
      .not('order_no', 'like', 'S%')   // 선매입 문서 제외 (lib/stock-doc.ts)
      .gt('outstanding_amount', 0)
      .lte('order_date', asOf)
      .range(rFrom, rTo)
  )
  if ('error' in ordersResult) return { error: ordersResult.error }
  const orders = ordersResult.data

  const orderIds = (orders ?? []).map(o => o.id as string)

  // 표준 미수(lib/receivable.ts)를 쓰려면 주문별 제외금액과 매칭 입금일이 필요하다.
  // 매칭 테이블이 아직 없는 환경도 있어 조회 실패는 매칭 없음으로 넘긴다.
  const netByOrder = new Map<string, number>()
  const prepayByOrder = new Map<string, number>()   // 유효 선결제 — 미수 상한에 더한다(1308)
  const matchesByOrder = new Map<string, { amount: number; paid_date: string | null }[]>()
  for (let i = 0; i < orderIds.length; i += 300) {
    const chunk = orderIds.slice(i, i + 300)
    const [exRes, mRes] = await Promise.all([
      fetchAllRows<{ order_id: string; line_total: number | null; is_canceled: boolean | null; is_vip: boolean | null; is_prepayment: boolean | null }>((rFrom, rTo) =>
        admin
          .from('erp_order_items')
          .select('order_id, line_total, is_canceled, is_vip, is_prepayment')
          .in('order_id', chunk)
          .range(rFrom, rTo),
      ),
      fetchAllRows<{ order_id: string; amount: number; paid_date: string | null }>((rFrom, rTo) =>
        admin
          .from('erp_payment_matches')
          .select('order_id, amount, paid_date')
          .in('order_id', chunk)
          .range(rFrom, rTo),
      ),
    ])
    if ('error' in exRes) return { error: exRes.error }
    for (const it of exRes.data) {
      if ((it.is_prepayment || it.is_vip) && !it.is_canceled) prepayByOrder.set(it.order_id, (prepayByOrder.get(it.order_id) ?? 0) + (it.line_total || 0))   // 받을 돈 = 순매출 + 선결제 + VIP(1312)
      if (it.is_canceled || it.is_vip || it.is_prepayment) continue
      netByOrder.set(it.order_id, (netByOrder.get(it.order_id) ?? 0) + (it.line_total || 0))
    }
    if (!('error' in mRes)) {
      for (const m of mRes.data) {
        const arr = matchesByOrder.get(m.order_id)
        if (arr) arr.push(m)
        else matchesByOrder.set(m.order_id, [m])
      }
    } else if (!isMissingMatchTable({ message: mRes.error })) {
      return { error: mRes.error }
    }
  }

  const aliasesResult = await fetchAllRows<{ id: string; erp_name: string | null; vendor_id: string | null; vendors: unknown }>((rFrom, rTo) =>
    admin
      .from('erp_vendor_aliases')
      .select('id, erp_name, vendor_id, vendors(name)')
      .eq('alias_type', 'customer')
      .range(rFrom, rTo),
  )
  if ('error' in aliasesResult) return { error: aliasesResult.error }
  const aliasInfo = new Map(aliasesResult.data.map(a => [a.id, a]))

  const groups = new Map<string, ErpAgingRow>()
  for (const o of orders ?? []) {
    const oid = o.id as string
    const order = o as ReceivableOrderLike
    const remaining = outstandingOf(order, {
      net: netByOrder.get(oid) ?? 0, prepay: prepayByOrder.get(oid) ?? 0,
      alloc: cutoffAlloc(order, matchesByOrder.get(oid)),
    })
    if (remaining <= 0) continue

    const key = (o.customer_alias_id as string | null) ?? '__none__'
    let g = groups.get(key)
    if (!g) {
      const alias = key === '__none__' ? null : aliasInfo.get(key)
      g = {
        alias_id: key === '__none__' ? null : key,
        erp_name: (alias?.erp_name as string | undefined)
          ?? [o.bank_name, o.branch_name].filter(Boolean).join(' ')
          ?? '매출처 미지정',
        vendor_id: (alias?.vendor_id as string | null) ?? null,
        vendor_name: (alias?.vendors as { name?: string } | null)?.name ?? null,
        ...emptyBuckets(),
      }
      groups.set(key, g)
    }
    const days = Math.max(daysBetween(o.order_date as string, asOf), 0)
    const bucket = agingBucketKey(days)
    g[bucket] += remaining
    g.total += remaining
  }

  await mergeOpeningBalances(admin, groups, asOf, 'receivable')

  const rows = Array.from(groups.values())
  rows.sort((a, b) => b.total - a.total)
  return { rows, total: sumAgingBuckets(rows), as_of: asOf }
}

// ── 미지급금 Aging 분석: 매입처별 미결제 정산을 정산월 말일 기준 구간별로 집계 ──
export async function buildPayableAgingRows(
  admin: SupabaseClient,
  asOfDate?: string | null,
): Promise<{ rows: ErpAgingRow[]; total: AgingBuckets; as_of: string } | { error: string }> {
  const asOf = asOfDate ?? new Date().toISOString().slice(0, 10)
  const asOfMonth = asOf.slice(0, 7)

  const result = await buildPayableRows(admin, null, asOfMonth)
  if ('error' in result) return result

  const groups = new Map<string, ErpAgingRow>()
  for (const r of result.rows) {
    if (r.status !== 'unpaid') continue
    const amount = r.purchase_total - (r.paid_amount ?? 0)
    if (amount <= 0) continue

    let g = groups.get(r.alias_id)
    if (!g) {
      g = {
        alias_id: r.alias_id,
        erp_name: r.erp_name,
        vendor_id: r.vendor_id,
        vendor_name: r.vendor_name,
        ...emptyBuckets(),
      }
      groups.set(r.alias_id, g)
    }
    const days = r.settlement_month === '미지정'
      ? Infinity
      : Math.max(daysBetween(lastDayOfMonth(r.settlement_month), asOf), 0)
    const bucket = agingBucketKey(days)
    g[bucket] += amount
    g.total += amount
  }

  await mergeOpeningBalances(admin, groups, asOf, 'payable')

  const rows = Array.from(groups.values())
  rows.sort((a, b) => b.total - a.total)
  return { rows, total: sumAgingBuckets(rows), as_of: asOf }
}
