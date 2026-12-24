import { createHash } from 'crypto'
import type { SupabaseClient } from '@supabase/supabase-js'
import { cardNumberKey } from '@/lib/card-number'
import { decryptPayment, encryptPayment, encryptionReady } from '@/lib/payment-crypto'
import { contactLabel } from '@/lib/contact-label'
import { fetchAllRows } from '@/lib/fetch-all-rows'
import { CARD_TEMP_DAYS, PURGE_REASON_LABEL, type CardKeep } from '@/lib/card-keep'
import { pendingPayCardIds } from '@/lib/consult-pay-pending'
export { CARD_TEMP_DAYS, PURGE_REASON_LABEL, type CardKeep }

// ─────────────────────────────────────────────────────────
// 고객 카드 목록 (122, 2026-12-04 사용자 결정 — 시안 docs/mockups/카드_이메일_재정립_시안.html)
//
//  - 카드는 지점(vendor) 또는 고객(contact) 한 곳에 붙는다. 어느 쪽인지는 입력하는 사람이 고른다(시스템이 정하지 않음).
//  - 전체 번호 · 유효기간은 암호문만 저장(lib/payment-crypto — 상담일지 결제정보와 같은 키). 가려진 번호(앞 6 · 뒤 4)는 평문.
//  - 보기 단계(CardView): none = 번호 비공개(이름만) · masked = 가려진 번호 · full = "전체 보기" 가능.
//    서버가 단계에 맞는 값만 내려보낸다 — 화면에서 숨기는 것이 아니다.
//  - 지금까지 매출처에 쌓인 가려진 번호(vendors.card_numbers — 카드매출 자동 연결용)는 옮기지 않고 목록에 "전체 번호 없음" 줄로
//    함께 보여 준다(virtual). 전체 번호를 넣으면 그때 카드 줄이 생긴다. 지점 카드를 등록하면 가려진 번호를 card_numbers 에도 넣어
//    카드매출 자동 연결이 지금처럼 동작한다(같은 번호가 다른 매출처에 이미 있으면 넣지 않는다 — 임의 연결 방지).
// ─────────────────────────────────────────────────────────

export type CardView = 'none' | 'masked' | 'full'
export const CARD_VIEW_LABEL: Record<CardView, string> = { none: '비공개', masked: '가려진 번호', full: '전체' }
export const CARDS_MIGRATION_HINT = '고객 카드 기능이 아직 적용되지 않았습니다 — 122 마이그레이션을 실행해 주세요.'
const isMissing122 = (msg: string | undefined | null) => /customer_cards|customer_card_views|invoice_email|schema cache/i.test(msg ?? '')

export interface CardRow {
  id: string | null                 // null = 매출처에 가려진 번호만 있는 줄(virtual)
  vkey: string | null               // virtual 줄의 식별자(번호를 드러내지 않는 해시)
  owner: 'vendor' | 'contact'
  owner_id: string
  owner_name: string                // 지점 이름 또는 '홍길동 과장님'
  label: string | null
  masked: string | null             // 보기 단계 none 이면 null
  has_number: boolean
  has_expiry: boolean
  is_active: boolean
  sales_count: number | null        // 이 매출처에 연결된 카드매출 건수(대조 키 기준) — 고객 화면에서는 null
  last_sale: string | null
  created_by_name: string | null
  created_at: string | null
  // 보관 방식 (1318) — temp = 이번 결제용 임시(결제 기록에서만 전체 표시) · purged = 전체 번호를 지움
  keep?: CardKeep | null
  temp_until?: string | null
  purged_at?: string | null
  purge_reason?: string | null
}
interface KeepInfo { consent_at: string | null; temp_until: string | null; purged_at: string | null; purge_reason: string | null }
// 보관 칸(1315 · 1318) — 없는 환경이면 빈 지도(전부 '계속 보관'으로 본다)
async function loadKeep(admin: SupabaseClient, ids: (string | null)[]): Promise<Map<string, KeepInfo>> {
  const out = new Map<string, KeepInfo>()
  const uniq = Array.from(new Set(ids.filter((x): x is string => !!x)))
  for (let i = 0; i < uniq.length; i += 150) {
    const { data, error } = await admin.from('customer_cards').select('id, consent_at, temp_until, purged_at, purge_reason').in('id', uniq.slice(i, i + 150))
    if (error) return out
    for (const c of data ?? []) out.set(c.id as string, c as unknown as KeepInfo)
  }
  return out
}
const isTemp = (k: KeepInfo | undefined, hasNumber: boolean) => !!k && hasNumber && !!k.temp_until && !k.consent_at
const keepFields = (k: KeepInfo | undefined, hasNumber: boolean) => !k ? {} : {
  keep: (isTemp(k, hasNumber) ? 'temp' : hasNumber ? 'kept' : k.purged_at ? 'purged' : null) as CardKeep | null,
  temp_until: isTemp(k, hasNumber) ? k.temp_until : null, purged_at: hasNumber ? null : k.purged_at, purge_reason: hasNumber ? null : k.purge_reason,
}

// ── 번호 다루기 ──────────────────────────────────────
export const digitsOf = (s: string) => String(s ?? '').replace(/\D/g, '')
const group = (d: string) => d.length === 15 ? `${d.slice(0, 4)}-${d.slice(4, 10)}-${d.slice(10)}` : (d.match(/.{1,4}/g) ?? [d]).join('-')
export const formatCardNumber = (digits: string) => group(digits)
// 앞 6 · 뒤 4만 남기고 가린다 — 9410-61**-****-7071
export function maskCardNumber(digits: string): string {
  const d = digitsOf(digits)
  const m = d.split('').map((c, i) => (i < 6 || i >= d.length - 4 ? c : '*')).join('')
  return group(m)
}
// 검증 숫자(룬) — 오타 확인용. 틀려도 저장은 막지 않고 한 번 더 묻는다.
export function luhnOk(digits: string): boolean {
  let sum = 0, alt = false
  for (let i = digits.length - 1; i >= 0; i--) {
    let n = Number(digits[i]); if (alt) { n *= 2; if (n > 9) n -= 9 }
    sum += n; alt = !alt
  }
  return digits.length > 0 && sum % 10 === 0
}
// 유효기간: 'MM/YY' 로 정리. 형식이 아니면 null.
export function normalizeExpiry(raw: string): string | null {
  const d = digitsOf(raw)
  if (d.length !== 4) return null
  const mm = Number(d.slice(0, 2))
  if (mm < 1 || mm > 12) return null
  return `${d.slice(0, 2)}/${d.slice(2)}`
}
export function expiryPassed(mmYY: string, today = new Date()): boolean {
  const [mm, yy] = mmYY.split('/').map(Number)
  const y = 2000 + yy
  return y < today.getFullYear() || (y === today.getFullYear() && mm < today.getMonth() + 1)
}
const vkeyOf = (vendorId: string, raw: string) => createHash('sha256').update(`${vendorId}|${raw}`).digest('hex').slice(0, 20)
export const cardDisplayName = (c: Pick<CardRow, 'owner' | 'label'>) => c.label?.trim() || (c.owner === 'vendor' ? '지점 카드' : '개인 카드')

