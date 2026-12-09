import type { SupabaseClient } from '@supabase/supabase-js'
import { buildEvidenceRevenue, buildRevenueReconcileByVendor } from './pl-evidence'
import { stockValueAt } from './stock'
import { STOCK_VAT_NOTE } from './stock-cost'

// ── 월별 손익현황 (경영관리용) — 분개 기반 ───────────────────────
// 기준 두 가지 (2026-11-03 사용자 결정 — 기본은 증빙 기준):
//   evidence 증빙 기준: 매출 = 홈택스 자료(매출 계산서·카드매출·현금영수증), 매출원가 = 상품매입(5002) 분개. 부가세 신고와 같은 숫자.
//   erp      ERP 기준 : 아래 2026-07 원칙 그대로. 영업 분석용. 두 기준의 매출 차이는 reconcile로 대사.
// 원칙 (2026-07 사장님 결정):
//   1. 매출·매출원가는 ERP 주문 기준 (취소·VIP·선결제 제외)
//   2. 매입성 계정(매출원가 5001·상품매입 5002)과 매출 세계 분개(4001)는
//      역할분리 계정 — 원장·채권채무 관리용으로 분개는 유지하되 손익에선 제외
//      (ERP 매출·원가가 그 자리를 대신한다. 4004는 legacy 계정으로 제외)
//   3. 나머지 수익·비용 계정은 분개(journal_lines) 집계로 동적 표시
//      → 법인카드·세금계산서·통장 등 원천과 무관하게 "확정→분개→손익"이 일치

export interface PLLineItem {
  key: string
  label: string
  is_placeholder: boolean    // true: 데이터 미반영 (향후 업로드 예정)
  is_subtotal: boolean       // true: 계산된 합계/이익 행
  is_section_header: boolean // true: 섹션 구분 헤더 행
  values: number[]           // months와 동일한 길이
  account_id?: string        // 분개 기반 동적 행 — 계정별 원장 드릴다운용
  href?: string              // 원본 화면 드릴다운 (증빙 기준 매출·원가 행)
  note?: string              // 행 설명(한계 등)
  cell_hrefs?: (string | null)[]   // 월별 칸 드릴다운 (재고 증감 · 월말 재고 → 그달 말 재고 목록, 1400)
  no_total?: boolean         // 기간 합계를 내지 않는 잔액 행 (월말 재고 — 합하면 뜻이 없다)
}

export type PLBasis = 'evidence' | 'erp'

export interface RevenueReconcile {
  erp: number[]        // ERP 매출(주문일)
  evidence: number[]   // 증빙 매출 합계
  diff: number[]       // ERP − 증빙
  vendors: import('./pl-evidence').RevenueReconcileVendor[]
}

// 과세·면세별 매출이익 (증빙 기준, 2026-11-12 사용자 결정)
//   과세 = 세금계산서(과세) + 카드매출(과세·미기재) + 현금영수증(과세) − 과세분 중복 / 원가 = 상품매입 세금계산서(과세)
//   면세 = 계산서(면세) + 카드매출(면세) + 현금영수증(면세) − 면세분 중복 / 원가 = 상품매입 계산서(면세)
//   구분 없음 = 임대료수익 등 계정 행 / 원가 = 법인카드 · 통장 · 수동 분개 상품매입
export interface TaxSplitRow { revenue: number[]; cogs: number[]; gross: number[] }
export interface TaxSplit { taxable: TaxSplitRow; exempt: TaxSplitRow; other: TaxSplitRow }

export interface MonthlyPLResult {
  months: string[]   // 'YYYY-MM'
  basis: PLBasis
  items: PLLineItem[]
  reconcile?: RevenueReconcile   // 증빙 기준일 때 — ERP와의 매출 대사
  taxSplit?: TaxSplit            // 증빙 기준일 때 — 과세·면세별 매출이익
}

// 손익에서 제외하는 역할분리 계정 (분개는 존재하되 ERP 수치가 대신함)
const EXCLUDED_CODES = new Set(['4001', '4004', '5001', '5002'])
// 영업외비용 코드 구간 (53xx) — 그 외 비용은 판매관리비
const isNonOpExpense = (code: string) => code.startsWith('53')
// 영업수익(매출)으로 보는 수익 계정 — 다올커머스는 임대사업자라 임대료수익은 영업외수익이 아니라 매출이다
// (2026-11-03 사용자 결정). 코드가 재배정된 이력(4004↔4005)이 있어 이름으로도 판정한다.
const OPERATING_INCOME_CODES = new Set(['4005'])
const isOperatingIncome = (code: string, name: string) =>
  OPERATING_INCOME_CODES.has(code) || name.replace(/\s/g, '').includes('임대료수익')

