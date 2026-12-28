import { checkItemVendors } from '@/lib/purchase-vendor-check'
import { NextRequest, NextResponse } from 'next/server'
import { createAdminClient } from '@/lib/supabase-server'
import { getCurrentUser } from '@/lib/user-role'
import { can } from '@/lib/permissions'
import { fetchAllRows } from '@/lib/fetch-all-rows'
import { ensureAlias } from '@/lib/orders-portal'
import { toPurchasePrice } from '@/lib/purchase-price'
import { normalizeItemCode } from '@/lib/product-list-params'
import { isOrderMethod } from '@/lib/order-method'
import { attachProductMethods } from '@/lib/order-method-server'

export const dynamic = 'force-dynamic'

// 품목 마스터
// GET  → 전체 목록 (주문 입력 자동완성 겸용 — 클라이언트에서 필터)
// POST body.action:
//   create     { item_code?, item_name, purchase_vendor_name?, sale_price, purchase_price, memo? }
//   update     { id, ...fields }
//   deactivate / reactivate { id }
// 조회는 전 직원, 변경은 영업·주문 그룹 수정 권한(can(me, 'orders', 'edit')).
// GET 응답의 can_edit은 화면 버튼 노출용(추가 필드 — 주문 입력·상담일지는 products만 읽음).

const MIGRATION_HINT = '500 마이그레이션(품목 마스터)이 아직 적용되지 않았습니다. SQL 편집기에서 실행해주세요.'

export async function GET() {
  const me = await getCurrentUser()
  if (!me) return NextResponse.json({ error: '로그인이 필요합니다.' }, { status: 401 })
  const admin = createAdminClient()
  const BASE_COLS = 'id, item_code, item_name, option_name, purchase_vendor_name, purchase_alias_id, category, sale_price, individual_sale_price, purchase_price, carton_unit, carton_shipping_fee, loose_shipping_fee, is_addon, is_active, memo, updated_at'
  const load = (extra: string[]) => fetchAllRows<Record<string, unknown>>((from, to) =>
    admin.from('erp_products')
      .select([BASE_COLS, ...extra].join(', '))
      .order('item_name').range(from, to) as unknown as PromiseLike<{ data: Record<string, unknown>[] | null; error: { message: string } | null }>,
  )
  // is_soldout(509)·is_shipping(703)·status_note(512)는 미적용 환경이면 컬럼 없이 재조회
  // order_method(1000 주문 방법) 포함 — 미적용이면 빼고 다시
  let result = await load(['is_soldout', 'is_shipping', 'status_note', 'order_method'])
  if ('error' in result && /order_method/i.test(result.error)) result = await load(['is_soldout', 'is_shipping', 'status_note'])
  if ('error' in result && /status_note/i.test(result.error)) result = await load(['is_soldout', 'is_shipping'])
  if ('error' in result && /is_shipping/i.test(result.error)) result = await load(['is_soldout'])
  if ('error' in result && /is_soldout/i.test(result.error)) result = await load([])
  if ('error' in result) {
    const missing = /relation|erp_products|does not exist/i.test(result.error)
    return NextResponse.json({ error: missing ? MIGRATION_HINT : result.error }, { status: 500 })
  }
  const methods = attachProductMethods(admin, result.data)   // 매입처 기본값까지 따른 주문 방법 (1005)
  // 판매가 발주 매입처(요아럽 등, 509 po_use_sale_price)의 매입처 이름 — 상담일지 · 주문서가 비용 품목 줄 판매가 0원 안내에 쓴다 (2026-12-23)
  // 읽기 실패(미적용 환경 등)면 빈 목록 — 안내만 안 뜬다
  const salePoVendors: string[] = []
  const { data: sv } = await admin.from('vendors').select('id').eq('po_use_sale_price', true)
  const svIds = ((sv ?? []) as { id: string }[]).map(v => v.id)
  if (svIds.length) {
    const { data: al } = await admin.from('erp_vendor_aliases').select('erp_name')
      .eq('alias_type', 'purchase').in('vendor_id', svIds)
    for (const a of (al ?? []) as { erp_name: string | null }[]) if (a.erp_name) salePoVendors.push(a.erp_name)
  }
  await methods
  return NextResponse.json({ products: result.data, sale_po_vendors: salePoVendors, can_edit: can(me, 'orders', 'edit') })
}

