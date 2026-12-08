import type { SupabaseClient } from '@supabase/supabase-js'
import { purchasePriceNumFmt } from '@/lib/purchase-price'
import { docSenderName } from '@/lib/delivery-roster-server'

// 발주서 공용 로직 (3단계 — 주문 단위 발주)
// 발주서 1장 = 주문 1건 × 매입처 1곳. 품목 연결로 중복 발주를 막고
// 스냅샷으로 발주 시점 내용을 보존한다. 상세 설계: docs/order-system-track.md

export const PO_MIGRATION_HINT =
  '507 마이그레이션(발주서)이 아직 적용되지 않았습니다. SQL 편집기에서 실행해주세요.'

export interface OrderItemRow {
  id: string
  line_no: number
  parent_line_no: number | null
  product_id?: string | null
  is_canceled: boolean
  item_code: string | null
  item_name: string | null
  order_kind: string | null
  purchase_vendor_name: string | null
  purchase_alias_id: string | null
  quantity: number | null
  purchase_price: number | null
  purchase_shipping: number | null
  purchase_total: number | null
  // 매입할인 (708) — 미적용 DB면 없음. purchase_total에는 이미 반영되어 있다
  purchase_discount?: number | null
  purchase_discount_mode?: string | null
  purchase_discount_unit?: number | null
  // 판매가 발주 매입처(요아럽 — vendors.po_use_sale_price)의 스냅샷 원천
  sale_price: number | null
  shipping_fee: number | null
  line_total: number | null
  memo: string | null
}

// 발주서 품목 스냅샷의 매입 단가 · 비고 (708 매입할인 반영, 사용자 확정 2026-11-09)
//  - 개당 할인: 단가 = 할인 후 단가 (1,000원 개당 100원 할인 → 900원), 비고에 할인 전 단가 병기
//  - 정액 할인: 단가 그대로, 금액(매입합계)에만 반영 — 비고에 할인액 표기 (1,060,000원 → 1,000,000원)
//  금액 = purchase_total(이미 할인 반영)이라 발주서 합계 · 업체 양식 금액은 주문 매입합계와 같다
export function poPriceAndMemo(it: OrderItemRow): { price: number; memo: string | null } {
  const price = it.purchase_price ?? 0
  const disc = Number(it.purchase_discount ?? 0)
  const unit = Number(it.purchase_discount_unit ?? 0)
  const join = (note: string) => [it.memo, note].filter(Boolean).join(' · ')
  if (disc <= 0) return { price, memo: it.memo }
  if (it.purchase_discount_mode === '단가' && unit > 0) {
    return { price: price - unit, memo: join(`개당 ${unit.toLocaleString('ko-KR')}원 할인 (할인 전 단가 ${price.toLocaleString('ko-KR')}원)`) }
  }
  return { price, memo: join(`매입할인 -${disc.toLocaleString('ko-KR')}원`) }
}

// 발주서 품목 줄에 적히는 값 — 발주서 생성(주문 상세)과 '수정 내용 반영'(519)이 같은 규칙을 쓴다.
// 판매가 발주 매입처(요아럽 — 사용자 확정 2026-08-19): 단가 = 판매가, 배송비 = 판매 배송비, 합계 = 판매합계(할인 반영).
// 택배비(2026-11-12 확정): 매입배송비가 0인 품목의 고객 택배비는 업체와 무관한 매출 — 판매가 발주의 배송비 · 합계에서도 뺀다.
// 매입할인(708): 개당 할인은 할인 후 단가, 정액 할인은 비고에 할인액 — 판매가 발주는 판매 기준이라 해당 없음.
export const saleShipOf = (it: OrderItemRow) => ((it.purchase_shipping ?? 0) > 0 ? (it.shipping_fee ?? 0) : 0)
export const saleTotalOf = (it: OrderItemRow) => (it.line_total ?? 0) - ((it.shipping_fee ?? 0) - saleShipOf(it))
export function poLineValues(it: OrderItemRow, useSale: boolean) {
  const pm = useSale ? { price: it.sale_price ?? 0, memo: it.memo } : poPriceAndMemo(it)
  return {
    item_code: it.item_code,
    item_name: it.item_name,
    order_kind: it.order_kind,
    quantity: it.quantity ?? 0,
    purchase_price: pm.price,
    purchase_shipping: (useSale ? saleShipOf(it) : it.purchase_shipping) ?? 0,
    purchase_total: (useSale ? saleTotalOf(it) : it.purchase_total) ?? 0,
    memo: pm.memo,
  }
}

