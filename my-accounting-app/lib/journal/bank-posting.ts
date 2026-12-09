import type { SupabaseClient } from '@supabase/supabase-js'
import { type JournalDraft } from './types'
import { postJournal, unpostJournal } from './posting'

// 은행거래 자동분개 (업무 규칙). 회계 판단은 전부 여기서 끝나고, 저장은 post_journal(RPC)이 한다.
//
// 규칙(설계: docs/journal-design.md 자동분개 규칙표):
//   입금: (차) 보통예금(은행 GL) / (대) 분류계정
//   출금: (차) 분류계정 / (대) 보통예금(은행 GL)
//   * 거래처(vendor_id)는 손익/상대 계정 라인에 부여(거래처별 원장용). 보통예금 라인엔 부여하지 않음.
//   * 계좌 간 이체(transfer_pair_id)는 v1에서 자동분개 대상 아님(잔액 이동, 손익 무접촉) → 전기 제외.
//   * 금액 분할 (2026-12-08 사용자 결정 — docs/payment-track.md '결제 확인 조작별 분개 점검' ② 가 안):
//     입금을 **수익 계정**(accounts.type = income, 예: 상품매출 4001)으로 확정했는데 그 입금에 매출 계산서 입금(tax_invoice_payments)이 붙어 있으면,
//     계산서 몫은 (대) 외상매출금 1101(계산서 분개의 매출채권 회수), 나머지만 (대) 확정 계정으로 잡는다.
//     계산서 매출은 계산서 분개가 이미 잡았으므로 입금 전액을 수익으로 잡으면 매출이 두 번 잡힌다.
//     확정 계정이 수익이 아니면(1101 · 선수금 등 사람이 정한 것) 나누지 않는다 — 기확정 값을 바꾸지 않는다.
//     계산서 입금이 붙거나 풀릴 때마다 resyncBankJournals 로 다시 전기한다(멱등).
//   * 나머지 계정 지정 (1319, 2026-12-09): invoice_split = true 인 내역은 확정 계정이 "계산서 몫을 뺀 나머지 금액"의 계정이다 —
//     확정 계정 종류와 무관하게 나눈다. 매입 계산서 대금이 섞인 출금도 같은 방식((차) 미지급금 2001 = 계산서 몫 + (차) 확정 계정 = 나머지).

export interface BankTxForPosting {
  id: string
  tx_date: string
  description: string | null
  amount_in: number | null
  amount_out: number | null
  confirmed_account_id: string | null
  vendor_id: string | null
  transfer_pair_id: string | null
  invoice_split?: boolean | null   // 1319 — 확정 계정은 나머지 금액의 계정
}
// 계산서 몫 — 거래처별 금액(외상매출금 · 미지급금 줄의 거래처 = 계산서의 거래처). flow = 이 몫이 적용되는 현금 방향(매출 = 입금, 매입 = 출금)
export interface InvoiceSplit { receivableId: string; flow?: 'in' | 'out'; parts: { amount: number; vendor_id: string | null }[] }

export function buildBankPosting(
  tx: BankTxForPosting,
  glAccountId: string,
  split?: InvoiceSplit | null,
): JournalDraft | { error: string } {
  if (tx.transfer_pair_id) return { error: '계좌 간 이체는 v1 자동분개 대상이 아닙니다.' }
  if (!tx.confirmed_account_id) return { error: '확정된 계정과목이 없습니다.' }
  if (!glAccountId) return { error: '은행계좌의 GL 계정이 지정되지 않았습니다.' }

  const inflow = (tx.amount_in ?? 0) > 0
  const amount = inflow ? (tx.amount_in ?? 0) : (tx.amount_out ?? 0)
  if (amount <= 0) return { error: '전기할 금액이 없습니다.' }

  // 계산서 몫(입금액까지만) — 거래처별 외상매출금 줄 + 나머지는 확정 계정
  const splitLines: { account_id: string; side: 'credit' | 'debit'; amount: number; vendor_id: string | null; note: string }[] = []
  let rest = amount
  if (split && (split.flow ?? 'in') === (inflow ? 'in' : 'out')) {
    for (const p of split.parts) {
      const use = Math.min(rest, Math.round(p.amount))
      if (use <= 0) continue
      splitLines.push({ account_id: split.receivableId, side: inflow ? 'credit' : 'debit', amount: use, vendor_id: p.vendor_id ?? tx.vendor_id ?? null,
        note: inflow ? '매출 계산서 입금(외상매출금 회수)' : '매입 계산서 지급(미지급금 상계)' })
      rest -= use
    }
  }
  const lines = inflow
    ? [
        { account_id: glAccountId,            side: 'debit'  as const, amount, vendor_id: null },
        ...splitLines,
        ...(rest > 0 ? [{ account_id: tx.confirmed_account_id, side: 'credit' as const, amount: rest, vendor_id: tx.vendor_id ?? null }] : []),
      ]
    : [
        ...splitLines,
        ...(rest > 0 ? [{ account_id: tx.confirmed_account_id, side: 'debit'  as const, amount: rest, vendor_id: tx.vendor_id ?? null }] : []),
        { account_id: glAccountId,            side: 'credit' as const, amount, vendor_id: null },
      ]

  return {
    source_type: 'bank',
    source_id: tx.id,
    entry_date: tx.tx_date.slice(0, 10),
    description: tx.description,
    entry_type: 'normal',
    lines,
  }
}

