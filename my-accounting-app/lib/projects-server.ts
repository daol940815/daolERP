// 프로젝트 내역 (1600) — 서버 전용: 연결 원본에서 돈 · 관련 업체 계산 (docs/project-track.md)
//
// 겹침 방지 규칙(시안 4번):
//  - 주문: 순매출 = 매출, 품목 마진 원가(marginCostOf) = 매입(매입처별 한 줄). 미수 = 표준 미수(orderOutstanding).
//  - 매입 계산서: 그 매입처가 연결 주문의 매입처면 "증빙(매입)" — 주문 매입과 같은 돈이라 합계에 다시 넣지 않는다.
//    아니면 매입 · 비용. 어느 쪽이든 미지급(= 총액 − 계산서 결제 연결)은 '아직 줄 돈'.
//  - 매출 계산서: 그 거래처가 연결 주문의 고객이면 "증빙(매출)", 아니면 매출. 증빙이 아닌 매출 계산서의 미입금은 받을 돈.
//  - 통장: 연결 계산서의 결제로 붙은 출금 · 입금, 연결 주문의 수금으로 붙은 입금은 지급 · 입금(합계 제외).
//    그 밖의 출금 = 비용, 입금 = 매출.
//  - 법인카드: 승인 − 취소 = 비용.
// 금액은 전부 부가세 포함(주문 판매가 · 매입가와 같은 기준). 원본 계정은 바꾸지 않고 보여만 준다.
import type { SupabaseClient } from '@supabase/supabase-js'
import type { CurrentUser } from '@/lib/user-role'
import { can } from '@/lib/permissions'
import { netSalesOf, orderOutstanding, type ReceivableItemLike } from '@/lib/receivable'
import { marginCostOf } from '@/lib/stock-cost'
import type { Phase } from '@/lib/project-templates'
import {
  emptySummary, vendorKeyOf,
  SEASON_LINK_PREFIX, isSeasonLinkId,
  type MoneyLine, type MoneySummary, type ProjectViewer, type SourceType,
} from '@/lib/projects'

export const isMissing1600 = (msg?: string | null) => !!msg && /project|relation .* does not exist|schema cache/i.test(msg)
export const HINT_1600 = '1600 마이그레이션(프로젝트 내역)이 아직 적용되지 않았습니다. SQL 편집기에서 1600_projects.sql 을 실행하면 프로젝트를 만들 수 있습니다.'

export const viewerOf = (me: CurrentUser): ProjectViewer => ({
  employeeId: me.employeeId,
  isMaster: !!me.isMaster,
  parttime: me.employmentType === 'parttime',
  accountingEdit: can(me, 'accounting', 'edit'),
  accountingView: can(me, 'accounting', 'view'),
  ordersView: can(me, 'orders', 'view'),
})

type Row = Record<string, unknown>
const num = (v: unknown) => Number(v) || 0
const str = (v: unknown) => (typeof v === 'string' ? v : null)

export async function inChunks<T>(ids: string[], fn: (part: string[]) => Promise<T[]>): Promise<T[]> {
  const out: T[] = []
  const uniq = Array.from(new Set(ids.filter(Boolean)))
  for (let i = 0; i < uniq.length; i += 150) out.push(...await fn(uniq.slice(i, i + 150)))
  return out
}

export interface LinkRow { id: string; project_id: string; source_type: SourceType; source_id: string; linked_by: string | null; linked_at: string }

export interface ProjectMoney { summary: MoneySummary; lines: MoneyLine[] }