export async function POST(req: NextRequest) {
  const me = await getCurrentUser()
  if (!me) return NextResponse.json({ error: '로그인이 필요합니다.' }, { status: 401 })
  // 109 권한: 영업·주문 그룹 '수정'이면 품목 등록·수정 가능 (옛 role 판정 제거, 2026-11-02 — 김주연 대리 차단 원인)
  if (!can(me, 'orders', 'edit')) {
    return NextResponse.json({ error: '품목 등록·수정은 영업·주문 수정 권한이 필요합니다.' }, { status: 403 })
  }
  const admin = createAdminClient()
  const body = await req.json().catch(() => ({})) as Record<string, unknown>
  const action = body.action as string

  const toInt = (v: unknown) => {
    const n = Number(v)
    return Number.isFinite(n) ? Math.round(n) : 0
  }

  if (action === 'create' || action === 'update') {
    const itemName = String(body.item_name ?? '').trim()
    if (action === 'create' && !itemName) {
      return NextResponse.json({ error: '품명이 필요합니다.' }, { status: 400 })
    }
    // 매입처 = 매입처 목록에 있는 곳만, 비용 품목 · '발주 없음' 품목만 빈칸 허용 (2026-12-28)
    const vendorItem = {
      item_name: itemName || '품목', purchase_vendor_name: String(body.purchase_vendor_name ?? '').trim() || null,
      is_shipping: body.is_shipping === true || body.order_method === 'none',
    }
    const vendorProblem = await checkItemVendors(admin, [vendorItem], { allowBlank: false })
    if (vendorProblem) return NextResponse.json({ error: vendorProblem }, { status: 400 })
    const purchaseName = vendorItem.purchase_vendor_name
    const fields: Record<string, unknown> = {
      item_code: normalizeItemCode(body.item_code),   // 빈칸 · '-' = 품번 없음 (2026-11-20)
      item_name: itemName,
      purchase_vendor_name: purchaseName,
      purchase_alias_id: purchaseName ? await ensureAlias(admin, 'purchase', purchaseName) : null,
      sale_price: toInt(body.sale_price),
      individual_sale_price: toInt(body.individual_sale_price),
      purchase_price: toPurchasePrice(body.purchase_price),   // 소수 둘째 자리까지 (518)
      carton_unit: toInt(body.carton_unit) > 0 ? toInt(body.carton_unit) : null,
      carton_shipping_fee: toInt(body.carton_shipping_fee),
      loose_shipping_fee: toInt(body.loose_shipping_fee),
      is_addon: body.is_addon === true,
      // 배송비 품목 (703) — 미적용 환경 호환: 켤 때만 전송
      ...(body.is_shipping !== undefined ? { is_shipping: body.is_shipping === true } : {}),
      // 주문 방법 (1000) — 보낸 경우만(미적용 환경 · 원가표 업로드와 무관)
      // null · 빈칸 = '매입처 기본값' (1005)
      ...(isOrderMethod(body.order_method) ? { order_method: body.order_method }
        : body.order_method === null || body.order_method === '' ? { order_method: null } : {}),
      category: String(body.category ?? '').trim() || null,
      option_name: String(body.option_name ?? '').trim() || null,
      memo: String(body.memo ?? '').trim() || null,
    }

    const saveError = (message: string) => {
      if (/duplicate|unique/i.test(message)) return `이미 등록된 품번입니다: ${fields.item_code}`
      if (/is_shipping/i.test(message)) return '703 마이그레이션(배송비 품목)이 아직 적용되지 않았습니다. SQL 편집기에서 실행해주세요.'
      if (/order_method/i.test(message)) return '1000 마이그레이션(주문 방법)이 아직 적용되지 않았습니다. SQL 편집기에서 실행해주세요.'
      return message
    }
    if (action === 'create') {
      // 만든 품목을 돌려준다(2026-11-19) — 상담일지 · 주문서의 '품목 등록'이 그 행을 새 품목에 바로 연결
      let { data: created, error } = await admin.from('erp_products').insert(fields).select('*').single()
      // 1005 · 1000 미적용 DB: '매입처 기본값'이면 주문 방법 칸 없이 다시(칸 기본값 = 발주서) — 다른 값이면 아래에서 1000 안내
      if (error && /order_method/i.test(error.message) && fields.order_method === null) {
        delete fields.order_method
        ;({ data: created, error } = await admin.from('erp_products').insert(fields).select('*').single())
      }
      if (error) return NextResponse.json({ error: saveError(error.message) }, { status: 400 })
      return NextResponse.json({ ok: true, product: created })
    }
    if (!body.id) return NextResponse.json({ error: 'id가 필요합니다.' }, { status: 400 })
    if (!itemName) delete fields.item_name
    let { error } = await admin.from('erp_products').update(fields).eq('id', body.id)
    // 1005 적용 전(NULL 불가)이면 'po'(그때의 '정하지 않음')로, 1000도 없으면 칸을 빼고 다시
    if (error && /order_method/i.test(error.message) && fields.order_method === null) {
      fields.order_method = 'po'
      ;({ error } = await admin.from('erp_products').update(fields).eq('id', body.id))
    }
    if (error && /order_method/i.test(error.message) && fields.order_method === 'po') {
      delete fields.order_method
      ;({ error } = await admin.from('erp_products').update(fields).eq('id', body.id))
    }
    if (error) return NextResponse.json({ error: saveError(error.message) }, { status: 400 })
    return NextResponse.json({ ok: true })
  }

  if (action === 'deactivate' || action === 'reactivate') {
    if (!body.id) return NextResponse.json({ error: 'id가 필요합니다.' }, { status: 400 })
    const { error } = await admin.from('erp_products')
      .update({ is_active: action === 'reactivate' }).eq('id', body.id)
    if (error) return NextResponse.json({ error: error.message }, { status: 500 })
    return NextResponse.json({ ok: true })
  }

  // 품절 처리 (실무자 요청 2026-08-19 — 수동 관리, 상담·주문 입력 검색에 표시)
  if (action === 'soldout' || action === 'restock') {
    if (!body.id) return NextResponse.json({ error: 'id가 필요합니다.' }, { status: 400 })
    const { error } = await admin.from('erp_products')
      .update({ is_soldout: action === 'soldout' }).eq('id', body.id)
    if (error) {
      const missing = /is_soldout|column/i.test(error.message)
      return NextResponse.json({
        error: missing ? '509 마이그레이션(품절 관리)이 아직 적용되지 않았습니다.' : error.message,
      }, { status: 500 })
    }
    return NextResponse.json({ ok: true })
  }

  return NextResponse.json({ error: '알 수 없는 요청입니다.' }, { status: 400 })
}
