import type { SupabaseClient } from '@supabase/supabase-js'
import { kstToday, type Editor } from './orders-portal'
import { prepayBalanceOf } from './prepay'

// ── 선결제 — 기존 ERP 주문 미수 차감 (1314, 2026-12-04 사용자 결정 — 시안 docs/mockups/선결제_기존ERP미수차감_시안.html) ──
// 신규 ERP에는 2026-11-01 이전 주문이 없어 그 미수를 선결제 잔액에서 차감할 수 없다. 선결제 원장에 주문 없는 차감 줄(kind 'legacy_order')을 남긴다.
// 규칙: 기존 주문일은 LEGACY_BEFORE 이전만 · 잔액 초과 차단 · 주문번호는 선택(같은 번호가 이미 있으면 경고 후 확인) · 수정 없음(삭제 = 사유 필수) · 입력 · 삭제 이력.
// 계산서 연결 없음 — 선결제 내역에만 기록한다. 매출 · 주문 미수 · 분개는 바뀌지 않는다(잔액만 줄어든다).
// 신규 ERP에 있는 주문은 주문 상세의 선결제 사용(lib/prepay.ts)으로 해야 그 주문의 미수가 줄어든다.

export const LEGACY_BEFORE = '2026-11-01'
export const LEGACY_KIND = 'legacy_order'
export const MIGRATION_1314_MSG = '1314 마이그레이션(선결제 기존 ERP 미수 차감)이 아직 적용되지 않았습니다. SQL 편집기에서 실행해주세요.'
const missing = (m?: string) => !!m && /legacy_order|erp_prepayment_logs|created_by|\bkind\b|schema cache|does not exist/i.test(m)
const won = (n: number) => n.toLocaleString('ko-KR')
const isDate = (s: unknown): s is string => typeof s === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(s) && !Number.isNaN(new Date(s).getTime())

async function customerAliases(admin: SupabaseClient, vendorId: string): Promise<string[]> {
  const { data } = await admin.from('erp_vendor_aliases').select('id').eq('vendor_id', vendorId).eq('alias_type', 'customer').order('created_at')
  return (data ?? []).map(a => a.id as string)
}

