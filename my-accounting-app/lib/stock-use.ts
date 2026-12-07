import type { SupabaseClient } from '@supabase/supabase-js'
import { purchaseAmount } from '@/lib/purchase-price'
import { writeEditLogs, type Editor } from '@/lib/orders-portal'
import { isStockDocNo } from '@/lib/stock-doc-no'
import { remainingByProduct, stockPrecheck, syncOrderStock } from '@/lib/stock'
import { createStockDoc, lastStockShip, validateStockDocInput } from '@/lib/stock-doc'
import { kstToday } from '@/lib/orders-portal'

// 선매입 재고 사용 (재고 관리 트랙 2단계, 2026-12-07 — docs/inventory-track.md)
// 저장된 고객 주문 줄을 "재고 출고"로 바꾼다. 주문 상세 발주 칸의 [선매입 재고 사용] · 확인 필요 탭의 [재고 출고로 바꾸기] 공용.
//  - 전부 사용: 원 줄 취소(이력) + 같은 내용의 재고 출고 줄(같은 줄 번호)
//  - 일부 사용: 원 줄 취소 + 재고 출고 줄(쓴 수량, 같은 줄 번호) + 새로 매입 줄(남은 수량, 맨 뒤 줄 번호) — 판매 합계는 그대로 나뉜다
//      판매 쪽: 개당 할인은 수량대로 나누고, 택배비(판매) · 정액 할인은 새로 매입 줄에 남긴다
//      매입 쪽: 재고 출고 줄은 0(매입처에 줄 돈 없음), 새로 매입 줄은 원래 매입가 · 매입배송비 · 매입할인(개당은 수량대로)
//  - 재고 사용 취소: 재고 출고 줄 취소(재고 자동 복귀) + 새로 매입 줄(매입가 = 품목 관리 값 — 확인 후 발주)
// 매입처에 줄 돈은 선매입 문서에서 한 번만, 재고 출고 줄의 원가는 재고 원가(선입선출, 저장 때 고정)로만 잡힌다.

type Row = Record<string, unknown>
const n = (v: unknown) => Number(v) || 0

async function activePoOf(admin: SupabaseClient, itemId: string): Promise<string | null> {
  const { data } = await admin.from('erp_purchase_order_items').select('id, erp_purchase_orders!inner(status, po_no)')
    .eq('order_item_id', itemId).eq('erp_purchase_orders.status', 'active')
  if (!data?.length) return null
  return ((data[0] as Row).erp_purchase_orders as { po_no?: string } | null)?.po_no ?? '발주서'
}

async function checkRow(admin: SupabaseClient, itemId: string): Promise<{ it: Row; order: Row } | { error: string; status: number }> {
  const { data: it } = await admin.from('erp_order_items').select('*').eq('id', itemId).maybeSingle()
  if (!it) return { error: '주문 줄을 찾을 수 없습니다.', status: 404 }
  if (it.is_canceled) return { error: '이미 취소된 줄입니다.', status: 409 }
  const { data: order } = await admin.from('erp_orders').select('id, order_no, canceled_at, source').eq('id', it.order_id).maybeSingle()
  if (!order || order.canceled_at) return { error: '취소된 주문의 줄은 바꿀 수 없습니다.', status: 409 }
  if (order.source !== 'direct') return { error: '업로드 주문은 바꿀 수 없습니다(원본 보존).', status: 403 }
  if (isStockDocNo(order.order_no as string)) return { error: '선매입 문서의 줄은 재고 사용 대상이 아닙니다.', status: 400 }
  return { it, order }
}

async function moveToCanceled(admin: SupabaseClient, it: Row): Promise<string | null> {
  const { count } = await admin.from('erp_order_items').select('id', { count: 'exact', head: true })
    .eq('order_id', it.order_id as string).eq('is_canceled', true)
  const { error } = await admin.from('erp_order_items')
    .update({ is_canceled: true, line_no: 1000 + (count ?? 0), line_outstanding: 0 }).eq('id', it.id as string)
  return error ? `줄 정리 실패: ${error.message}` : null
}
async function nextLineNo(admin: SupabaseClient, orderId: string): Promise<number> {
  const { data } = await admin.from('erp_order_items').select('line_no').eq('order_id', orderId).eq('is_canceled', false)
    .order('line_no', { ascending: false }).limit(1)
  return n(data?.[0]?.line_no) + 1
}
const baseOf = (it: Row) => {
  const keep = { ...it }
  for (const k of ['id', 'created_at', 'updated_at', 'is_canceled', 'stock_cost', 'stock_role']) delete keep[k]
  return keep
}
const hasCol = (it: Row, k: string) => k in it

