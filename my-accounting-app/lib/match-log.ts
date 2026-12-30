import type { SupabaseClient } from '@supabase/supabase-js'
import { getCurrentUser } from './user-role'
import { describeTxUsage, loadTxUsage, txLeft } from './tx-used.server'

// 수금 매칭의 "누가 · 언제" 와 매칭 · 해제 이력 (1307, 2026-11-18 사용자 요청)
//   매칭: erp_payment_matches.matched_by_id · matched_by_name 을 채우고(시각 = created_at) 이력에 'match' 한 줄
//   해제: 매칭 행은 지워지므로 이력에 'unmatch' 한 줄(금액 · 원본 · 사유 · 사람 · 시각)
// 1307 미적용이면 칸 없이 저장하고 이력은 건너뛴다 — 매칭 자체는 막지 않는다.
// 손으로 매칭을 저장하는 코드는 admin.from('erp_payment_matches').insert 대신 insertMatches 를 쓸 것.
export type Who = { employeeId: string | null; employeeName: string | null }
type MatchLike = { id?: unknown; order_id?: unknown; source_type?: unknown; source_id?: unknown; amount?: unknown; paid_date?: unknown; record_id?: unknown }

async function whoOf(editor?: Who | null): Promise<Who> {
  if (editor && (editor.employeeId || editor.employeeName)) return editor
  const me = await getCurrentUser().catch(() => null)
  return { employeeId: me?.employeeId ?? null, employeeName: me?.employeeName ?? null }
}

async function writeLogs(admin: SupabaseClient, action: 'match' | 'unmatch', rows: MatchLike[], who: Who, origin: string, reason?: { code: string; text: string } | null) {
  if (!rows.length) return
  try {
    const orderIds = Array.from(new Set(rows.map(r => r.order_id as string).filter(Boolean)))
    const orderNo = new Map<string, string | null>()
    for (let i = 0; i < orderIds.length; i += 150) {
      const { data } = await admin.from('erp_orders').select('id, order_no').in('id', orderIds.slice(i, i + 150))
      for (const o of data ?? []) orderNo.set(o.id as string, (o.order_no as string | null) ?? null)
    }
    await admin.from('erp_payment_match_logs').insert(rows.map(r => ({
      action, match_id: (r.id as string | undefined) ?? null, order_id: r.order_id ?? null, order_no: orderNo.get(r.order_id as string) ?? null,
      source_type: r.source_type ?? null, source_id: r.source_id ?? null, amount: r.amount ?? null, paid_date: r.paid_date ?? null, record_id: r.record_id ?? null,
      origin, reason_code: reason?.code ?? null, reason_text: reason?.text ?? null, employee_id: who.employeeId, employee_name: who.employeeName,
    })))
  } catch { /* 이력 실패는 매칭 · 해제에 영향 주지 않는다 (1307 미적용 포함) */ }
}

export async function insertMatches(admin: SupabaseClient, rows: Record<string, unknown>[], origin: string, editor?: Who | null): Promise<{ error: { message: string } | null }> {
  if (!rows.length) return { error: null }
  const over = await bankOverUse(admin, rows)
  if (over) return { error: { message: over } }
  const who = await whoOf(editor)
  let res = await admin.from('erp_payment_matches').insert(rows.map(r => ({ ...r, matched_by_id: who.employeeId, matched_by_name: who.employeeName }))).select('id, order_id, source_type, source_id, amount, paid_date, record_id')
  if (res.error && /matched_by_id|matched_by_name|schema cache/i.test(res.error.message)) {
    res = await admin.from('erp_payment_matches').insert(rows).select('id, order_id, source_type, source_id, amount, paid_date, record_id')
  }
  if (res.error) return { error: { message: res.error.message } }
  await writeLogs(admin, 'match', (res.data ?? []) as MatchLike[], who, origin)
  return { error: null }
}

// 지우기 전에 읽어 둔 매칭 행을 넘긴다
export async function logUnmatch(admin: SupabaseClient, rows: MatchLike[], origin: string, reason: { code: string; text: string } | null, editor?: Who | null) {
  await writeLogs(admin, 'unmatch', rows, await whoOf(editor), origin, reason)
}

