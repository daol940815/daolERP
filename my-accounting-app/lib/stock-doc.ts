import type { SupabaseClient } from '@supabase/supabase-js'
import { fetchAllRows } from '@/lib/fetch-all-rows'
import { toPurchasePrice } from '@/lib/purchase-price'
import { parsePurchaseDiscount } from '@/lib/consultations'
import {
  buildOrderRows, cancelOrder, insertOrderItems, kstToday, loadOrderSnapshot, writeEditLogs,
  type Editor, type OrderInput, type OrderItemInput,
} from '@/lib/orders-portal'
import { hasShip, type ShipInput } from '@/lib/ship-address'
import { vendorNameByAlias } from '@/lib/stock-vendor'
import { loadLots, loadMoves, stockPrecheck, syncOrderStock, STOCK_MIGRATION_HINT, isStockMissing } from '@/lib/stock'
import { loadPoStatusMap } from '@/lib/orders-portal-list'

// 선매입 문서 (재고 관리 트랙 — docs/inventory-track.md "선매입 입력 방식 변경", 2026-12-07 사용자 결정)
//
// 선매입(미리 사 두는 상품)은 매출 주문이 아니라 매입이다. 재고 관리 › 선매입 재고의 [선매입 발주]로 만든다.
//  - 저장은 기존 틀(주문 표 erp_orders + 품목 행 stock_role='in')을 쓴다 → 발주서 · 발주서 수정본 · 미지급금 · 매입처 대사 ·
//    재고 원장 · 선입선출 · 월별 손익 재고 증감을 그대로 탄다(매입처에 줄 돈은 이 문서의 매입합계로 한 번만 잡힌다).
//  - 매출처 · 담당자 · 다올담당 없음, 판매가 0, 문서 번호 S + YYMMDD + 순번 (주문 D와 구분).
//  - **판정은 문서 번호 접두 'S' 한 곳**(isStockDocNo · notStockDoc) — 마이그레이션 없이 쓰려고 새 칸 대신 번호로 가른다.
//    주문번호는 모두 우리 코드가 발번한다(D · S). 날짜 전체를 훑는 주문 목록 · 집계는 notStockDoc 으로 빼야 한다.
//    매출처 · 별칭 · 담당자로 거르는 조회는 선매입 문서(매출처 없음)가 애초에 걸리지 않는다.

export { STOCK_DOC_PREFIX, isStockDocNo, notStockDoc, orderHref } from '@/lib/stock-doc-no'
import { STOCK_DOC_PREFIX, isStockDocNo } from '@/lib/stock-doc-no'

export async function nextStockDocNo(admin: SupabaseClient, date: string): Promise<string> {
  const prefix = `${STOCK_DOC_PREFIX}${date.slice(2).replace(/-/g, '')}-`
  const { data } = await admin.from('erp_orders').select('order_no').like('order_no', `${prefix}%`)
    .order('order_no', { ascending: false }).limit(1)
  const last = data?.[0]?.order_no as string | undefined
  const seq = last ? parseInt(last.slice(prefix.length), 10) + 1 : 1
  return `${prefix}${String(seq).padStart(3, '0')}`
}

export interface StockDocInput {
  order_date: string
  memo: string | null
  ship: ShipInput
  items: OrderItemInput[]
}

const toInt = (v: unknown) => { const n = Number(v); return Number.isFinite(n) ? Math.round(n) : 0 }

