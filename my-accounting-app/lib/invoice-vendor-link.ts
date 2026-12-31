import type { SupabaseClient } from '@supabase/supabase-js'
import { fetchAllRows } from '@/lib/fetch-all-rows'
import { syncTaxInvoiceJournal } from '@/lib/journal/tax-invoice-posting'
import { bizKey, buildInvoiceVendorIndex, invoiceNameKey, invoicePairAlias, parsePairAlias, type MatchVendor } from '@/lib/invoice-vendor-match'

// ─────────────────────────────────────────────────────────
// 매출 계산서 거래처 연결 창 (2026-12-31 사용자 결정 — 시안 "계산서 거래처 연결 시안")
//   계산서 업로드가 찾지 못한 상대처를 사람이 매출처에 붙인다. 붙이면
//     · 같은 상대처(사업자번호가 같은 — 번호가 없으면 상호가 같은)의 다른 미연결 매출 계산서도 함께 붙이고
//     · 그 짝을 기억해 다음 업로드부터 자동으로 붙는다:
//         biz   = 매출처에 사업자번호가 비어 있고 그 번호를 쓰는 다른 거래처가 없다 → 사업자번호를 채운다
//         pair  = 매출처에 다른 사업자번호가 있다(또는 그 번호를 다른 거래처도 쓴다) → 번호는 두고 '상호 [사업자번호]'를 다른 이름으로 남긴다
//         alias = 계산서에 사업자번호가 없다 → 상호를 다른 이름으로 남긴다
//         none  = 이미 그 번호 · 이름으로 찾아진다(남길 것 없음)
//   연결된 계산서는 분개를 다시 맞춘다(외상매출금 줄에 거래처가 채워진다 — 금액 불변).
//   찾기 규칙은 lib/invoice-vendor-match.ts 한 곳.
// ─────────────────────────────────────────────────────────

export type RememberKind = 'biz' | 'pair' | 'alias' | 'none'
export interface LinkCandidate {
  id: string; name: string; biz_number: string | null; type: string | null
  why: string | null                  // 후보로 나온 이유(검색 결과는 null)
  remember: RememberKind              // 연결하면 무엇을 기억하는가
  upgrade: boolean                    // 매입 전용 거래처 — 연결하면 매출 겸용이 된다
}
export interface LinkPreview {
  invoice: { id: string; counterparty_name: string | null; counterparty_biz_number: string | null; issue_date: string | null }
  same_count: number                  // 함께 붙을 미연결 매출 계산서 수(이 계산서 포함)
  candidates: LinkCandidate[]
  searched: boolean
}
export interface Actor { id: string | null; name: string | null }
type Fail = { error: string; status: number }

interface Inv { id: string; direction: string; vendor_id: string | null; counterparty_name: string | null; counterparty_biz_number: string | null; issue_date: string | null }

async function loadInvoice(admin: SupabaseClient, id: string): Promise<Inv | Fail> {
  const { data, error } = await admin.from('tax_invoices')
    .select('id, direction, vendor_id, counterparty_name, counterparty_biz_number, issue_date').eq('id', id).maybeSingle()
  if (error) return { error: error.message, status: 500 }
  if (!data) return { error: '계산서를 찾을 수 없습니다.', status: 404 }
  if (data.direction !== 'sales') return { error: '매출 계산서만 이 창으로 연결합니다.', status: 400 }
  return data as Inv
}

async function loadVendors(admin: SupabaseClient): Promise<MatchVendor[] | Fail> {
  const r = await fetchAllRows<MatchVendor>((f, t) =>
    admin.from('vendors').select('id, name, biz_number, type, match_aliases, is_active').eq('status', 'active').order('id').range(f, t))
  return 'error' in r ? { error: r.error, status: 500 } : r.data
}

