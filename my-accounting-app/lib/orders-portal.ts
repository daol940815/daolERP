import { without712 } from '@/lib/delivery-roster'
import type { SupabaseClient } from '@supabase/supabase-js'
import { purchaseAmount, toPurchasePrice } from '@/lib/purchase-price'
import { contactLabel } from '@/lib/contact-label'
import { existingCardId } from '@/lib/customer-cards'
import { vendorBranchOf } from '@/lib/vendor-group-names'
import { hasShip, shipText, type ShipInput } from './ship-address'
import { MIGRATION_708_HINT, parsePurchaseDiscount, toLineKey } from './consultations'
import { moveRosterToOrder } from './delivery-roster-server'
import { normalizeSeason } from './order-season'
import { toStockRole, type StockRole } from './stock-cost'
import { isStockMissing, STOCK_MIGRATION_HINT } from './stock'

// 주문 포털 공용 로직 (2단계 — 직접 입력 주문)
//  - 입력 payload 검증·금액 계산은 서버에서 다시 한다 (클라이언트 계산값 불신)
//  - 주문 저장 시 마스터 FK와 함께 기존 텍스트 컬럼(bank_name/manager_name/
//    staff_name/channel)을 병기해 하류(허브·수금 매칭·회계)가 수정 없이 소비한다

export const kstToday = () =>
  new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Seoul' }).format(new Date())

// timestamptz → KST 날짜 문자열 (당일 수정 판정용)
export const kstDateOf = (ts: string) =>
  new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Seoul' }).format(new Date(ts))

export interface OrderItemInput {
  product_id?: string | null
  item_code?: string | null
  item_name: string
  order_kind?: string | null          // 지점/개별/샘플
  purchase_vendor_name?: string | null
  sale_price: number
  quantity: number
  shipping_fee?: number
  discount_amount?: number
  discount_mode?: '정액' | '단가'     // 할인 종류 (704) — discount_amount는 항상 최종 할인액
  discount_unit?: number              // 단가 할인의 개당 할인액(원)
  purchase_price?: number
  purchase_shipping?: number
  purchase_discount?: number                // 매입할인 최종 금액 (708) — purchase_total에서 뺀다
  purchase_discount_mode?: '정액' | '단가'  // 매입할인 종류 (708)
  purchase_discount_unit?: number           // 개당 매입할인액(원)
  order_season?: string | null              // 주문시기 (708)
  memo?: string | null
  parent_line_no?: number | null      // 옵션(부가상품) 행이 딸린 본 상품 행 번호
  stock_role?: StockRole | null       // 재고 칸 (1400): in 선매입 입고 / out 재고 출고 / null 없음
  line_key?: string | null            // 품목 줄 고유 번호 (712) — 상담에서 승계 · 배송명단 연결 키
  ship_fee_mode?: 'total' | null      // 택배비(판매) 합계 고정 (521) — null = 박스당
}

export interface OrderInput {
  order_date: string
  vendor_id: string                   // 주문처 (vendors 마스터 — 자유 입력 금지)
  contact_id: string                  // 거래처 담당자 (contacts 마스터, 필수)
  counselor_employee_id: string       // 상담자 (employees 마스터, 필수)
  contact?: string | null             // 연락처 (담당자 선택 시 자동, 수정 가능)
  phone?: string | null               // 핸드폰
  introducer?: string | null
  supervisor?: string | null
  supervisor_contact?: string | null
  memo?: string | null
  ship?: ShipInput                    // 배송지 (513 — 지점·샘플 배송용, 선택 항목)
  // 보내는분 명의 (712) — 발주서 발송인. 요청에 칸이 있을 때만 값이 온다(undefined = 손대지 않음)
  sender_name?: string | null
  // 결제 카드 · 계산서 이메일 (122) — 요청에 그 칸이 있을 때만 값이 온다(undefined = 손대지 않음: 이 칸을 모르는 화면 · 예전 수정 요청이 값을 지우지 않게)
  card_id?: string | null
  invoice_email?: string | null
  // 선결제 품목이 누구 것인지 (1320) — 'contact' = 이 주문의 고객 개인, 'vendor' = 지점. 요청에 칸이 있을 때만 온다(undefined = 손대지 않음)
  prepay_owner?: 'vendor' | 'contact'
  items: OrderItemInput[]
}

// 배송지 타입·표시 함수는 화면과 공용 — lib/ship-address.ts
export { SHIP_KEYS, SHIP_KINDS, hasShip, shipText, type ShipInput } from './ship-address'

const toInt = (v: unknown): number => {
  const n = Number(v)
  return Number.isFinite(n) ? Math.round(n) : 0
}

