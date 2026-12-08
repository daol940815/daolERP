import type { SupabaseClient } from '@supabase/supabase-js'
import type { Editor } from './orders-portal'
import { resolveReason } from './payment-reasons'
import { loadInvoiceSettled, loadSettlements, settlePartial } from './source-settle'
import { invoiceApprovalDigits, invoiceApprovalFmt, loadRecordInvoiceShare, loadRecordInvoiceTotals, matchRowsBySource } from './payment-records'
import { addInvoicePayment, removeInvoicePayment } from './tax-invoice-payments.server'
import { logLink } from './match-log'

// ── 이전 주문과 합쳐 발행한 계산서 (1316, 2026-12-08 사용자 결정 — 시안 docs/mockups/계산서_이전주문합산_시안.html) ──
// 예: 12-04 주문 54,000 + 신규 ERP에 없는 10-20 주문 646,000 = 계산서 700,000 한 장. 결제 기록(계산서 발행)은 54,000.
//  ① markInvoiceExcess — 계산서를 주문에 연결한 뒤, 계산서의 남는 금액을 "이전 주문분"으로 표시(이전 처리분, source_type 'invoice').
//     남는 금액 = 합계 − 주문에 연결한 금액 − 같은 승인번호 다른 기록이 아직 연결하지 않은 몫. 다른 주문의 연결 후보에서 빠진다.
//  ② confirmViaInvoice — 고객이 계산서 합계로 한 번에 입금한 경우: 그 입금을 계산서에 붙인다(= 회계 › 계산서 내역의 입금 연결).
//     연결 동기화(lib/link-sync.ts)가 주문에 연결 금액만큼만 수금으로 넘기고 결제 기록을 확정한다.
//     계산서에 이전 주문분 표시가 있으면 입금의 나머지도 같은 금액만큼 이전 처리분(일부)으로 표시한다 — 입금대장 · 다른 후보에 남지 않게.
//  ③ releaseViaInvoice — ②로 확정한 기록을 매칭 대기에서 해제하면 계산서에 붙인 입금 · 입금 쪽 이전 처리분 표시를 함께 푼다.
// "이전 처리분" = 신규 ERP 주문에 붙일 대상이 아니라는 표시일 뿐, 돈을 받았다는 뜻이 아니다 — 계산서의 입금 상태(미확인 · 부분 확인 · 확인됨)는 그대로 둔다.

const won = (n: number) => n.toLocaleString('ko-KR')
const chunk = <T,>(a: T[], n: number) => { const o: T[][] = []; for (let i = 0; i < a.length; i += n) o.push(a.slice(i, i + n)); return o }

