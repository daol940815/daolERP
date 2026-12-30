import type { SupabaseClient } from '@supabase/supabase-js'
import { fetchAllRows } from './fetch-all-rows'
import { kstToday, type Editor } from './orders-portal'
import { loadReceivableMap } from './orders-portal-list'
import { vendorOfOrder } from './prepay'
import { loadBillingFamily } from './billing'
// 정산상태 중복해제(카드사 중복 승인 해제, 수금 없음)는 후보에서 제외 (2026-11-17)
import { NOT_VOID_OR, isCardSaleVoided, CARD_SALE_VOID_NOTE } from '@/lib/card-sale-status'
import { addBankKeyword, keywordHit, learnableKeyword, loadBankKeywords } from './vendor-keywords.server'
import { insertMatches, logUnmatch } from './match-log'
import { syncTransactionJournal } from './journal/bank-posting'
import { hasCancelCols, loadCancelLines, loadCancelRowIds, loadCancelWait, netRecordLinks, type CancelLine } from './payment-cancel-meta'
import { kindDiff, kindLabel, kindMissing, kindOfCardSale, CARD_ENTRY_LABEL, REC_VAT_LABEL, type CardEntry, type PayKind, type RecVat } from './payment-kind'
import { loadVendorStaff } from './payment-overview'
import { addSettledPartials, loadInvoiceSettled, loadSettledKeys, settlePartial } from './source-settle'
import { cardNumberKey } from './card-number'
import { resolveReason } from './payment-reasons'
import { loadCardKeys } from './customer-cards'

// ── 결제 기록 (1300, 2026-11-13 사용자 확정 — docs/payment-track.md · 시안 docs/mockups/결제처리_시안.html) ──
// 1차: 영업지원이 주문 상세에서 결제를 기록한다(카드결제 / 계좌이체 / 계산서 발행). 미수는 그대로 — '확인 대기'.
// 2차: 회계 또는 다른 직원이 카드 매출 · 통장 입금 원본과 대조해 확정한다.
//      확정 = 기록의 주문별 금액대로 erp_payment_matches(record_id) 생성 → 표준 미수 뷰가 차감.
// 확인 해제 = record_id 매칭 삭제 → 기록은 '확인 대기'로 복귀(사유 필수, 이력 기록).
// 규칙: 시스템은 후보만 붙인다. 확정은 사람이 누른다. 입력한 본인도 확정할 수 있다(추후 변경 가능 — SELF_CONFIRM_ALLOWED).
// 카드번호 전체 · 유효기간은 받지 않는다 — 승인번호 + 카드 뒤 4자리.

export const SELF_CONFIRM_ALLOWED = true
export const PENDING_ALERT_DAYS = 3      // 확인 대기 경과 알림 기준(원본 최신일 기준, 카드 · 이체)

export type PayMethod = 'card' | 'transfer' | 'invoice'
export const PAY_METHOD_LABEL: Record<PayMethod, string> = { card: '카드결제', transfer: '계좌이체', invoice: '계산서 발행' }

const won = (n: number) => n.toLocaleString('ko-KR')
const chunk = <T,>(a: T[], n: number) => { const o: T[][] = []; for (let i = 0; i < a.length; i += n) o.push(a.slice(i, i + n)); return o }
const addDays = (iso: string, days: number) => {
  const d = new Date(iso + 'T00:00:00Z'); d.setUTCDate(d.getUTCDate() + days); return d.toISOString().slice(0, 10)
}
// 계산서 승인번호 — 숫자 24자리를 홈택스 표기(8-8-8)로. 비교는 숫자만으로 한다
export const invoiceApprovalFmt = (digits: string) => `${digits.slice(0, 8)}-${digits.slice(8, 16)}-${digits.slice(16, 24)}`
export const invoiceApprovalDigits = (v: string | null | undefined) => String(v ?? '').replace(/\D/g, '')
const isDate = (s: unknown): s is string => typeof s === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(s)
const toInt = (v: unknown) => Math.round(Number(String(v ?? '').replace(/,/g, '')))

export const MIGRATION_1300_MSG = '1300 마이그레이션(결제 기록)이 아직 적용되지 않았습니다. SQL 편집기에서 실행해주세요.'
const missing = (msg: string | undefined) => !!msg && /order_payment_record|record_id|schema cache|does not exist/i.test(msg)
export const MIGRATION_1304_MSG = '1304 마이그레이션(결제 기록 방식 · 과세 구분)이 아직 적용되지 않았습니다. SQL 편집기에서 실행해주세요.'
const errMsg = (msg: string | undefined) => (msg && /card_entry|vat_kind/i.test(msg) ? MIGRATION_1304_MSG : missing(msg) ? MIGRATION_1300_MSG : (msg ?? '알 수 없는 오류'))

// ── 방식 · 과세 구분 (1304) — 칸이 없으면(미적용) null 을 돌려주고, 부르는 쪽은 구분 없이 예전처럼 동작한다 ──
export async function loadRecKinds(admin: SupabaseClient, ids: string[]): Promise<Map<string, PayKind> | null> {
  const out = new Map<string, PayKind>()
  if (!ids.length) {
    const { error } = await admin.from('order_payment_records').select('card_entry').limit(1)
    return error ? null : out
  }
  for (const ch of chunk(Array.from(new Set(ids)), 150)) {
    const { data, error } = await admin.from('order_payment_records').select('id, card_entry, vat_kind').in('id', ch)
    if (error) return null
    for (const r of data ?? []) out.set(r.id as string, { card_entry: (r.card_entry as CardEntry | null) ?? null, vat_kind: (r.vat_kind as RecVat | null) ?? null })
  }
  return out
}
// 카드 매출 원본의 구분 (427 미적용이면 공급가 · 세액 칸만으로 판정)
export async function loadCardKinds(admin: SupabaseClient, ids: string[]): Promise<Map<string, PayKind>> {
  const out = new Map<string, PayKind>()
  for (const ch of chunk(Array.from(new Set(ids)), 150)) {
    let res = await admin.from('card_sales').select('id, amount, supply_amount, tax_amount, cpid, vat_kind').in('id', ch)
    if (res.error) res = await admin.from('card_sales').select('id, amount, supply_amount, tax_amount').in('id', ch) as unknown as typeof res
    for (const c of res.data ?? []) out.set(c.id as string, kindOfCardSale(c as Parameters<typeof kindOfCardSale>[0]))
  }
  return out
}
// 주문에 연결된 계산서 금액 — 과세 구분별 (2026-12-02, D261201-019 — 한 주문을 면세 · 과세 기록 두 개로 나눠 발행한 경우)
// 구분을 모르는 계산서(tax_type 없음)는 'unknown' — 어느 기록과도 맞는 것으로 본다
// claims(2026-12-30) = 주문마다 계산서 발행 기록이 적어 둔 구분들('any' = 구분 미기재 기록). 한 주문에 과세 · 면세 계산서를 따로 발행하고 기록도 나눠 적은 경우,
//   다른 구분의 계산서는 그 구분 기록의 몫이다 — 이 기록의 '구분 다름'으로 치지 않는다(D261229-001: 과세 계산서만 먼저 연결됐을 때 면세 기록이 '구분 다름 · 매칭 불가'로 막힘).
type InvKindAmt = Map<string, Map<RecVat | 'unknown', number>> & { claims?: Map<string, Set<RecVat | 'any'>> }
async function loadInvoiceKindAmounts(admin: SupabaseClient, orderIds: string[]): Promise<InvKindAmt> {
  const out: InvKindAmt = new Map()
  const links: { order_id: string; tax_invoice_id: string; amount: number }[] = []
  for (const ch of chunk(Array.from(new Set(orderIds)), 150)) {
    const { data } = await admin.from('erp_order_invoices').select('order_id, tax_invoice_id, amount').in('order_id', ch)
    links.push(...((data ?? []) as typeof links))
  }
  const typeOf = new Map<string, RecVat>()
  for (const ch of chunk(Array.from(new Set(links.map(l => l.tax_invoice_id))), 150)) {
    const { data } = await admin.from('tax_invoices').select('id, tax_type').in('id', ch)
    for (const t of data ?? []) if (t.tax_type === 'taxable' || t.tax_type === 'exempt') typeOf.set(t.id as string, t.tax_type)
  }
  for (const l of links) {
    const k = typeOf.get(l.tax_invoice_id) ?? 'unknown'
    const m = out.get(l.order_id) ?? new Map<RecVat | 'unknown', number>()
    m.set(k, (m.get(k) ?? 0) + Number(l.amount ?? 0)); out.set(l.order_id, m)
  }
  // 이 주문들의 계산서 발행 기록(취소 줄 제외)이 적어 둔 구분
  const claims = new Map<string, Set<RecVat | 'any'>>()
  if (out.size) {
    const recLinks: { order_id: string; record_id: string }[] = []
    for (const ch of chunk(Array.from(out.keys()), 150)) {
      const { data } = await admin.from('order_payment_record_orders').select('order_id, record_id').in('order_id', ch)
      recLinks.push(...((data ?? []) as typeof recLinks))
    }
    const kindOfRec = new Map<string, RecVat | 'any'>()
    for (const ch of chunk(Array.from(new Set(recLinks.map(l => l.record_id))), 150)) {
      const { data } = await admin.from('order_payment_records').select('*').in('id', ch)
      for (const r of (data ?? []) as Record<string, unknown>[]) {
        if (r.method !== 'invoice' || r.cancel_of) continue
        kindOfRec.set(r.id as string, r.vat_kind === 'taxable' || r.vat_kind === 'exempt' ? r.vat_kind : 'any')
      }
    }
    for (const l of recLinks) {
      const k = kindOfRec.get(l.record_id); if (!k) continue
      claims.set(l.order_id, (claims.get(l.order_id) ?? new Set<RecVat | 'any'>()).add(k))
    }
  }
  out.claims = claims
  return out
}
// 계산서 발행 기록 1건이 볼 계산서 — 기록한 구분과 같은 계산서만(구분 모름 포함). 다른 구분 계산서는 같은 주문의 다른 기록 몫으로 본다.
// 구분 다름 = 같은 구분 계산서가 한 장도 없고, **주인 없는** 다른 구분 계산서만 붙어 있을 때.
//   주인 없는 = 그 주문에 그 구분(또는 구분 미기재)의 계산서 발행 기록이 없는 것. 그 구분 기록이 따로 있으면 그 기록의 몫이라 이 기록과 무관하다(2026-12-30).
function invoiceFitOf(vat: RecVat | null | undefined, orderIds: string[], amt: InvKindAmt) {
  let same = 0, other = 0, stray = 0
  const kinds = new Set<RecVat>()
  for (const id of orderIds) for (const [k, v] of Array.from(amt.get(id)?.entries() ?? [])) {
    if (!vat || k === 'unknown' || k === vat) { same += v; if (k !== 'unknown') kinds.add(k) }
    else {
      other += v; if (!vat) kinds.add(k)
      const c = amt.claims?.get(id)
      if (!(c?.has(k as RecVat) || c?.has('any'))) stray += v
    }
  }
  return { linked: same, kinds, kind_diff: !!vat && same === 0 && stray !== 0, other_kind: other }
}
// 계산서 발행 기록마다 연결된 계산서 몫 (2026-12-03, D261202-019 — 선결제 2,100,000을 같은 구분 기록 3건(610,000 · 640,000 · 750,000)으로 나눠 발행)
// 주문에 연결된 계산서 줄(주문 ↔ 계산서)을 그 주문의 계산서 발행 기록들(취소 줄 뺀 주문별 금액)에 나눈다. 순서 (2026-12-08, D261202-028 · D261207-018 —
// 한 계산서 353,000을 두 주문(30,000 + 323,000)에 걸쳐 발행했는데 30,000이 같은 주문의 더 이른 기록 몫으로 잡힘):
//   ① 기록에 적은 계산서 승인번호와 같은 계산서 → ② 발행일이 기록의 발행일과 같은 계산서 → ③ 나머지는 결제일 · 입력순으로 채운다.
//   어느 단계든 기록 구분과 같은 계산서(구분 모름 포함)만 쓴다(구분 미기재 기록은 아무 구분이나). 다 나누고 남는 계산서는 그 구분 마지막 기록에 붙여 "기록과 다름"으로 드러낸다.
//   취소 계산서(마이너스 연결)는 같은 구분의 원 계산서 줄에서 먼저 뺀다(금액이 같은 줄 우선).
// detail 을 넘기면 주문별 기록 목록(그 주문 몫 · 연결된 금액)을 채운다 — 계산서 연결 창의 직접 연결이 쓴다 (2026-12-08)
export interface OrderInvoiceRecord { record_id: string; pay_date: string; vat: RecVat | null; approval: string; amount: number; linked: number }
export async function loadRecordInvoiceShare(admin: SupabaseClient, orderIds: string[], detail?: Map<string, OrderInvoiceRecord[]>): Promise<Map<string, number>> {
  const out = new Map<string, number>()
  const ids = Array.from(new Set(orderIds))
  if (!ids.length) return out
  const links: { record_id: string; order_id: string; amount: number }[] = []
  type IL = { order_id: string; tax_invoice_id: string; amount: number }
  const invRaw: IL[] = []
  for (const ch of chunk(ids, 150)) {
    const [rl, il] = await Promise.all([
      admin.from('order_payment_record_orders').select('record_id, order_id, amount').in('order_id', ch),
      admin.from('erp_order_invoices').select('order_id, tax_invoice_id, amount').in('order_id', ch),
    ])
    links.push(...((rl.data ?? []) as typeof links).map(l => ({ ...l, amount: Number(l.amount) })))
    invRaw.push(...((il.data ?? []) as IL[]).map(l => ({ ...l, amount: Number(l.amount ?? 0) })))
  }
  const recInfo = new Map<string, { vat: RecVat | null; pay_date: string; created_at: string; appr: string }>()
  for (const ch of chunk(Array.from(new Set(links.map(l => l.record_id))), 150)) {
    let r = await admin.from('order_payment_records').select('id, vat_kind, pay_date, created_at, approval_number').eq('method', 'invoice').in('id', ch)
    if (r.error) r = await admin.from('order_payment_records').select('id, pay_date, created_at, approval_number').eq('method', 'invoice').in('id', ch) as unknown as typeof r
    for (const x of r.data ?? []) recInfo.set(x.id as string, {
      vat: ((x as { vat_kind?: RecVat | null }).vat_kind ?? null), pay_date: String(x.pay_date).slice(0, 10), created_at: String(x.created_at),
      appr: invoiceApprovalDigits((x as { approval_number?: string | null }).approval_number ?? null),
    })
  }
  const invInfo = new Map<string, { kind: RecVat | 'unknown'; issue: string; appr: string }>()
  for (const ch of chunk(Array.from(new Set(invRaw.map(l => l.tax_invoice_id))), 150)) {
    const { data } = await admin.from('tax_invoices').select('id, tax_type, issue_date, approval_number').in('id', ch)
    for (const t of data ?? []) invInfo.set(t.id as string, {
      kind: t.tax_type === 'taxable' || t.tax_type === 'exempt' ? t.tax_type : 'unknown',
      issue: String(t.issue_date ?? '').slice(0, 10), appr: invoiceApprovalDigits((t.approval_number as string | null) ?? null),
    })
  }
  type Line = { left: number; kind: RecVat | 'unknown'; issue: string; appr: string }
  const invByOrder = new Map<string, Line[]>()
  for (const l of invRaw) {
    const v = invInfo.get(l.tax_invoice_id) ?? { kind: 'unknown' as const, issue: '', appr: '' }
    const a = invByOrder.get(l.order_id) ?? []; a.push({ left: l.amount, ...v }); invByOrder.set(l.order_id, a)
  }
  const net = await netRecordLinks(admin, links.filter(l => recInfo.has(l.record_id)))
  const byOrder = new Map<string, typeof net>()
  for (const l of net) { const a = byOrder.get(l.order_id) ?? []; a.push(l); byOrder.set(l.order_id, a) }
  const fits = (vat: RecVat | null, k: RecVat | 'unknown') => !vat || k === 'unknown' || k === vat
  for (const [orderId, ls] of Array.from(byOrder)) {
    const lines = invByOrder.get(orderId) ?? []
    // 취소 계산서(마이너스)는 같은 구분의 원 계산서 줄에서 뺀다 — 금액이 같은 줄부터
    for (const neg of lines.filter(x => x.left < 0)) {
      let rest = -neg.left
      const cands = lines.filter(x => x.left > 0 && x.kind === neg.kind).sort((x, y) => Number(y.left === rest) - Number(x.left === rest))
      for (const c of cands) { if (rest <= 0) break; const t = Math.min(c.left, rest); c.left -= t; rest -= t }
      neg.left = -rest
    }
    const before = new Map(ls.map(l => [l.record_id, out.get(l.record_id) ?? 0]))
    const order = ls.slice().sort((a, b) => {
      const x = recInfo.get(a.record_id)!, y = recInfo.get(b.record_id)!
      return x.pay_date.localeCompare(y.pay_date) || x.created_at.localeCompare(y.created_at)
    })
    const need = new Map<string, number>()
    for (const l of order) need.set(l.record_id, (need.get(l.record_id) ?? 0) + l.amount)
    const give = (rid: string, x: Line) => {
      const t = Math.min(need.get(rid) ?? 0, x.left); if (t <= 0) return
      x.left -= t; need.set(rid, (need.get(rid) ?? 0) - t); out.set(rid, (out.get(rid) ?? 0) + t)
    }
    // ① 승인번호가 같은 계산서
    for (const l of order) { const r = recInfo.get(l.record_id)!; if (r.appr.length === 24) for (const x of lines) if (x.left > 0 && x.appr === r.appr && fits(r.vat, x.kind)) give(l.record_id, x) }
    // ② 발행일이 같은 계산서 (다른 기록이 승인번호로 적어 둔 계산서는 건드리지 않는다)
    const pinned = new Set(order.map(l => recInfo.get(l.record_id)!.appr).filter(a => a.length === 24))
    for (const l of order) { const r = recInfo.get(l.record_id)!; for (const x of lines) if (x.left > 0 && x.issue && x.issue === r.pay_date && fits(r.vat, x.kind) && !(pinned.has(x.appr) && x.appr !== r.appr)) give(l.record_id, x) }
    // ③ 나머지 — 구분별로 모아 결제일 · 입력순으로
    const pool = new Map<RecVat | 'unknown', number>()
    for (const x of lines) if (x.left !== 0) pool.set(x.kind, (pool.get(x.kind) ?? 0) + x.left)
    const lastOfKind = new Map<string, string>()
    for (const l of order) {
      const vat = recInfo.get(l.record_id)!.vat
      const keys: (RecVat | 'unknown')[] = vat ? [vat, 'unknown'] : ['taxable', 'exempt', 'unknown']
      let n = need.get(l.record_id) ?? 0, got = 0
      for (const k of keys) {
        const have = pool.get(k) ?? 0
        const take = Math.min(have, n); if (take <= 0) continue
        pool.set(k, have - take); n -= take; got += take
      }
      need.set(l.record_id, n)
      out.set(l.record_id, (out.get(l.record_id) ?? 0) + got)
      lastOfKind.set(vat ?? 'any', l.record_id)
    }
    // 남는 계산서 → 그 구분 마지막 기록에 붙인다(계산서가 기록보다 많음)
    for (const [k, left] of Array.from(pool)) {
      if (left === 0) continue
      const rid = (k !== 'unknown' ? lastOfKind.get(k) : undefined) ?? lastOfKind.get('any') ?? Array.from(lastOfKind.values()).pop()
      if (rid) out.set(rid, (out.get(rid) ?? 0) + left)
    }
    if (detail) {
      const amt = new Map<string, number>()
      for (const l of order) amt.set(l.record_id, (amt.get(l.record_id) ?? 0) + l.amount)
      detail.set(orderId, Array.from(amt).map(([rid, a]) => {
        const r = recInfo.get(rid)!
        return { record_id: rid, pay_date: r.pay_date, vat: r.vat, approval: r.appr, amount: a, linked: Math.max(0, Math.min(a, (out.get(rid) ?? 0) - (before.get(rid) ?? 0))) }
      }))
    }
  }
  return out
}
// 계산서 승인번호 → 홈택스 매출 계산서 (2026-12-03) — 남은 금액(다른 주문에 이미 연결된 것 뺌) · 이 기록의 주문에 이미 연결된 몫 · 막을 이유
async function loadInvoicesByApproval(admin: SupabaseClient, recs: { id: string; amount: number; pay_date: string; approval_number: string | null; vat_kind?: RecVat | null; orders: { order_id: string }[] }[], share: Map<string, number>): Promise<Map<string, NonNullable<QueueRow['invoice_by_approval']>>> {
  const out = new Map<string, NonNullable<QueueRow['invoice_by_approval']>>()
  const digitsOf = new Map(recs.map(r => [r.id, invoiceApprovalDigits(r.approval_number)]))
  const keys = Array.from(new Set(Array.from(digitsOf.values()).filter(d => d.length === 24)))
  if (!keys.length) return out
  const variants = keys.flatMap(d => [d, invoiceApprovalFmt(d)])
  type Inv = { id: string; approval_number: string; issue_date: string; total_amount: number | null; tax_type: string | null; counterparty_name: string | null; direction: string }
  const invs: Inv[] = []
  for (const ch of chunk(variants, 100)) {
    const { data } = await admin.from('tax_invoices').select('id, approval_number, issue_date, total_amount, tax_type, counterparty_name, direction').in('approval_number', ch)
    invs.push(...((data ?? []) as Inv[]))
  }
  const byDigits = new Map(invs.map(v => [invoiceApprovalDigits(v.approval_number), v]))
  const links: { order_id: string; tax_invoice_id: string; amount: number }[] = []
  for (const ch of chunk(invs.map(v => v.id), 150)) {
    const { data } = await admin.from('erp_order_invoices').select('order_id, tax_invoice_id, amount').in('tax_invoice_id', ch)
    links.push(...((data ?? []) as typeof links))
  }
  const settled = await loadInvoiceSettled(admin, invs.map(v => v.id))   // 이전 주문분으로 표시한 금액(1316)
  const needOf = (r: { id: string; amount: number }) => Math.max(0, r.amount - (share.get(r.id) ?? 0))
  for (const r of recs) {
    const v = byDigits.get(digitsOf.get(r.id) ?? '')
    if (!v) { out.set(r.id, { found: false }); continue }
    const mine = new Set(r.orders.map(o => o.order_id))
    const used = links.filter(l => l.tax_invoice_id === v.id).reduce((s, l) => s + Number(l.amount), 0)
    const here = links.filter(l => l.tax_invoice_id === v.id && mine.has(l.order_id)).reduce((s, l) => s + Number(l.amount), 0)
    const total = Number(v.total_amount ?? 0)
    const remaining = total - used - (settled.get(v.id) ?? 0)
    const issue = String(v.issue_date).slice(0, 10)
    const need = needOf(r)
    // 계산서에 남은 금액이 이 기록에 연결할 금액보다 큼 — 다른 주문(같은 승인번호의 다른 기록 · ERP의 다른 주문 · 신규 ERP 이전 주문)과 합쳐 발행한 계산서
    const big = need > 0 && remaining > need
    const problem = v.direction !== 'sales' ? '매출 계산서가 아닙니다 — 승인번호를 확인하세요'
      : r.vat_kind && (v.tax_type === 'taxable' || v.tax_type === 'exempt') && v.tax_type !== r.vat_kind ? `기록은 ${REC_VAT_LABEL[r.vat_kind]}인데 이 계산서는 ${REC_VAT_LABEL[v.tax_type as RecVat]}입니다`
      : big && issue !== r.pay_date ? `계산서 합계 ${won(total)}원이 기록 ${won(r.amount)}원보다 크고 발행일(${issue})도 기록의 발행일(${r.pay_date})과 다릅니다 — 승인번호 · 발행일을 확인하세요`
      : total < r.amount && here === 0 ? `계산서 합계 ${won(total)}원 — 기록 ${won(r.amount)}원보다 작음(승인번호 오타일 수 있음)`
      : null
    const sibs = recs.filter(x => x.id !== r.id && digitsOf.get(x.id) === digitsOf.get(r.id))
    const sibNeed = sibs.reduce((s, x) => s + needOf(x), 0)
    const over = !problem && big
    out.set(r.id, {
      found: true, id: v.id, issue_date: issue, total, remaining, tax_type: v.tax_type, counterparty: v.counterparty_name, linked_here: here, problem,
      ...(over ? { over: true, need, excess: Math.max(0, remaining - need - sibNeed), siblings: sibs.length, sibling_need: sibNeed } : {}),
    })
  }
  return out
}
const vatSetLabel = (s: Set<RecVat>) => Array.from(s).map(v => REC_VAT_LABEL[v]).join(' · ')
const KIND_FIX = '기록을 잘못 적었으면 입력자가 주문 상세에서 기록을 고치고, 결제(발행)가 잘못됐으면 취소 후 다시 해야 합니다.'
const kindBlockMsg = (rec: Partial<PayKind>, srcLabel: string, src: Partial<PayKind>) =>
  `기록은 "${kindLabel(rec)}"인데 ${srcLabel}은(는) "${kindLabel(src)}"입니다. 구분이 다르면 매칭할 수 없습니다. ${KIND_FIX}`