function monthRange(from: string, to: string): string[] {
  const result: string[] = []
  let [y, m] = from.split('-').map(Number)
  const [ey, em] = to.split('-').map(Number)
  while (y < ey || (y === ey && m <= em)) {
    result.push(`${y}-${String(m).padStart(2, '0')}`)
    m++
    if (m > 12) { m = 1; y++ }
  }
  return result
}

function lastDayOfMonth(yyyyMm: string): string {
  const [y, m] = yyyyMm.split('-').map(Number)
  const d = new Date(y, m, 0)
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}

export async function buildMonthlyPL(
  admin: SupabaseClient,
  from: string,
  to: string,
  basis: PLBasis = 'evidence',
): Promise<{ result: MonthlyPLResult } | { error: string }> {
  const months = monthRange(from, to)
  const dateFrom = `${from}-01`
  const dateTo = lastDayOfMonth(to)
  const monthIdx = new Map(months.map((m, i) => [m, i]))

  // 1. ERP 매출·매출원가
  const { data: plRows, error: pe } = await admin
    .rpc('monthly_pl_order_summary', { p_from: dateFrom, p_to: dateTo })
  if (pe) return { error: pe.message }

  // 2. 분개 집계 (월 × 계정 × 차/대변)
  const { data: jRows, error: je } = await admin
    .rpc('monthly_pl_journal_summary', { p_from: dateFrom, p_to: dateTo })
  if (je) {
    return { error: `분개 집계 실패: ${je.message} — 058 마이그레이션(monthly_pl_journal_summary) 적용이 필요합니다.` }
  }

  // 3. 계정 마스터 (수익/비용 계정만 손익 대상)
  const { data: accountList, error: ae } = await admin
    .from('accounts')
    .select('id, code, name, type')
  if (ae) return { error: ae.message }
  const accounts = new Map((accountList ?? []).map(a => [
    a.id as string,
    { code: (a.code as string) ?? '', name: (a.name as string) ?? '', type: (a.type as string) ?? '' },
  ]))

  // 4. 계정별 월 순액: 수익 = 대변-차변, 비용 = 차변-대변
  const netByAcc = new Map<string, number[]>()
  for (const r of jRows ?? []) {
    const acc = accounts.get(r.account_id as string)
    if (!acc || (acc.type !== 'income' && acc.type !== 'expense')) continue
    if (EXCLUDED_CODES.has(acc.code)) continue
    const i = monthIdx.get(r.month as string)
    if (i === undefined) continue
    let arr = netByAcc.get(r.account_id as string)
    if (!arr) { arr = months.map(() => 0); netByAcc.set(r.account_id as string, arr) }
    const debit = (r.debit as number) || 0
    const credit = (r.credit as number) || 0
    arr[i] += acc.type === 'income' ? credit - debit : debit - credit
  }

  // 5. 섹션 분류 (코드순 정렬, 전월 0인 계정은 숨김)
  type Row = { code: string; name: string; values: number[]; accountId: string }
  const sga: Row[] = []
  const nonOpExp: Row[] = []
  const nonOpInc: Row[] = []
  const opInc: Row[] = []   // 영업수익(임대료수익 등) — 매출 구간에 ERP 매출과 나란히
  for (const [accId, values] of Array.from(netByAcc.entries())) {
    const acc = accounts.get(accId)!
    if (values.every(v => v === 0)) continue
    const row = { code: acc.code, name: acc.name, values, accountId: accId }
    if (acc.type === 'income') (isOperatingIncome(acc.code, acc.name) ? opInc : nonOpInc).push(row)
    else if (isNonOpExpense(acc.code)) nonOpExp.push(row)
    else sga.push(row)
  }
  const byCode = (a: Row, b: Row) => a.code.localeCompare(b.code)
  sga.sort(byCode); nonOpExp.sort(byCode); nonOpInc.sort(byCode); opInc.sort(byCode)

  // 6. ERP 매출·원가
  const revenueByMonth = new Map<string, number>()
  const cogsByMonth = new Map<string, number>()
  for (const row of plRows ?? []) {
    revenueByMonth.set(row.month as string, (row.revenue as number) || 0)
    cogsByMonth.set(row.month as string, (row.cogs as number) || 0)
  }
  const erpRevenue = months.map(m => revenueByMonth.get(m) ?? 0)
  const erpCogs = months.map(m => cogsByMonth.get(m) ?? 0)

  const sum = (rows: Row[]) => months.map((_, i) => rows.reduce((s, r) => s + r.values[i], 0))
  const opIncTotal = sum(opInc)
  const zero = months.map(() => 0)
  const line = (key: string, label: string, values: number[], opt: Partial<PLLineItem> = {}): PLLineItem => ({
    key, label, values,
    is_placeholder: false, is_subtotal: false, is_section_header: false,
    ...opt,
  })

  // 7. 매출·매출원가 — 기준별
  //   evidence: 홈택스 자료(계산서·카드매출·현금영수증) + 상품매입 분개 (기본, 2026-11-03)
  //   erp     : ERP 주문 매출·원가 (영업 분석용)
  let revenueTotal: number[]
  let cogsTotal: number[]
  let revenueLines: PLLineItem[]
  let cogsLines: PLLineItem[]
  let reconcile: RevenueReconcile | undefined
  let taxSplit: TaxSplit | undefined
  let stockClosing: { closing: number[]; hrefs: string[]; ends: string[] } | null = null   // 월말 선매입 재고 (1400)
  const rentLines = opInc.map(r => line(`rev_${r.code}`, `${r.name} (계정)`, r.values, { account_id: r.accountId }))

  if (basis === 'evidence') {
    const cogsIds = Array.from(accounts.entries()).filter(([, a]) => a.code === '5001' || a.code === '5002').map(([id]) => id)
    const ev = await buildEvidenceRevenue(admin, months, dateFrom, dateTo, accounts, cogsIds)
    if ('error' in ev) return { error: ev.error }
    const e = ev.data
    const revTaxable = months.map((_, i) => e.invTaxable[i] + e.cardTaxable[i] + e.cashTaxable[i] + e.dedupeTaxable[i])
    const revExempt = months.map((_, i) => e.invExempt[i] + e.cardExempt[i] + e.cashExempt[i] + e.dedupeExempt[i])
    const evRevenue = months.map((_, i) => revTaxable[i] + revExempt[i])
    revenueTotal = months.map((_, i) => evRevenue[i] + opIncTotal[i])
    const cogsOtherAll = months.map((_, i) => e.cogsCard[i] + e.cogsOther[i])
    cogsTotal = months.map((_, i) => e.cogsInvTaxable[i] + e.cogsInvExempt[i] + cogsOtherAll[i])
    const splitRow = (revenue: number[], cogs: number[]): TaxSplitRow => ({ revenue, cogs, gross: months.map((_, i) => revenue[i] - cogs[i]) })
    taxSplit = {
      taxable: splitRow(revTaxable, e.cogsInvTaxable),
      exempt: splitRow(revExempt, e.cogsInvExempt),
      other: splitRow(opIncTotal, cogsOtherAll),
    }
    const invHref = (tax: 'taxable' | 'exempt') => `/tax-invoices?dir=sales&tax=${tax}`
    revenueLines = [
      line('rev_inv_taxable', '매출 세금계산서 (과세, 공급가액)', e.invTaxable, { href: invHref('taxable') }),
      line('rev_inv_exempt', '매출 계산서 (면세)', e.invExempt, { href: invHref('exempt') }),
      ...rentLines,
      line('rev_card_taxable', '카드매출 (과세, 승인 − 취소, 공급가액)', e.cardTaxable, {
        href: '/cards',
        ...(e.cardUnknownCount > 0 ? { note: `과세·면세 구분 미기재 ${e.cardUnknownCount}건은 과세로 보고 1.1로 나눠 포함` } : {}),
      }),
      line('rev_card_exempt', '카드매출 (면세, 승인 − 취소)', e.cardExempt, { href: '/cards' }),
      line('rev_cash_taxable', '현금영수증 매출 (과세, 승인 − 취소, 공급가액)', e.cashTaxable, { href: '/cash-receipts' }),
      line('rev_cash_exempt', '현금영수증 매출 (면세, 승인 − 취소)', e.cashExempt, { href: '/cash-receipts' }),
      ...(e.dedupeCount > 0 || e.dedupe.some(v => v !== 0)
        ? [line('rev_dedupe', `(−) 중복 제거 — 계산서와 함께 발행된 현금영수증 ${e.dedupeCount}건`, e.dedupe)]
        : []),
      line('revenue_total', '매출 합계', revenueTotal, { is_subtotal: true }),
    ]
    const cogsAcc5002 = Array.from(accounts.entries()).find(([, a]) => a.code === '5002')?.[0]
    // 재고 증감 (1400, 2026-11-23 사용자 결정): 증빙 원가 = 그달 상품매입 분개라 선매입이 산 달 원가로 잡힌다.
    //   재고 증감 = 월초 재고 − 월말 재고(선매입 재고만, 공급가액)를 원가에 더해 판 달에 원가가 잡히게 한다. 기간 합계 이익은 같다.
    //   1400 미적용 · 선매입 기록 없음이면 줄을 내지 않는다.
    const stockLines: PLLineItem[] = []
    const prevEnd = (() => { const [y, m] = from.split('-').map(Number); const d = new Date(y, m - 1, 0); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}` })()
    const ends = months.map(lastDayOfMonth)
    const sv = await stockValueAt(admin, [prevEnd, ...ends])
    if (!('error' in sv)) {
      const at = (d: string) => sv.data.get(d)?.supply ?? 0
      const closing = ends.map(at)
      const opening = [at(prevEnd), ...closing.slice(0, -1)]
      const delta = months.map((_, i) => opening[i] - closing[i])
      if (closing.some(v => v !== 0) || delta.some(v => v !== 0)) {
        const hrefs = ends.map(d => `/orders/stock?asof=${d}`)
        stockLines.push(line('cogs_stock_delta', '재고 증감 (월초 재고 − 월말 재고, 선매입)', delta, {
          cell_hrefs: hrefs, href: '/orders/stock?tab=pre',
          note: `재고가 늘면 원가에서 빠지고(−) 줄면 더해집니다 · ${STOCK_VAT_NOTE}`,
        }))
        stockClosing = { closing, hrefs, ends }
      }
      for (let i = 0; i < months.length; i++) cogsTotal[i] += delta[i]
      taxSplit!.taxable.cogs = taxSplit!.taxable.cogs.map((v, i) => v + delta[i])
      taxSplit!.taxable.gross = months.map((_, i) => taxSplit!.taxable.revenue[i] - taxSplit!.taxable.cogs[i])
    }
    cogsLines = [
      line('cogs_inv_taxable', '상품매입 — 세금계산서 (과세, 5002)', e.cogsInvTaxable, { account_id: cogsAcc5002 }),
      line('cogs_inv_exempt', '상품매입 — 계산서 (면세, 5002)', e.cogsInvExempt, { account_id: cogsAcc5002 }),
      line('cogs_card', '상품매입 — 법인카드 (5002)', e.cogsCard, { account_id: cogsAcc5002 }),
      ...(e.cogsOther.some(v => v !== 0) ? [line('cogs_other', '상품매입 — 통장·수동 분개', e.cogsOther, { account_id: cogsAcc5002 })] : []),
      ...stockLines,
      line('cogs_total', '매출원가 합계', cogsTotal, { is_subtotal: true,
        note: stockLines.length ? '선매입 재고는 판 달에 원가로 잡힙니다(재고 증감 반영)' : '재고 실사가 없어 당월 매입을 당월 원가로 봅니다' }),
      // 분류 전이라 원가·비용 어디에도 안 잡힌 원본 — 0원이 "없음"이 아니라 "분류 전"일 수 있음을 드러낸다
      ...(e.unclassifiedPurchaseCount > 0 ? [line('unclassified_purchase', `미분류 매입 계산서 ${e.unclassifiedPurchaseCount}건 (원가·비용 미반영)`, e.unclassifiedPurchase,
        { href: '/tax-invoices?tab=classify', note: '분류하면 상품매입·비용에 들어갑니다' })] : []),
      ...(e.unclassifiedCardCount > 0 ? [line('unclassified_card', `미확정 법인카드 ${e.unclassifiedCardCount}건 (비용 미반영)`, e.unclassifiedCard,
        { href: '/cards?tab=expenses&status=pending', note: '확정하면 비용에 들어갑니다' })] : []),
    ]
    const vend = await buildRevenueReconcileByVendor(admin, dateFrom, dateTo, accounts)
    if ('error' in vend) return { error: vend.error }
    reconcile = {
      erp: erpRevenue,
      evidence: evRevenue,
      diff: months.map((_, i) => erpRevenue[i] - evRevenue[i]),
      vendors: vend.data,
    }
  } else {
    // 매출 합계 = ERP 매출 + 영업수익(임대료수익 등). 매출이익도 이 합계에서 원가를 뺀다.
    revenueTotal = months.map((_, i) => erpRevenue[i] + opIncTotal[i])
    cogsTotal = erpCogs
    revenueLines = [
      line('revenue', '매출 (ERP, 주문일)', erpRevenue),
      ...rentLines,
      ...(opInc.length ? [line('revenue_total', '매출 합계', revenueTotal, { is_subtotal: true })] : []),
    ]
    cogsLines = [line('cogs', '매출원가 (ERP)', erpCogs)]
  }
  const grossProfit = months.map((_, i) => revenueTotal[i] - cogsTotal[i])
  const sgaTotal = sum(sga)
  const nonOpIncome = sum(nonOpInc)
  const nonOpExpense = sum(nonOpExp)
  const operatingProfit = months.map((_, i) => grossProfit[i] - sgaTotal[i])
  const pretaxProfit = months.map((_, i) => operatingProfit[i] + nonOpIncome[i] - nonOpExpense[i])
  const tax = months.map(() => 0)
  const netProfit = months.map((_, i) => pretaxProfit[i] - tax[i])

  const items: PLLineItem[] = [
    line('rev_header', basis === 'evidence' ? '매출 (증빙 기준 — 홈택스 자료)' : '매출 (ERP 기준)', zero, { is_section_header: true }),
    // 임대료수익 등 영업수익은 임대사업자이므로 매출 구간 (영업외수익 아님) — rentLines
    ...revenueLines,
    line('cogs_header', basis === 'evidence' ? '매출원가 (증빙 기준 — 상품매입 분개)' : '매출원가 (ERP 기준)', zero, { is_section_header: true }),
    ...cogsLines,
    line('gross_profit', '매출이익', grossProfit, { is_subtotal: true }),
    // 참고: 월말 선매입 재고(공급가액) — 12월 말 = 연말 재고(세무사에게 넘길 기말 재고자산)
    ...(stockClosing ? [line('stock_closing', '참고: 월말 선매입 재고 (부가세 제외)', stockClosing.closing, {
      cell_hrefs: stockClosing.hrefs, no_total: true,
      ...(stockClosing.ends.some(d => d.endsWith('-12-31')) ? { note: '12월 말 = 연말 재고' } : {}),
    })] : []),
    line('sga_header', '판매관리비', zero, { is_section_header: true }),
    ...sga.map(r => line(`sga_${r.code}`, r.name, r.values, { account_id: r.accountId })),
    // 급여·감가상각은 분개가 생기면 위 동적 목록에 자동 포함 — 없는 동안 미반영 표시
    ...(sga.some(r => r.code === '5101') ? [] : [line('sga_salary_ph', '급여', zero, { is_placeholder: true })]),
    ...(sga.some(r => r.code === '5112') ? [] : [line('sga_dep_ph', '감가상각비', zero, { is_placeholder: true })]),
    line('sga_total', '판매관리비 합계', sgaTotal, { is_subtotal: true }),
    line('operating_profit', '영업이익', operatingProfit, { is_subtotal: true }),
    line('non_op_in_header', '영업외수익', zero, { is_section_header: true }),
    ...nonOpInc.map(r => line(`noi_${r.code}`, r.name, r.values, { account_id: r.accountId })),
    line('non_op_out_header', '영업외비용', zero, { is_section_header: true }),
    ...nonOpExp.map(r => line(`noe_${r.code}`, r.name, r.values, { account_id: r.accountId })),
    line('pretax_profit', '법인세차감전순이익', pretaxProfit, { is_subtotal: true }),
    line('tax', '법인세', tax, { is_placeholder: true }),
    line('net_profit', '당기순이익', netProfit, { is_subtotal: true }),
  ]

  return { result: { months, basis, items, reconcile, taxSplit } }
}