// 검증 + 금액 재계산. 오류 시 message 반환.
export function validateOrderInput(raw: unknown): { input: OrderInput } | { error: string } {
  const b = (raw ?? {}) as Record<string, unknown>
  const orderDate = String(b.order_date ?? '').trim()
  if (!/^\d{4}-\d{2}-\d{2}$/.test(orderDate)) return { error: '주문일이 올바르지 않습니다.' }
  if (!b.vendor_id) return { error: '주문처를 선택해주세요. (거래처 마스터에서 선택)' }
  if (!b.contact_id) return { error: '거래처 담당자를 선택해주세요.' }
  if (!b.counselor_employee_id) return { error: '다올담당을 선택해주세요.' }

  const rawItems = Array.isArray(b.items) ? b.items : []
  const items: OrderItemInput[] = []
  for (const r of rawItems as Record<string, unknown>[]) {
    const name = String(r.item_name ?? '').trim()
    if (!name) continue                       // 품명 없는 빈 행은 무시
    const qty = toInt(r.quantity)
    if (qty <= 0) return { error: `품목 "${name}"의 갯수가 올바르지 않습니다.` }
    // 재고 칸 (1400): 품목 관리 품번이 있어야 재고를 셀 수 있다. 선결제 · VIP 품목은 대상 아님
    const stockRole = toStockRole(r.stock_role)
    if (stockRole && !r.product_id) return { error: `품목 "${name}"의 재고 칸을 쓰려면 품번(품목 관리)을 골라야 합니다.` }
    if (stockRole && (name === '선결제' || isVipItemName(name))) return { error: `"${name}" 품목은 재고 칸을 쓸 수 없습니다.` }
    // 선매입 입고는 주문 입력이 아니라 재고 관리 › 선매입 발주로 (2026-12-07 사용자 결정 — 매출처가 자사인 주문을 만들지 않는다)
    if (stockRole === 'in') return { error: `"${name}" — 선매입(미리 사 두기)은 주문 입력이 아니라 재고 관리 › 선매입 재고의 [선매입 발주]로 넣어 주세요.` }
    items.push({
      product_id: (r.product_id as string) || null,
      item_code: String(r.item_code ?? '').trim() || null,
      item_name: name,
      order_kind: String(r.order_kind ?? '').trim() || null,
      purchase_vendor_name: String(r.purchase_vendor_name ?? '').trim() || null,
      sale_price: toInt(r.sale_price),
      quantity: qty,
      shipping_fee: toInt(r.shipping_fee),
      discount_amount: r.discount_mode === '단가' ? toInt(r.discount_unit) * qty : toInt(r.discount_amount),
      discount_mode: (r.discount_mode === '단가' ? '단가' : '정액') as '정액' | '단가',
      discount_unit: r.discount_mode === '단가' ? toInt(r.discount_unit) : 0,
      purchase_price: toPurchasePrice(r.purchase_price),   // 소수 둘째 자리까지 (518)
      purchase_shipping: toInt(r.purchase_shipping),
      ...parsePurchaseDiscount({ ...r, quantity: qty }),
      order_season: normalizeSeason(String(r.order_season ?? '')) || null,
      memo: String(r.memo ?? '').trim() || null,
      parent_line_no: toInt(r.parent_line_no) > 0 ? toInt(r.parent_line_no) : null,
      stock_role: stockRole,
      line_key: toLineKey(r.line_key),
      ship_fee_mode: r.order_kind === '지점' && (r.ship_total === true || r.ship_fee_mode === 'total') ? 'total' : null,
    })
    // 재고 칸 규칙 (2026-11-23 확정 — 서버에서 다시 고정한다)
    //  선매입 입고는 주문 입력에서 받지 않는다(위에서 거부 — 선매입 문서 lib/stock-doc.ts 가 판매 쪽 0으로 만든다).
    //  재고 출고  : 매입가 · 매입배송비 · 매입할인 0 → 매입처에 줄 돈 없음. 원가는 저장 후 재고 원가(선입선출)로.
    const last = items[items.length - 1]
    if (stockRole === 'out') Object.assign(last, { purchase_price: 0, purchase_shipping: 0, purchase_discount: 0, purchase_discount_mode: '정액', purchase_discount_unit: 0 })
  }
  if (!items.length) return { error: '품목을 1개 이상 입력해주세요.' }
  // 같은 줄 번호가 두 번 오면 뒤 줄은 새 번호를 받게 비운다
  const seenKeys = new Set<string>()
  for (const it of items) {
    if (!it.line_key) continue
    if (seenKeys.has(it.line_key)) it.line_key = null
    else seenKeys.add(it.line_key)
  }

  return {
    input: {
      order_date: orderDate,
      vendor_id: String(b.vendor_id),
      contact_id: String(b.contact_id),
      counselor_employee_id: String(b.counselor_employee_id),
      contact: String(b.contact ?? '').trim() || null,
      phone: String(b.phone ?? '').trim() || null,
      introducer: String(b.introducer ?? '').trim() || null,
      supervisor: String(b.supervisor ?? '').trim() || null,
      supervisor_contact: String(b.supervisor_contact ?? '').trim() || null,
      memo: String(b.memo ?? '').trim() || null,
      ...('card_id' in b ? { card_id: (typeof b.card_id === 'string' && b.card_id) || null } : {}),
      ...('prepay_owner' in b ? { prepay_owner: b.prepay_owner === 'contact' ? 'contact' as const : 'vendor' as const } : {}),
      ...('invoice_email' in b ? { invoice_email: String(b.invoice_email ?? '').trim() || null } : {}),
      ...('sender_name' in b ? { sender_name: String(b.sender_name ?? '').trim().slice(0, 100) || null } : {}),
      ship: (() => {
        const sh = (b.ship ?? {}) as Record<string, unknown>
        const t = (v: unknown) => String(v ?? '').trim() || null
        return {
          ship_name: t(sh.ship_name), ship_phone: t(sh.ship_phone), ship_zip: t(sh.ship_zip),
          ship_addr1: t(sh.ship_addr1), ship_addr2: t(sh.ship_addr2),
        }
      })(),
      items,
    },
  }
}

export const lineTotal = (it: OrderItemInput) =>
  it.sale_price * it.quantity + (it.shipping_fee ?? 0) - (it.discount_amount ?? 0)

// 품명 'VIP' = 매출 집계 제외 품목 (업로드 import와 같은 규칙, 2026-08 결정 — 직접 입력에도 적용 2026-11-09)
export const isVipItemName = (name: string | null | undefined) => String(name ?? '').trim() === 'VIP'

export const orderTotal = (items: OrderItemInput[]) =>
  items.reduce((s, it) => s + lineTotal(it), 0)

// 담당자·상담자 표시명 해석 (주문 텍스트 병기용) — 생성·수정·승인 공용
export async function resolveDisplayNames(
  admin: SupabaseClient,
  input: OrderInput,
): Promise<{ managerName: string | null; counselorName: string | null; error?: string }> {
  const [contactRes, asgnRes, empRes] = await Promise.all([
    admin.from('contacts').select('id, name, phone').eq('id', input.contact_id).maybeSingle(),
    admin.from('contact_assignments').select('title')
      .eq('contact_id', input.contact_id).eq('vendor_id', input.vendor_id)
      .is('ended_at', null).limit(1).maybeSingle(),
    admin.from('employees').select('id, name').eq('id', input.counselor_employee_id).maybeSingle(),
  ])
  if (!contactRes.data) return { managerName: null, counselorName: null, error: '거래처 담당자를 찾을 수 없습니다.' }
  if (!empRes.data) return { managerName: null, counselorName: null, error: '다올담당 직원을 찾을 수 없습니다.' }
  const title = (asgnRes.data?.title as string | null) ?? null
  return {
    // 거래처 담당자는 존칭을 붙여 기록한다 (기존 ERP 표기와 동일 — lib/contact-label.ts)
    managerName: contactLabel(contactRes.data.name as string, title),
    counselorName: empRes.data.name as string,
  }
}