export interface RecordInput {
  method: PayMethod
  pay_date: string
  amount: number
  approval_number: string | null
  card_last4: string | null
  card_id?: string | null             // 등록 카드 연결(122) — 있으면 뒤 4자리는 서버가 그 카드에서 채운다
  depositor_name: string | null
  due_date: string | null
  memo: string | null
  card_entry: CardEntry | null
  vat_kind: RecVat | null
  allocations: { order_id: string; amount: number }[]
}

// requireKind: 새 기록은 방식 · 과세 구분 필수. 1304 이전 기록의 수정 · 1304 미적용 환경에서는 선택(false).
// requireCard: 새 카드 결제 기록은 결제 카드(등록 카드 연결 — 카드번호 전체 · 유효기간은 고객 카드 목록에 암호화 저장) 필수 (2026-12-04 사용자 결정).
//   예외는 단말기 결제 + card_unknown(카드번호를 모름 — 전표의 뒤 4자리). 이전 기록 수정(PATCH)은 선택.
export function validateRecordInput(raw: unknown, requireKind = false, requireCard = false): RecordInput | { error: string } {
  const b = (raw ?? {}) as Record<string, unknown>
  const method = b.method as PayMethod
  if (!['card', 'transfer', 'invoice'].includes(method)) return { error: '결제 수단을 고르세요.' }
  if (!isDate(b.pay_date)) return { error: method === 'invoice' ? '발행일을 입력하세요.' : '결제일을 입력하세요.' }
  if (b.pay_date > addDays(kstToday(), 1)) return { error: '결제일이 미래입니다. 실제 결제(발행)한 날짜를 입력하세요.' }
  const amount = toInt(b.amount)
  if (!Number.isFinite(amount) || amount <= 0) return { error: '결제 금액을 입력하세요.' }
  const text = (v: unknown, max: number) => { const s = String(v ?? '').trim(); return s ? s.slice(0, max) : null }

  let approval: string | null = null, last4: string | null = null, depositor: string | null = null, due: string | null = null
  const cardId = method === 'card' && typeof b.card_id === 'string' && /^[0-9a-f-]{36}$/i.test(b.card_id) ? b.card_id : null
  // 방식 · 과세 구분 (1304): 카드 = 둘 다, 계산서 = 과세 구분만, 계좌이체 = 받지 않는다
  const entry = method === 'card' && (b.card_entry === 'terminal' || b.card_entry === 'manual') ? b.card_entry : null
  const vat = method !== 'transfer' && (b.vat_kind === 'taxable' || b.vat_kind === 'exempt') ? b.vat_kind : null
  if (requireKind && kindMissing(method, { card_entry: entry, vat_kind: vat })) {
    return { error: method === 'card' ? '카드 결제 방식(단말기 · 수기)과 과세 구분(과세 · 면세)을 고르세요.' : '과세 구분(과세 · 면세)을 고르세요.' }
  }
  if (method === 'card') {
    // 승인번호는 숫자만 저장한다(2026-12-08 사용자 결정) — 글자 · 기호가 섞이면 원본과 대조되지 않는다. 화면도 숫자만 받는다
    approval = String(b.approval_number ?? '').replace(/\D/g, '').slice(0, 20) || null
    if (!approval) return { error: '승인번호를 숫자로 입력하세요. (2차 대조에 쓰입니다)' }
    const digits = String(b.card_last4 ?? '').replace(/\D/g, '')
    // 카드번호 전체는 받지 않는다 — 4자리를 넘겨 붙여넣으면 저장하지 않고 돌려보낸다
    if (digits && digits.length !== 4) return { error: '카드번호는 뒤 4자리만 입력하세요. (전체 번호는 저장하지 않습니다)' }
    last4 = digits || null
    if (requireCard && !cardId) {
      if (!(entry === 'terminal' && b.card_unknown === true)) return { error: '결제 카드를 고르거나 새 카드 입력으로 카드번호 전체 · 유효기간을 등록하세요. (단말기 결제인데 카드번호를 모르면 "카드번호를 모름"을 체크하고 뒤 4자리만 입력)' }
      if (!last4) return { error: '전표의 카드 뒤 4자리를 입력하세요.' }
    }
  } else if (method === 'transfer') {
    depositor = text(b.depositor_name, 40)
  } else {
    if (b.due_date) {
      if (!isDate(b.due_date)) return { error: '입금 예정일 형식이 올바르지 않습니다.' }
      due = b.due_date
    }
    // 홈택스 계산서 승인번호(선택, 2026-12-03 사용자 결정) — 24자리, 하이픈은 있어도 없어도 같다. 매칭 대기에서 이 번호의 계산서를 1순위 후보로 띄운다
    const raw = String(b.approval_number ?? '').trim()
    if (raw) {
      const d = raw.replace(/\D/g, '')
      if (d.length !== 24) return { error: '계산서 승인번호는 24자리입니다(예: 20261201-41000000-12345678). 모르면 비워 두고 나중에 기록을 고쳐 넣으세요.' }
      approval = invoiceApprovalFmt(d)
    }
  }

  const merged = new Map<string, number>()
  for (const a of (Array.isArray(b.allocations) ? b.allocations : []) as Record<string, unknown>[]) {
    const id = String(a?.order_id ?? ''); const amt = toInt(a?.amount)
    if (!id || !Number.isFinite(amt) || amt <= 0) continue
    merged.set(id, (merged.get(id) ?? 0) + amt)
  }
  const allocations = Array.from(merged, ([order_id, amt]) => ({ order_id, amount: amt }))
  if (!allocations.length) return { error: '주문별 금액을 입력하세요.' }
  const sum = allocations.reduce((s, a) => s + a.amount, 0)
  if (sum !== amount) return { error: `주문별 금액 합계(${won(sum)}원)가 결제 금액(${won(amount)}원)과 다릅니다.` }
  return { method, pay_date: b.pay_date, amount, approval_number: approval, card_last4: last4, card_id: cardId, depositor_name: depositor, due_date: due, memo: text(b.memo, 300), card_entry: entry, vat_kind: vat, allocations }
}

export type Reason = { code: string; text: string }
// orderIds: 이 기록이 묶은 주문들(1311 — 기록이 지워져도 주문 기준으로 이력을 찾는다). 안 주면 지금 연결에서 읽는다(삭제는 지우기 전에 읽어 넘길 것)
export async function writeLog(admin: SupabaseClient, recordId: string, action: string, editor: Editor, detail: string | null, reason?: Reason | null, orderIds?: string[]) {
  let ids = orderIds
  if (!ids) {
    const { data } = await admin.from('order_payment_record_orders').select('order_id').eq('record_id', recordId)
    ids = Array.from(new Set((data ?? []).map(r => r.order_id as string)))
  }
  const row = {
    record_id: recordId, action, employee_id: editor.employeeId, employee_name: editor.employeeName,
    detail: reason ? [detail, `사유: ${reason.text}`].filter(Boolean).join(' · ') : detail,
    ...(reason ? { reason_code: reason.code, reason_text: reason.text } : {}),   // 사유 칸(1305) — 없는 환경에서는 사유를 넘기지 않는다
  }
  const { error } = await admin.from('order_payment_record_logs').insert({ ...row, ...(ids.length ? { order_ids: ids } : {}) })
  if (error && /order_ids/.test(error.message)) await admin.from('order_payment_record_logs').insert(row)   // 1311 미적용
}

const summaryOf = (i: { method: PayMethod; pay_date: string; amount: number; card_entry?: CardEntry | null; vat_kind?: RecVat | null }, orderCount: number) =>
  `${PAY_METHOD_LABEL[i.method]}${kindLabel(i) ? `(${kindLabel(i)})` : ''} ${i.pay_date} ${won(i.amount)}원${orderCount > 1 ? ` · 주문 ${orderCount}건` : ''}`

// ── 주문별 미결제 금액 = 표준 미수 + 취소 대기 − 확인 대기 기록 합 ─────────────────────
//   취소 대기(2026-12-23) = 확정된 카드 · 계산서 기록의 미확정 취소 줄. 취소 확정 전에는 미수가 0원이라, 취소 후 재결제 기록을 남길 수 있게 그만큼 더한다(loadCancelWait)
export interface UnpaidInfo { outstanding: number; pending: number; unpaid: number; cancel_wait: number }

export async function unpaidOfOrders(admin: SupabaseClient, orderIds: string[], excludeRecordId?: string | null): Promise<Map<string, UnpaidInfo> | { error: string }> {
  const out = new Map<string, UnpaidInfo>()
  if (!orderIds.length) return out
  const recv = await loadReceivableMap(admin, orderIds)
  if (!recv) return { error: '미수 계산 뷰(v_erp_order_receivable)를 읽지 못했습니다.' }
  const pending = new Map<string, number>()
  for (const ch of chunk(orderIds, 150)) {
    const { data, error } = await admin.from('order_payment_record_orders')
      .select('order_id, amount, record_id').in('order_id', ch)
    if (error) return { error: errMsg(error.message) }
    // 취소 줄(1305)은 원 기록의 금액에서 뺀다 — 취소한 만큼은 다시 기록할 수 있는 미결제 금액이 된다
    const net = await netRecordLinks(admin, ((data ?? []) as { record_id: string; order_id: string; amount: number }[]))
    // 확인 대기 기록만 (임베드 필터 대신 두 번 조회 — 건수가 적다)
    const recIds = Array.from(new Set(net.map(r => r.record_id as string)))
    const open = new Set<string>()
    for (const rc of chunk(recIds, 150)) {
      const { data: rs, error: re } = await admin.from('order_payment_records').select('id').in('id', rc).is('confirmed_at', null)
      if (re) return { error: errMsg(re.message) }
      for (const x of rs ?? []) open.add(x.id as string)
    }
    for (const r of net) {
      if (!open.has(r.record_id as string)) continue
      if (excludeRecordId && r.record_id === excludeRecordId) continue
      pending.set(r.order_id as string, (pending.get(r.order_id as string) ?? 0) + Number(r.amount ?? 0))
    }
  }
  const wait = await loadCancelWait(admin, orderIds)
  for (const id of orderIds) {
    const o = recv.get(id)?.outstanding ?? 0
    const p = pending.get(id) ?? 0, w = wait.get(id) ?? 0
    out.set(id, { outstanding: o, pending: p, unpaid: Math.max(0, o + w - p), cancel_wait: w })
  }
  return out
}

// 확정할 금액이 미수보다 클 때의 안내 — 취소 대기가 있으면 취소를 먼저 확정해야 미수가 되살아난다(취소 후 재결제 기록)
async function overHint(admin: SupabaseClient, orderId: string): Promise<string> {
  const w = (await loadCancelWait(admin, [orderId])).get(orderId) ?? 0
  return w > 0 ? `이 주문에 취소 대기 ${won(w)}원이 있습니다 — 원 결제의 취소를 먼저 확정하세요(매칭 대기 › 취소). 그러면 미수가 되살아나 이 기록을 확정할 수 있습니다.` : '이미 다른 결제로 수금된 주문입니다.'
}

type OrderLite = { id: string; order_no: string | null; order_date: string; bank_name: string | null; branch_name: string | null; source: string | null; canceled_at: string | null; vendor_id: string | null; customer_alias_id: string | null }
const ORDER_COLS = 'id, order_no, order_date, bank_name, branch_name, source, canceled_at, vendor_id, customer_alias_id'

async function loadOrders(admin: SupabaseClient, ids: string[]): Promise<Map<string, OrderLite>> {
  const out = new Map<string, OrderLite>()
  for (const ch of chunk(Array.from(new Set(ids)), 150)) {
    const { data } = await admin.from('erp_orders').select(ORDER_COLS).in('id', ch)
    for (const o of (data ?? []) as OrderLite[]) out.set(o.id, o)
  }
  return out
}

async function checkAllocations(admin: SupabaseClient, input: RecordInput, excludeRecordId: string | null): Promise<{ error: string } | { orders: Map<string, OrderLite> }> {
  const ids = input.allocations.map(a => a.order_id)
  const orders = await loadOrders(admin, ids)
  for (const a of input.allocations) {
    const o = orders.get(a.order_id)
    if (!o) return { error: '주문을 찾을 수 없습니다.' }
    if (o.canceled_at) return { error: `취소된 주문(${o.order_no ?? ''})에는 결제를 기록할 수 없습니다.` }
  }
  const unpaid = await unpaidOfOrders(admin, ids, excludeRecordId)
  if ('error' in unpaid) return unpaid
  for (const a of input.allocations) {
    const u = unpaid.get(a.order_id)?.unpaid ?? 0
    if (a.amount > u) {
      const no = orders.get(a.order_id)?.order_no ?? ''
      return { error: `주문 ${no}의 미결제 금액은 ${won(u)}원입니다. ${won(a.amount)}원은 기록할 수 없습니다. (이미 수금됐거나 다른 결제 기록이 있습니다)` }
    }
  }
  return { orders }
}

// 등록 카드를 골랐으면 그 카드의 뒤 4자리를 쓴다(손으로 적은 값보다 우선). 없는 카드면 연결하지 않는다.
async function resolveCard(admin: SupabaseClient, input: RecordInput): Promise<{ card_id: string | null; card_last4: string | null }> {
  if (input.method !== 'card' || !input.card_id) return { card_id: null, card_last4: input.card_last4 }
  const c = (await loadCardKeys(admin, [input.card_id])).get(input.card_id)
  return c ? { card_id: input.card_id, card_last4: /^\d{4}$/.test(c.tail) ? c.tail : input.card_last4 } : { card_id: null, card_last4: input.card_last4 }
}

export async function createRecord(admin: SupabaseClient, baseOrderId: string, input: RecordInput, editor: Editor): Promise<{ error: string } | { ok: true; id: string }> {
  if (!input.allocations.some(a => a.order_id === baseOrderId)) return { error: '이 주문의 금액이 빠져 있습니다.' }
  const chk = await checkAllocations(admin, input, null)
  if ('error' in chk) return chk
  const vendorId = await vendorOfOrder(admin, chk.orders.get(baseOrderId)!)
  const card = await resolveCard(admin, input)
  const { data: rec, error } = await admin.from('order_payment_records').insert({
    method: input.method, pay_date: input.pay_date, amount: input.amount,
    approval_number: input.approval_number, card_last4: card.card_last4, card_id: card.card_id, depositor_name: input.depositor_name,
    due_date: input.due_date, memo: input.memo, vendor_id: vendorId,
    ...(input.card_entry || input.vat_kind ? { card_entry: input.card_entry, vat_kind: input.vat_kind } : {}),
    created_by: editor.employeeId, created_by_name: editor.employeeName,
  }).select('id').single()
  if (error || !rec) return { error: errMsg(error?.message) }
  const { error: ae } = await admin.from('order_payment_record_orders')
    .insert(input.allocations.map(a => ({ record_id: rec.id, order_id: a.order_id, amount: a.amount })))
  if (ae) {
    await admin.from('order_payment_records').delete().eq('id', rec.id)   // 반쪽 기록 방지
    return { error: errMsg(ae.message) }
  }
  await writeLog(admin, rec.id as string, 'create', editor, summaryOf(input, input.allocations.length))
  return { ok: true, id: rec.id as string }
}

async function loadPendingRecord(admin: SupabaseClient, recordId: string): Promise<{ error: string } | { rec: { id: string; method: PayMethod; pay_date: string; amount: number } }> {
  const { data, error } = await admin.from('order_payment_records')
    .select('id, method, pay_date, amount, confirmed_at').eq('id', recordId).maybeSingle()
  if (error) return { error: errMsg(error.message) }
  if (!data) return { error: '결제 기록을 찾을 수 없습니다.' }
  if (data.confirmed_at) return { error: '결제 확인된 기록은 잠겨 있습니다. 고치려면 결제 확인 화면에서 확인 해제를 먼저 해야 합니다.' }
  // 취소 줄이 달린 기록은 고치거나 지울 수 없다 — 실제로 일어난 결제 · 취소의 이력이기 때문 (취소 줄을 잘못 남겼으면 그 줄을 먼저 삭제)
  if ((await loadCancelLines(admin, [recordId])).get(recordId)?.length) return { error: '취소 기록이 달린 결제 기록은 수정 · 삭제할 수 없습니다. 취소를 잘못 남겼으면 그 취소 줄을 먼저 삭제하세요.' }
  return { rec: data as { id: string; method: PayMethod; pay_date: string; amount: number } }
}

export async function updateRecord(admin: SupabaseClient, recordId: string, input: RecordInput, editor: Editor, reason?: Reason | null): Promise<{ error: string } | { ok: true }> {
  const cur = await loadPendingRecord(admin, recordId)
  if ('error' in cur) return cur
  if ((await loadCancelRowIds(admin, [recordId])).has(recordId)) return { error: '취소 줄은 수정할 수 없습니다. 삭제하고 다시 남기세요.' }
  const chk = await checkAllocations(admin, input, recordId)
  if ('error' in chk) return chk
  const hasKind = (await loadRecKinds(admin, [])) != null
  const card = await resolveCard(admin, input)
  const { error } = await admin.from('order_payment_records').update({
    ...(hasKind ? { card_entry: input.card_entry, vat_kind: input.vat_kind } : {}),
    ...(reason ? { reason_code: reason.code, reason_text: reason.text } : {}),   // 마지막 수정 사유 (1305)
    method: input.method, pay_date: input.pay_date, amount: input.amount,
    approval_number: input.approval_number, card_last4: card.card_last4, card_id: card.card_id, depositor_name: input.depositor_name,
    due_date: input.due_date, memo: input.memo, updated_at: new Date().toISOString(),
  }).eq('id', recordId).is('confirmed_at', null)
  if (error) return { error: errMsg(error.message) }
  await admin.from('order_payment_record_orders').delete().eq('record_id', recordId)
  const { error: ae } = await admin.from('order_payment_record_orders')
    .insert(input.allocations.map(a => ({ record_id: recordId, order_id: a.order_id, amount: a.amount })))
  if (ae) return { error: errMsg(ae.message) }
  await writeLog(admin, recordId, 'update', editor, `${summaryOf(cur.rec, 0)} → ${summaryOf(input, input.allocations.length)}`, reason)
  return { ok: true }
}

export async function deleteRecord(admin: SupabaseClient, recordId: string, editor: Editor, reason?: Reason | null): Promise<{ error: string } | { ok: true }> {
  const cur = await loadPendingRecord(admin, recordId)
  if ('error' in cur) return cur
  // 지우면 주문 연결도 사라지므로 먼저 읽어 이력에 남긴다 (1311)
  const { data: links } = await admin.from('order_payment_record_orders').select('order_id').eq('record_id', recordId)
  const orderIds = Array.from(new Set((links ?? []).map(r => r.order_id as string)))
  const cancelOf = (await loadCancelRowIds(admin, [recordId])).get(recordId) ?? null
  const { error } = await admin.from('order_payment_records').delete().eq('id', recordId).is('confirmed_at', null)
  if (error) return { error: errMsg(error.message) }
  await writeLog(admin, recordId, 'delete', editor, summaryOf(cur.rec, 0), reason, orderIds)
  // 취소 줄을 지우면 원 기록을 다시 맞춘다(2026-12-16) — 원 기록이 원본에 덮여 있는지 다시 보고 확정 · 해제
  if (cancelOf) await syncRecordsForOrders(admin, orderIds, editor, '취소 줄 삭제')
  return { ok: true }
}

// ── 조회 ────────────────────────────────────────────────────────────────
export interface PayRecordView {
  id: string
  method: PayMethod
  pay_date: string
  amount: number
  approval_number: string | null
  card_last4: string | null
  card_id?: string | null            // 등록 카드 연결(122)
  card_name?: string | null          // 그 카드의 이름(별명 또는 '지점 카드' · '개인 카드') — 번호는 싣지 않는다
  depositor_name: string | null
  due_date: string | null
  memo: string | null
  vendor_id: string | null
  created_by: string | null
  created_by_name: string | null
  created_at: string
  confirmed_by_name: string | null
  confirmed_at: string | null
  card_entry: CardEntry | null       // 1304 — 미기재 · 미적용이면 null
  vat_kind: RecVat | null
  source_kind?: string | null        // 매칭된 기록: 연결된 원본에서 읽은 구분 (주문 상세 표시용)
  cancels?: CancelLine[]             // 취소 줄 (1305) — 취소일 순
  last_release?: { text: string; by: string | null; at: string } | null   // 마지막 매칭 해제 (사유 · 사람 · 시각) — 지금 매칭 대기인 기록에만
  canceled?: number                  // 취소 줄 금액 합
  reason_text?: string | null        // 마지막 수정 사유 (1305)
  orders: { order_id: string; order_no: string | null; amount: number }[]
}
const REC_COLS = 'id, method, pay_date, amount, approval_number, card_last4, card_id, depositor_name, due_date, memo, vendor_id, created_by, created_by_name, created_at, confirmed_by_name, confirmed_at'