// POyymmdd-## 발번 (같은 날짜 내 순번)
export async function nextPoNo(admin: SupabaseClient): Promise<string> {
  const today = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Seoul' }).format(new Date())
  const prefix = `PO${today.slice(2).replace(/-/g, '')}-`
  const { data } = await admin.from('erp_purchase_orders')
    .select('po_no').like('po_no', `${prefix}%`)
    .order('po_no', { ascending: false }).limit(1)
  const last = data?.[0]?.po_no as string | undefined
  const seq = last ? parseInt(last.slice(prefix.length), 10) + 1 : 1
  return `${prefix}${String(seq).padStart(2, '0')}`
}

// 배송 참고 취합: 주문 메모 + 연결된 상담일지의 발송 정보
export async function buildDeliveryNote(
  admin: SupabaseClient,
  order: { id?: string; memo?: string | null; consultation_id?: string | null },
): Promise<string | null> {
  const parts: string[] = []
  if (order.memo) parts.push(order.memo)
  // 보내는분 명의 — 주문서 칸(712)이 있으면 그 값, 없으면 상담일지 값. 발송인 칸에도 들어가지만 메모만 보는 매입처를 위해 남긴다
  const sender = order.id ? await docSenderName(admin, { orderId: order.id }).catch(() => null) : undefined
  let senderDone = false
  if (order.consultation_id) {
    const { data: c } = await admin.from('erp_consultations')
      .select('delivery_request, greeting_card, sender_name, roster_method, option_note')
      .eq('id', order.consultation_id).maybeSingle()
    if (c) {
      if (c.delivery_request) parts.push(`배송요청일 ${c.delivery_request}`)
      if (c.greeting_card) parts.push(`인사장·명함 ${c.greeting_card}`)
      const sn = sender === undefined ? (c.sender_name as string | null) : sender
      if (sn) parts.push(`보내는분 ${sn}`)
      senderDone = true
      if (c.roster_method) parts.push(`고객명단 ${c.roster_method}`)
      if (c.option_note) parts.push(c.option_note)
    }
  }
  if (!senderDone && sender) parts.push(`보내는분 ${sender}`)
  return parts.length ? parts.join(' · ') : null
}

