import type { SupabaseClient } from '@supabase/supabase-js'
import { fetchAllRows } from '@/lib/fetch-all-rows'
import { ensureAlias } from '@/lib/orders-portal'
import { linkVendorPick } from '@/lib/purchase-vendor-check'
import { createPurchaseVendor } from '@/lib/purchase-vendor-create'
import { PICK_KIND_LABEL, findVendorPick, similarVendorPicks, vendorExempt, vendorKey, type PurchaseVendorPick } from '@/lib/purchase-vendor-pick'
import type { ImportVendorChoice, ImportNewVendor } from '@/lib/product-import-choice'

// 원가표 업로드 — 목록에 없는 매입처 처리 (2026-12-29 사용자 결정, 시안 docs/mockups/원가표업로드_새매입처등록_시안.html)
// 검사 모드에서 목록에 없는 곳을 알려 주고, 실제 업로드에서는 화면에서 고른 대로 등록 · 기존 매입처로 바꾸기 · 이름만 저장을 한다.

export interface ImportVendorInfo { mgr: string | null; tel: string | null; email: string | null }
interface ImportRow { item_name: string; purchase_vendor_name: string | null }

type VendorLite = { id: string; name: string; type: string | null; purchase_kind: string | null; is_active: boolean | null; group_id: string | null }

/** '-' · 자리 채움 0/1 은 매입처가 아니다 */
export const importVendorName = (s: string | null) => (s && !/^([-–—.]+|[01])$/.test(s) ? s : null)

/** 파일의 매입처 글자 → 목록의 글자(법인 표기 · 띄어쓰기만 다른 것 포함) + 목록에 없는 글자 */
export function splitImportVendors(picks: PurchaseVendorPick[], rows: ImportRow[]) {
  const listed = new Map<string, PurchaseVendorPick>()
  const missing = new Map<string, number>()
  for (const r of rows) {
    const n = r.purchase_vendor_name
    if (!n) continue
    const hit = listed.get(n) ?? findVendorPick(picks, n)
    if (hit) listed.set(n, hit)
    else if (!vendorExempt(r)) missing.set(n, (missing.get(n) ?? 0) + 1)
  }
  return { listed, missing }
}

/** 확인 창에 보여 줄 '목록에 없는 매입처' */
export async function describeMissing(
  admin: SupabaseClient, picks: PurchaseVendorPick[], missing: Map<string, number>, info: Map<string, ImportVendorInfo>,
): Promise<{ data: ImportNewVendor[] } | { error: string }> {
  if (!missing.size) return { data: [] }
  const names = Array.from(missing.keys())
  const all = await fetchAllRows<VendorLite>((f, t) => admin.from('vendors').select('id, name, type, purchase_kind, is_active, group_id')
    .neq('status', 'merged').order('id').range(f, t))
  if ('error' in all) return { error: all.error }
  // 이름이 이미 다른(사용하지 않는) 매입처에 연결된 별칭 — 새로 등록하면 별칭이 엉킨다
  const taken = new Set<string>()
  for (let i = 0; i < names.length; i += 100) {
    const { data, error } = await admin.from('erp_vendor_aliases').select('erp_name, vendor_id')
      .eq('alias_type', 'purchase').in('erp_name', names.slice(i, i + 100)).not('vendor_id', 'is', null)
    if (error) return { error: error.message }
    for (const a of data ?? []) taken.add(a.erp_name as string)
  }
  const keyed = all.data.map(v => ({ v, k: vendorKey(v.name) }))
  return {
    data: names.map(name => {
      const key = vendorKey(name)
      const same = keyed.find(x => x.k === key && !x.v.group_id)?.v
      const similar = similarVendorPicks(picks, name)
      const shown = new Set(similar.map(s => s.vendor_id))
      // 목록에는 없지만 이름이 겹치는 거래처(매출처 등) — createPurchaseVendor 의 비슷한 이름 확인과 같은 기준
      const others = key.length < 2 ? [] : keyed
        .filter(x => x.v.id !== same?.id && !shown.has(x.v.id) && x.k.length >= 2 && (x.k.includes(key) || key.includes(x.k)))
        .slice(0, 5).map(x => x.v.name)
      const blocked = same?.is_active === false || (!same && taken.has(name))
        ? '사용하지 않는 매입처로 표시된 이름입니다. 다시 쓰려면 매입처 관리 담당에게 요청해 주세요.' : null
      const note = blocked || !same ? null
        : same.type === 'customer' ? '매출처로 등록된 곳입니다. 등록하면 매입처로도 씁니다.'
        : `이미 있는 거래처입니다${same.purchase_kind ? `(${PICK_KIND_LABEL[same.purchase_kind] ?? same.purchase_kind})` : ''}. 등록하면 이 거래처에 연결하고 구분은 그대로 둡니다.`
      const c = info.get(name)
      return {
        name, count: missing.get(name) ?? 0,
        contact: [c?.mgr, c?.tel, c?.email].filter(Boolean).join(' / ') || null,
        similar: similar.map(s => s.name), others, note, blocked,
      }
    }),
  }
}

