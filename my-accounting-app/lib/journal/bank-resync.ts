import type { SupabaseClient } from '@supabase/supabase-js'
import { fetchAllRows } from '@/lib/fetch-all-rows'
import { buildBankPosting, loadInvoiceSplit, syncTransactionJournal, type BankTxForPosting } from './bank-posting'

// 통장 분개 금액 분할(2026-12-08)의 기존분 정리 — "지금 저장된 분개"와 "새 규칙으로 다시 전기했을 때의 분개"가 다른 입금을 찾는다.
// 대상 = 수익 계정으로 확정된 입금 중 매출 계산서 입금이 붙어 있는 것(lib/journal/bank-posting.ts loadInvoiceSplit 과 같은 조건).
// 미리보기(before → after)를 보여 주고, 사람이 고른 것만 다시 전기한다(분개 데이터 변경 = 사용자 승인 · 실행 후 검증).

export interface SplitLine { side: 'debit' | 'credit'; code: string | null; name: string; amount: number; vendor: string | null }
export interface SplitTarget {
  id: string; tx_date: string; counterparty_name: string | null; amount_in: number
  account: string                 // 확정 계정 '4004 외상매출금'
  to_receivable: number           // 외상매출금 회수로 옮겨질 금액
  stays: number                   // 확정 계정에 남는 금액
  before: SplitLine[]; after: SplitLine[]
}

const key = (ls: { side: string; account_id: string; amount: number; vendor_id?: string | null }[]) =>
  ls.map(l => `${l.side}|${l.account_id}|${l.amount}|${l.vendor_id ?? ''}`).sort().join(';')