// 주문의 발주 섹션 데이터: 매입처별 품목 묶음 + 발주 상태 + 매입처 정보
export async function loadPurchaseSection(admin: SupabaseClient, orderId: string) {
  const { data: order, error: oErr } = await admin.from('erp_orders')
    .select('id, order_no, source, memo, consultation_id')
    .eq('id', orderId).maybeSingle()
  if (oErr || !order) return { error: '주문을 찾을 수 없습니다.' }

  const ITEM_COLS = 'id, line_no, parent_line_no, product_id, is_canceled, is_prepayment, item_code, item_name, order_kind, purchase_vendor_name, purchase_alias_id, quantity, purchase_price, purchase_shipping, purchase_total, sale_price, shipping_fee, line_total, memo'
  const loadItems = (cols: string) => admin.from('erp_order_items')
    .select(cols as typeof ITEM_COLS).eq('order_id', orderId).order('line_no')
  // 매입할인(708) · 재고 칸(1400) 열 포함 — 미적용 DB면 없이 다시 조회
  // 주문 방법(1000 — is_vip · order_method · 완료 체크) 열 포함 — 미적용 DB면 없이 다시
  let { data: rawItems, error: iErr } = await loadItems(`${ITEM_COLS}, purchase_discount, purchase_discount_mode, purchase_discount_unit, stock_role, is_vip, order_method, order_method_reason, order_method_by, order_method_at, bought_at, bought_by, bought_memo`)
  if (iErr && /order_method|bought_|is_vip/i.test(iErr.message)) ({ data: rawItems, error: iErr } = await loadItems(`${ITEM_COLS}, purchase_discount, purchase_discount_mode, purchase_discount_unit, stock_role`))
  if (iErr && /stock_role/i.test(iErr.message)) ({ data: rawItems, error: iErr } = await loadItems(`${ITEM_COLS}, purchase_discount, purchase_discount_mode, purchase_discount_unit`))
  if (iErr && /purchase_discount/i.test(iErr.message)) ({ data: rawItems, error: iErr } = await loadItems(ITEM_COLS))
  if (iErr) return { error: iErr.message }
  // 선결제 품목은 매입이 없는 정산 항목 — 발주 대상이 아니다 (2026-11-05 사용자 확정)
  // 재고 출고 행은 사무실 재고에서 직접 내보낸다 — 발주 대상이 아니다 (1400, 2026-11-23 사용자 확정). 선매입 입고 행은 발주서에 포함
  const items = (rawItems ?? []).filter(it => !it.is_prepayment && (it as { stock_role?: string | null }).stock_role !== 'out')

  // 유효 발주서 + 품목 연결
  const { data: pos, error: pErr } = await admin.from('erp_purchase_orders')
    .select('id, po_no, vendor_name, vendor_id, purchase_alias_id, total_amount, send_method, sent_at, send_error, email_to, status, created_at, sender:employees!erp_purchase_orders_sent_by_fkey(name)')
    .eq('order_id', orderId).order('created_at')
  if (pErr) {
    const missing = /relation|erp_purchase_orders|does not exist/i.test(pErr.message)
    return { error: missing ? PO_MIGRATION_HINT : pErr.message }
  }
  const activePos = (pos ?? []).filter(p => p.status === 'active')
  const poItemMap = new Map<string, string>()   // order_item_id → po_id
  if (activePos.length) {
    const { data: poItems } = await admin.from('erp_purchase_order_items')
      .select('po_id, order_item_id').in('po_id', activePos.map(p => p.id))
    for (const pi of poItems ?? []) {
      if (pi.order_item_id) poItemMap.set(pi.order_item_id as string, pi.po_id as string)
    }
  }

  // 매입처 정보 (별칭 → vendors: 이메일·결제방식·자체양식·판매가 발주)
  // 발주서에 담긴 매입처(기발주분 배지용)도 포함해 조회한다
  const aliasIds = Array.from(new Set([
    ...(items ?? []).map(it => it.purchase_alias_id),
    ...(pos ?? []).map(p => p.purchase_alias_id as string | null),
  ].filter(Boolean))) as string[]
  const vendorInfo = new Map<string, { vendor_id: string | null; email: string | null; payment_term: string | null; uses_custom_po: boolean; po_use_sale_price: boolean }>()
  if (aliasIds.length) {
    // po_use_sale_price는 509 — 미적용 환경이면 해당 컬럼 없이 재조회
    let aliases = await admin.from('erp_vendor_aliases')
      .select('id, payment_term, vendor_id, vendors(id, email, uses_custom_po, po_use_sale_price)' as string)
      .in('id', aliasIds)
    if (aliases.error && /po_use_sale_price/i.test(aliases.error.message)) {
      aliases = await admin.from('erp_vendor_aliases')
        .select('id, payment_term, vendor_id, vendors(id, email, uses_custom_po)' as string)
        .in('id', aliasIds)
    }
    for (const a of (aliases.data ?? []) as unknown as Record<string, unknown>[]) {
      const v = a.vendors as { id: string; email: string | null; uses_custom_po: boolean; po_use_sale_price?: boolean } | null
      vendorInfo.set(a.id as string, {
        vendor_id: v?.id ?? null,
        email: v?.email ?? null,
        payment_term: (a.payment_term as string) ?? null,
        uses_custom_po: v?.uses_custom_po ?? false,
        po_use_sale_price: v?.po_use_sale_price ?? false,
      })
    }
  }

  const deliveryNote = await buildDeliveryNote(admin, { ...order, id: order.id as string })
  return { order, items: items ?? [], pos: pos ?? [], poItemMap, vendorInfo, deliveryNote }
}

