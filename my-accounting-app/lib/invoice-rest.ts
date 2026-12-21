import type { SupabaseClient } from '@supabase/supabase-js'
import { addInvoicePayment } from '@/lib/tax-invoice-payments.server'
import { syncTransactionJournal } from '@/lib/journal/bank-posting'
import { syncTransactionPaymentEntry } from '@/lib/vendor-ledger'
import { logLink } from '@/lib/match-log'

// ─────────────────────────────────────────────────────────
// 계산서 매칭 창 — 남은 금액 처리 (2026-12-21 사용자 승인, 시안 docs/mockups/계산서매칭_남은금액_처리_시안.html)
//  계산서에 붙인 통장 거래의 금액이 계산서들에 붙인 합보다 크면 "남은 금액"이 생긴다. 계정을 바로 묻지 않고 어떻게 할지부터 고른다:
//   ① 다른 계산서 대금 — 같은 거래처의 미확인 · 부분 확인 계산서에 이어서 붙인다(한 입금으로 여러 장)
//   ② 환불 · 반환     — 반대 방향 · 같은 금액 거래와 같은 계정으로 함께 확정해 서로 지운다(초과 입금 후 환불)
//                       계정은 고정(2026-12-21 사용자 결정): 매입 = 선급금(1201) · 매출 = 선수금. 그 밖의 계정이 맞으면 ③ 으로
//   ③ 그 밖           — 남은 금액의 계정을 직접 지정
//  분개: ① 은 계산서 입금 연결과 같음(전액이 계산서 대금이 되면 1319 자동 확정). ② · ③ 은 원 거래 = 계산서 몫(1101 · 2001) + 남은 금액(고른 계정)
//        — invoice_split 표시로 나눠 전기한다. 환불 거래는 고른 계정으로 확정. 통장 내역에서 손으로 한 것과 같은 결과다.
//  이미 계정이 확정된 거래도 대상이다(지금 계정을 보여 주고, 바꾸면 분개 재전기).
// ─────────────────────────────────────────────────────────

export const REFUND_WINDOW_DAYS = 60
const MAX_COMBO = 6, MAX_POOL = 14

export interface RestInvoice { id: string; issue_date: string; item_name: string | null; total: number; remaining: number }
export interface RestRefund { id: string; tx_date: string; who: string; amount: number; same_vendor: boolean; confirmed: boolean; account_name: string | null }
export interface RestItem {
  tx_id: string; tx_date: string; who: string
  sales: boolean                 // 매출 계산서(입금) / 매입 계산서(출금)
  amount: number                 // 거래 금액
  linked: number                 // 계산서들에 붙인 합
  rest: number                   // 남은 금액
  account: { id: string; code: string; name: string } | null   // 그 거래의 지금 계정
  confirmed: boolean
  // 처리가 필요한가 — 계정이 없거나, 거래 전액이 계산서 몫 계정(외상매출금 · 미지급금)으로 잡혀 남은 금액까지 그 계정에 들어가 있는 경우.
  //   사람이 남은 금액용 계정을 따로 정해 둔 거래만 false(한 줄로 접어 보여 준다)
  needs: boolean
  invoice_classified: boolean    // 이 계산서가 계정 분류됨 — 아니면 ② · ③ 은 분류 뒤에
  invoices: RestInvoice[]        // ① 후보
  preselect: string[]            // 남은 금액과 딱 맞는 한 장 · 합이 딱 맞는 조합(하나뿐일 때)
  refunds: RestRefund[]          // ② 후보
  refund_account: { id: string; code: string; name: string } | null   // ② 의 고정 계정 — 계정과목에 없으면 null(등록 안내)
}

const DAY = 86_400_000
const shift = (d: string, n: number) => new Date(new Date(d.slice(0, 10)).getTime() + n * DAY).toISOString().slice(0, 10)
const whoOf = (t: { counterparty_name: string | null; description: string | null }) => (t.counterparty_name ?? '').trim() || (t.description ?? '').trim()
const norm = (s: string) => s.replace(/\s|\(주\)|주식회사|㈜/g, '').toLowerCase()

// 합이 target 인 조합이 정확히 하나일 때만 돌려준다
function uniqueCombo(items: RestInvoice[], target: number): string[] | null {
  const pool = items.slice(0, MAX_POOL)
  const found: string[][] = []
  const pick: string[] = []
  const walk = (start: number, sum: number) => {
    if (found.length > 1) return
    if (sum === target && pick.length >= 2) { found.push(pick.slice()); return }
    if (pick.length >= MAX_COMBO || sum >= target) return
    for (let i = start; i < pool.length; i++) {
      if (sum + pool[i].remaining > target) continue
      pick.push(pool[i].id); walk(i + 1, sum + pool[i].remaining); pick.pop()
      if (found.length > 1) return
    }
  }
  walk(0, 0)
  return found.length === 1 ? found[0] : null
}

