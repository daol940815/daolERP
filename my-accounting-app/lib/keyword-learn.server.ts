import type { SupabaseClient } from '@supabase/supabase-js'
import { bankKeywordsColumnExists, bankKeywordsOf, learnableKeyword, normKeyword } from './vendor-keywords.server'
import { isShortKw, looksLikePerson, type HoldReason } from './keyword-learn'
import { getCurrentUser } from './user-role'

// ── 통장 키워드 학습 거르기 (429, 2026-12-30 사용자 결정 — 시안 docs/mockups/계산서_통장_매칭_점검개선_시안.html) ──
// 입금을 계산서 · 주문에 붙일 때 입금자명을 통장 키워드로 배운다. 아래에 걸리면 바로 저장하지 않고 학습 후보(bank_keyword_candidates)로 보낸다.
//   2글자 이하 · 사람 이름으로 보임 · 다른 매출처에 이미 있음 · 다른 매출처의 지점 이름
// 사람이 키워드 관리 › 통장 키워드 › 학습 후보에서 등록하거나 버린다. 버린 말은 다시 후보로 올리지 않는다.
// 429 미적용이면 걸린 말은 저장하지 않고 넘어간다(후보도 남지 않음) — 위험한 키워드가 쌓이지 않게.

export const MIGRATION_429_MSG = '429 마이그레이션(통장 키워드 학습 후보)이 아직 적용되지 않았습니다. SQL 편집기에서 실행해주세요.'
const missing429 = (m?: string) => !!m && /bank_keyword_candidates|schema cache|does not exist/i.test(m)

// 보류 이유 계산 — 빈 배열이면 바로 저장해도 된다
export async function holdReasons(admin: SupabaseClient, vendorId: string, kw: string): Promise<HoldReason[]> {
  const out: HoldReason[] = []
  if (isShortKw(kw)) out.push({ code: 'short', text: '2글자 이하 — 입금자명에 따로 떨어진 낱말일 때만 맞음' })
  else if (looksLikePerson(kw)) out.push({ code: 'person', text: '사람 이름으로 보임 — 대신 입금한 사람일 수 있음' })
  const has = await bankKeywordsColumnExists(admin)
  const dup = await admin.from('vendors').select('id, name').contains(has ? 'bank_keywords' : 'match_aliases', [kw]).neq('id', vendorId).neq('status', 'merged').limit(3)
  if (!dup.error && dup.data?.length) out.push({ code: 'dup', text: `${dup.data.map(d => d.name).join(', ')}에도 있음` })
  // 다른 매출처의 지점 이름(126 지점명 칸) — '부천상동역' = 하나은행 부천상동역지점
  const n = kw.trim()
  const br = await admin.from('vendors').select('id, name').in('branch_name', [n, `${n}지점`, `${n}점`]).neq('id', vendorId).neq('status', 'merged').limit(2)
  if (!br.error && br.data?.length) out.push({ code: 'branch', text: `다른 지점 이름 — ${br.data.map(d => d.name).join(', ')}` })
  return out
}

export interface LearnCtx { transaction_id?: string | null; tax_invoice_id?: string | null; order_id?: string | null; origin: string }
export interface LearnResult { saved?: string; held?: { keyword: string; reasons: HoldReason[]; stored: boolean } }

// 입금자명 하나를 배운다 — 저장 · 후보 · 아무것도 아님(이미 있음 · 뜻 없는 말 · 버린 말)
export async function learnBankKeyword(admin: SupabaseClient, vendorId: string, text: string, ctx: LearnCtx): Promise<LearnResult | null> {
  const has = await bankKeywordsColumnExists(admin)
  const { data: v } = await (admin.from('vendors').select((has ? 'name, bank_keywords, match_aliases' : 'name, match_aliases') as string).eq('id', vendorId).maybeSingle() as unknown as
    PromiseLike<{ data: { name: string; bank_keywords?: string[] | null; match_aliases?: string[] | null } | null }>)
  if (!v) return null
  const existing = bankKeywordsOf(v, has)
  const kw = learnableKeyword(text, v.name, existing)
  if (!kw) return null

  const prev = await admin.from('bank_keyword_candidates').select('id, status, seen_count').eq('vendor_id', vendorId).eq('keyword', kw).maybeSingle()
  if (!prev.error && prev.data && prev.data.status !== 'pending') return null   // 버렸거나 이미 등록한 말

  const reasons = await holdReasons(admin, vendorId, kw)
  if (!reasons.length) {
    const { error } = await admin.from('vendors').update({ [has ? 'bank_keywords' : 'match_aliases']: [...existing, kw] }).eq('id', vendorId)
    return error ? null : { saved: kw }
  }
  if (prev.error) return missing429(prev.error.message) ? { held: { keyword: kw, reasons, stored: false } } : null
  const row = { reasons, transaction_id: ctx.transaction_id ?? null, tax_invoice_id: ctx.tax_invoice_id ?? null, order_id: ctx.order_id ?? null, origin: ctx.origin, updated_at: new Date().toISOString() }
  const w = prev.data
    ? await admin.from('bank_keyword_candidates').update({ ...row, seen_count: Number(prev.data.seen_count ?? 1) + 1 }).eq('id', prev.data.id)
    : await admin.from('bank_keyword_candidates').insert({ vendor_id: vendorId, keyword: kw, ...row })
  return { held: { keyword: kw, reasons, stored: !w.error } }
}

