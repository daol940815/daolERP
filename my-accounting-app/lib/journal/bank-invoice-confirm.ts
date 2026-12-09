import type { SupabaseClient } from '@supabase/supabase-js'
import { fetchAllRows } from '@/lib/fetch-all-rows'
import { resyncBankJournals, syncTransactionJournal } from './bank-posting'

// ── 계산서 대금 입금 · 출금의 계정 자동 확정 (1319, 2026-12-09 사용자 승인) ─────────────────────────────
// 사람이 통장 입금 · 출금을 계산서에 붙였으면 "이 돈은 이 계산서 대금"이라는 판단은 끝난 것이다. 그 뒤의 계정은 정해져 있다:
//   매출 계산서 대금 입금 → 외상매출금 1101(매출채권 회수) / 매입 계산서 대금 출금 → 미지급금 2001(채무 상계).
//   계산서의 매출 · 비용 계정(상품매출 · 운반비 …)이 아니다 — 그 계정은 계산서 분개가 이미 잡았고, 통장 쪽은 그 채권 · 채무를 지운다.
// 자동 확정 조건(모두): ① 계정이 아직 없는 내역(사람이 확정한 값은 건드리지 않는다) ② 연결된 계산서가 모두 분류됨 · 방향 한 가지
//   ③ 정상 방향(매출 = 입금, 매입 = 출금 — 환불 · 환입은 추천만) ④ **전액이 계산서 대금**(계산서 입금 합계 ≥ 통장 금액) ⑤ 이체쌍 아님.
//   일부만 계산서 대금이면 자동 확정하지 않는다 — 화면이 창을 띄워 "나머지 금액의 계정"을 사람이 고른다(confirmRest, invoice_split).
// 연결이 풀려 조건이 깨지면: 자동 확정 표시(invoice_auto_confirmed)가 있는 내역 · 나머지 지정(invoice_split) 내역 중 계산서 몫이 없어진 것은 미분류로 되돌린다.
// 1319 미적용이면 아무것도 확정하지 않고 분개 재전기만 한다(지금까지의 동작).

type LinkInfo = { dirs: Set<string>; unclassified: boolean; sum: number }
async function loadLinkInfo(admin: SupabaseClient, txIds: string[]): Promise<Map<string, LinkInfo> | null> {
  const out = new Map<string, LinkInfo>()
  type Row = { transaction_id: string; amount: number | null; tax_invoices: { direction: string; confirmed_account_id: string | null } | { direction: string; confirmed_account_id: string | null }[] | null }
  for (let i = 0; i < txIds.length; i += 150) {
    const { data, error } = await admin.from('tax_invoice_payments').select('transaction_id, amount, tax_invoices(direction, confirmed_account_id)').in('transaction_id', txIds.slice(i, i + 150))
    if (error) return null
    for (const p of (data ?? []) as unknown as Row[]) {
      const inv = Array.isArray(p.tax_invoices) ? p.tax_invoices[0] : p.tax_invoices
      if (!inv) continue
      const cur = out.get(p.transaction_id) ?? { dirs: new Set<string>(), unclassified: false, sum: 0 }
      cur.dirs.add(inv.direction); if (!inv.confirmed_account_id) cur.unclassified = true
      cur.sum += Number(p.amount ?? 0)
      out.set(p.transaction_id, cur)
    }
  }
  return out
}
type Tx = { id: string; status: string; amount_in: number | null; amount_out: number | null; confirmed_account_id: string | null; transfer_pair_id: string | null; invoice_auto_confirmed: boolean; invoice_split: boolean; tx_date?: string; counterparty_name?: string | null; description?: string | null }
const TX_COLS = 'id, status, amount_in, amount_out, confirmed_account_id, transfer_pair_id, invoice_auto_confirmed, invoice_split, tx_date, counterparty_name, description'

// 이 내역이 계산서 대금으로 어디까지 덮였는가 — full = 전액, part = 일부(나머지 계정 지정 필요), null = 대상 아님
function coverOf(tx: Tx, info: LinkInfo | undefined): { kind: 'full' | 'part'; sales: boolean; amount: number; invoice: number } | null {
  if (!info || info.dirs.size !== 1 || info.unclassified || info.sum <= 0 || tx.transfer_pair_id) return null
  const sales = info.dirs.has('sales')
  const amount = sales ? Number(tx.amount_in ?? 0) : Number(tx.amount_out ?? 0)
  if (amount <= 0) return null   // 매출 계산서인데 출금(환불) · 매입 계산서인데 입금(환입) — 추천만
  return { kind: info.sum >= amount ? 'full' : 'part', sales, amount, invoice: Math.min(info.sum, amount) }
}

export interface InvoiceRest { id: string; tx_date: string; counterparty: string | null; amount: number; invoice: number; rest: number; sales: boolean }
export interface ReconcileResult { confirmed: string[]; reverted: string[]; need_rest: InvoiceRest[]; ready: boolean }