// 주문처 업체/지점 이름 해석 (505 — vendor_groups)
//  bank_name=업체명, branch_name=지점명(거래처명에서 업체명 접두 제거).
//  그룹 없으면 업체=거래처명, 지점=NULL (단일 업체). 505 미적용 환경도 동일 동작.
//  개인 고객 매출처(115 individual_contact_id): 업체=업체명, 지점=NULL(공란), 별칭=매출처 이름("개인 홍길동").
//  aliasName = 주문의 ERP 별칭 표기(업체 + 지점, 개인 고객은 매출처 이름).
export async function resolveVendorNames(
  admin: SupabaseClient,
  vendorId: string,
): Promise<{ vendorName: string; bankName: string; branchName: string | null; aliasName: string } | { error: string }> {
  let name: string | null = null
  let groupName: string | null = null
  let individual = false
  let withGroup = await admin.from('vendors')
    .select('id, name, group_id, individual_contact_id, vendor_groups(name)').eq('id', vendorId).maybeSingle()
  if (withGroup.error && /individual_contact_id/.test(withGroup.error.message)) {
    withGroup = await admin.from('vendors')
      .select('id, name, group_id, vendor_groups(name)').eq('id', vendorId).maybeSingle() as typeof withGroup
  }
  if (!withGroup.error && withGroup.data) {
    name = withGroup.data.name as string
    const g = withGroup.data.vendor_groups as unknown as { name: string } | null
    groupName = g?.name ?? null
    individual = !!(withGroup.data as { individual_contact_id?: string | null }).individual_contact_id
  } else {
    const plain = await admin.from('vendors').select('id, name').eq('id', vendorId).maybeSingle()
    if (!plain.data) return { error: '주문처 거래처를 찾을 수 없습니다.' }
    name = plain.data.name as string
  }
  if (!name) return { error: '주문처 거래처를 찾을 수 없습니다.' }

  if (!groupName) return { vendorName: name, bankName: name, branchName: null, aliasName: name }
  if (individual) return { vendorName: name, bankName: groupName, branchName: null, aliasName: name }
  // 지점명 규칙은 vendorBranchOf 한 곳(2026-12-29) — 업체 본체(이름 = 업체명 · 법인 표기 · 띄어쓰기만 다름 — 'NH농협생명보험' · '주식회사 기프트넷')는 지점 없음
  const branch = vendorBranchOf(name, groupName)
  if (!branch) return { vendorName: name, bankName: groupName, branchName: null, aliasName: name }
  return { vendorName: name, bankName: groupName, branchName: branch, aliasName: [groupName, branch].filter(Boolean).join(' ') }
}

// 별칭 확보: alias_type+erp_name 으로 upsert 후 id 조회. vendor_id 미연결이면 연결.
export async function ensureAlias(
  admin: SupabaseClient,
  aliasType: 'customer' | 'purchase',
  erpName: string,
  vendorId?: string | null,
): Promise<string | null> {
  await admin.from('erp_vendor_aliases')
    .upsert({ alias_type: aliasType, erp_name: erpName }, { onConflict: 'alias_type,erp_name', ignoreDuplicates: true })
  const { data } = await admin.from('erp_vendor_aliases')
    .select('id, vendor_id, merged_into_alias_id')
    .eq('alias_type', aliasType).eq('erp_name', erpName).maybeSingle()
  if (!data) return null
  // 병합된 별칭이면 대표를 따라간다
  let id = data.id as string
  let vendorLinked = data.vendor_id as string | null
  for (let i = 0; i < 5 && data.merged_into_alias_id; i++) {
    const { data: rep } = await admin.from('erp_vendor_aliases')
      .select('id, vendor_id, merged_into_alias_id').eq('id', data.merged_into_alias_id).maybeSingle()
    if (!rep) break
    id = rep.id as string
    vendorLinked = rep.vendor_id as string | null
    if (!rep.merged_into_alias_id) break
  }
  if (vendorId && !vendorLinked) {
    await admin.from('erp_vendor_aliases').update({ vendor_id: vendorId }).eq('id', id)
  }
  return id
}

// direct 주문번호 자동 발번: D + YYMMDD + '-' + 3자리 (같은 날짜 내 순번)
export async function nextOrderNo(admin: SupabaseClient, orderDate: string): Promise<string> {
  const prefix = `D${orderDate.slice(2).replace(/-/g, '')}-`
  const { data } = await admin.from('erp_orders')
    .select('order_no').like('order_no', `${prefix}%`)
    .order('order_no', { ascending: false }).limit(1)
  const last = data?.[0]?.order_no as string | undefined
  const seq = last ? parseInt(last.slice(prefix.length), 10) + 1 : 1
  return `${prefix}${String(seq).padStart(3, '0')}`
}

// 주문+품목 스냅샷 (수정요청 감사 이력·상세 화면 공용)
export async function loadOrderSnapshot(admin: SupabaseClient, orderId: string) {
  const { data: order, error } = await admin.from('erp_orders').select('*').eq('id', orderId).maybeSingle()
  if (error || !order) return null
  const { data: items } = await admin.from('erp_order_items')
    .select('*').eq('order_id', orderId).order('line_no')
  return { order, items: items ?? [] }
}

interface ApplyContext {
  managerName: string | null      // 거래처 담당자 표시명 (이름+직함) — 하류 호환 텍스트
  counselorName: string | null    // 상담자 이름 — 품목 channel 텍스트
  staffName?: string | null       // 입력 직원 이름 (신규 생성 시만)
}

