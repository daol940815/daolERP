import { GROUP_NAME_RULES, groupKey } from '@/lib/vendor-group-names'

// ─────────────────────────────────────────────────────────
// 매출 계산서의 상대처(홈택스 상호 · 사업자번호) → 매출처 찾기 — 규칙 한 곳 (2026-12-31 사용자 결정 "시안대로 진행해줘")
//
// 전: 계산서 업로드가 사업자번호 → 글자 그대로 같은 상호 → 별칭 순으로 찾고, 없으면 홈택스 상호로 새 거래처를 바로 만들었다.
//     등록 창의 이름 규칙(법인 표기 · 띄어쓰기 무시, '중소기업은행' = 'IBK기업은행')을 쓰지 않아 같은 곳이 하나 더 생겼고,
//     어디서 생겼는지 표시도 없어 매출처 목록이 흐려졌다.
// 후: 매출 계산서는 새 매출처를 만들지 않는다. 이 파일의 규칙으로 찾고, 못 찾으면 '거래처 미연결'로 두어 사람이 연결한다
//     (계산서 내역 › 거래처 연결 창 — /api/tax-invoices/[id]/vendor-link). 한 번 연결하면 아래 ①·②가 기억한다.
//
// 찾는 순서 — 하나로 정해질 때만 연결한다(둘 이상이면 고르지 않는다 · 임의 연결 금지):
//   ① 기억해 둔 짝: 다른 이름에 '상호 [사업자번호]'로 적힌 것(연결 창이 남긴다 — invoicePairAlias)
//   ② 사업자번호가 같은 거래처(여럿이면 그중 이름 · 다른 이름이 상호와 같은 곳)
//   ③ 이름이 같은 거래처 — 법인 표기 · 띄어쓰기 · 대소문자 무시, 업체의 옛 이름은 표준 이름으로(invoiceNameKey)
//   ④ 다른 이름(match_aliases)이 상호와 같은 거래처
// 매입 계산서는 이 파일을 쓰지 않는다(전과 같이 자동 등록 — 매입처 허브 트랙 소관).
// ─────────────────────────────────────────────────────────

export interface MatchVendor {
  id: string
  name: string
  biz_number: string | null
  type: string | null                 // customer · vendor · both
  match_aliases?: string[] | null
  is_active?: boolean | null
}

const LEGAL_ANY = /\(주\)|㈜|주식회사|\(유\)|유한회사|\(재\)|재단법인|\(사\)|사단법인/g
// 업체의 옛 이름 → 표준 이름 (긴 것부터 — '기업은행'보다 'IBK기업은행'을 먼저 본다)
const GROUP_PREFIXES: { from: string; to: string }[] = GROUP_NAME_RULES
  .flatMap(r => [r.standard, ...r.aliases].map(a => ({ from: groupKey(a), to: groupKey(r.standard) })))
  .filter(p => p.from)
  .sort((a, b) => b.from.length - a.from.length)

// 이름 비교 키 — 법인 표기(어디에 있든) · 공백 · 대소문자를 무시하고, 앞의 업체 옛 이름을 표준 이름으로 바꾼다.
//   '(주)하나은행중산지점' = '하나은행 중산지점' / '중소기업은행파주지점' = 'IBK기업은행 파주지점'
export function invoiceNameKey(name: string | null | undefined): string {
  const k = (name ?? '').replace(LEGAL_ANY, '').replace(/\s+/g, '').toLowerCase()
  if (!k) return ''
  const p = GROUP_PREFIXES.find(x => k.startsWith(x.from))
  return p ? p.to + k.slice(p.from.length) : k
}

export const bizKey = (biz: string | null | undefined) => (biz ?? '').replace(/\D/g, '')

// 기억해 둔 짝의 표기 — 매출처의 '다른 이름'에 이 글자로 남긴다(이름 · 연결 표에서 보이고 지울 수 있다).
// 사업자번호까지 함께 적어, 같은 상호라도 다른 사업자(다른 지점)의 계산서에는 쓰이지 않게 한다.
export const invoicePairAlias = (name: string, biz: string) => `${name.trim()} [${biz.trim()}]`
const PAIR = /^(.*)\s\[([\d-]+)\]$/
const pairKey = (name: string, biz: string) => `${invoiceNameKey(name)}|${bizKey(biz)}`
export function parsePairAlias(alias: string): { name: string; biz: string } | null {
  const m = PAIR.exec(alias.trim())
  return m && bizKey(m[2]).length >= 10 ? { name: m[1], biz: m[2] } : null
}

export type MatchHow = 'pair' | 'biz' | 'name' | 'alias'
export type MatchResult =
  | { vendor: MatchVendor; how: MatchHow }
  | { ambiguous: MatchVendor[] }
  | null

export interface InvoiceVendorIndex {
  find(name: string | null | undefined, biz: string | null | undefined): MatchResult
  candidates(name: string | null | undefined, biz: string | null | undefined, limit?: number): { vendor: MatchVendor; why: string }[]
}

