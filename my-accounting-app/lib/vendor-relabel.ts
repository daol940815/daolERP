import type { SupabaseClient } from '@supabase/supabase-js'
import { ensureAlias, resolveVendorNames } from './orders-portal'
import { fetchAllRows } from './fetch-all-rows'

// ─────────────────────────────────────────────────────────
// 매출처 이름을 바꾸면 주문 · 상담일지의 업체 · 지점 글자도 따라간다 (126, 2026-12-29 사용자 결정)
//
// 주문 · 상담일지는 저장 순간의 글자(bank_name · branch_name)를 따로 갖고 있어, 매출처 이름을 고쳐도 옛 글자로 남았다.
// 사용자 결정: "매출처관리에서 변경하면 기존에 연결되어있던 주문내역, 상담일지에도 기재내용이 변경되게 해야해."
//   - 부르는 곳: 이름이 바뀌는 모든 길 — 정보 수정(지점명) · 지점 이름 변경 · 소속 업체 변경 · 상위 조직 이름 · 주문 표기 옮기기.
//           (합치기는 124의 vendor-merge-relabel.ts 가 병합 기록 단위로 한다 — 병합 취소 때 되돌려야 해서 따로 둔다)
//   - 대상: 그 매출처에 연결된 주문(직접 입력 · 취소 안 된 것) · 상담일지(삭제 안 된 것) 중 글자가 지금 이름과 다른 것 전부.
//   - 바꾸는 것: 업체 · 지점 글자 + 주문 표기(customer_alias_id) / 상담일지는 업체 연결도. 금액 · 품목 · 결제 · 선결제 원장은 그대로.
//   - 옛 글자는 건별로 vendor_rename_relabels 에 남는다 — 주문내역 · 상담일지 검색은 옛 글자로도 찾는다(loadOldLabels).
//   - 새 글자의 규칙은 주문 저장과 같다(resolveVendorNames 한 곳). DB 함수는 넘겨받은 글자를 쓸 뿐이다.
// 126 미적용이면 이름 변경은 그대로 되고 글자만 따라가지 않는다(skipped — 화면이 알린다).
// 지난 기간의 보고서 · 엑셀을 다시 뽑으면 새 이름으로 나온다(사용자 감수). 이미 나간 서류는 바뀌지 않는다.
// ─────────────────────────────────────────────────────────

export const RELABEL_126_HINT = '주문 · 상담일지의 글자는 126 마이그레이션(지점명 칸 · 표기 따라가기)을 적용한 뒤부터 함께 바뀝니다.'

export type RelabelKind = 'name' | 'group' | 'org' | 'alias_move' | 'align'
export interface SyncPreview {
  available: boolean
  to_label: string
  orders: number
  consultations: number
  labels: { label: string; orders: number; consultations: number }[]
}
export interface SyncResult { orders: number; consultations: number; to_label: string; skipped: string | null }

const is126Missing = (e: { message?: string; code?: string } | null) =>
  !!e && (e.code === 'PGRST202' || e.code === 'PGRST205' || e.code === '42P01' || e.code === '42883'
    || /vendor_rename_relabel|schema cache/i.test(e.message ?? ''))

const labelOf = (bank: unknown, branch: unknown) => [bank, branch].map(v => String(v ?? '').trim()).filter(Boolean).join(' ')
const same = (a: unknown, b: unknown) => String(a ?? '') === String(b ?? '')

export async function renameRelabelAvailable(admin: SupabaseClient): Promise<boolean> {
  const { error } = await admin.from('vendor_rename_relabels').select('id', { head: true, count: 'exact' }).limit(1)
  return !error
}

// 이름을 바꾸기 전 미리보기 — 바뀔 글자를 넘겨받아(아직 저장 전) 따라 바뀔 주문 · 상담일지를 센다. 대상 기준은 DB 함수와 같다.
export async function previewLabelSync(
  admin: SupabaseClient, vendorId: string, next: { bank: string; branch: string | null },
): Promise<SyncPreview> {
  const to_label = labelOf(next.bank, next.branch)
  if (!(await renameRelabelAvailable(admin))) return { available: false, to_label, orders: 0, consultations: 0, labels: [] }
  type O = { bank_name: string | null; branch_name: string | null; source: string | null; canceled_at: string | null }
  type C = { bank_name: string | null; branch_name: string | null; deleted_at: string | null }
  const [o, c] = await Promise.all([
    fetchAllRows<O>((f, t) => admin.from('erp_orders').select('bank_name, branch_name, source, canceled_at').eq('vendor_id', vendorId).range(f, t)),
    fetchAllRows<C>((f, t) => admin.from('erp_consultations').select('bank_name, branch_name, deleted_at').eq('vendor_id', vendorId).range(f, t)),
  ])
  const differs = (r: { bank_name: string | null; branch_name: string | null }) => !same(r.bank_name, next.bank) || !same(r.branch_name, next.branch)
  const orders = ('error' in o ? [] : o.data).filter(r => !r.canceled_at && (r.source ?? 'upload') === 'direct' && differs(r))
  const cons = ('error' in c ? [] : c.data).filter(r => !r.deleted_at && differs(r))
  const by = new Map<string, { label: string; orders: number; consultations: number }>()
  const bump = (r: { bank_name: string | null; branch_name: string | null }, k: 'orders' | 'consultations') => {
    const label = labelOf(r.bank_name, r.branch_name) || '(비어 있음)'
    const e = by.get(label) ?? { label, orders: 0, consultations: 0 }
    e[k]++; by.set(label, e)
  }
  orders.forEach(r => bump(r, 'orders')); cons.forEach(r => bump(r, 'consultations'))
  return {
    available: true, to_label, orders: orders.length, consultations: cons.length,
    labels: Array.from(by.values()).sort((a, b) => (b.orders + b.consultations) - (a.orders + a.consultations)),
  }
}