// 주문 필드·품목 행 재구성 (생성·수정·승인 반영 공용)
export function buildOrderRows(input: OrderInput, ctx: ApplyContext) {
  const total = orderTotal(input.items)
  const orderFields = {
    order_date: input.order_date,
    vendor_id: input.vendor_id,
    contact_id: input.contact_id,
    counselor_employee_id: input.counselor_employee_id,
    manager_name: ctx.managerName,
    contact: input.contact,
    phone: input.phone,
    introducer: input.introducer,
    supervisor: input.supervisor,
    supervisor_contact: input.supervisor_contact,
    memo: input.memo,
    ...(input.card_id !== undefined ? { card_id: input.card_id } : {}),
    // 선결제 주인(1320) — 선결제 품목이 있고 '고객 개인'을 골랐을 때만 그 고객, 아니면 지점(null)
    ...(input.prepay_owner !== undefined ? { prepay_contact_id: input.prepay_owner === 'contact' && input.contact_id && input.items.some(it => it.item_name === '선결제') ? input.contact_id : null } : {}),
    ...(input.invoice_email !== undefined ? { invoice_email: input.invoice_email } : {}),
    ...(input.sender_name !== undefined ? { sender_name: input.sender_name } : {}),
    total_amount: total,
  }
  // 배송지는 별도로 돌려준다 — 513 미적용 DB에서도 배송지 없이 저장되도록 호출 측이 조건부로 펼친다
  const shipFields: ShipInput = input.ship ?? {
    ship_name: null, ship_phone: null, ship_zip: null, ship_addr1: null, ship_addr2: null,
  }
  const itemRows = input.items.map((it, i) => ({
    line_no: i + 1,
    // 본 상품 행 번호 — 자기 자신·범위 밖 참조는 무시
    parent_line_no: it.parent_line_no && it.parent_line_no !== i + 1 && it.parent_line_no <= input.items.length
      ? it.parent_line_no : null,
    is_canceled: false,
    is_vip: isVipItemName(it.item_name),
    is_prepayment: it.item_name === '선결제',
    product_id: it.product_id ?? null,
    item_code: it.item_code ?? null,
    item_name: it.item_name,
    order_kind: it.order_kind ?? null,
    purchase_vendor_name: it.purchase_vendor_name ?? null,
    sale_price: it.sale_price,
    quantity: it.quantity,
    shipping_fee: it.shipping_fee ?? 0,
    discount_amount: it.discount_amount ?? 0,
    discount_mode: it.discount_mode ?? '정액',
    discount_unit: it.discount_unit ?? 0,
    line_total: lineTotal(it),
    line_outstanding: lineTotal(it),
    purchase_price: it.purchase_price ?? 0,
    purchase_shipping: it.purchase_shipping ?? 0,
    purchase_discount: it.purchase_discount ?? 0,
    purchase_discount_mode: it.purchase_discount_mode ?? '정액',
    purchase_discount_unit: it.purchase_discount_unit ?? 0,
    order_season: it.order_season ?? null,
    // 매입합계 = 매입가 × 수량 + 매입배송비 − 매입할인 (708) — 발주서 금액 · 미지급금 · 매입 집계가 이 값을 쓴다
    purchase_total: purchaseAmount(it.purchase_price, it.quantity) + (it.purchase_shipping ?? 0) - (it.purchase_discount ?? 0),   // 매입금액은 원 단위 반올림 (518)
    settlement_month: input.order_date.slice(0, 7),
    channel: ctx.counselorName,
    memo: it.memo ?? null,
    stock_role: it.stock_role ?? null,
    line_key: it.line_key ?? null,
    ship_fee_mode: it.ship_fee_mode ?? null,
  }))
  return { orderFields, shipFields, itemRows, total }
}

// 품목의 매입처 별칭 연결 후 품목 행 삽입
export async function insertOrderItems(
  admin: SupabaseClient,
  orderId: string,
  itemRows: ReturnType<typeof buildOrderRows>['itemRows'],
): Promise<string | null> {
  // 504 미적용 환경 호환: 옵션 연결이 전혀 없으면 parent_line_no 컬럼을 아예 보내지 않는다
  const hasParent = itemRows.some(it => it.parent_line_no != null)
  // 704 미적용 환경 호환: 단가 할인을 쓴 저장에만 할인 종류 컬럼을 보낸다
  const hasDiscountMode = itemRows.some(it => it.discount_mode === '단가' || (it.discount_unit ?? 0) > 0)
  // 708 미적용 호환: 매입할인 · 주문시기를 쓴 저장에만 새 컬럼을 보낸다
  const has708 = itemRows.some(it => it.purchase_discount > 0 || it.purchase_discount_mode === '단가' || it.order_season != null)
  // 1400 미적용 호환: 재고 칸을 쓴 저장에만 stock_role 을 보낸다
  const hasStock = itemRows.some(it => it.stock_role != null)
  // 521 미적용 호환: 택배비 합계 고정을 쓴 저장에만 보낸다
  const hasShipMode = itemRows.some(it => it.ship_fee_mode != null)
  const rows = []
  for (const it of itemRows) {
    const aliasId = it.purchase_vendor_name
      ? await ensureAlias(admin, 'purchase', it.purchase_vendor_name)
      : null
    const {
      parent_line_no, discount_mode, discount_unit,
      purchase_discount, purchase_discount_mode, purchase_discount_unit, order_season, stock_role, line_key, ship_fee_mode, ...rest
    } = it
    rows.push({
      ...rest,
      ...(hasShipMode ? { ship_fee_mode } : {}),
      ...(line_key ? { line_key } : {}),
      ...(hasStock ? { stock_role } : {}),
      ...(has708 ? { purchase_discount, purchase_discount_mode, purchase_discount_unit, order_season } : {}),
      ...(hasParent ? { parent_line_no } : {}),
      ...(hasDiscountMode ? { discount_mode, discount_unit } : {}),
      order_id: orderId,
      purchase_alias_id: aliasId,
    })
  }
  let { error } = await admin.from('erp_order_items').insert(rows)
  // 712 미적용 — 품목 줄 번호 없이 다시 (배송명단은 상품명 연결로 동작)
  if (error && /line_key/i.test(error.message)) {
    ;({ error } = await admin.from('erp_order_items').insert(rows.map(r => without712(r as Record<string, unknown>))))
  }
  if (error && isStockMissing(error.message)) return STOCK_MIGRATION_HINT
  // 521 미적용 — 방식 칸 없이 다시(금액 합계는 그대로 저장)
  if (error && hasShipMode && /ship_fee_mode/i.test(error.message)) {
    ;({ error } = await admin.from('erp_order_items').insert(rows.map(r => { const { ship_fee_mode: _m, ...x } = r as Record<string, unknown>; void _m; return x })))
  }
  if (error && /purchase_discount|order_season/i.test(error.message)) return MIGRATION_708_HINT
  if (error && /parent_line_no/i.test(error.message)) {
    return '504 마이그레이션(부가상품 옵션)이 아직 적용되지 않았습니다. SQL 편집기에서 실행해주세요.'
  }
  if (error && /discount_mode|discount_unit/i.test(error.message)) {
    return '704 마이그레이션(할인 종류)이 아직 적용되지 않았습니다. SQL 편집기에서 실행해주세요.'
  }
  return error ? error.message : null
}

