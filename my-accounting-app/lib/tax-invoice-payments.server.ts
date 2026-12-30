import type { SupabaseClient } from '@supabase/supabase-js'
import { syncTransactionJournal } from '@/lib/journal/bank-posting'
import { reconcileInvoiceLinked } from '@/lib/journal/bank-invoice-confirm'
import { learnBankKeyword, type LearnResult } from '@/lib/keyword-learn.server'
import { loadTxUsage, txLeft } from '@/lib/tx-used.server'
import { FROM_ORDER_BLOCK, syncInvoicePaymentsFromOrders, syncOrderMatchesFromInvoices } from '@/lib/link-sync'
import { logLink } from './match-log'

// 목록/상세 API에서 공통으로 사용하는 세금계산서 select — 결제 연결 내역(payments)을
// 함께 내려줘서 한 계산서에 여러 거래내역이 부분금액으로 연결된 경우도 화면에서 바로 표현한다.
export const TAX_INVOICE_SELECT = `
  id, approval_number, issue_date, issued_date, direction, tax_type,
  vendor_id, counterparty_name, counterparty_biz_number,
  supply_amount, tax_amount, total_amount, item_name, note,
  matched_transaction_id, payment_status, payment_memo,
  confirmed_account_id, classified_by,
  created_at, updated_at,
  matched_transaction:transactions!matched_transaction_id (
    tx_date, tx_time, amount_in, amount_out, account_alias,
    bank_accounts ( bank_name, account_number, alias )
  ),
  payments:tax_invoice_payments (
    id, amount, transaction_id, created_at, from_order_sync,
    transaction:transactions (
      tx_date, tx_time, description, counterparty_name, amount_in, amount_out, account_alias,
      bank_accounts ( bank_name, account_number, alias )
    )
  )
`

type Admin = SupabaseClient

// 결제 연결 내역 합계로 payment_status·matched_transaction_id(최근 연결 거래, 표시용)를 재계산
// 상태 3단계 (1302, 2026-11-17): 미확인(붙은 입금 없음) · 부분 확인(일부) · 확인됨(합계만큼, 또는 수동 확인).
//   payment_manual = 사람이 입금 연결과 무관하게 확인됨으로 바꾼 계산서 — 입금을 붙이거나 풀어도 확인됨을 지우지 않는다
//   (예전에는 수동 확인한 계산서에 입금을 일부 붙이면 미확인으로 되돌아갔다).
// 1302 미적용 환경: payment_manual 칸이 없으면 수동 확인 없음으로 보고, 'partial' 저장이 막히면 예전처럼 미확인으로 둔다.
export async function recalcInvoiceStatus(admin: Admin, invoiceId: string) {
  let manual = false
  let total: number
  const withManual = await admin.from('tax_invoices').select('total_amount, payment_manual').eq('id', invoiceId).single()
  if (withManual.error) {
    const { data: invoice } = await admin.from('tax_invoices').select('total_amount').eq('id', invoiceId).single()
    if (!invoice) return
    total = invoice.total_amount as number
  } else {
    if (!withManual.data) return
    total = withManual.data.total_amount as number
    manual = withManual.data.payment_manual === true
  }

  const { data: payments } = await admin
    .from('tax_invoice_payments')
    .select('transaction_id, amount, created_at')
    .eq('tax_invoice_id', invoiceId)
    .order('created_at', { ascending: false })

  const paidTotal = (payments ?? []).reduce((s, p) => s + (p.amount as number), 0)
  // 음수(수정) 계산서는 상계 연결(음수 금액)이 총액에 도달해야 확인됨 —
  // 부호 없이 비교하면 연결 0원일 때도 0 >= 음수총액이라 잘못 matched가 된다
  const full = total >= 0 ? paidTotal >= total : paidTotal <= total
  const some = total >= 0 ? paidTotal > 0 : paidTotal < 0
  const status = manual || full ? 'matched' : some ? 'partial' : 'unmatched'
  const latestTransactionId = (payments?.[0]?.transaction_id as string | undefined) ?? null

  const { error } = await admin
    .from('tax_invoices')
    .update({ payment_status: status, matched_transaction_id: latestTransactionId })
    .eq('id', invoiceId)
  if (error && status === 'partial') {
    // 1302 전 — 'partial'을 받지 않는다. 예전 2단계로 저장
    await admin.from('tax_invoices').update({ payment_status: 'unmatched', matched_transaction_id: latestTransactionId }).eq('id', invoiceId)
  }
}