// 계산서 입금이 붙거나 풀린 통장 내역을 다시 맞춘다 — 자동 확정 · 되돌림 · 분개 재전기 · 추천 채우기.
//   autoConfirm = 사람이 붙인 경우에만 true(자동 매칭은 false — 추천만). userId = 확정자(auth uuid, 모르면 null).
export async function reconcileInvoiceLinked(admin: SupabaseClient, rawIds: (string | null | undefined)[], opts: { autoConfirm?: boolean; userId?: string | null } = {}): Promise<ReconcileResult> {
  const out: ReconcileResult = { confirmed: [], reverted: [], need_rest: [], ready: false }
  const ids = Array.from(new Set(rawIds.filter((x): x is string => !!x)))
  if (!ids.length) return out
  try {
    const txs: Tx[] = []
    for (let i = 0; i < ids.length; i += 150) {
      const { data, error } = await admin.from('transactions').select(TX_COLS).in('id', ids.slice(i, i + 150))
      if (error) { await resyncBankJournals(admin, ids); return out }   // 1319 미적용 — 분개 재전기만
      txs.push(...((data ?? []) as unknown as Tx[]))
    }
    out.ready = true
    const info = await loadLinkInfo(admin, ids)
    if (!info) { await resyncBankJournals(admin, ids); return out }
    const { data: accs } = await admin.from('accounts').select('id, code').in('code', ['1101', '2001'])
    const recv = accs?.find(a => a.code === '1101')?.id as string | undefined, pay = accs?.find(a => a.code === '2001')?.id as string | undefined
    const now = new Date().toISOString()
    for (const tx of txs) {
      const cv = coverOf(tx, info.get(tx.id))
      const li = info.get(tx.id)
      // 자동 확정 뒤 사람이 계정을 다른 것으로 바꿨으면(1101 · 2001이 아님) 사람의 값이다 — 되돌리지 않는다
      const stillAuto = tx.invoice_auto_confirmed && (tx.confirmed_account_id === recv || tx.confirmed_account_id === pay)
      if (stillAuto && cv?.kind !== 'full') {
        // 자동 확정했던 내역 — 연결이 풀렸거나 일부만 남았다 → 미분류로
        const { error } = await admin.from('transactions').update({ confirmed_account_id: null, status: 'pending', invoice_auto_confirmed: false, confirmed_at: null, confirmed_by: null }).eq('id', tx.id).eq('invoice_auto_confirmed', true)
        if (!error) { out.reverted.push(tx.id); tx.confirmed_account_id = null; tx.status = 'pending' }
      } else if (tx.invoice_split && !(li && li.sum > 0)) {
        // 나머지 계정을 지정했던 내역 — 계산서 몫이 없어졌다. 사람이 고른 계정은 "나머지"용이었으므로 전액에 쓰지 않고 미분류로
        const { error } = await admin.from('transactions').update({ confirmed_account_id: null, status: 'pending', invoice_split: false, confirmed_at: null, confirmed_by: null }).eq('id', tx.id).eq('invoice_split', true)
        if (!error) { out.reverted.push(tx.id); tx.confirmed_account_id = null; tx.status = 'pending' }
      } else if (opts.autoConfirm && !tx.confirmed_account_id && tx.status !== 'confirmed' && cv?.kind === 'full') {
        const acc = cv.sales ? recv : pay
        if (acc) {
          const { data: done, error } = await admin.from('transactions').update({ confirmed_account_id: acc, status: 'confirmed', confirmed_at: now, confirmed_by: opts.userId ?? null, invoice_auto_confirmed: true, invoice_split: false })
            .eq('id', tx.id).is('confirmed_account_id', null).neq('status', 'confirmed').select('id')
          if (!error && (done ?? []).length) { out.confirmed.push(tx.id); tx.confirmed_account_id = acc; tx.status = 'confirmed' }
        }
      }
      if (!tx.confirmed_account_id && cv?.kind === 'part') {
        out.need_rest.push({ id: tx.id, tx_date: String(tx.tx_date ?? '').slice(0, 10), counterparty: (tx.counterparty_name ?? tx.description ?? null), amount: cv.amount, invoice: cv.invoice, rest: cv.amount - cv.invoice, sales: cv.sales })
      }
    }
    await resyncBankJournals(admin, ids)   // 확정 · 되돌림 · 계산서 몫 변화를 분개에 반영(멱등)
    // 아직 계정이 없는 내역에는 추천을 채운다(환불 · 일부 연결 등 자동 확정하지 않은 것)
    const { suggestInvoiceLinked } = await import('@/lib/classifier.server')
    await suggestInvoiceLinked(admin, ids).catch(() => 0)
  } catch { /* 계정 확정 실패는 원래 조작(계산서 입금 연결 · 수금 확정)에 영향을 주지 않는다 */ }
  return out
}