// 기록별 마지막 매칭 해제 이력 (사유 · 사람 · 시각)
async function loadLastReleases(admin: SupabaseClient, ids: string[]): Promise<Map<string, { text: string; by: string | null; at: string }>> {
  const out = new Map<string, { text: string; by: string | null; at: string }>()
  for (const ch of chunk(ids, 150)) {
    let res = await admin.from('order_payment_record_logs').select('record_id, detail, reason_text, employee_name, created_at').eq('action', 'release').in('record_id', ch).order('created_at', { ascending: false })
    if (res.error) res = await admin.from('order_payment_record_logs').select('record_id, detail, employee_name, created_at').eq('action', 'release').in('record_id', ch).order('created_at', { ascending: false }) as unknown as typeof res
    for (const l of res.data ?? []) {
      if (out.has(l.record_id as string)) continue
      out.set(l.record_id as string, { text: ((l as { reason_text?: string | null }).reason_text ?? (l.detail as string | null) ?? '사유 없음'), by: (l.employee_name as string | null) ?? null, at: l.created_at as string })
    }
  }
  return out
}

async function attachOrders(admin: SupabaseClient, recs: Record<string, unknown>[]): Promise<PayRecordView[]> {
  const ids = recs.map(r => r.id as string)
  const releases = await loadLastReleases(admin, recs.filter(r => !r.confirmed_at).map(r => r.id as string))
  const links: { record_id: string; order_id: string; amount: number }[] = []
  for (const ch of chunk(ids, 150)) {
    const { data } = await admin.from('order_payment_record_orders').select('record_id, order_id, amount').in('record_id', ch)
    links.push(...((data ?? []) as typeof links))
  }
  const orders = await loadOrders(admin, links.map(l => l.order_id))
  const kinds = await loadRecKinds(admin, ids)
  const by = new Map<string, PayRecordView['orders']>()
  for (const l of links) {
    const list = by.get(l.record_id) ?? []
    list.push({ order_id: l.order_id, order_no: orders.get(l.order_id)?.order_no ?? null, amount: Number(l.amount) })
    by.set(l.record_id, list)
  }
  const cardNames = await loadCardKeys(admin, recs.map(r => r.card_id as string | null))   // 등록 카드 이름(번호는 싣지 않는다)
  return recs.map(r => ({ ...(r as unknown as PayRecordView), card_name: r.card_id ? cardNames.get(r.card_id as string)?.name ?? null : null, last_release: releases.get(r.id as string) ?? null, card_entry: kinds?.get(r.id as string)?.card_entry ?? null, vat_kind: kinds?.get(r.id as string)?.vat_kind ?? null, amount: Number(r.amount), orders: (by.get(r.id as string) ?? []).sort((a, b) => (a.order_no ?? '').localeCompare(b.order_no ?? '')) }))
}

// 주문 상세용: 이 주문이 들어 있는 결제 기록 (1300 미적용이면 available=false)
export async function loadRecordsOfOrder(admin: SupabaseClient, orderId: string): Promise<{ available: boolean; kinds: boolean; cancelable?: boolean; records: PayRecordView[] }> {
  const { data: links, error } = await admin.from('order_payment_record_orders').select('record_id').eq('order_id', orderId)
  if (error) return { available: false, kinds: false, records: [] }
  const kinds = (await loadRecKinds(admin, [])) != null
  const ids = (links ?? []).map(l => l.record_id as string)
  if (!ids.length) return { available: true, kinds, records: [] }
  const { data, error: re } = await admin.from('order_payment_records').select(REC_COLS).in('id', ids).order('pay_date').order('created_at')
  if (re) return { available: false, kinds: false, records: [] }
  // 취소 줄(1305)은 원 기록 아래에 붙인다 — 목록의 한 줄로 따로 세지 않는다
  const cancelOf = await loadCancelRowIds(admin, ids)
  const records = await attachOrders(admin, ((data ?? []) as Record<string, unknown>[]).filter(r => !cancelOf.has(r.id as string)))
  const lines = await loadCancelLines(admin, records.map(r => r.id))
  const cancelable = await hasCancelCols(admin)
  const { data: rs } = cancelable ? await admin.from('order_payment_records').select('id, reason_text').in('id', records.map(r => r.id).slice(0, 150)) : { data: null }
  for (const r of records) {
    r.cancels = lines.get(r.id) ?? []
    r.canceled = r.cancels.reduce((x, c) => x + c.amount, 0)
    r.reason_text = (rs ?? []).find(x => x.id === r.id)?.reason_text as string | null ?? null
  }
  // 매칭된 기록 — 연결된 원본에서 읽은 구분 (카드 = 카드 매출, 계산서 발행 = 주문에 연결된 홈택스 계산서)
  const done = records.filter(r => r.confirmed_at && r.method !== 'transfer')
  if (kinds && done.length) {
    const ms: { record_id: string; source_id: string }[] = []
    for (const ch of chunk(done.filter(r => r.method === 'card').map(r => r.id), 150)) {
      const { data: m } = await admin.from('erp_payment_matches').select('record_id, source_id').eq('source_type', 'card').in('record_id', ch)
      ms.push(...((m ?? []) as typeof ms))
    }
    const [cardKinds, invVat] = await Promise.all([
      loadCardKinds(admin, ms.map(m => m.source_id)),
      loadInvoiceKindAmounts(admin, done.filter(r => r.method === 'invoice').flatMap(r => r.orders.map(o => o.order_id))),
    ])
    for (const r of done) {
      if (r.method === 'card') {
        const labels = new Set(ms.filter(m => m.record_id === r.id).map(m => kindLabel(cardKinds.get(m.source_id))).filter(Boolean) as string[])
        r.source_kind = labels.size ? Array.from(labels).join(', ') : null
      } else {
        const f = invoiceFitOf(r.vat_kind, r.orders.map(o => o.order_id), invVat)
        const all = invoiceFitOf(null, r.orders.map(o => o.order_id), invVat).kinds
        r.source_kind = f.kind_diff ? vatSetLabel(all) : f.kinds.size ? vatSetLabel(f.kinds) : null
      }
    }
  }
  return { available: true, kinds, cancelable, records }
}

// 같은 결제로 함께 처리할 수 있는 주문: 같은 매출처 + 청구처 가족의 미결제 direct 주문
export interface CandidateOrder { order_id: string; order_no: string | null; order_date: string; customer_name: string; unpaid: number }

export async function loadCandidateOrders(admin: SupabaseClient, orderId: string, excludeRecordId?: string | null): Promise<{ error: string } | { data: CandidateOrder[] }> {
  const base = (await loadOrders(admin, [orderId])).get(orderId)
  if (!base) return { error: '주문을 찾을 수 없습니다.' }
  const vendorId = await vendorOfOrder(admin, base)
  let rows: OrderLite[] = [base]
  if (vendorId) {
    const fam = await loadBillingFamily(admin, vendorId)
    const { data: aliases } = await admin.from('erp_vendor_aliases').select('id').eq('alias_type', 'customer').in('vendor_id', fam.members.slice(0, 150))
    const aliasIds = (aliases ?? []).map(a => a.id as string)
    const since = addDays(kstToday(), -365)
    const seen = new Map<string, OrderLite>([[base.id, base]])
    for (const ch of chunk(aliasIds, 100)) {
      const { data } = await admin.from('erp_orders').select(ORDER_COLS)
        .in('customer_alias_id', ch).is('canceled_at', null).gte('order_date', since)
        .order('order_date', { ascending: false }).limit(500)
      for (const o of (data ?? []) as OrderLite[]) seen.set(o.id, o)
    }
    rows = Array.from(seen.values())
  }
  const unpaid = await unpaidOfOrders(admin, rows.map(r => r.id), excludeRecordId)
  if ('error' in unpaid) return unpaid
  const data = rows
    .map(o => ({ order_id: o.id, order_no: o.order_no, order_date: o.order_date, customer_name: [o.bank_name, o.branch_name].filter(Boolean).join(' '), unpaid: unpaid.get(o.id)?.unpaid ?? 0 }))
    .filter(o => o.unpaid > 0 || o.order_id === orderId)
    .sort((a, b) => (a.order_id === orderId ? -1 : b.order_id === orderId ? 1 : b.order_date.localeCompare(a.order_date)))
  return { data: data.slice(0, 100) }
}

// ── 2차: 결제 확인 대기열 ─────────────────────────────────────────────────
export interface SourceCandidate {
  source_type: 'bank' | 'card'
  source_id: string
  tx_date: string
  label: string
  amount: number          // 통장 입금액 / 카드 순액(승인 − 취소)
  remaining: number       // 아직 주문에 배분되지 않은 금액
  strength: 'strong' | 'weak' | 'mismatch' | 'over'   // over = 카드 금액이 기록보다 큼(1313) — 확정하려면 남는 금액이 무엇인지 고른다
  reason: string
  excess?: number           // over: 확정하고 남는 카드 금액
  // 연결된 계산서의 합계(아직 입금이 안 붙은 금액)와 같은 입금 (2026-12-08, 1316 — 이전 주문과 합쳐 발행한 계산서를 한 번에 입금한 경우).
  // 확정 = 이 입금을 그 계산서에 붙이는 것 — 주문에는 연결 금액만 수금으로 넘어간다(lib/link-sync.ts). /api/payment-records/[id]/confirm-via-invoice
  via_invoice?: { id: string; issue_date: string; total: number; unpaid: number; link: number }
  // 일부 입금이 이미 붙은 기록의 남은 금액과 같은 입금 (2026-12-08) — 확정이 아니라 '붙이기'(/api/payment-records/[id]/attach). 다 차면 자동 확정된다
  rest?: number
  // 여러 주문 합계 입금 (2026-12-08 — 시안 docs/mockups/통장_여러주문합계입금_시안.html): 같은 매출처 대기 통장 기록 여러 건의 합계와 같은, 근거 있는 미사용 입금.
  // 조합이 하나로 정해질 때만. 함께 확정한다(/api/payment-records/confirm-multi) — 입금을 기록마다 자기 금액만큼 나눠 쓴다
  multi?: { record_ids: string[]; sum: number; items: { record_id: string; order_nos: string; amount: number; by: string | null; method: PayMethod }[]; note: string }
  fix?: string | null       // 확정이 막힌 이유와 푸는 방법(카드 금액이 다른 주문 · 이전 처리분에 이미 쓰임 등, 2026-12-08)
  // 같은 승인번호 결제 기록 묶음(2026-12-08 — 시안 docs/mockups/카드_같은승인번호_함께확정_시안.html): 카드 1건으로 주문 여러 건을 계산하고 기록을 주문마다 따로 남긴 경우.
  // 묶음은 개별 확정 대신 함께 확정한다(남는 금액은 묶음 전체에 대해 한 번만 묻는다). excess = 카드에 남은 금액 − 묶음 합계
  group?: { record_ids: string[]; sum: number; items: { record_id: string; order_nos: string; amount: number; by: string | null }[]; note: string; problem: string | null }
  hint?: string | null      // over: 남는 금액과 같은 ERP 미수 주문 단서(추천만)
  kind?: string | null      // 원본에서 읽은 구분 (카드 매출)
  kind_diff?: boolean       // 기록한 구분과 다름 — 매칭 불가
  learn?: string | null     // 통장: 확정할 때 매출처 통장 키워드로 기록할 입금자 표기(기록할 필요 없으면 없음, 2026-11-25)
  // 카드 분할 결제 묶음(2026-11-25) — 같은 카드 · ±3일 승인 여러 건의 합계 = 기록 금액. source_id 는 첫 건, amount · remaining 은 합계
  bundle?: { source_id: string; tx_date: string; approval_number: string; amount: number; void_paid?: boolean }[]
}
// 통장 후보 중 근거 없이 금액만 같은 입금(strength 'weak')은 화면에서 접어 둔다(2026-12-08 사용자 결정) — 확정 가능(ready) 판정에도 넣지 않는다
export const amountOnly = (c: { source_type: string; strength: string }) => c.source_type === 'bank' && c.strength === 'weak'
export interface QueueRow extends PayRecordView {
  vendor_name: string | null
  state: 'pending' | 'confirmed'
  candidates: SourceCandidate[]
  flag: 'ready' | 'mismatch' | 'overdue' | 'waiting' | null
  wait_days: number
  weak_more?: number                 // 금액만 같은 입금 중 목록에 싣지 않은 건수(5건 넘는 분)
  excluded_other?: { n: number; names: string[] }   // 다른 거래처 입금으로 보여 후보에서 뺀 것(거래처 연결 · 이름 · 키워드) — 건수와 그 거래처 이름
  invoice_linked: number | null      // 계산서 발행 기록: 주문에 연결된 홈택스 계산서 금액 합 (없으면 0)
  // 카드 일괄 확정 (2026-12-10 사용자 승인 — 시안 docs/mockups/매칭대기_카드_일괄확정_시안.html): 한 번 누르면 바로 확정되는 카드 기록만.
  //   bulk = 묶음 단위(같은 카드 매출에 붙는 기록들 — 같은 승인번호 묶음이면 2건 이상). bulk_skip = 대상이 아닌 이유(카드 기록만).
  bulk?: { source_id: string; record_ids: string[]; card_amount: number; tx_date: string } | null
  bulk_skip?: string | null
  partial_paid?: number              // 통장 기록: 기록의 주문에 이미 직접 붙어 있는 통장 수금(기록 연결 없음) — 일부 입금 (2026-12-08)
  matched: { source_type: string; label: string; paid_date: string; amount: number }[]
  mine: boolean
  staff_ids?: string[]; staff_names?: string[]   // 지점 담당 (vendor_staff 현재 배정) — 공통 필터 '내 담당' (2026-11-18)
  invoice_kind?: string | null       // 계산서 발행 기록: 주문에 연결된 홈택스 계산서의 과세 구분
  invoice_kind_diff?: boolean        // 기록한 과세 구분과 다름 — 매칭 불가
  // 계산서 승인번호로 찾은 홈택스 계산서 (2026-12-03) — 기록에 승인번호를 적었을 때만. found=false 면 아직 업로드 안 됨
  // over(2026-12-08, 1316 — 신규 ERP 이전 주문과 합쳐 발행한 계산서): 계산서에 남은 금액이 기록보다 큼 → [연결…] 창에서 남는 금액이 무엇인지 고른다.
  //   need = 이 기록에 아직 연결할 금액, excess = 계산서 남은 금액 − need − 같은 승인번호 다른 대기 기록 몫(sibling_need)
  invoice_by_approval?: { found: boolean; id?: string; issue_date?: string; total?: number; remaining?: number; tax_type?: string | null; counterparty?: string | null; linked_here?: number; problem?: string | null
    over?: boolean; need?: number; excess?: number; siblings?: number; sibling_need?: number; hint?: string | null } | null
}

// 원본별 배분 행 (어느 주문에 얼마, 결제 기록에 연결됐는지까지)
type MatchRow = { id: string; order_id: string; source_type: string; source_id: string; amount: number; record_id: string | null }
const MATCH_COLS = 'id, order_id, source_type, source_id, amount, record_id'
export async function matchRowsBySource(admin: SupabaseClient, ids: string[]): Promise<MatchRow[]> {
  const out: MatchRow[] = []
  for (const ch of chunk(Array.from(new Set(ids)), 150)) {
    const { data } = await admin.from('erp_payment_matches').select(MATCH_COLS).in('source_id', ch)
    for (const m of (data ?? []) as MatchRow[]) out.push({ ...m, amount: Number(m.amount ?? 0) })
  }
  return out
}
async function matchRowsByOrder(admin: SupabaseClient, orderIds: string[]): Promise<MatchRow[]> {
  const out: MatchRow[] = []
  for (const ch of chunk(Array.from(new Set(orderIds)), 150)) {
    const { data } = await admin.from('erp_payment_matches').select(MATCH_COLS).in('order_id', ch).in('source_type', ['bank', 'card'])
    for (const m of (data ?? []) as MatchRow[]) out.push({ ...m, amount: Number(m.amount ?? 0) })
  }
  return out
}
const sumBySource = (rows: MatchRow[]) => {
  const out = new Map<string, number>()
  for (const m of rows) out.set(`${m.source_type}:${m.source_id}`, (out.get(`${m.source_type}:${m.source_id}`) ?? 0) + m.amount)
  return out
}
// ── 직접 매칭(카드 내역 주문 매칭 · 입금 매칭 · 주문 쪽 수금 매칭)과 결제 기록의 동기화 (2026-11-16 사용자 승인) ──
// 규칙 ① 기록의 주문 전부가 같은 종류 원본(카드결제 = 같은 승인번호의 카드 매출, 계좌이체 · 계산서 발행 = 통장 입금)에서
//        기록의 주문별 금액대로 정확히 채워졌을 때만, 그 매칭 행에 record_id를 붙이고 기록을 확정한다(확정자 = 매칭한 사람).
//      ② 일부만 맞거나 승인번호가 다르면 손대지 않는다 — 확인 대기로 남고 결제 확인 화면이 '이 주문에 이미 N원 매칭됨'으로 보여 준다.
//      ③ 확정된 기록을 덮던 매칭이 지워지거나 바뀌어 더는 덮지 못하면 자동으로 확인 해제(남은 연결은 풀고, 매칭 행은 지우지 않는다 —
//        직접 매칭이 원천이고 기록은 거기에 연결되는 쪽이다). 사유는 이력에 남긴다.
// 호출하는 쪽은 매칭 저장 · 삭제가 끝난 뒤 영향받은 주문 id를 넘긴다. 실패해도 매칭 자체는 유효해야 하므로 오류는 삼킨다(1300 미적용 포함).
const normApproval = (s: string | null | undefined) => (s ?? '').replace(/[^0-9a-z]/gi, '').toLowerCase()
type RecCover = { id: string; method: PayMethod; approval_number: string | null; confirmed_at: string | null; orders: { order_id: string; amount: number }[] }

// 기록을 덮을 수 있는 매칭 행 고르기: 주문마다 (이미 이 기록에 연결된 금액) + (연결 안 된 행 중 정확히 맞는 1행 또는 전부의 합) = 기록 금액
function planCover(rec: RecCover, rows: MatchRow[], approvalOf: Map<string, string>, allowedSources?: Set<string>): { link: string[] } | null {
  const type = rec.method === 'card' ? 'card' : 'bank'
  const link: string[] = []
  for (const a of rec.orders) {
    const eligible = rows.filter(m => m.order_id === a.order_id && m.source_type === type
      && (m.record_id == null || m.record_id === rec.id)
      && (!allowedSources || allowedSources.has(`${m.source_type}:${m.source_id}`))
      && (type !== 'card' || !rec.approval_number || normApproval(approvalOf.get(m.source_id)) === normApproval(rec.approval_number)))
    const linked = eligible.filter(m => m.record_id === rec.id).reduce((s, m) => s + m.amount, 0)
    const need = a.amount - linked
    if (need <= 0) continue
    const free = eligible.filter(m => m.record_id == null)
    const one = free.find(m => m.amount === need)
    if (one) { link.push(one.id); continue }
    if (free.length && free.reduce((s, m) => s + m.amount, 0) === need) { link.push(...free.map(m => m.id)); continue }
    return null
  }
  return { link }
}

async function approvalNumbersOf(admin: SupabaseClient, rows: MatchRow[]): Promise<Map<string, string>> {
  const out = new Map<string, string>()
  const ids = Array.from(new Set(rows.filter(m => m.source_type === 'card').map(m => m.source_id)))
  for (const ch of chunk(ids, 150)) {
    const { data } = await admin.from('card_sales').select('id, approval_number').in('id', ch)
    for (const c of data ?? []) out.set(c.id as string, String(c.approval_number ?? ''))
  }
  return out
}

export async function syncRecordsForOrders(admin: SupabaseClient, orderIds: string[], editor: Editor, origin: string): Promise<{ confirmed: number; released: number }> {
  const out = { confirmed: 0, released: 0 }
  try {
    const ids = Array.from(new Set(orderIds.filter(Boolean)))
    if (!ids.length) return out
    const recIds = new Set<string>()
    for (const ch of chunk(ids, 150)) {
      const { data, error } = await admin.from('order_payment_record_orders').select('record_id').in('order_id', ch)
      if (error) return out   // 1300 미적용 등 — 조용히
      for (const r of data ?? []) recIds.add(r.record_id as string)
    }
    for (const id of Array.from((await loadCancelRowIds(admin, Array.from(recIds))).keys())) recIds.delete(id)   // 취소 줄은 대상이 아니다
    if (!recIds.size) return out
    const recs: RecCover[] = []
    for (const ch of chunk(Array.from(recIds), 150)) {
      const { data } = await admin.from('order_payment_records').select('id, method, approval_number, confirmed_at').in('id', ch)
      for (const r of data ?? []) recs.push({ id: r.id as string, method: r.method as PayMethod, approval_number: r.approval_number as string | null, confirmed_at: r.confirmed_at as string | null, orders: [] })
    }
    for (const ch of chunk(recs.map(r => r.id), 150)) {
      const { data } = await admin.from('order_payment_record_orders').select('record_id, order_id, amount').in('record_id', ch)
      for (const l of data ?? []) recs.find(r => r.id === l.record_id)?.orders.push({ order_id: l.order_id as string, amount: Number(l.amount ?? 0) })
    }
    // 취소한 만큼은 덮을 필요가 없다 — 주문별 금액에서 뺀다(전액 취소된 기록은 orders 가 비어 건너뛴다)
    // 2026-12-16: **2차에서 확정된 취소 줄만** 뺀다. 확정 전 취소 줄(취소 대기)은 원본을 아직 아무것도 바꾸지 않았으므로 원 기록은 그대로 덮여 있어야 한다 —
    //   전에는 대기 중인 취소 줄도 빼서, 취소를 남긴 뒤 원본 연결이 풀리면 원 기록이 '매칭 완료'로 남았다(덮는 원본 없이).
    const syncCancels = await loadCancelLines(admin, recs.map(r => r.id))
    for (const r of recs) {
      const ls = syncCancels.get(r.id)?.filter(c => c.confirmed_at); if (!ls?.length || r.method === 'transfer') continue   // 계좌이체는 빼지 않는다(환불은 별도 마이너스 매칭)
      r.orders = r.orders.map(o => ({ ...o, amount: o.amount - ls.reduce((x, c) => x + (c.orders.find(y => y.order_id === o.order_id)?.amount ?? 0), 0) })).filter(o => o.amount > 0)
    }
    const rows = await matchRowsByOrder(admin, recs.flatMap(r => r.orders.map(o => o.order_id)))
    const approvalOf = await approvalNumbersOf(admin, rows)
    const now = new Date().toISOString()
    // 1304: 구분이 다른 원본으로는 자동 확정하지 않는다(확인 대기로 남아 결제 확인 화면에 '구분 다름'으로 보인다).
    //       이미 확정된 기록은 건드리지 않는다 — 구분 때문에 자동 해제하지 않는다.
    const pendingIds = recs.filter(r => !r.confirmed_at).map(r => r.id)
    const recKinds = pendingIds.length ? await loadRecKinds(admin, pendingIds) : null
    const cardKinds = recKinds ? await loadCardKinds(admin, rows.filter(m => m.source_type === 'card').map(m => m.source_id)) : new Map<string, PayKind>()
    const invKindAmt = recKinds ? await loadInvoiceKindAmounts(admin, recs.filter(r => !r.confirmed_at && r.method === 'invoice').flatMap(r => r.orders.map(o => o.order_id))) : new Map() as InvKindAmt
    const kindBlocked = (rec: RecCover, link: string[]) => {
      const k = recKinds?.get(rec.id)
      if (rec.confirmed_at || !k || (!k.card_entry && !k.vat_kind)) return false
      if (rec.method === 'card') return rows.some(m => link.includes(m.id) && kindDiff(k, cardKinds.get(m.source_id)).length > 0)
      if (rec.method === 'invoice') return invoiceFitOf(k.vat_kind, rec.orders.map(o => o.order_id), invKindAmt).kind_diff
      return false
    }
    for (const rec of recs) {
      if (!rec.orders.length) continue
      const plan = planCover(rec, rows, approvalOf)
      if (plan && kindBlocked(rec, plan.link)) continue
      if (plan) {
        if (plan.link.length) {
          const { error } = await admin.from('erp_payment_matches').update({ record_id: rec.id }).in('id', plan.link).is('record_id', null)
          if (error) continue
          for (const m of rows) if (plan.link.includes(m.id)) m.record_id = rec.id
        }
        if (!rec.confirmed_at) {
          const { error } = await admin.from('order_payment_records')
            .update({ confirmed_by: editor.employeeId, confirmed_by_name: editor.employeeName, confirmed_at: now }).eq('id', rec.id).is('confirmed_at', null)
          if (error) continue
          out.confirmed++
          await writeLog(admin, rec.id, 'confirm', editor, `${origin}에서 직접 매칭 — 기록과 금액 · 주문이 맞아 자동 확정`)
        }
      } else if (rec.confirmed_at) {
        const { error: ue } = await admin.from('erp_payment_matches').update({ record_id: null }).eq('record_id', rec.id)
        if (ue) continue
        const { error } = await admin.from('order_payment_records')
          .update({ confirmed_by: null, confirmed_by_name: null, confirmed_at: null }).eq('id', rec.id)
        if (error) continue
        out.released++
        await writeLog(admin, rec.id, 'release', editor, `${origin}에서 매칭 변경 — 기록을 덮는 원본이 없어 자동 확인 해제`)
        { const { syncReleaseRequests } = await import('./work-request-release'); await syncReleaseRequests(admin, editor, [rec.id]) }   // 확인 해제 요청(907) 자동 처리 보고
      }
    }
  } catch { /* 동기화 실패는 매칭 저장에 영향 주지 않는다 */ }
  return out
}