/** 프로젝트들의 연결 원본 → 돈 줄 · 합계 (목록은 합계만 쓴다) */
export async function loadMoney(admin: SupabaseClient, projectIds: string[]): Promise<Map<string, ProjectMoney>> {
  const out = new Map<string, ProjectMoney>()
  for (const id of projectIds) out.set(id, { summary: emptySummary(), lines: [] })
  if (!projectIds.length) return out

  const [direct, season] = await Promise.all([
    inChunks(projectIds, async part => {
      const { data } = await admin.from('project_links').select('id, project_id, source_type, source_id, linked_by, linked_at').in('project_id', part)
      return (data ?? []) as LinkRow[]
    }),
    seasonOrderLinks(admin, projectIds),
  ])
  const links = [...direct, ...season.links]
  if (!links.length) return out
  const idsOf = (t: SourceType) => links.filter(l => l.source_type === t).map(l => l.source_id)

  // ── 원본 읽기 (종류별 병렬) ──
  const [orders, items, matches, invoices, invPays, banks, cards] = await Promise.all([
    inChunks(idsOf('order'), async p => ((await admin.from('erp_orders')
      .select('id, order_no, order_date, bank_name, branch_name, source, total_amount, outstanding_amount, collect_status, updated_at, customer_alias_id, canceled_at')
      .in('id', p)).data ?? []) as Row[]),
    inChunks(idsOf('order'), async p => ((await admin.from('erp_order_items')
      .select('order_id, item_name, line_total, is_canceled, is_vip, is_prepayment, purchase_total, stock_cost, stock_role, purchase_vendor_name, purchase_alias_id, order_season')
      .in('order_id', p)).data ?? []) as Row[]),
    inChunks(idsOf('order'), async p => ((await admin.from('erp_payment_matches')
      .select('order_id, amount, paid_date, source_type, source_id').in('order_id', p)).data ?? []) as Row[]),
    inChunks(idsOf('tax_invoice'), async p => ((await admin.from('tax_invoices')
      .select('id, issue_date, direction, counterparty_name, vendor_id, total_amount, item_name, confirmed_account_id, approval_number')
      .in('id', p)).data ?? []) as Row[]),
    inChunks(idsOf('tax_invoice'), async p => ((await admin.from('tax_invoice_payments')
      .select('tax_invoice_id, transaction_id, amount').in('tax_invoice_id', p)).data ?? []) as Row[]),
    inChunks(idsOf('bank'), async p => ((await admin.from('transactions')
      .select('id, tx_date, description, amount_in, amount_out, vendor_id, confirmed_account_id, status, memo').in('id', p)).data ?? []) as Row[]),
    inChunks(idsOf('card'), async p => ((await admin.from('card_expenses')
      .select('id, tx_date, merchant_name, approved_amount, cancel_amount, confirmed_account_id, classify_status, memo').in('id', p)).data ?? []) as Row[]),
  ])

  // 별칭 → 거래처 (주문 고객 · 매입처)
  const aliasIds = [...orders.map(o => str(o.customer_alias_id)), ...items.map(i => str(i.purchase_alias_id))].filter((x): x is string => !!x)
  const aliases = await inChunks(aliasIds, async p => ((await admin.from('erp_vendor_aliases').select('id, vendor_id').in('id', p)).data ?? []) as Row[])
  const vendorOfAlias = new Map(aliases.map(a => [a.id as string, str(a.vendor_id)]))

  const vendorIds = [
    ...Array.from(vendorOfAlias.values()), ...invoices.map(i => str(i.vendor_id)), ...banks.map(b => str(b.vendor_id)),
  ].filter((x): x is string => !!x)
  const accountIds = [...invoices, ...banks, ...cards].map(r => str(r.confirmed_account_id)).filter((x): x is string => !!x)
  const empIds = links.map(l => l.linked_by).filter((x): x is string => !!x)
  const [vendors, accounts, emps] = await Promise.all([
    inChunks(vendorIds, async p => ((await admin.from('vendors').select('id, name').in('id', p)).data ?? []) as Row[]),
    inChunks(accountIds, async p => ((await admin.from('accounts').select('id, code, name').in('id', p)).data ?? []) as Row[]),
    inChunks(empIds, async p => ((await admin.from('employees').select('id, name').in('id', p)).data ?? []) as Row[]),
  ])
  const vendorName = new Map(vendors.map(v => [v.id as string, v.name as string]))
  const accountName = new Map(accounts.map(a => [a.id as string, a.name as string]))
  const empName = new Map(emps.map(e => [e.id as string, e.name as string]))

  const linkOf = new Map(links.map(l => [`${l.source_type}:${l.source_id}`, l]))
  const projOfLink = (t: SourceType, id: string) => linkOf.get(`${t}:${id}`)

  // 프로젝트별: 연결 주문의 매입처 · 고객 거래처, 연결 계산서 결제 · 주문 수금으로 붙은 통장 id
  const orderVendorIds = new Map<string, Set<string>>()   // project → 매입처 vendor_id
  const orderCustIds = new Map<string, Set<string>>()     // project → 고객 vendor_id
  const paidTxIds = new Map<string, Map<string, 'pay_out' | 'pay_in'>>()   // project → 통장 id → 구분
  const addTo = <K, V>(m: Map<K, Set<V>>, k: K, v: V) => { const s = m.get(k) ?? new Set<V>(); s.add(v); m.set(k, s) }
  const markTx = (pid: string, tx: string, kind: 'pay_out' | 'pay_in') => { const m = paidTxIds.get(pid) ?? new Map(); m.set(tx, kind); paidTxIds.set(pid, m) }

  const itemsByOrder = new Map<string, Row[]>()
  for (const it of items) { const k = it.order_id as string; itemsByOrder.set(k, [...(itemsByOrder.get(k) ?? []), it]) }
  const matchesByOrder = new Map<string, Row[]>()
  for (const m of matches) { const k = m.order_id as string; matchesByOrder.set(k, [...(matchesByOrder.get(k) ?? []), m]) }
  const paysByInvoice = new Map<string, Row[]>()
  for (const p of invPays) { const k = p.tax_invoice_id as string; paysByInvoice.set(k, [...(paysByInvoice.get(k) ?? []), p]) }

  for (const o of orders) {
    const l = projOfLink('order', o.id as string); if (!l) continue
    const cust = vendorOfAlias.get(str(o.customer_alias_id) ?? '') ?? null
    if (cust) addTo(orderCustIds, l.project_id, cust)
    for (const it of itemsByOrder.get(o.id as string) ?? []) {
      const v = vendorOfAlias.get(str(it.purchase_alias_id) ?? '') ?? null
      if (v) addTo(orderVendorIds, l.project_id, v)
    }
    for (const m of matchesByOrder.get(o.id as string) ?? []) if (m.source_type === 'bank') markTx(l.project_id, m.source_id as string, 'pay_in')
  }
  for (const inv of invoices) {
    const l = projOfLink('tax_invoice', inv.id as string); if (!l) continue
    for (const p of paysByInvoice.get(inv.id as string) ?? []) markTx(l.project_id, p.transaction_id as string, inv.direction === 'sales' ? 'pay_in' : 'pay_out')
  }

  const push = (l: LinkRow, line: Omit<MoneyLine, 'link_id' | 'source_type' | 'source_id' | 'linked_by_name' | 'linked_at'>) => {
    const pm = out.get(l.project_id); if (!pm) return
    pm.lines.push({ ...line, link_id: l.id, source_type: l.source_type, source_id: l.source_id, linked_by_name: isSeasonLinkId(l.id) ? '주문시기 연결' : l.linked_by ? empName.get(l.linked_by) ?? null : null, linked_at: l.linked_at || null })
  }
  const payableBy = new Map<string, Map<string, number>>()   // project → vendor_key → 미지급
  const addPayable = (pid: string, key: string, n: number) => { const m = payableBy.get(pid) ?? new Map(); m.set(key, (m.get(key) ?? 0) + n); payableBy.set(pid, m) }

  // ── 주문 ──
  for (const o of orders) {
    const l = projOfLink('order', o.id as string); if (!l) continue
    const allIts = (itemsByOrder.get(o.id as string) ?? []) as (Row & ReceivableItemLike)[]
    // 주문시기로 잡힌 주문은 그 주문시기 품목 몫만 매출 · 매입으로 센다(미수는 주문 전체)
    const bySeason = isSeasonLinkId(l.id)
    const want = bySeason ? new Set(season.seasonsOf.get(l.project_id) ?? []) : null
    const its = want ? allIts.filter(i => want.has(String(i.order_season ?? ''))) : allIts
    const mixed = !!want && its.length < allIts.length
    const seasonTag = want ? `주문시기 ${Array.from(new Set(its.map(i => String(i.order_season)))).join(' · ')}${mixed ? ' · 다른 시기 품목 섞임(미수는 주문 전체)' : ''}` : null
    const pm = out.get(l.project_id)!
    pm.summary.counts.order++
    // 취소된 주문(취소 · 재등록 포함)은 합계에서 뺀다 — 줄은 남겨 연결을 풀 수 있게
    if (o.canceled_at) {
      push(l, {
        date: str(o.order_date), ref: String(o.order_no ?? ''), counterparty: [o.bank_name, o.branch_name].filter(Boolean).join(' ') || null,
        vendor_key: null, vendor_id: null, content: null, role: 'sale', account: null, amount: 0, rest: 0,
        state: '취소된 주문 — 합계 제외', warn: true,
      })
      continue
    }
    const net = netSalesOf(its)
    const events = (matchesByOrder.get(o.id as string) ?? []).map(m => ({ amount: num(m.amount), paid_date: str(m.paid_date) }))
    const outstanding = orderOutstanding(o as Parameters<typeof orderOutstanding>[0], allIts, events)
    pm.summary.receivable += outstanding
    const cust = vendorOfAlias.get(str(o.customer_alias_id) ?? '') ?? null
    const where = [o.bank_name, o.branch_name].filter(Boolean).join(' ') || null
    const itemNames = its.filter(i => !i.is_canceled).map(i => str(i.item_name)).filter(Boolean) as string[]
    if (net !== 0 || outstanding > 0) {
      push(l, {
        date: str(o.order_date), ref: String(o.order_no ?? ''), counterparty: cust ? vendorName.get(cust) ?? where : where,
        vendor_key: null, vendor_id: cust, content: itemNames.length ? `${itemNames[0]}${itemNames.length > 1 ? ` 외 ${itemNames.length - 1}개` : ''}` : null,
        role: 'sale', account: '상품매출', amount: net, rest: outstanding,
        state: [outstanding > 0 ? `미수 ${outstanding.toLocaleString('ko-KR')}` : '수금 완료', seasonTag].filter(Boolean).join(' · '), warn: outstanding > 0,
      })
    }
    // 매입처별 한 줄
    const byVendor = new Map<string, { name: string; vid: string | null; cost: number; items: string[] }>()
    for (const it of its) {
      if (it.is_canceled) continue
      const c = marginCostOf(it as Parameters<typeof marginCostOf>[0])
      if (!c) continue
      const vid = vendorOfAlias.get(str(it.purchase_alias_id) ?? '') ?? null
      const name = (vid ? vendorName.get(vid) : null) ?? str(it.purchase_vendor_name) ?? '(매입처 없음)'
      const key = vendorKeyOf(vid, name) ?? name
      const g = byVendor.get(key) ?? { name, vid, cost: 0, items: [] }
      g.cost += c; if (it.item_name) g.items.push(String(it.item_name)); byVendor.set(key, g)
    }
    for (const [key, g] of Array.from(byVendor.entries())) {
      push(l, {
        date: str(o.order_date), ref: String(o.order_no ?? ''), counterparty: g.name, vendor_key: key, vendor_id: g.vid,
        content: g.items.length ? `${g.items[0]}${g.items.length > 1 ? ` 외 ${g.items.length - 1}개` : ''}` : null,
        role: 'cost', account: '매출원가(주문 매입)', amount: g.cost, rest: 0, state: null, warn: false,
      })
    }
  }

  // ── 계산서 ──
  for (const inv of invoices) {
    const l = projOfLink('tax_invoice', inv.id as string); if (!l) continue
    const pm = out.get(l.project_id)!
    pm.summary.counts.tax_invoice++
    const total = num(inv.total_amount)
    const paid = (paysByInvoice.get(inv.id as string) ?? []).reduce((s, p) => s + num(p.amount), 0)
    const rest = Math.max(0, total - paid)
    const vid = str(inv.vendor_id)
    const name = (vid ? vendorName.get(vid) : null) ?? str(inv.counterparty_name)
    const key = vendorKeyOf(vid, name)
    const sale = inv.direction === 'sales'
    const proof = sale ? !!vid && !!orderCustIds.get(l.project_id)?.has(vid) : !!vid && !!orderVendorIds.get(l.project_id)?.has(vid)
    if (!sale && rest > 0 && key) addPayable(l.project_id, key, rest)
    if (sale && !proof) pm.summary.receivable += rest
    const acc = str(inv.confirmed_account_id)
    push(l, {
      date: str(inv.issue_date), ref: `${sale ? '매출' : '매입'} 계산서`, counterparty: name, vendor_key: key, vendor_id: vid,
      content: str(inv.item_name), role: sale ? (proof ? 'proof_sale' : 'sale') : (proof ? 'proof_cost' : 'cost'),
      account: acc ? accountName.get(acc) ?? null : '미분류', amount: total, rest,
      state: sale ? (rest > 0 ? `미입금 ${rest.toLocaleString('ko-KR')}` : '입금 완료') : (rest > 0 ? (paid > 0 ? `일부 지급 · 남은 ${rest.toLocaleString('ko-KR')}` : '지급 전') : '지급 완료'),
      warn: rest > 0 || !acc,
    })
  }

  // ── 통장 ──
  for (const b of banks) {
    const l = projOfLink('bank', b.id as string); if (!l) continue
    const pm = out.get(l.project_id)!
    pm.summary.counts.bank++
    const outAmt = num(b.amount_out), inAmt = num(b.amount_in)
    const paidKind = paidTxIds.get(l.project_id)?.get(b.id as string) ?? null
    const vid = str(b.vendor_id)
    const name = (vid ? vendorName.get(vid) : null) ?? str(b.description)
    const acc = str(b.confirmed_account_id)
    const confirmed = b.status === 'confirmed'
    if (!paidKind && !confirmed) pm.summary.unconfirmed++
    push(l, {
      date: str(b.tx_date), ref: outAmt > 0 ? '출금' : '입금', counterparty: name, vendor_key: vendorKeyOf(vid, name), vendor_id: vid,
      content: str(b.memo) ?? str(b.description),
      role: paidKind ?? (outAmt > 0 ? 'cost' : 'sale'),
      account: paidKind ? (paidKind === 'pay_out' ? '계산서 대금 지급' : '수금') : acc ? accountName.get(acc) ?? null : '미분류',
      amount: outAmt > 0 ? outAmt : inAmt, rest: 0,
      state: paidKind ? null : confirmed ? '확정' : '미확정', warn: !paidKind && !confirmed,
    })
  }

  // ── 법인카드 ──
  for (const c of cards) {
    const l = projOfLink('card', c.id as string); if (!l) continue
    const pm = out.get(l.project_id)!
    pm.summary.counts.card++
    const confirmed = c.classify_status === 'confirmed'
    if (!confirmed) pm.summary.unconfirmed++
    const name = str(c.merchant_name)
    const acc = str(c.confirmed_account_id)
    push(l, {
      date: str(c.tx_date), ref: '법인카드', counterparty: name, vendor_key: vendorKeyOf(null, name), vendor_id: null,
      content: str(c.memo), role: 'cost', account: acc ? accountName.get(acc) ?? null : '미분류',
      amount: num(c.approved_amount) - num(c.cancel_amount), rest: 0, state: confirmed ? '확정' : '미확정', warn: !confirmed,
    })
  }

  // ── 합계 ──
  for (const [pid, pm] of Array.from(out.entries())) {
    for (const ln of pm.lines) {
      if (ln.role === 'sale') pm.summary.sales += ln.amount
      else if (ln.role === 'cost') pm.summary.cost += ln.amount
    }
    pm.summary.profit = pm.summary.sales - pm.summary.cost
    const pay = payableBy.get(pid)
    if (pay) for (const n of Array.from(pay.values())) { pm.summary.payable += n; if (n > 0) pm.summary.payableVendors++ }
    pm.lines.sort((a, b) => (a.role === 'sale' || a.role === 'proof_sale' ? 0 : 1) - (b.role === 'sale' || b.role === 'proof_sale' ? 0 : 1) || (a.date ?? '').localeCompare(b.date ?? ''))
  }
  return out
}

