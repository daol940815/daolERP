import { NextRequest, NextResponse } from 'next/server'
import { createAdminClient } from '@/lib/supabase-server'
import { getCurrentUser } from '@/lib/user-role'
import { loadRevisions, loadReviseWaits, loadUnsentRevisions } from '@/lib/po-revise'
import { loadPurchaseSection, nextPoNo, poLineValues, smtpReady, type OrderItemRow } from '@/lib/purchase-orders'
import { resolveMethod, isDone, isRequestMethod, poClassOf, REQUEST_PO_EMAIL, type EffectiveMethod, type MethodSource } from '@/lib/order-method'
import { loadMethodContext } from '@/lib/order-method-server'

export const dynamic = 'force-dynamic'

// 주문 상세의 발주 섹션 (3단계) — 매입처별 품목 묶음 조회 + 발주서 생성.
// 전 직원 사용 가능 (2026-08-13 사용자 결정: 매입가 전 직원 공개 — 발주도 직원 업무)

export async function GET(_req: NextRequest, { params }: { params: { id: string } }) {
  const me = await getCurrentUser()
  if (!me) return NextResponse.json({ error: '로그인이 필요합니다.' }, { status: 401 })
  const admin = createAdminClient()

  const section = await loadPurchaseSection(admin, params.id)
  if ('error' in section) return NextResponse.json({ error: section.error }, { status: 500 })
  const { order, items, pos, poItemMap, vendorInfo, deliveryNote } = section

  // 발주서별 품목 수·연결 끊김 수 — 발주서 내용은 스냅샷으로 보존되지만 재발주 검토가 필요하므로 경고 표시.
  // 끊김 = 링크 NULL(품목 행 삭제) 또는 링크가 취소된 품목 행을 가리킴. 주문 수정은 바뀐 품목을 지우지 않고
  // 취소 + 새 행으로 바꾸므로 뒤쪽이 실제로 생기는 경우다 (2026-11-19 — NULL만 세서 경고가 한 번도 뜨지 않았음)
  const canceledItemIds = new Set((items as OrderItemRow[]).filter(it => it.is_canceled).map(it => it.id))
  const poStats = new Map<string, { item_count: number; broken_count: number }>()
  if (pos.length) {
    // '수정 내용 반영'에서 짝 없음으로 표시한 줄(519 removed_at)은 세지 않는다 — 미적용 DB면 조건 없이 다시 조회
    const first = await admin.from('erp_purchase_order_items')
      .select('po_id, order_item_id').in('po_id', pos.map(p => p.id)).is('removed_at', null)
    let poItems = first.data
    if (first.error && /removed_at/i.test(first.error.message)) {
      poItems = (await admin.from('erp_purchase_order_items').select('po_id, order_item_id').in('po_id', pos.map(p => p.id))).data
    }
    for (const pi of poItems ?? []) {
      let s = poStats.get(pi.po_id as string)
      if (!s) { s = { item_count: 0, broken_count: 0 }; poStats.set(pi.po_id as string, s) }
      s.item_count += 1
      if (!pi.order_item_id || canceledItemIds.has(pi.order_item_id as string)) s.broken_count += 1
    }
  }
  const poNoById = new Map(pos.map(p => [p.id, p.po_no]))
  const revisions = await loadRevisions(admin, pos.map(p => p.id))   // 발주서 수정 반영 이력 (519)
  // 수정본 발송 전(반영 뒤 아직 안 보냄) · 수정 반영 대기 줄 (2026-12-10)
  const [unsentRev, reviseWaits] = await Promise.all([
    loadUnsentRevisions(admin, pos.map(p => p.id)),
    // 바뀐 줄이 있는 발주서, 또는 품목만 추가된 발주서(유효 발주서가 있고 발주서에 안 담긴 품목이 있음 — 2026-12-24)가 있을 때만 계산
    pos.some(p => p.status === 'active' && (poStats.get(p.id)?.broken_count ?? 0) > 0)
      || (pos.some(p => p.status === 'active') && (items as OrderItemRow[]).some(it => !it.is_canceled && !poItemMap.has(it.id)))
      ? loadReviseWaits(admin, params.id) : Promise.resolve(new Map()),
  ])
  const effSent = (id: string) => !!pos.find(p => p.id === id)?.sent_at && !unsentRev.has(id)
  const waitPo = new Map<string, { po_id: string; po_no: string }>()
  for (const [poId, w] of Array.from(reviseWaits.entries())) for (const x of w.waits) waitPo.set(x.id, { po_id: poId, po_no: w.po_no })

  // 주문 방법 (1000, 2026-12-02 — lib/order-method.ts): 발주서 · 비용 품목은 아래 매입처 묶음(발주서 만들기),
  // 온라인 구매 · 발주서 없이 주문 · 발주 없음은 따로 — 완료 체크 · 자동 완료. '이 줄만' 지정도 여기서 읽는다
  type ItemX = OrderItemRow & {
    product_id?: string | null; is_vip?: boolean | null; order_method?: string | null; order_method_reason?: string | null
    order_method_by?: string | null; order_method_at?: string | null; bought_at?: string | null; bought_by?: string | null; bought_memo?: string | null
  }
  const live = (items as ItemX[]).filter(it => !it.is_canceled)
  const ctx = await loadMethodContext(admin, live)
  const methodOf = new Map<string, { method: EffectiveMethod; source: MethodSource }>()
  for (const it of live) methodOf.set(it.id, resolveMethod(it, ctx))
  // 체크 · 지정한 사람 이름
  const empIds = Array.from(new Set(live.flatMap(it => [it.order_method_by, it.bought_by]).filter(Boolean))) as string[]
  const empName = new Map<string, string>()
  if (empIds.length) {
    const { data: emps } = await admin.from('employees').select('id, name').in('id', empIds)
    for (const e of emps ?? []) empName.set(e.id as string, e.name as string)
  }
  const methodInfo = (it: ItemX) => {
    const m = methodOf.get(it.id)!
    return {
      method: m.method, method_source: m.source,
      row_method: it.order_method ?? null, row_reason: it.order_method_reason ?? null,
      row_by: it.order_method_by ? empName.get(it.order_method_by) ?? null : null, row_at: it.order_method_at ?? null,
      bought_at: it.bought_at ?? null, bought_memo: it.bought_memo ?? null,
      bought_by: it.bought_by ? empName.get(it.bought_by) ?? null : null,
    }
  }
  // 직접 구매 · 주문할 품목과 발주 · 구매가 없는 줄
  const others = live
    // 온라인 구매 · 발주서 없이 주문도 발주서(구매 요청 — 자사 메일 발송)로 끝나므로 아래 묶음으로 (2026-12-03 실무자 회의 결정).
    // 여기는 발주 없음 줄과, 이전에 '완료' 체크로 끝낸 구매 요청 줄(1001 · 1002 정리분)만
    .filter(it => { const m = methodOf.get(it.id)!.method; return m === 'none' || (isRequestMethod(m) && !!it.bought_at) })
    .map(it => {
      const poId = poItemMap.get(it.id) ?? null
      const info = methodInfo(it)
      return {
        id: it.id, line_no: it.line_no, item_code: it.item_code, item_name: it.item_name, order_kind: it.order_kind,
        purchase_vendor_name: it.purchase_vendor_name, quantity: it.quantity, ...info,
        po_no: poId ? poNoById.get(poId) ?? null : null,
        done: isDone(info.method, { inPo: !!poId, poSent: !!poId && effSent(poId), boughtAt: info.bought_at }),
      }
    })

  // 부자재(부가상품) — 품목 관리 '부가상품(옵션)' 체크 또는 본 상품 아래 └ 줄(parent_line_no). 발주서 품목 표엔 들어가고 배송명단에서만 빠진다 (lib/po-assemble.ts와 같은 기준)
  const addonPids = new Set<string>()
  const pidList = Array.from(new Set(live.map(it => it.product_id).filter(Boolean))) as string[]
  for (let i = 0; i < pidList.length; i += 150) {
    const { data } = await admin.from('erp_products').select('id, is_addon').in('id', pidList.slice(i, i + 150))
    for (const p of (data ?? []) as { id: string; is_addon?: boolean }[]) if (p.is_addon) addonPids.add(p.id)
  }
  const isAddonItem = (it: ItemX) => !!it.parent_line_no || (!!it.product_id && addonPids.has(it.product_id))

  // 매입처별 품목 묶음 (취소 품목 제외) — 발주서 1장 = 주문 1건 × 매입처 1곳
  const groupMap = new Map<string, {
    key: string; alias_id: string | null; vendor_name: string
    vendor_id: string | null; email: string | null; payment_term: string | null
    uses_custom_po: boolean; po_use_sale_price: boolean
    request?: boolean   // 온라인 구매 · 발주서 없이 주문 품목만 — 발주서 = 구매 요청(자사 메일 발송, 2026-12-03)
    items: (OrderItemRow & { po_id: string | null; po_no: string | null; is_fee: boolean } & Record<string, unknown>)[]
  }>()
  for (const it of live) {
    const em = methodOf.get(it.id)!.method
    if (em !== 'po' && em !== 'fee' && !(isRequestMethod(em) && !it.bought_at)) continue   // 위 others로
    // 같은 매입처라도 발주서 줄과 구매 요청 줄은 묶음을 나눈다 — 섞이면 구매 요청 줄이 매입처 발주서에 실려 나감 (2026-12-07 사용자 승인)
    const key = (it.purchase_alias_id ?? `name:${it.purchase_vendor_name ?? '미지정'}`) + (isRequestMethod(em) ? ':req' : '')
    let g = groupMap.get(key)
    if (!g) {
      const info = it.purchase_alias_id ? vendorInfo.get(it.purchase_alias_id) : undefined
      g = {
        key,
        alias_id: it.purchase_alias_id,
        vendor_name: it.purchase_vendor_name ?? '매입처 미지정',
        vendor_id: info?.vendor_id ?? null,
        email: info?.email ?? null,
        payment_term: info?.payment_term ?? null,
        uses_custom_po: info?.uses_custom_po ?? false,
        po_use_sale_price: info?.po_use_sale_price ?? false,   // 요아럽 — 발주서 금액을 판매가로
        items: [],
      }
      groupMap.set(key, g)
    }
    const poId = poItemMap.get(it.id) ?? null
    // 발주서에 찍힐 단가 · 금액(판매가 발주 매입처는 판매가 기준) — 화면 표 · 합계가 발주서와 같은 값을 보이게 (2026-12-07)
    const pv = poLineValues(it, g.po_use_sale_price)
    g.items.push({
      ...it, po_id: poId, revise_po_id: waitPo.get(it.id)?.po_id ?? null, revise_po_no: waitPo.get(it.id)?.po_no ?? null, po_no: poId ? poNoById.get(poId) ?? null : null, is_fee: em === 'fee', ...methodInfo(it),
      po_price: pv.purchase_price, po_total: pv.purchase_total, is_addon: isAddonItem(it),
    })
  }

  // 구매 요청 묶음 · 발주서 (2026-12-03 실무자 회의) — 담긴 품목이 모두 온라인 구매 · 발주서 없이 주문이면 매입처 대신 자사 메일로 발송
  const isReq = (id: string) => { const m = methodOf.get(id)?.method; return !!m && isRequestMethod(m) }
  for (const g of Array.from(groupMap.values())) {
    g.request = g.items.length > 0 && g.items.every(it => isReq(it.id))
    if (g.request) g.email = REQUEST_PO_EMAIL   // 받는 메일 = 자사 메일
  }
  const poOnline = new Map<string, boolean>()
  for (const p of pos) {
    const its = live.filter(it => poItemMap.get(it.id) === p.id)
    poOnline.set(p.id, its.length > 0 && its.every(it => isReq(it.id)))
  }

  // 선입금 후출고 발주서 (610) — 칸이 없는 환경이면 오류를 삼키고 표시 없음
  const advRes = await admin.from('erp_purchase_orders').select('id').eq('order_id', params.id).eq('advance_payment', true)
  const advancePo = new Set(advRes.error ? [] : (advRes.data ?? []).map(r => r.id as string))

  return NextResponse.json({
    order,
    groups: Array.from(groupMap.values()),
    others,
    pos: pos.map(p => {
      const info = p.purchase_alias_id ? vendorInfo.get(p.purchase_alias_id as string) : undefined
      return {
        ...p,
        sender_name: (p.sender as unknown as { name: string } | null)?.name ?? null,
        sender: undefined,
        item_count: poStats.get(p.id)?.item_count ?? 0,
        broken_count: p.status === 'active' ? poStats.get(p.id)?.broken_count ?? 0 : 0,
        revisions: revisions.get(p.id) ?? [],
        uses_custom_po: info?.uses_custom_po ?? false,
        po_use_sale_price: info?.po_use_sale_price ?? false,
        is_request: poOnline.get(p.id) ?? false,   // 구매 요청 — 자사 메일로 발송
        revision_unsent: unsentRev.has(p.id),       // 수정 반영 뒤 아직 안 보냄 → 발주 상태 '발송 전' (2026-12-10)
        revise_wait: reviseWaits.get(p.id)?.waits ?? [],
        advance_payment: advancePo.has(p.id),       // 선입금 후출고 발주 (610)
      }
    }),
    delivery_note: deliveryNote,
    smtp_ready: smtpReady(),
  })
}