const norm = (s: string | null | undefined) => (s ?? '').replace(/\s|\(주\)|주식회사|㈜/g, '').toLowerCase()
const nameHit = (a: string | null | undefined, b: string | null | undefined) => {
  const x = norm(a), y = norm(b)
  return x.length >= 2 && y.length >= 2 && (x.includes(y) || y.includes(x))
}
const dayDiff = (a: string, b: string) => Math.round((new Date(a).getTime() - new Date(b).getTime()) / 86400000)

// 합계가 target 인 기록 조합 찾기 — 조합이 정확히 하나이고 2건 이상일 때만 그 조합을 돌려준다(1건으로도 맞거나 조합이 둘 이상이면 null: 시스템이 정할 수 없다)
export function findUniqueSubset<T extends { amount: number }>(items: T[], target: number, ok: (x: T) => boolean = () => true): T[] | null {
  const list = items.filter(x => x.amount > 0 && x.amount <= target && ok(x)).sort((a, b) => b.amount - a.amount)
  const suffix = new Array(list.length + 1).fill(0)
  for (let i = list.length - 1; i >= 0; i--) suffix[i] = suffix[i + 1] + list[i].amount
  const sols: number[][] = [], pick: number[] = []
  let nodes = 0
  const dfs = (i: number, sum: number) => {
    if (sols.length >= 2 || ++nodes > 50000) return
    if (sum === target) { sols.push([...pick]); return }
    if (i >= list.length || sum + suffix[i] < target) return
    if (sum + list[i].amount <= target) { pick.push(i); dfs(i + 1, sum + list[i].amount); pick.pop() }
    dfs(i + 1, sum)
  }
  dfs(0, 0)
  if (nodes > 50000 || sols.length !== 1 || sols[0].length < 2) return null
  return sols[0].map(i => list[i])
}

// 거래처 목록(이름 · 통장 키워드 · 청구처 가족) — 통장 후보에서 "다른 거래처 입금"을 가려내는 데 쓴다 (2026-12-08)
// 이름 대조는 3글자 이상만(짧은 이름은 엉뚱한 입금까지 걸린다). 병합된 거래처는 뺀다. 114(청구처) · 423(통장 키워드) 미적용이면 그 칸 없이 읽는다.
async function loadVendorDirectory(admin: SupabaseClient): Promise<{ rootOf: Map<string, string>; nameOf: Map<string, string>; list: { id: string; root: string; name: string; nameKey: string; keywords: string[] }[] } | null> {
  type V = { id: string; name: string; status?: string | null; billing_vendor_id?: string | null; bank_keywords?: string[] | null }
  let res = await fetchAllRows<V>((f, t) => admin.from('vendors').select('id, name, status, billing_vendor_id, bank_keywords').range(f, t))
  if ('error' in res) res = await fetchAllRows<V>((f, t) => admin.from('vendors').select('id, name, status').range(f, t))
  if ('error' in res) return null
  const rootOf = new Map<string, string>(), nameOf = new Map<string, string>()
  const list: { id: string; root: string; name: string; nameKey: string; keywords: string[] }[] = []
  for (const v of res.data) {
    if (v.status === 'merged') continue
    const root = v.billing_vendor_id ?? v.id
    rootOf.set(v.id, root); nameOf.set(v.id, v.name)
    const nameKey = norm(v.name)
    const keywords = (v.bank_keywords ?? []).filter(Boolean)
    if (nameKey.length >= 3 || keywords.length) list.push({ id: v.id, root, name: v.name, nameKey: nameKey.length >= 3 ? nameKey : '', keywords })
  }
  return { rootOf, nameOf, list }
}

// ── 카드 분할 결제 묶음 후보 (2026-11-25 사용자 결정) ──
// 같은 카드로 같은 날 나눠 결제(예: 50만 원 = 10만 원 × 5)하면 승인 1건 = 기록 금액이 아니라 단건 후보가 없다.
// 기록의 카드 뒤 4자리와 같은 카드 · 결제일 ±3일 · 아직 한 푼도 배분되지 않은 승인들 중 합계가 기록 금액인 조합(2건 이상)을 찾는다.
// 승인번호를 적은 기록이면 그 승인을 반드시 포함. 무효(중복해제 · 입금완료 아님) · 이전 처리분 · 구분이 다른 승인은 뺀다.
// 조합이 하나면 강한 후보, 여럿이면(같은 금액 승인이 필요한 수보다 많음) 약한 후보 — 승인번호를 확인하고 확정하거나 "다른 입금 찾기"에서 골라 확정.
const BUNDLE_MAX_ITEMS = 16
async function buildCardBundles(admin: SupabaseClient, recs: QueueRow[], settled: Set<string>, regKeys?: Map<string, { key: string }>): Promise<Map<string, SourceCandidate>> {
  const out = new Map<string, SourceCandidate>()
  const targets = recs.filter(r => /^\d{4}$/.test(r.card_last4 ?? '') && r.amount > 0)
  if (!targets.length) return out
  const dates = targets.map(r => r.pay_date).sort()
  type C = { id: string; tx_date: string; approval_number: string; card_number: string | null; acquirer: string | null; amount: number | null; transaction_type: string; settlement_status: string | null; processing_status: string | null }
  const res = await fetchAllRows<C>((f, t) => admin.from('card_sales')
    .select('id, tx_date, approval_number, card_number, acquirer, amount, transaction_type, settlement_status, processing_status')
    .gte('tx_date', addDays(dates[0], -3)).lte('tx_date', addDays(dates[dates.length - 1], 3)).order('tx_date').range(f, t))
  if ('error' in res) return out
  const tails = new Set(targets.map(r => r.card_last4))
  const tailOf = (c: C) => String(c.card_number ?? '').replace(/\D/g, '').slice(-4)
  const cancelBy = new Map<string, number>()
  for (const c of res.data) if (c.transaction_type === 'cancel') cancelBy.set(c.approval_number, (cancelBy.get(c.approval_number) ?? 0) + Math.abs(Number(c.amount ?? 0)))
  const appr = res.data.filter(c => c.transaction_type === 'approval' && tails.has(tailOf(c)) && !isCardSaleVoided(c) && !settled.has(`card:${c.id}`))
  if (!appr.length) return out
  const used = await addSettledPartials(admin, sumBySource(await matchRowsBySource(admin, appr.map(c => c.id))))
  const kinds = await loadCardKinds(admin, appr.map(c => c.id))
  const pool = appr.map(c => ({ c, net: Math.abs(Number(c.amount ?? 0)) - (cancelBy.get(c.approval_number) ?? 0) }))
    .filter(x => x.net > 0 && !(used.get(`card:${x.c.id}`) ?? 0))

  for (const r of targets) {
    // 등록 카드를 고른 기록은 뒤 4자리만 같은 다른 카드의 승인을 묶지 않는다(원본 번호에 앞 6자리가 있을 때)
    const reg = r.card_id ? regKeys?.get(r.card_id)?.key ?? null : null
    const sameReg = (c: C) => { const k = reg ? cardNumberKey(c.card_number) : null; return !reg || !k || k === reg }
    const items = pool.filter(x => tailOf(x.c) === r.card_last4 && sameReg(x.c) && Math.abs(dayDiff(x.c.tx_date, r.pay_date)) <= 3 && x.net < r.amount && !kindDiff(r, kinds.get(x.c.id)).length)
      .sort((a, b) => Math.abs(dayDiff(a.c.tx_date, r.pay_date)) - Math.abs(dayDiff(b.c.tx_date, r.pay_date)) || a.c.tx_date.localeCompare(b.c.tx_date))
      .slice(0, BUNDLE_MAX_ITEMS)
    if (items.length < 2) continue
    const must = r.approval_number ? items.findIndex(x => x.c.approval_number === r.approval_number) : -1
    if (r.approval_number && must < 0 && pool.some(x => x.c.approval_number === r.approval_number)) continue   // 적은 승인이 다른 날 · 다른 카드면 묶지 않는다
    // 합계 = 기록 금액인 조합 찾기 (2건 이상). 해가 둘이면 멈춘다
    const sols: number[][] = []
    const pick: number[] = []
    let nodes = 0
    const dfs = (i: number, sum: number) => {
      if (sols.length >= 2 || ++nodes > 20000) return
      if (sum === r.amount) { if (pick.length >= 2 && (must < 0 || pick.includes(must))) sols.push([...pick]); return }
      if (i >= items.length || sum > r.amount) return
      pick.push(i); dfs(i + 1, sum + items[i].net); pick.pop()
      if (i !== must) dfs(i + 1, sum)
    }
    dfs(0, 0)
    if (!sols.length) continue
    const sel = sols[0].map(i => items[i]).sort((a, b) => a.c.tx_date.localeCompare(b.c.tx_date))
    const total = sel.reduce((x, y) => x + y.net, 0)
    const k = kinds.get(sel[0].c.id)
    const parts = [`카드 ${r.card_last4} 일치`, `${sel.length}건 합계 일치`]
    if (must >= 0) parts.push('적은 승인번호 포함')
    if (sols.length > 1) parts.push('같은 합계가 되는 다른 조합도 있음 — 승인번호를 확인하고 확정, 다르면 "다른 입금 찾기"에서 골라 확정')
    out.set(r.id, {
      source_type: 'card', source_id: sel[0].c.id, tx_date: sel[0].c.tx_date, label: `분할 결제 ${sel.length}건 ${sel[0].c.acquirer ?? ''}`.trim(),
      amount: total, remaining: total, strength: sols.length === 1 ? 'strong' : 'weak', reason: parts.join(' · '),
      kind: kindLabel(k), kind_diff: false,
      bundle: sel.map(x => ({ source_id: x.c.id, tx_date: x.c.tx_date, approval_number: x.c.approval_number, amount: x.net, void_paid: (x.c.settlement_status ?? '').trim() === '중복해제' })),
    })
  }
  return out
}

export async function loadConfirmQueue(admin: SupabaseClient, opts: { state: 'pending' | 'confirmed'; meId: string | null }): Promise<
  { error: string } | { rows: QueueRow[]; latest: { card: string | null; bank: string | null } }