export async function loadInvoiceRestItems(admin: SupabaseClient, invoiceId: string): Promise<RestItem[] | { error: string }> {
  const { data: inv, error } = await admin.from('tax_invoices').select('id, direction, vendor_id, counterparty_name, counterparty_biz_number, confirmed_account_id').eq('id', invoiceId).maybeSingle()
  if (error) return { error: error.message }
  if (!inv) return { error: '계산서를 찾을 수 없습니다.' }
  const sales = inv.direction === 'sales'
  const { data: pays } = await admin.from('tax_invoice_payments').select('transaction_id, amount').eq('tax_invoice_id', invoiceId).gt('amount', 0)
  const txIds = Array.from(new Set((pays ?? []).map(p => p.transaction_id as string)))
  if (!txIds.length) return []

  const [{ data: txs }, { data: allPays }, { data: accts }] = await Promise.all([
    admin.from('transactions').select('id, tx_date, description, counterparty_name, amount_in, amount_out, confirmed_account_id, status, transfer_pair_id, vendor_id').in('id', txIds),
    admin.from('tax_invoice_payments').select('transaction_id, amount').in('transaction_id', txIds),
    admin.from('accounts').select('id, code, name'),
  ])
  const acct = new Map((accts ?? []).map(a => [a.id as string, { id: a.id as string, code: String(a.code ?? ''), name: String(a.name ?? '') }]))
  // ② 고정 계정 — 매입(더 보낸 돈을 돌려받음) = 선급금 1201, 매출(더 받은 돈을 돌려줌) = 선수금(이름으로 찾는다)
  const all = Array.from(acct.values())
  const refundAccount = sales ? all.find(a => a.name.replace(/\s/g, '') === '선수금') ?? null : all.find(a => a.code === '1201') ?? all.find(a => a.name.replace(/\s/g, '') === '선급금') ?? null
  const linkedBy = new Map<string, number>()
  for (const p of allPays ?? []) if (Number(p.amount ?? 0) > 0) linkedBy.set(p.transaction_id as string, (linkedBy.get(p.transaction_id as string) ?? 0) + Number(p.amount))

  const withRest = (txs ?? []).map(t => {
    const amount = Number((sales ? t.amount_in : t.amount_out) ?? 0)
    return { t, amount, linked: linkedBy.get(t.id as string) ?? 0 }
  }).filter(x => !x.t.transfer_pair_id && x.amount > 0 && x.amount - x.linked > 0)
  if (!withRest.length) return []

  // ① 같은 거래처의 미확인 · 부분 확인 계산서
  let iq = admin.from('tax_invoices').select('id, issue_date, item_name, total_amount').eq('direction', inv.direction).in('payment_status', ['unmatched', 'partial']).gt('total_amount', 0).neq('id', invoiceId).order('issue_date').limit(200)
  if (inv.vendor_id) iq = iq.eq('vendor_id', inv.vendor_id)
  else if (inv.counterparty_biz_number) iq = iq.eq('counterparty_biz_number', inv.counterparty_biz_number)
  else iq = iq.eq('counterparty_name', inv.counterparty_name ?? '')
  const { data: others } = await iq
  const otherIds = (others ?? []).map(o => o.id as string)
  const paidBy = new Map<string, number>()
  for (let i = 0; i < otherIds.length; i += 150) {
    const { data } = await admin.from('tax_invoice_payments').select('tax_invoice_id, amount').in('tax_invoice_id', otherIds.slice(i, i + 150))
    for (const p of data ?? []) paidBy.set(p.tax_invoice_id as string, (paidBy.get(p.tax_invoice_id as string) ?? 0) + Number(p.amount ?? 0))
  }
  const invoices: RestInvoice[] = (others ?? []).map(o => ({ id: o.id as string, issue_date: String(o.issue_date).slice(0, 10), item_name: (o.item_name as string | null) ?? null, total: Number(o.total_amount), remaining: Number(o.total_amount) - (paidBy.get(o.id as string) ?? 0) })).filter(o => o.remaining > 0)

  const name = norm(inv.counterparty_name ?? '')
  const out: RestItem[] = []
  for (const x of withRest) {
    const rest = x.amount - x.linked
    // ② 반대 방향 · 같은 금액 · 원 거래일 이후 60일
    const d = String(x.t.tx_date).slice(0, 10)
    const { data: rf } = await admin.from('transactions').select('id, tx_date, description, counterparty_name, vendor_id, status, confirmed_account_id, transfer_pair_id')
      .eq(sales ? 'amount_out' : 'amount_in', rest).gte('tx_date', d).lte('tx_date', shift(d, REFUND_WINDOW_DAYS)).is('transfer_pair_id', null).order('tx_date').limit(20)
    const refunds: RestRefund[] = (rf ?? []).filter(r => r.id !== x.t.id).map(r => {
      const who = whoOf(r as { counterparty_name: string | null; description: string | null })
      const same = (!!inv.vendor_id && r.vendor_id === inv.vendor_id) || (name.length >= 2 && norm(who).includes(name.slice(0, Math.min(name.length, 4))))
      return { id: r.id as string, tx_date: String(r.tx_date).slice(0, 10), who, amount: rest, same_vendor: same, confirmed: r.status === 'confirmed', account_name: r.confirmed_account_id ? acct.get(r.confirmed_account_id as string)?.name ?? null : null }
    }).sort((a, b) => Number(b.same_vendor) - Number(a.same_vendor) || a.tx_date.localeCompare(b.tx_date)).slice(0, 5)

    const exact = invoices.filter(i => i.remaining === rest)
    const preselect = exact.length === 1 ? [exact[0].id] : exact.length > 1 ? [] : (uniqueCombo(invoices, rest) ?? [])
    out.push({
      tx_id: x.t.id as string, tx_date: d, who: whoOf(x.t as { counterparty_name: string | null; description: string | null }), sales,
      amount: x.amount, linked: x.linked, rest,
      account: x.t.confirmed_account_id ? acct.get(x.t.confirmed_account_id as string) ?? null : null, confirmed: x.t.status === 'confirmed',
      needs: !x.t.confirmed_account_id || acct.get(x.t.confirmed_account_id as string)?.code === (sales ? '1101' : '2001'),
      invoice_classified: !!inv.confirmed_account_id,
      invoices, preselect, refunds, refund_account: refundAccount,
    })
  }
  return out
}