// POST { item_ids: string[], email_to?, delivery_note? } — 발주서 생성 (같은 매입처 품목만)
export async function POST(req: NextRequest, { params }: { params: { id: string } }) {
  const me = await getCurrentUser()
  if (!me) return NextResponse.json({ error: '로그인이 필요합니다.' }, { status: 401 })
  const admin = createAdminClient()

  const body = await req.json().catch(() => null) as {
    item_ids?: string[]; email_to?: string | null; delivery_note?: string | null; confirm_separate?: boolean
    advance_payment?: boolean   // 선입금 후출고 발주 (610, 2026-12-15)
  } | null
  const itemIds = Array.from(new Set(body?.item_ids ?? []))
  if (!itemIds.length) return NextResponse.json({ error: '발주할 품목을 선택해주세요.' }, { status: 400 })

  const section = await loadPurchaseSection(admin, params.id)
  if ('error' in section) return NextResponse.json({ error: section.error }, { status: 500 })
  const { order, items, poItemMap, vendorInfo, deliveryNote } = section
  if (order.source !== 'direct') {
    return NextResponse.json({ error: '업로드 주문은 발주 대상이 아닙니다. (기존 ERP에서 처리된 건)' }, { status: 400 })
  }

  const itemById = new Map((items as OrderItemRow[]).map(it => [it.id, it]))
  const picked: OrderItemRow[] = []
  for (const id of itemIds) {
    const it = itemById.get(id)
    if (!it) return NextResponse.json({ error: '주문에 없는 품목이 포함되어 있습니다.' }, { status: 400 })
    if (it.is_canceled) return NextResponse.json({ error: `취소된 품목은 발주할 수 없습니다: ${it.item_name ?? it.line_no}` }, { status: 400 })
    if (poItemMap.has(id)) return NextResponse.json({ error: `이미 발주된 품목입니다: ${it.item_name ?? it.line_no}` }, { status: 409 })
    picked.push(it)
  }
  const keys = new Set(picked.map(it => it.purchase_alias_id ?? `name:${it.purchase_vendor_name ?? '미지정'}`))
  if (keys.size > 1) {
    return NextResponse.json({ error: '발주서 1장에는 같은 매입처의 품목만 담을 수 있습니다.' }, { status: 400 })
  }
  // 주문 방법 검사 (2026-12-07) — 발주 없음 줄은 담지 않고, 매입처 발주서와 구매 요청(자사 메일)은 한 장에 섞지 않는다
  const mctx = await loadMethodContext(admin, picked)
  const classes = new Set<string>()
  for (const it of picked) {
    const cls = poClassOf(resolveMethod(it, mctx).method)
    if (!cls) return NextResponse.json({ error: `발주 없음으로 처리되는 줄은 발주서에 담을 수 없습니다: ${it.item_name ?? it.line_no}` }, { status: 400 })
    classes.add(cls)
  }
  if (classes.size > 1) {
    return NextResponse.json({ error: "발주서로 보낼 줄과 구매 요청 줄(온라인 구매 · 발주서 없이 주문)은 한 발주서에 담을 수 없습니다 — 묶음별로 따로 만들어 주세요." }, { status: 400 })
  }
  const isReqPo = classes.has('req')
  // 수정 반영 대기 줄로 새 발주서를 만들려면 확인 한 번 (2026-12-10 — 기존 발주서에 반영할 줄을 중복 발주하지 않게)
  if (!(body as { confirm_separate?: boolean } | null)?.confirm_separate) {
    const waits = await loadReviseWaits(admin, params.id)
    for (const w of Array.from(waits.values())) {
      const hit = picked.find(it => w.waits.some(x => x.id === it.id))
      if (hit) return NextResponse.json({ need_confirm: true, error: `${hit.item_name ?? '이 품목'}은(는) 기존 발주서 ${w.po_no}의 수정 반영 대상입니다. 그래도 별도 발주서로 만들까요?` }, { status: 409 })
    }
  }

  const first = picked[0]
  const info = first.purchase_alias_id ? vendorInfo.get(first.purchase_alias_id) : undefined
  // 판매가 발주 매입처(요아럽): 발주서 금액을 판매가로 스냅샷 — 규칙은 lib/purchase-orders.ts poLineValues
  const useSale = info?.po_use_sale_price ?? false
  const totalAmount = picked.reduce(
    (s, it) => s + Number(poLineValues(it, useSale).purchase_total ?? 0), 0)

  // 발번 → 생성 (동시 생성으로 번호가 겹치면 1회 재시도)
  let poId: string | null = null
  let poNo = ''
  // 선입금 후출고 (610) — 칸이 없는 환경(610 미적용)이면 빼고 다시 저장해 발주는 막지 않는다
  let withAdvance = body?.advance_payment === true
  for (let attempt = 0; attempt < 3; attempt++) {
    poNo = await nextPoNo(admin)
    const { data: created, error } = await admin.from('erp_purchase_orders').insert({
      ...(withAdvance ? { advance_payment: true } : {}),
      po_no: poNo,
      order_id: params.id,
      purchase_alias_id: first.purchase_alias_id,
      vendor_id: info?.vendor_id ?? null,
      vendor_name: first.purchase_vendor_name ?? '매입처 미지정',
      total_amount: totalAmount,
      delivery_note: body?.delivery_note?.trim() || deliveryNote,
      email_to: body?.email_to?.trim() || (isReqPo ? REQUEST_PO_EMAIL : info?.email) || null,   // 구매 요청은 자사 메일
      created_by: me.employeeId ?? null,
    }).select('id').single()
    if (!error) { poId = created.id as string; break }
    if (withAdvance && /advance_payment/.test(error.message)) { withAdvance = false; continue }
    if (attempt === 2 || !/duplicate|unique/i.test(error.message)) {
      return NextResponse.json({ error: `발주서 생성 실패: ${error.message}` }, { status: 500 })
    }
  }

  const rows = picked
    .sort((a, b) => a.line_no - b.line_no)
    .map((it, i) => ({ po_id: poId, line_no: i + 1, order_item_id: it.id, ...poLineValues(it, useSale) }))
  const { error: itemErr } = await admin.from('erp_purchase_order_items').insert(rows)
  if (itemErr) {
    await admin.from('erp_purchase_orders').delete().eq('id', poId!)
    return NextResponse.json({ error: `발주 품목 저장 실패: ${itemErr.message}` }, { status: 500 })
  }

  return NextResponse.json({ ok: true, po_id: poId, po_no: poNo,
    advance_saved: withAdvance, advance_missing: body?.advance_payment === true && !withAdvance })
}