/** 선매입 발주 입력 검증 — 품번 필수, 판매 쪽 0, 매입처는 한 곳(발주서 1장 = 매입처 1곳) */
export function validateStockDocInput(raw: unknown): { input: StockDocInput } | { error: string } {
  const b = (raw ?? {}) as Record<string, unknown>
  const date = String(b.order_date ?? '').trim()
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return { error: '발주일이 올바르지 않습니다.' }
  const items: OrderItemInput[] = []
  for (const r of (Array.isArray(b.items) ? b.items : []) as Record<string, unknown>[]) {
    const name = String(r.item_name ?? '').trim()
    if (!name && !r.product_id) continue
    if (!r.product_id) return { error: `"${name || '품목'}" — 선매입은 품번(품목 관리)을 골라야 합니다. 품목 관리에 없으면 먼저 등록해 주세요.` }
    const qty = toInt(r.quantity)
    if (qty <= 0) return { error: `"${name}"의 수량이 올바르지 않습니다.` }
    items.push({
      product_id: String(r.product_id), item_code: String(r.item_code ?? '').trim() || null, item_name: name,
      order_kind: '지점', purchase_vendor_name: String(r.purchase_vendor_name ?? '').trim() || null,
      sale_price: 0, quantity: qty, shipping_fee: 0, discount_amount: 0, discount_mode: '정액', discount_unit: 0,
      purchase_price: toPurchasePrice(r.purchase_price), purchase_shipping: toInt(r.purchase_shipping),
      ...parsePurchaseDiscount({ ...r, quantity: qty }),
      order_season: null, memo: String(r.memo ?? '').trim() || null, parent_line_no: null, stock_role: 'in',
    })
  }
  if (!items.length) return { error: '품목을 1개 이상 넣어 주세요.' }
  const vendors = new Set(items.map(it => it.purchase_vendor_name ?? ''))
  if (vendors.size > 1) return { error: '한 선매입 문서에는 매입처 한 곳의 품목만 넣습니다(발주서 1장 = 매입처 1곳). 매입처별로 나눠 주세요.' }
  if (!items[0].purchase_vendor_name) return { error: '매입처가 비어 있습니다 — 품목 관리에서 그 품목의 매입처를 확인해 주세요.' }
  const sh = (b.ship ?? {}) as Record<string, unknown>
  const t = (v: unknown) => String(v ?? '').trim() || null
  return {
    input: {
      order_date: date, memo: t(b.memo),
      ship: { ship_name: t(sh.ship_name), ship_phone: t(sh.ship_phone), ship_zip: t(sh.ship_zip), ship_addr1: t(sh.ship_addr1), ship_addr2: t(sh.ship_addr2) },
      items,
    },
  }
}

// buildOrderRows 는 주문 입력을 받으므로 매출처 칸은 빈 값으로 채워 품목 행만 쓴다
const rowsOf = (input: StockDocInput) => buildOrderRows({
  order_date: input.order_date, vendor_id: '', contact_id: '', counselor_employee_id: '', memo: input.memo, items: input.items,
} as OrderInput, { managerName: null, counselorName: null }).itemRows

export async function createStockDoc(admin: SupabaseClient, input: StockDocInput, me: Editor): Promise<{ id: string; order_no: string } | { error: string }> {
  let id: string | null = null
  let no = ''
  for (let attempt = 0; attempt < 5 && !id; attempt++) {
    no = await nextStockDocNo(admin, input.order_date)
    const { data, error } = await admin.from('erp_orders').insert({
      order_no: no, order_date: input.order_date, source: 'direct',
      // 발주서 '주문처' 칸 표기용 글자만(매출처 연결 없음 — vendor_id · customer_alias_id 는 비움)
      bank_name: '다올커머스', branch_name: '선매입 재고',
      staff_name: me.employeeName, created_by_employee_id: me.employeeId,
      total_amount: 0, outstanding_amount: 0, collect_status: 'collected', memo: input.memo,
      ...(hasShip(input.ship) ? input.ship : {}),
    }).select('id').single()
    if (!error) { id = data.id as string; break }
    if (!/duplicate|unique/i.test(error.message)) return { error: `선매입 문서 저장 실패: ${error.message}` }
  }
  if (!id) return { error: '문서 번호 발번에 실패했습니다. 다시 시도해 주세요.' }
  const err = await insertOrderItems(admin, id, rowsOf(input))
  if (err) {
    await admin.from('erp_orders').delete().eq('id', id)   // 반쪽 저장 방지 (같은 요청 안 — 아무 데도 연결 전)
    return { error: isStockMissing(err) ? STOCK_MIGRATION_HINT : `품목 저장 실패: ${err}` }
  }
  return { id, order_no: no }
}