interface DbCard {
  id: string; vendor_id: string | null; contact_id: string | null; card_key: string; card_masked: string
  number_enc: string | null; expiry_enc: string | null; label: string | null; is_active: boolean
  created_by_name: string | null; created_at: string | null
}
const CARD_COLS = 'id, vendor_id, contact_id, card_key, card_masked, number_enc, expiry_enc, label, is_active, created_by_name, created_at'

function toRow(c: DbCard, ownerName: string, view: CardView, sales?: Map<string, { n: number; last: string | null }>): CardRow {
  const s = sales?.get(c.card_key)
  return {
    id: c.id, vkey: null, owner: c.vendor_id ? 'vendor' : 'contact', owner_id: (c.vendor_id ?? c.contact_id) as string, owner_name: ownerName,
    label: c.label, masked: view === 'none' ? null : c.card_masked, has_number: !!c.number_enc, has_expiry: !!c.expiry_enc, is_active: c.is_active,
    sales_count: sales ? (s?.n ?? 0) : null, last_sale: s?.last ?? null, created_by_name: c.created_by_name, created_at: c.created_at,
  }
}

// ── 목록: 매출처 상세 ────────────────────────────────
export interface VendorCardsResult {
  ready: boolean
  cards: CardRow[]
  invoice_email: string | null
  billing: { id: string; name: string; invoice_email: string | null } | null
  contacts: { id: string; label: string }[]     // 이 지점의 현재 담당자(고객 카드로 등록할 때 고르는 목록)
  individual: boolean                           // 개인 고객 전용 매출처 — 카드는 고객에게만 붙인다
}
export async function listVendorCards(admin: SupabaseClient, vendorId: string, view: CardView): Promise<VendorCardsResult | { error: string }> {
  const { data: v, error: vErr } = await admin.from('vendors').select('*').eq('id', vendorId).maybeSingle()
  if (vErr || !v) return { error: vErr?.message ?? '매출처를 찾을 수 없습니다.' }
  const ready122 = 'invoice_email' in (v as Record<string, unknown>)

  const { data: asg } = await admin.from('contact_assignments')
    .select('contact_id, title, contacts(name)').eq('vendor_id', vendorId).is('ended_at', null)
  const individualContact = ((v as Record<string, unknown>).individual_contact_id as string | null) ?? null
  const contactName = new Map<string, string>()
  for (const a of asg ?? []) contactName.set(a.contact_id as string, contactLabel(((a.contacts as { name?: string } | null)?.name) ?? '', (a.title as string | null) ?? null))
  if (individualContact && !contactName.has(individualContact)) {
    const { data: ic } = await admin.from('contacts').select('name').eq('id', individualContact).maybeSingle()
    if (ic) contactName.set(individualContact, contactLabel(ic.name as string, null))
  }
  const contactIds = Array.from(contactName.keys())

  let billing: VendorCardsResult['billing'] = null
  const billingId = ((v as Record<string, unknown>).billing_vendor_id as string | null) ?? null
  if (billingId) {
    const { data: b } = await admin.from('vendors').select('*').eq('id', billingId).maybeSingle()
    if (b) billing = { id: b.id as string, name: b.name as string, invoice_email: ((b as Record<string, unknown>).invoice_email as string | null) ?? null }
  }
  const base = {
    invoice_email: ((v as Record<string, unknown>).invoice_email as string | null) ?? null, billing,
    contacts: contactIds.map(id => ({ id, label: contactName.get(id)! })), individual: !!individualContact,
  }

  const own = await admin.from('customer_cards').select(CARD_COLS).eq('vendor_id', vendorId)
  if (own.error) return isMissing122(own.error.message) ? { ready: false, cards: [], ...base } : { error: own.error.message }
  let ofContacts: DbCard[] = []
  if (contactIds.length) {
    const r = await admin.from('customer_cards').select(CARD_COLS).in('contact_id', contactIds)
    if (r.error) return { error: r.error.message }
    ofContacts = (r.data ?? []) as DbCard[]
  }
  // 이 매출처에 연결된 카드매출을 대조 키로 묶는다
  const salesR = await fetchAllRows<{ card_number: string | null; tx_date: string | null }>((f, t) =>
    admin.from('card_sales').select('card_number, tx_date').eq('vendor_id', vendorId).order('id').range(f, t))
  const sales = new Map<string, { n: number; last: string | null }>()
  if (!('error' in salesR)) for (const s of salesR.data) {
    const k = cardNumberKey(s.card_number); if (!k) continue
    const cur = sales.get(k) ?? { n: 0, last: null }
    cur.n += 1; if (s.tx_date && (!cur.last || s.tx_date > cur.last)) cur.last = s.tx_date
    sales.set(k, cur)
  }
  const rows: CardRow[] = [
    ...((own.data ?? []) as DbCard[]).map(c => toRow(c, v.name as string, view, sales)),
    ...ofContacts.map(c => toRow(c, contactName.get(c.contact_id as string) ?? '고객', view, sales)),
  ]
  // 매출처에 가려진 번호만 있는 것(자동 연결용) — 카드 줄이 없는 번호만
  const known = new Set(((own.data ?? []) as DbCard[]).map(c => c.card_key))
  for (const raw of ((v.card_numbers as string[] | null) ?? [])) {
    const k = cardNumberKey(raw)
    if (k && known.has(k)) continue
    const s = k ? sales.get(k) : undefined
    rows.push({
      id: null, vkey: vkeyOf(vendorId, raw), owner: 'vendor', owner_id: vendorId, owner_name: v.name as string, label: null,
      masked: view === 'none' ? null : raw, has_number: false, has_expiry: false, is_active: true,
      sales_count: s?.n ?? 0, last_sale: s?.last ?? null, created_by_name: null, created_at: null,
    })
  }
  const keepV = await loadKeep(admin, rows.map(r => r.id))
  for (const r of rows) if (r.id) Object.assign(r, keepFields(keepV.get(r.id), r.has_number))
  rows.sort((a, b) => Number(b.is_active) - Number(a.is_active) || (a.owner === b.owner ? 0 : a.owner === 'vendor' ? -1 : 1)
    || Number(b.has_number) - Number(a.has_number) || String(a.created_at ?? '').localeCompare(String(b.created_at ?? '')))
  return { ready: ready122, cards: rows, ...base }
}