// 막힘 이유(code) — tx_dir: 방향이 틀림 · tx_used: 내역의 남은 금액보다 큼 · round_off: 1원 단위 차이(사람이 확인하면 단수 차이로 처리)
export interface OrderUse { order_id: string; order_no: string | null; label: string; amount: number; linked: boolean; link_amount: number }
//   round_off 의 kind — over: 계산서 남은 금액이 내역보다 1~9원 큼(내역 남은 금액만 붙임) · short: 내역을 다 붙여도 계산서가 1~9원 남음
type Result = { ok: true; learn?: LearnResult | null; round_off?: number; amount?: number }
  | { ok: false; error: string; code?: 'tx_dir' | 'tx_used' | 'round_off'; kind?: 'over' | 'short'; left?: number; diff?: number; orders?: OrderUse[] }

// ── 매칭 학습 (거래처 마스터 정책 §7) ─────────────────────────
// 사용자가 계산서와 거래내역을 연결한 판단을 데이터로 축적한다:
//   ① 거래내역에 거래처 태깅 (다음 자동매칭에서 같은 거래처 거래로 즉시 후보화)
//   ② 입금자명/적요를 거래처 별칭으로 저장 (같은 표기가 다시 오면 자동 인식)
//   ③ 거래처에 사업자번호가 없으면 계산서의 번호로 백필 (최상위 매칭 키 확보)
// 부분결제 연결에서도 학습한다. 실패해도 연결 자체에는 영향을 주지 않는다.
async function learnFromPaymentLink(admin: Admin, invoiceId: string, transactionId: string): Promise<LearnResult | null> {
  try {
    const { data: inv } = await admin
      .from('tax_invoices')
      .select('vendor_id, counterparty_biz_number')
      .eq('id', invoiceId)
      .single()
    if (!inv?.vendor_id) return null

    const { data: tx } = await admin
      .from('transactions')
      .select('vendor_id, counterparty_name, description')
      .eq('id', transactionId)
      .single()
    if (!tx) return null

    // ① 거래내역 거래처 태깅 (비어 있을 때만 — 수동 지정 존중)
    if (!tx.vendor_id) {
      await admin.from('transactions').update({ vendor_id: inv.vendor_id }).eq('id', transactionId)
      // 이미 계정이 확정된 입금이면 분개 줄의 거래처도 맞춘다(2026-12-08 분개 점검 — 채우기만 하면 분개에는 거래처가 빈 채로 남았다). 미확정이면 아무 일도 없다
      await syncTransactionJournal(admin, transactionId).catch(() => null)
    }

    // ③ 사업자번호 백필
    if (inv.counterparty_biz_number) {
      const { data: v } = await admin.from('vendors').select('biz_number').eq('id', inv.vendor_id).maybeSingle()
      if (v && !v.biz_number) await admin.from('vendors').update({ biz_number: inv.counterparty_biz_number }).eq('id', inv.vendor_id)
    }

    // ② 입금자명/적요 → 통장 키워드. 2글자 이하 · 사람 이름 · 다른 매출처에 있음 · 다른 지점 이름이면 학습 후보로(429, 2026-12-30)
    const text = ((tx.counterparty_name as string | null) ?? (tx.description as string | null) ?? '').trim()
    return await learnBankKeyword(admin, inv.vendor_id as string, text, { transaction_id: transactionId, tax_invoice_id: invoiceId, origin: '계산서 입금 연결' })
  } catch {
    return null   // 학습 실패는 조용히 무시 (연결 결과에 영향 없음)
  }
}