/** 활성 발주서가 걸린 문서인지 — 수정 · 취소 전에 발주서를 먼저 취소해야 한다 */
async function activePoNo(admin: SupabaseClient, docId: string): Promise<string | null> {
  const { data } = await admin.from('erp_purchase_orders').select('po_no').eq('order_id', docId).eq('status', 'active').limit(1)
  return (data?.[0]?.po_no as string | undefined) ?? null
}

/** 수정 — 발주서를 만들기 전에만. 이미 고객 주문에서 쓴 수량보다 적게 줄일 수 없다(쓴 배정은 새 행으로 옮겨진다) */
// 품목 줄 내용 키 — 같으면 그 줄을 그대로 둔다(발주서 연결 유지). 바뀐 줄만 취소 + 새 줄
const docKey = (r: Record<string, unknown>) => [r.product_id ?? '', r.purchase_vendor_name ?? '', Number(r.quantity) || 0,
  Number(r.purchase_price) || 0, Number(r.purchase_shipping) || 0, Number(r.purchase_discount) || 0, r.memo ?? ''].join('|')

/** 수정 — 발주서가 있어도 된다(2026-12-08: 일부 취소 = 수량 줄이기). 바뀐 줄만 다시 등록하고, 발주서가 있으면
 *  발주서 화면에 '주문 수정됨'이 떠서 수정본 발송 · 수정 내용 반영으로 이어진다. 이미 고객 주문에서 쓴 수량보다 줄일 수 없다. */
export async function editStockDoc(admin: SupabaseClient, docId: string, input: StockDocInput, editor: Editor): Promise<{ warning: string | null } | { error: string; status?: number }> {
  const snap = await loadOrderSnapshot(admin, docId)
  if (!snap || !isStockDocNo(snap.order.order_no as string)) return { error: '선매입 문서를 찾을 수 없습니다.', status: 404 }
  if (snap.order.canceled_at) return { error: '취소된 문서입니다.', status: 409 }
  const block = await stockPrecheck(admin, input.items, [docId])
  if (block) return { error: block, status: 409 }

  const items = snap.items as Record<string, unknown>[]
  const active = items.filter(it => !it.is_canceled)
  const rows = rowsOf(input)
  const pool = new Map<string, Record<string, unknown>[]>()
  for (const it of active) { const k = docKey(it); pool.set(k, [...(pool.get(k) ?? []), it]) }
  const kept: { row: Record<string, unknown>; line_no: number }[] = []
  const added: typeof rows = []
  for (const nr of rows) {
    const m = pool.get(docKey(nr as unknown as Record<string, unknown>))?.shift()
    if (m) kept.push({ row: m, line_no: nr.line_no }); else added.push(nr)
  }
  const dropped = Array.from(pool.values()).flat()
  // 줄 번호 겹침 피하기: 남길 줄을 임시 번호로 → 뺄 줄은 1000번대로 취소 → 남길 줄 최종 번호 → 새 줄 등록
  for (const k of kept) await admin.from('erp_order_items').update({ line_no: Number(k.row.line_no) + 10000 }).eq('id', k.row.id as string)
  const canceledBase = 1000 + items.filter(it => it.is_canceled).length
  for (let i = 0; i < dropped.length; i++) {
    const { error } = await admin.from('erp_order_items')
      .update({ is_canceled: true, line_no: canceledBase + i, line_outstanding: 0 }).eq('id', dropped[i].id as string)
    if (error) return { error: `품목 정리 실패: ${error.message}` }
  }
  for (const k of kept) await admin.from('erp_order_items').update({ line_no: k.line_no }).eq('id', k.row.id as string)
  if (added.length) {
    const err = await insertOrderItems(admin, docId, added)
    if (err) return { error: `품목 저장 실패: ${err}` }
  }
  await admin.from('erp_orders').update({
    order_date: input.order_date, memo: input.memo, last_edited_at: new Date().toISOString(),
    ...(hasShip(input.ship) || 'ship_addr1' in snap.order ? input.ship : {}),
  }).eq('id', docId)
  const warn = await syncOrderStock(admin, docId, dropped.map(a => a.id as string))
  const brief = (rs: { item_name?: unknown; quantity?: unknown }[]) => rs.map(r => `${r.item_name ?? ''} ×${r.quantity ?? 0}`).join(', ')
  const logWarn = dropped.length || added.length
    ? await writeEditLogs(admin, docId, editor, [{ field: '선매입 문서 수정', before: brief(dropped), after: brief(added) }])
    : null
  const po = dropped.length ? await activePoNo(admin, docId) : null
  const poWarn = po ? `발주서 ${po}에 '주문 수정됨'이 표시됩니다 — 매입처에 바뀐 내용을 알리고(수정본 발송) 발주서 화면에서 '수정 내용 반영'을 눌러 주세요.` : null
  return { warning: [poWarn, warn, logWarn].filter(Boolean).join(' / ') || null }
}