// ── 목록: 고객(담당자) 상세 ──────────────────────────
export async function listContactCards(admin: SupabaseClient, contactId: string, view: CardView): Promise<{ ready: boolean; cards: CardRow[]; contact_label: string } | { error: string }> {
  const { data: c } = await admin.from('contacts').select('id, name').eq('id', contactId).maybeSingle()
  if (!c) return { error: '담당자를 찾을 수 없습니다.' }
  const { data: a } = await admin.from('contact_assignments').select('title, is_representative, started_at').eq('contact_id', contactId).is('ended_at', null).limit(1)
  const label = contactLabel(c.name as string, (a?.[0]?.title as string | null) ?? null)
  const r = await admin.from('customer_cards').select(CARD_COLS).eq('contact_id', contactId).order('created_at')
  if (r.error) return isMissing122(r.error.message) ? { ready: false, cards: [], contact_label: label } : { error: r.error.message }
  const rows = ((r.data ?? []) as DbCard[]).map(x => toRow(x, label, view))
  const keepC = await loadKeep(admin, rows.map(x => x.id))
  for (const x of rows) if (x.id) Object.assign(x, keepFields(keepC.get(x.id), x.has_number))
  rows.sort((x, y) => Number(y.is_active) - Number(x.is_active))
  return { ready: true, cards: rows, contact_label: label }
}

// ── 등록 ─────────────────────────────────────────────
export interface CardActor { id: string | null; name: string | null }
export interface RegisterInput {
  owner: 'vendor' | 'contact'
  owner_id: string
  number: string
  expiry: string
  label?: string | null
  from: 'vendor' | 'contact' | 'consult' | 'order' | 'payrecord'
  confirm_luhn?: boolean     // 검증 숫자가 틀려도 저장
  allow_dup?: boolean        // 다른 곳에 같은 번호가 있어도 따로 등록
  consent?: boolean          // 고객에게 보관 안내 · 동의를 받음(1315) = 계속 보관. 아니면 이번 결제용 임시 보관(1318 — 3일 · 결제 기록 저장 시 파기)
}
export type RegisterResult =
  | { ok: true; id: string; reused: boolean; filled: boolean; auto_link: boolean; masked_only?: boolean; temp_until?: string | null }
  | { error: string }
  | { confirm: 'luhn'; message: string }
  | { confirm: 'dup'; message: string; elsewhere: string[] }

const ownerNames = async (admin: SupabaseClient, cards: DbCard[]) => {
  const vIds = Array.from(new Set(cards.map(c => c.vendor_id).filter((x): x is string => !!x)))
  const cIds = Array.from(new Set(cards.map(c => c.contact_id).filter((x): x is string => !!x)))
  const [vs, cs] = await Promise.all([
    vIds.length ? admin.from('vendors').select('id, name').in('id', vIds) : Promise.resolve({ data: [] as { id: string; name: string }[] }),
    cIds.length ? admin.from('contacts').select('id, name').in('id', cIds) : Promise.resolve({ data: [] as { id: string; name: string }[] }),
  ])
  const m = new Map<string, string>()
  for (const v of vs.data ?? []) m.set(v.id as string, v.name as string)
  for (const c of cs.data ?? []) m.set(c.id as string, contactLabel(c.name as string, null))
  return m
}
const sameNumber = (c: DbCard, digits: string) => { if (!c.number_enc) return null; const p = decryptPayment(c.number_enc); return p === null ? null : p === digits }