export interface RelatedVendor {
  vendor_key: string
  vendor_id: string | null
  name: string
  amount: number          // 이번 회차 매입 · 비용(증빙 제외)
  payable: number
  phone: string | null
  role: string | null
  note: string | null
  note_by: string | null
  note_at: string | null
  other_rounds: number[]  // 같은 반복 묶음의 다른 회차 중 이 업체가 나온 회차
}

/** 돈 줄에서 관련 업체를 모은다(매입 · 비용 쪽 상대 + 그 업체 평). */
export function vendorsFromLines(lines: MoneyLine[]): Map<string, { vendor_id: string | null; name: string; amount: number; payable: number }> {
  const m = new Map<string, { vendor_id: string | null; name: string; amount: number; payable: number }>()
  for (const ln of lines) {
    if (!ln.vendor_key || !['cost', 'proof_cost', 'pay_out'].includes(ln.role)) continue
    const g = m.get(ln.vendor_key) ?? { vendor_id: ln.vendor_id, name: ln.counterparty ?? '', amount: 0, payable: 0 }
    if (ln.role === 'cost') g.amount += ln.amount
    if (ln.source_type === 'tax_invoice') g.payable += ln.rest
    if (!g.vendor_id && ln.vendor_id) g.vendor_id = ln.vendor_id
    m.set(ln.vendor_key, g)
  }
  return m
}