export async function createLegacyDeduction(admin: SupabaseClient, vendorId: string, raw: unknown, editor: Editor):
  Promise<{ error: string } | { duplicate: string } | { ok: true; id: string; balance: number }> {
  const b = (raw ?? {}) as Record<string, unknown>
  const orderDate = b.order_date
  if (!isDate(orderDate)) return { error: '기존 주문일을 입력하세요.' }
  if (orderDate >= LEGACY_BEFORE) return { error: `기존 주문일이 ${LEGACY_BEFORE} 이후입니다. 신규 ERP 주문은 주문 상세에서 선결제를 사용하세요.` }
  const amount = Math.round(Number(String(b.amount ?? '').replace(/,/g, '')))
  if (!Number.isFinite(amount) || amount <= 0) return { error: '차감 금액을 입력하세요.' }
  const note = String(b.memo ?? '').trim().slice(0, 200)
  if (note.length < 2) return { error: '내용을 입력하세요(무슨 주문의 미수인지).' }
  const orderNo = String(b.order_no ?? '').trim().slice(0, 40) || null

  const aliases = await customerAliases(admin, vendorId)
  if (!aliases.length) return { error: '이 매출처에 매출처 별칭이 없어 선결제 원장을 쓸 수 없습니다.' }
  const bal = await prepayBalanceOf(admin, vendorId)
  if (amount > bal.balance) return { error: `차감 금액(${won(amount)}원)이 선결제 잔액(${won(bal.balance)}원)보다 큽니다.` }

  // 같은 기존 주문번호로 이미 차감했으면 한 번 묻는다(나눠 차감하는 경우는 확인 후 저장)
  if (orderNo && b.force !== true) {
    const { data: dup, error: de } = await admin.from('erp_prepayments').select('amount, entry_date, created_by_name')
      .eq('kind', LEGACY_KIND).eq('legacy_order_no', orderNo).in('alias_id', aliases)
    if (de) return { error: missing(de.message) ? MIGRATION_1314_MSG : de.message }
    if (dup?.length) return { duplicate: `같은 기존 주문번호(${orderNo})로 이미 ${won(dup.reduce((s, d) => s + Number(d.amount ?? 0), 0))}원을 차감했습니다(${dup.map(d => `${String(d.entry_date).slice(5)} ${d.created_by_name ?? ''}`.trim()).join(', ')}). 그래도 기록할까요?` }
  }

  // 원장이 이미 있는 별칭에 붙인다(없으면 첫 별칭) — 잔액은 매출처의 모든 별칭 합이라 어느 쪽이든 같다
  let aliasId = aliases[0]
  if (aliases.length > 1) {
    const { data: has } = await admin.from('erp_prepayments').select('alias_id').eq('direction', 'customer').in('alias_id', aliases).limit(1)
    if (has?.[0]?.alias_id) aliasId = has[0].alias_id as string
  }
  const entryDate = kstToday()
  const memo = `[기존 ERP 미수 차감] 기존 주문 ${orderDate}${orderNo ? ` · 번호 ${orderNo}` : ''} · ${note}`
  const { data, error } = await admin.from('erp_prepayments').insert({
    direction: 'customer', alias_id: aliasId, entry_date: entryDate, entry_type: 'deduction', amount, memo,
    kind: LEGACY_KIND, legacy_order_date: orderDate, legacy_order_no: orderNo, created_by: editor.employeeId, created_by_name: editor.employeeName,
  }).select('id').single()
  if (error) return { error: missing(error.message) ? MIGRATION_1314_MSG : error.message }
  await admin.from('erp_prepayment_logs').insert({
    prepayment_id: data.id, action: 'create', vendor_id: vendorId, alias_id: aliasId, entry_date: entryDate, amount,
    legacy_order_date: orderDate, legacy_order_no: orderNo, memo, employee_id: editor.employeeId, employee_name: editor.employeeName,
  })
  return { ok: true, id: data.id as string, balance: bal.balance - amount }
}

export async function deleteLegacyDeduction(admin: SupabaseClient, id: string, reason: { code: string; text: string }, editor: Editor): Promise<{ error: string } | { ok: true }> {
  const { data: row, error } = await admin.from('erp_prepayments').select('*').eq('id', id).maybeSingle()
  if (error) return { error: error.message }
  if (!row) return { error: '이미 삭제된 줄입니다. 화면을 새로 고쳐 주세요.' }
  if (row.kind !== LEGACY_KIND) return { error: '기존 ERP 미수 차감 줄만 여기서 삭제할 수 있습니다. 주문 사용은 주문 상세에서 해제하세요.' }
  const { data: al } = await admin.from('erp_vendor_aliases').select('vendor_id').eq('id', row.alias_id as string).maybeSingle()
  // 이력을 먼저 남긴다 — 이력 없이 지워지는 일이 없게
  const { error: le } = await admin.from('erp_prepayment_logs').insert({
    prepayment_id: id, action: 'delete', vendor_id: (al?.vendor_id as string | null) ?? null, alias_id: row.alias_id, entry_date: row.entry_date, amount: row.amount,
    legacy_order_date: row.legacy_order_date, legacy_order_no: row.legacy_order_no, memo: row.memo,
    reason_code: reason.code, reason_text: reason.text, employee_id: editor.employeeId, employee_name: editor.employeeName,
  })
  if (le) return { error: missing(le.message) ? MIGRATION_1314_MSG : le.message }
  const { error: de } = await admin.from('erp_prepayments').delete().eq('id', id).eq('kind', LEGACY_KIND)
  if (de) return { error: de.message }
  return { ok: true }
}