export async function registerCard(admin: SupabaseClient, input: RegisterInput, actor: CardActor): Promise<RegisterResult> {
  if (!encryptionReady()) return { error: '암호화 키(PAYMENT_ENC_KEY)가 서버에 설정돼 있지 않아 카드번호를 저장할 수 없습니다. ERP 담당자에게 알려 주세요.' }
  const digits = digitsOf(input.number)
  if (digits.length !== 16 && digits.length !== 15) return { error: '카드번호는 16자리(아멕스 15자리) 숫자여야 합니다.' }
  const expiry = normalizeExpiry(input.expiry)
  if (!expiry) return { error: '유효기간은 MM/YY 형식으로 입력하세요(예: 08/28).' }
  if (expiryPassed(expiry)) return { error: `유효기간(${expiry})이 이미 지났습니다. 다시 확인해 주세요.` }
  if (!luhnOk(digits) && !input.confirm_luhn) return { confirm: 'luhn', message: '카드번호의 검증 숫자가 맞지 않습니다 — 잘못 적었을 수 있습니다. 번호를 다시 확인해 주세요. 맞다면 그대로 저장할 수 있습니다.' }
  const key = cardNumberKey(digits)!
  const ownerCol = input.owner === 'vendor' ? 'vendor_id' : 'contact_id'
  const label = input.label?.trim() || null

  // 붙일 곳 확인
  type VendorRow = { id: string; name: string; card_numbers: string[] | null; status: string | null }
  let vendor = null as VendorRow | null
  if (input.owner === 'vendor') {
    const { data } = await admin.from('vendors').select('*').eq('id', input.owner_id).maybeSingle()
    if (!data) return { error: '매출처를 찾을 수 없습니다.' }
    if (data.status === 'merged') return { error: `'${data.name}'은(는) 다른 매출처로 합쳐졌습니다. 화면을 새로 고쳐 주세요.` }
    if ((data as Record<string, unknown>).individual_contact_id) return { error: '개인 고객은 지점이 없습니다 — 고객 개인 카드로 등록해 주세요.' }
    vendor = data as unknown as VendorRow
  } else {
    const { data } = await admin.from('contacts').select('id, merged_into_id').eq('id', input.owner_id).maybeSingle()
    if (!data) return { error: '고객(담당자)을 찾을 수 없습니다.' }
    if (data.merged_into_id) return { error: '다른 인물로 합쳐진 담당자입니다. 화면을 새로 고쳐 주세요.' }
  }

  const all = await admin.from('customer_cards').select(CARD_COLS).eq('card_key', key)
  if (all.error) return { error: isMissing122(all.error.message) ? CARDS_MIGRATION_HINT : all.error.message }
  const cards = (all.data ?? []) as DbCard[]
  const mine = cards.filter(c => (input.owner === 'vendor' ? c.vendor_id : c.contact_id) === input.owner_id)
  const stamp = { updated_by_name: actor.name, updated_at: new Date().toISOString() }

  // ① 같은 곳에 같은 번호 → 있는 카드를 쓴다(유효기간 · 별명 갱신, 사용 중지였으면 다시 사용)
  const exact = mine.find(c => sameNumber(c, digits) === true)
  const consent = input.consent === true
  const nowIso = new Date().toISOString()
  const tempUntil = new Date(Date.now() + CARD_TEMP_DAYS * 86400000).toISOString()
  // 계속 보관(동의) = consent_at, 임시 = temp_until(1318). 어느 쪽이든 파기 표시는 지운다
  const keepCols: Record<string, string | null> = consent
    ? { consent_at: nowIso, consent_by_name: actor.name, temp_until: null, purged_at: null, purge_reason: null }
    : { temp_until: tempUntil, purged_at: null, purge_reason: null }
  const no1315 = (m?: string) => !!m && /consent_at|consent_by_name|purged_at|purge_reason/.test(m)
  const no1318 = (m?: string) => !!m && /temp_until/.test(m)
  const full = { card_key: key, card_masked: maskCardNumber(digits), number_enc: encryptPayment(digits), expiry_enc: encryptPayment(expiry) }
  const maskedFields = { card_key: key, card_masked: maskCardNumber(digits) }
  // 저장 — 1318(임시 기한 칸)이 없는 환경: 동의분은 그 칸만 빼고, 임시분은 기한을 남길 수 없으므로 전처럼 가려진 번호만 저장한다
  //        1315 도 없는 환경(동의 칸 없음): 전체 번호를 그대로 저장하던 옛 동작
  type Saved = { error: string } | { id: string; maskedOnly: boolean }
  const save = async (write: (cols: Record<string, unknown>) => PromiseLike<{ data: { id: string } | null; error: { message: string } | null }>, base: Record<string, unknown>): Promise<Saved> => {
    let r = await write({ ...base, ...full, ...keepCols })
    if (!r.error) return { id: r.data!.id, maskedOnly: false }
    if (no1318(r.error.message)) {
      const { temp_until: _t, ...rest } = keepCols; void _t
      r = consent ? await write({ ...base, ...full, ...rest }) : await write({ ...base, ...maskedFields })
      if (!r.error) return { id: r.data!.id, maskedOnly: !consent }
    }
    if (r.error && no1315(r.error.message)) {
      r = await write({ ...base, ...(consent ? full : maskedFields) })
      if (!r.error) return { id: r.data!.id, maskedOnly: !consent }
    }
    return { error: isMissing122(r.error!.message) ? CARDS_MIGRATION_HINT : r.error!.message }
  }
  if (exact) {
    const upd = { expiry_enc: encryptPayment(expiry), ...(label ? { label } : {}), is_active: true, ...stamp }
    // 이미 있는 카드: 동의 → 계속 보관으로. 임시로 다시 입력 → 임시 카드면 기한을 다시 3일로, 계속 보관 카드는 그대로 둔다
    const cur = (await loadKeep(admin, [exact.id])).get(exact.id)
    const extra = consent ? keepCols : isTemp(cur, true) ? { temp_until: tempUntil } : {}
    let { error } = await admin.from('customer_cards').update({ ...upd, ...extra }).eq('id', exact.id)
    if (error && (no1315(error.message) || no1318(error.message))) ({ error } = await admin.from('customer_cards').update(upd).eq('id', exact.id))
    if (error) return { error: error.message }
    return { ok: true, id: exact.id, reused: true, filled: false, auto_link: false, temp_until: !consent && isTemp(cur, true) ? tempUntil : null }
  }
  // ② 같은 곳에 가려진 번호만 있던 줄(전체 번호를 지웠거나 받지 않은 카드) → 전체 번호를 채운다
  const maskedOnly = mine.find(c => !c.number_enc)

  // ③ 다른 곳에 같은 번호 → 확인을 받는다
  if (!input.allow_dup) {
    const others = cards.filter(c => !mine.includes(c) && c.is_active && sameNumber(c, digits) !== false)
    const names = await ownerNames(admin, others)
    const elsewhere = others.map(c => names.get((c.vendor_id ?? c.contact_id) as string) ?? '다른 곳')
    // 다른 매출처에 가려진 번호로만 있는 경우(자동 연결용)
    const { data: vs } = await admin.from('vendors').select('id, name, card_numbers').neq('status', 'merged').not('card_numbers', 'eq', '{}')
    for (const o of vs ?? []) {
      if (input.owner === 'vendor' && o.id === input.owner_id) continue
      if (((o.card_numbers as string[] | null) ?? []).some(n => cardNumberKey(n) === key) && !elsewhere.includes(o.name as string)) elsewhere.push(o.name as string)
    }
    if (elsewhere.length) {
      return { confirm: 'dup', elsewhere, message: `같은 카드(앞 6 · 뒤 4가 같은 번호)가 ${elsewhere.join(', ')}에 이미 있습니다. 여기에도 따로 등록하면 이 카드로 결제된 카드매출은 어느 쪽인지 알 수 없어 자동으로 매출처에 연결하지 않습니다(사람이 고릅니다).` }
    }
  }

  let saved: Saved
  if (maskedOnly) {
    saved = await save(cols => admin.from('customer_cards').update(cols).eq('id', maskedOnly.id).select('id').single(), { ...(label ? { label } : {}), is_active: true, ...stamp })
  } else {
    const hadVirtual = !!vendor && (vendor.card_numbers ?? []).some(n => cardNumberKey(n) === key)
    saved = await save(cols => admin.from('customer_cards').insert(cols).select('id').single(), {
      [ownerCol]: input.owner_id, label, created_by: actor.id, created_by_name: actor.name,
      created_from: hadVirtual ? 'existing' : input.from, updated_by_name: actor.name,
    })
  }
  if ('error' in saved) return { error: saved.error }
  // 지점 카드: 가려진 번호를 매출처의 자동 연결 목록에도 둔다(다른 매출처에 같은 번호가 없을 때만)
  let autoLink = false
  if (vendor) autoLink = await ensureAutoLink(admin, vendor.id, full.card_masked, key)
  return { ok: true, id: saved.id, reused: false, filled: !saved.maskedOnly && !!maskedOnly, auto_link: autoLink, masked_only: saved.maskedOnly, temp_until: !consent && !saved.maskedOnly ? tempUntil : null }
}

