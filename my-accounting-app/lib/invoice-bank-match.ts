import type { SupabaseClient } from '@supabase/supabase-js'
import { fetchAllRows } from '@/lib/fetch-all-rows'
import { lagDays, makeIdentityScorer } from '@/lib/matching-rules'
import { loadCurrentBranches, branchKey, type BankBranch } from '@/lib/bank-branches'
import { bankKeywordsColumnExists, bankKeywordsOf } from '@/lib/vendor-keywords.server'
import { hasHandlingBranchColumn } from '@/lib/tx-kind'
import { loadSettlements } from '@/lib/source-settle'

// ─────────────────────────────────────────────────────────
// 계산서 · 통장 매칭 미리보기 (2026-12-14 사용자 결정 — 시안 docs/mockups/계산서_통장_매칭_신원_분할일부_시안.html, 기록 docs/accounting-track.md)
//
// 연결은 하지 않는다 — 추천만 계산해 돌려준다(저장 없음, 창을 열 때마다 다시 계산). 연결은 사람이 체크한 것만 match-apply 가 한다.
// 순서
//   1) 신원(보낸 거래처) — 통장에 붙은 거래처 → 처리점 + 우리 계좌 은행 → 은행 점포 목록 → 입금자 표기(은행 약칭 + 점포명) → 점포 목록
//      → 사업자번호 · 상호 · 통장 키워드(학습) — 먼저 맞는 것을 쓴다. 점포는 하나로 정해질 때만.
//   2) 신원이 정해진 입금 ↔ 그 거래처의 미확인 계산서: 1:1(확실) → 같은 금액 여러 건(날짜 순 짝) → 합산(입금 1 = 계산서 여러 장)
//      → 분할(입금 여러 건 = 계산서 1장) → 일부(오래된 계산서부터) · 넘침(계산서 다 붙이고 나머지는 연결 뒤 계정을 묻는다)
//   3) 신원 모름 → 추정(금액 역추적, "서로 유일"일 때만 · 1:1만 · 흔한 금액 제외 · 확인 필요로만)
// 기간: 계산서마다 발행일 7일 전 ~ 120일 뒤(PRE_DAYS · POST_DAYS — 지금 매칭 규칙과 같음).
// 흔한 금액: 최근 1년(입금일 기준)에 같은 금액 입금이 3번 이상(연결된 입금 포함)이면 추정하지 않는다.
// 빼는 것: 계좌 간 이체 · 이전 처리분(전체) · 주문에 연결된 매출 계산서(결제 확인에서 처리) · 수정(음수) 계산서 · 이미 다 쓴 입금.
// ─────────────────────────────────────────────────────────

export const PRE_DAYS = 7
export const POST_DAYS = 120
const COMMON_DAYS = 365
const COMMON_COUNT = 3
const MAX_COMBO = 6       // 합산 · 분할 조합 최대 장(건) 수
const MAX_COMBO_POOL = 16 // 조합을 찾을 때 볼 후보 수(오래된 순)
const MAX_OPTIONS = 5

export type Direction = 'sales' | 'purchase'
export type Kind = 'sure' | 'same' | 'sum' | 'split' | 'partial' | 'over' | 'pick' | 'guess'
export type Group = 'sure' | 'combo' | 'partial' | 'review'

export interface PInv { id: string; issue_date: string; name: string; total: number; remaining: number; item: string | null }
export interface PTx { id: string; tx_date: string; who: string; account: string | null; amount: number; remaining: number; branch: string | null }
export interface Link { invoice_id: string; transaction_id: string; amount: number }
export interface Option { label: string; links: Link[] }
export interface Suggestion {
  key: string
  kind: Kind
  group: Group
  vendor_name: string
  identity: string          // 신원 근거
  note: string              // 금액 근거
  invoices: PInv[]
  txs: PTx[]
  options: Option[]         // 1개면 그대로 · 여럿이면 고른다
  default_option: number | null   // 미리 고른 안(null = 사람이 골라야 함)
  prechecked: boolean
  editable: boolean         // 나눠 붙이기 창에서 금액을 바꿀 수 있음(일부 · 넘침)
  pool?: PInv[]             // 나눠 붙이기 창에 보일 그 거래처 계산서(기간 안)
}
export interface Preview {
  direction: Direction
  suggestions: Suggestion[]
  unknown: PTx[]
  counts: { invoices: number; txs: number }
  notes: string[]
}