// ── 취소·재등록 (2026-08-25 확정 — 홈택스 방식) ────────────────────
// 당일 수정: 기본정보 직접 갱신+변경 로그, 품목은 변경분만 행 취소+새 행 등록
//   (변경 없는 품목 행 보존 → 발주 링크 유지). 익일 이후: 전체 취소+재등록.
// 삭제는 물리 삭제 폐지 — 취소 처리로 상계 (집계는 취소 제외라 음수 행 불필요).

export interface Editor { employeeId: string | null; employeeName: string | null }

// 취소·재등록 권한 (2026-08-25 사용자 확정): 입력자 본인 + manager/admin만.
// 입력자 기록이 없는 옛 주문은 관리자만 처리할 수 있다.
export function canCancelReissue(
  order: Record<string, unknown>,
  me: { role: string; employeeId: string | null },
): boolean {
  if (order.source !== 'direct' || order.canceled_at) return false
  if (me.role === 'manager' || me.role === 'admin') return true
  return !!me.employeeId && order.created_by_employee_id === me.employeeId
}

// 변경 로그 기록 — 511 미적용이면 경고 문구만 반환 (수정 자체는 유지)
export async function writeEditLogs(
  admin: SupabaseClient,
  orderId: string,
  editor: Editor,
  rows: { field: string; before?: string | null; after?: string | null }[],
): Promise<string | null> {
  if (!rows.length) return null
  const { error } = await admin.from('erp_order_edit_logs').insert(rows.map(r => ({
    order_id: orderId,
    employee_id: editor.employeeId,
    employee_name: editor.employeeName,
    field_label: r.field,
    before_text: r.before ?? null,
    after_text: r.after ?? null,
  })))
  return error ? '변경 로그 저장 실패 — 511 마이그레이션을 SQL 편집기에서 실행해주세요.' : null
}

// last_edited_at 표시 갱신 — 511 미적용이면 조용히 무시 (부가 정보)
async function touchLastEdited(admin: SupabaseClient, orderId: string) {
  await admin.from('erp_orders').update({ last_edited_at: new Date().toISOString() }).eq('id', orderId)
}

// 품목 내용 키 — 이 값이 전부 같으면 "변경 없음"으로 보고 행을 보존한다
type AnyRow = Record<string, unknown>
const itemKey = (r: AnyRow) => [
  r.product_id ?? '', r.item_code ?? '', r.item_name ?? '', r.order_kind ?? '',
  r.purchase_vendor_name ?? '', r.sale_price ?? 0, r.quantity ?? 0,
  r.shipping_fee ?? 0, r.discount_amount ?? 0,
  r.purchase_price ?? 0, r.purchase_shipping ?? 0, r.memo ?? '',
  r.purchase_discount ?? 0, r.order_season ?? '',   // 708 — 매입할인 · 주문시기가 바뀌면 행을 새로 등록
  r.stock_role ?? '',                                // 1400 — 재고 칸이 바뀌면 행을 새로 등록 (재고 원가는 계산값이라 키에 넣지 않는다)
].join('|')

const itemBrief = (r: AnyRow) =>
  `${r.item_name ?? ''} ×${r.quantity ?? 0} (판매 ${Number(r.line_total ?? 0).toLocaleString('ko-KR')}원)`
  + (r.stock_role === 'in' ? ' [선매입 입고]' : r.stock_role === 'out' ? ' [재고 출고]' : '')

// 헤더 필드 변경 로그 계산
function headerDiffs(
  before: AnyRow,
  after: { orderFields: AnyRow; bankName: string; branchName: string | null; ship?: ShipInput | null },
): { field: string; before?: string | null; after?: string | null }[] {
  const customerOf = (b: unknown, br: unknown) => [b, br].filter(Boolean).join(' ')
  const pairs: [string, unknown, unknown][] = [
    ['주문일', before.order_date, after.orderFields.order_date],
    ['주문처', customerOf(before.bank_name, before.branch_name), customerOf(after.bankName, after.branchName)],
    ['담당자', before.manager_name, after.orderFields.manager_name],
    ['연락처', before.contact, after.orderFields.contact],
    ['핸드폰', before.phone, after.orderFields.phone],
    ['메모', before.memo, after.orderFields.memo],
    ...('sender_name' in after.orderFields && 'sender_name' in before
      ? [['보내는분 명의', before.sender_name, after.orderFields.sender_name] as [string, unknown, unknown]] : []),
    ...(after.ship ? [['배송지', shipText(before), shipText(after.ship)] as [string, unknown, unknown]] : []),
  ]
  return pairs
    .filter(([, b, a]) => String(b ?? '') !== String(a ?? ''))
    .map(([field, b, a]) => ({ field, before: String(b ?? '') || null, after: String(a ?? '') || null }))
}