// ── 학습 후보 목록 · 등록 · 버리기 (키워드 관리 화면) ──
export interface KeywordCandidate {
  id: string; vendor_id: string; vendor_name: string; keyword: string; reasons: HoldReason[]; seen_count: number; origin: string | null; updated_at: string
  tx: { tx_date: string; amount: number; who: string } | null
  invoice: { issue_date: string; total: number } | null
  order_no: string | null
}

export async function loadKeywordCandidates(admin: SupabaseClient): Promise<{ error: string } | { candidates: KeywordCandidate[] }> {
  const { data, error } = await admin.from('bank_keyword_candidates')
    .select('id, vendor_id, keyword, reasons, seen_count, origin, updated_at, transaction_id, tax_invoice_id, order_id, vendors(name), transactions(tx_date, amount_in, amount_out, counterparty_name, description), tax_invoices(issue_date, total_amount), erp_orders(order_no)')
    .eq('status', 'pending').order('updated_at', { ascending: false }).limit(500)
  if (error) return { error: missing429(error.message) ? MIGRATION_429_MSG : error.message }
  const one = <T,>(x: T | T[] | null): T | null => (Array.isArray(x) ? x[0] ?? null : x)
  type Row = { id: string; vendor_id: string; keyword: string; reasons: HoldReason[] | null; seen_count: number; origin: string | null; updated_at: string
    vendors: { name: string } | { name: string }[] | null
    transactions: { tx_date: string; amount_in: number | null; amount_out: number | null; counterparty_name: string | null; description: string | null } | { tx_date: string; amount_in: number | null; amount_out: number | null; counterparty_name: string | null; description: string | null }[] | null
    tax_invoices: { issue_date: string; total_amount: number } | { issue_date: string; total_amount: number }[] | null
    erp_orders: { order_no: string | null } | { order_no: string | null }[] | null }
  return {
    candidates: ((data ?? []) as unknown as Row[]).map(r => {
      const t = one(r.transactions), i = one(r.tax_invoices)
      return {
        id: r.id, vendor_id: r.vendor_id, vendor_name: one(r.vendors)?.name ?? '', keyword: r.keyword, reasons: r.reasons ?? [], seen_count: r.seen_count, origin: r.origin, updated_at: r.updated_at,
        tx: t ? { tx_date: String(t.tx_date).slice(0, 10), amount: Math.max(Number(t.amount_in ?? 0), Number(t.amount_out ?? 0)), who: (t.counterparty_name || t.description || '').trim() } : null,
        invoice: i ? { issue_date: String(i.issue_date).slice(0, 10), total: Number(i.total_amount) } : null,
        order_no: one(r.erp_orders)?.order_no ?? null,
      }
    }),
  }
}

export async function countKeywordCandidates(admin: SupabaseClient): Promise<number | null> {
  const { count, error } = await admin.from('bank_keyword_candidates').select('id', { count: 'exact', head: true }).eq('status', 'pending')
  return error ? null : count ?? 0
}

// 등록 = 통장 키워드에 넣는다(겹침이면 경고만 — 키워드 관리의 추가와 같은 규칙) · 버리기 = 후보만 닫는다(연결은 그대로)
export async function decideKeywordCandidate(admin: SupabaseClient, id: string, action: 'register' | 'discard'): Promise<{ error: string } | { ok: true; message: string }> {
  const { data: c, error } = await admin.from('bank_keyword_candidates').select('id, vendor_id, keyword, status').eq('id', id).maybeSingle()
  if (error) return { error: missing429(error.message) ? MIGRATION_429_MSG : error.message }
  if (!c || c.status !== 'pending') return { error: '이미 처리된 후보입니다. 화면을 새로 고쳐 주세요.' }
  let message = `"${c.keyword}"를 버렸습니다.`
  if (action === 'register') {
    const has = await bankKeywordsColumnExists(admin)
    const col = has ? 'bank_keywords' : 'match_aliases'
    const { data: v } = await (admin.from('vendors').select(`name, ${col}`).eq('id', c.vendor_id).maybeSingle() as unknown as PromiseLike<{ data: ({ name: string } & Record<string, unknown>) | null }>)
    if (!v) return { error: '거래처를 찾을 수 없습니다.' }
    const cur = ((v[col] as string[] | null) ?? []).filter(Boolean)
    if (!cur.some(k => normKeyword(k) === normKeyword(c.keyword as string))) {
      const { error: ue } = await admin.from('vendors').update({ [col]: [...cur, c.keyword] }).eq('id', c.vendor_id)
      if (ue) return { error: ue.message }
    }
    message = `"${c.keyword}"를 ${v.name}의 통장 키워드로 등록했습니다.`
  }
  const me = await getCurrentUser().catch(() => null)
  await admin.from('bank_keyword_candidates').update({
    status: action === 'register' ? 'registered' : 'discarded', decided_at: new Date().toISOString(),
    decided_by_id: me?.employeeId ?? null, decided_by_name: me?.employeeName ?? null, updated_at: new Date().toISOString(),
  }).eq('id', id)
  return { ok: true, message }
}