/** 프로젝트 기록에 남기는 자동 기록(system) — 실패해도 본 작업은 막지 않는다 */
export async function systemPost(admin: SupabaseClient, projectId: string, authorId: string | null, body: string) {
  await admin.from('project_posts').insert({ project_id: projectId, kind: 'system', body, author_id: authorId })
}

// ── 주문시기 연결 (1604, 2026-12-28 사용자 "주문시기 연결로 진행") ──
// 프로젝트에 order_seasons(예: {27설})를 정해 두면, 품목 주문시기가 그 값인 주문이 프로젝트에 들어간다(저장하지 않고 그때그때 읽음).
//  - 주문 쪽에서 직접 프로젝트를 지정한 주문(project_links)은 그 지정이 우선 — 여기서 다시 잡지 않는다.
//  - 취소된 주문은 뺀다(자동 연결이라 풀 수 있는 줄이 없으므로).
//  - 한 주문에 다른 주문시기 품목이 섞여 있으면 매출 · 매입은 맞는 품목 몫만, 미수는 주문 전체(수금이 주문 단위).
export const HINT_1604 = '1604 마이그레이션(프로젝트 주문시기 연결)이 아직 적용되지 않았습니다. SQL 편집기에서 1604_project_order_season.sql 을 실행하면 주문시기를 연결할 수 있습니다.'

