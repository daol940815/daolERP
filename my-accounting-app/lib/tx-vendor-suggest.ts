import type { SupabaseClient } from '@supabase/supabase-js'
import { fetchAllRows } from '@/lib/fetch-all-rows'
import { normalizeName } from '@/lib/name-similarity'
import { bankKeywordsColumnExists, bankKeywordsOf } from '@/lib/vendor-keywords.server'
import { hasHandlingBranchColumn } from '@/lib/tx-kind'
import { loadBranchResolver } from '@/lib/bank-branch-resolve'

// ─────────────────────────────────────────────────────────
// 통장 내역 거래처 추천 (2026-12-21 사용자 결정 — 시안 docs/mockups/통장_거래처_자동연결_개선_시안.html · 통장_거래처_연결_방식비교_시안.html 방식 A)
//  저장하지 않는다 — 추천만 계산해 돌려준다. 연결은 사람이 체크 · 고른 것만(POST /api/transactions/match-vendors).
//  근거: ① 사업자번호 ② 이력(같은 표기의 과거 거래가 어느 거래처에 연결돼 있나) ③ 통장 키워드 ④ 상호 ⑤ 처리점 · 은행 지점 표기(점포 목록)
//   · 후보가 한 곳이고 근거가 충분하면 '확실'(sure) — 이력만 있을 때는 같은 표기 2건 이상이 모두 그 거래처여야 한다
//   · 후보가 2곳 이상이거나 이력 1건뿐이면 '고르기'(pick)
//   · 후보가 없으면: 계정과목으로 '연결 불필요'(skip — 경비 · 금융 · 자사) 또는 '못 찾음'(none)
//  같은 표기(공백 · 대소문자 무시)끼리 묶어 돌려준다 — 한 번의 판단으로 같은 표기 전체를 처리한다.
//  경비성 매입처(vendors.purchase_kind = expense)는 연결 대상이다(미지급 관리 유지) — 후보에 expense 표시만 한다.
// ─────────────────────────────────────────────────────────

export const HISTORY_MIN = 2           // 이력만으로 '확실'이 되려면 같은 표기 과거 연결이 이 건수 이상
const MAX_CANDIDATES = 6
const SELF_RE = /다올커머스/              // 자사 표기 — 등록되지 않은 자사 계좌와의 이체
const FINANCE_RE = /이자|차입|대출|수수료|퇴직/   // 계정 이름 — 금융
const NOT_EXPENSE_CODES = new Set(['5001', '5002'])   // 매출원가 · 상품매입은 경비가 아니다(매입처 연결 대상)

import { type Candidate, type Reason, type SkipKind, type SuggestGroup, type SuggestResult } from '@/lib/tx-vendor-suggest-types'
export * from '@/lib/tx-vendor-suggest-types'

type Tx = { id: string; tx_date: string; description: string | null; counterparty_name: string | null; vendor_id: string | null; amount_in: number | null; amount_out: number | null
  bank_account_id: string | null; confirmed_account_id: string | null; suggested_account_id: string | null; upload_log_id?: string | null; handling_branch?: string | null }

export const whoOf = (t: { counterparty_name: string | null; description: string | null }) => (t.counterparty_name ?? '').trim() || (t.description ?? '').trim()
export const whoKey = (s: string) => s.replace(/\s+/g, '').toLowerCase()