// 거래내역 1건을 계산서에 지정한 금액만큼 연결 (분할/합산 결제 공용)
// 같은 거래내역이 이미 연결되어 있으면 금액을 갱신한다.
// 수정(음수) 계산서는 음수 금액으로 연결한다(상계) — 순액 지급 시 원 계산서와
// 같은 출금에 함께 연결하면 거래 배분 합이 실제 출금액과 일치한다 (063).
export async function addInvoicePayment(
  admin: Admin, invoiceId: string, transactionId: string, amountIn: number,
  // auto = 시스템이 붙인 것(자동 매칭) — 계정 자동 확정을 하지 않고 추천만 채운다. 사람이 붙였으면 전액 계산서 대금인 내역의 계정을 확정한다(1319)
  // roundOff = 1원 단위 차이(1~9원)를 사람이 단수 차이로 확인함(2026-12-30 사용자 결정) — 내역의 남은 금액만 붙이고 계산서는 확인됨(수동 확인 · 메모)
  //   undefined = 아직 안 물어봄(차이가 있으면 code round_off 로 묻는다) · true = 단수 차이로 처리 · false = 단수 처리 없이(short 면 부분 확인으로 붙임)
  // askShort = 내역을 다 붙여도 계산서가 1~9원 남는 경우(short)도 묻는다 — 계산서 개별 매칭 창에서만(다른 경로는 전처럼 부분 확인으로 붙인다)
  opts: { auto?: boolean; userId?: string | null; roundOff?: boolean; askShort?: boolean } = {},
): Promise<Result> {
  let amount = amountIn
  if (!Number.isFinite(amount) || amount === 0) {
    return { ok: false, error: '연결할 금액은 0이 될 수 없습니다.' }
  }

  const { data: invoice } = await admin
    .from('tax_invoices')
    .select('total_amount, direction, payment_memo')
    .eq('id', invoiceId)
    .single()
  if (!invoice) return { ok: false, error: '세금계산서를 찾을 수 없습니다.' }

  const total = invoice.total_amount as number
  if (total >= 0 && amount < 0) {
    return { ok: false, error: '양수 계산서에는 양수 금액만 연결할 수 있습니다.' }
  }
  if (total < 0 && amount > 0) {
    return { ok: false, error: '수정(음수) 계산서는 음수 금액(상계)으로 연결됩니다. — 063 마이그레이션 적용 필요' }
  }

  const { data: existing } = await admin
    .from('tax_invoice_payments')
    .select('amount, transaction_id')
    .eq('tax_invoice_id', invoiceId)
  const alreadyPaid = (existing ?? [])
    .filter(p => p.transaction_id !== transactionId)
    .reduce((s, p) => s + (p.amount as number), 0)

  const remaining = total - alreadyPaid
  // 양수: 초과 금지 / 음수: 더 큰 음수(과상계) 금지
  if ((total >= 0 && amount > remaining) || (total < 0 && amount < remaining)) {
    return { ok: false, error: `합계금액을 초과합니다. (연결 가능 금액: ${remaining.toLocaleString('ko-KR')}원)` }
  }

  // 통장 내역 쪽 검사(2026-12-30 — 저장할 때 서버가 다시 본다): 방향 · 남은 금액(계산서 · 주문 수금 · 현금영수증 · 이전 처리분을 모두 뺀 것)
  const sales = invoice.direction === 'sales'
  const { data: tx } = await admin.from('transactions').select('amount_in, amount_out').eq('id', transactionId).maybeSingle()
  if (!tx) return { ok: false, error: '통장 내역을 찾을 수 없습니다.' }
  const txAmt = Number((sales ? tx.amount_in : tx.amount_out) ?? 0)
  if (!(txAmt > 0)) return { ok: false, code: 'tx_dir', error: sales ? '매출 계산서에는 통장 입금만 붙일 수 있습니다.' : '매입 계산서에는 통장 출금만 붙일 수 있습니다.' }
  let roundOff = 0
  if (amount > 0) {
    const usage = await loadTxUsage(admin, [transactionId])
    const u = usage.get(transactionId)
    const left = txLeft(txAmt, u, { invoiceId })
    if (amount > left) {
      const diff = amount - left
      // 1원 단위 차이(1~9원) · 계산서 남은 금액을 다 붙이려는 경우 — 사람이 확인하면 단수 차이로 처리
      if (left > 0 && diff <= 9 && amount === remaining && opts.roundOff !== false) {
        if (opts.roundOff !== true) return { ok: false, code: 'round_off', kind: 'over', left, diff, error: `금액이 ${diff}원 다릅니다. 내역의 남은 금액은 ${left.toLocaleString('ko-KR')}원입니다.` }
        amount = left; roundOff = diff
      } else {
        // 주문 수금에 이미 쓰인 입금이면 주문 ↔ 계산서 연결을 안내한다(같은 돈을 양쪽에 따로 붙이지 않게)
        const orders: OrderUse[] = []
        if (sales && u?.order.size) {
          const ids = Array.from(u.order.keys())
          const [{ data: os }, { data: links }] = await Promise.all([
            admin.from('erp_orders').select('id, order_no, bank_name, branch_name').in('id', ids),
            admin.from('erp_order_invoices').select('order_id, amount').eq('tax_invoice_id', invoiceId),
          ])
          const linkedSum = (links ?? []).reduce((x, l) => x + Number(l.amount ?? 0), 0)
          for (const o of os ?? []) {
            const a = u.order.get(o.id as string) ?? 0
            orders.push({ order_id: o.id as string, order_no: (o.order_no as string | null) ?? null, label: [o.bank_name, o.branch_name].filter(Boolean).join(' '), amount: a,
              linked: (links ?? []).some(l => l.order_id === o.id), link_amount: Math.max(0, Math.min(a, total - linkedSum)) })
          }
        }
        const where = orders.length ? ` 이 입금은 ${orders.map(o => `주문 ${o.order_no ?? ''} 수금`).join(', ')}에 이미 쓰였습니다.` : ''
        return { ok: false, code: 'tx_used', left: Math.max(0, left), orders,
          error: `통장 내역의 남은 금액(${Math.max(0, left).toLocaleString('ko-KR')}원)보다 큰 금액은 붙일 수 없습니다.${where}${orders.some(o => !o.linked) ? ' 같은 거래면 주문과 이 계산서를 연결하세요 — 입금이 계산서로 자동으로 넘어옵니다.' : ''}` }
      }
    } else if ((opts.askShort || opts.roundOff === true) && total > 0 && amount === left && remaining - amount >= 1 && remaining - amount <= 9 && opts.roundOff !== false) {
      // 내역의 남은 금액을 다 붙여도 계산서가 1~9원 남는 경우(KT 62,140 출금 ↔ 계산서 62,147) — 사람이 확인하면 단수 차이로 확인됨
      const diff = remaining - amount
      if (opts.roundOff !== true) return { ok: false, code: 'round_off', kind: 'short', left, diff, error: `이 내역을 다 붙여도 계산서가 ${diff}원 남습니다.` }
      roundOff = diff
    }
  }

  const { error } = await admin
    .from('tax_invoice_payments')
    .upsert({ tax_invoice_id: invoiceId, transaction_id: transactionId, amount, from_order_sync: false }, { onConflict: 'tax_invoice_id,transaction_id' })   // 직접 붙이면 직접 행(넘어온 행이 있었어도 덮어씀)
  if (error) {
    return {
      ok: false,
      error: /amount_check/.test(error.message)
        ? '수정(음수) 계산서 상계 연결에는 063 마이그레이션(payment_netting) 적용이 필요합니다.'
        : error.message,
    }
  }

  if (roundOff) {
    // 단수 차이 — 계산서는 확인됨(수동 확인)으로 두고 메모를 남긴다. 차이는 분개하지 않는다(결산 때 세무사가 정리)
    const memo = `단수 차이 ${roundOff}원(입금 ${amount.toLocaleString('ko-KR')}원)`
    const prev = (invoice.payment_memo as string | null)?.trim()
    const { error: me } = await admin.from('tax_invoices').update({ payment_manual: true, payment_memo: prev ? `${prev} · ${memo}` : memo }).eq('id', invoiceId)
    if (me) await admin.from('tax_invoices').update({ payment_memo: prev ? `${prev} · ${memo}` : memo }).eq('id', invoiceId)   // 1302 전 — 메모만
  }
  await recalcInvoiceStatus(admin, invoiceId)
  const learn = opts.auto ? null : await learnFromPaymentLink(admin, invoiceId, transactionId)   // 자동 매칭은 배우지 않는다(2026-12-30)
  // 이 계산서가 주문에 연결돼 있으면 붙인 입금을 주문 수금으로도 넘긴다 (1302 — 매출 계산서만, 내부에서 판정)
  await syncOrderMatchesFromInvoices(admin, [invoiceId], '계산서 입금 연결')
  await syncInvoicePaymentsFromOrders(admin, [invoiceId])   // 직접 붙인 것과 겹치는 넘어온 행을 정리
  // 계정 자동 확정(전액 계산서 대금 · 사람이 붙인 경우) · 분개 재전기(계산서 몫 분할) · 추천 채우기
  await reconcileInvoiceLinked(admin, [transactionId], { autoConfirm: !opts.auto, userId: opts.userId ?? null })
  return { ok: true, learn, round_off: roundOff || undefined, amount }
}