/** 취소 전 확인 — 살아 있는 발주서 · 이 문서 재고를 쓴 고객 주문(있으면 취소 불가) */
export async function stockDocCancelCheck(admin: SupabaseClient, docId: string) {
  const { data: pos } = await admin.from('erp_purchase_orders').select('id, po_no, sent_at, send_method')
    .eq('order_id', docId).eq('status', 'active')
  const { data: items } = await admin.from('erp_order_items').select('id').eq('order_id', docId).eq('stock_role', 'in').eq('is_canceled', false)
  const ids = (items ?? []).map(i => i.id as string)
  const users: { order_id: string; order_no: string; customer: string; quantity: number }[] = []
  if (ids.length) {
    const { data: mv } = await admin.from('v_erp_stock_moves').select('out_item_id, out_order_id, quantity, adjust_id').in('lot_item_id', ids)
    const byOrder = new Map<string, number>()
    for (const m of mv ?? []) if (m.out_order_id && m.out_order_id !== docId) byOrder.set(m.out_order_id as string, (byOrder.get(m.out_order_id as string) ?? 0) + (Number(m.quantity) || 0))
    const oids = Array.from(byOrder.keys())
    if (oids.length) {
      const { data: os } = await admin.from('erp_orders').select('id, order_no, bank_name, branch_name').in('id', oids)
      for (const o of os ?? []) users.push({ order_id: o.id as string, order_no: o.order_no as string,
        customer: [o.bank_name, o.branch_name].filter(Boolean).join(' '), quantity: byOrder.get(o.id as string) ?? 0 })
    }
    // 실사 조정으로 빠진 수량(− 조정)도 쓴 것으로 본다
    const adj = (mv ?? []).filter(m => m.adjust_id).reduce((s, m) => s + (Number(m.quantity) || 0), 0)
    if (adj) users.push({ order_id: '', order_no: '실사 조정', customer: '재고 관리 › 확인 필요', quantity: adj })
  }
  return {
    pos: (pos ?? []).map(p => ({ id: p.id as string, po_no: p.po_no as string, sent: !!p.sent_at })),
    users,
  }
}