// 조회만 — 지금 "나머지 계정 지정"이 필요한 내역(계산서 대금이 일부인데 계정이 없는 것)
export async function loadInvoiceRest(admin: SupabaseClient, rawIds: (string | null | undefined)[]): Promise<InvoiceRest[]> {
  const ids = Array.from(new Set(rawIds.filter((x): x is string => !!x)))
  if (!ids.length) return []
  const { data, error } = await admin.from('transactions').select(TX_COLS).in('id', ids.slice(0, 150))
  if (error) return []
  const info = await loadLinkInfo(admin, ids)
  if (!info) return []
  const out: InvoiceRest[] = []
  for (const tx of (data ?? []) as unknown as Tx[]) {
    const cv = coverOf(tx, info.get(tx.id))
    if (!tx.confirmed_account_id && cv?.kind === 'part') out.push({ id: tx.id, tx_date: String(tx.tx_date ?? '').slice(0, 10), counterparty: tx.counterparty_name ?? tx.description ?? null, amount: cv.amount, invoice: cv.invoice, rest: cv.amount - cv.invoice, sales: cv.sales })
  }
  return out
}

// 나머지 금액의 계정을 사람이 고른다 — 확정 계정 = 나머지용(invoice_split), 분개는 계산서 몫(1101 · 2001) + 나머지(고른 계정)
export async function confirmInvoiceRest(admin: SupabaseClient, txId: string, accountId: string, userId: string | null): Promise<{ error: string } | { ok: true }> {
  const rest = (await loadInvoiceRest(admin, [txId]))[0]
  if (!rest) return { error: '나머지 계정을 지정할 내역이 아닙니다(이미 계정이 정해졌거나 계산서 연결이 바뀜). 화면을 새로 고쳐 주세요.' }
  const { data: acc } = await admin.from('accounts').select('id, code, name, is_active').eq('id', accountId).maybeSingle()
  if (!acc || acc.is_active === false) return { error: '계정과목을 찾을 수 없습니다.' }
  const { data: done, error } = await admin.from('transactions').update({ confirmed_account_id: accountId, status: 'confirmed', confirmed_at: new Date().toISOString(), confirmed_by: userId, invoice_split: true, invoice_auto_confirmed: false })
    .eq('id', txId).is('confirmed_account_id', null).select('id')
  if (error) return { error: /invoice_split|invoice_auto_confirmed/.test(error.message) ? '1319 마이그레이션(계산서 대금 자동 확정)이 아직 적용되지 않았습니다. SQL 편집기에서 실행해주세요.' : error.message }
  if (!(done ?? []).length) return { error: '이미 계정이 정해진 내역입니다. 화면을 새로 고쳐 주세요.' }
  const jr = await syncTransactionJournal(admin, txId)
  if ('error' in jr) return { error: `계정은 확정했지만 분개를 전기하지 못했습니다: ${jr.error}` }
  return { ok: true }
}

// ── 기존분 정리 — 이미 계산서에 붙어 있는데 계정이 없는 내역 (분개장 화면 카드) ──
export interface AutoTarget { id: string; tx_date: string; counterparty: string | null; amount: number; sales: boolean; kind: 'full' | 'part'; invoice: number }
export async function loadAutoConfirmTargets(admin: SupabaseClient): Promise<{ data: AutoTarget[]; ready: boolean } | { error: string }> {
  const pays = await fetchAllRows<{ transaction_id: string }>((f, t) => admin.from('tax_invoice_payments').select('transaction_id').gt('amount', 0).order('id').range(f, t))
  if ('error' in pays) return { error: pays.error }
  const txIds = Array.from(new Set(pays.data.map(p => p.transaction_id)))
  const txs: Tx[] = []
  for (let i = 0; i < txIds.length; i += 150) {
    const { data, error } = await admin.from('transactions').select(TX_COLS).in('id', txIds.slice(i, i + 150)).is('confirmed_account_id', null).neq('status', 'confirmed').is('transfer_pair_id', null)
    if (error) return /invoice_auto_confirmed|invoice_split/.test(error.message) ? { data: [], ready: false } : { error: error.message }
    txs.push(...((data ?? []) as unknown as Tx[]))
  }
  if (!txs.length) return { data: [], ready: true }
  const info = await loadLinkInfo(admin, txs.map(t => t.id))
  if (!info) return { error: '계산서 입금 연결을 읽지 못했습니다.' }
  const out: AutoTarget[] = []
  for (const tx of txs) {
    const cv = coverOf(tx, info.get(tx.id)); if (!cv) continue
    out.push({ id: tx.id, tx_date: String(tx.tx_date ?? '').slice(0, 10), counterparty: tx.counterparty_name ?? tx.description ?? null, amount: cv.amount, sales: cv.sales, kind: cv.kind, invoice: cv.invoice })
  }
  return { data: out.sort((a, b) => b.tx_date.localeCompare(a.tx_date)), ready: true }
}