// 지금 이름 그대로일 때의 미리보기 — 이미 어긋나 있는 건(전에 이름을 바꿨거나 옮겨 온 주문)을 센다
export async function previewLabelSyncNow(admin: SupabaseClient, vendorId: string): Promise<SyncPreview | { error: string }> {
  const names = await resolveVendorNames(admin, vendorId)
  if ('error' in names) return { error: names.error }
  return previewLabelSync(admin, vendorId, { bank: names.bankName, branch: names.branchName })
}

// 글자 따라가기 실행 — 이름 · 소속 업체를 저장한 뒤에 부른다. 실패해도 이름 변경은 이미 끝난 것이라 오류를 던지지 않고 skipped 로 알린다.
export async function syncVendorLabels(
  admin: SupabaseClient, vendorId: string,
  actor: { name: string | null; employeeId: string | null }, kind: RelabelKind,
): Promise<SyncResult> {
  const names = await resolveVendorNames(admin, vendorId)
  if ('error' in names) return { orders: 0, consultations: 0, to_label: '', skipped: names.error }
  const to_label = labelOf(names.bankName, names.branchName)
  const none = (skipped: string | null): SyncResult => ({ orders: 0, consultations: 0, to_label, skipped })
  // 바꿀 것이 없으면 주문 표기(별칭)도 만들지 않는다
  const dry = await admin.rpc('vendor_rename_relabel', { p_vendor: vendorId, p_bank: names.bankName, p_branch: names.branchName, p_dry: true })
  if (dry.error) return none(is126Missing(dry.error) && !/매출처|표기/.test(dry.error.message) ? RELABEL_126_HINT : dry.error.message)
  const d0 = (dry.data ?? {}) as { orders?: number; consultations?: number }
  if (!Number(d0.orders ?? 0) && !Number(d0.consultations ?? 0)) return none(null)

  const { data: v } = await admin.from('vendors').select('group_id').eq('id', vendorId).maybeSingle()
  let aliasId = await ensureAlias(admin, 'customer', names.aliasName, vendorId)
  // 같은 글자의 표기가 이미 다른 매출처에 붙어 있으면 잇지 않는다 — 글자만 바꾸고 주문 표기는 그대로 둔다
  if (aliasId) {
    const { data: a } = await admin.from('erp_vendor_aliases').select('vendor_id').eq('id', aliasId).maybeSingle()
    if ((a?.vendor_id as string | null) !== vendorId) aliasId = null
  }
  const { data, error } = await admin.rpc('vendor_rename_relabel', {
    p_vendor: vendorId, p_bank: names.bankName, p_branch: names.branchName, p_alias: aliasId,
    p_group: (v?.group_id as string | null) ?? null,
    p_actor: actor.name, p_employee: actor.employeeId, p_kind: kind, p_dry: false,
  })
  if (error) return none(`표기 바꾸기 실패: ${error.message}`)
  const d = (data ?? {}) as { orders?: number; consultations?: number }
  return { orders: Number(d.orders ?? 0), consultations: Number(d.consultations ?? 0), to_label, skipped: null }
}

// 결과 한 줄 — 화면 안내에 붙인다
export function syncNote(r: SyncResult | null | undefined): string {
  if (!r) return ''
  if (r.skipped) return ` ${r.skipped}`
  if (!r.orders && !r.consultations) return ''
  const parts = [r.orders ? `주문 ${r.orders}건` : '', r.consultations ? `상담일지 ${r.consultations}건` : ''].filter(Boolean).join(' · ')
  return ` ${parts}의 업체 · 지점 글자도 '${r.to_label}'(으)로 바꿨습니다.`
}