// ── 발주서 엑셀 (다올커머스 발주서 — 2026-08-24 영업지원팀 개정 양식) ─────
// 시트 2장: '발주서'(명세 — 발주번호 헤더·품목 6열·택배비 행·합계) +
// '배송명단'(수령인별 배송 리스트 — 아는 값 프리필, 주소 등은 수기 보완).
// 셀 값·순서·색 정의는 lib/po-form.ts 공용 (화면 미리보기와 항상 동일해야 함)
import {
  COMPANY_NAME, PO_COLORS, PO_HEADERS, ROSTER_HEADERS,
  poFormInfo, poFormItemRows, poRosterRows, type PoExcelData,
} from './po-form'
export type { PoExcelData } from './po-form'

const FONT = '맑은 고딕'
const argb = (hex: string) => `FF${hex}`

export async function buildPoExcel(po: PoExcelData): Promise<Buffer> {
  const ExcelJS = (await import('exceljs')).default
  const wb = new ExcelJS.Workbook()
  const thin = { style: 'thin' as const }
  const box = { top: thin, bottom: thin, left: thin, right: thin }
  const fill = (hex: string) => ({ type: 'pattern' as const, pattern: 'solid' as const, fgColor: { argb: argb(hex) } })
  // 줄바꿈 미사용 기준 (사용자 확정 2026-08-25) — 대신 열 너비를 내용에 맞춰 확보
  const center = { horizontal: 'center' as const, vertical: 'middle' as const }
  // 날짜 칸은 날짜 값 + yyyy-mm-dd 서식 (파싱 불가한 자유 표기는 문자열 유지, 빈 칸도 서식은 날짜)
  // 엑셀 날짜 직렬값은 UTC 성분 기준 — KST 자정(+09:00)으로 만들면 표시가
  // 하루 앞으로 어긋난다 (거래명세서 작업 중 발견한 버그 수정, Z 고정)
  const asDate = (s: string | null) => {
    if (!s) return ''
    const d = new Date(`${s}T00:00:00Z`)
    return Number.isNaN(d.getTime()) ? s : d
  }

  // ── 시트1: 발주서 (명세) ────────────────────────────
  const ws = wb.addWorksheet('발주서', {
    pageSetup: { orientation: 'portrait', fitToPage: true, fitToWidth: 1, fitToHeight: 0 },
  })
  // 열 폭 — 원본 기준 + F~H는 전화번호·날짜가 줄바꿈 없이 들어가게 확대
  // (사용자 확정 2026-08-25: 줄바꿈 미사용 기준으로 폭 조정)
  ws.columns = [
    { width: 5.62 }, { width: 12.62 }, { width: 19.5 }, { width: 4.75 },
    { width: 12.62 }, { width: 13.5 }, { width: 13.5 }, { width: 13.5 },
  ]

  // 제목 (원본: 검정 17pt 굵게, 행 높이 63.75)
  ws.mergeCells('A1:H1')
  ws.getRow(1).height = 63.75
  const title = ws.getCell('A1')
  title.value = `${COMPANY_NAME} 발주서`
  title.font = { name: FONT, size: 17, bold: true, color: { argb: argb(PO_COLORS.title) } }
  title.alignment = center

  // 헤더 정보 (2~4행): [A:B 라벨, C:D 값] + [E 라벨, F 값] + [G 라벨, H 값]
  // 발주번호가 맨 위, 출고요청일 라벨은 노란 배경·파란 글씨 (사용자 확정)
  const info = poFormInfo(po)
  const infoRanges: [string, string][] = [
    ['A2:B2', 'C2:D2'], ['E2', 'F2'], ['G2', 'H2'],
    ['A3:B3', 'C3:D3'], ['E3', 'F3'], ['G3', 'H3'],
    ['A4:B4', 'C4:D4'], ['E4', 'F4'], ['G4', 'H4'],
  ]
  infoRanges.forEach(([labelRange, valueRange], i) => {
    const cell = info[i]
    if (labelRange.includes(':')) ws.mergeCells(labelRange)
    if (valueRange.includes(':')) ws.mergeCells(valueRange)
    const lc = ws.getCell(labelRange.split(':')[0])
    lc.value = cell.label
    lc.font = {
      name: FONT, size: 10, bold: true,
      color: { argb: argb(cell.accent ? PO_COLORS.accentInk : PO_COLORS.label) },
    }
    lc.fill = fill(cell.accent ? PO_COLORS.accentBg : PO_COLORS.labelBg)
    lc.alignment = center
    const vc = ws.getCell(valueRange.split(':')[0])
    const isDate = cell.label === '주문일' || cell.label === '출고요청일'
    vc.value = isDate ? asDate(cell.value as string | null) : (cell.value ?? '')
    // 간단한 날짜 'yyyy-mm-dd' 고정 (2026-11-09 사용자 승인 — 기본 날짜 서식은 PC 설정에 따라 다르게 보임)
    // 빈 칸에도 서식을 건다 (2026-11-12 사용자 요청) — 출고요청일이 비어 받은 파일에 '11/12'를 직접 적으면
    // 일반 서식 칸이라 엑셀이 '11월 12일'로 바꿔 보였다. 날짜 서식 칸에 적은 날짜는 그 서식(2026-11-12)을 따른다
    if (isDate) vc.numFmt = 'yyyy-mm-dd'
    vc.font = { name: FONT, size: 10, bold: !!cell.bold, color: { argb: argb(PO_COLORS.ink) } }
    vc.alignment = center
  })
  for (let r = 2; r <= 4; r++) ws.getRow(r).height = 30

  // 품목 표 헤더 (5행, 원본: 남색 배경·흰 글씨): NO | 제품명(B:C) | 수량 | 단가 | 금액 | 비고(G:H)
  ws.getRow(5).height = 30
  ws.mergeCells('B5:C5')
  ws.mergeCells('G5:H5')
  const headerCells = ['A5', 'B5', 'D5', 'E5', 'F5', 'G5']
  PO_HEADERS.forEach((label, i) => {
    const cell = ws.getCell(headerCells[i])
    cell.value = label
    cell.font = { name: FONT, size: 10, bold: true, color: { argb: argb(PO_COLORS.itemHeadInk) } }
    cell.fill = fill(PO_COLORS.itemHeadBg)
    cell.alignment = center
  })

  // 품목 행 — 원본은 6~15행 고정 10행 (빈 행도 서식 유지), 초과 시 확장.
  // 수량 빨간 글씨, 비고 파란 글씨, 금액은 원본과 같은 수식(=단가×수량 — 값이
  // 다르면(할인 등) 값으로 기재), 택배비는 별도 행(poFormItemRows에서 분리)
  const rows = poFormItemRows(po)
  const itemRowCount = Math.max(rows.length, 10)
  for (let i = 0; i < itemRowCount; i++) {
    const r = 6 + i
    ws.getRow(r).height = 30
    ws.mergeCells(`B${r}:C${r}`)
    ws.mergeCells(`G${r}:H${r}`)
    const values = rows[i]
    const cells = [`A${r}`, `B${r}`, `D${r}`, `E${r}`, `F${r}`, `G${r}`]
    cells.forEach((addr, ci) => {
      const cell = ws.getCell(addr)
      const v = values ? values[ci] : ''
      if (ci === 4 && values) {
        // 금액 = 단가×수량 수식 (원본 방식) — 어긋나면 값으로
        const qty = Number(values[2]) || 0
        const price = Number(values[3]) || 0
        // 단가 × 수량이 원 단위로 딱 떨어지고 금액과 같을 때만 수식 — 소수 매입가(518)를 반올림한 금액이면 값으로
        const exactCents = Math.round(price * 100) * qty
        cell.value = exactCents % 100 === 0 && exactCents / 100 === Number(v)
          ? ({ formula: `E${r}*D${r}`, result: Number(v) } as import('exceljs').CellFormulaValue)
          : Number(v)
      } else {
        cell.value = v
      }
      cell.font = {
        name: FONT, size: 10,
        color: { argb: argb(ci === 2 ? PO_COLORS.qtyInk : ci === 5 ? PO_COLORS.noteInk : PO_COLORS.ink) },
      }
      cell.alignment = center
      if (ci === 4) cell.numFmt = '#,##0'
      if (ci === 3) cell.numFmt = purchasePriceNumFmt(Number(v))   // 단가 — 소수 매입가(462.2)는 소수까지 (518)
    })
  }

  // 합계 행: A:F 라벨 + G:H 값 (연주황 배경·붉은 굵은 글씨, 금액 열 SUM 수식)
  const totalRow = 6 + itemRowCount
  ws.getRow(totalRow).height = 30
  ws.mergeCells(`A${totalRow}:F${totalRow}`)
  ws.mergeCells(`G${totalRow}:H${totalRow}`)
  const tl = ws.getCell(`A${totalRow}`)
  tl.value = '합계금액(vat포함)'
  tl.font = { name: FONT, size: 10, bold: true, color: { argb: argb(PO_COLORS.label) } }
  tl.fill = fill(PO_COLORS.labelBg)
  tl.alignment = center
  const tv = ws.getCell(`G${totalRow}`)
  tv.value = { formula: `SUM(F6:F${totalRow - 1})`, result: po.total_amount } as import('exceljs').CellFormulaValue
  tv.font = { name: FONT, size: 10, bold: true, color: { argb: argb(PO_COLORS.totalInk) } }
  tv.fill = fill(PO_COLORS.totalBg)
  tv.alignment = center
  tv.numFmt = '#,##0'

  // 표 전체 테두리 (제목 포함 — 원본과 동일)
  for (let r = 1; r <= totalRow; r++) {
    for (let c = 1; c <= 8; c++) ws.getCell(r, c).border = box
  }

  // ── 시트2: 배송명단 ─────────────────────────────────
  addPoRosterSheet(wb, po)

  return Buffer.from(await wb.xlsx.writeBuffer())
}