/** 프로젝트별 연결 주문시기. 1604 미적용이면 null */
export async function loadProjectSeasons(admin: SupabaseClient, ids: string[]): Promise<Map<string, string[]> | null> {
  const out = new Map<string, string[]>()
  for (let i = 0; i < ids.length; i += 150) {
    const { data, error } = await admin.from('projects').select('id, order_seasons').in('id', ids.slice(i, i + 150))
    if (error) return null
    for (const r of (data ?? []) as { id: string; order_seasons: string[] | null }[]) out.set(r.id, r.order_seasons ?? [])
  }
  return out
}

/** 주문시기로 잡히는 주문 → 가짜 연결 줄(id = 'season:<주문 id>'). seasonsOf = 프로젝트 → 주문시기 */
export async function seasonOrderLinks(admin: SupabaseClient, projectIds: string[]): Promise<{ links: LinkRow[]; seasonsOf: Map<string, string[]> }> {
  const seasonsOf = (await loadProjectSeasons(admin, projectIds)) ?? new Map<string, string[]>()
  const projOfSeason = new Map<string, string>()
  for (const [pid, ss] of Array.from(seasonsOf.entries())) for (const s of ss) if (!projOfSeason.has(s)) projOfSeason.set(s, pid)
  const seasons = Array.from(projOfSeason.keys())
  if (!seasons.length) return { links: [], seasonsOf }
  const items: { order_id: string; order_season: string; is_canceled: boolean | null }[] = []
  for (let from = 0; ; from += 1000) {
    const { data, error } = await admin.from('erp_order_items').select('order_id, order_season, is_canceled')
      .in('order_season', seasons).order('id').range(from, from + 999)
    if (error || !data?.length) break
    items.push(...(data as typeof items))
    if (data.length < 1000) break
  }
  const projOfOrder = new Map<string, string>()
  for (const it of items) {
    if (it.is_canceled) continue
    const pid = projOfSeason.get(it.order_season)
    if (pid && !projOfOrder.has(it.order_id)) projOfOrder.set(it.order_id, pid)
  }
  const orderIds = Array.from(projOfOrder.keys())
  const [explicit, orders] = await Promise.all([
    inChunks(orderIds, async part => ((await admin.from('project_links').select('source_id').eq('source_type', 'order').in('source_id', part)).data ?? []) as { source_id: string }[]),
    inChunks(orderIds, async part => ((await admin.from('erp_orders').select('id, canceled_at').in('id', part)).data ?? []) as { id: string; canceled_at: string | null }[]),
  ])
  const skip = new Set(explicit.map(e => e.source_id))
  const live = new Set(orders.filter(o => !o.canceled_at).map(o => o.id))
  const links: LinkRow[] = []
  for (const [oid, pid] of Array.from(projOfOrder.entries())) {
    if (skip.has(oid) || !live.has(oid)) continue
    links.push({ id: `${SEASON_LINK_PREFIX}${oid}`, project_id: pid, source_type: 'order', source_id: oid, linked_by: null, linked_at: '' })
  }
  return { links, seasonsOf }
}