// 기존 주문에 수정 내용 반영 (당일 직접 수정)
// 수금 반영분 보존: 기수금액 = 기존 총액 - 기존 미수 → 새 미수 = max(0, 새 총액 - 기수금액)
// 품목은 내용이 같은 행을 보존(발주 링크 유지)하고, 바뀐 행만 취소+새 행 등록한다.
export async function applyOrderEdit(
  admin: SupabaseClient,
  orderId: string,
  input: OrderInput,
  ctx: ApplyContext,
  editor?: Editor,
): Promise<{ error: string } | { warning: string | null; released: string[] }> {
  const snap = await loadOrderSnapshot(admin, orderId)
  if (!snap) return { error: '주문을 찾을 수 없습니다.' }
  if (input.card_id) input.card_id = await existingCardId(admin, input.card_id)   // 결제 카드(122) — 실제 카드만 연결
  const { orderFields, shipFields, itemRows, total } = buildOrderRows(input, ctx)
  // 513 적용 DB(컬럼 존재)면 항상 반영(비우기 포함), 미적용이면 값이 있을 때만 시도 → 오류 안내
  const shipColumns = 'ship_addr1' in (snap.order as AnyRow)
  const writeShip = shipColumns || hasShip(shipFields)

  const collected = Math.max(0, (snap.order.total_amount ?? 0) - (snap.order.outstanding_amount ?? 0))
  const outstanding = Math.max(0, total - collected)
  const collectStatus = outstanding === 0 ? 'collected'
    : collected > 0 ? 'in_progress' : snap.order.collect_status

  // 주문처 변경 시 업체/지점 이름·별칭도 갱신
  const names = await resolveVendorNames(admin, input.vendor_id)
  if ('error' in names) return { error: names.error }
  const aliasId = await ensureAlias(admin, 'customer', names.aliasName, input.vendor_id)

  // 보내는분 명의(712) — 칸이 없는 DB(712 미적용)면 값이 있을 때만 보내서 안내, 없으면 뺀다
  const fieldsToWrite: AnyRow = { ...orderFields }
  if (!('sender_name' in (snap.order as AnyRow)) && !fieldsToWrite.sender_name) delete fieldsToWrite.sender_name
  const { error: upErr } = await admin.from('erp_orders').update({
    ...fieldsToWrite,
    ...(writeShip ? shipFields : {}),
    bank_name: names.bankName,
    branch_name: names.branchName,
    customer_alias_id: aliasId,
    outstanding_amount: outstanding,
    collect_status: collectStatus,
  }).eq('id', orderId)
  if (upErr && /sender_name/.test(upErr.message)) {
    return { error: '712 마이그레이션(품목별 배송명단 · 보내는분 명의)이 아직 적용되지 않았습니다. SQL 편집기에서 실행해주세요.' }
  }
  if (upErr) {
    return { error: /ship_/.test(upErr.message)
      ? '513 마이그레이션(배송지)이 아직 적용되지 않았습니다. SQL 편집기에서 실행해주세요.'
      : `주문 저장 실패: ${upErr.message}` }
  }

  // ── 품목 대사: 내용 키가 같은 행 보존, 나머지 취소+등록 ──
  const existing = (snap.items as AnyRow[]).filter(it => !it.is_canceled)
  const pool = new Map<string, AnyRow[]>()   // key → 기존 행들 (같은 내용 여러 행 허용)
  for (const it of existing) {
    const k = itemKey(it)
    pool.set(k, [...(pool.get(k) ?? []), it])
  }
  const kept: { row: AnyRow; newRow: (typeof itemRows)[number] }[] = []
  const added: (typeof itemRows)[number][] = []
  for (const nr of itemRows) {
    const bucket = pool.get(itemKey(nr))
    const match = bucket?.shift()
    if (match) kept.push({ row: match, newRow: nr })
    else added.push(nr)
  }
  const dropped = Array.from(pool.values()).flat()

  // line_no 유일 제약 회피: 보존 행을 임시 대역(+10000)으로 옮긴 뒤 최종 번호 부여
  for (const { row } of kept) {
    await admin.from('erp_order_items')
      .update({ line_no: Number(row.line_no) + 10000 }).eq('id', row.id as string)
  }
  // 취소 행: 1000번대로 이동 (표시 순서 뒤, 기존 취소 행과 충돌 방지)
  const canceledBase = 1000 + (snap.items as AnyRow[]).filter(it => it.is_canceled).length
  for (let i = 0; i < dropped.length; i++) {
    const { error } = await admin.from('erp_order_items')
      .update({ is_canceled: true, line_no: canceledBase + i, line_outstanding: 0 })
      .eq('id', dropped[i].id as string)
    if (error) return { error: `품목 취소 처리 실패: ${error.message}` }
  }
  for (const { row, newRow } of kept) {
    const { error } = await admin.from('erp_order_items').update({
      line_no: newRow.line_no,
      parent_line_no: newRow.parent_line_no,
      channel: newRow.channel,
      settlement_month: newRow.settlement_month,
      // 품목 줄 번호 (712) — 화면이 보낸 번호로 맞춘다(칸이 있는 DB에서만 — row 에 칸이 있으면 적용된 DB)
      ...(newRow.line_key && 'line_key' in row && row.line_key !== newRow.line_key ? { line_key: newRow.line_key } : {}),
      // 택배비 입력 방식 (521) — 금액이 같으면 행은 그대로 두고 방식만 맞춘다(칸이 있는 DB에서만)
      ...('ship_fee_mode' in row && (row.ship_fee_mode ?? null) !== (newRow.ship_fee_mode ?? null) ? { ship_fee_mode: newRow.ship_fee_mode ?? null } : {}),
    }).eq('id', row.id as string)
    if (error) return { error: `품목 갱신 실패: ${error.message}` }
  }
  if (added.length) {
    const insErr = await insertOrderItems(admin, orderId, added)
    if (insErr) return { error: insErr }
  }

  // ── 변경 로그 + '수정됨' 표시 ──
  let warning: string | null = null
  if (editor) {
    const logs = headerDiffs(snap.order as AnyRow, {
      orderFields, bankName: names.bankName, branchName: names.branchName, ship: writeShip ? shipFields : null,
    })
    for (const d of dropped) logs.push({ field: '품목 취소', before: itemBrief(d), after: null })
    for (const a of added) logs.push({ field: '품목 추가', before: null, after: itemBrief(a as unknown as AnyRow) })
    warning = await writeEditLogs(admin, orderId, editor, logs)
    if (logs.length) await touchLastEdited(admin, orderId)
  }
  // 선결제 품목 금액·삭제를 원장 자동 입금에 반영
  const prepayErr = await syncPrepayDeposits(admin, orderId)
  if (prepayErr) warning = [warning, prepayErr].filter(Boolean).join(' / ')
  return { warning, released: dropped.map(d => d.id as string) }
}

