import type { SupabaseClient } from '@supabase/supabase-js'
import { ensureAlias, resolveVendorNames } from './orders-portal'
import { fetchAllRows } from './fetch-all-rows'

// ─────────────────────────────────────────────────────────
// 매출처 합치기 — 흡수되는 쪽 주문 · 상담일지의 업체 · 지점 표기를 남는 쪽으로 바꾸기 (124, 2026-12-22 사용자 결정)
//
// 합치기는 주문의 매출처 연결만 옮기고 주문에 저장된 글자(bank_name · branch_name)는 그대로 둔다.
// '개인 전소희'를 '한림대의료원지부'에 합쳐도 주문내역에는 '개인'으로 남아 직원이 주문마다 수정 → 저장을 눌러 맞추고 있었다.
//   - 실행: 합치기 창의 선택 칸(기본 꺼짐) 또는 매출처 상세 › 병합 이력 › 표기 맞추기(이미 합친 건).
//   - 대상: 그 병합 때 옮겨 온 건(119 기록의 건별 목록) 중 지금도 남은 매출처에 있는 것.
//           주문 = 직접 입력 · 취소 안 된 것, 상담일지 = 삭제 안 된 것. 표기가 이미 같으면 건너뛴다.
//   - 바꾸는 것: 주문의 업체 · 지점 글자 + 주문 표기(customer_alias_id), 상담일지의 업체 · 지점 글자 + 업체 연결.
//           금액 · 품목 · 결제 · 선결제 원장은 건드리지 않는다(수정 저장과 달리 품목 대사 · 미수 재계산 없음).
//   - 옛 표기는 건별로 vendor_merge_relabels 에 남는다 → 병합 취소 때 되돌리고(unmerge_vendor_relabel 한 트랜잭션),
//           주문내역 · 상담일지 검색은 옛 표기로도 찾는다(loadOldLabels).
//   - 새 글자의 규칙은 주문 저장과 같다(resolveVendorNames 한 곳). DB 함수는 넘겨받은 글자를 쓸 뿐이다.
// 2026-12-17 "저장된 주문 표기는 그대로 둔다"의 예외 — 합치기에 한해 사용자가 승인. 지난 보고서를 다시 뽑으면 새 표기로 나온다.
// 124 미적용이면 선택 칸이 잠기고(available false) 합치기 · 병합 취소는 전과 같다.
// ─────────────────────────────────────────────────────────

export interface RelabelPreview {
  available: boolean
  why_not: string | null
  to_label: string                 // 바뀔 표기 — '한림대의료원지부'
  orders: number
  consultations: number
  labels: { label: string; orders: number; consultations: number }[]   // 지금 표기별 건수
}
export interface RelabelResult { orders: number; consultations: number; to_label: string }

export const RELABEL_124_HINT = '표기 바꾸기는 124 마이그레이션(합치기 표기 변경 기록)을 적용한 뒤에 쓸 수 있습니다.'

export const is124Missing = (e: { message?: string; code?: string } | null) =>
  !!e && (e.code === 'PGRST202' || e.code === 'PGRST205' || e.code === '42P01' || e.code === '42883'
    || /vendor_merge_relabel|unmerge_vendor_relabel|schema cache/i.test(e.message ?? ''))

const labelOf = (bank: unknown, branch: unknown) => [bank, branch].map(v => String(v ?? '').trim()).filter(Boolean).join(' ')
const same = (a: unknown, b: unknown) => String(a ?? '') === String(b ?? '')

export async function relabelAvailable(admin: SupabaseClient): Promise<boolean> {
  const { error } = await admin.from('vendor_merge_relabels').select('id', { head: true, count: 'exact' }).limit(1)
  return !error
}