/** 프로젝트의 주문 id — 직접 연결 + 주문시기 */
export async function projectOrderIds(admin: SupabaseClient, projectId: string): Promise<string[]> {
  const [{ data }, season] = await Promise.all([
    admin.from('project_links').select('source_id').eq('project_id', projectId).eq('source_type', 'order'),
    seasonOrderLinks(admin, [projectId]),
  ])
  return Array.from(new Set([...(data ?? []).map(l => l.source_id as string), ...season.links.map(l => l.source_id)]))
}

// ── 주문 쪽에서 프로젝트 지정 (2단계 1번 — 신규 주문 · 주문 상세의 "프로젝트" 칸) ──
// 권한: 주문 수정 권한자(라우트가 orders edit 로 막는다). 프로젝트 상세의 "원본 연결"과 같은 project_links 기록이다.

export interface OrderProjectTag { id: string; name: string; kind: string; round: number }

/** 주문 → 연결된 프로젝트 (ids 를 주지 않으면 전체). 1600 미적용이면 빈 맵 */
export async function loadOrderProjects(admin: SupabaseClient, orderIds?: string[]): Promise<Map<string, OrderProjectTag>> {
  const out = new Map<string, OrderProjectTag>()
  let links: { source_id: string; project_id: string }[] = []
  if (orderIds) {
    links = await inChunks(orderIds, async part => {
      const { data } = await admin.from('project_links').select('source_id, project_id').eq('source_type', 'order').in('source_id', part)
      return (data ?? []) as { source_id: string; project_id: string }[]
    })
  } else {
    for (let from = 0; ; from += 1000) {
      const { data, error } = await admin.from('project_links').select('source_id, project_id').eq('source_type', 'order').range(from, from + 999)
      if (error || !data?.length) break
      links.push(...(data as { source_id: string; project_id: string }[]))
      if (data.length < 1000) break
    }
  }
  if (!links.length) return out
  const projects = await inChunks(links.map(l => l.project_id), async part => {
    const { data } = await admin.from('projects').select('id, name, kind, round, deleted_at').in('id', part)
    return (data ?? []) as { id: string; name: string; kind: string; round: number; deleted_at: string | null }[]
  })
  const byId = new Map(projects.filter(p => !p.deleted_at).map(p => [p.id, p]))
  for (const l of links) {
    const p = byId.get(l.project_id)
    if (p) out.set(l.source_id, { id: p.id, name: p.name, kind: p.kind, round: p.round ?? 1 })
  }
  return out
}