/** 문서 취소 — 고객 주문이 쓴 재고가 있으면 막는다. 살아 있는 발주서는 cancelPos 일 때 함께 취소(매입처에 취소 연락은 사람이) */
export async function cancelStockDoc(admin: SupabaseClient, docId: string, reason: string, editor: Editor, opts: { cancelPos?: boolean } = {}): Promise<string | null> {
  const { data: o } = await admin.from('erp_orders').select('id, order_no, canceled_at').eq('id', docId).maybeSingle()
  if (!o || !isStockDocNo(o.order_no as string)) return '선매입 문서를 찾을 수 없습니다.'
  if (o.canceled_at) return '이미 취소된 문서입니다.'
  const chk = await stockDocCancelCheck(admin, docId)
  if (chk.users.length) {
    return `이 문서의 재고를 이미 쓴 곳이 있습니다(${chk.users.map(u => `${u.order_no} ${u.quantity}개`).join(', ')}) — 그 주문 상세 발주 칸에서 [재고 사용 취소]를 먼저 해 주세요.`
  }
  if (chk.pos.length && !opts.cancelPos) return `발주서 ${chk.pos.map(p => p.po_no).join(', ')}가 살아 있습니다 — 발주서도 함께 취소하도록 체크해 주세요.`
  for (const p of chk.pos) {
    const { error } = await admin.from('erp_purchase_orders').update({ status: 'canceled' }).eq('id', p.id).eq('status', 'active')
    if (error) return `발주서 ${p.po_no} 취소 실패: ${error.message}`
  }
  const err = await cancelOrder(admin, docId, editor, reason)
  if (err) return err
  if (chk.pos.length) {
    await writeEditLogs(admin, docId, editor, [{ field: '발주서 함께 취소', before: chk.pos.map(p => `${p.po_no}${p.sent ? '(발송됨)' : ''}`).join(', '), after: `선매입 문서 취소 — ${reason}` }])
  }
  return null
}

export interface StockDocListRow {
  id: string; order_no: string; order_date: string; vendor: string; item_summary: string; quantity: number
  purchase_total: number; remaining: number; used: number; po: 'none' | 'partial' | 'full'; staff_name: string | null; canceled: boolean
}

export async function listStockDocs(admin: SupabaseClient, opts: { includeCanceled?: boolean } = {}): Promise<{ rows: StockDocListRow[] } | { error: string }> {
  const os = await fetchAllRows<{ id: string; order_no: string; order_date: string; staff_name: string | null; canceled_at: string | null }>((f, t) =>
    admin.from('erp_orders').select('id, order_no, order_date, staff_name, canceled_at').like('order_no', `${STOCK_DOC_PREFIX}%`)
      .order('order_no', { ascending: false }).range(f, t))
  if ('error' in os) return { error: os.error }
  const docs = os.data.filter(o => opts.includeCanceled || !o.canceled_at)
  if (!docs.length) return { rows: [] }
  const ids = docs.map(d => d.id)
  const items: { order_id: string; item_name: string | null; quantity: number; purchase_total: number | null; purchase_vendor_name: string | null; purchase_alias_id: string | null; product_id: string | null; is_canceled: boolean }[] = []
  for (let i = 0; i < ids.length; i += 150) {
    const r = await fetchAllRows<typeof items[number]>((f, t) => admin.from('erp_order_items')
      .select('order_id, item_name, quantity, purchase_total, purchase_vendor_name, purchase_alias_id, product_id, is_canceled').in('order_id', ids.slice(i, i + 150)).order('id').range(f, t))
    if ('error' in r) return { error: r.error }
    items.push(...r.data)
  }
  const lots = await loadLots(admin)
  if ('error' in lots) return { error: isStockMissing(lots.error) ? STOCK_MIGRATION_HINT : lots.error }
  const lotByDoc = new Map<string, { remaining: number; used: number }>()
  for (const l of lots.data) {
    if (!l.order_id) continue
    const a = lotByDoc.get(l.order_id) ?? { remaining: 0, used: 0 }
    a.remaining += l.remaining_qty; a.used += l.used_qty
    lotByDoc.set(l.order_id, a)
  }
  const po = await loadPoStatusMap(admin, ids)
  const vname = await vendorNameByAlias(admin, items.map(it => it.purchase_alias_id))   // 매입처 관리 이름으로 표시
  const rows = docs.map(d => {
    const its = items.filter(it => it.order_id === d.id && (d.canceled_at ? true : !it.is_canceled))
    const names = its.map(it => it.item_name ?? '')
    return {
      id: d.id, order_no: d.order_no, order_date: d.order_date, staff_name: d.staff_name, canceled: !!d.canceled_at,
      vendor: (its[0]?.purchase_alias_id && vname.get(its[0].purchase_alias_id)) || (its[0]?.purchase_vendor_name ?? '-'),
      item_summary: names.length > 1 ? `${names[0]} 외 ${names.length - 1}` : (names[0] ?? '-'),
      quantity: its.reduce((s, it) => s + (it.quantity || 0), 0),
      purchase_total: its.reduce((s, it) => s + (Number(it.purchase_total) || 0), 0),
      remaining: lotByDoc.get(d.id)?.remaining ?? 0, used: lotByDoc.get(d.id)?.used ?? 0,
      po: (po.get(d.id) ?? 'none') as StockDocListRow['po'],
    }
  })
  return { rows }
}