/** 저장된 주문 줄에 선매입 재고를 쓴다 — qty 가 줄 수량보다 적으면 줄을 나눈다 */
export async function applyStockUse(admin: SupabaseClient, itemId: string, qty: number, reason: string, editor: Editor)
  : Promise<{ warning: string | null } | { error: string; status?: number }> {
  if (!reason.trim()) return { error: '사유를 골라 주세요.', status: 400 }
  const chk = await checkRow(admin, itemId)
  if ('error' in chk) return chk
  const { it } = chk
  const total = n(it.quantity)
  const use = Math.round(qty)
  if (it.stock_role) return { error: '이미 재고 칸이 지정된 줄입니다.', status: 409 }
  if (!it.product_id) return { error: '품번(품목 관리)이 없는 줄은 재고를 쓸 수 없습니다.', status: 400 }
  if (it.is_prepayment || String(it.item_name ?? '').trim() === 'VIP') return { error: '선결제 · VIP 품목은 재고를 쓸 수 없습니다.', status: 400 }
  if (!(use > 0 && use <= total)) return { error: `재고에서 쓸 수량은 1 ~ ${total}개 사이로 적어 주세요.`, status: 400 }
  const po = await activePoOf(admin, itemId)
  if (po) return { error: `발주서 ${po}에 들어간 줄입니다 — 매입처가 보내 올 물건이면 실제로 새로 매입한 것입니다. 재고에서 보낼 거면 발주서를 먼저 취소한 뒤 바꿔 주세요.`, status: 409 }
  const block = await stockPrecheck(admin, [{ product_id: it.product_id as string, item_name: String(it.item_name ?? ''), quantity: use, stock_role: 'out' }])
  if (block) return { error: block, status: 409 }

  const rest = total - use
  const saleUnitDisc = it.discount_mode === '단가' ? n(it.discount_unit) : 0
  const buyUnitDisc = it.purchase_discount_mode === '단가' ? n(it.purchase_discount_unit) : 0
  const base = baseOf(it)

  // 재고 출고 줄 (쓴 수량, 원래 줄 번호)
  const outDisc = saleUnitDisc ? saleUnitDisc * use : (rest > 0 ? 0 : n(it.discount_amount))
  const outShip = rest > 0 ? 0 : n(it.shipping_fee)
  const outLine = n(it.sale_price) * use + outShip - outDisc
  const outRow: Row = {
    ...base, line_no: it.line_no, is_canceled: false, stock_role: 'out', quantity: use,
    shipping_fee: outShip, discount_amount: outDisc, line_total: outLine, line_outstanding: outLine,
    purchase_price: 0, purchase_shipping: 0, purchase_total: 0,
    ...(hasCol(it, 'purchase_discount') ? { purchase_discount: 0, purchase_discount_mode: '정액', purchase_discount_unit: 0 } : {}),
  }
  // 새로 매입 줄 (남은 수량, 맨 뒤 번호) — 판매 · 매입 합계가 원 줄과 맞게 나눈다
  let restRow: Row | null = null
  if (rest > 0) {
    const rDisc = saleUnitDisc ? saleUnitDisc * rest : n(it.discount_amount)
    const rLine = n(it.sale_price) * rest + n(it.shipping_fee) - rDisc
    const rPDisc = buyUnitDisc ? buyUnitDisc * rest : n(it.purchase_discount)
    restRow = {
      ...base, line_no: 0, is_canceled: false, quantity: rest,
      discount_amount: rDisc, line_total: rLine, line_outstanding: rLine,
      ...(hasCol(it, 'purchase_discount') ? { purchase_discount: rPDisc } : {}),
      purchase_total: purchaseAmount(n(it.purchase_price), rest) + n(it.purchase_shipping) - rPDisc,
    }
  }

  const cErr = await moveToCanceled(admin, it)
  if (cErr) return { error: cErr }
  if (restRow) restRow.line_no = await nextLineNo(admin, it.order_id as string)
  const { error: iErr } = await admin.from('erp_order_items').insert(restRow ? [outRow, restRow] : [outRow])
  if (iErr) {
    await admin.from('erp_order_items').update({ is_canceled: false, line_no: it.line_no, line_outstanding: it.line_outstanding }).eq('id', itemId)   // 되돌림
    return { error: `새 줄 등록 실패: ${iErr.message}` }
  }
  const warn = await syncOrderStock(admin, it.order_id as string)
  const logWarn = await writeEditLogs(admin, it.order_id as string, editor, [{
    field: '선매입 재고 사용',
    before: `${it.item_name ?? ''} ×${total} (매입합계 ${n(it.purchase_total).toLocaleString('ko-KR')}원)`,
    after: `재고 출고 ×${use}${rest > 0 ? ` + 새로 매입 ×${rest}(줄 나눔)` : ''} — 사유: ${reason.trim()}`,
  }])
  await admin.from('erp_orders').update({ last_edited_at: new Date().toISOString() }).eq('id', it.order_id as string)
  return { warning: [warn, logWarn].filter(Boolean).join(' / ') || null }
}