// ── 임시 보관 카드 파기 (1318, 2026-12-08 사용자 결정) ─────────────────────────────
// 이번 결제에만 쓰는 카드는 목적이 끝나면 전체 번호 · 유효기간을 바로 지운다(가려진 번호는 남김).
//   reason: paid = 그 카드로 결제 기록 저장 / request_canceled = 그 카드를 건 결제 진행 요청 취소 / temp_expired = 3일 지남(크론)
//   같은 카드가 다른 진행 중인 결제 진행 요청에도 걸려 있으면 지우지 않는다(그 요청이 끝나거나 기한이 올 때까지).
//   skipOrderIds = 방금 결제 기록을 남긴 주문 — 그 주문을 가리키는 요청은 '다른 요청'으로 세지 않는다. skipRequestId = 방금 취소한 요청.
export async function purgeTempCard(admin: SupabaseClient, cardId: string | null | undefined, reason: 'paid' | 'request_canceled',
  opts: { skipOrderIds?: string[]; skipRequestId?: string } = {}): Promise<{ purged: boolean }> {
  if (!cardId) return { purged: false }
  const { data: c, error } = await admin.from('customer_cards').select('id, number_enc, consent_at, temp_until').eq('id', cardId).maybeSingle()
  if (error || !c || !c.number_enc || !c.temp_until || c.consent_at) return { purged: false }   // 임시 카드가 아니거나 1318 미적용
  const { data: reqs } = await admin.from('work_requests').select('id, status, refs:work_request_refs(ref_type, ref_id)').eq('card_id', cardId).eq('kind', 'payment')
  const skip = new Set(opts.skipOrderIds ?? [])
  const stillOpen = ((reqs ?? []) as unknown as { id: string; status: string; refs: { ref_type: string; ref_id: string }[] | null }[]).some(r =>
    r.id !== opts.skipRequestId && r.status !== 'completed' && r.status !== 'canceled' && !(r.refs ?? []).some(x => skip.has(x.ref_id)))
  if (stillOpen) return { purged: false }
  // 상담에서 정해 둔 결제 진행 요청(주문 전환 전 대기)이 이 카드를 쓰면 지우지 않는다 (713, 2026-12-10 사용자 결정)
  if ((await pendingPayCardIds(admin)).has(cardId)) return { purged: false }
  const { error: ue } = await admin.from('customer_cards').update({ number_enc: null, expiry_enc: null, temp_until: null, purged_at: new Date().toISOString(), purge_reason: reason }).eq('id', cardId)
  return { purged: !ue }
}
// 기한이 지난 임시 카드 — 아침 크론
//   예외(713, 2026-12-10 사용자 결정): 상담에서 정해 둔 결제 진행 요청이 주문 전환을 기다리는 동안은 기한이 지나도 지우지 않는다
//   — 상담이 전환 · 종결 · 삭제되면 다음 아침에 지워진다.
async function purgeExpiredTemp(admin: SupabaseClient, now = new Date()): Promise<number> {
  const { data: due, error: dErr } = await admin.from('customer_cards').select('id')
    .lt('temp_until', now.toISOString()).is('consent_at', null).not('number_enc', 'is', null).limit(1000)
  if (dErr || !due?.length) return 0
  const hold = await pendingPayCardIds(admin)
  const ids = due.map(c => c.id as string).filter(id => !hold.has(id))
  let n = 0
  for (let i = 0; i < ids.length; i += 150) {
    const { data, error } = await admin.from('customer_cards').update({ number_enc: null, expiry_enc: null, temp_until: null, purged_at: now.toISOString(), purge_reason: 'temp_expired' })
      .in('id', ids.slice(i, i + 150)).lt('temp_until', now.toISOString()).is('consent_at', null).not('number_enc', 'is', null).select('id')
    if (!error) n += (data ?? []).length
  }
  return n
}

// ── 자동 파기 (1315, 2026-12-07 사용자 결정) ─────────────────────────────
// 유효기간이 지났거나 마지막 사용 후 CARD_KEEP_DAYS 가 지난 카드는 전체 번호 · 유효기간 암호문을 지우고 가려진 번호만 남긴다.
// 마지막 사용 = 등록일 · 보관 동의일 · 상담일지/주문서에 연결한 날 · 결제 기록 결제일 · 카드 매출 원본 승인일(같은 앞 6 · 뒤 4) 중 가장 늦은 날.
// 매일 아침 크론(/api/push/cron)이 부른다. 1315 미적용이면 아무것도 하지 않는다(파기 표시를 남길 수 없으므로).
export const CARD_KEEP_DAYS = 365
export async function purgeStaleCards(admin: SupabaseClient, today = new Date()): Promise<{ checked: number; expired: number; unused: number; temp?: number } | { skipped: string }> {
  const temp = await purgeExpiredTemp(admin, today)   // 임시 보관 기한(1318) — 1318 미적용이면 0
  const { data, error } = await admin.from('customer_cards').select('id, card_key, number_enc, expiry_enc, created_at, consent_at, purged_at').not('number_enc', 'is', null)
  if (error) return { skipped: error.message }
  const cards = (data ?? []) as { id: string; card_key: string; expiry_enc: string | null; created_at: string; consent_at: string | null }[]
  if (!cards.length) return { checked: 0, expired: 0, unused: 0, temp }
  const last = new Map<string, string>()   // card id → 마지막 사용일(YYYY-MM-DD)
  const bump = (id: string, d: unknown) => { const s = d ? String(d).slice(0, 10) : ''; if (s && s > (last.get(id) ?? '')) last.set(id, s) }
  for (const c of cards) { bump(c.id, c.created_at); bump(c.id, c.consent_at) }
  const ids = cards.map(c => c.id)
  for (let i = 0; i < ids.length; i += 150) {
    const ch = ids.slice(i, i + 150)
    const [rec, ord, con] = await Promise.all([
      admin.from('order_payment_records').select('card_id, pay_date').in('card_id', ch),
      admin.from('erp_orders').select('card_id, order_date').in('card_id', ch),
      admin.from('erp_consultations').select('card_id, consult_date').in('card_id', ch),
    ])
    for (const r of rec.data ?? []) bump(r.card_id as string, r.pay_date)
    for (const r of ord.data ?? []) bump(r.card_id as string, r.order_date)
    for (const r of con.data ?? []) bump(r.card_id as string, r.consult_date)
  }
  // 카드 매출 원본 — 보관 기간 안의 승인만 본다(그 전 것은 판정에 영향 없음)
  const since = new Date(today.getTime() - CARD_KEEP_DAYS * 86400000).toISOString().slice(0, 10)
  const byKey = new Map<string, string[]>()
  for (const c of cards) byKey.set(c.card_key, [...(byKey.get(c.card_key) ?? []), c.id])
  const cs = await fetchAllRows<{ card_number: string | null; tx_date: string }>((f, t) =>
    admin.from('card_sales').select('card_number, tx_date').eq('transaction_type', 'approval').gte('tx_date', since).range(f, t))
  if (!('error' in cs)) for (const s of cs.data) { const k = cardNumberKey(s.card_number); for (const id of (k ? byKey.get(k) ?? [] : [])) bump(id, s.tx_date) }

  let expired = 0, unused = 0
  for (const c of cards) {
    const exp = c.expiry_enc ? decryptPayment(c.expiry_enc) : null
    const reason = exp && expiryPassed(exp, today) ? 'expired' : (last.get(c.id) ?? '') < since ? 'unused' : null
    if (!reason) continue
    const { error: ue } = await admin.from('customer_cards').update({ number_enc: null, expiry_enc: null, purged_at: new Date().toISOString(), purge_reason: reason }).eq('id', c.id)
    if (ue) return { skipped: ue.message }   // 1315 미적용 — 표시 없이 지우지 않는다
    if (reason === 'expired') expired++; else unused++
  }
  return { checked: cards.length, expired, unused, temp }
}