type Act =
  | { kind: 'invoices'; tx_id: string; invoice_ids: string[] }
  | { kind: 'refund'; tx_id: string; refund_tx_id: string }
  | { kind: 'account'; tx_id: string; account_id: string }

// 남은 금액의 계정 지정 — 이미 계정이 있어도 바꾼다(사람이 이 창에서 정한 것). 확정 계정 = 남은 금액용(invoice_split), 분개는 계산서 몫 + 남은 금액으로 나뉜다
async function setRestAccount(admin: SupabaseClient, txId: string, accountId: string, userId: string | null): Promise<{ error: string } | { ok: true }> {
  const { error } = await admin.from('transactions').update({ confirmed_account_id: accountId, status: 'confirmed', confirmed_at: new Date().toISOString(), confirmed_by: userId, invoice_split: true, invoice_auto_confirmed: false }).eq('id', txId)
  if (error) return { error: /invoice_split|invoice_auto_confirmed/.test(error.message) ? '1319 마이그레이션(계산서 대금 자동 확정)이 아직 적용되지 않았습니다. SQL 편집기에서 실행해주세요.' : error.message }
  const jr = await syncTransactionJournal(admin, txId)
  if ('error' in jr) return { error: `계정은 확정했지만 분개를 전기하지 못했습니다: ${jr.error}` }
  return { ok: true }
}