// 수금 매칭 표 밖의 연결(계산서 ↔ 입금, 주문 ↔ 계산서, 선결제 사용)도 같은 이력 표에 남긴다 — source_type 으로 구분
//   invoice_payment = 계산서에 붙인 입금 / invoice_link = 주문 ↔ 계산서 연결 / prepay = 선결제 사용
export async function logLink(admin: SupabaseClient, action: 'match' | 'unmatch', rows: MatchLike[], origin: string, reason?: { code: string; text: string } | null, editor?: Who | null) {
  await writeLogs(admin, action, rows, await whoOf(editor), origin, reason)
}

// 최근 해제 이력 (기록 없는 입금 탭 아래 표)
export interface UnmatchLog { id: string; order_id: string | null; order_no: string | null; source_type: string | null; amount: number | null; paid_date: string | null; origin: string | null; reason_text: string | null; employee_name: string | null; created_at: string }
export async function loadRecentUnmatches(admin: SupabaseClient, limit = 50): Promise<UnmatchLog[]> {
  const { data, error } = await admin.from('erp_payment_match_logs')
    .select('id, order_id, order_no, source_type, amount, paid_date, origin, reason_text, employee_name, created_at')
    .eq('action', 'unmatch').order('created_at', { ascending: false }).limit(limit)
  return error ? [] : ((data ?? []) as UnmatchLog[])
}

// 통장 입금을 주문 수금에 붙이기 전 마지막 검사(2026-12-30 — docs/accounting-track.md '계산서 · 통장 매칭 점검')
// 계산서 · 현금영수증 · 이전 처리분에 이미 쓴 금액까지 빼고 남은 금액을 넘으면 막는다. 계산서에 붙은 입금이면 주문 ↔ 계산서 연결을 안내한다.
// 넘어온 행(from_invoice_id) · 마이너스(환불) 행은 검사하지 않는다.
async function bankOverUse(admin: SupabaseClient, rows: Record<string, unknown>[]): Promise<string | null> {
  const want = new Map<string, number>()
  for (const r of rows) {
    if (r.source_type !== 'bank' || r.from_invoice_id || !(Number(r.amount) > 0)) continue
    want.set(r.source_id as string, (want.get(r.source_id as string) ?? 0) + Number(r.amount))
  }
  if (!want.size) return null
  const ids = Array.from(want.keys())
  const { data: txs, error } = await admin.from('transactions').select('id, tx_date, amount_in, amount_out, counterparty_name, description').in('id', ids)
  if (error) return null   // 검사를 못 하면 막지 않는다(각 화면이 자기 쪽 검사를 이미 했다)
  const usage = await loadTxUsage(admin, ids)
  const labels = await describeTxUsage(admin, usage)
  for (const t of txs ?? []) {
    const amt = Math.max(Number(t.amount_in ?? 0), Number(t.amount_out ?? 0))
    const left = txLeft(amt, usage.get(t.id as string))
    const need = want.get(t.id as string) ?? 0
    if (need <= left) continue
    const uses = (labels.get(t.id as string) ?? []).filter(l => l.kind !== 'order')
    const who = (t.counterparty_name || t.description || '').trim()
    const inv = uses.filter(l => l.kind === 'invoice')
    return `${String(t.tx_date).slice(0, 10)} ${who} 입금의 남은 금액(${Math.max(0, left).toLocaleString('ko-KR')}원)보다 많이 붙일 수 없습니다.`
      + (uses.length ? ` 이미 쓴 곳: ${uses.map(l => l.amount ? `${l.label} ${l.amount.toLocaleString('ko-KR')}원` : l.label).join(' · ')}.` : '')
      + (inv.length ? ' 같은 거래의 계산서면 주문 상세 › 계산서 연결로 이 주문과 그 계산서를 연결하세요 — 입금이 수금으로 자동으로 넘어옵니다.' : '')
  }
  return null
}