// 배송명단 시트 — 발주서 시트2. 상담일지 출력 양식(lib/consult-sheet.ts)도 같은 함수를 써서 열 · 너비 · 색 · 행 규칙이 항상 같다
// (2026-11-16 사용자 요청: 상담일지 출력의 배송명단 = 발주서 배송명단과 완전히 동일).
export function addPoRosterSheet(wb: import('exceljs').Workbook, po: PoExcelData) {
  const thin = { style: 'thin' as const }
  const box = { top: thin, bottom: thin, left: thin, right: thin }
  const fill = (hex: string) => ({ type: 'pattern' as const, pattern: 'solid' as const, fgColor: { argb: argb(hex) } })
  const center = { horizontal: 'center' as const, vertical: 'middle' as const }
  const ws2 = wb.addWorksheet('배송명단', {
    pageSetup: { orientation: 'landscape', fitToPage: true, fitToWidth: 1, fitToHeight: 0 },
  })
  ws2.columns = [
    { width: 4.62 }, { width: 20.62 }, { width: 15.62 }, { width: 14 }, { width: 50.62 },
    { width: 15.62 }, { width: 40.62 }, { width: 10.62 }, { width: 30.62 },
  ]
  ROSTER_HEADERS.forEach((label, i) => {
    const cell = ws2.getCell(1, i + 1)
    cell.value = label
    cell.font = { name: FONT, size: 10, bold: true, color: { argb: argb(PO_COLORS.label) } }
    cell.fill = fill(PO_COLORS.labelBg)
    cell.alignment = center
  })
  const rows = poRosterRows(po)
  rows.forEach((values, i) => {
    const r = 2 + i
    values.forEach((v, ci) => {
      const cell = ws2.getCell(r, ci + 1)
      cell.value = v
      cell.font = { name: FONT, size: 10, color: { argb: argb(PO_COLORS.ink) } }
      // 주소만 좌측 정렬 (원본과 동일), 나머지 가운데 — 줄바꿈 미사용
      cell.alignment = ci === 4
        ? { horizontal: 'left', vertical: 'middle' }
        : center
    })
  })
  const rosterLast = 1 + rows.length
  for (let r = 1; r <= rosterLast; r++) {
    for (let c = 1; c <= 9; c++) ws2.getCell(r, c).border = box
  }
  return ws2
}