// 같은 상대처의 미연결 매출 계산서 — 사업자번호가 있으면 번호로, 없으면 상호로
async function sameCounterpartyIds(admin: SupabaseClient, inv: Inv): Promise<string[] | Fail> {
  const biz = (inv.counterparty_biz_number ?? '').trim(), name = (inv.counterparty_name ?? '').trim()
  if (!biz && !name) return [inv.id]
  const r = await fetchAllRows<{ id: string }>((f, t) => {
    const q = admin.from('tax_invoices').select('id').eq('direction', 'sales').is('vendor_id', null)
    return (biz ? q.eq('counterparty_biz_number', biz) : q.eq('counterparty_name', name).is('counterparty_biz_number', null)).order('id').range(f, t)
  })
  if ('error' in r) return { error: r.error, status: 500 }
  const ids = r.data.map(x => x.id)
  return ids.includes(inv.id) ? ids : [inv.id, ...ids]
}

export function rememberOf(inv: { counterparty_name: string | null; counterparty_biz_number: string | null }, v: MatchVendor, all: MatchVendor[]): RememberKind {
  const bk = bizKey(inv.counterparty_biz_number), nk = invoiceNameKey(inv.counterparty_name)
  const named = !!nk && (invoiceNameKey(v.name) === nk || (v.match_aliases ?? []).some(a => !parsePairAlias(a) && invoiceNameKey(a) === nk))
  if (!bk) return !nk || named ? 'none' : 'alias'
  const paired = !!nk && (v.match_aliases ?? []).some(a => { const p = parsePairAlias(a); return !!p && bizKey(p.biz) === bk && invoiceNameKey(p.name) === nk })
  if (paired) return 'none'
  const others = all.filter(o => o.id !== v.id && bizKey(o.biz_number) === bk)
  const vb = bizKey(v.biz_number)
  if (!vb) return others.length ? 'pair' : 'biz'
  if (vb === bk) return others.length && !named ? 'pair' : 'none'
  return 'pair'
}

export async function previewVendorLink(admin: SupabaseClient, invoiceId: string, query: string): Promise<LinkPreview | Fail> {
  const inv = await loadInvoice(admin, invoiceId)
  if ('error' in inv) return inv
  const [vendors, same] = await Promise.all([loadVendors(admin), sameCounterpartyIds(admin, inv)])
  if ('error' in vendors) return vendors
  if ('error' in same) return same
  const q = query.replace(/\s+/g, '').toLowerCase()
  const digits = query.replace(/\D/g, '')
  const toCand = (v: MatchVendor, why: string | null): LinkCandidate => ({
    id: v.id, name: v.name, biz_number: v.biz_number, type: v.type, why,
    remember: rememberOf(inv, v, vendors), upgrade: v.type === 'vendor',
  })
  let candidates: LinkCandidate[]
  if (q) {
    // 검색 — 매출처(매입 전용 제외) 이름 · 다른 이름 · 사업자번호
    candidates = vendors.filter(v => v.type !== 'vendor' && v.is_active !== false && (
      v.name.replace(/\s+/g, '').toLowerCase().includes(q)
      || (v.match_aliases ?? []).some(a => a.replace(/\s+/g, '').toLowerCase().includes(q))
      || (digits.length >= 3 && bizKey(v.biz_number).includes(digits))))
      .sort((a, b) => a.name.localeCompare(b.name, 'ko')).slice(0, 20).map(v => toCand(v, null))
  } else {
    candidates = buildInvoiceVendorIndex(vendors).candidates(inv.counterparty_name, inv.counterparty_biz_number).map(c => toCand(c.vendor, c.why))
  }
  return {
    invoice: { id: inv.id, counterparty_name: inv.counterparty_name, counterparty_biz_number: inv.counterparty_biz_number, issue_date: inv.issue_date },
    same_count: same.length, candidates, searched: !!q,
  }
}