/** 재고 사용 취소 — 재고 출고 줄을 새로 매입 줄로 되돌린다(재고 복귀). 매입가는 품목 관리 값으로 채우고 확인을 안내한다 */
export async function releaseStockUse(admin: SupabaseClient, itemId: string, reason: string, editor: Editor)
  : Promise<{ warning: string | null } | { error: string; status?: number }> {
  if (!reason.trim()) return { error: '사유를 골라 주세요.', status: 400 }
  const chk = await checkRow(admin, itemId)
  if ('error' in chk) return chk
  const { it } = chk
  if (it.stock_role !== 'out') return { error: '재고 출고 줄이 아닙니다.', status: 400 }

  const { data: p } = await admin.from('erp_products')
    .select('purchase_price, carton_unit, carton_shipping_fee, loose_shipping_fee').eq('id', it.product_id as string).maybeSingle()
  const qty = n(it.quantity)
  const price = n(p?.purchase_price)
  const unit = n(p?.carton_unit)
  const ship = unit > 0 ? Math.floor(qty / unit) * n(p?.carton_shipping_fee) + (qty % unit > 0 ? n(p?.loose_shipping_fee) : 0) : 0
  const row: Row = {
    ...baseOf(it), line_no: it.line_no, is_canceled: false,
    purchase_price: price, purchase_shipping: ship, purchase_total: purchaseAmount(price, qty) + ship,
  }
  const cErr = await moveToCanceled(admin, it)
  if (cErr) return { error: cErr }
  const { error: iErr } = await admin.from('erp_order_items').insert(row)
  if (iErr) {
    await admin.from('erp_order_items').update({ is_canceled: false, line_no: it.line_no, line_outstanding: it.line_outstanding }).eq('id', itemId)
    return { error: `새 줄 등록 실패: ${iErr.message}` }
  }
  const logWarn = await writeEditLogs(admin, it.order_id as string, editor, [{
    field: '선매입 재고 사용 취소',
    before: `재고 출고 ×${qty} (재고 원가 ${n(it.stock_cost).toLocaleString('ko-KR')}원)`,
    after: `새로 매입 ×${qty} · 매입가 ${price.toLocaleString('ko-KR')}원(품목 관리 값) — 사유: ${reason.trim()}`,
  }])
  await admin.from('erp_orders').update({ last_edited_at: new Date().toISOString() }).eq('id', it.order_id as string)
  return { warning: [`재고가 돌아왔습니다. 매입가는 품목 관리 값(${price.toLocaleString('ko-KR')}원)과 카톤 매입배송비로 채웠습니다 — 발주 전에 확인해 주세요.`, logWarn].filter(Boolean).join(' / ') }
}

/**
 * 3단계 [선매입으로 발주] — 이 주문 줄 수량 + 추가로 사 둘 수량을 선매입 문서(사무실 배송)로 한 번에 발주하고,
 * 이 줄은 선매입 재고 사용으로 바꾼다. 전부 사무실로 들어온다는 결정(2026-12-07)에 맞춘 흐름 — 고객에게는 사무실에서 발송.
 * 매입처에 줄 돈은 선매입 문서에서 한 번만, 이 줄의 원가는 재고 원가(먼저 들어온 입고분부터 — 같은 품목 옛 재고가 있으면 그것부터 쓴다).
 */