// 이 입금의 계산서 몫 — 확정 계정이 수익 계정이고 매출 계산서 입금이 붙어 있을 때만. 읽지 못하면 나누지 않는다(지금까지의 동작).
export async function loadInvoiceSplit(admin: SupabaseClient, tx: { id: string; amount_in: number | null; amount_out?: number | null; confirmed_account_id: string | null; invoice_split?: boolean | null }): Promise<InvoiceSplit | null> {
  if (!tx.confirmed_account_id) return null
  const inflow = (tx.amount_in ?? 0) > 0
  const forced = tx.invoice_split === true   // 사람이 나머지 계정을 지정한 내역(1319) — 계정 종류와 무관하게 나눈다
  if (!forced) {
    if (!inflow) return null
    const { data: acc } = await admin.from('accounts').select('id, code, type').eq('id', tx.confirmed_account_id).maybeSingle()
    if (!acc || acc.type !== 'income') return null
  }
  const want = inflow ? 'sales' : 'purchase'   // 매출 계산서 = 입금, 매입 계산서 = 출금
  const { data: pays, error } = await admin.from('tax_invoice_payments').select('amount, tax_invoices(direction, vendor_id)').eq('transaction_id', tx.id)
  if (error || !(pays ?? []).length) return null
  const byVendor = new Map<string, number>()
  for (const p of (pays ?? []) as unknown as { amount: number | null; tax_invoices: { direction: string; vendor_id: string | null } | { direction: string; vendor_id: string | null }[] | null }[]) {
    const inv = Array.isArray(p.tax_invoices) ? p.tax_invoices[0] : p.tax_invoices
    const amt = Number(p.amount ?? 0)
    if (!inv || inv.direction !== want || amt <= 0) continue   // 양수 연결만(상계는 대상 아님)
    const k = inv.vendor_id ?? ''
    byVendor.set(k, (byVendor.get(k) ?? 0) + amt)
  }
  if (!byVendor.size) return null
  const { data: recv } = await admin.from('accounts').select('id').eq('code', inflow ? '1101' : '2001').maybeSingle()
  if (!recv) return null
  return { receivableId: recv.id as string, flow: inflow ? 'in' : 'out', parts: Array.from(byVendor, ([v, amount]) => ({ vendor_id: v || null, amount })) }
}

// 계산서 입금이 붙거나 풀린 통장 입금의 분개를 다시 맞춘다 — 계정이 확정된 입금만 실제로 바뀐다(미확정은 전기할 것이 없다). 실패해도 원래 조작에 영향을 주지 않는다.
export async function resyncBankJournals(admin: SupabaseClient, txIds: (string | null | undefined)[]): Promise<void> {
  for (const id of Array.from(new Set(txIds.filter((x): x is string => !!x)))) {
    try { await syncTransactionJournal(admin, id) } catch { /* 분개 재전기 실패는 삼킨다 */ }
  }
}

// 거래 1건의 분개를 현재 상태에 맞춰 동기화한다(전이 기반, 멱등).
//  - status='confirmed' & 계정 지정 & 이체 아님 → 전기(post)
//  - 그 외(미확정/해제/이체/계정없음)                → 전기 취소(unpost)
export async function syncTransactionJournal(
  admin: SupabaseClient,
  transactionId: string,
): Promise<{ ok: true } | { error: string }> {
  const COLS = 'id, tx_date, description, amount_in, amount_out, confirmed_account_id, vendor_id, transfer_pair_id, status, bank_account_id, bank_accounts(gl_account_id)'
  type Row = BankTxForPosting & { status: string; bank_accounts: { gl_account_id?: string | null } | null }
  let q = await admin.from('transactions').select(`${COLS}, invoice_split`).eq('id', transactionId).single()
  if (q.error && /invoice_split/.test(q.error.message)) q = await admin.from('transactions').select(COLS).eq('id', transactionId).single() as unknown as typeof q   // 1319 미적용
  if (q.error) return { error: q.error.message }
  const tx = q.data as unknown as Row

  const shouldPost =
    tx.status === 'confirmed' &&
    !!tx.confirmed_account_id &&
    !tx.transfer_pair_id &&
    ((tx.amount_in ?? 0) > 0 || (tx.amount_out ?? 0) > 0)

  if (!shouldPost) {
    return unpostJournal(admin, 'bank', transactionId).then(r => ('error' in r ? r : { ok: true as const }))
  }

  // 은행계좌 GL (미지정 시 보통예금 1001 폴백)
  let glAccountId = tx.bank_accounts?.gl_account_id ?? null
  if (!glAccountId) {
    const { data: def } = await admin.from('accounts').select('id').eq('code', '1001').single()
    glAccountId = (def?.id as string | undefined) ?? null
  }
  if (!glAccountId) return { error: '보통예금(1001) 계정을 찾을 수 없습니다.' }

  const draft = buildBankPosting(tx, glAccountId, await loadInvoiceSplit(admin, tx))
  if ('error' in draft) {
    // 전기 불가 사유면 기존 분개는 제거(정합성 유지)
    await unpostJournal(admin, 'bank', transactionId)
    return { error: draft.error }
  }

  const res = await postJournal(admin, draft)
  return 'error' in res ? res : { ok: true }
}