// 네이버 SMTP 발송 — 계정 둘 (2026-12-07 사용자 결정)
//   purchase = 매입처로 보내는 메일(발주서 · 구매 요청) — NAVER_SMTP_USER/PASS (daol825), 백업 사본 PO_CC_EMAIL
//   sales    = 매출처로 보내는 메일(거래명세서)        — NAVER_SALES_SMTP_USER/PASS (daol45), 백업 사본 = 보내는 계정 자신
// 네이버는 로그인한 계정 주소로만 보낼 수 있어 보내는 사람을 바꾸려면 계정 자체가 달라야 한다. 매출처 계정이 없으면 대신 보내지 않는다.
export type MailAccount = 'purchase' | 'sales'
const SMTP_ENV: Record<MailAccount, { user: string; pass: string }> = {
  purchase: { user: 'NAVER_SMTP_USER', pass: 'NAVER_SMTP_PASS' },
  sales: { user: 'NAVER_SALES_SMTP_USER', pass: 'NAVER_SALES_SMTP_PASS' },
}
export function smtpReady(account: MailAccount = 'purchase') {
  const e = SMTP_ENV[account]
  return !!process.env[e.user]?.trim() && !!process.env[e.pass]?.trim()
}

// 네이버 SMTP 인증 계정은 "아이디만" 받는다 (id@naver.com을 넣으면 535 인증 실패).
// 환경변수에 전체 주소를 넣어도 동작하도록 도메인을 떼고, 앞뒤 공백도 정리한다.
// 발신 주소(from)는 반대로 항상 전체 주소여야 한다.
function naverAccount(account: MailAccount = 'purchase') {
  const e = SMTP_ENV[account]
  const raw = (process.env[e.user] ?? '').trim()
  const id = raw.includes('@') ? raw.slice(0, raw.indexOf('@')) : raw
  return { id, from: `${id}@naver.com`, pass: (process.env[e.pass] ?? '').trim() }
}