type InvRow = { id: string; direction: string; total_amount: number; issue_date: string; vendor_id: string | null; counterparty_name: string | null; counterparty_biz_number: string | null; item_name: string | null; tax_type: string | null; payment_status: string }
type TxRow = { id: string; tx_date: string; description: string | null; counterparty_name: string | null; vendor_id: string | null; amount_in: number | null; amount_out: number | null; account_alias: string | null; bank_account_id: string | null; transfer_pair_id: string | null; confirmed_account_id: string | null; invoice_auto_confirmed?: boolean | null; handling_branch?: string | null }

const DAY = 86_400_000
const shift = (d: string, n: number) => new Date(new Date(d.slice(0, 10)).getTime() + n * DAY).toISOString().slice(0, 10)
const inWin = (txDate: string, issue: string) => { const l = lagDays(txDate, issue); return l >= -PRE_DAYS && l <= POST_DAYS }
const won = (n: number) => n.toLocaleString('ko-KR')
const chunk = <T,>(a: T[], n = 150) => { const o: T[][] = []; for (let i = 0; i < a.length; i += n) o.push(a.slice(i, i + n)); return o }

// 은행 이름 핵심어 — 'KB국민은행' · '국민은행' · 'KB국민' → '국민'
const bankCore = (s: string) => s.replace(/\s+/g, '').replace(/^(KB|NH|IBK|SC|Sh|BNK|DGB|iM)/i, '').replace(/은행$/, '')
const PREFIX_CORE: [RegExp, string][] = [
  [/^KB(국민)?(은행)?/i, '국민'], [/^국민(은행)?/, '국민'],
  [/^NH(농협)?(은행)?/i, '농협'], [/^농협(은행)?/, '농협'],
  [/^IBK(기업)?(은행)?/i, '기업'], [/^기업(은행)?/, '기업'],
  [/^SC(제일)?(은행)?/i, '제일'], [/^하나(은행)?/, '하나'], [/^신한(은행)?/, '신한'], [/^우리(은행)?/, '우리'],
]

// 금액 조합 찾기 — 합이 target 인 2~MAX_COMBO 개 조합(최대 limit 개)
function combos<T>(items: T[], val: (x: T) => number, target: number, limit = MAX_OPTIONS + 1): T[][] {
  const out: T[][] = []
  const pool = items.slice(0, MAX_COMBO_POOL)
  const pick: T[] = []
  const walk = (start: number, sum: number) => {
    if (out.length >= limit) return
    if (sum === target && pick.length >= 2) { out.push(pick.slice()); return }
    if (pick.length >= MAX_COMBO || sum >= target) return
    for (let i = start; i < pool.length; i++) {
      const v = val(pool[i])
      if (v <= 0 || sum + v > target) continue
      pick.push(pool[i]); walk(i + 1, sum + v); pick.pop()
      if (out.length >= limit) return
    }
  }
  walk(0, 0)
  return out
}