const isCustomer = (v: MatchVendor) => v.type !== 'vendor'
const active = (v: MatchVendor) => v.is_active !== false
// 여럿일 때 줄이는 순서 — 매출처(매입 전용 아님) → 활성. 그래도 여럿이면 고르지 않는다.
function narrow(list: MatchVendor[]): MatchVendor[] {
  let cur = list
  for (const f of [isCustomer, active]) {
    const next = cur.filter(f)
    if (next.length === 1) return next
    if (next.length > 1) cur = next
  }
  return cur
}

export function buildInvoiceVendorIndex(vendors: MatchVendor[]): InvoiceVendorIndex {
  const byPair = new Map<string, MatchVendor[]>()
  const byBiz = new Map<string, MatchVendor[]>()
  const byName = new Map<string, MatchVendor[]>()
  const byAlias = new Map<string, MatchVendor[]>()
  const push = (m: Map<string, MatchVendor[]>, k: string, v: MatchVendor) => {
    if (!k) return
    const arr = m.get(k)
    if (!arr) m.set(k, [v]); else if (!arr.includes(v)) arr.push(v)
  }
  for (const v of vendors) {
    push(byBiz, bizKey(v.biz_number), v)
    push(byName, invoiceNameKey(v.name), v)
    for (const a of v.match_aliases ?? []) {
      const pair = parsePairAlias(a)
      if (pair) push(byPair, pairKey(pair.name, pair.biz), v)
      else push(byAlias, invoiceNameKey(a), v)
    }
  }
  const nameMatches = (v: MatchVendor, nk: string) =>
    invoiceNameKey(v.name) === nk || (v.match_aliases ?? []).some(a => !parsePairAlias(a) && invoiceNameKey(a) === nk)

  const find = (name: string | null | undefined, biz: string | null | undefined): MatchResult => {
    const nk = invoiceNameKey(name), bk = bizKey(biz)
    if (nk && bk) {
      const p = byPair.get(`${nk}|${bk}`)
      if (p?.length === 1) return { vendor: p[0], how: 'pair' }
      if (p && p.length > 1) return { ambiguous: p }
    }
    if (bk) {
      const b = byBiz.get(bk)
      if (b?.length) {
        if (b.length === 1) return { vendor: b[0], how: 'biz' }
        const named = nk ? b.filter(v => nameMatches(v, nk)) : []
        if (named.length === 1) return { vendor: named[0], how: 'biz' }
        const n = narrow(named.length ? named : b)
        return n.length === 1 ? { vendor: n[0], how: 'biz' } : { ambiguous: n }
      }
    }
    if (nk) {
      for (const [m, how] of [[byName, 'name'], [byAlias, 'alias']] as const) {
        const hit = m.get(nk)
        if (!hit?.length) continue
        const n = narrow(hit)
        return n.length === 1 ? { vendor: n[0], how } : { ambiguous: n }
      }
    }
    return null
  }

  // 연결 창의 '비슷한 매출처' — 사업자번호 같음 → 이름 같음 → 이름이 서로 포함 → 앞 글자가 많이 겹침. 매출처(매입 전용 제외)만,
  // 단 사업자번호가 같은 곳은 매입 전용이어도 보여 준다(같은 사업자 — 연결하면 매출 겸용이 된다).
  const candidates = (name: string | null | undefined, biz: string | null | undefined, limit = 6) => {
    const nk = invoiceNameKey(name), bk = bizKey(biz)
    const out: { vendor: MatchVendor; why: string; rank: number }[] = []
    const seen = new Set<string>()
    const add = (v: MatchVendor, why: string, rank: number) => { if (!seen.has(v.id) && active(v)) { seen.add(v.id); out.push({ vendor: v, why, rank }) } }
    if (bk) for (const v of byBiz.get(bk) ?? []) add(v, '사업자번호가 같음', 0)
    if (nk) {
      for (const v of [...(byName.get(nk) ?? []), ...(byAlias.get(nk) ?? [])]) if (isCustomer(v)) add(v, '이름이 같음', 1)
      if (nk.length >= 3) {
        for (const v of vendors) {
          if (!isCustomer(v) || seen.has(v.id)) continue
          const vk = invoiceNameKey(v.name)
          if (vk.length < 3) continue
          if (vk.includes(nk) || nk.includes(vk)) { add(v, '이름이 겹침', 2); continue }
          let i = 0
          while (i < vk.length && i < nk.length && vk[i] === nk[i]) i++
          if (i >= 4 && i >= Math.min(vk.length, nk.length) * 0.6) add(v, '이름 앞부분이 같음', 3 + (100 - i) / 1000)
        }
      }
    }
    return out.sort((a, b) => a.rank - b.rank || a.vendor.name.localeCompare(b.vendor.name, 'ko')).slice(0, limit)
      .map(({ vendor, why }) => ({ vendor, why }))
  }

  return { find, candidates }
}

export const MATCH_HOW_LABEL: Record<MatchHow, string> = {
  pair: '연결해 둔 상대처', biz: '사업자번호', name: '이름', alias: '다른 이름',
}