export interface LinkResult {
  ok: true
  vendor: { id: string; name: string }
  linked: number                      // 연결한 계산서 수
  linked_ids: string[]
  remember: RememberKind
  remembered: string | null           // 저장한 값(사업자번호 또는 다른 이름) — 저장하지 못했으면 null
  upgraded: boolean
  post_failed: number
}

export async function applyVendorLink(admin: SupabaseClient, invoiceId: string, vendorId: string, actor: Actor): Promise<LinkResult | Fail> {
  const inv = await loadInvoice(admin, invoiceId)
  if ('error' in inv) return inv
  if (inv.vendor_id) return { error: '이미 거래처가 연결된 계산서입니다 — 바꾸려면 연결된 거래처 이름을 눌러 고릅니다.', status: 409 }
  const vendors = await loadVendors(admin)
  if ('error' in vendors) return vendors
  const v = vendors.find(x => x.id === vendorId)
  if (!v) return { error: '거래처를 찾을 수 없습니다(합쳐졌거나 삭제된 곳일 수 있습니다).', status: 404 }
  if (v.is_active === false) return { error: `'${v.name}'은(는) 비활성 거래처입니다 — 매출처 관리에서 활성으로 돌린 뒤 연결하세요.`, status: 400 }
  const ids = await sameCounterpartyIds(admin, inv)
  if ('error' in ids) return ids

  // ① 계산서 연결 — 아직 미연결인 것만(그사이 다른 사람이 붙인 것은 건드리지 않는다)
  const linked: string[] = []
  for (let i = 0; i < ids.length; i += 100) {
    const { data, error } = await admin.from('tax_invoices').update({ vendor_id: v.id })
      .in('id', ids.slice(i, i + 100)).is('vendor_id', null).select('id')
    if (error) return { error: `연결 실패: ${error.message}`, status: 500 }
    linked.push(...(data ?? []).map(r => r.id as string))
  }

  // ② 기억하기 — 실패해도 연결은 유지한다(다음 업로드에 다시 미연결로 올 뿐)
  const remember = rememberOf(inv, v, vendors)
  const biz = (inv.counterparty_biz_number ?? '').trim(), name = (inv.counterparty_name ?? '').trim()
  let remembered: string | null = null
  if (remember === 'biz') {
    const { data } = await admin.from('vendors').update({ biz_number: biz }).eq('id', v.id).or('biz_number.is.null,biz_number.eq.').select('id')
    if (data?.length) remembered = biz
  } else if (remember === 'pair' || remember === 'alias') {
    const alias = remember === 'pair' ? invoicePairAlias(name, biz) : name
    const next = Array.from(new Set([...(v.match_aliases ?? []), alias]))
    const { error } = await admin.from('vendors').update({ match_aliases: next }).eq('id', v.id)
    if (!error) remembered = alias
  }
  let upgraded = false
  if (v.type === 'vendor') {
    const { error } = await admin.from('vendors').update({ type: 'both' }).eq('id', v.id)
    upgraded = !error
  }
  if (remembered) {
    // 이름 · 연결의 변경 이력(123) — 미적용이면 조용히 넘어간다
    await admin.from('vendor_org_changes').insert({
      vendor_id: v.id, field: 'alias_add',
      new_name: remember === 'biz' ? `사업자번호 ${remembered}` : remembered,
      detail: { kind: 'invoice_link', remember, invoice_id: inv.id, counterparty_name: name || null, counterparty_biz_number: biz || null, linked: linked.length },
      changed_by: actor.id, changed_by_name: actor.name,
    })
  }

  // ③ 분개 다시 맞추기(멱등) — 외상매출금 줄에 거래처를 채운다
  let postFailed = 0
  for (const id of linked) {
    const jr = await syncTaxInvoiceJournal(admin, id)
    if ('error' in jr) postFailed++
  }
  return { ok: true, vendor: { id: v.id, name: v.name }, linked: linked.length, linked_ids: linked, remember, remembered, upgraded, post_failed: postFailed }
}