export async function markInvoiceExcess(admin: SupabaseClient, recordId: string, invoiceId: string, rawReason: unknown, rawMemo: unknown, editor: Editor):
  Promise<{ error: string } | { ok: true; amount: number }> {
  const reason = resolveReason('settle', rawReason)
  if ('error' in reason) return reason
  const note = String(rawMemo ?? '').trim()
  if (note.length < 2) return { error: '메모에 어느 주문분인지 적어 주세요.' }
  const { data: rec } = await admin.from('order_payment_records').select('id, method, amount, approval_number, vendor_id').eq('id', recordId).maybeSingle()
  if (!rec || rec.method !== 'invoice') return { error: '계산서 발행 기록을 찾을 수 없습니다.' }
  const { data: inv } = await admin.from('tax_invoices').select('id, total_amount, issue_date, approval_number, direction, vendor_id').eq('id', invoiceId).maybeSingle()
  if (!inv || inv.direction !== 'sales') return { error: '매출 계산서를 찾을 수 없습니다.' }
  const appr = invoiceApprovalDigits(rec.approval_number as string | null)
  if (appr.length !== 24 || appr !== invoiceApprovalDigits(inv.approval_number as string | null)) return { error: '이 기록에 적은 승인번호의 계산서가 아닙니다.' }
  const { data: recOrders } = await admin.from('order_payment_record_orders').select('order_id').eq('record_id', recordId)
  const mine = new Set((recOrders ?? []).map(o => o.order_id as string))
  const { data: links } = await admin.from('erp_order_invoices').select('order_id, amount').eq('tax_invoice_id', invoiceId)
  const used = (links ?? []).reduce((s, l) => s + Number(l.amount ?? 0), 0)
  if (!(links ?? []).some(l => mine.has(l.order_id as string))) return { error: '먼저 이 기록의 주문에 계산서를 연결하세요.' }
  if ((await loadInvoiceSettled(admin, [invoiceId])).get(invoiceId)) return { error: '이 계산서는 이미 이전 주문분이 표시돼 있습니다 — 입금대장 › 이전 처리분 보기에서 확인하세요.' }
  // 같은 승인번호의 다른 기록이 아직 연결하지 않은 몫은 남겨 둔다
  const { data: sibs } = await admin.from('order_payment_records').select('id, amount').eq('method', 'invoice').neq('id', recordId).in('approval_number', [appr, invoiceApprovalFmt(appr)])
  let sibNeed = 0
  if (sibs?.length) {
    const sibOrders: string[] = []
    for (const ch of chunk(sibs.map(x => x.id as string), 150)) {
      const { data } = await admin.from('order_payment_record_orders').select('order_id').in('record_id', ch)
      sibOrders.push(...(data ?? []).map(o => o.order_id as string))
    }
    const share = await loadRecordInvoiceShare(admin, sibOrders)
    sibNeed = sibs.reduce((s, x) => s + Math.max(0, Number(x.amount ?? 0) - (share.get(x.id as string) ?? 0)), 0)
  }
  const total = Number(inv.total_amount ?? 0)
  const left = total - used - sibNeed
  if (left <= 0) return { error: '계산서에 남는 금액이 없습니다.' }
  const nos: string[] = []
  for (const ch of chunk(Array.from(mine), 150)) {
    const { data } = await admin.from('erp_orders').select('order_no').in('id', ch)
    nos.push(...(data ?? []).map(o => String(o.order_no ?? '')).filter(Boolean))
  }
  const r = await settlePartial(admin, {
    source_type: 'invoice', source_id: invoiceId, amount: left, tx_date: String(inv.issue_date).slice(0, 10),
    label: `계산서 승인 ${invoiceApprovalFmt(appr)} · 합계 ${won(total)}`, vendor_id: (rec.vendor_id as string | null) ?? (inv.vendor_id as string | null) ?? null, record_id: recordId,
  }, reason, `${note} · 나머지 ${won(used)}원 → ${nos.join(', ')}`, editor)
  if ('error' in r) return r
  return { ok: true, amount: left }
}

// ①-2 markInvoiceRemainder — 계산서 연결 창에서 바로 표시 (2026-12-08 사용자 승인). 결제 기록의 승인번호와 무관하다:
//     승인번호를 적지 않은 기록 · 계산서를 여러 장으로 나눠 발행한 경우(국민은행 연희동지점 — 주문 2건 + 11월 이전 주문을 계산서 2장으로)에 쓴다.
//     주문에 연결하고 남는 금액 전부를 표시한다. expect = 화면이 본 남는 금액 — 그 사이 다른 연결이 생겨 달라졌으면 거부한다.
export async function markInvoiceRemainder(admin: SupabaseClient, invoiceId: string, expect: number, rawReason: unknown, rawMemo: unknown, editor: Editor):
  Promise<{ error: string } | { ok: true; amount: number }> {
  const reason = resolveReason('settle', rawReason)
  if ('error' in reason) return reason
  const note = String(rawMemo ?? '').trim()
  if (note.length < 2) return { error: '메모에 어느 주문분인지 적어 주세요.' }
  const { data: inv } = await admin.from('tax_invoices').select('id, total_amount, issue_date, approval_number, direction, vendor_id').eq('id', invoiceId).maybeSingle()
  if (!inv || inv.direction !== 'sales' || !(Number(inv.total_amount ?? 0) > 0)) return { error: '매출 계산서를 찾을 수 없습니다.' }
  const { data: links } = await admin.from('erp_order_invoices').select('order_id, amount').eq('tax_invoice_id', invoiceId)
  if (!(links ?? []).length) return { error: '먼저 계산서를 주문에 연결하세요.' }
  if ((await loadInvoiceSettled(admin, [invoiceId])).get(invoiceId)) return { error: '이 계산서는 이미 이전 주문분이 표시돼 있습니다 — 입금대장 › 이전 처리분 보기에서 확인하세요.' }
  const total = Number(inv.total_amount ?? 0)
  const used = (links ?? []).reduce((s, l) => s + Number(l.amount ?? 0), 0)
  const left = total - used
  if (left <= 0) return { error: '계산서에 남는 금액이 없습니다.' }
  if (Math.round(expect) !== left) return { error: `계산서에 남는 금액이 ${won(left)}원으로 바뀌었습니다(화면은 ${won(Math.round(expect) || 0)}원). 화면을 새로 고쳐 다시 확인하세요.` }
  const nos: string[] = []
  for (const ch of chunk(Array.from(new Set((links ?? []).map(l => l.order_id as string))), 150)) {
    const { data } = await admin.from('erp_orders').select('order_no').in('id', ch)
    nos.push(...(data ?? []).map(o => String(o.order_no ?? '')).filter(Boolean))
  }
  const appr = invoiceApprovalDigits(inv.approval_number as string | null)
  const r = await settlePartial(admin, {
    source_type: 'invoice', source_id: invoiceId, amount: left, tx_date: String(inv.issue_date).slice(0, 10),
    label: `계산서 ${appr.length === 24 ? `승인 ${invoiceApprovalFmt(appr)}` : String(inv.issue_date).slice(0, 10)} · 합계 ${won(total)}`, vendor_id: (inv.vendor_id as string | null) ?? null, record_id: null,
  }, reason, `${note} · 나머지 ${won(used)}원 → ${nos.join(', ')}`, editor)
  if ('error' in r) return r
  return { ok: true, amount: left }
}