// 남는 매출처로 저장했을 때의 글자 — 주문 저장(applyOrderEdit)과 같은 규칙
async function targetOf(admin: SupabaseClient, intoId: string, create: boolean) {
  const names = await resolveVendorNames(admin, intoId)
  if ('error' in names) return { error: names.error }
  const { data: v } = await admin.from('vendors').select('group_id').eq('id', intoId).maybeSingle()
  let aliasId: string | null = null
  if (create) {
    aliasId = await ensureAlias(admin, 'customer', names.aliasName, intoId)
    // 같은 글자의 표기가 이미 다른 매출처에 붙어 있으면 잇지 않는다 — 글자만 바꾸고 주문 표기는 그대로 둔다
    if (aliasId) {
      const { data: a } = await admin.from('erp_vendor_aliases').select('vendor_id').eq('id', aliasId).maybeSingle()
      if ((a?.vendor_id as string | null) !== intoId) aliasId = null
    }
  }
  return {
    bank: names.bankName, branch: names.branchName, aliasId,
    groupId: (v?.group_id as string | null) ?? null,
    label: labelOf(names.bankName, names.branchName),
  }
}

const empty = (why: string, to = ''): RelabelPreview => ({ available: false, why_not: why, to_label: to, orders: 0, consultations: 0, labels: [] })

// 합치기 전 미리보기 — 아직 병합 기록이 없으므로 흡수되는 쪽의 건을 직접 센다(대상 기준은 DB 함수와 같다)
export async function previewRelabelBeforeMerge(admin: SupabaseClient, fromId: string, intoId: string): Promise<RelabelPreview> {
  const t = await targetOf(admin, intoId, false)
  if ('error' in t) return empty(t.error ?? '남길 매출처를 찾을 수 없습니다.')
  if (!(await relabelAvailable(admin))) return empty(RELABEL_124_HINT, t.label)
  type O = { id: string; bank_name: string | null; branch_name: string | null; source: string | null; canceled_at: string | null }
  type C = { id: string; bank_name: string | null; branch_name: string | null; deleted_at: string | null }
  const [o, c] = await Promise.all([
    fetchAllRows<O>((f, to) => admin.from('erp_orders').select('id, bank_name, branch_name, source, canceled_at').eq('vendor_id', fromId).range(f, to)),
    fetchAllRows<C>((f, to) => admin.from('erp_consultations').select('id, bank_name, branch_name, deleted_at').eq('vendor_id', fromId).range(f, to)),
  ])
  const differs = (r: { bank_name: string | null; branch_name: string | null }) => !same(r.bank_name, t.bank) || !same(r.branch_name, t.branch)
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
    available: true, why_not: null, to_label: t.label, orders: orders.length, consultations: cons.length,
    labels: Array.from(by.values()).sort((a, b) => (b.orders + b.consultations) - (a.orders + a.consultations)),
  }
}

async function snapshotOf(admin: SupabaseClient, snapshotId: string) {
  if (!/^[0-9a-f-]{36}$/i.test(snapshotId)) return null
  const { data } = await admin.from('vendor_merge_snapshots')
    .select('id, from_id, from_name, into_id, into_name, completed_at, undone_at').eq('id', snapshotId).maybeSingle()
  return data as { id: string; from_id: string; from_name: string; into_id: string; into_name: string; completed_at: string | null; undone_at: string | null } | null
}

type RpcOut = { orders?: number; consultations?: number; labels?: RelabelPreview['labels']; to_label?: string }

// 이미 합친 병합의 미리보기 (병합 이력 › 표기 맞추기)
export async function previewRelabelSnapshot(admin: SupabaseClient, snapshotId: string): Promise<(RelabelPreview & { snapshot_id: string; from_name: string; into_name: string }) | { error: string }> {
  const s = await snapshotOf(admin, snapshotId)
  if (!s) return { error: '병합 기록을 찾을 수 없습니다.' }
  const head = { snapshot_id: s.id, from_name: s.from_name, into_name: s.into_name }
  const t = await targetOf(admin, s.into_id, false)
  if ('error' in t) return { error: t.error ?? '남은 매출처를 찾을 수 없습니다.' }
  const { data, error } = await admin.rpc('vendor_merge_relabel', { p_snapshot: s.id, p_bank: t.bank, p_branch: t.branch, p_dry: true })
  if (error) {
    if (is124Missing(error) && !/병합|표기/.test(error.message)) return { ...empty(RELABEL_124_HINT, t.label), ...head }
    return { ...empty(error.message, t.label), ...head }
  }
  const d = (data ?? {}) as RpcOut
  return { available: true, why_not: null, to_label: t.label, orders: Number(d.orders ?? 0), consultations: Number(d.consultations ?? 0), labels: d.labels ?? [], ...head }
}