// 넘어온 입금(from_order_sync — 주문 수금에서 자동으로 넘어옴, 1302 2단계)은 여기서 지우지 않는다. 주문 쪽 수금을 풀면 함께 풀린다.
type Why = { code: string; text: string } | null
// reason: 해제 사유(1307) — 매출 계산서는 필수(라우트가 검사), 이력에 사유 · 사람 · 시각이 남는다
export async function removeInvoicePayment(admin: Admin, invoiceId: string, paymentId: string, reason: Why = null): Promise<Result> {
  const { data: row } = await admin.from('tax_invoice_payments').select('id, from_order_sync, transaction_id, amount').eq('id', paymentId).eq('tax_invoice_id', invoiceId).maybeSingle()
  if (row?.from_order_sync) return { ok: false, error: FROM_ORDER_BLOCK }
  await admin.from('tax_invoice_payments').delete().eq('id', paymentId).eq('tax_invoice_id', invoiceId)
  if (row) await logLink(admin, 'unmatch', [{ id: row.id, source_type: 'invoice_payment', source_id: row.transaction_id, amount: row.amount }], '계산서 입금 해제', reason)
  await recalcInvoiceStatus(admin, invoiceId)
  await syncOrderMatchesFromInvoices(admin, [invoiceId], '계산서 입금 해제', reason)   // 넘어갔던 주문 수금도 함께 푼다
  await syncInvoicePaymentsFromOrders(admin, [invoiceId])                       // 직접 행이 빠진 자리를 주문 수금이 채울 수 있으면 채운다
  await reconcileInvoiceLinked(admin, [row?.transaction_id as string | undefined])   // 자동 확정했던 내역이면 미분류로 되돌린다
  return { ok: true }
}