export async function confirmViaInvoice(admin: SupabaseClient, recordId: string, txId: string, invoiceId: string, editor: Editor):
  Promise<{ error: string } | { ok: true; warning?: string | null }> {
  const { data: rec } = await admin.from('order_payment_records').select('id, method, pay_date, approval_number, confirmed_at, vendor_id').eq('id', recordId).maybeSingle()
  if (!rec || rec.method !== 'invoice') return { error: '계산서 발행 기록을 찾을 수 없습니다.' }
  if (rec.confirmed_at) return { error: '이미 확인된 기록입니다.' }
  const { data: ro } = await admin.from('order_payment_record_orders').select('order_id').eq('record_id', recordId)
  const via = (await loadRecordInvoiceTotals(admin, [{ id: recordId, pay_date: String(rec.pay_date).slice(0, 10), approval_number: rec.approval_number as string | null, orders: (ro ?? []).map(o => ({ order_id: o.order_id as string })) }])).get(recordId)
  if (!via || via.id !== invoiceId) return { error: '이 기록에 연결된 계산서가 아닙니다. 화면을 새로 고쳐 주세요.' }
  const { data: tx } = await admin.from('transactions').select('id, tx_date, amount_in, counterparty_name, description, vendor_id').eq('id', txId).maybeSingle()
  if (!tx) return { error: '통장 입금 내역을 찾을 수 없습니다.' }
  const amountIn = Number(tx.amount_in ?? 0)
  if (amountIn !== via.unpaid) return { error: `입금액(${won(amountIn)}원)이 계산서에 아직 입금이 안 붙은 금액(${won(via.unpaid)}원)과 다릅니다. 회계 › 계산서 내역에서 직접 붙이세요.` }
  const { partial, full } = await loadSettlements(admin)
  const usedOnTx = (await matchRowsBySource(admin, [txId])).filter(m => m.source_type === 'bank').reduce((s, m) => s + Number(m.amount ?? 0), 0) + (partial.get(`bank:${txId}`) ?? 0)
  if (usedOnTx !== 0 || full.has(`bank:${txId}`)) return { error: '이미 다른 주문에 쓰였거나 이전 처리분으로 표시된 입금입니다.' }
  const { count } = await admin.from('tax_invoice_payments').select('id', { count: 'exact', head: true }).eq('transaction_id', txId)
  if ((count ?? 0) > 0) return { error: '이미 다른 계산서에 붙어 있는 입금입니다.' }

  const add = await addInvoicePayment(admin, invoiceId, txId, amountIn)   // 연결 동기화가 주문 수금 · 결제 기록 확정까지 한다
  if (!add.ok) return { error: add.error ?? '계산서에 입금을 붙이지 못했습니다.' }
  await logLink(admin, 'match', [{ source_type: 'invoice_payment', source_id: txId, amount: amountIn }], '결제 확인 — 계산서 합계 입금', null, editor)
  const { data: pay } = await admin.from('tax_invoice_payments').select('id').eq('tax_invoice_id', invoiceId).eq('transaction_id', txId).maybeSingle()
  const { data: after } = await admin.from('order_payment_records').select('confirmed_at').eq('id', recordId).maybeSingle()
  if (!after?.confirmed_at) {
    // 주문 수금으로 넘어가지 않았다(주문 미수 부족 등) — 붙인 입금을 되돌린다
    if (pay?.id) await removeInvoicePayment(admin, invoiceId, pay.id as string, { code: 'etc', text: '기타: 결제 기록이 확정되지 않아 자동으로 되돌림' })
    return { error: '계산서에 입금을 붙였지만 이 기록이 확정되지 않아 되돌렸습니다 — 주문 미수가 기록 금액보다 적거나 계산서 연결 금액이 기록과 다를 수 있습니다.' }
  }
  if (pay?.id) await admin.from('tax_invoice_payments').update({ from_record_id: recordId }).eq('id', pay.id as string)   // 1316 미적용이면 조용히 실패 — 해제는 계산서 내역에서
  // 입금의 나머지 — 계산서에서 이전 주문분으로 표시한 금액만큼 이전 처리분(일부)으로 함께 표시
  let warning: string | null = null
  const prior = (await loadInvoiceSettled(admin, [invoiceId])).get(invoiceId) ?? 0
  if (prior > 0) {
    const toOrders = (await matchRowsBySource(admin, [txId])).filter(m => m.source_type === 'bank').reduce((s, m) => s + Number(m.amount ?? 0), 0)
    const amount = Math.min(amountIn - toOrders, prior)
    if (amount > 0) {
      const { data: src } = await admin.from('payment_source_settlements').select('reason_code, reason_text').eq('source_type', 'invoice').eq('source_id', invoiceId).is('released_at', null).limit(1).maybeSingle()
      const sr = await settlePartial(admin, {
        source_type: 'bank', source_id: txId, amount, tx_date: String(tx.tx_date).slice(0, 10), label: String(tx.counterparty_name || tx.description || '입금').slice(0, 80),
        vendor_id: (tx.vendor_id as string | null) ?? (rec.vendor_id as string | null) ?? null, record_id: recordId,
      }, { code: String(src?.reason_code ?? 'legacy_erp'), text: String(src?.reason_text ?? '기존 ERP에서 처리 완료') }, `계산서(${via.issue_date} ${won(via.total)}원) 이전 주문분 입금`, editor)
      if ('error' in sr) warning = `확정은 됐지만 입금의 나머지 ${won(amount)}원을 이전 처리분으로 표시하지 못했습니다: ${sr.error}`
    }
  }
  return { ok: true, warning }
}