export async function buildMatchPreview(admin: SupabaseClient, q: {
  direction: Direction; taxType?: string | null; from?: string | null; to?: string | null
  invoiceIds?: string[] | null; txIds?: string[] | null
}): Promise<Preview | { error: string }> {
  const dir = q.direction
  const amtOf = (t: TxRow) => Number((dir === 'sales' ? t.amount_in : t.amount_out) ?? 0)
  const notes: string[] = []
  const today = new Date().toISOString().slice(0, 10)

  // ── 1. 기준 기간 ──
  let txSel: TxRow[] = []
  const hasBranch = await hasHandlingBranchColumn(admin)
  const hasAuto = !(await admin.from('transactions').select('invoice_auto_confirmed').limit(1)).error
  const TX_COLS = 'id, tx_date, description, counterparty_name, vendor_id, amount_in, amount_out, account_alias, bank_account_id, transfer_pair_id, confirmed_account_id' + (hasAuto ? ', invoice_auto_confirmed' : '') + (hasBranch ? ', handling_branch' : '')
  let lo: string, hi: string
  if (q.txIds?.length) {
    for (const c of chunk(q.txIds)) {
      const { data, error } = await (admin.from('transactions').select(TX_COLS).in('id', c) as unknown as PromiseLike<{ data: TxRow[] | null; error: { message: string } | null }>)
      if (error) return { error: error.message }
      txSel.push(...(data ?? []))
    }
    txSel = txSel.filter(t => amtOf(t) > 0)
    if (!txSel.length) return { error: dir === 'sales' ? '고른 내역에 입금이 없습니다.' : '고른 내역에 출금이 없습니다.' }
    const ds = txSel.map(t => t.tx_date).sort()
    lo = shift(ds[0], -(POST_DAYS + PRE_DAYS)); hi = shift(ds[ds.length - 1], POST_DAYS + PRE_DAYS)
  } else {
    const from = q.from || shift(today, -365), to = q.to || today
    lo = shift(from, -(POST_DAYS + PRE_DAYS)); hi = shift(to, POST_DAYS + PRE_DAYS)
  }
  if (hi > today) hi = today

  // ── 2. 미확인 계산서(이 방향 전체 — 추정의 "전체에서 한 장"을 보려면 거래처를 가리지 않는다) ──
  const invR = await fetchAllRows<InvRow>((f, t) => admin.from('tax_invoices')
    .select('id, direction, total_amount, issue_date, vendor_id, counterparty_name, counterparty_biz_number, item_name, tax_type, payment_status')
    .eq('direction', dir).in('payment_status', ['unmatched', 'partial'])
    .gte('issue_date', shift(lo, -POST_DAYS)).lte('issue_date', shift(hi, PRE_DAYS)).range(f, t))
  if ('error' in invR) return { error: invR.error }
  let invRows = invR.data.filter(i => Number(i.total_amount) > 0)

  // 주문에 연결된 매출 계산서는 결제 확인에서 처리한다 — 뺀다
  if (dir === 'sales' && invRows.length) {
    const linked = new Set<string>()
    for (const c of chunk(invRows.map(i => i.id))) {
      const { data } = await admin.from('erp_order_invoices').select('tax_invoice_id').in('tax_invoice_id', c)
      for (const r of data ?? []) linked.add(r.tax_invoice_id as string)
    }
    if (linked.size) { invRows = invRows.filter(i => !linked.has(i.id)); notes.push(`주문에 연결된 매출 계산서 ${linked.size}장은 결제 확인에서 처리하므로 뺐습니다.`) }
  }

  // ── 3. 통장 내역(기간) ──
  const txR = await fetchAllRows<TxRow>((f, t) => (admin.from('transactions').select(TX_COLS)
    .gte('tx_date', shift(lo, -COMMON_DAYS)).lte('tx_date', hi)
    .gt(dir === 'sales' ? 'amount_in' : 'amount_out', 0).order('id').range(f, t) as unknown as PromiseLike<{ data: TxRow[] | null; error: { message: string } | null }>))
  if ('error' in txR) return { error: txR.error }
  const allTx = txR.data
  // 흔한 금액 판정용 — 금액 → 입금일 목록(이체 제외, 연결 여부 무관)
  const datesByAmt = new Map<number, string[]>()
  for (const t of allTx) if (!t.transfer_pair_id) { const a = amtOf(t); const l = datesByAmt.get(a) ?? []; l.push(t.tx_date); datesByAmt.set(a, l) }
  const isCommon = (amount: number, d: string) => {
    const from = shift(d, -COMMON_DAYS)
    return (datesByAmt.get(amount) ?? []).filter(x => x >= from && x <= d).length >= COMMON_COUNT
  }

  // ── 4. 이미 쓴 금액 ──
  const invPaid = new Map<string, number>()
  const txUsed = new Map<string, number>()
  const tipR = await fetchAllRows<{ tax_invoice_id: string; transaction_id: string; amount: number; from_order_sync: boolean | null }>((f, t) =>
    admin.from('tax_invoice_payments').select('tax_invoice_id, transaction_id, amount, from_order_sync').range(f, t))
  if ('error' in tipR) return { error: tipR.error }
  for (const p of tipR.data) {
    invPaid.set(p.tax_invoice_id, (invPaid.get(p.tax_invoice_id) ?? 0) + Number(p.amount))
    if (!p.from_order_sync) txUsed.set(p.transaction_id, (txUsed.get(p.transaction_id) ?? 0) + Number(p.amount))   // 넘어온 행은 주문 수금 쪽에서 센다
  }
  const epmR = await fetchAllRows<{ source_id: string; amount: number; from_invoice_id?: string | null }>((f, t) =>
    admin.from('erp_payment_matches').select('source_id, amount, from_invoice_id').eq('source_type', 'bank').range(f, t))
  if (!('error' in epmR)) for (const m of epmR.data) if (!m.from_invoice_id) txUsed.set(m.source_id, (txUsed.get(m.source_id) ?? 0) + Number(m.amount))
  const settle = await loadSettlements(admin)
  for (const [k, v] of Array.from(settle.partial)) if (k.startsWith('bank:')) { const id = k.slice(5); txUsed.set(id, (txUsed.get(id) ?? 0) + v) }

  const txRem = (t: TxRow) => amtOf(t) - (txUsed.get(t.id) ?? 0)
  const usable = (t: TxRow) => !t.transfer_pair_id && !settle.full.has(`bank:${t.id}`) && txRem(t) > 0
  const txMap = new Map(allTx.map(t => [t.id, t]))
  for (const t of txSel) if (!txMap.has(t.id)) txMap.set(t.id, t)
  const cand = Array.from(txMap.values()).filter(t => t.tx_date >= lo && t.tx_date <= hi && usable(t)).sort((a, b) => a.tx_date.localeCompare(b.tx_date))

  const invs = invRows.map(i => ({ row: i, remaining: Number(i.total_amount) - (invPaid.get(i.id) ?? 0) })).filter(x => x.remaining > 0)
    .sort((a, b) => a.row.issue_date.localeCompare(b.row.issue_date))

  // 대상(보여 줄 것)
  const targetInv = new Set<string>()
  const targetTx = new Set<string>()
  if (q.txIds?.length) for (const t of txSel) targetTx.add(t.id)
  else {
    const only = q.invoiceIds?.length ? new Set(q.invoiceIds) : null
    for (const x of invs) {
      const i = x.row
      if (only && !only.has(i.id)) continue
      if (!only && ((q.from && i.issue_date < q.from) || (q.to && i.issue_date > q.to))) continue
      if (q.taxType && i.tax_type !== q.taxType) continue
      targetInv.add(i.id)
    }
  }

  // ── 5. 신원 ──
  const groupKeyOf = (i: InvRow) => i.vendor_id ? `v:${i.vendor_id}` : i.counterparty_biz_number ? `b:${i.counterparty_biz_number.replace(/[^0-9]/g, '')}` : `n:${(i.counterparty_name ?? '').trim()}`
  const groups = new Map<string, { key: string; name: string; inv: InvRow; vendorId: string | null }>()
  for (const x of invs) { const k = groupKeyOf(x.row); if (!groups.has(k)) groups.set(k, { key: k, name: x.row.counterparty_name ?? '(거래처 없음)', inv: x.row, vendorId: x.row.vendor_id }) }

  // 통장 키워드(학습) · 별칭
  const vIds = Array.from(new Set(invs.map(x => x.row.vendor_id).filter((v): v is string => !!v)))
  const kw = new Map<string, string[]>()
  const hasKw = await bankKeywordsColumnExists(admin)
  for (const c of chunk(vIds)) {
    const { data } = await (admin.from('vendors').select((hasKw ? 'id, match_aliases, bank_keywords' : 'id, match_aliases') as string).in('id', c) as unknown as PromiseLike<{ data: { id: string; match_aliases: string[] | null; bank_keywords?: string[] | null }[] | null }>)
    for (const v of data ?? []) kw.set(v.id, Array.from(new Set([...(v.match_aliases ?? []), ...bankKeywordsOf(v, hasKw)])).filter(Boolean))
  }
  const scorers = Array.from(groups.values()).map(g => ({ g, score: makeIdentityScorer(g.inv, g.vendorId ? kw.get(g.vendorId) ?? [] : []) }))

  // 은행 점포 목록 (매출만 — 은행 지점 매출처)
  let branches: BankBranch[] = []
  const bankOfAccount = new Map<string, string>()
  if (dir === 'sales') {
    branches = ((await loadCurrentBranches(admin)) ?? []).filter(b => b.vendor_id)
    const { data: accts } = await admin.from('bank_accounts').select('id, bank_name')
    for (const a of accts ?? []) bankOfAccount.set(a.id as string, (a.bank_name as string) ?? '')
    if (!branches.length) notes.push('은행 점포 목록(121)에 매출처가 연결된 점포가 없어 처리점 · 입금자 표기로 찾기는 쓰지 않았습니다.')
  }
  const findBranch = (core: string, name: string): BankBranch | null => {
    const k = branchKey(name)
    if (k.length < 2) return null
    const hit = branches.filter(b => bankCore(b.group_name) === core && (branchKey(b.branch_name) === k || branchKey(b.display_name) === k))
    const vs = new Set(hit.map(b => b.vendor_id))
    return vs.size === 1 ? hit[0] : null
  }
  // 처리점이 한 계좌 입금의 대부분을 차지하면(우리 거래 지점 · 본부 처리) 보낸 지점 단서가 아니다
  const branchFreq = new Map<string, number>(), acctCount = new Map<string, number>()
  if (hasBranch) for (const t of allTx) {
    if (!t.bank_account_id) continue
    acctCount.set(t.bank_account_id, (acctCount.get(t.bank_account_id) ?? 0) + 1)
    if (t.handling_branch) { const k = `${t.bank_account_id}|${branchKey(t.handling_branch)}`; branchFreq.set(k, (branchFreq.get(k) ?? 0) + 1) }
  }
  const branchSignal = (t: TxRow) => {
    if (!t.handling_branch || !t.bank_account_id) return false
    const n = branchFreq.get(`${t.bank_account_id}|${branchKey(t.handling_branch)}`) ?? 0
    const all = acctCount.get(t.bank_account_id) ?? 0
    return !(n >= 10 && n / Math.max(1, all) >= 0.2)
  }
  const groupByVendor = new Map<string, string>()
  for (const g of Array.from(groups.values())) if (g.vendorId) groupByVendor.set(g.vendorId, g.key)

  const whoOf = (t: TxRow) => (t.counterparty_name ?? t.description ?? '').trim()
  const identify = (t: TxRow): { key: string; why: string } | null => {
    if (t.vendor_id && groupByVendor.has(t.vendor_id)) return { key: groupByVendor.get(t.vendor_id)!, why: '통장에 붙은 거래처' }
    if (t.vendor_id) return null   // 다른 거래처로 이미 지정됨 — 그 거래처의 미확인 계산서가 없다
    if (branches.length) {
      const myBank = t.bank_account_id ? bankOfAccount.get(t.bank_account_id) ?? '' : ''
      if (myBank && branchSignal(t)) {
        const b = findBranch(bankCore(myBank), t.handling_branch!)
        if (b?.vendor_id && groupByVendor.has(b.vendor_id)) return { key: groupByVendor.get(b.vendor_id)!, why: `처리점 "${t.handling_branch}" → 점포 목록 ${b.group_name} ${b.display_name}` }
      }
      const who = whoOf(t).replace(/\s+/g, '')
      for (const [re, core] of PREFIX_CORE) {
        const m = who.match(re)
        if (!m) continue
        const rest = who.slice(m[0].length)
        const b = findBranch(core, rest) ?? (rest.endsWith('점') ? findBranch(core, rest.slice(0, -1)) : null)
        if (b?.vendor_id && groupByVendor.has(b.vendor_id)) return { key: groupByVendor.get(b.vendor_id)!, why: `입금자 "${whoOf(t)}" → 점포 목록 ${b.group_name} ${b.display_name}` }
        break
      }
    }
    let best = 0, hit: string[] = []
    for (const s of scorers) {
      const v = s.score(t)
      if (v > best) { best = v; hit = [s.g.key] } else if (v === best && v > 0) hit.push(s.g.key)
    }
    if (best > 0 && hit.length === 1) return { key: hit[0], why: '사업자번호 · 상호 · 통장 키워드 일치' }
    return null
  }

  // ── 6. 거래처별 금액 맞추기 ──
  const pinv = (x: { row: InvRow; remaining: number }, rem = x.remaining): PInv => ({ id: x.row.id, issue_date: x.row.issue_date, name: x.row.counterparty_name ?? '', total: Number(x.row.total_amount), remaining: rem, item: x.row.item_name })
  const ptx = (t: TxRow, rem = txRem(t)): PTx => ({ id: t.id, tx_date: t.tx_date, who: whoOf(t), account: t.account_alias, amount: amtOf(t), remaining: rem, branch: t.handling_branch ?? null })

  const txIdent = new Map<string, { key: string; why: string }>()
  const byGroupTx = new Map<string, TxRow[]>()
  const unknownTx: TxRow[] = []
  for (const t of cand) {
    const id = identify(t)
    if (id) { txIdent.set(t.id, id); const l = byGroupTx.get(id.key) ?? []; l.push(t); byGroupTx.set(id.key, l) }
    else if (!t.vendor_id) unknownTx.push(t)
  }
  const byGroupInv = new Map<string, { row: InvRow; remaining: number }[]>()
  for (const x of invs) { const k = groupKeyOf(x.row); const l = byGroupInv.get(k) ?? []; l.push(x); byGroupInv.set(k, l) }

  const out: Suggestion[] = []
  const invLeft = new Map(invs.map(x => [x.row.id, x.remaining]))
  const txLeft = new Map(cand.map(t => [t.id, txRem(t)]))
  const usedInv = new Set<string>(), usedTx = new Set<string>()
  let seq = 0
  const relevant = (invIds: string[], txIds: string[]) => invIds.some(i => targetInv.has(i)) || txIds.some(t => targetTx.has(t))
  const push = (s: Omit<Suggestion, 'key'>) => {
    if (!relevant(s.invoices.map(i => i.id), s.txs.map(t => t.id))) return
    out.push({ ...s, key: `s${++seq}` })
  }

  for (const [gk, gTx] of Array.from(byGroupTx)) {
    const gInv = byGroupInv.get(gk) ?? []
    if (!gInv.length) continue
    const g = groups.get(gk)!
    const why = (t: TxRow) => txIdent.get(t.id)?.why ?? ''
    const freeInv = () => gInv.filter(x => !usedInv.has(x.row.id) && (invLeft.get(x.row.id) ?? 0) > 0)
    const freeTx = () => gTx.filter(t => !usedTx.has(t.id) && (txLeft.get(t.id) ?? 0) > 0)

    // A. 같은 금액
    const amounts = Array.from(new Set(freeTx().map(t => txLeft.get(t.id)!)))
    for (const a of amounts) {
      const ts = freeTx().filter(t => txLeft.get(t.id) === a)
      const is = freeInv().filter(x => invLeft.get(x.row.id) === a && ts.some(t => inWin(t.tx_date, x.row.issue_date)))
      if (!is.length) continue
      if (is.length === 1 && ts.length === 1 && inWin(ts[0].tx_date, is[0].row.issue_date)) {
        const t = ts[0], x = is[0]
        push({ kind: 'sure', group: 'sure', vendor_name: g.name, identity: why(t), note: '금액 일치 · 후보 하나', invoices: [pinv(x)], txs: [ptx(t)], options: [{ label: '', links: [{ invoice_id: x.row.id, transaction_id: t.id, amount: a }] }], default_option: 0, prechecked: true, editable: false })
        usedInv.add(x.row.id); usedTx.add(t.id); continue
      }
      // 같은 금액 여러 건 — 날짜 순으로 짝이 모두 기간 안이면 그 짝을 추천(체크는 사람이)
      const tsIn = ts.filter(t => is.some(x => inWin(t.tx_date, x.row.issue_date)))
      if (is.length === tsIn.length && tsIn.every((t, i) => inWin(t.tx_date, is[i].row.issue_date))) {
        tsIn.forEach((t, i) => {
          const x = is[i]
          push({ kind: 'same', group: 'combo', vendor_name: g.name, identity: why(t), note: `같은 금액 ${is.length}건 — 날짜 순으로 짝`, invoices: [pinv(x)], txs: [ptx(t)], options: [{ label: '', links: [{ invoice_id: x.row.id, transaction_id: t.id, amount: a }] }], default_option: 0, prechecked: false, editable: false })
          usedInv.add(x.row.id); usedTx.add(t.id)
        })
        continue
      }
      // 후보 여럿 — 입금마다 고르기
      for (const t of tsIn) {
        const opts = is.filter(x => inWin(t.tx_date, x.row.issue_date)).slice(0, MAX_OPTIONS)
        push({ kind: 'pick', group: 'review', vendor_name: g.name, identity: why(t), note: `같은 금액 계산서 ${opts.length}장 · 입금 ${tsIn.length}건 — 하나를 고르세요`, invoices: opts.map(x => pinv(x)), txs: [ptx(t)],
          options: opts.map(x => ({ label: `${x.row.issue_date} ${won(a)}`, links: [{ invoice_id: x.row.id, transaction_id: t.id, amount: a }] })), default_option: null, prechecked: false, editable: false })
        usedTx.add(t.id)
      }
      for (const x of is) usedInv.add(x.row.id)
    }

    // B. 합산 — 입금 1건 = 계산서 여러 장
    for (const t of freeTx()) {
      const a = txLeft.get(t.id)!
      const pool = freeInv().filter(x => inWin(t.tx_date, x.row.issue_date) && invLeft.get(x.row.id)! < a)
      const cs = combos(pool, x => invLeft.get(x.row.id)!, a)
      if (!cs.length) continue
      const shown = cs.slice(0, MAX_OPTIONS)
      const opts = shown.map(c => ({ label: c.map(x => `${x.row.issue_date.slice(5)} ${won(invLeft.get(x.row.id)!)}`).join(' + '), links: c.map(x => ({ invoice_id: x.row.id, transaction_id: t.id, amount: invLeft.get(x.row.id)! })) }))
      const allInv = Array.from(new Map(shown.flat().map(x => [x.row.id, x])).values())
      push({ kind: cs.length === 1 ? 'sum' : 'pick', group: cs.length === 1 ? 'combo' : 'review', vendor_name: g.name, identity: why(t),
        note: cs.length === 1 ? `계산서 ${cs[0].length}장의 합 = 입금 · 그 조합이 하나뿐` : `합이 맞는 조합 ${cs.length > MAX_OPTIONS ? `${MAX_OPTIONS}개 이상` : `${cs.length}개`} — 가장 오래된 조합을 골라 두었습니다`,
        invoices: allInv.map(x => pinv(x)), txs: [ptx(t)], options: opts, default_option: 0, prechecked: false, editable: false })
      usedTx.add(t.id)
      for (const x of (cs.length === 1 ? cs[0] : allInv)) usedInv.add(x.row.id)
    }

    // C. 분할 — 입금 여러 건 = 계산서 1장
    for (const x of freeInv()) {
      const r = invLeft.get(x.row.id)!
      const pool = freeTx().filter(t => inWin(t.tx_date, x.row.issue_date) && txLeft.get(t.id)! < r)
      const cs = combos(pool, t => txLeft.get(t.id)!, r)
      if (!cs.length) continue
      const shown = cs.slice(0, MAX_OPTIONS)
      const comboTx = Array.from(new Map(shown.flat().map(t => [t.id, t])).values())
      push({ kind: cs.length === 1 ? 'split' : 'pick', group: cs.length === 1 ? 'combo' : 'review', vendor_name: g.name, identity: why(comboTx[0]),
        note: cs.length === 1 ? `입금 ${cs[0].length}건의 합 = 계산서 · 그 조합이 하나뿐` : `합이 맞는 입금 조합 ${cs.length}개 — 가장 오래된 조합을 골라 두었습니다`,
        invoices: [pinv(x)], txs: comboTx.map(t => ptx(t)),
        options: shown.map(c => ({ label: c.map(t => `${t.tx_date.slice(5)} ${won(txLeft.get(t.id)!)}`).join(' + '), links: c.map(t => ({ invoice_id: x.row.id, transaction_id: t.id, amount: txLeft.get(t.id)! })) })),
        default_option: 0, prechecked: false, editable: false })
      usedInv.add(x.row.id)
      for (const t of (cs.length === 1 ? cs[0] : comboTx)) usedTx.add(t.id)
    }

    // D. 일부 · 넘침 — 오래된 계산서부터 채운다
    for (const t of freeTx()) {
      const pool = freeInv().filter(x => inWin(t.tx_date, x.row.issue_date))
      if (!pool.length) continue
      let left = txLeft.get(t.id)!
      const links: Link[] = []
      for (const x of pool) {
        if (left <= 0) break
        const take = Math.min(left, invLeft.get(x.row.id)!)
        links.push({ invoice_id: x.row.id, transaction_id: t.id, amount: take })
        left -= take
      }
      const over = left > 0
      const amt = txLeft.get(t.id)!
      push({ kind: over ? 'over' : 'partial', group: 'partial', vendor_name: g.name, identity: why(t),
        note: over ? `입금이 그 거래처 미확인 계산서 전부보다 ${won(left)}원 많음 — 계산서는 다 붙이고 나머지는 연결 뒤 계정을 묻습니다`
          : `금액이 딱 맞는 계산서 · 조합이 없음 — 오래된 계산서부터 채웠습니다`,
        invoices: pool.filter(x => links.some(l => l.invoice_id === x.row.id)).map(x => pinv(x, invLeft.get(x.row.id)!)), txs: [ptx(t, amt)],
        options: [{ label: '', links }], default_option: 0, prechecked: false, editable: true, pool: pool.map(x => pinv(x, invLeft.get(x.row.id)!)) })
      usedTx.add(t.id)
      for (const l of links) { invLeft.set(l.invoice_id, invLeft.get(l.invoice_id)! - l.amount); if (invLeft.get(l.invoice_id)! <= 0) usedInv.add(l.invoice_id) }
    }
  }

  // ── 7. 신원 모름 → 추정(서로 유일) ──
  const unknownOut: TxRow[] = []
  const unlinkedFree = (t: TxRow) => txRem(t) === amtOf(t) && (!t.confirmed_account_id || t.invoice_auto_confirmed === true)
  const freePool = cand.filter(unlinkedFree)   // 같은 금액 미연결 · 미분류 입금(신원 여부 무관)
  for (const t of unknownTx) {
    const a = txLeft.get(t.id)!
    let guessed = false
    if (unlinkedFree(t) && !isCommon(amtOf(t), t.tx_date)) {
      const is = invs.filter(x => x.remaining === a && x.remaining === Number(x.row.total_amount) && inWin(t.tx_date, x.row.issue_date))
      if (is.length === 1 && !usedInv.has(is[0].row.id)) {
        const x = is[0]
        const ts = freePool.filter(o => amtOf(o) === a && inWin(o.tx_date, x.row.issue_date))
        if (ts.length === 1 && ts[0].id === t.id) {
          push({ kind: 'guess', group: 'review', vendor_name: x.row.counterparty_name ?? '', identity: '신원 단서 없음 — 추정',
            note: `이 금액의 미확인 계산서가 기간 안에 전체에서 이 한 장뿐이고, 그 계산서 기간 안의 같은 금액 미연결 입금도 이 한 건뿐`,
            invoices: [pinv(x)], txs: [ptx(t)], options: [{ label: `${x.row.issue_date} ${x.row.counterparty_name ?? ''} ${won(a)}`, links: [{ invoice_id: x.row.id, transaction_id: t.id, amount: a }] }],
            default_option: null, prechecked: false, editable: false })
          usedInv.add(x.row.id); guessed = true
        }
      }
    }
    if (!guessed) unknownOut.push(t)
  }

  // 신원 모름 목록 — 통장 내역에서 열면 고른 것 중 · 계산서 내역에서 열면 기간 안 입금
  const showUnknown = unknownOut.filter(t => q.txIds?.length ? targetTx.has(t.id) : (!q.from || t.tx_date >= q.from) && (!q.to || t.tx_date <= shift(q.to, POST_DAYS)) && !q.invoiceIds?.length)
  if (!hasBranch) notes.push('처리점 칸(428)이 아직 없어 처리점으로 찾기는 쓰지 않았습니다.')
  if (q.txIds?.length) {
    const candIds = new Set(cand.map(t => t.id))
    const skipped = txSel.filter(t => !candIds.has(t.id)).length
    if (skipped) notes.push(`고른 것 중 ${skipped}건은 이미 다 쓴 입금 · 계좌 간 이체 · 이전 처리분이라 뺐습니다.`)
  }

  const order: Record<Group, number> = { sure: 0, combo: 1, partial: 2, review: 3 }
  out.sort((a, b) => order[a.group] - order[b.group] || (a.txs[0]?.tx_date ?? '').localeCompare(b.txs[0]?.tx_date ?? ''))
  return {
    direction: dir,
    suggestions: out,
    unknown: showUnknown.map(t => ptx(t)),
    counts: { invoices: q.txIds?.length ? 0 : targetInv.size, txs: targetTx.size },
    notes,
  }
}