// 전부 해제 — 직접 붙인 입금만 지운다. 넘어온 입금은 남는다(남은 것이 있으면 알려 준다).
export async function clearInvoicePayments(admin: Admin, invoiceId: string, reason: Why = null): Promise<Result> {
  const { data: rows } = await admin.from('tax_invoice_payments').select('id, transaction_id, amount').eq('tax_invoice_id', invoiceId).eq('from_order_sync', false)
  await admin.from('tax_invoice_payments').delete().eq('tax_invoice_id', invoiceId).eq('from_order_sync', false)
  await logLink(admin, 'unmatch', (rows ?? []).map(r => ({ id: r.id, source_type: 'invoice_payment', source_id: r.transaction_id, amount: r.amount })), '계산서 입금 해제', reason)
  await recalcInvoiceStatus(admin, invoiceId)
  await syncOrderMatchesFromInvoices(admin, [invoiceId], '계산서 입금 해제', reason)
  await syncInvoicePaymentsFromOrders(admin, [invoiceId])
  await reconcileInvoiceLinked(admin, (rows ?? []).map(r => r.transaction_id as string))
  const { count } = await admin.from('tax_invoice_payments').select('id', { count: 'exact', head: true }).eq('tax_invoice_id', invoiceId).eq('from_order_sync', true)
  return (count ?? 0) > 0 ? { ok: false, error: `직접 붙인 입금은 해제했습니다. 남은 ${count}건은 ${FROM_ORDER_BLOCK}` } : { ok: true }
}