export async function loadSplitTargets(admin: SupabaseClient, onlyIds?: string[]): Promise<{ data: SplitTarget[] } | { error: string }> {
  // 매출 계산서의 양수 입금이 붙은 통장 입금
  const pays = await fetchAllRows<{ transaction_id: string; amount: number | null; tax_invoices: { direction: string } | { direction: string }[] | null }>((f, t) =>
    admin.from('tax_invoice_payments').select('transaction_id, amount, tax_invoices(direction)').gt('amount', 0).order('id').range(f, t))
  if ('error' in pays) return { error: pays.error }
  let txIds = Array.from(new Set(pays.data.filter(p => (Array.isArray(p.tax_invoices) ? p.tax_invoices[0] : p.tax_invoices)?.direction === 'sales').map(p => p.transaction_id)))
  if (onlyIds) { const want = new Set(onlyIds); txIds = txIds.filter(id => want.has(id)) }
  if (!txIds.length) return { data: [] }

  // 수익 계정으로 확정된 입금만 — 계산서 입금이 붙은 입금 대부분은 외상매출금(1101)으로 확정돼 있어 대상이 아니다.
  //   여기서 걸러야 한다: 거르지 않으면 입금마다 분할 계산을 돌려 수천 번 조회하고 시간 초과가 난다(2026-12-09 카드가 안 보인 원인).
  const { data: incomeAccs, error: ae } = await admin.from('accounts').select('id').eq('type', 'income')
  if (ae) return { error: ae.message }
  const incomeIds = (incomeAccs ?? []).map(a => a.id as string)
  if (!incomeIds.length) return { data: [] }
  type Tx = BankTxForPosting & { status: string; counterparty_name: string | null; bank_accounts: { gl_account_id?: string | null } | null }
  const txs: Tx[] = []
  for (let i = 0; i < txIds.length; i += 100) {
    const { data, error } = await admin.from('transactions')
      .select('id, tx_date, description, counterparty_name, amount_in, amount_out, confirmed_account_id, vendor_id, transfer_pair_id, status, bank_accounts(gl_account_id)')
      .in('id', txIds.slice(i, i + 100)).eq('status', 'confirmed').in('confirmed_account_id', incomeIds).is('transfer_pair_id', null).gt('amount_in', 0)
    if (error) return { error: error.message }
    txs.push(...((data ?? []) as unknown as Tx[]))
  }
  const { data: def } = await admin.from('accounts').select('id').eq('code', '1001').maybeSingle()

  const rows: { tx: Tx; after: { side: 'debit' | 'credit'; account_id: string; amount: number; vendor_id?: string | null }[]; before: { side: 'debit' | 'credit'; account_id: string; amount: number; vendor_id: string | null }[] }[] = []
  for (const tx of txs) {
    const split = await loadInvoiceSplit(admin, tx)
    if (!split) continue   // 확정 계정이 수익이 아님 — 나누지 않는다
    const gl = tx.bank_accounts?.gl_account_id ?? (def?.id as string | undefined) ?? null
    if (!gl) continue
    const draft = buildBankPosting(tx, gl, split)
    if ('error' in draft) continue
    const { data: je } = await admin.from('journal_entries').select('id, journal_lines(side, account_id, amount, vendor_id)').eq('source_type', 'bank').eq('source_id', tx.id).maybeSingle()
    const before = ((je?.journal_lines ?? []) as { side: 'debit' | 'credit'; account_id: string; amount: number; vendor_id: string | null }[]).map(l => ({ ...l, amount: Number(l.amount) }))
    if (key(before) === key(draft.lines)) continue   // 이미 새 규칙대로 전기돼 있다
    rows.push({ tx, after: draft.lines, before })
  }
  if (!rows.length) return { data: [] }

  // 표시용 이름
  const accIds = Array.from(new Set(rows.flatMap(r => [...r.before, ...r.after].map(l => l.account_id).concat(r.tx.confirmed_account_id as string))))
  const venIds = Array.from(new Set(rows.flatMap(r => [...r.before, ...r.after].map(l => l.vendor_id).filter((x): x is string => !!x))))
  const acc = new Map<string, { code: string; name: string }>(), ven = new Map<string, string>()
  for (let i = 0; i < accIds.length; i += 150) { const { data } = await admin.from('accounts').select('id, code, name').in('id', accIds.slice(i, i + 150)); for (const a of data ?? []) acc.set(a.id as string, { code: a.code as string, name: a.name as string }) }
  for (let i = 0; i < venIds.length; i += 150) { const { data } = await admin.from('vendors').select('id, name').in('id', venIds.slice(i, i + 150)); for (const v of data ?? []) ven.set(v.id as string, v.name as string) }
  const show = (ls: { side: 'debit' | 'credit'; account_id: string; amount: number; vendor_id?: string | null }[]): SplitLine[] =>
    ls.map(l => ({ side: l.side, code: acc.get(l.account_id)?.code ?? null, name: acc.get(l.account_id)?.name ?? '(계정)', amount: l.amount, vendor: l.vendor_id ? ven.get(l.vendor_id) ?? null : null }))
      .sort((a, b) => (a.side === b.side ? 0 : a.side === 'debit' ? -1 : 1))
  return {
    data: rows.map(r => {
      const a = acc.get(r.tx.confirmed_account_id as string)
      const stays = r.after.filter(l => l.side === 'credit' && l.account_id === r.tx.confirmed_account_id).reduce((s, l) => s + l.amount, 0)
      return {
        id: r.tx.id, tx_date: String(r.tx.tx_date).slice(0, 10), counterparty_name: r.tx.counterparty_name, amount_in: Number(r.tx.amount_in ?? 0),
        account: a ? `${a.code} ${a.name}` : '(계정)', to_receivable: Number(r.tx.amount_in ?? 0) - stays, stays,
        before: show(r.before), after: show(r.after),
      }
    }).sort((a, b) => b.tx_date.localeCompare(a.tx_date)),
  }
}

// 고른 입금을 다시 전기하고, 전기 뒤 다시 대상을 계산해 남아 있지 않은지 검증한다.
export async function resyncSplitTargets(admin: SupabaseClient, ids: string[]): Promise<{ error: string } | { ok: true; done: string[]; failed: { id: string; error: string }[]; remaining: number }> {
  const uniq = Array.from(new Set(ids.filter(Boolean))).slice(0, 200)
  if (!uniq.length) return { error: '다시 전기할 입금을 고르세요.' }
  const cur = await loadSplitTargets(admin, uniq)
  if ('error' in cur) return cur
  const allowed = new Set(cur.data.map(t => t.id))
  const done: string[] = [], failed: { id: string; error: string }[] = []
  for (const id of uniq) {
    if (!allowed.has(id)) { failed.push({ id, error: '대상이 아닙니다(이미 다시 전기됐거나 조건이 바뀜).' }); continue }
    const r = await syncTransactionJournal(admin, id)
    if ('error' in r) failed.push({ id, error: r.error }); else done.push(id)
  }
  const after = await loadSplitTargets(admin, uniq)
  return { ok: true, done, failed, remaining: 'error' in after ? -1 : after.data.length }
}