export interface ApplyResult {
  rename: Map<string, PurchaseVendorPick>     // 파일의 글자 → 저장할 매입처
  fillOnly: Set<string>                       // 이미 있던 거래처에 연결된 곳(저장할 글자) — 빈 연락 정보만 채운다
  registered: PurchaseVendorPick[]
  used: string[]
  later: string[]
  errors: Record<string, string>
}

/** 고른 대로 처리. 쓰기 전에 전부 검사하고, 문제가 있으면 아무것도 하지 않는다. */
export async function applyVendorChoices(
  admin: SupabaseClient, picks: PurchaseVendorPick[], names: string[],
  choices: Record<string, ImportVendorChoice | undefined>, canRegister: boolean,
): Promise<ApplyResult> {
  const out: ApplyResult = { rename: new Map(), fillOnly: new Set(), registered: [], used: [], later: [], errors: {} }
  const targets = new Map<string, PurchaseVendorPick>()
  for (const name of names) {
    const c = Object.prototype.hasOwnProperty.call(choices, name) ? choices[name] : undefined
    if (c?.k === 'use') {
      const t = findVendorPick(picks, c.t)
      if (t) targets.set(name, t)
      else out.errors[name] = '쓸 매입처를 목록에서 골라 주세요.'
    } else if (c?.k === 'partner' || c?.k === 'retail') {
      if (!canRegister) out.errors[name] = '아르바이트 계정은 매입처를 등록할 수 없습니다.'
    } else if (c?.k !== 'later') out.errors[name] = '어떻게 할지 골라 주세요.'
  }
  if (Object.keys(out.errors).length) return out

  // 등록은 차례로 — 띄어쓰기만 다른 두 이름이면 두 번째는 앞에서 만든 곳을 다시 쓴다
  for (const name of names) {
    const c = choices[name]!
    if (c.k === 'later') { out.later.push(name); continue }
    if (c.k === 'use') {
      const t = targets.get(name)!
      if (t.vendor_id) await ensureAlias(admin, 'purchase', t.name, t.vendor_id)
      out.rename.set(name, t); out.used.push(name)
      continue
    }
    // 비슷한 이름은 확인 창에서 이미 보여 줬다(force). 담당자 · 연락처 · 이메일은 업로드의 매입처 정보 반영 단계가 넣는다.
    const r = await createPurchaseVendor(admin, { group_name: name, purchase_kind: c.k, force: true }, { picker: true })
    const made = r.json.vendor as { id: string } | undefined
    if (r.status !== 200 || !made) { out.errors[name] = String(r.json.error ?? '등록하지 못했습니다.'); continue }
    const linked = await linkVendorPick(admin, made.id)
    if ('error' in linked) { out.errors[name] = linked.error; continue }
    if (r.json.reused === true && !out.registered.some(p => p.vendor_id === made.id)) out.fillOnly.add(linked.pick.name)
    out.rename.set(name, linked.pick)
    if (!out.registered.some(p => p.vendor_id === made.id)) out.registered.push(linked.pick)
  }
  return out
}