// ── 선결제 원장 입금 자동 등록 (2026-11-05 사용자 승인) ──────────────────
// 품명 '선결제' 품목 = 매출처가 먼저 낸 돈 → 선결제 원장(erp_prepayments)에 '입금'.
// 옛 ERP 업로드(api/erp-orders/import, 2026-11-30 삭제)와 같은 규칙을 자체 주문에 적용한다.
//  - 멱등키 source_key = pre:direct:<주문id>:<n> (n = 선결제 품목 순번) — 저장을 반복해도 중복 없음
//  - 주문 저장·당일 수정·취소 때마다 호출: 원하는 상태(유효 선결제 품목)와 자동 등록분을 맞춘다
//  - 취소 주문은 자동 등록분 삭제(주문은 취소 기록으로 남음 — 사용으로 상계하면 잔액 KPI의 사용액이 부풀어 삭제로 처리)
//  - 수동 입력분(차감 등, source_key 없음 또는 다른 접두)은 건드리지 않는다
// 2026-11-19 (결제처리 트랙, 사용자 승인 A안): 마이너스 선결제 품목 = "선결제 사용" → 원장 '차감'을 자동 등록한다.
//   예전 ERP처럼 주문서에 선결제 −38만을 넣어 잔액에서 쓰는 방식. 1308 이후 마이너스 품목이 주문의 받을 돈을 줄이므로
//   원장도 같이 줄여야 같은 돈을 두 번 쓰지 않는다. 키 = pre:direct:<주문id>:u<n> (같은 접두라 정리 · 취소 규칙을 그대로 탄다).
//   잔액이 모자라면 저장은 하되 경고를 돌려준다. 주문 상세의 "선결제 사용"(514)과 결과가 같다 — 둘 중 하나만 쓸 것.
export async function syncPrepayDeposits(admin: SupabaseClient, orderId: string): Promise<string | null> {
  const prefix = `pre:direct:${orderId}:`
  const { data: order } = await admin.from('erp_orders')
    .select('*').eq('id', orderId).maybeSingle()   // prepay_contact_id(1320)가 없는 환경에서도 읽히게
  if (!order) return null
  // 고객 개인 선결제(1320) — 이 주문의 선결제 줄이 누구 것인지. 칸이 있으면 항상 적는다(지점으로 되돌릴 때 null 로 덮어써야 한다)
  const { hasPrepayContact, contactPrepayBalance } = await import('./prepay-owner')
  const pc = await hasPrepayContact(admin)
  const ownerContact = pc ? ((order.prepay_contact_id as string | null) ?? null) : null
  const { data: items } = await admin.from('erp_order_items')
    .select('line_no, line_total, is_canceled, is_prepayment, memo').eq('order_id', orderId).order('line_no')
  const valid = order.canceled_at ? [] : (items ?? []).filter(it => it.is_prepayment && !it.is_canceled)
  // 선결제 줄의 메모를 원장에 함께 남긴다(2026-12-30 사용자 결정) — 무슨 돈인지 원장에서 보이게. 메모를 고치고 다시 저장하면 원장도 따라 바뀐다
  const noteOf = (it: { memo?: unknown }) => { const m = String(it.memo ?? '').trim().slice(0, 200); return m ? ` — ${m}` : '' }
  const base = { direction: 'customer', alias_id: order.customer_alias_id as string, entry_date: order.order_date as string, order_id: orderId, ...(pc ? { contact_id: ownerContact } : {}) }
  const wanted = [
    ...valid.filter(it => Number(it.line_total ?? 0) > 0).map((it, i) => ({
      ...base, entry_type: 'deposit', amount: Number(it.line_total), source_key: `${prefix}${i + 1}`,
      memo: `주문 ${order.order_no ?? ''} 자동 등록 (품명: 선결제${ownerContact ? ' · 고객 개인' : ''})${noteOf(it)}`,
    })),
    ...valid.filter(it => Number(it.line_total ?? 0) < 0).map((it, i) => ({
      ...base, entry_type: 'deduction', amount: -Number(it.line_total), source_key: `${prefix}u${i + 1}`,
      memo: `주문 ${order.order_no ?? ''} 자동 차감 (마이너스 선결제 품목)${noteOf(it)}`,
    })),
  ]
  if (wanted.length && !order.customer_alias_id) return '매출처 별칭이 없어 선결제 원장에 등록하지 못했습니다.'

  const { data: existing, error: exErr } = await admin.from('erp_prepayments')
    .select('id, source_key').like('source_key', `${prefix}%`)
  if (exErr) return `선결제 원장 조회 실패: ${exErr.message}`
  const keep = new Set(wanted.map(w => w.source_key))
  const stale = (existing ?? []).filter(e => !keep.has(e.source_key as string)).map(e => e.id as string)
  if (stale.length) {
    const { error } = await admin.from('erp_prepayments').delete().in('id', stale)
    if (error) return `선결제 원장 정리 실패: ${error.message}`
  }
  if (wanted.length) {
    const { error } = await admin.from('erp_prepayments').upsert(wanted, { onConflict: 'source_key' })
    if (error) return `선결제 원장 등록 실패: ${error.message}`
  }
  // 마이너스 품목으로 차감했는데 잔액이 모자라면 알린다 (저장은 그대로 — 순환 import 를 피하려고 필요할 때 불러온다)
  if (wanted.some(w => w.entry_type === 'deduction')) {
    const { prepayBalanceOf, vendorOfOrder } = await import('./prepay')
    const bal = ownerContact ? (await contactPrepayBalance(admin, ownerContact)) ?? { balance: 0 }
      : await prepayBalanceOf(admin, await vendorOfOrder(admin, order), (order.customer_alias_id as string | null) ?? null)
    if (bal.balance < 0) return `선결제 잔액이 ${(-bal.balance).toLocaleString('ko-KR')}원 모자랍니다 — 마이너스 선결제 품목 금액을 확인하세요(받은 선결제보다 많이 썼습니다).`
  }
  return null
}