export async function computeVendorSuggestions(admin: SupabaseClient, opts: { uploadLogId?: string | null } = {}): Promise<SuggestResult | { error: string }> {
  // 거래처 — 사용 중인 것만 후보
  const hasBank = await bankKeywordsColumnExists(admin)
  type V = { id: string; name: string; biz_number: string | null; match_aliases: string[] | null; bank_keywords?: string[] | null; purchase_kind?: string | null }
  let vr = await fetchAllRows<V>((f, t) => admin.from('vendors').select((hasBank ? 'id, name, biz_number, match_aliases, bank_keywords, purchase_kind' : 'id, name, biz_number, match_aliases, purchase_kind') as string)
    .eq('is_active', true).eq('status', 'active').order('id').range(f, t) as unknown as PromiseLike<{ data: V[] | null; error: { message: string } | null }>)
  if ('error' in vr) {   // 602 전(purchase_kind 없음)
    vr = await fetchAllRows<V>((f, t) => admin.from('vendors').select((hasBank ? 'id, name, biz_number, match_aliases, bank_keywords' : 'id, name, biz_number, match_aliases') as string)
      .eq('is_active', true).eq('status', 'active').order('id').range(f, t) as unknown as PromiseLike<{ data: V[] | null; error: { message: string } | null }>)
  }
  if ('error' in vr) return { error: vr.error }
  const vendors = vr.data.map(v => ({
    id: v.id, name: v.name, expense: v.purchase_kind === 'expense',
    bizDigits: (v.biz_number ?? '').replace(/[^0-9]/g, ''),
    normName: normalizeName((v.name ?? '').trim()),
    normKw: bankKeywordsOf(v, hasBank).map(normalizeName).filter(Boolean),
  }))
  const vById = new Map(vendors.map(v => [v.id, v]))

  // 통장 내역 — 이체 제외 전부(이력을 보려면 연결된 거래도 필요)
  const hasBranch = await hasHandlingBranchColumn(admin)
  const COLS = 'id, tx_date, description, counterparty_name, vendor_id, amount_in, amount_out, bank_account_id, confirmed_account_id, suggested_account_id, upload_log_id' + (hasBranch ? ', handling_branch' : '')
  const tr = await fetchAllRows<Tx>((f, t) => admin.from('transactions').select(COLS).is('transfer_pair_id', null).order('id').range(f, t) as unknown as PromiseLike<{ data: Tx[] | null; error: { message: string } | null }>)
  if ('error' in tr) return { error: tr.error }
  const all = tr.data

  // 이력: 표기 → 거래처 → { n, last }
  const hist = new Map<string, Map<string, { n: number; last: string }>>()
  for (const t of all) {
    if (!t.vendor_id || !vById.has(t.vendor_id)) continue
    const k = whoKey(whoOf(t)); if (k.length < 2) continue
    const m = hist.get(k) ?? new Map<string, { n: number; last: string }>()
    const cur = m.get(t.vendor_id) ?? { n: 0, last: '' }
    cur.n++; if (t.tx_date > cur.last) cur.last = t.tx_date
    m.set(t.vendor_id, cur); hist.set(k, m)
  }

  // 계정 — 연결 불필요 판단
  const { data: accts } = await admin.from('accounts').select('id, code, name, type')
  const acct = new Map((accts ?? []).map(a => [a.id as string, { code: String(a.code ?? ''), name: String(a.name ?? ''), type: String(a.type ?? '') }]))
  const skipOf = (t: Tx, who: string): SkipKind | null => {
    if (SELF_RE.test(who.replace(/\s+/g, ''))) return 'self'
    const a = acct.get((t.confirmed_account_id ?? t.suggested_account_id) ?? '')
    if (!a) return null
    if (FINANCE_RE.test(a.name)) return 'finance'
    if (a.type === 'expense' && !NOT_EXPENSE_CODES.has(a.code)) return 'expense'
    return null
  }

  const branch = await loadBranchResolver(admin, hasBranch ? all : [])

  // 상호 · 키워드 포함 판정 (예전 match-vendors 와 같은 규칙 — 3자 이하는 앞뒤가 한글이 아닐 때만)
  const HANGUL = /[가-힣]/
  const boundaryMatch = (hay: string, token: string): boolean => {
    let from = 0
    for (;;) {
      const idx = hay.indexOf(token, from)
      if (idx < 0) return false
      const pre = idx > 0 ? hay[idx - 1] : '', post = idx + token.length < hay.length ? hay[idx + token.length] : ''
      if (!HANGUL.test(pre) && !HANGUL.test(post)) return true
      from = idx + 1
    }
  }
  const nameMatches = (hayNorm: string, hayNoSpace: string, token: string) => token.length >= 2 && hayNorm.includes(token) && (token.length > 3 || boundaryMatch(hayNoSpace, token))

  // 표기별로 한 번만 계산(같은 표기는 같은 후보) — 처리점만 거래마다 다를 수 있어 따로 본다
  const targets = all.filter(t => !t.vendor_id && (!opts.uploadLogId || t.upload_log_id === opts.uploadLogId))
  const textCache = new Map<string, Map<string, Set<Reason>>>()
  const textCandidates = (t: Tx): Map<string, Set<Reason>> => {
    const hay = `${t.description ?? ''} ${t.counterparty_name ?? ''}`
    const ck = hay
    const hit = textCache.get(ck); if (hit) return hit
    const digits = hay.replace(/[^0-9]/g, ''), norm = normalizeName(hay), noSpace = hay.replace(/\s/g, '')
    const out = new Map<string, Set<Reason>>()
    const add = (id: string, r: Reason) => { const s = out.get(id) ?? new Set<Reason>(); s.add(r); out.set(id, s) }
    for (const v of vendors) {
      if (v.bizDigits.length >= 10 && digits.includes(v.bizDigits)) add(v.id, 'biz')
      if (nameMatches(norm, noSpace, v.normName)) add(v.id, 'name')
      if (v.normKw.some(k => nameMatches(norm, noSpace, k))) add(v.id, 'keyword')
    }
    textCache.set(ck, out)
    return out
  }

  const groups = new Map<string, SuggestGroup>()
  for (const t of targets) {
    const who = whoOf(t) || '(표기 없음)'
    const wk = whoKey(who)
    const cand = new Map<string, Set<Reason>>()
    for (const [id, rs] of Array.from(textCandidates(t))) cand.set(id, new Set(rs))
    const h = hist.get(wk)
    if (h) for (const id of Array.from(h.keys())) { const s = cand.get(id) ?? new Set<Reason>(); s.add('history'); cand.set(id, s) }
    const b = branch.resolve(t)
    if (b && vById.has(b.vendorId)) { const s = cand.get(b.vendorId) ?? new Set<Reason>(); s.add('branch'); cand.set(b.vendorId, s) }

    let status: SuggestGroup['status'], skip: SkipKind | undefined
    const self = SELF_RE.test(who.replace(/\s+/g, ''))
    if (self) { status = 'skip'; skip = 'self'; cand.clear() }
    else if (cand.size === 0) { const k = skipOf(t, who); if (k) { status = 'skip'; skip = k } else status = 'none' }
    else if (cand.size === 1) {
      const [id, rs] = Array.from(cand)[0]
      const strong = rs.has('biz') || rs.has('keyword') || rs.has('name') || rs.has('branch') || ((h?.get(id)?.n ?? 0) >= HISTORY_MIN)
      status = strong ? 'sure' : 'pick'
    } else status = 'pick'

    // 묶음 키: 표기 + 상태 + 후보 구성(처리점 때문에 같은 표기라도 후보가 다르면 나눈다)
    const sig = Array.from(cand.keys()).sort().join(',')
    const gk = `${wk}|${status}|${skip ?? ''}|${sig}`
    let g = groups.get(gk)
    if (!g) {
      const cs: Candidate[] = Array.from(cand).map(([id, rs]) => {
        const v = vById.get(id)!
        return { vendor_id: id, name: v.name, reasons: (['biz', 'history', 'keyword', 'name', 'branch'] as Reason[]).filter(r => rs.has(r)),
          history_n: h?.get(id)?.n ?? 0, history_last: h?.get(id)?.last ?? null, branch_why: b && b.vendorId === id ? b.why : null, expense: v.expense || undefined }
      }).sort((x, y) => (y.history_last ?? '').localeCompare(x.history_last ?? '') || y.history_n - x.history_n || y.reasons.length - x.reasons.length).slice(0, MAX_CANDIDATES)
      g = { key: gk, who, status, skip, candidates: cs, tx_ids: [], count: 0, amount: 0, first_date: t.tx_date, last_date: t.tx_date, side: 'in' }
      groups.set(gk, g)
    }
    g.tx_ids.push(t.id); g.count++
    const ain = Number(t.amount_in ?? 0), aout = Number(t.amount_out ?? 0)
    g.amount += ain + aout
    if (t.tx_date < g.first_date) g.first_date = t.tx_date
    if (t.tx_date > g.last_date) g.last_date = t.tx_date
    const sd = ain > 0 ? 'in' : 'out'
    if (g.count === 1) g.side = sd; else if (g.side !== sd) g.side = 'both'
  }

  const list = Array.from(groups.values()).sort((a, b) => b.amount - a.amount)
  const counts = { sure: 0, pick: 0, none: 0, skip: 0, skip_expense: 0, skip_finance: 0, skip_self: 0, checked: targets.length }
  for (const g of list) {
    counts[g.status] += g.count
    if (g.status === 'skip' && g.skip) counts[`skip_${g.skip}` as 'skip_expense'] += g.count
  }
  return { groups: list, counts }
}