export async function purchaseViaStockDoc(admin: SupabaseClient, itemId: string, extra: number, reason: string, editor: Editor)
  : Promise<{ doc_id: string; doc_no: string; warning: string | null } | { error: string; status?: number }> {
  if (!reason.trim()) return { error: '사유를 골라 주세요.', status: 400 }
  const add = Math.round(extra)
  if (!(add >= 0)) return { error: '추가 수량을 0 이상으로 적어 주세요.', status: 400 }
  const chk = await checkRow(admin, itemId)
  if ('error' in chk) return chk
  const { it, order } = chk
  if (it.stock_role) return { error: '이미 재고 칸이 지정된 줄입니다.', status: 409 }
  if (!it.product_id) return { error: '품번(품목 관리)이 없는 줄은 선매입으로 발주할 수 없습니다.', status: 400 }
  if (it.is_prepayment || String(it.item_name ?? '').trim() === 'VIP') return { error: '선결제 · VIP 품목은 대상이 아닙니다.', status: 400 }
  if (!it.purchase_vendor_name) return { error: '매입처가 비어 있는 줄입니다 — 품목 관리에서 매입처를 확인해 주세요.', status: 400 }
  const po = await activePoOf(admin, itemId)
  if (po) return { error: `발주서 ${po}에 이미 들어간 줄입니다 — 발주서를 먼저 취소해 주세요.`, status: 409 }

  const qty = n(it.quantity)
  const total = qty + add
  const { data: p } = await admin.from('erp_products')
    .select('carton_unit, carton_shipping_fee, loose_shipping_fee').eq('id', it.product_id as string).maybeSingle()
  const unit = n(p?.carton_unit)
  const ship = unit > 0
    ? Math.floor(total / unit) * n(p?.carton_shipping_fee) + (total % unit > 0 ? n(p?.loose_shipping_fee) : 0)
    : n(it.purchase_shipping)
  const unitDisc = it.purchase_discount_mode === '단가' ? n(it.purchase_discount_unit) : 0
  const parsed = validateStockDocInput({
    order_date: kstToday(),
    memo: `주문 ${String(order.order_no)} ${qty}개분 + 추가 ${add}개`,
    ship: (await lastStockShip(admin)) ?? {},
    items: [{
      product_id: it.product_id, item_code: it.item_code, item_name: it.item_name, purchase_vendor_name: it.purchase_vendor_name,
      quantity: total, purchase_price: it.purchase_price, purchase_shipping: ship,
      purchase_discount_mode: unitDisc ? '단가' : '정액', purchase_discount_unit: unitDisc,
      purchase_discount: unitDisc ? unitDisc * total : n(it.purchase_discount),
      memo: `${String(order.order_no)} #${String(it.line_no)} 포함`,
    }],
  })
  if ('error' in parsed) return { error: parsed.error, status: 400 }
  const doc = await createStockDoc(admin, parsed.input, editor)
  if ('error' in doc) return { error: doc.error }

  const used = await applyStockUse(admin, itemId, qty, reason, editor)
  if ('error' in used) {
    return { doc_id: doc.id, doc_no: doc.order_no,
      warning: `선매입 문서 ${doc.order_no}(${total}개)는 만들었지만 주문 줄의 재고 사용은 하지 못했습니다: ${used.error} — 주문 상세 발주 칸에서 [재고 사용]을 다시 눌러 주세요.` }
  }
  const noShip = !parsed.input.ship.ship_addr1 ? ' 배송지(사무실)가 비어 있습니다 — 선매입 문서에서 [수정]으로 넣은 뒤 발주서를 작성하세요.' : ''
  return { doc_id: doc.id, doc_no: doc.order_no, warning: ([used.warning].filter(Boolean).join(' / ') + noShip).trim() || null }
}

/** 발주 칸용 — 이 주문에서 재고를 쓸 수 있는 줄(품목별 남은 재고)과 재고 출고 줄 */
export async function loadOrderStockUse(admin: SupabaseClient, orderId: string) {
  const { data: order } = await admin.from('erp_orders').select('id, order_no, canceled_at, source').eq('id', orderId).maybeSingle()
  if (!order) return { error: '주문을 찾을 수 없습니다.' }
  if (isStockDocNo(order.order_no as string) || order.canceled_at || order.source !== 'direct') return { candidates: {}, buyable: [] as string[], out_rows: [] }
  const { data: items, error } = await admin.from('erp_order_items')
    .select('id, line_no, item_name, quantity, product_id, stock_role, stock_cost, is_canceled, is_prepayment')
    .eq('order_id', orderId).eq('is_canceled', false).order('line_no')
  if (error) return { candidates: {}, buyable: [] as string[], out_rows: [] }   // 1400 미적용
  const rows = (items ?? []) as Row[]
  const cand = rows.filter(r => !r.stock_role && r.product_id && !r.is_prepayment && String(r.item_name ?? '').trim() !== 'VIP')
  const rem = cand.length ? await remainingByProduct(admin, Array.from(new Set(cand.map(r => r.product_id as string)))) : { data: new Map() }
  const candidates: Record<string, number> = {}
  if (!('error' in rem)) for (const r of cand) { const q = rem.data.get(r.product_id as string)?.qty ?? 0; if (q > 0) candidates[r.id as string] = q }
  // [선매입으로 발주] 대상 — 품번 있는 새로 매입 줄(재고 유무 무관)
  const buyable = cand.map(r => r.id as string)
  const out_rows = rows.filter(r => r.stock_role === 'out').map(r => ({
    id: r.id as string, line_no: n(r.line_no), item_name: String(r.item_name ?? ''), quantity: n(r.quantity),
    stock_cost: r.stock_cost == null ? null : n(r.stock_cost),
  }))
  return { candidates, buyable, out_rows }
}