/** 보내는 주소(화면 표시용) — 계정이 설정돼 있지 않으면 null */
export const mailFromOf = (account: MailAccount) => (smtpReady(account) ? naverAccount(account).from : null)

export async function sendPoMail(opts: {
  to: string
  subject: string
  body: string
  attachments: { filename: string; content: Buffer }[]
  cc?: string | null   // 추가 참조(거래명세서 발송, 2026-12-07) — 백업 사본과 함께 보낸다
  account?: MailAccount   // 기본 purchase(매입처 메일). 거래명세서 = sales
}): Promise<{ ok: true } | { ok: false; error: string }> {
  const account = opts.account ?? 'purchase'
  if (!smtpReady(account)) {
    const e = SMTP_ENV[account]
    return { ok: false, error: `SMTP 환경변수(${e.user}/${e.pass})가 설정되지 않았습니다. Vercel 환경변수 등록 후 사용 가능합니다.` }
  }
  const { id, from, pass } = naverAccount(account)
  try {
    const nodemailer = (await import('nodemailer')).default
    const transporter = nodemailer.createTransport({
      host: 'smtp.naver.com',
      port: 465,
      secure: true,
      auth: { user: id, pass },
    })
    await transporter.sendMail({
      from,
      to: opts.to,
      // 백업 사본 — 네이버 SMTP는 보낸메일함에 남지 않아 따로 보낸다. 매출처 메일은 보내는 계정 자신(daol45)에게
      cc: [opts.cc, account === 'sales' ? from : process.env.PO_CC_EMAIL].map(v => (v ?? '').trim()).filter(Boolean).join(', ') || undefined,
      subject: opts.subject,
      text: opts.body,
      attachments: opts.attachments,
    })
    return { ok: true }
  } catch (e) {
    const raw = e instanceof Error ? e.message : '발송 실패'
    // 네이버 인증 거부(535)는 설정 문제라 원인 안내를 덧붙인다
    if (/535|Invalid login|not accepted/i.test(raw)) {
      return {
        ok: false,
        error: `네이버 로그인 거부 (${id} 계정). 확인: (1) 네이버 메일 환경설정 > POP3/IMAP 설정에서 "IMAP/SMTP 사용함" (2) 2단계 인증 사용 중이면 로그인 비밀번호가 아닌 "애플리케이션 비밀번호" (3) ${SMTP_ENV[account].user}는 아이디만`,
      }
    }
    return { ok: false, error: raw }
  }
}