/** 주문의 프로젝트를 바꾼다 — projectId null 이면 해제. 바뀐 양쪽 프로젝트 기록에 자동 기록을 남긴다 */
export async function setOrderProject(
  admin: SupabaseClient, orderId: string, projectId: string | null,
  me: { employeeId: string | null; employeeName: string | null },
): Promise<{ ok: true; changed: boolean } | { error: string; status: number }> {
  const [{ data: order }, cur] = await Promise.all([
    admin.from('erp_orders').select('id, order_no, canceled_at').eq('id', orderId).maybeSingle(),
    admin.from('project_links').select('id, project_id').eq('source_type', 'order').eq('source_id', orderId).maybeSingle(),
  ])
  if (cur.error) return isMissing1600(cur.error.message) ? { error: HINT_1600, status: 409 } : { error: cur.error.message, status: 500 }
  if (!order) return { error: '주문을 찾을 수 없습니다.', status: 404 }
  const before = (cur.data?.project_id as string | undefined) ?? null
  if (before === projectId) return { ok: true, changed: false }
  let target: { id: string; name: string } | null = null
  if (projectId) {
    if (order.canceled_at) return { error: '취소된 주문은 프로젝트에 연결할 수 없습니다.', status: 400 }
    const { data: p } = await admin.from('projects').select('id, name, closed_at, deleted_at').eq('id', projectId).maybeSingle()
    if (!p || p.deleted_at) return { error: '프로젝트를 찾을 수 없습니다.', status: 404 }
    if (p.closed_at) return { error: `"${p.name}" 프로젝트는 마감되었습니다. 담당자에게 마감 취소를 요청해 주세요.`, status: 400 }
    target = { id: p.id as string, name: p.name as string }
  }
  const who = me.employeeName ?? '직원'
  const no = (order.order_no as string | null) ?? ''
  const now = new Date().toISOString()
  if (cur.data) {
    await admin.from('project_links').delete().eq('id', cur.data.id as string)
    await systemPost(admin, before!, me.employeeId, `${who} 님이 주문 화면에서 주문 ${no}의 연결을 풀었습니다${target ? ` ("${target.name}" 프로젝트로 옮김)` : ''}.`)
    await admin.from('projects').update({ updated_at: now, updated_by: me.employeeId }).eq('id', before!)
  }
  if (target) {
    const { error } = await admin.from('project_links').insert({ project_id: target.id, source_type: 'order', source_id: orderId, linked_by: me.employeeId })
    if (error) return { error: error.message, status: 500 }
    await systemPost(admin, target.id, me.employeeId, `${who} 님이 주문 화면에서 주문 ${no}을(를) 이 프로젝트에 연결했습니다.`)
    await admin.from('projects').update({ updated_at: now, updated_by: me.employeeId }).eq('id', target.id)
  }
  return { ok: true, changed: true }
}