// 매출처의 카드매출 자동 연결 목록(vendors.card_numbers)에 가려진 번호를 넣는다. 다른 매출처에 같은 번호가 있으면 넣지 않는다.
async function ensureAutoLink(admin: SupabaseClient, vendorId: string, masked: string, key: string): Promise<boolean> {
  const { data: vs } = await admin.from('vendors').select('id, card_numbers').neq('status', 'merged').not('card_numbers', 'eq', '{}')
  const holders = (vs ?? []).filter(o => ((o.card_numbers as string[] | null) ?? []).some(n => cardNumberKey(n) === key))
  if (holders.some(o => o.id === vendorId)) return true
  if (holders.length) return false
  const { data: v } = await admin.from('vendors').select('card_numbers').eq('id', vendorId).maybeSingle()
  const { error } = await admin.from('vendors').update({ card_numbers: [...((v?.card_numbers as string[] | null) ?? []), masked] }).eq('id', vendorId)
  return !error
}
async function dropAutoLink(admin: SupabaseClient, vendorId: string, key: string) {
  const { data: v } = await admin.from('vendors').select('card_numbers').eq('id', vendorId).maybeSingle()
  const cur = (v?.card_numbers as string[] | null) ?? []
  const next = cur.filter(n => cardNumberKey(n) !== key)
  if (next.length !== cur.length) await admin.from('vendors').update({ card_numbers: next }).eq('id', vendorId)
}

// ── 수정 · 사용 중지 · 붙은 곳 바꾸기 ────────────────
export async function updateCard(admin: SupabaseClient, id: string,
  patch: { label?: string | null; expiry?: string; owner?: 'vendor' | 'contact'; owner_id?: string }, actor: CardActor): Promise<{ ok: true } | { error: string }> {
  const { data: c, error } = await admin.from('customer_cards').select(CARD_COLS).eq('id', id).maybeSingle()
  if (error || !c) return { error: error?.message ?? '카드를 찾을 수 없습니다.' }
  const upd: Record<string, unknown> = { updated_by_name: actor.name, updated_at: new Date().toISOString() }
  if (patch.label !== undefined) upd.label = patch.label?.trim() || null
  if (patch.expiry !== undefined && patch.expiry.trim()) {
    const e = normalizeExpiry(patch.expiry)
    if (!e) return { error: '유효기간은 MM/YY 형식으로 입력하세요(예: 08/28).' }
    if (expiryPassed(e)) return { error: `유효기간(${e})이 이미 지났습니다.` }
    upd.expiry_enc = encryptPayment(e)
  }
  if (patch.owner && patch.owner_id) {
    const cur = c as DbCard
    const same = (patch.owner === 'vendor' ? cur.vendor_id : cur.contact_id) === patch.owner_id
    if (!same) {
      if (patch.owner === 'vendor') {
        const { data: v } = await admin.from('vendors').select('*').eq('id', patch.owner_id).maybeSingle()
        if (!v || v.status === 'merged') return { error: '옮길 매출처를 찾을 수 없습니다.' }
        if ((v as Record<string, unknown>).individual_contact_id) return { error: '개인 고객은 지점이 없습니다 — 고객 개인 카드로 두세요.' }
      } else {
        const { data: p } = await admin.from('contacts').select('id, merged_into_id').eq('id', patch.owner_id).maybeSingle()
        if (!p || p.merged_into_id) return { error: '옮길 고객(담당자)을 찾을 수 없습니다.' }
      }
      upd.vendor_id = patch.owner === 'vendor' ? patch.owner_id : null
      upd.contact_id = patch.owner === 'contact' ? patch.owner_id : null
    }
  }
  const { error: uErr } = await admin.from('customer_cards').update(upd).eq('id', id)
  if (uErr) return { error: uErr.message }
  return { ok: true }
}

export async function setCardActive(admin: SupabaseClient, id: string, active: boolean, actor: CardActor): Promise<{ ok: true } | { error: string }> {
  const { data: c, error } = await admin.from('customer_cards').select(CARD_COLS).eq('id', id).maybeSingle()
  if (error || !c) return { error: error?.message ?? '카드를 찾을 수 없습니다.' }
  const card = c as DbCard
  const { error: uErr } = await admin.from('customer_cards').update({ is_active: active, updated_by_name: actor.name, updated_at: new Date().toISOString() }).eq('id', id)
  if (uErr) return { error: uErr.message }
  // 지점 카드: 사용 중지하면 카드매출 자동 연결도 멈추고, 다시 쓰면 되살린다
  if (card.vendor_id) { if (active) await ensureAutoLink(admin, card.vendor_id, card.card_masked, card.card_key); else await dropAutoLink(admin, card.vendor_id, card.card_key) }
  return { ok: true }
}

// 매출처에 가려진 번호만 있는 줄(virtual)을 자동 연결 목록에서 뺀다 — 이미 연결된 카드매출은 그대로 둔다.
export async function removeVirtualCard(admin: SupabaseClient, vendorId: string, vkey: string): Promise<{ ok: true } | { error: string }> {
  const { data: v } = await admin.from('vendors').select('card_numbers').eq('id', vendorId).maybeSingle()
  const cur = (v?.card_numbers as string[] | null) ?? []
  const hit = cur.find(n => vkeyOf(vendorId, n) === vkey)
  if (!hit) return { error: '이미 빠진 번호입니다. 화면을 새로 고쳐 주세요.' }
  const { error } = await admin.from('vendors').update({ card_numbers: cur.filter(n => n !== hit) }).eq('id', vendorId)
  return error ? { error: error.message } : { ok: true }
}

// ── 전체 보기(열람 기록) ─────────────────────────────
export async function revealCard(admin: SupabaseClient, id: string, actor: CardActor, screen: string, opts: { noTemp?: boolean } = {}): Promise<{ number: string | null; expiry: string | null } | { error: string }> {
  const { data: c, error } = await admin.from('customer_cards').select(CARD_COLS).eq('id', id).maybeSingle()
  if (error || !c) return { error: error?.message ?? '카드를 찾을 수 없습니다.' }
  const card = c as DbCard
  if (!card.number_enc) {
    const k = (await loadKeep(admin, [id])).get(id)
    return { error: k?.purged_at ? `전체 번호가 지워진 카드입니다(${PURGE_REASON_LABEL[k.purge_reason ?? ''] ?? '파기'}) — 다시 결제하려면 "새 카드 입력"으로 번호를 다시 받으세요.` : '전체 번호가 등록되지 않은 카드입니다.' }
  }
  // 이번 결제용 임시 카드(1318)는 결제 기록에서 결제 카드를 고른 순간에만 보여 준다
  if (opts.noTemp && isTemp((await loadKeep(admin, [id])).get(id), true)) return { error: '이번 결제에만 쓰는 임시 카드입니다 — 전체 번호는 결제 기록에서 결제 카드를 고를 때만 볼 수 있습니다.' }
  const number = decryptPayment(card.number_enc)
  if (number === null) return { error: '복호화하지 못했습니다 — 서버의 암호화 키를 확인해야 합니다. ERP 담당자에게 알려 주세요.' }
  const expiry = card.expiry_enc ? decryptPayment(card.expiry_enc) : null
  const { error: lErr } = await admin.from('customer_card_views').insert({ card_id: id, employee_id: actor.id, employee_name: actor.name, screen })
  if (lErr) return { error: `열람 기록을 남기지 못해 번호를 보여 드리지 않습니다: ${lErr.message}` }
  return { number: formatCardNumber(number), expiry }
}