> {
  // 건수 제한 없이 전부 읽는다(2026-11-18) — 예전의 대기 500건 · 완료 200건 제한은 그 밖의 기록이 검색 · 필터에서 빠지는 문제가 있었다.
  // 최근 것이 위로: 대기 = 결제일 최신순, 완료 = 매칭한 시각 최신순
  const recRes = await fetchAllRows<Record<string, unknown>>((f, t) => {
    const q = admin.from('order_payment_records').select(REC_COLS)
    return (opts.state === 'pending'
      ? q.is('confirmed_at', null).order('pay_date', { ascending: false }).order('created_at', { ascending: false })
      : q.not('confirmed_at', 'is', null).order('confirmed_at', { ascending: false })).range(f, t)
  })
  if ('error' in recRes) return { error: errMsg(recRes.error) }
  const data = recRes.data
  // 취소 줄(1305)은 이 목록에 넣지 않는다(취소 대기열은 lib/payment-cancel.ts). 원 기록은 취소한 만큼 뺀 금액으로 대조하고, 전액 취소된 대기 기록은 뺀다
  const cancelOf = await loadCancelRowIds(admin, ((data ?? []) as { id: string }[]).map(r => r.id))
  let recs = await attachOrders(admin, ((data ?? []) as Record<string, unknown>[]).filter(r => !cancelOf.has(r.id as string)))
  const cancelLines = await loadCancelLines(admin, recs.map(r => r.id))
  if (cancelLines.size) {
    for (const r of recs) {
      const ls = cancelLines.get(r.id); if (!ls?.length) continue
      r.canceled = ls.reduce((x, c) => x + c.amount, 0)
      // 계좌이체는 빼지 않는다 — 입금은 전액 들어왔고 환불은 별도 출금으로 따로 매칭한다(1306)
      if (opts.state === 'pending' && r.method !== 'transfer') {
        r.amount -= r.canceled
        r.orders = r.orders.map(o => ({ ...o, amount: o.amount - ls.reduce((x, c) => x + (c.orders.find(y => y.order_id === o.order_id)?.amount ?? 0), 0) })).filter(o => o.amount > 0)
      }
    }
    if (opts.state === 'pending') recs = recs.filter(r => r.amount > 0)
  }

  const [{ data: lc }, { data: lb }] = await Promise.all([
    admin.from('card_sales').select('tx_date').order('tx_date', { ascending: false }).limit(1),
    admin.from('transactions').select('tx_date').gt('amount_in', 0).order('tx_date', { ascending: false }).limit(1),
  ])
  const latest = { card: (lc?.[0]?.tx_date as string | undefined) ?? null, bank: (lb?.[0]?.tx_date as string | undefined) ?? null }

  const vendorIds = Array.from(new Set(recs.map(r => r.vendor_id).filter(Boolean))) as string[]
  const vendorName = new Map<string, string>()
  for (const ch of chunk(vendorIds, 150)) {
    const { data: vs } = await admin.from('vendors').select('id, name').in('id', ch)
    for (const v of vs ?? []) vendorName.set(v.id as string, v.name as string)
  }

  // 계산서 발행 기록 — 주문에 연결된 홈택스 계산서 금액 (연결 자체는 계산서 연결 화면이 원천)
  const invOrderIds = Array.from(new Set(recs.filter(r => r.method === 'invoice').flatMap(r => r.orders.map(o => o.order_id))))

  const invKindAmt = await loadInvoiceKindAmounts(admin, invOrderIds)
  const invShare = await loadRecordInvoiceShare(admin, invOrderIds)
  const byApproval = await loadInvoicesByApproval(admin, recs.filter(r => r.method === 'invoice' && r.approval_number), invShare)

  const staffOf = await loadVendorStaff(admin, vendorIds)
  const today = kstToday()
  const rows: QueueRow[] = recs.map(r => ({
    ...r, staff_ids: r.vendor_id ? staffOf.get(r.vendor_id)?.ids ?? [] : [], staff_names: r.vendor_id ? staffOf.get(r.vendor_id)?.names ?? [] : [], vendor_name: r.vendor_id ? vendorName.get(r.vendor_id) ?? null : null,
    state: opts.state, candidates: [], flag: null, wait_days: Math.max(0, dayDiff(today, r.pay_date)),
    // 계산서 금액 · 구분은 이 기록의 구분과 같은 계산서만 본다(2026-12-02 — 한 주문을 과세 · 면세 기록으로 나눈 경우)
    // 같은 주문 · 같은 구분 기록이 여럿이면 연결 계산서를 기록별로 나눈 몫(2026-12-03)
    invoice_linked: r.method === 'invoice' ? (invShare.get(r.id) ?? 0) : null,
    matched: [], mine: !!opts.meId && r.created_by === opts.meId,
    ...(r.method === 'invoice' && r.approval_number ? { invoice_by_approval: byApproval.get(r.id) ?? { found: false } } : {}),
    ...(r.method === 'invoice' ? (() => {
      const f = invoiceFitOf(r.vat_kind, r.orders.map(o => o.order_id), invKindAmt)
      const other = invoiceFitOf(null, r.orders.map(o => o.order_id), invKindAmt).kinds
      return { invoice_kind: f.kind_diff ? vatSetLabel(other) : f.kinds.size ? vatSetLabel(f.kinds) : null, invoice_kind_diff: f.kind_diff }
    })() : {}),
  }))

  if (opts.state === 'confirmed') {
    // 확정된 기록에 붙은 원본
    const ids = rows.map(r => r.id)
    const ms: { record_id: string; source_type: string; source_id: string; amount: number; paid_date: string }[] = []
    for (const ch of chunk(ids, 150)) {
      const { data: m, error: me } = await admin.from('erp_payment_matches').select('record_id, source_type, source_id, amount, paid_date').in('record_id', ch)
      if (me) return { error: errMsg(me.message) }
      ms.push(...((m ?? []) as typeof ms))
    }
    const label = new Map<string, string>()
    const bankIds = Array.from(new Set(ms.filter(m => m.source_type === 'bank').map(m => m.source_id)))
    const cardIds = Array.from(new Set(ms.filter(m => m.source_type === 'card').map(m => m.source_id)))
    for (const ch of chunk(bankIds, 150)) {
      const { data: t } = await admin.from('transactions').select('id, counterparty_name, description').in('id', ch)
      for (const x of t ?? []) label.set(`bank:${x.id}`, `통장 ${String(x.counterparty_name || x.description || '').slice(0, 20)}`.trim())
    }
    for (const ch of chunk(cardIds, 150)) {
      const { data: c } = await admin.from('card_sales').select('id, approval_number, card_number').in('id', ch)
      for (const x of c ?? []) label.set(`card:${x.id}`, `카드 매출 승인 ${x.approval_number ?? ''}`.trim())
    }
    const byRec = new Map<string, Map<string, QueueRow['matched'][number]>>()
    for (const m of ms) {
      const k = `${m.source_type}:${m.source_id}`
      const g = byRec.get(m.record_id) ?? new Map()
      const cur = g.get(k) ?? { source_type: m.source_type, label: label.get(k) ?? m.source_type, paid_date: m.paid_date, amount: 0 }
      cur.amount += Number(m.amount)
      g.set(k, cur); byRec.set(m.record_id, g)
    }
    for (const r of rows) r.matched = Array.from(byRec.get(r.id)?.values() ?? [])
    return { rows, latest }
  }

  // ── 후보 찾기 ──
  // 카드: 승인번호 일치(강) → 금액 다르면 불일치. 승인번호가 없으면 금액 · 날짜 ±3일 · 뒤 4자리(약)
  type Cs = { id: string; tx_date: string; approval_number: string; card_number: string | null; acquirer: string | null; amount: number | null; transaction_type: string }
  const cardRecs = rows.filter(r => r.method === 'card')
  const approvals = Array.from(new Set(cardRecs.map(r => r.approval_number).filter(Boolean))) as string[]
  const csByApproval = new Map<string, Cs[]>()
  for (const ch of chunk(approvals, 100)) {
    const { data: cs } = await admin.from('card_sales').select('id, tx_date, approval_number, card_number, acquirer, amount, transaction_type').or(NOT_VOID_OR).in('approval_number', ch)
    for (const c of (cs ?? []) as Cs[]) { const l = csByApproval.get(c.approval_number) ?? []; l.push(c); csByApproval.set(c.approval_number, l) }
  }
  // 승인번호로 못 찾은 카드 기록 → 금액으로 보조 검색
  const fallbackAmounts = Array.from(new Set(cardRecs.filter(r => !(csByApproval.get(r.approval_number ?? '') ?? []).some(c => c.transaction_type === 'approval')).map(r => r.amount)))
  const csByAmount = new Map<number, Cs[]>()
  if (fallbackAmounts.length) {
    const minDate = addDays(cardRecs.reduce((m, r) => (r.pay_date < m ? r.pay_date : m), today), -3)
    for (const ch of chunk(fallbackAmounts, 100)) {
      const { data: cs } = await admin.from('card_sales').select('id, tx_date, approval_number, card_number, acquirer, amount, transaction_type')
        .eq('transaction_type', 'approval').or(NOT_VOID_OR).in('amount', ch).gte('tx_date', minDate).limit(1000)
      for (const c of (cs ?? []) as Cs[]) { const l = csByAmount.get(Number(c.amount)) ?? []; l.push(c); csByAmount.set(Number(c.amount), l) }
    }
    // 보조 후보의 취소 행 (순액 계산)
    const extraNos = Array.from(new Set(Array.from(csByAmount.values()).flat().map(c => c.approval_number))).filter(n => !csByApproval.has(n))
    for (const ch of chunk(extraNos, 100)) {
      const { data: cs } = await admin.from('card_sales').select('id, tx_date, approval_number, card_number, acquirer, amount, transaction_type').or(NOT_VOID_OR).in('approval_number', ch)
      for (const c of (cs ?? []) as Cs[]) { const l = csByApproval.get(c.approval_number) ?? []; l.push(c); csByApproval.set(c.approval_number, l) }
    }
  }
  const cardNet = (no: string) => {
    const list = csByApproval.get(no) ?? []
    const appr = list.find(c => c.transaction_type === 'approval')
    if (!appr) return null
    const cancel = list.filter(c => c.transaction_type === 'cancel').reduce((s, c) => s + Math.abs(Number(c.amount ?? 0)), 0)
    return { appr, net: Math.abs(Number(appr.amount ?? 0)) - cancel }
  }

  // 통장: 금액 일치 + 날짜 범위(이체: 결제일 −3 ~ +14일 / 계산서: 발행일 ~ +120일)
  type Tx = { id: string; tx_date: string; counterparty_name: string | null; description: string | null; vendor_id: string | null; amount_in: number | null }
  const bankRecs = rows.filter(r => r.method !== 'card')
  const txByAmount = new Map<number, Tx[]>()
  // 나눠 받은 입금 (2026-12-02): 한 주문을 기록 여러 건(예: 면세 1,570,000 + 과세 1,300,000)으로 나눴는데 고객은 한 번(2,870,000)에 입금한 경우.
  // 같은 수단 · 같은 주문을 가진 대기 기록들의 합계와 금액이 같은 입금을 각 기록의 후보로도 띄운다(확정하면 기록 금액만큼만 쓴다)
  const groupSum = new Map<string, { sum: number; n: number }>()
  for (const r of bankRecs) {
    const mine = new Set(r.orders.map(o => o.order_id))
    const sibs = bankRecs.filter(x => x.method === r.method && x.orders.some(o => mine.has(o.order_id)))
    if (sibs.length > 1) groupSum.set(r.id, { sum: sibs.reduce((a, x) => a + x.amount, 0), n: sibs.length })
  }
  // 연결된 계산서 합계와 같은 입금 (2026-12-08, 1316): 계산서 발행 기록의 계산서가 기록보다 크면(다른 주문 · 이전 주문분과 합쳐 발행) 고객은 계산서 합계로 입금한다
  const viaInv = await loadRecordInvoiceTotals(admin, rows.filter(r => r.method === 'invoice'))
  // 일부 입금 (2026-12-08): 기록의 주문에 이미 직접 붙어 있는 통장 수금(입금대장 배분 · 계산서 입금에서 넘어온 것 · 매칭 대기의 '일부 입금으로 붙이기').
  //   주문별로 모아 결제일순 기록부터 채운다(한 주문에 대기 기록이 여러 건이면 앞 기록 몫부터). 다 차면 자동 확정되므로 여기에는 덜 찬 것만 남는다.
  const partPaid = await loadPartialPaid(admin, bankRecs)
  for (const r of bankRecs) { const p = partPaid.get(r.id) ?? 0; if (p > 0 && p < r.amount) r.partial_paid = p }
  if (bankRecs.length) {
    const minDate = addDays(bankRecs.reduce((m, r) => (r.pay_date < m ? r.pay_date : m), today), -3)
    for (const ch of chunk(Array.from(new Set([...bankRecs.map(r => r.amount), ...bankRecs.filter(r => r.partial_paid).map(r => r.amount - r.partial_paid!), ...Array.from(groupSum.values()).map(g => g.sum), ...Array.from(viaInv.values()).map(v => v.unpaid)])), 100)) {
      const res = await fetchAllRows<Tx>((f, t) => admin.from('transactions')
        .select('id, tx_date, counterparty_name, description, vendor_id, amount_in')
        .in('amount_in', ch).gte('tx_date', minDate).is('transfer_pair_id', null).order('tx_date').range(f, t))
      if ('error' in res) return { error: res.error }
      for (const t of res.data) { const l = txByAmount.get(Number(t.amount_in)) ?? []; l.push(t); txByAmount.set(Number(t.amount_in), l) }
    }
  }

  const matchRows = await matchRowsBySource(admin, [
    ...Array.from(csByApproval.values()).flat().filter(c => c.transaction_type === 'approval').map(c => c.id),
    ...Array.from(txByAmount.values()).flat().map(t => t.id),
  ])
  const alloc = await addSettledPartials(admin, sumBySource(matchRows))   // 이전 처리분 일부(1313)는 쓴 금액으로 센다
  // 계산서 합계 입금 후보에서 뺄 입금 — 이미 어떤 계산서에 붙어 있는 입금
  const invoicePaidTx = new Set<string>()
  if (viaInv.size) {
    const txIds = Array.from(new Set(Array.from(viaInv.values()).flatMap(v => (txByAmount.get(v.unpaid) ?? []).map(t => t.id))))
    for (const ch of chunk(txIds, 150)) {
      const { data } = await admin.from('tax_invoice_payments').select('transaction_id').in('transaction_id', ch)
      for (const x of data ?? []) invoicePaidTx.add(x.transaction_id as string)
    }
  }
  const settledKeys = await loadSettledKeys(admin)
  // 카드 매출 원본의 구분 (1304) — 기록한 구분과 다르면 후보에 '구분 다름'으로 보여 주고 확정은 막는다
  const cardKinds = await loadCardKinds(admin, [
    ...Array.from(csByApproval.values()).flat().filter(c => c.transaction_type === 'approval').map(c => c.id),
    ...Array.from(csByAmount.values()).flat().map(c => c.id),
  ])
  const diffNote = (r: PayRecordView, src: PayKind | undefined) =>
    kindDiff(r, src).map(k => (k === 'card_entry' ? `방식 다름(원본 ${CARD_ENTRY_LABEL[src!.card_entry!]})` : `과세 구분 다름(원본 ${REC_VAT_LABEL[src!.vat_kind!]})`))
  // 이 원본이 기록의 주문에 이미(기록 연결 없이) 배분된 금액 — 카드 내역 · 입금 매칭에서 직접 붙인 것. 확정하면 그 행에 기록을 연결한다.
  const ownOf = (r: QueueRow, key: string) => {
    const mine = new Set(r.orders.map(o => o.order_id))
    return matchRows.filter(m => `${m.source_type}:${m.source_id}` === key && m.record_id == null && mine.has(m.order_id)).reduce((s, m) => s + m.amount, 0)
  }
  const otherOrderNos = new Map<string, string>()
  {
    const ids = Array.from(new Set(matchRows.map(m => m.order_id)))
    const os = await loadOrders(admin, ids)
    for (const [id, o] of Array.from(os)) otherOrderNos.set(id, o.order_no ?? id.slice(0, 8))
  }
  const otherNote = (r: QueueRow, key: string) => {
    const mine = new Set(r.orders.map(o => o.order_id))
    const others = matchRows.filter(m => `${m.source_type}:${m.source_id}` === key && !mine.has(m.order_id))
    if (!others.length) return null
    const nos = Array.from(new Set(others.map(m => otherOrderNos.get(m.order_id) ?? ''))).filter(Boolean).slice(0, 3).join(', ')
    return `다른 주문(${nos})에 ${won(others.reduce((s, m) => s + m.amount, 0))}원 배분됨`
  }

  // 매출처 통장 키워드 (2026-11-25) — 입금자가 키워드에 걸리면 "키워드 일치"(강한 후보)
  const bankKw = await loadBankKeywords(admin, rows.filter(r => r.method !== 'card').map(r => r.vendor_id ?? '').filter(Boolean))
  // 다른 거래처 입금 판정 (2026-12-08 사용자 결정) — 금액이 같아도 ① 통장 내역에서 다른 거래처로 연결됐거나 ② 입금자 표기에 다른 거래처의 이름 · 통장 키워드가 들어 있으면
  // 후보에서 뺀다(이 기록의 매출처 쪽 근거가 하나라도 있으면 빼지 않는다). 같은 청구처 가족(114)은 다른 거래처로 보지 않는다. 뺀 건수 · 이름은 화면에 알린다.
  const otherDir = rows.some(r => r.method !== 'card' && r.vendor_id) ? await loadVendorDirectory(admin) : null
  const otherOf = (r: QueueRow, t: { vendor_id: string | null }, who: string): string | null => {
    if (!otherDir || !r.vendor_id) return null
    const myRoot = otherDir.rootOf.get(r.vendor_id) ?? r.vendor_id
    if (t.vendor_id && (otherDir.rootOf.get(t.vendor_id) ?? t.vendor_id) !== myRoot) return otherDir.nameOf.get(t.vendor_id) ?? '다른 거래처'
    const w = norm(who)
    if (w.length < 3) return null
    const mine = norm(r.vendor_name)
    for (const v of otherDir.list) {
      if (v.root === myRoot) continue
      // 이 매출처 이름 안에 들어 있는 이름(예: 은행 이름만 있는 상위 거래처)은 "다른 거래처"의 근거로 쓰지 않는다 — 입금자가 은행 이름으로만 찍힌 입금을 숨기지 않게
      if (v.nameKey && !mine.includes(v.nameKey) && w.includes(v.nameKey)) return v.name
      const kw = keywordHit(who, v.keywords)
      if (kw && !mine.includes(norm(kw))) return v.name
    }
    return null
  }
  // 여러 주문 합계 입금 (2026-12-08): 같은 매출처(청구처 가족)의 대기 통장 기록 2건 이상 — 합계와 같은, 근거 있는 미사용 입금을 찾는다
  const multiCand = new Map<string, SourceCandidate>()
  if (otherDir) {
    const byRoot = new Map<string, QueueRow[]>()
    for (const r of rows) if (r.method !== 'card' && r.vendor_id && r.amount > 0) { const k = otherDir.rootOf.get(r.vendor_id) ?? r.vendor_id; byRoot.set(k, [...(byRoot.get(k) ?? []), r]) }
    const groups = Array.from(byRoot).filter(([, l]) => l.length >= 2)
    if (groups.length) {
      const all = groups.flatMap(([, l]) => l)
      const minDate = addDays(all.reduce((m, r) => (r.pay_date < m ? r.pay_date : m), today), -3)
      const lo = Math.min(...groups.map(([, l]) => { const a = l.map(r => r.amount).sort((x, y) => x - y); return a[0] + a[1] }))
      const hi = Math.max(...groups.map(([, l]) => l.reduce((x, r) => x + r.amount, 0)))
      const res = await fetchAllRows<Tx>((f, t) => admin.from('transactions')
        .select('id, tx_date, counterparty_name, description, vendor_id, amount_in')
        .gte('amount_in', lo).lte('amount_in', hi).gte('tx_date', minDate).is('transfer_pair_id', null).order('tx_date').range(f, t))
      const txs = 'error' in res ? [] : res.data
      // 근거 있는 입금만 — 그 매출처(가족)로 연결됐거나 키워드 · 입금자 이름이 맞는 입금
      const evid: { root: string; t: Tx; who: string; why: string }[] = []
      for (const [root, list] of groups) {
        const total = list.reduce((x, r) => x + r.amount, 0)
        const kws = Array.from(new Set(list.flatMap(r => bankKw.get(r.vendor_id!) ?? [])))
        for (const t of txs) {
          const amt = Number(t.amount_in ?? 0)
          if (amt > total) continue
          const who = (t.counterparty_name || t.description || '').trim()
          const byVendor = !!t.vendor_id && (otherDir.rootOf.get(t.vendor_id) ?? t.vendor_id) === root
          const kw = byVendor ? null : keywordHit(who, kws)
          const byName = !byVendor && !kw && list.some(r => nameHit(who, r.vendor_name) || nameHit(who, r.depositor_name))
          if (byVendor || kw || byName) evid.push({ root, t, who, why: byVendor ? '거래처 일치' : kw ? `키워드 일치("${kw}")` : '입금자 비슷' })
        }
      }
      // 아직 어디에도 쓰이지 않은 입금만 — 주문 수금 · 이전 처리분 · 계산서 입금 없음
      const evIds = Array.from(new Set(evid.map(e => e.t.id)))
      const usedEv = evIds.length ? await addSettledPartials(admin, sumBySource(await matchRowsBySource(admin, evIds))) : new Map<string, number>()
      const invPaid = new Set<string>()
      for (const ch of chunk(evIds, 150)) {
        const { data } = await admin.from('tax_invoice_payments').select('transaction_id').in('transaction_id', ch)
        for (const x of data ?? []) invPaid.add(x.transaction_id as string)
      }
      const label = (r: QueueRow) => r.orders.map(o => o.order_no ?? '').filter(Boolean).join(', ') || '주문 미상'
      const inWindow = (r: QueueRow, d: string) => d >= (r.method === 'invoice' ? r.pay_date : addDays(r.pay_date, -3)) && d <= addDays(r.pay_date, r.method === 'invoice' ? 120 : 14)
      for (const [root, list] of groups) {
        // 조합은 대기 기록 12건까지(넘으면 전체 합계만 본다) — 우연히 맞는 조합을 줄인다
        const pool = list.length <= 12 ? list : null
        const total = list.reduce((x, r) => x + r.amount, 0)
        const taken = new Set<string>()   // 한 기록은 합계 후보 하나에만
        const mine = evid.filter(e => e.root === root && !(usedEv.get(`bank:${e.t.id}`) ?? 0) && !settledKeys.has(`bank:${e.t.id}`) && !invPaid.has(e.t.id))
          .sort((a, b) => a.t.tx_date.localeCompare(b.t.tx_date))
        for (const e of mine) {
          const amt = Number(e.t.amount_in ?? 0)
          const free = list.filter(r => !taken.has(r.id))
          const sub = pool ? findUniqueSubset(free, amt, r => inWindow(r, e.t.tx_date))
            : amt === total && free.length === list.length && list.every(r => inWindow(r, e.t.tx_date)) ? list : null
          if (!sub) continue
          const items = sub.slice().sort((a, b) => a.pay_date.localeCompare(b.pay_date)).map(r => ({ record_id: r.id, order_nos: label(r), amount: r.amount, by: r.created_by_name ?? null, method: r.method }))
          for (const r of sub) {
            taken.add(r.id)
            multiCand.set(r.id, {
              source_type: 'bank', source_id: e.t.id, tx_date: e.t.tx_date, label: `통장 ${e.who.slice(0, 20)}`.trim(),
              amount: amt, remaining: amt, strength: 'strong', reason: `${e.why} · 이 매출처 대기 기록 ${sub.length}건의 합계와 같은 입금`,
              multi: { record_ids: items.map(i => i.record_id), sum: amt, items,
                note: `여러 주문 합계 입금 — ${items.map(i => `${won(i.amount)}${i.record_id === r.id ? '(이 기록)' : `(${i.order_nos})`}`).join(' + ')} = ${won(amt)}원` },
            })
          }
        }
      }
    }
  }
  // 등록 카드(122)를 고른 기록 — 원본 카드번호의 앞 6 · 뒤 4와 대조한다. 대조 키는 여기서만 쓰고 화면으로 내려보내지 않는다.
  const regKeys = await loadCardKeys(admin, rows.filter(r => r.method === 'card').map(r => r.card_id))
  const cardFit = (r: QueueRow, cardNumber: string | null): 'registered' | 'tail' | 'other' | 'diff' | null => {
    const tail = String(cardNumber ?? '').replace(/\D/g, '').slice(-4)
    if (!r.card_last4 || !tail) return null
    const reg = r.card_id ? regKeys.get(r.card_id)?.key ?? null : null
    const k = reg ? cardNumberKey(cardNumber) : null
    if (reg && k) return reg === k ? 'registered' : r.card_last4 === tail ? 'other' : 'diff'
    return r.card_last4 === tail ? 'tail' : 'diff'
  }
  const cardFitText = (f: ReturnType<typeof cardFit>, cardNumber: string | null) =>
    f === 'registered' ? '등록 카드 일치' : f === 'tail' ? '카드 일치' : f === 'other' ? '뒤 4자리는 같지만 등록 카드와 다른 카드(앞자리 다름)'
      : f === 'diff' ? `카드 뒤 4자리 다름(${String(cardNumber ?? '').replace(/\D/g, '').slice(-4)})` : null
  const bundles = await buildCardBundles(admin, rows.filter(r => r.method === 'card'), settledKeys, regKeys)
  // 승인번호로 못 찾은 카드 기록 — 같은 카드 · 같은 날 · 기록보다 큰 승인 ('금액 큼', 1313)
  const overs = await buildCardOvers(admin, rows.filter(r => r.method === 'card' && !(r.approval_number && cardNet(r.approval_number))), settledKeys, regKeys)

  // 확정이 막힌 이유 (2026-12-08): 카드 금액이 다른 주문 · 이전 처리분(일부, 1313)에 이미 쓰여 남은 금액이 모자랄 때 어디에 쓰였는지와 푸는 방법
  const partialNote = new Map<string, string>()
  {
    const cardIds = Array.from(new Set(rows.filter(r => r.method === 'card' && r.approval_number).map(r => cardNet(r.approval_number!)?.appr.id).filter((x): x is string => !!x)))
    for (const ch of chunk(cardIds, 150)) {
      const { data, error } = await admin.from('payment_source_settlements').select('source_id, amount, reason_text, created_by_name, created_at')
        .eq('source_type', 'card').eq('partial', true).is('released_at', null).in('source_id', ch)
      if (error) break   // 1313 미적용
      for (const x of data ?? []) {
        const at = new Date(new Date(String(x.created_at)).getTime() + 9 * 3600000).toISOString().slice(5, 10)
        partialNote.set(x.source_id as string, `${won(Number(x.amount ?? 0))}원이 이전 처리분(일부)으로 표시돼 있습니다(${[x.created_by_name, at, x.reason_text].filter(Boolean).join(' · ')}) — 이 기록의 결제가 맞다면 입금대장 › 이전 처리분 보기에서 그 줄을 해제하면 확정할 수 있습니다`)
      }
    }
  }
  const blockNote = (r: QueueRow, cardId: string) => {
    const a = otherNote(r, `card:${cardId}`), b = partialNote.get(cardId)
    return [a ? `이 카드는 ${a}` : null, b ? `이 카드는 ${b}` : null].filter(Boolean).join(' · ') || null
  }
  // 같은 승인번호 결제 기록 묶음 (2026-12-08): 대기 중인 카드 기록 2건 이상이 같은 승인번호 → 한 후보로 묶어 함께 확정한다
  const groupCand = new Map<string, SourceCandidate>()
  {
    const byAppr = new Map<string, QueueRow[]>()
    for (const r of rows) if (r.method === 'card' && r.approval_number) byAppr.set(r.approval_number, [...(byAppr.get(r.approval_number) ?? []), r])
    for (const [no, list] of Array.from(byAppr)) {
      if (list.length < 2) continue
      const hit = cardNet(no); if (!hit) continue
      const key = `card:${hit.appr.id}`
      if (list.some(r => ownOf(r, key) > 0)) continue   // 카드 내역에서 이미 직접 붙인 주문이 섞여 있으면 종전대로 기록별로 본다
      const left = hit.net - (alloc.get(key) ?? 0)
      const sum = list.reduce((x, r) => x + r.amount, 0)
      const sk = cardKinds.get(hit.appr.id)
      const day = String(hit.appr.tx_date).slice(0, 10)
      const label = (r: QueueRow) => r.orders.map(o => o.order_no ?? '').filter(Boolean).join(', ') || '주문 미상'
      // 묶음 중 조건에 안 맞는 기록 — 결제일 · 카드 · 구분
      let problem: string | null = null
      for (const r of list) {
        const fit = cardFit(r, hit.appr.card_number)
        const dn = diffNote(r, sk)
        const why = r.pay_date !== day ? `결제일(${r.pay_date.slice(5)})이 카드 결제일(${day.slice(5)})과 다릅니다`
          : fit === 'diff' || fit === 'other' ? cardFitText(fit, hit.appr.card_number) : dn.length ? dn.join(' · ') : null
        if (why) { problem = `같은 승인번호 기록 ${list.length}건 중 ${label(r)} 기록의 ${why} — 그 기록을 고치면 함께 확정할 수 있습니다`; break }
      }
      if (!problem && sum > left) {
        problem = left === hit.net
          ? `같은 승인번호 기록 ${list.length}건 합계 ${won(sum)}원이 카드 금액 ${won(hit.net)}원보다 ${won(sum - left)}원 많습니다 — 주문 일부만 결제했다면 해당 기록의 금액을 실제 결제 금액으로 고치세요(입력자에게 요청)`
          : `같은 승인번호 기록 ${list.length}건 합계 ${won(sum)}원이 카드에 남은 금액 ${won(Math.max(0, left))}원보다 많습니다`
      }
      const strength: SourceCandidate['strength'] = problem ? 'mismatch' : sum === left ? 'strong' : 'over'
      const items = list.map(r => ({ record_id: r.id, order_nos: label(r), amount: r.amount, by: r.created_by_name ?? null }))
      for (const r of list) {
        const fit = cardFit(r, hit.appr.card_number); const fitText = cardFitText(fit, hit.appr.card_number)
        const parts = ['승인번호 일치', r.pay_date === day ? '결제일 같음' : `결제일 다름(${day.slice(5)})`]
        if (fitText) parts.push(fitText)
        const dn = diffNote(r, sk); parts.push(...dn)
        const note = `같은 승인번호 기록 ${list.length}건 — ${list.map(x => `${won(x.amount)}${x.id === r.id ? '(이 기록)' : `(${label(x)})`}`).join(' + ')} = ${won(sum)}원`
          + (strength === 'strong' ? ` · 카드${left === hit.net ? '' : '에 남은'} 금액과 같음` : strength === 'over' ? ` · 카드${left === hit.net ? '' : '에 남은 금액'} ${won(left)} − 기록 합계 = 남는 금액 ${won(left - sum)}원` : '')
        groupCand.set(r.id, {
          kind: kindLabel(sk), kind_diff: dn.length > 0,
          source_type: 'card', source_id: hit.appr.id, tx_date: hit.appr.tx_date, label: `카드 매출 ${hit.appr.acquirer ?? ''}`.trim(),
          amount: hit.net, remaining: left, strength, reason: parts.join(' · '),
          ...(strength === 'over' ? { excess: left - sum } : {}),
          fix: strength === 'mismatch' && sum > left ? blockNote(r, hit.appr.id) : null,
          group: { record_ids: list.map(x => x.id), sum, items, note, problem },
        })
      }
    }
  }

  for (const r of rows) {
    if (r.method === 'card') {
      const hit = r.approval_number ? cardNet(r.approval_number) : null
      if (groupCand.has(r.id)) {
        const g = groupCand.get(r.id)!
        r.candidates.push(g)
        // 일괄 확정: 묶음 합계 = 카드에 남은 금액이고 조건이 모두 맞을 때만(= [N건 함께 확정]이 바로 되는 묶음)
        if (g.strength === 'strong' && !g.kind_diff) r.bulk = { source_id: g.source_id, record_ids: g.group!.record_ids, card_amount: g.amount, tx_date: String(g.tx_date).slice(0, 10) }
        else r.bulk_skip = g.strength === 'over' ? `같은 승인번호 기록 합계가 카드보다 ${won(g.excess ?? 0)}원 적습니다 — 남는 금액이 무엇인지 골라야 합니다([확정…])`
          : g.group?.problem ?? '같은 승인번호 묶음의 조건이 맞지 않습니다'
      } else if (hit) {
        const key = `card:${hit.appr.id}`
        const own = ownOf(r, key)
        const remaining = hit.net - (alloc.get(key) ?? 0) + own   // 이 기록의 주문에 이미 붙은 몫은 쓸 수 있는 잔액으로 본다
        const same = hit.net === r.amount && remaining >= r.amount
        const parts = ['승인번호 일치']
        if (hit.net === r.amount) parts.push('금액 일치'); else parts.push(`금액 ${won(Math.abs(hit.net - r.amount))}원 다름`)
        const fit = cardFit(r, hit.appr.card_number); const fitText = cardFitText(fit, hit.appr.card_number)
        if (fitText) parts.push(fitText)
        if (own > 0) parts.push(own >= r.amount ? `이 주문에 이미 ${won(own)}원 매칭됨 — 확정하면 기록에 연결` : `이 주문에 이미 ${won(own)}원 매칭됨(기록과 다름)`)
        if (hit.net === r.amount && remaining < r.amount) { const n = otherNote(r, key); if (n) parts.push(n) }
        const sk = cardKinds.get(hit.appr.id); const dn = diffNote(r, sk); parts.push(...dn)
        // 카드 금액이 기록보다 큼 (2026-12-04 — 시안 docs/mockups/카드금액큼_확정_시안.html): 결제일 같은 날 · 같은 카드 · 구분 같음일 때만.
        //   남는 금액이 이미 다른 주문에 배분돼 있으면(잔액 = 기록 금액) 그대로 확정 가능, 아직 남아 있으면 '금액 큼' — 확정 창에서 남는 금액을 고른다
        const bigOk = hit.net > r.amount && own === 0 && String(hit.appr.tx_date).slice(0, 10) === r.pay_date && fit !== 'diff' && fit !== 'other' && !dn.length
        const strength: SourceCandidate['strength'] = same ? 'strong' : bigOk && remaining === r.amount ? 'weak' : bigOk && remaining > r.amount ? 'over' : 'mismatch'
        if (hit.net > r.amount && !bigOk && String(hit.appr.tx_date).slice(0, 10) !== r.pay_date) parts.push(`결제일 다름(${String(hit.appr.tx_date).slice(5, 10)})`)
        if (strength === 'weak') { const n = otherNote(r, key); parts.push(n ? `나머지는 ${n}` : '나머지는 다른 주문에 배분됨') }
        if (strength === 'over') parts.push(`확정하면 ${won(remaining - r.amount)}원이 남음 — 남는 금액이 무엇인지 고릅니다`)
        r.candidates.push({
          kind: kindLabel(sk), kind_diff: dn.length > 0,
          source_type: 'card', source_id: hit.appr.id, tx_date: hit.appr.tx_date, label: `카드 매출 ${hit.appr.acquirer ?? ''}`.trim(),
          amount: hit.net, remaining, strength, reason: parts.join(' · '),
          ...(strength === 'over' ? { excess: remaining - r.amount } : {}),
          fix: strength === 'mismatch' && remaining < r.amount ? blockNote(r, hit.appr.id) : null,
        })
        // 일괄 확정: 승인번호 일치 · 금액 = 카드 금액 · 결제일 같음 · 연결 카드 · 구분이 어긋나지 않음
        const sameDay = String(hit.appr.tx_date).slice(0, 10) === r.pay_date
        if (strength === 'strong' && !dn.length && sameDay && fit !== 'diff' && fit !== 'other') r.bulk = { source_id: hit.appr.id, record_ids: [r.id], card_amount: hit.net, tx_date: String(hit.appr.tx_date).slice(0, 10) }
        else r.bulk_skip = dn.length ? `기록한 구분이 카드 매출과 다릅니다(${dn.join(' · ')})`
          : strength === 'over' ? `카드 금액이 기록보다 ${won(remaining - r.amount)}원 많습니다 — 남는 금액이 무엇인지 골라야 합니다([확정…])`
          : strength === 'weak' ? '카드 금액이 기록보다 큽니다(나머지는 다른 주문에 배분됨) — 건별로 확인하세요'
          : strength === 'mismatch' ? (hit.net === r.amount ? '카드에 남은 금액이 모자랍니다 — 이미 다른 주문에 쓰였습니다' : `카드 금액(${won(hit.net)}원)이 기록과 다릅니다`)
          : !sameDay ? `기록의 결제일이 카드 결제일(${String(hit.appr.tx_date).slice(5, 10)})과 다릅니다`
          : (fitText ?? '기록에 연결한 카드가 결제 카드와 다릅니다')
      } else {
        r.bulk_skip = r.approval_number ? '승인번호가 같은 카드 매출이 없습니다(파일이 아직 안 올라왔거나 승인번호가 다르게 적힘)' : '승인번호 미기재'
        for (const c of csByAmount.get(r.amount) ?? []) {
          if (Math.abs(dayDiff(c.tx_date, r.pay_date)) > 3) continue
          const net = cardNet(c.approval_number)?.net ?? Math.abs(Number(c.amount ?? 0))
          const remaining = net - (alloc.get(`card:${c.id}`) ?? 0) + ownOf(r, `card:${c.id}`)
          if (net !== r.amount || remaining < r.amount) continue
          const fit = cardFit(r, c.card_number)
          if (fit === 'diff' || fit === 'other') continue          // 다른 카드의 승인은 후보로 띄우지 않는다
          if (kindDiff(r, cardKinds.get(c.id)).length) continue   // 구분을 적은 기록은 같은 종류의 원본에서만 찾는다
          r.candidates.push({
            kind: kindLabel(cardKinds.get(c.id)), kind_diff: false,
            source_type: 'card', source_id: c.id, tx_date: c.tx_date, label: `카드 매출 ${c.acquirer ?? ''}`.trim(),
            amount: net, remaining, strength: 'weak',
            reason: `승인번호 다름(원본 ${c.approval_number}) · 금액 일치${fit === 'registered' ? ' · 등록 카드 일치' : fit === 'tail' ? ' · 카드 일치' : ''}`,
          })
        }
      }
      for (const o of overs.get(r.id) ?? []) if (!r.candidates.some(c => c.source_id === o.source_id)) r.candidates.push(o)
      // 분할 결제 묶음 — 묶음에 든 승인의 단건 후보(금액 다름 · 불일치)는 뺀다
      const b = groupCand.has(r.id) ? undefined : bundles.get(r.id)
      if (b) {
        // 승인 1건이 기록과 딱 맞는 강한 후보가 있으면 묶음은 뒤에 약한 후보로만 둔다
        if (r.candidates.some(c => c.strength === 'strong')) r.candidates.push({ ...b, strength: 'weak' })
        else {
          const inB = new Set(b.bundle!.map(x => x.source_id))
          r.candidates = [b, ...r.candidates.filter(c => !inB.has(c.source_id))]
        }
      }
    } else {
      const from = r.method === 'invoice' ? r.pay_date : addDays(r.pay_date, -3)
      const to = addDays(r.pay_date, r.method === 'invoice' ? 120 : 14)
      const g = groupSum.get(r.id)
      const vi = viaInv.get(r.id)
      const restAmt = r.partial_paid ? r.amount - r.partial_paid : 0
      const pool: { t: Tx; split: boolean; via?: boolean; rest?: boolean }[] = restAmt > 0
        // 일부 입금이 붙은 기록은 남은 금액과 같은 입금만 추천한다(기록 금액 전체와 같은 입금을 붙이면 넘친다)
        ? (txByAmount.get(restAmt) ?? []).map(t => ({ t, split: false, rest: true }))
        : [
        ...(txByAmount.get(r.amount) ?? []).map(t => ({ t, split: false })),
        ...(g && g.sum !== r.amount ? (txByAmount.get(g.sum) ?? []).map(t => ({ t, split: true })) : []),
        ...(vi && vi.unpaid !== r.amount && vi.unpaid !== g?.sum ? (txByAmount.get(vi.unpaid) ?? []).map(t => ({ t, split: false, via: true })) : []),
      ]
      const otherNames: string[] = []
      for (const { t, split, via, rest } of pool) {
        if (t.tx_date < from || t.tx_date > to) continue
        const own = ownOf(r, `bank:${t.id}`)
        if (rest && own > 0) continue   // 이미 이 기록의 주문에 붙어 있는 입금
        const remaining = Number(t.amount_in ?? 0) - (alloc.get(`bank:${t.id}`) ?? 0) + own
        if (remaining < (rest ? restAmt : r.amount)) continue
        // 계산서 합계 입금: 아직 어디에도 쓰이지 않은 입금만(주문 수금 · 이전 처리분 · 다른 계산서 입금 없음)
        if (via && (remaining !== Number(t.amount_in ?? 0) || own > 0 || invoicePaidTx.has(t.id))) continue
        const who = (t.counterparty_name || t.description || '').trim()
        const byName = nameHit(who, r.depositor_name) || nameHit(who, r.vendor_name) || (!!via && nameHit(who, vi!.counterparty))
        const byVendor = !!r.vendor_id && t.vendor_id === r.vendor_id
        const kws = r.vendor_id ? bankKw.get(r.vendor_id) ?? [] : []
        const byKw = keywordHit(who, kws)
        if (!byVendor && !byName && !byKw && own === 0) {
          const other = otherOf(r, t, who)
          if (other) { otherNames.push(other); continue }
        }
        const parts = [via ? `연결된 계산서(${vi!.issue_date.slice(5)} ${won(vi!.total)}원)의 ${vi!.unpaid === vi!.total ? '합계' : '남은 금액'}와 같은 입금 — 확정하면 이 입금을 계산서에 붙이고 이 주문에는 ${won(vi!.link)}원만 수금으로 잡습니다`
          : rest ? `남은 금액 ${won(restAmt)}원과 같은 입금 — 일부 입금 ${won(r.partial_paid!)}원이 이미 붙어 있음 · 붙이면 기록이 확정됨`
          : split ? `나눠 받은 입금 — 같은 주문의 기록 ${g!.n}건 합계 ${won(g!.sum)}원과 같음 · 확정하면 이 기록 몫 ${won(r.amount)}원만 씀` : '금액 일치']
        if (own > 0) parts.push(`이 주문에 이미 ${won(own)}원 매칭됨 — 확정하면 기록에 연결`)
        if (byVendor) parts.push('거래처 일치')
        if (byKw) parts.push(`키워드 일치("${byKw}")`)
        else if (byName) parts.push('입금자 비슷')
        const dd = dayDiff(t.tx_date, r.pay_date)
        if (r.method === 'transfer') parts.push(dd === 0 ? '같은 날' : `${Math.abs(dd)}일 ${dd > 0 ? '뒤' : '앞'}`)
        r.candidates.push({
          source_type: 'bank', source_id: t.id, tx_date: t.tx_date, label: `통장 ${who.slice(0, 20)}`.trim(),
          amount: Number(t.amount_in ?? 0), remaining, strength: byVendor || byName || byKw || own > 0 ? 'strong' : 'weak', reason: parts.join(' · '),
          learn: via || rest ? null : r.vendor_id ? learnableKeyword(who, r.vendor_name, kws) : null,
          ...(rest ? { rest: restAmt } : {}),
          ...(via ? { via_invoice: { id: vi!.id, issue_date: vi!.issue_date, total: vi!.total, unpaid: vi!.unpaid, link: vi!.link } } : {}),
        })
      }
      { const m = multiCand.get(r.id); if (m && !restAmt && !r.candidates.some(c => c.source_id === m.source_id)) r.candidates.push(m) }
      if (otherNames.length) r.excluded_other = { n: otherNames.length, names: Array.from(new Set(otherNames)).slice(0, 3) }
      // 근거 있는 후보 5건 + 금액만 같은 입금 5건까지(가까운 날짜순) — 금액만 같은 입금은 화면에서 접어 둔다
      const near = (a: SourceCandidate, b: SourceCandidate) => Math.abs(dayDiff(a.tx_date, r.pay_date)) - Math.abs(dayDiff(b.tx_date, r.pay_date))
      const strongs = r.candidates.filter(c => !amountOnly(c)).sort(near), weaks = r.candidates.filter(amountOnly).sort(near)
      if (weaks.length > 5) r.weak_more = weaks.length - 5
      r.candidates = [...strongs.slice(0, 5), ...weaks.slice(0, 5)]
      if (r.invoice_kind_diff) for (const c of r.candidates) c.kind_diff = true
    }

    // 이전 처리분(1309)으로 표시한 원본은 후보에서 뺀다
    if (settledKeys.size) r.candidates = r.candidates.filter(c => !settledKeys.has(`${c.source_type}:${c.source_id}`))
    // 표시용 판정
    if (r.candidates.some(c => c.strength === 'mismatch' || c.strength === 'over' || c.kind_diff) || r.invoice_kind_diff) r.flag = 'mismatch'
    else if (r.candidates.some(c => !amountOnly(c))) r.flag = 'ready'   // 금액만 같은 입금뿐이면 확정 가능으로 세지 않는다(2026-12-08)
    else if (r.method === 'invoice') r.flag = r.due_date && r.due_date < today ? 'overdue' : 'waiting'
    else {
      // 원본이 결제일 + 기준일 이후까지 올라와 있는데도 후보가 없으면 경과
      const src = r.method === 'card' ? latest.card : latest.bank
      r.flag = src && src >= addDays(r.pay_date, PENDING_ALERT_DAYS) ? 'overdue' : 'waiting'
    }
  }
  await addOverHints(admin, rows)
  return { rows, latest }
}