// 매칭 대기에서 해제 — confirmViaInvoice 로 붙인 계산서 입금이 있으면 그것부터 푼다. handled = 이 함수가 해제를 끝냄(기록이 대기로 돌아감)
export async function releaseViaInvoice(admin: SupabaseClient, recordId: string, reason: { code: string; text: string }, editor: Editor): Promise<{ handled: boolean; error?: string }> {
  const { data: rows, error } = await admin.from('tax_invoice_payments').select('id, tax_invoice_id').eq('from_record_id', recordId)
  if (error || !rows?.length) return { handled: false }   // 1316 미적용 · 해당 없음 — 종전 해제 흐름으로
  for (const p of rows) {
    const r = await removeInvoicePayment(admin, p.tax_invoice_id as string, p.id as string, reason)
    if (!r.ok) return { handled: true, error: r.error ?? '계산서에 붙인 입금을 풀지 못했습니다.' }
  }
  // 입금 쪽 이전 처리분(일부) 표시도 함께 푼다 — 계산서 쪽 표시는 남긴다(계산서 연결은 그대로이므로)
  await admin.from('payment_source_settlements').update({
    released_at: new Date().toISOString(), released_by: editor.employeeId, released_by_name: editor.employeeName,
    release_reason_code: reason.code, release_reason_text: reason.text,
  }).eq('record_id', recordId).eq('source_type', 'bank').is('released_at', null)
  const { data: after } = await admin.from('order_payment_records').select('confirmed_at').eq('id', recordId).maybeSingle()
  return { handled: !after?.confirmed_at }
}