// ── 계산서 이메일 ────────────────────────────────────
export async function setInvoiceEmail(admin: SupabaseClient, vendorId: string, raw: string): Promise<{ ok: true; email: string | null } | { error: string }> {
  const email = raw.trim() || null
  if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return { error: '이메일 주소 형식이 아닙니다.' }
  const { error } = await admin.from('vendors').update({ invoice_email: email }).eq('id', vendorId)
  if (error) return { error: isMissing122(error.message) ? CARDS_MIGRATION_HINT : error.message }
  return { ok: true, email }
}

// ── 상담일지 · 주문서 · 결제 기록에서 쓰는 목록 (2단계) ──
// 고른 지점의 카드 + 고른 고객의 개인 카드만(사용 중인 것). includeId = 문서에 이미 연결된 카드 — 사용 중지됐거나 붙은 곳이 바뀌었어도 함께 준다.
export interface FormCard {
  id: string; owner: 'vendor' | 'contact'; owner_name: string
  name: string                 // 드롭다운에 보이는 이름(별명 또는 '지점 카드' · '개인 카드')
  masked: string | null        // 보기 단계 none 이면 null
  has_number: boolean; is_active: boolean
  in_scope: boolean            // 지금 고른 지점 · 고객의 카드인가 (false = 이미 연결돼 있던 다른 곳의 카드)
  keep?: CardKeep | null; temp_until?: string | null; purged_at?: string | null; purge_reason?: string | null   // 보관 방식(1318)
}
export interface FormCardsResult {
  ready: boolean
  cards: FormCard[]
  vendor: { id: string; name: string; individual: boolean } | null
  contact: { id: string; label: string } | null
  invoice_email: { value: string; source: 'vendor' | 'billing' | 'contact'; source_name: string } | null
  biz_number: { value: string; source_name: string } | null
}
const formCard = (c: DbCard, ownerName: string, view: CardView, inScope: boolean): FormCard => ({
  id: c.id, owner: c.vendor_id ? 'vendor' : 'contact', owner_name: ownerName,
  name: c.label?.trim() || (c.vendor_id ? '지점 카드' : '개인 카드'),
  masked: view === 'none' ? null : c.card_masked, has_number: !!c.number_enc, is_active: c.is_active, in_scope: inScope,
})

export async function loadFormCards(admin: SupabaseClient, q: { vendorId: string | null; contactId: string | null; includeId?: string | null }, view: CardView): Promise<FormCardsResult | { error: string }> {
  let vendor: FormCardsResult['vendor'] = null
  let vRow: Record<string, unknown> | null = null
  if (q.vendorId) {
    const { data } = await admin.from('vendors').select('*').eq('id', q.vendorId).maybeSingle()
    if (data) { vRow = data as Record<string, unknown>; vendor = { id: data.id as string, name: data.name as string, individual: !!vRow.individual_contact_id } }
  }
  // 개인 고객 전용 매출처는 그 고객이 곧 카드 주인
  const contactId = q.contactId ?? ((vRow?.individual_contact_id as string | null) ?? null)
  let contact: FormCardsResult['contact'] = null
  let contactEmail: string | null = null
  if (contactId) {
    const { data: c } = await admin.from('contacts').select('id, name, email').eq('id', contactId).maybeSingle()
    if (c) {
      let title: string | null = null
      if (vendor) {
        const { data: a } = await admin.from('contact_assignments').select('title').eq('contact_id', contactId).eq('vendor_id', vendor.id).is('ended_at', null).limit(1)
        title = (a?.[0]?.title as string | null) ?? null
      }
      contact = { id: c.id as string, label: contactLabel(c.name as string, title) }
      contactEmail = ((c.email as string | null) ?? '').trim() || null
    }
  }

  // 계산서 이메일: 지점 → 청구처 → 고객 이메일. 사업자등록번호: 청구처(없으면 지점)
  let invoice: FormCardsResult['invoice_email'] = null
  let biz: FormCardsResult['biz_number'] = null
  if (vRow && vendor) {
    const own = ((vRow.invoice_email as string | null) ?? '').trim()
    let bRow: Record<string, unknown> | null = null
    if (vRow.billing_vendor_id) {
      const { data: b } = await admin.from('vendors').select('*').eq('id', vRow.billing_vendor_id as string).maybeSingle()
      bRow = (b as Record<string, unknown> | null) ?? null
    }
    if (own) invoice = { value: own, source: 'vendor', source_name: vendor.name }
    else if (bRow && ((bRow.invoice_email as string | null) ?? '').trim()) invoice = { value: String(bRow.invoice_email).trim(), source: 'billing', source_name: bRow.name as string }
    const bz = ((bRow?.biz_number as string | null) ?? '').trim() || ((vRow.biz_number as string | null) ?? '').trim()
    if (bz) biz = { value: bz, source_name: ((bRow?.biz_number as string | null) ?? '').trim() ? (bRow!.name as string) : vendor.name }
  }
  if (!invoice && contactEmail && contact) invoice = { value: contactEmail, source: 'contact', source_name: contact.label }

  const base = { vendor, contact, invoice_email: invoice, biz_number: biz }
  const ors: string[] = []
  if (vendor && !vendor.individual) ors.push(`vendor_id.eq.${vendor.id}`)
  if (contact) ors.push(`contact_id.eq.${contact.id}`)
  if (q.includeId) ors.push(`id.eq.${q.includeId}`)
  if (!ors.length) return { ready: true, cards: [], ...base }
  const r = await admin.from('customer_cards').select(CARD_COLS).or(ors.join(',')).order('created_at')
  if (r.error) return isMissing122(r.error.message) ? { ready: false, cards: [], ...base } : { error: r.error.message }
  const rows = (r.data ?? []) as DbCard[]
  const names = await ownerNames(admin, rows.filter(c => !(vendor && c.vendor_id === vendor.id) && !(contact && c.contact_id === contact.id)))
  const cards = rows
    .map(c => {
      const mineV = !!vendor && !vendor.individual && c.vendor_id === vendor.id, mineC = !!contact && c.contact_id === contact.id
      const inScope = mineV || mineC
      return formCard(c, mineV ? vendor!.name : mineC ? contact!.label : names.get((c.vendor_id ?? c.contact_id) as string) ?? '다른 곳', view, inScope)
    })
    .filter(c => (c.in_scope && c.is_active) || c.id === q.includeId)
  const keepF = await loadKeep(admin, cards.map(c => c.id))
  for (const c of cards) Object.assign(c, keepFields(keepF.get(c.id), c.has_number))
  return { ready: true, cards, ...base }
}