// 주문 취소 (삭제 대체·재등록 공용) — 품목 전체 취소 + 주문 취소 표시, 미수 0
export async function cancelOrder(
  admin: SupabaseClient,
  orderId: string,
  editor: Editor,
  reason: string | null,
  reissuedTo?: string | null,
): Promise<string | null> {
  const { error: itemErr } = await admin.from('erp_order_items')
    .update({ is_canceled: true, line_outstanding: 0 })
    .eq('order_id', orderId).eq('is_canceled', false)
  if (itemErr) return `품목 취소 실패: ${itemErr.message}`

  const { error } = await admin.from('erp_orders').update({
    canceled_at: new Date().toISOString(),
    canceled_by: editor.employeeId,
    cancel_reason: reason,
    outstanding_amount: 0,
    ...(reissuedTo ? { reissued_to_order_id: reissuedTo } : {}),
  }).eq('id', orderId)
  if (error) {
    return /column|canceled/i.test(error.message)
      ? '511 마이그레이션(취소·재등록)이 아직 적용되지 않았습니다. SQL 편집기에서 실행해주세요.'
      : `주문 취소 실패: ${error.message}`
  }
  await writeEditLogs(admin, orderId, editor, [{
    field: reissuedTo ? '취소 (재등록)' : '취소',
    before: null,
    after: reason,
  }])
  await syncPrepayDeposits(admin, orderId)   // 취소 주문의 선결제 자동 입금 삭제
  return null
}

// 재등록 주문으로 수금·발주 승계 (원본 → 새 주문)
//  - 기수금액 승계 후 새 미수 재계산
//  - 발주서 order_id 이관, 내용이 같은 품목은 발주 링크 승계 (바뀐 품목은 미발주 표시)
export async function inheritToReissued(
  admin: SupabaseClient,
  origOrder: AnyRow,
  origItems: AnyRow[],
  newOrderId: string,
  newTotal: number,
): Promise<void> {
  const collected = Math.max(0, Number(origOrder.total_amount ?? 0) - Number(origOrder.outstanding_amount ?? 0))
  const outstanding = Math.max(0, newTotal - collected)
  await admin.from('erp_orders').update({
    outstanding_amount: outstanding,
    collect_status: outstanding === 0 ? 'collected' : collected > 0 ? 'in_progress' : 'outstanding',
    reissued_from_order_id: origOrder.id,
  }).eq('id', newOrderId)

  // 수금 매칭·계산서 연결 이관 — 남겨두면 결제가 취소 주문에 묶여 새 주문이 미수로 남는다
  await Promise.all([
    admin.from('erp_payment_matches').update({ order_id: newOrderId }).eq('order_id', origOrder.id as string),
    admin.from('erp_order_invoices').update({ order_id: newOrderId }).eq('order_id', origOrder.id as string),
    // 결제 기록(1300)의 주문별 금액도 새 주문으로 (미적용이면 오류만 나고 무시)
    admin.from('order_payment_record_orders').update({ order_id: newOrderId }).eq('order_id', origOrder.id as string),
    // 선결제 사용(514)의 원장 차감 행도 새 주문으로 — 자동 입금(source_key pre:direct:)은 syncPrepayDeposits가 별도 관리
    admin.from('erp_prepayments').update({ order_id: newOrderId })
      .eq('order_id', origOrder.id as string).eq('entry_type', 'deduction'),
    // 완료 회신 이력(515)도 새 주문으로 — 재발행해도 회신 상태가 이어진다 (515 미적용이면 오류만 나고 무시)
    admin.from('erp_order_replies').update({ order_id: newOrderId }).eq('order_id', origOrder.id as string),
    admin.from('erp_order_reply_reminders').update({ order_id: newOrderId }).eq('order_id', origOrder.id as string),
  ])

  // 배송명단(707 · 712) 이관 — 원래 주문에 붙은 명단 줄 · 직접 올린 명단 · 원본 파일 기록
  await moveRosterToOrder(admin, origOrder.id as string, newOrderId)

  // 발주서 이관
  const { data: pos } = await admin.from('erp_purchase_orders')
    .select('id').eq('order_id', origOrder.id as string)
  if (!pos?.length) return
  await admin.from('erp_purchase_orders')
    .update({ order_id: newOrderId }).eq('order_id', origOrder.id as string)

  // 품목 링크 승계 — 원본 품목 id → 내용 키 → 새 품목 행 매칭
  const { data: newItems } = await admin.from('erp_order_items')
    .select('*').eq('order_id', newOrderId).order('line_no')
  const byKey = new Map<string, AnyRow[]>()
  for (const it of (newItems ?? []) as AnyRow[]) {
    const k = itemKey(it)
    byKey.set(k, [...(byKey.get(k) ?? []), it])
  }
  const origById = new Map(origItems.map(it => [it.id as string, it]))
  const { data: poItems } = await admin.from('erp_purchase_order_items')
    .select('id, order_item_id').in('po_id', pos.map(p => p.id as string))
    .not('order_item_id', 'is', null)
  for (const pi of (poItems ?? []) as AnyRow[]) {
    const orig = origById.get(pi.order_item_id as string)
    if (!orig) continue
    const match = byKey.get(itemKey(orig))?.shift()
    if (match) {
      await admin.from('erp_purchase_order_items')
        .update({ order_item_id: match.id as string }).eq('id', pi.id as string)
    }
  }
}