// 표기 바꾸기 실행 — DB 함수 한 번(한 트랜잭션): 옛 값 기록 → 주문 변경 이력 → 글자 · 주문 표기 변경
export async function applyRelabel(
  admin: SupabaseClient, snapshotId: string, actor: { name: string | null; employeeId: string | null },
): Promise<{ ok: true; result: RelabelResult } | { error: string }> {
  const s = await snapshotOf(admin, snapshotId)
  if (!s) return { error: '병합 기록을 찾을 수 없습니다.' }
  const t = await targetOf(admin, s.into_id, true)
  if ('error' in t) return { error: t.error ?? '남은 매출처를 찾을 수 없습니다.' }
  const { data, error } = await admin.rpc('vendor_merge_relabel', {
    p_snapshot: s.id, p_bank: t.bank, p_branch: t.branch, p_alias: t.aliasId, p_group: t.groupId,
    p_actor: actor.name, p_employee: actor.employeeId, p_dry: false,
  })
  if (error) return { error: is124Missing(error) && !/병합|표기/.test(error.message) ? RELABEL_124_HINT : `표기 바꾸기 실패: ${error.message}` }
  const d = (data ?? {}) as RpcOut
  return { ok: true, result: { orders: Number(d.orders ?? 0), consultations: Number(d.consultations ?? 0), to_label: t.label } }
}

// 병합 기록별로 바꿔 둔(아직 되돌리지 않은) 표기 건수 — 병합 이력 · 병합 취소 미리보기
export async function relabelCounts(admin: SupabaseClient, snapshotIds: string[]): Promise<Map<string, { orders: number; consultations: number }>> {
  const out = new Map<string, { orders: number; consultations: number }>()
  for (let k = 0; k < snapshotIds.length; k += 100) {
    const chunk = snapshotIds.slice(k, k + 100)
    const r = await fetchAllRows<{ snapshot_id: string; target: string }>((f, to) =>
      admin.from('vendor_merge_relabels').select('snapshot_id, target').in('snapshot_id', chunk).is('restored_at', null).range(f, to))
    if ('error' in r) return out   // 124 미적용
    for (const row of r.data) {
      const e = out.get(row.snapshot_id) ?? { orders: 0, consultations: 0 }
      if (row.target === 'order') e.orders++; else e.consultations++
      out.set(row.snapshot_id, e)
    }
  }
  return out
}

// 옛 표기 — 목록 검색이 옛 표기로도 찾게 하는 용도(주문내역 · 상담일지), 상세의 '합치기 전 표기' 안내
export interface OldLabel { bank: string | null; branch: string | null }
export async function loadOldLabels(admin: SupabaseClient, target: 'order' | 'consultation', rowIds?: string[]): Promise<Map<string, OldLabel>> {
  const out = new Map<string, OldLabel>()
  const put = (rows: { row_id: string; old_bank_name: string | null; old_branch_name: string | null }[]) => {
    // 같은 건이 여러 번 바뀌었으면(합치고 또 합침) 처음의 표기를 남긴다 — created_at 오름차순으로 읽는다
    for (const r of rows) if (!out.has(r.row_id)) out.set(r.row_id, { bank: r.old_bank_name, branch: r.old_branch_name })
  }
  if (rowIds) {
    for (let k = 0; k < rowIds.length; k += 100) {
      const { data, error } = await admin.from('vendor_merge_relabels').select('row_id, old_bank_name, old_branch_name')
        .eq('target', target).is('restored_at', null).in('row_id', rowIds.slice(k, k + 100)).order('created_at')
      if (error) return out
      put(data ?? [])
    }
    return out
  }
  const r = await fetchAllRows<{ row_id: string; old_bank_name: string | null; old_branch_name: string | null }>((f, to) =>
    admin.from('vendor_merge_relabels').select('row_id, old_bank_name, old_branch_name')
      .eq('target', target).is('restored_at', null).order('created_at').range(f, to))
  if (!('error' in r)) put(r.data)
  return out
}