// 문서(주문 상세 · 출력 양식)에 보여 줄 카드 한 줄
export async function cardBrief(admin: SupabaseClient, cardId: string | null | undefined, view: CardView): Promise<FormCard | null> {
  if (!cardId) return null
  const { data, error } = await admin.from('customer_cards').select(CARD_COLS).eq('id', cardId).maybeSingle()
  if (error || !data) return null
  const c = data as DbCard
  const names = await ownerNames(admin, [c])
  const fc = formCard(c, names.get((c.vendor_id ?? c.contact_id) as string) ?? '', view, true)
  return Object.assign(fc, keepFields((await loadKeep(admin, [c.id])).get(c.id), fc.has_number))
}
// 화면 · 출력에 쓰는 한 줄 글자 — '지점 공용 9410-61**-****-7071' / 번호 비공개 계정은 이름만
export const cardLine = (c: Pick<FormCard, 'name' | 'masked' | 'owner' | 'owner_name' | 'is_active'>) =>
  [c.owner === 'contact' && c.owner_name ? `${c.owner_name} ${c.name}` : c.name, c.masked ?? '(번호 비공개)', c.is_active ? '' : '(사용 중지)'].filter(Boolean).join(' ')
// 문서에 저장하려는 card_id 가 실제 카드인지만 확인(없는 값이면 null)
export async function existingCardId(admin: SupabaseClient, raw: unknown): Promise<string | null> {
  const id = typeof raw === 'string' && /^[0-9a-f-]{36}$/i.test(raw) ? raw : null
  if (!id) return null
  const { data, error } = await admin.from('customer_cards').select('id').eq('id', id).maybeSingle()
  return !error && data ? id : null
}

// ── 결제 기록 · 결제 매칭 (3단계) ─────────────────────
// 카드 id → 대조 키(앞6|뒤4) · 뒤 4자리 · 이름. 대조 키는 서버 안에서만 쓴다(화면으로 내려보내지 않는다 — 번호 비공개 계정에 앞자리가 새지 않게).
export async function loadCardKeys(admin: SupabaseClient, ids: (string | null | undefined)[]): Promise<Map<string, { key: string; tail: string; name: string }>> {
  const out = new Map<string, { key: string; tail: string; name: string }>()
  const uniq = Array.from(new Set(ids.filter((x): x is string => !!x)))
  for (let i = 0; i < uniq.length; i += 150) {
    const { data, error } = await admin.from('customer_cards').select('id, vendor_id, card_key, label').in('id', uniq.slice(i, i + 150))
    if (error) return out   // 122 미적용 등 — 카드 연결 없이 지금처럼 뒤 4자리로만 본다
    for (const c of data ?? []) out.set(c.id as string, { key: c.card_key as string, tail: String(c.card_key).split('|')[1] ?? '', name: ((c.label as string | null) ?? '').trim() || (c.vendor_id ? '지점 카드' : '개인 카드') })
  }
  return out
}

// 카드매출 자동 연결용: 대조 키 → 매출처. 올릴 때(카드 내역 업로드) 이 표로 매출처를 붙인다.
//  - 매출처에 쌓인 가려진 번호(vendors.card_numbers) + 등록 카드(사용 중) 모두 본다.
//  - 지점 카드 → 그 지점. 고객 개인 카드 → 그 고객의 현재 소속 지점(한 곳일 때만) 또는 개인 고객 전용 매출처.
//  - 한 번호가 두 매출처로 풀리면 자동으로 붙이지 않는다(ambiguous) — 임의로 한쪽에 붙던 문제를 없앤다. 사람이 '카드번호 매출처 연결' · 주문 매칭에서 정한다.
export async function loadCardVendorMap(admin: SupabaseClient): Promise<{ byKey: Map<string, string>; ambiguous: Set<string> }> {
  const hits = new Map<string, Set<string>>()
  const add = (key: string | null, vendorId: string | null | undefined) => { if (!key || !vendorId) return; const s = hits.get(key) ?? new Set<string>(); s.add(vendorId); hits.set(key, s) }
  const vs = await fetchAllRows<{ id: string; card_numbers: string[] | null; individual_contact_id?: string | null }>((f, t) =>
    admin.from('vendors').select('*').eq('status', 'active').order('id').range(f, t))
  const active = new Set<string>(); const individualOf = new Map<string, string>()
  if (!('error' in vs)) for (const v of vs.data) {
    active.add(v.id)
    if (v.individual_contact_id) individualOf.set(v.individual_contact_id, v.id)
    for (const n of v.card_numbers ?? []) add(cardNumberKey(n), v.id)
  }
  const cards = await fetchAllRows<{ vendor_id: string | null; contact_id: string | null; card_key: string }>((f, t) =>
    admin.from('customer_cards').select('vendor_id, contact_id, card_key').eq('is_active', true).order('id').range(f, t))
  if (!('error' in cards)) {
    const contactIds = Array.from(new Set(cards.data.map(c => c.contact_id).filter((x): x is string => !!x)))
    const vendorsOfContact = new Map<string, Set<string>>()
    for (let i = 0; i < contactIds.length; i += 150) {
      const { data } = await admin.from('contact_assignments').select('contact_id, vendor_id').in('contact_id', contactIds.slice(i, i + 150)).is('ended_at', null)
      for (const a of data ?? []) { if (!active.has(a.vendor_id as string)) continue; const s = vendorsOfContact.get(a.contact_id as string) ?? new Set<string>(); s.add(a.vendor_id as string); vendorsOfContact.set(a.contact_id as string, s) }
    }
    for (const c of cards.data) {
      if (c.vendor_id) { if (active.has(c.vendor_id)) add(c.card_key, c.vendor_id); continue }
      if (!c.contact_id) continue
      const own = individualOf.get(c.contact_id)
      const where = vendorsOfContact.get(c.contact_id) ?? new Set<string>()
      if (own) add(c.card_key, own)
      else if (where.size === 1) add(c.card_key, Array.from(where)[0])
      else if (where.size > 1) for (const v of Array.from(where)) add(c.card_key, v)   // 두 지점 소속 — 어느 지점인지 모르니 보류
    }
  }
  const byKey = new Map<string, string>(); const ambiguous = new Set<string>()
  for (const [k, s] of Array.from(hits)) { if (s.size === 1) byKey.set(k, Array.from(s)[0]); else ambiguous.add(k) }
  return { byKey, ambiguous }
}