// '금액 큼' 후보의 단서 (2026-12-04, 추천만) — 같은 매출처의 다른 주문(결제일 ±30일) 중 미수가 남는 금액과 같은 주문
// 계산서 발행 기록 → 그 기록의 계산서(합쳐 발행한 계산서만) (2026-12-08, 1316)
// 기록의 주문에 연결된 매출 계산서 중 ① 기록에 적은 승인번호와 같은 계산서, 없으면 ② 발행일이 같은 계산서 — 한 장으로 정해질 때만.
// 합계가 이 기록 주문에 연결된 금액(link)보다 크고, 아직 입금이 안 붙은 금액(unpaid)이 있을 때만 돌려준다.
export async function loadRecordInvoiceTotals(admin: SupabaseClient, recs: { id: string; pay_date: string; approval_number: string | null; orders: { order_id: string }[] }[]):
  Promise<Map<string, { id: string; issue_date: string; total: number; unpaid: number; link: number; counterparty: string | null }>> {
  const out = new Map<string, { id: string; issue_date: string; total: number; unpaid: number; link: number; counterparty: string | null }>()
  const orderIds = Array.from(new Set(recs.flatMap(r => r.orders.map(o => o.order_id))))
  if (!orderIds.length) return out
  const links: { order_id: string; tax_invoice_id: string; amount: number }[] = []
  for (const ch of chunk(orderIds, 150)) {
    const { data } = await admin.from('erp_order_invoices').select('order_id, tax_invoice_id, amount').in('order_id', ch)
    links.push(...((data ?? []) as typeof links).map(l => ({ ...l, amount: Number(l.amount ?? 0) })))
  }
  const invIds = Array.from(new Set(links.filter(l => l.amount > 0).map(l => l.tax_invoice_id)))
  if (!invIds.length) return out
  type V = { id: string; total_amount: number | null; issue_date: string; approval_number: string | null; counterparty_name: string | null; direction: string }
  const invs = new Map<string, V>(), paid = new Map<string, number>()
  for (const ch of chunk(invIds, 150)) {
    const [v, p] = await Promise.all([
      admin.from('tax_invoices').select('id, total_amount, issue_date, approval_number, counterparty_name, direction').in('id', ch),
      admin.from('tax_invoice_payments').select('tax_invoice_id, amount').in('tax_invoice_id', ch),
    ])
    for (const x of (v.data ?? []) as V[]) invs.set(x.id, x)
    for (const x of p.data ?? []) paid.set(x.tax_invoice_id as string, (paid.get(x.tax_invoice_id as string) ?? 0) + Number(x.amount ?? 0))
  }
  for (const r of recs) {
    const mine = new Set(r.orders.map(o => o.order_id))
    const linkOf = new Map<string, number>()
    for (const l of links) if (mine.has(l.order_id) && l.amount > 0) linkOf.set(l.tax_invoice_id, (linkOf.get(l.tax_invoice_id) ?? 0) + l.amount)
    const cands = Array.from(linkOf.keys()).map(id => invs.get(id)).filter((v): v is V => !!v && v.direction === 'sales')
    const appr = invoiceApprovalDigits(r.approval_number)
    let pick = appr.length === 24 ? cands.filter(v => invoiceApprovalDigits(v.approval_number) === appr) : []
    if (!pick.length) pick = cands.filter(v => String(v.issue_date).slice(0, 10) === r.pay_date)
    if (pick.length !== 1) continue
    const v = pick[0], total = Number(v.total_amount ?? 0), link = linkOf.get(v.id) ?? 0
    const unpaid = total - (paid.get(v.id) ?? 0)
    if (total > link && unpaid > 0) out.set(r.id, { id: v.id, issue_date: String(v.issue_date).slice(0, 10), total, unpaid, link, counterparty: v.counterparty_name })
  }
  return out
}

async function addOverHints(admin: SupabaseClient, rows: QueueRow[]) {
  const invOver = (r: QueueRow) => (r.invoice_by_approval?.over && (r.invoice_by_approval.excess ?? 0) > 0 ? r.invoice_by_approval : null)
  const targets = rows.filter(r => r.vendor_id && (r.candidates.some(c => c.strength === 'over') || invOver(r)))
  if (!targets.length) return
  const dates = targets.map(r => r.pay_date).sort()
  type O = { id: string; order_no: string | null; order_date: string; vendor_id: string | null; canceled_at: string | null }
  const orders: O[] = []
  for (const ch of chunk(Array.from(new Set(targets.map(r => r.vendor_id as string))), 100)) {
    const { data } = await admin.from('erp_orders').select('id, order_no, order_date, vendor_id, canceled_at').in('vendor_id', ch)
      .gte('order_date', addDays(dates[0], -30)).lte('order_date', addDays(dates[dates.length - 1], 30)).is('canceled_at', null).limit(1000)
    orders.push(...((data ?? []) as O[]))
  }
  const recv = orders.length ? await loadReceivableMap(admin, orders.map(o => o.id)) : new Map()
  for (const r of targets) {
    const mine = new Set(r.orders.map(o => o.order_id))
    for (const c of r.candidates) {
      if (c.strength !== 'over' || !c.excess) continue
      const same = orders.filter(o => o.vendor_id === r.vendor_id && !mine.has(o.id) && Math.abs(dayDiff(o.order_date, r.pay_date)) <= 30 && (recv?.get(o.id)?.outstanding ?? 0) === c.excess)
      c.hint = same.length
        ? `${same.slice(0, 3).map(o => o.order_no ?? '').join(', ')} 미수(${won(c.excess)}원)와 같음 — ERP에 있는 다른 주문분일 수 있습니다`
        : `ERP 안에 남는 금액(${won(c.excess)}원)과 같은 미수 주문 없음 — 신규 ERP 이전 주문분이거나 잘못 결제했을 수 있습니다`
    }
    // 계산서가 기록보다 큼(1316) — 같은 방식의 단서
    const v = invOver(r)
    if (v) {
      const ex = v.excess ?? 0
      const same = orders.filter(o => o.vendor_id === r.vendor_id && !mine.has(o.id) && Math.abs(dayDiff(o.order_date, r.pay_date)) <= 30 && (recv?.get(o.id)?.outstanding ?? 0) === ex)
      v.hint = same.length
        ? `${same.slice(0, 3).map(o => o.order_no ?? '').join(', ')} 미수(${won(ex)}원)와 같음 — ERP에 있는 다른 주문과 합쳐 발행했을 수 있습니다`
        : `이 매출처의 ERP 주문 중 미수가 ${won(ex)}원인 주문 없음 — 신규 ERP 이전 주문분과 합쳐 발행했을 수 있습니다`
    }
  }
}

// 카드 금액이 기록보다 큰 승인 (2026-12-04 — 시안 docs/mockups/카드금액큼_확정_시안.html)
// 승인번호로 못 찾은 카드 기록: 같은 카드(등록 카드면 앞 6 · 뒤 4, 아니면 뒤 4자리) · 결제일 같은 날 · 구분 같음 · 남은 잔액 > 기록 금액인 승인.
// 무효(중복해제 · 입금완료 아님) · 이전 처리분(전체) 승인은 뺀다. 확정하려면 남는 금액이 무엇인지 고른다.
async function buildCardOvers(admin: SupabaseClient, recs: QueueRow[], settled: Set<string>, regKeys?: Map<string, { key: string }>): Promise<Map<string, SourceCandidate[]>> {
  const out = new Map<string, SourceCandidate[]>()
  const targets = recs.filter(r => /^\d{4}$/.test(r.card_last4 ?? '') && r.amount > 0)
  if (!targets.length) return out
  type C = { id: string; tx_date: string; approval_number: string; card_number: string | null; acquirer: string | null; amount: number | null; transaction_type: string; settlement_status: string | null; processing_status: string | null }
  const appr: C[] = []
  for (const ch of chunk(Array.from(new Set(targets.map(r => r.pay_date))), 50)) {
    const res = await fetchAllRows<C>((f, t) => admin.from('card_sales')
      .select('id, tx_date, approval_number, card_number, acquirer, amount, transaction_type, settlement_status, processing_status')
      .eq('transaction_type', 'approval').in('tx_date', ch).order('tx_date').range(f, t))
    if ('error' in res) return out
    appr.push(...res.data)
  }
  const tails = new Set(targets.map(r => r.card_last4))
  const tailOf = (c: C) => String(c.card_number ?? '').replace(/\D/g, '').slice(-4)
  const live = appr.filter(c => tails.has(tailOf(c)) && !isCardSaleVoided(c) && !settled.has(`card:${c.id}`))
  if (!live.length) return out
  const cancelBy = new Map<string, number>()
  for (const ch of chunk(Array.from(new Set(live.map(c => c.approval_number))), 100)) {
    const { data } = await admin.from('card_sales').select('approval_number, amount').eq('transaction_type', 'cancel').in('approval_number', ch)
    for (const c of data ?? []) cancelBy.set(c.approval_number as string, (cancelBy.get(c.approval_number as string) ?? 0) + Math.abs(Number(c.amount ?? 0)))
  }
  const used = await addSettledPartials(admin, sumBySource(await matchRowsBySource(admin, live.map(c => c.id))))
  const kinds = await loadCardKinds(admin, live.map(c => c.id))
  for (const r of targets) {
    const reg = r.card_id ? regKeys?.get(r.card_id)?.key ?? null : null
    const list: SourceCandidate[] = []
    for (const c of live) {
      if (tailOf(c) !== r.card_last4 || String(c.tx_date).slice(0, 10) !== r.pay_date) continue
      const k = reg ? cardNumberKey(c.card_number) : null
      if (reg && k && k !== reg) continue
      if (kindDiff(r, kinds.get(c.id)).length) continue
      const net = Math.abs(Number(c.amount ?? 0)) - (cancelBy.get(c.approval_number) ?? 0)
      const remaining = net - (used.get(`card:${c.id}`) ?? 0)
      if (net <= r.amount || remaining <= r.amount) continue
      list.push({
        kind: kindLabel(kinds.get(c.id)), kind_diff: false,
        source_type: 'card', source_id: c.id, tx_date: c.tx_date, label: `카드 매출 ${c.acquirer ?? ''}`.trim(),
        amount: net, remaining, strength: 'over', excess: remaining - r.amount,
        reason: [r.approval_number ? `승인번호 다름(원본 ${c.approval_number})` : `승인 ${c.approval_number}`, '결제일 같음', reg && k ? '등록 카드 일치' : '카드 일치',
          `기록보다 ${won(net - r.amount)}원 많음`, `확정하면 ${won(remaining - r.amount)}원이 남음 — 남는 금액이 무엇인지 고릅니다`].join(' · '),
      })
    }
    if (list.length) out.set(r.id, list.slice(0, 3))
  }
  return out
}