export async function applyInvoiceRest(admin: SupabaseClient, invoiceId: string, raw: unknown, userId: string | null): Promise<{ error: string } | { ok: true; message: string }> {
  const b = (raw ?? {}) as Act
  const items = await loadInvoiceRestItems(admin, invoiceId)
  if ('error' in items) return items
  const it = items.find(x => x.tx_id === b.tx_id)
  if (!it) return { error: '남은 금액이 없는 거래입니다(이미 처리됐거나 연결이 바뀜). 화면을 새로 고쳐 주세요.' }
  const won = (n: number) => n.toLocaleString('ko-KR')

  if (b.kind === 'invoices') {
    const chosen = it.invoices.filter(i => (b.invoice_ids ?? []).includes(i.id))   // 발행일 순(오래된 것부터 채운다)
    if (!chosen.length) return { error: '붙일 계산서를 고르세요.' }
    let left = it.rest, done = 0
    const linked: { invoice: string; amount: number }[] = []
    for (const i of chosen) {
      if (left <= 0) break
      const amt = Math.min(left, i.remaining)
      const r = await addInvoicePayment(admin, i.id, it.tx_id, amt, { userId })
      if (!r.ok) return { error: `${i.issue_date} 계산서: ${r.error}${done ? ` (앞의 ${done}장은 연결됨)` : ''}` }
      left -= amt; done++; linked.push({ invoice: i.id, amount: amt })
    }
    await logLink(admin, 'match', linked.map(l => ({ source_type: 'invoice_payment', source_id: it.tx_id, amount: l.amount })), '계산서 매칭 — 남은 금액을 다른 계산서에')
    return { ok: true, message: `계산서 ${done}장에 ${won(it.rest - left)}원을 연결했습니다.${left > 0 ? ` 아직 ${won(left)}원이 남았습니다.` : ''}` }
  }

  if (!it.invoice_classified) return { error: '이 계산서의 계정과목이 아직 없습니다. 계산서의 계정을 먼저 지정한 뒤 남은 금액을 처리하세요.' }
  if (b.kind === 'refund' && !it.refund_account) return { error: `계정과목에 ${it.sales ? '선수금' : '선급금'}이 없습니다. 계정과목 관리에서 추가한 뒤 다시 처리하거나, '그 밖'에서 계정을 직접 고르세요.` }
  const wantId = b.kind === 'refund' ? it.refund_account!.id : (b as { account_id?: string }).account_id ?? ''
  const { data: acc } = await admin.from('accounts').select('id, name, is_active').eq('id', wantId).maybeSingle()
  if (!acc || acc.is_active === false) return { error: b.kind === 'refund' ? `${it.refund_account!.name} 계정이 사용 중지 상태입니다. '그 밖'에서 계정을 직접 고르세요.` : '계정과목을 고르세요.' }

  if (b.kind === 'account') {
    const r = await setRestAccount(admin, it.tx_id, acc.id as string, userId)
    if ('error' in r) return r
    return { ok: true, message: `남은 ${won(it.rest)}원을 ${acc.name}(으)로 확정했습니다.` }
  }

  if (b.kind === 'refund') {
    const rf = it.refunds.find(r => r.id === b.refund_tx_id)
    if (!rf) return { error: '환불 거래를 찾을 수 없습니다. 화면을 새로 고쳐 주세요.' }
    const { data: t } = await admin.from('transactions').select('id, tx_date, description, vendor_id, amount_out, status, confirmed_account_id').eq('id', rf.id).maybeSingle()
    if (!t) return { error: '환불 거래를 찾을 수 없습니다.' }
    if (t.status === 'confirmed' && t.confirmed_account_id && t.confirmed_account_id !== acc.id) return { error: `환불 거래가 이미 다른 계정(${rf.account_name ?? ''})으로 확정돼 있습니다. 통장 내역에서 그 거래의 확정을 푼 뒤 다시 처리하세요.` }
    const r1 = await setRestAccount(admin, it.tx_id, acc.id as string, userId)
    if ('error' in r1) return r1
    // 환불 거래 — 같은 계정으로 확정, 거래처가 비어 있으면 계산서 거래처로
    const { data: inv } = await admin.from('tax_invoices').select('vendor_id').eq('id', invoiceId).maybeSingle()
    const patch: Record<string, unknown> = { confirmed_account_id: acc.id, status: 'confirmed', confirmed_at: new Date().toISOString(), confirmed_by: userId }
    const fillVendor = !t.vendor_id && inv?.vendor_id
    if (fillVendor) patch.vendor_id = inv!.vendor_id
    const { error: ue } = await admin.from('transactions').update(patch).eq('id', rf.id)
    if (ue) return { error: `남은 금액의 계정은 확정했지만 환불 거래를 확정하지 못했습니다: ${ue.message}` }
    if (fillVendor) await syncTransactionPaymentEntry(admin, { transactionId: rf.id, prevVendorId: null, newVendorId: inv!.vendor_id as string, amountOut: Number(t.amount_out ?? 0), txDate: t.tx_date as string, description: (t.description as string | null) || null }).catch(() => null)
    const jr = await syncTransactionJournal(admin, rf.id)
    if ('error' in jr) return { error: `두 거래의 계정은 확정했지만 환불 거래의 분개를 전기하지 못했습니다: ${jr.error}` }
    return { ok: true, message: `남은 ${won(it.rest)}원과 환불 거래를 ${acc.name}(으)로 함께 확정했습니다 — 서로 지워집니다.` }
  }
  return { error: '처리 방법을 고르세요.' }
}