/** 문서 상세 — 품목 + 입고분별 남은 수량 + 이 문서 재고를 쓴 고객 주문 */
export async function loadStockDoc(admin: SupabaseClient, docId: string) {
  const snap = await loadOrderSnapshot(admin, docId)
  if (!snap || !isStockDocNo(snap.order.order_no as string)) return { error: '선매입 문서를 찾을 수 없습니다.' }
  const itemIds = (snap.items as Record<string, unknown>[]).map(it => it.id as string)
  const pids = Array.from(new Set((snap.items as Record<string, unknown>[]).map(it => it.product_id as string).filter(Boolean)))
  const [lots, moves] = await Promise.all([loadLots(admin, pids), loadMoves(admin, pids)])
  const remaining: Record<string, { remaining: number; used: number; unit_cost: number }> = {}
  if (!('error' in lots)) for (const l of lots.data) if (l.lot_item_id && itemIds.includes(l.lot_item_id)) remaining[l.lot_item_id] = { remaining: l.remaining_qty, used: l.used_qty, unit_cost: l.unit_cost }
  const uses: { order_id: string | null; order_no: string | null; customer: string; date: string; item_name: string; quantity: number; amount: number }[] = []
  if (!('error' in moves)) {
    const mine = moves.data.filter(m => m.lot_item_id && itemIds.includes(m.lot_item_id))
    const outIds = Array.from(new Set(mine.map(m => m.out_item_id).filter(Boolean) as string[]))
    const info = new Map<string, Record<string, unknown>>()
    for (let i = 0; i < outIds.length; i += 150) {
      const { data } = await admin.from('erp_order_items').select('id, item_name, erp_orders!inner(id, order_no, bank_name, branch_name)').in('id', outIds.slice(i, i + 150))
      for (const r of (data ?? []) as Record<string, unknown>[]) info.set(r.id as string, r)
    }
    for (const m of mine) {
      const r = m.out_item_id ? info.get(m.out_item_id) : undefined
      const o = (r?.erp_orders ?? null) as { id: string; order_no: string; bank_name: string | null; branch_name: string | null } | null
      uses.push({ order_id: o?.id ?? null, order_no: o?.order_no ?? null, customer: o ? [o.bank_name, o.branch_name].filter(Boolean).join(' ') : '조정',
        date: m.move_date, item_name: String(r?.item_name ?? ''), quantity: m.quantity, amount: m.amount })
    }
    uses.sort((a, b) => a.date.localeCompare(b.date))
  }
  const live = (snap.items as Record<string, unknown>[]).find(it => !it.is_canceled) ?? (snap.items as Record<string, unknown>[])[0]
  const vendor_name = live ? ((await vendorNameByAlias(admin, [live.purchase_alias_id as string | null])).get(live.purchase_alias_id as string) ?? (live.purchase_vendor_name as string | null) ?? null) : null
  return { order: snap.order, items: snap.items, vendor_name, remaining, uses, po_active: await activePoNo(admin, docId), cancel_check: await stockDocCancelCheck(admin, docId), today: kstToday() }
}

/** 새 문서 배송지 기본값 — 가장 최근 선매입 문서의 배송지(사무실) */
export async function lastStockShip(admin: SupabaseClient): Promise<ShipInput | null> {
  const { data } = await admin.from('erp_orders').select('ship_name, ship_phone, ship_zip, ship_addr1, ship_addr2')
    .like('order_no', `${STOCK_DOC_PREFIX}%`).not('ship_addr1', 'is', null).order('created_at', { ascending: false }).limit(1)
  return (data?.[0] as ShipInput | undefined) ?? null
}
