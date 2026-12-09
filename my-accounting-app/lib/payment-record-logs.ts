import type { SupabaseClient } from '@supabase/supabase-js'

// ── 결제 기록 이력 — 주문 기준 (2026-11-30 사용자 결정 — 시안 docs/mockups/결제기록_이력_시안.html) ──
// 원천: order_payment_record_logs (입력 · 수정 전→후 · 삭제 · 취소 · 취소 확정 · 매칭 확정 · 매칭 해제 + 사람 · 시각 · 사유).
// 주문의 이력 = ① 지금 이 주문에 묶인 기록들의 이력 + ② 이력의 주문 칸(1311 order_ids)에 이 주문이 든 줄(지운 기록 포함).
// 1311 미적용이면 ②가 없어 지운 기록의 이력은 빠진다(화면은 동작).

export type LogAction = 'create' | 'update' | 'delete' | 'cancel' | 'cancel_confirm' | 'confirm' | 'release'
export const LOG_ACTION_LABEL: Record<LogAction, string> = {
  create: '입력', update: '수정', delete: '삭제', cancel: '취소', cancel_confirm: '취소 확정', confirm: '매칭 확정', release: '매칭 해제',
}
export interface RecordLogRow {
  id: string; at: string; by: string | null; action: LogAction
  record_id: string; record_label: string; deleted: boolean
  detail: string; reason: string | null
}

const METHOD: Record<string, string> = { card: '카드', transfer: '계좌이체', invoice: '계산서' }
const chunk = <T,>(a: T[], n: number) => { const o: T[][] = []; for (let i = 0; i < a.length; i += n) o.push(a.slice(i, i + n)); return o }

export async function loadRecordLogsOfOrder(admin: SupabaseClient, orderId: string): Promise<{ rows: RecordLogRow[]; with_deleted: boolean }> {
  const { data: links } = await admin.from('order_payment_record_orders').select('record_id').eq('order_id', orderId)
  const recIds = new Set((links ?? []).map(l => l.record_id as string))
  type L = { id: string; record_id: string; action: string; employee_name: string | null; detail: string | null; reason_text?: string | null; created_at: string }
  const logs = new Map<string, L>()
  const cols = 'id, record_id, action, employee_name, detail, reason_text, created_at'
  const pick = async (q: (c: string) => PromiseLike<{ data: unknown[] | null; error: { message: string } | null }>) => {
    let r = await q(cols)
    if (r.error && /reason_text/.test(r.error.message)) r = await q('id, record_id, action, employee_name, detail, created_at')
    return r.error ? null : ((r.data ?? []) as L[])
  }
  for (const ch of chunk(Array.from(recIds), 150)) {
    const d = await pick(c => admin.from('order_payment_record_logs').select(c).in('record_id', ch))
    for (const l of d ?? []) logs.set(l.id, l)
  }
  // ② 주문 칸으로 찾기(지운 기록 포함) — 1311 미적용이면 건너뛴다
  const viaOrder = await pick(c => admin.from('order_payment_record_logs').select(c).contains('order_ids', [orderId]))
  const withDeleted = viaOrder != null
  for (const l of viaOrder ?? []) logs.set(l.id, l)

  // 기록 이름표 — 남아 있으면 기록에서, 지워졌으면 입력 · 삭제 이력의 요약에서
  const allRecIds = Array.from(new Set(Array.from(logs.values()).map(l => l.record_id)))
  const live = new Map<string, { method: string; pay_date: string; cancel_of?: string | null }>()
  for (const ch of chunk(allRecIds, 150)) {
    let r = await admin.from('order_payment_records').select('id, method, pay_date, cancel_of').in('id', ch)
    if (r.error) r = await admin.from('order_payment_records').select('id, method, pay_date').in('id', ch) as unknown as typeof r
    for (const x of r.data ?? []) live.set(x.id as string, { method: x.method as string, pay_date: String(x.pay_date), cancel_of: (x as { cancel_of?: string | null }).cancel_of ?? null })
  }
  const fromSummary = (rid: string) => {
    const s = Array.from(logs.values()).filter(l => l.record_id === rid && (l.action === 'delete' || l.action === 'create')).map(l => l.detail ?? '')[0] ?? ''
    const m = s.match(/^(카드결제|계좌이체|계산서 발행)(?:\([^)]*\))? (\d{4}-\d{2}-\d{2})/)
    return m ? `${m[1] === '카드결제' ? '카드' : m[1] === '계산서 발행' ? '계산서' : '계좌이체'} ${m[2].slice(5)}` : '지운 기록'
  }
  const labelOf = (rid: string) => {
    const r = live.get(rid)
    if (!r) return fromSummary(rid)
    return `${r.cancel_of ? '취소 줄 · ' : ''}${METHOD[r.method] ?? r.method} ${r.pay_date.slice(5, 10)}`
  }

  const rows: RecordLogRow[] = Array.from(logs.values()).map(l => {
    const reason = l.reason_text ?? null
    let detail = l.detail ?? ''
    if (reason) detail = detail.replace(` · 사유: ${reason}`, '').replace(`사유: ${reason}`, '')
    return {
      id: l.id, at: l.created_at, by: l.employee_name, action: (l.action as LogAction),
      record_id: l.record_id, record_label: labelOf(l.record_id), deleted: !live.has(l.record_id),
      detail: detail || '-', reason,
    }
  }).sort((a, b) => b.at.localeCompare(a.at))
  return { rows, with_deleted: withDeleted }
}