// ── 단계 · 유형 · 탭 켜고 끄기 (1603) — 미적용 환경에서 깨지지 않게 따로 읽는다 ──
export interface ProjectExtras { template: string | null; phases: Phase[]; hidden_tabs: string[] }
export const HINT_1603 = '1603 마이그레이션(할 일 단계 · 프로젝트 유형)이 아직 적용되지 않았습니다. SQL 편집기에서 1603_project_phases.sql 을 실행하면 단계를 쓸 수 있습니다.'
/** 프로젝트별 유형 · 단계 · 숨긴 탭. 1603 미적용이면 null */
export async function loadProjectExtras(admin: SupabaseClient, ids: string[]): Promise<Map<string, ProjectExtras> | null> {
  const out = new Map<string, ProjectExtras>()
  for (let i = 0; i < ids.length; i += 150) {
    const { data, error } = await admin.from('projects').select('id, template, phases, hidden_tabs').in('id', ids.slice(i, i + 150))
    if (error) return null
    for (const r of (data ?? []) as { id: string; template: string | null; phases: Phase[] | null; hidden_tabs: string[] | null }[]) {
      out.set(r.id, { template: r.template, phases: Array.isArray(r.phases) ? r.phases : [], hidden_tabs: r.hidden_tabs ?? [] })
    }
  }
  return out
}
/** 할 일 id → 단계 key. 1603 미적용이면 빈 Map */
export async function loadTodoPhases(admin: SupabaseClient, projectIds: string[]): Promise<Map<string, string | null>> {
  const out = new Map<string, string | null>()
  for (let i = 0; i < projectIds.length; i += 150) {
    const { data, error } = await admin.from('project_todos').select('id, phase_key').in('project_id', projectIds.slice(i, i + 150)).is('deleted_at', null).limit(5000)
    if (error) return new Map()
    for (const r of (data ?? []) as { id: string; phase_key: string | null }[]) out.set(r.id, r.phase_key)
  }
  return out
}

/** 새 프로젝트에 구성(단계 · 할 일 · 명단 · 숨긴 탭)을 깐다 — 유형 · 이어 만들기 공용.
 *  1603 · 1602 미적용이면 그 부분만 건너뛰고(할 일은 단계 없이) 건너뛴 것을 돌려준다. */
export async function applyStructure(admin: SupabaseClient, projectId: string, by: string | null, s: {
  template?: string | null
  phases?: Phase[]
  hidden_tabs?: string[]
  todos?: { title: string; phase_key: string | null; assignee_id?: string | null }[]
  lists?: { name: string; row_kind: string; columns: unknown; done_key: string | null; rows?: { vendor_id: string | null; contact_id: string | null; label: string | null; contact_text: string | null }[] }[]
}): Promise<{ todos: number; lists: number; skipped: string[] }> {
  const skipped: string[] = []
  if (s.template !== undefined || s.phases?.length || s.hidden_tabs?.length) {
    const { error } = await admin.from('projects').update({ template: s.template ?? null, phases: s.phases ?? [], hidden_tabs: s.hidden_tabs ?? [] }).eq('id', projectId)
    if (error) skipped.push('단계(1603 필요)')
  }
  let todos = 0
  if (s.todos?.length) {
    const rows = s.todos.map((t, i) => ({ project_id: projectId, title: t.title, assignee_id: t.assignee_id ?? null, phase_key: t.phase_key, sort: i, created_by: by }))
    let { error } = await admin.from('project_todos').insert(rows)
    if (error) ({ error } = await admin.from('project_todos').insert(rows.map(r => { const c: Partial<typeof r> = { ...r }; delete c.phase_key; return c })))
    if (!error) todos = rows.length
  }
  let lists = 0
  const ls = s.lists ?? []
  for (let i = 0; i < ls.length; i++) {
    const l = ls[i]
    const { data, error } = await admin.from('project_lists').insert({ project_id: projectId, name: l.name, row_kind: l.row_kind, columns: l.columns, done_key: l.done_key, sort: i, created_by: by, updated_by: by }).select('id').single()
    if (error) { skipped.push('명단(1602 필요)'); break }
    lists++
    const rs = l.rows ?? []
    for (let j = 0; j < rs.length; j += 500) {
      await admin.from('project_list_rows').insert(rs.slice(j, j + 500).map((r, k) => ({ ...r, list_id: data.id, vals: {}, sort: j + k, created_by: by, updated_by: by })))
    }
  }
  return { todos, lists, skipped }
}