// ── 2차: 확정 · 확인 해제 ─────────────────────────────────────────────────
export interface ConfirmSource { source_type: 'bank' | 'card'; source_id: string; amount: number }

// 카드 금액이 기록보다 클 때 남는 금액의 처리 (2026-12-04 사용자 결정) — 'prior' = 신규 ERP 이전 주문분(이전 처리분 일부 표시, 사유 · 메모 필수),
// 'other' = ERP에 있는 다른 주문분(카드 잔액으로 남김). 잘못 결제 의심 · 모름 · 기록 금액 오기는 확정하지 않는다(화면에서 막음).
export type ExcessChoice = { kind: 'prior'; reason: unknown; memo: string } | { kind: 'other' }

export async function confirmRecord(admin: SupabaseClient, recordId: string, rawSources: ConfirmSource[], editor: Editor, opts: { learnKeyword?: string | null; excess?: ExcessChoice | null } = {}): Promise<{ error: string } | { ok: true; inserted: number; keyword?: string | null; warning?: string | null }> {
  const r = await confirmRecordInner(admin, recordId, rawSources, editor, opts.excess ?? null)
  if ('error' in r || !opts.learnKeyword) return r
  const lk = await learnFromConfirm(admin, recordId, rawSources, opts.learnKeyword)
  // 키워드가 보류되면(429 — 사람 이름 · 겹침 · 다른 지점 이름 · 2글자) 안내를 경고 끝에 붙인다
  return { ...r, keyword: lk?.keyword ?? null, warning: [r.warning, lk?.held ? `통장 키워드 ${lk.held}` : null].filter(Boolean).join(' ') || null }
}

// 카드 일괄 확정 (2026-12-10 사용자 승인) — 매칭 대기에서 체크한 묶음들을 차례로 확정한다. 새 판정은 없다:
//   묶음 1건 = confirmRecord(승인번호 · 결제일 · 금액을 여기서 한 번 더 확인), 2건 이상 = confirmRecordGroup(같은 승인번호 묶음 — 남는 금액 없이).
//   묶음끼리는 독립(하나가 실패해도 나머지는 진행), 묶음 안은 전부 되거나 전부 안 된다. 카드 금액이 기록보다 크면 확정 함수가 막는다(남는 금액 선택 필요).
export interface BulkUnit { record_ids: string[]; source_id: string }
export async function confirmCardBulk(admin: SupabaseClient, rawUnits: unknown, editor: Editor): Promise<{ error: string } | { ok: true; results: { record_ids: string[]; ok: boolean; error?: string }[]; confirmed: string[] }> {
  const units = (Array.isArray(rawUnits) ? rawUnits : []).map(u => ({
    record_ids: Array.from(new Set((Array.isArray((u as BulkUnit)?.record_ids) ? (u as BulkUnit).record_ids : []).filter(x => typeof x === 'string' && !!x))),
    source_id: String((u as BulkUnit)?.source_id ?? ''),
  })).filter(u => u.record_ids.length && u.source_id)
  if (!units.length) return { error: '확정할 카드 결제를 고르세요.' }
  if (units.length > 40) return { error: '한 번에 40묶음까지 확정할 수 있습니다.' }
  const seen = new Set<string>()
  for (const u of units) for (const id of u.record_ids) { if (seen.has(id)) return { error: '같은 기록이 두 번 들어 있습니다. 화면을 새로 고쳐 주세요.' }; seen.add(id) }
  const results: { record_ids: string[]; ok: boolean; error?: string }[] = []
  const confirmed: string[] = []
  for (const u of units) {
    try {
      if (u.record_ids.length > 1) {
        const r = await confirmRecordGroup(admin, u.record_ids, u.source_id, editor, null)
        if ('error' in r) results.push({ record_ids: u.record_ids, ok: false, error: r.error })
        else { results.push({ record_ids: u.record_ids, ok: true }); confirmed.push(...r.confirmed) }
        continue
      }
      const id = u.record_ids[0]
      const [{ data: rec }, { data: cs }] = await Promise.all([
        admin.from('order_payment_records').select('id, method, pay_date, amount, approval_number, confirmed_at').eq('id', id).maybeSingle(),
        admin.from('card_sales').select('id, tx_date, approval_number, transaction_type').eq('id', u.source_id).maybeSingle(),
      ])
      const fail = !rec ? '결제 기록을 찾을 수 없습니다.' : rec.method !== 'card' ? '카드결제 기록이 아닙니다.' : rec.confirmed_at ? '이미 확인된 기록입니다.'
        : !cs || cs.transaction_type !== 'approval' ? '카드 매출 승인 내역을 찾을 수 없습니다.'
        : normApproval(rec.approval_number as string | null) !== normApproval(cs.approval_number as string | null) || !normApproval(rec.approval_number as string | null) ? '기록의 승인번호가 카드 매출과 다릅니다. 건별로 확인하세요.'
        : String(cs.tx_date).slice(0, 10) !== String(rec.pay_date).slice(0, 10) ? '기록의 결제일이 카드 결제일과 다릅니다. 건별로 확인하세요.' : null
      if (fail) { results.push({ record_ids: u.record_ids, ok: false, error: fail }); continue }
      // 금액은 기록의 대조 금액(취소 줄을 뺀 금액) — 확정 함수가 카드 잔액 · 주문 미수 · 구분을 다시 검사한다
      const cancels = (await loadCancelLines(admin, [id])).get(id) ?? []
      const amount = Number(rec!.amount) - cancels.reduce((x, c) => x + c.amount, 0)
      const r = await confirmRecordInner(admin, id, [{ source_type: 'card', source_id: u.source_id, amount }], editor, null, '카드 일괄 확정')
      if ('error' in r) results.push({ record_ids: u.record_ids, ok: false, error: r.error })
      else { results.push({ record_ids: u.record_ids, ok: true }); confirmed.push(id) }
    } catch (e) {
      results.push({ record_ids: u.record_ids, ok: false, error: e instanceof Error ? e.message : '확정 실패' })
    }
  }
  return { ok: true, results, confirmed }
}

// 같은 승인번호 결제 기록 함께 확정 (2026-12-08 사용자 결정 — 시안 docs/mockups/카드_같은승인번호_함께확정_시안.html)
// 카드 1건으로 주문 여러 건(+ 신규 ERP 이전 주문분)을 계산하고 결제 기록을 주문마다 따로 남긴 경우. 기록마다 따로 확정하면 첫 건에서 고른 "남는 금액"이
// 나머지 기록 몫까지 묶어 버린다 → 묶음을 한 번에 확정하고 남는 금액은 묶음 전체에 대해 한 번만 처리한다(excess: prior = 이전 처리분 일부, other = 카드 잔액).
// 전부 되거나 전부 안 된다 — 먼저 묶음 조건(같은 승인번호 · 대기 상태 · 카드 잔액)을 검사하고, 도중에 한 건이 막히면 앞서 확정한 건을 되돌린다.
export async function confirmRecordGroup(admin: SupabaseClient, rawIds: unknown, cardId: string, editor: Editor, excess: ExcessChoice | null):
  Promise<{ error: string } | { ok: true; confirmed: string[]; warning?: string | null }> {
  const ids = Array.from(new Set((Array.isArray(rawIds) ? rawIds : []).filter((x): x is string => typeof x === 'string' && !!x)))
  if (ids.length < 2) return { error: '함께 확정할 결제 기록이 2건 이상이어야 합니다.' }
  if (ids.length > 20) return { error: '한 번에 20건까지 함께 확정할 수 있습니다.' }
  if (excess?.kind === 'prior') {
    const rr = resolveReason('settle', excess.reason)
    if ('error' in rr) return rr
    if (String(excess.memo ?? '').trim().length < 2) return { error: '메모에 어느 주문분인지 적어 주세요.' }
  }
  const { data: recs, error } = await admin.from('order_payment_records').select('id, method, amount, approval_number, confirmed_at, pay_date, created_at').in('id', ids)
  if (error) return { error: errMsg(error.message) }
  if ((recs ?? []).length !== ids.length) return { error: '결제 기록 일부를 찾을 수 없습니다. 화면을 새로 고쳐 주세요.' }
  const list = (recs ?? []).slice().sort((a, b) => String(a.created_at).localeCompare(String(b.created_at)))
  if (list.some(r => r.method !== 'card')) return { error: '카드결제 기록만 함께 확정할 수 있습니다.' }
  if (list.some(r => r.confirmed_at)) return { error: '이미 확정된 기록이 들어 있습니다. 화면을 새로 고쳐 주세요.' }
  const no = String(list[0].approval_number ?? '')
  if (!no || list.some(r => String(r.approval_number ?? '') !== no)) return { error: '승인번호가 같은 기록만 함께 확정할 수 있습니다.' }
  const { data: card } = await admin.from('card_sales').select('id, amount, approval_number, transaction_type').eq('id', cardId).maybeSingle()
  if (!card || card.transaction_type !== 'approval' || String(card.approval_number) !== no) return { error: '이 기록들의 승인번호와 같은 카드 매출 승인 내역이 아닙니다.' }
  // 기록별 대조 금액(취소 줄 뺌) · 카드 잔액 미리 검사
  const cancels = await loadCancelLines(admin, ids)
  const amountOf = (id: string, amt: unknown) => Number(amt) - (cancels.get(id) ?? []).reduce((x, c) => x + c.amount, 0)
  const sum = list.reduce((x, r) => x + amountOf(r.id as string, r.amount), 0)
  const { data: cc } = await admin.from('card_sales').select('amount').eq('transaction_type', 'cancel').eq('approval_number', no)
  const net = Math.abs(Number(card.amount ?? 0)) - (cc ?? []).reduce((x, y) => x + Math.abs(Number(y.amount ?? 0)), 0)
  const used = (await addSettledPartials(admin, sumBySource(await matchRowsBySource(admin, [cardId])))).get(`card:${cardId}`) ?? 0
  const left = net - used
  if (sum > left) return { error: `기록 ${list.length}건 합계(${won(sum)}원)가 카드에 남은 금액(${won(Math.max(0, left))}원)보다 많습니다. 주문 일부만 결제했다면 해당 기록의 금액을 실제 결제 금액으로 고치세요.` }
  if (left > sum && !excess) return { error: `카드 금액이 기록 합계보다 ${won(left - sum)}원 많습니다. 남는 금액이 무엇인지 고르세요(잘못 결제가 의심되면 확정하지 마세요).` }

  const done: string[] = []
  let warning: string | null = null
  for (let i = 0; i < list.length; i++) {
    const r = list[i], last = i === list.length - 1
    // 마지막 기록에서만 실제 남는 금액을 처리한다 — 그 앞 기록들은 남는 금액을 카드 잔액으로 둔다
    const res = await confirmRecordInner(admin, r.id as string, [{ source_type: 'card', source_id: cardId, amount: amountOf(r.id as string, r.amount) }], editor,
      last ? excess : { kind: 'other' }, `같은 승인번호 ${list.length}건 함께 확정`)
    if ('error' in res) {
      await rollbackConfirmed(admin, done, editor)
      return { error: `함께 확정하지 못했습니다 — ${res.error}${done.length ? ' (앞서 확정한 기록은 되돌렸습니다)' : ''}` }
    }
    done.push(r.id as string)
    if (res.warning) warning = res.warning
  }
  return { ok: true, confirmed: done, warning }
}

// 함께 확정 도중 한 건이 막혔을 때 — 앞서 확정한 기록의 매칭을 지우고 대기로 돌린다
async function rollbackConfirmed(admin: SupabaseClient, ids: string[], editor: Editor) {
  for (const id of ids) {
    const { data: gone } = await admin.from('erp_payment_matches').select('id, order_id, source_type, source_id, amount, paid_date, record_id').eq('record_id', id)
    await admin.from('erp_payment_matches').delete().eq('record_id', id)
    await logUnmatch(admin, gone ?? [], '결제 확인 — 함께 확정 실패로 되돌림', { code: 'etc', text: '기타: 함께 확정 중 다른 기록이 막혀 자동으로 되돌림' }, editor)
    await admin.from('order_payment_records').update({ confirmed_by: null, confirmed_by_name: null, confirmed_at: null }).eq('id', id)
    await writeLog(admin, id, 'release', editor, '함께 확정 실패로 되돌림(자동)')
  }
}

// 여러 주문 합계 입금 함께 확정 (2026-12-08 사용자 결정 — 시안 docs/mockups/통장_여러주문합계입금_시안.html)
// 한 매출처가 주문 여러 건의 대금을 한 번에 입금한 경우: 통장 기록(계좌이체 · 계산서 발행) 여러 건을 입금 한 건에 함께 확정한다 — 기록마다 자기 금액만큼 그 입금에서 쓴다.
// 기록 합계 = 입금에 남은 금액일 때만(남는 금액 없음). 전부 되거나 전부 안 된다.
// 기록의 주문에 이미 직접 붙어 있는 통장 수금(기록 연결 없음) — 기록별 금액. 주문별 합계를 결제일 · 입력순 기록부터 채운다.
async function loadPartialPaid(admin: SupabaseClient, recs: { id: string; pay_date: string; created_at: string; orders: { order_id: string; amount: number }[] }[]): Promise<Map<string, number>> {
  const out = new Map<string, number>()
  const orderIds = Array.from(new Set(recs.flatMap(r => r.orders.map(o => o.order_id))))
  if (!orderIds.length) return out
  const free = new Map<string, number>()
  for (const ch of chunk(orderIds, 150)) {
    const { data } = await admin.from('erp_payment_matches').select('order_id, amount').in('order_id', ch).eq('source_type', 'bank').is('record_id', null)
    for (const m of data ?? []) free.set(m.order_id as string, (free.get(m.order_id as string) ?? 0) + Number(m.amount ?? 0))
  }
  if (!free.size) return out
  for (const r of recs.slice().sort((a, b) => a.pay_date.localeCompare(b.pay_date) || String(a.created_at).localeCompare(String(b.created_at)))) {
    let got = 0
    for (const o of r.orders) {
      const use = Math.max(0, Math.min(o.amount, free.get(o.order_id) ?? 0))
      if (use > 0) { free.set(o.order_id, (free.get(o.order_id) ?? 0) - use); got += use }
    }
    if (got > 0) out.set(r.id, got)
  }
  return out
}

// 일부 입금으로 붙이기 (2026-12-08 사용자 승인) — 계산서 발행금액 · 이체 금액의 일부만 먼저 들어온 경우.
//   통장 입금을 기록의 주문에 "직접 수금"으로 붙인다(기록 연결 없음 = 입금대장 배분과 같은 행). 기록은 대기에 남고,
//   붙인 합계가 기록 금액과 같아지면 syncRecordsForOrders 가 기록을 자동 확정한다(호출하는 쪽에서 부른다).
//   붙이는 금액 = min(입금에 남은 금액, 기록의 남은 금액). 주문이 여러 건이면 기록의 주문 순서대로 채운다.
export async function attachRecordDeposit(admin: SupabaseClient, recordId: string, txId: string, editor: Editor): Promise<{ error: string } | { ok: true; attached: number; rest: number; order_ids: string[] }> {
  const { data: rec, error } = await admin.from('order_payment_records').select('id, method, pay_date, amount, created_at, confirmed_at').eq('id', recordId).maybeSingle()
  if (error) return { error: errMsg(error.message) }
  if (!rec) return { error: '결제 기록을 찾을 수 없습니다.' }
  if (rec.method === 'card') return { error: '카드결제 기록에는 통장 입금을 붙일 수 없습니다.' }
  if (rec.confirmed_at) return { error: '이미 확인된 기록입니다.' }
  if ((await loadCancelRowIds(admin, [recordId])).has(recordId)) return { error: '취소 줄입니다.' }
  const myCancels = rec.method === 'transfer' ? [] : (await loadCancelLines(admin, [recordId])).get(recordId) ?? []
  const { data: links, error: le } = await admin.from('order_payment_record_orders').select('order_id, amount').eq('record_id', recordId)
  if (le) return { error: errMsg(le.message) }
  const allocs = ((links ?? []) as { order_id: string; amount: number }[])
    .map(l => ({ order_id: l.order_id, amount: Number(l.amount) - myCancels.reduce((x, c) => x + (c.orders.find(y => y.order_id === l.order_id)?.amount ?? 0), 0) }))
    .filter(a => a.amount > 0)
  if (!allocs.length) return { error: '기록에 주문이 없습니다.' }
  // 주문에 이미 직접 붙어 있는 통장 수금만큼은 채워진 것으로 본다
  const free = new Map<string, number>()
  { const { data } = await admin.from('erp_payment_matches').select('order_id, amount').in('order_id', allocs.map(a => a.order_id)).eq('source_type', 'bank').is('record_id', null)
    for (const m of data ?? []) free.set(m.order_id as string, (free.get(m.order_id as string) ?? 0) + Number(m.amount ?? 0)) }
  const need = allocs.map(a => ({ order_id: a.order_id, amount: Math.max(0, a.amount - Math.max(0, free.get(a.order_id) ?? 0)) })).filter(a => a.amount > 0)
  const needSum = need.reduce((x, a) => x + a.amount, 0)
  if (needSum <= 0) return { error: '이 기록의 주문에는 이미 기록 금액만큼 입금이 붙어 있습니다. 화면을 새로 고쳐 주세요.' }
  const { data: tx } = await admin.from('transactions').select('id, tx_date, amount_in').eq('id', txId).maybeSingle()
  if (!tx) return { error: '통장 입금 내역을 찾을 수 없습니다.' }
  if ((await loadSettledKeys(admin)).has(`bank:${txId}`)) return { error: '이전 처리분으로 표시된 입금입니다.' }
  const used = (await addSettledPartials(admin, sumBySource(await matchRowsBySource(admin, [txId])))).get(`bank:${txId}`) ?? 0
  const left = Number(tx.amount_in ?? 0) - used
  if (left <= 0) return { error: '이미 다른 주문에 모두 배분된 입금입니다.' }
  const orders = await loadOrders(admin, need.map(a => a.order_id))
  const recv = await loadReceivableMap(admin, need.map(a => a.order_id))
  if (!recv) return { error: '미수 계산 뷰(v_erp_order_receivable)를 읽지 못했습니다.' }
  let room = Math.min(left, needSum)
  const rows: Record<string, unknown>[] = []
  for (const a of need) {
    if (room <= 0) break
    const o = orders.get(a.order_id)
    if (!o || o.canceled_at) return { error: `취소되었거나 없는 주문(${o?.order_no ?? ''})이 들어 있습니다. 입력자에게 기록 수정을 요청하세요.` }
    const use = Math.min(room, a.amount)
    const out = recv.get(a.order_id)?.outstanding ?? 0
    if (use > out) return { error: `주문 ${o.order_no ?? ''}의 미수(${won(out)}원)가 붙일 금액(${won(use)}원)보다 적습니다. ${await overHint(admin, a.order_id)}` }
    rows.push({ order_id: a.order_id, source_type: 'bank', source_id: txId, amount: use, paid_date: String(tx.tx_date).slice(0, 10), matched_by: 'manual',
      memo: ['결제 확인 — 일부 입금', editor.employeeName].filter(Boolean).join(' · ') })
    room -= use
  }
  const attached = rows.reduce((x, r) => x + Number(r.amount), 0)
  const { error: ie } = await insertMatches(admin, rows, '결제 확인 — 일부 입금', editor)
  if (ie) return { error: errMsg(ie.message) }
  await writeLog(admin, recordId, 'update', editor, `일부 입금 붙임 — 통장 ${String(tx.tx_date).slice(0, 10)} ${won(attached)}원 · 남은 ${won(needSum - attached)}원`).catch(() => null)
  return { ok: true, attached, rest: needSum - attached, order_ids: rows.map(r => r.order_id as string) }
}

// 2026-12-08 확장(사용자 요청 — 100,000원 주문 3건을 150,000원 입금 2건으로): 입금도 여러 건을 받는다.
//   기록 1건 ↔ 입금 여러 건(나눠 입금) · 기록 여러 건 ↔ 입금 1건(합쳐 입금) · 기록 여러 건 ↔ 입금 여러 건.
//   기록은 결제일 · 입력순, 입금은 입금일순으로 앞에서부터 채운다. 입금 합계가 모자라면 막는다.
//   입금 합계가 더 크면 allowLeft 일 때만 — 남는 금액은 마지막 입금에 남아 입금대장에 계속 보인다. 한 푼도 쓰이지 않는 입금이 있으면 막는다.
export async function confirmRecordBankGroup(admin: SupabaseClient, rawIds: unknown, rawTx: string | string[], editor: Editor, opts: { allowLeft?: boolean } = {}): Promise<{ error: string } | { ok: true; confirmed: string[]; left: number }> {
  const ids = Array.from(new Set((Array.isArray(rawIds) ? rawIds : []).filter((x): x is string => typeof x === 'string' && !!x)))
  const txIds = Array.from(new Set((Array.isArray(rawTx) ? rawTx : [rawTx]).filter((x): x is string => typeof x === 'string' && !!x)))
  if (!ids.length || !txIds.length) return { error: '함께 확정할 결제 기록과 통장 입금을 고르세요.' }
  if (ids.length + txIds.length < 3) return { error: '기록이나 입금 중 한쪽은 2건 이상이어야 합니다. 1건씩이면 [확정]을 쓰세요.' }
  if (ids.length > 20 || txIds.length > 20) return { error: '한 번에 기록 20건 · 입금 20건까지 함께 확정할 수 있습니다.' }
  const { data: recs, error } = await admin.from('order_payment_records').select('id, method, amount, confirmed_at, pay_date, created_at').in('id', ids)
  if (error) return { error: errMsg(error.message) }
  if ((recs ?? []).length !== ids.length) return { error: '결제 기록 일부를 찾을 수 없습니다. 화면을 새로 고쳐 주세요.' }
  const list = (recs ?? []).slice().sort((a, b) => String(a.pay_date).localeCompare(String(b.pay_date)) || String(a.created_at).localeCompare(String(b.created_at)))
  if (list.some(r => r.method === 'card')) return { error: '카드결제 기록은 통장 입금과 함께 확정할 수 없습니다.' }
  if (list.some(r => r.confirmed_at)) return { error: '이미 확정된 기록이 들어 있습니다. 화면을 새로 고쳐 주세요.' }
  const { data: txs } = await admin.from('transactions').select('id, tx_date, amount_in').in('id', txIds)
  if ((txs ?? []).length !== txIds.length) return { error: '통장 입금 내역 일부를 찾을 수 없습니다.' }
  // 기록별 대조 금액 — 계좌이체는 취소 줄을 빼지 않는다(환불은 별도 마이너스 매칭, 1306), 계산서 발행은 뺀다
  const cancels = await loadCancelLines(admin, ids)
  const amountOf = (r: { id: unknown; method: unknown; amount: unknown }) => Number(r.amount) - (r.method === 'transfer' ? 0 : (cancels.get(r.id as string) ?? []).reduce((x, c) => x + c.amount, 0))
  const sum = list.reduce((x, r) => x + amountOf(r), 0)
  if (list.some(r => amountOf(r) <= 0)) return { error: '전액 취소된 기록이 들어 있습니다. 빼고 다시 고르세요.' }
  const usedMap = await addSettledPartials(admin, sumBySource(await matchRowsBySource(admin, txIds)))
  const full = await loadSettledKeys(admin)
  const pool = (txs ?? []).slice().sort((a, b) => String(a.tx_date).localeCompare(String(b.tx_date)) || String(a.id).localeCompare(String(b.id)))
    .map(t => ({ id: t.id as string, left: full.has(`bank:${t.id}`) ? 0 : Number(t.amount_in ?? 0) - (usedMap.get(`bank:${t.id}`) ?? 0) }))
  const total = pool.reduce((x, t) => x + Math.max(0, t.left), 0)
  if (total < sum) return { error: `입금에 남은 금액 합계(${won(total)}원)가 기록 ${list.length}건 합계(${won(sum)}원)보다 ${won(sum - total)}원 모자랍니다. 입금을 더 고르거나 기록을 빼세요.` }
  if (total > sum && !opts.allowLeft) return { error: `입금에 남은 금액 합계(${won(total)}원)가 기록 합계(${won(sum)}원)보다 ${won(total - sum)}원 많습니다. 화면을 새로 고친 뒤 다시 확인하세요.` }
  // 물 붓듯 배분 — 기록마다 어느 입금에서 얼마를 쓰는지
  const plan: { rec: (typeof list)[number]; sources: ConfirmSource[] }[] = []
  let ti = 0
  for (const r of list) {
    let need = amountOf(r)
    const sources: ConfirmSource[] = []
    while (need > 0 && ti < pool.length) {
      if (pool[ti].left <= 0) { ti++; continue }
      const use = Math.min(need, pool[ti].left)
      sources.push({ source_type: 'bank', source_id: pool[ti].id, amount: use })
      pool[ti].left -= use; need -= use
    }
    if (need > 0) return { error: '입금 금액이 모자랍니다. 화면을 새로 고친 뒤 다시 확인하세요.' }
    plan.push({ rec: r, sources })
  }
  const usedTx = new Set(plan.flatMap(p => p.sources.map(x => x.source_id)))
  if (usedTx.size !== txIds.length) return { error: '고른 입금 중 쓰이지 않는 입금이 있습니다(기록 합계를 앞의 입금으로 다 채움). 그 입금을 빼고 다시 확정하세요.' }
  const note = `함께 확정 — 기록 ${list.length}건 · 입금 ${txIds.length}건`
  const done: string[] = []
  for (const p of plan) {
    const res = await confirmRecordInner(admin, p.rec.id as string, p.sources, editor, null, note)
    if ('error' in res) {
      await rollbackConfirmed(admin, done, editor)
      return { error: `함께 확정하지 못했습니다 — ${res.error}${done.length ? ' (앞서 확정한 기록은 되돌렸습니다)' : ''}` }
    }
    done.push(p.rec.id as string)
  }
  return { ok: true, confirmed: done, left: total - sum }
}

// 통장 확정 뒤 키워드 기록(2026-11-25) — 기록의 매출처에 입금자 표기를 통장 키워드로 남기고, 거래처가 비어 있는 입금에 매출처를 붙인다.
// 실패해도 확정은 그대로다. 돌려주는 값 = 새로 기록한 키워드(없으면 null)
async function learnFromConfirm(admin: SupabaseClient, recordId: string, sources: ConfirmSource[], text: string): Promise<{ keyword: string | null; held: string | null } | null> {
  try {
    const { data: rec } = await admin.from('order_payment_records').select('vendor_id').eq('id', recordId).maybeSingle()
    const vendorId = (rec?.vendor_id as string | null) ?? null
    const bankIds = sources.filter(s => s?.source_type === 'bank' && s.source_id).map(s => s.source_id)
    if (!vendorId || !bankIds.length) return null
    const { data: filled } = await admin.from('transactions').update({ vendor_id: vendorId }).in('id', bankIds).is('vendor_id', null).select('id')
    // 이미 계정이 확정된 입금이면 분개 줄의 거래처도 맞춘다(2026-12-08 분개 점검). 미확정이면 아무 일도 없다
    for (const t of filled ?? []) await syncTransactionJournal(admin, t.id as string).catch(() => null)
    const r = await addBankKeyword(admin, vendorId, text, { transaction_id: bankIds[0] ?? null, origin: '결제 확인' })
    return { keyword: r.keyword, held: r.held ?? null }
  } catch { return null }
}

async function confirmRecordInner(admin: SupabaseClient, recordId: string, rawSources: ConfirmSource[], editor: Editor, excess: ExcessChoice | null, logNote?: string | null): Promise<{ error: string } | { ok: true; inserted: number; warning?: string | null }> {
  // 남는 금액 처리를 고른 경우 — 사유 · 메모를 먼저 검사한다(확정 뒤에 막히지 않게)
  let priorReason: { code: string; text: string } | null = null
  if (excess?.kind === 'prior') {
    const rr = resolveReason('settle', excess.reason)
    if ('error' in rr) return rr
    if (String(excess.memo ?? '').trim().length < 2) return { error: '메모에 어느 주문분인지 적어 주세요.' }
    priorReason = rr
  }
  const { data: rec, error } = await admin.from('order_payment_records')
    .select('id, method, pay_date, amount, vendor_id, created_by, confirmed_at').eq('id', recordId).maybeSingle()
  if (error) return { error: errMsg(error.message) }
  if (!rec) return { error: '결제 기록을 찾을 수 없습니다.' }
  if (rec.confirmed_at) return { error: '이미 확인된 기록입니다.' }
  if ((await loadCancelRowIds(admin, [recordId])).has(recordId)) return { error: '취소 줄입니다. 매칭 대기 위의 "취소 대기"에서 취소 확정을 하세요.' }
  // 계좌이체는 취소 줄을 대조 금액에서 빼지 않는다 — 입금은 전액 들어왔고 환불은 별도 출금으로 매칭한다(1306)
  const myCancels = rec.method === 'transfer' ? [] : (await loadCancelLines(admin, [recordId])).get(recordId) ?? []
  if (!SELF_CONFIRM_ALLOWED && rec.created_by && rec.created_by === editor.employeeId) return { error: '입력한 본인은 확정할 수 없습니다. 다른 직원에게 요청하세요.' }
  const { count } = await admin.from('erp_payment_matches').select('id', { count: 'exact', head: true }).eq('record_id', recordId)
  if ((count ?? 0) > 0) return { error: '이 기록에 이미 수금 매칭이 붙어 있습니다. 확인 해제 후 다시 시도하세요.' }

  const merged = new Map<string, ConfirmSource>()
  for (const s of rawSources ?? []) {
    if ((s?.source_type !== 'bank' && s?.source_type !== 'card') || !s.source_id) continue
    const amt = toInt(s.amount); if (!Number.isFinite(amt) || amt <= 0) continue
    const k = `${s.source_type}:${s.source_id}`
    merged.set(k, { source_type: s.source_type, source_id: s.source_id, amount: (merged.get(k)?.amount ?? 0) + amt })
  }
  const sources = Array.from(merged.values())
  if (!sources.length) return { error: '대조할 입금 · 카드 매출을 고르세요.' }
  const total = sources.reduce((s, x) => s + x.amount, 0)
  const amount = Number(rec.amount) - myCancels.reduce((x, c) => x + c.amount, 0)   // 취소한 만큼은 대조 대상이 아니다
  if (amount <= 0) return { error: '전액 취소된 기록입니다. 매칭할 금액이 없습니다.' }
  if (total !== amount) return { error: `고른 원본 합계(${won(total)}원)가 기록 금액(${won(amount)}원)과 다릅니다. 금액이 다르면 입력자에게 기록 수정을 요청하세요.` }

  // 기록의 주문별 금액
  const { data: links, error: le } = await admin.from('order_payment_record_orders').select('order_id, amount').eq('record_id', recordId)
  if (le) return { error: errMsg(le.message) }
  const allocs = ((links ?? []) as { order_id: string; amount: number }[])
    .map(l => ({ order_id: l.order_id, amount: Number(l.amount) - myCancels.reduce((x, c) => x + (c.orders.find(y => y.order_id === l.order_id)?.amount ?? 0), 0) }))
    .filter(a => a.amount > 0)
  if (!allocs.length) return { error: '기록에 주문이 없습니다.' }

  // 방식 · 과세 구분 (1304, 2026-11-18 사용자 결정): 기록과 원본의 구분이 다르면 매칭하지 않는다 (미기재 기록 · 구분 모르는 원본은 통과)
  const myKind = (await loadRecKinds(admin, [recordId]))?.get(recordId)
  if (myKind && (myKind.card_entry || myKind.vat_kind)) {
    if (rec.method === 'card') {
      const ck = await loadCardKinds(admin, sources.filter(s => s.source_type === 'card').map(s => s.source_id))
      for (const s of sources) {
        const sk = ck.get(s.source_id)
        if (kindDiff(myKind, sk).length) return { error: kindBlockMsg(myKind, '고른 카드 매출', sk!) }
      }
    } else if (rec.method === 'invoice' && myKind.vat_kind) {
      // 같은 구분 계산서가 없고 다른 구분만 있을 때만 막는다(2026-12-02 — 한 주문을 과세 · 면세 기록으로 나눈 경우 허용)
      const f = invoiceFitOf(myKind.vat_kind, allocs.map(a => a.order_id), await loadInvoiceKindAmounts(admin, allocs.map(a => a.order_id)))
      if (f.kind_diff) return { error: kindBlockMsg(myKind, '주문에 연결된 홈택스 계산서', { vat_kind: myKind.vat_kind === 'taxable' ? 'exempt' : 'taxable' }) }
    }
  }

  // 이 원본이 기록의 주문에 이미 직접 매칭돼 있으면(카드 내역 · 입금 매칭) 새 매칭을 만들지 않고 그 행에 기록을 연결한다 — 미수가 두 번 깎이지 않는다
  const srcRows = await matchRowsBySource(admin, sources.map(s => s.source_id))
  const adopt = planCover(
    { id: recordId, method: rec.method as PayMethod, approval_number: null, confirmed_at: null, orders: allocs },
    srcRows, new Map(), new Set(sources.map(s => `${s.source_type}:${s.source_id}`)))
  if (adopt && adopt.link.length) {
    const { error: ae } = await admin.from('erp_payment_matches').update({ record_id: recordId }).in('id', adopt.link).is('record_id', null)
    if (ae) return { error: errMsg(ae.message) }
    const { error: ue } = await admin.from('order_payment_records').update({
      confirmed_by: editor.employeeId, confirmed_by_name: editor.employeeName, confirmed_at: new Date().toISOString(),
    }).eq('id', recordId)
    if (ue) {
      await admin.from('erp_payment_matches').update({ record_id: null }).in('id', adopt.link)
      return { error: errMsg(ue.message) }
    }
    await writeLog(admin, recordId, 'confirm', editor, `기존 직접 매칭에 연결 — ${sources.map(s => `${s.source_type === 'bank' ? '통장' : '카드 매출'} ${won(s.amount)}원`).join(', ')}`)
    return { ok: true, inserted: 0 }
  }
  const ownTotal = srcRows.filter(m => m.record_id == null && allocs.some(a => a.order_id === m.order_id)).reduce((s, m) => s + m.amount, 0)
  if (ownTotal > 0) {
    return { error: `이 원본은 기록의 주문에 이미 ${won(ownTotal)}원 매칭돼 있는데 기록 금액과 달라 연결할 수 없습니다. 카드 내역 · 입금 매칭에서 매칭을 기록대로 맞추거나, 입력자에게 기록 수정을 요청하세요.` }
  }

  // 원본 잔액 · 결제일
  const alloc = await addSettledPartials(admin, sumBySource(srcRows))
  const paidDate = new Map<string, string>()
  const cardApproval = new Map<string, { no: string; vendor_id: string | null }>()
  const leftovers: { source_id: string; amount: number }[] = []
  for (const s of sources) {
    const k = `${s.source_type}:${s.source_id}`
    let srcAmount = 0
    if (s.source_type === 'bank') {
      const { data: t } = await admin.from('transactions').select('id, tx_date, amount_in').eq('id', s.source_id).maybeSingle()
      if (!t) return { error: '통장 입금 내역을 찾을 수 없습니다.' }
      srcAmount = Number(t.amount_in ?? 0); paidDate.set(k, String(t.tx_date).slice(0, 10))
    } else {
      const { data: c } = await admin.from('card_sales').select('id, tx_date, amount, approval_number, vendor_id, transaction_type, settlement_status, processing_status').eq('id', s.source_id).maybeSingle()
      if (!c || c.transaction_type !== 'approval') return { error: '카드 매출 승인 내역을 찾을 수 없습니다.' }
      if (isCardSaleVoided(c)) return { error: `${CARD_SALE_VOID_NOTE} — 승인 ${c.approval_number}은 확정할 수 없습니다.` }
      const { data: cancels } = await admin.from('card_sales').select('amount').eq('transaction_type', 'cancel').eq('approval_number', c.approval_number as string)
      srcAmount = Math.abs(Number(c.amount ?? 0)) - (cancels ?? []).reduce((x, y) => x + Math.abs(Number(y.amount ?? 0)), 0)
      paidDate.set(k, String(c.tx_date).slice(0, 10))
      cardApproval.set(s.source_id, { no: c.approval_number as string, vendor_id: (c.vendor_id as string | null) ?? null })
    }
    const remaining = srcAmount - (alloc.get(k) ?? 0)
    if (s.amount > remaining) return { error: `원본 잔액(${won(remaining)}원)이 부족합니다. 이미 다른 주문에 배분된 입금 · 결제입니다.` }
    if (s.source_type === 'card' && remaining > s.amount) leftovers.push({ source_id: s.source_id, amount: remaining - s.amount })
  }
  // 카드 금액이 기록보다 큼 (2026-12-04): 남는 금액이 무엇인지 고르지 않으면 확정하지 않는다
  if (leftovers.length && !excess) return { error: `카드 금액이 기록보다 ${won(leftovers.reduce((x, l) => x + l.amount, 0))}원 많습니다. 매칭 대기에서 [확정…]을 눌러 남는 금액이 무엇인지 고르세요(잘못 결제가 의심되면 확정하지 마세요).` }
  if (excess?.kind === 'prior' && leftovers.length !== 1) return { error: leftovers.length ? '남는 금액이 있는 카드가 여러 건입니다. 한 건씩 확정하세요.' : '남는 카드 금액이 없습니다.' }

  // 주문 미수 검증
  const orders = await loadOrders(admin, allocs.map(a => a.order_id))
  const recv = await loadReceivableMap(admin, allocs.map(a => a.order_id))
  if (!recv) return { error: '미수 계산 뷰(v_erp_order_receivable)를 읽지 못했습니다.' }
  for (const a of allocs) {
    const o = orders.get(a.order_id)
    if (!o || o.canceled_at) return { error: `취소되었거나 없는 주문(${o?.order_no ?? ''})이 들어 있습니다. 입력자에게 기록 수정을 요청하세요.` }
    const out = recv.get(a.order_id)?.outstanding ?? 0
    if (a.amount > out) return { error: `주문 ${o.order_no ?? ''}의 미수(${won(out)}원)가 기록 금액(${won(a.amount)}원)보다 적습니다. ${await overHint(admin, a.order_id)}` }
  }

  // 원본 → 주문으로 순서대로 채운다 (원본 1건이 보통. 여러 건이면 물 붓듯 배분)
  const rowsToInsert: Record<string, unknown>[] = []
  const left = allocs.map(a => ({ ...a }))
  for (const s of sources) {
    let rest = s.amount
    for (const a of left) {
      if (rest <= 0) break
      if (a.amount <= 0) continue
      const use = Math.min(rest, a.amount)
      rowsToInsert.push({
        order_id: a.order_id, source_type: s.source_type, source_id: s.source_id, amount: use,
        paid_date: paidDate.get(`${s.source_type}:${s.source_id}`), matched_by: 'manual', record_id: recordId,
        memo: ['결제 확인', editor.employeeName].filter(Boolean).join(' · '),
      })
      a.amount -= use; rest -= use
    }
  }
  const { error: ie } = await insertMatches(admin, rowsToInsert, '결제 확인', editor)
  if (ie) return { error: errMsg(ie.message) }
  const { error: ue } = await admin.from('order_payment_records').update({
    confirmed_by: editor.employeeId, confirmed_by_name: editor.employeeName, confirmed_at: new Date().toISOString(),
  }).eq('id', recordId)
  if (ue) {
    await admin.from('erp_payment_matches').delete().eq('record_id', recordId)   // 반쪽 확정 방지
    return { error: errMsg(ue.message) }
  }
  // 거래처 없는 카드 매출은 기록의 매출처로 연결 (같은 승인번호의 승인 · 취소 행 모두)
  if (rec.vendor_id) {
    for (const meta of Array.from(cardApproval.values())) {
      if (!meta.vendor_id) await admin.from('card_sales').update({ vendor_id: rec.vendor_id }).eq('approval_number', meta.no).is('vendor_id', null)
    }
  }
  // 남는 금액 — 신규 ERP 이전 주문분이면 이전 처리분(일부)으로 표시. 실패해도 확정은 그대로 두고 알린다
  let warning: string | null = null
  let tail = ''
  if (leftovers.length && excess?.kind === 'prior' && priorReason) {
    const l = leftovers[0]
    const { data: c } = await admin.from('card_sales').select('tx_date, approval_number, card_number, vendor_id').eq('id', l.source_id).maybeSingle()
    const nos = (await loadOrders(admin, allocs.map(a => a.order_id)))
    const label = `승인 ${c?.approval_number ?? ''} ${String(c?.card_number ?? '').replace(/\D/g, '').slice(-4) ? `****${String(c?.card_number ?? '').replace(/\D/g, '').slice(-4)}` : ''}`.trim()
    const memo = `${String((excess as { memo: string }).memo).trim()} · 나머지 ${won(amount)}원 → ${allocs.map(a => nos.get(a.order_id)?.order_no ?? '').filter(Boolean).join(', ')}`
    const sr = await settlePartial(admin, { source_type: 'card', source_id: l.source_id, amount: l.amount, tx_date: c?.tx_date ?? null, label, vendor_id: (c?.vendor_id as string | null) ?? rec.vendor_id ?? null, record_id: recordId }, priorReason, memo, editor)
    if ('error' in sr) warning = `확정은 됐지만 남는 ${won(l.amount)}원을 이전 처리분으로 표시하지 못했습니다: ${sr.error} — 입금대장에서 표시하세요.`
    else tail = ` · 남는 ${won(l.amount)}원 이전 처리분(${priorReason.text})`
  } else if (leftovers.length && excess?.kind === 'other') tail = ` · 남는 ${won(leftovers[0].amount)}원은 카드 잔액(다른 주문분)`
  await writeLog(admin, recordId, 'confirm', editor,
    sources.map(s => `${s.source_type === 'bank' ? '통장' : '카드 매출'} ${paidDate.get(`${s.source_type}:${s.source_id}`)} ${won(s.amount)}원`).join(', ') + tail + (logNote ? ` · ${logNote}` : ''))
  return { ok: true, inserted: rowsToInsert.length, warning }
}

// 사유는 항목에서 고른다(1307, 2026-11-18 — lib/payment-reasons.ts 'release'). 사유 · 사람 · 시각이 기록 이력과 매칭 해제 이력에 남는다.
export async function releaseRecord(admin: SupabaseClient, recordId: string, reason: Reason, editor: Editor): Promise<{ error: string } | { ok: true }> {
  const { data: rec, error } = await admin.from('order_payment_records').select('id, confirmed_at').eq('id', recordId).maybeSingle()
  if (error) return { error: errMsg(error.message) }
  if (!rec) return { error: '결제 기록을 찾을 수 없습니다.' }
  if (!rec.confirmed_at) return { error: '확인 대기 상태의 기록입니다.' }
  if ((await loadCancelRowIds(admin, [recordId])).has(recordId)) return { error: '취소 매칭은 해제할 수 없습니다. 잘못 확정했으면 ERP 담당에게 요청해주세요.' }
  // 취소가 확정된 기록은 확인 해제할 수 없다 — 환불(마이너스 매칭)만 남으면 주문 수금이 음수가 된다
  if (((await loadCancelLines(admin, [recordId])).get(recordId) ?? []).some(c => c.confirmed_at)) return { error: '취소가 확정된 결제 기록은 확인 해제할 수 없습니다.' }
  // 계산서 입금에서 넘어온 수금(1302)이 이 기록을 채우고 있으면 여기서 풀 수 없다 — 계산서 쪽에서 풀어야 양쪽이 어긋나지 않는다
  // (칸이 없으면 조회가 실패하고 건너뛴다. 문구는 lib/link-sync.ts FROM_INVOICE_BLOCK 과 같게 — 순환 import 를 피하려고 여기 적는다)
  const { data: derived } = await admin.from('erp_payment_matches').select('id').eq('record_id', recordId).not('from_invoice_id', 'is', null).limit(1)
  if (derived?.length) return { error: '계산서에 붙은 입금에서 자동으로 넘어온 수금입니다. 회계 › 계산서 내역에서 그 입금 연결을 풀거나, 주문 상세 › 결제 내역에서 계산서 연결을 해제하면 함께 풀립니다.' }
  const { data: gone } = await admin.from('erp_payment_matches').select('id, order_id, source_type, source_id, amount, paid_date, record_id').eq('record_id', recordId)
  const { error: de } = await admin.from('erp_payment_matches').delete().eq('record_id', recordId)
  if (de) return { error: errMsg(de.message) }
  await logUnmatch(admin, gone ?? [], '결제 확인 — 매칭 해제', reason, editor)
  const { error: ue } = await admin.from('order_payment_records')
    .update({ confirmed_by: null, confirmed_by_name: null, confirmed_at: null }).eq('id', recordId)
  if (ue) return { error: errMsg(ue.message) }
  await writeLog(admin, recordId, 'release', editor, '매칭 해제', reason)
  return { ok: true }
}
