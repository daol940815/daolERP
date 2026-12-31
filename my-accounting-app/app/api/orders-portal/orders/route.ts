import { autoRelinkAfterEdit } from '@/lib/po-revise'
import { checkItemVendors } from '@/lib/purchase-vendor-check'
import { NextRequest, NextResponse } from 'next/server'
import { setOrderProject } from '@/lib/projects-server'
import { createAdminClient } from '@/lib/supabase-server'
import { resolveIndividualVendorForSave } from '@/lib/individual-customer'
import { mismatchBlockMessage, vendorGroupMismatch } from '@/lib/vendor-group-mismatch'
import { MISMATCH_SAVE_BLOCK } from '@/lib/vendor-mismatch-policy'
import { prepayReductionBlock } from '@/lib/prepay'
import { notifyOrderRequestDone } from '@/lib/order-request'
import { notifyOrderEntered } from '@/lib/order-reply'
import { isManagerLike } from '@/lib/permissions'
import { fillCustomerStaffIfEmpty, fillVendorStaffIfEmpty } from '@/lib/customer-staff'
import { getCurrentUser } from '@/lib/user-role'
import { existingCardId } from '@/lib/customer-cards'
import {
  validateOrderInput, buildOrderRows, insertOrderItems, ensureAlias, nextOrderNo,
  resolveDisplayNames, resolveVendorNames, loadOrderSnapshot, cancelOrder,
  canCancelReissue, inheritToReissued, writeEditLogs, hasShip, syncPrepayDeposits, lineTotal,
} from '@/lib/orders-portal'
import { recordWorkLog, orderContent } from '@/lib/work-log'
import { attachRosterToOrder } from '@/lib/delivery-roster-server'
import { recordConsultOrder, sendOrderPayRequest } from '@/lib/consult-groups-server'
import { fillContactPhonesIfEmpty } from '@/lib/contact-phone-sync'
import { stockPrecheck, syncOrderStock } from '@/lib/stock'

export const dynamic = 'force-dynamic'

// 직접 입력 주문 생성 (2단계)
// POST: OrderInput → source='direct' 주문 + 품목 저장, 주문번호 자동 발번
// 하류 호환: bank_name(주문처명)·manager_name(담당자 표기)·staff_name(입력자)·
//            channel(상담자) 텍스트를 마스터 FK와 병기한다.

export async function POST(req: NextRequest) {
  const me = await getCurrentUser()
  if (!me) return NextResponse.json({ error: '로그인이 필요합니다.' }, { status: 401 })
  const admin = createAdminClient()

  const rawBody = await req.json().catch(() => null)
  const parsed = validateOrderInput(rawBody)
  if ('error' in parsed) return NextResponse.json({ error: parsed.error }, { status: 400 })
  const input = parsed.input

  // 취소·재등록 (홈택스 방식): reissue_of가 오면 저장 성공 시 원본을 취소 처리하고
  // 상호 링크·수금·발주 상태를 승계한다. 먼저 원본·511 적용 여부를 확인해
  // 새 주문만 생기고 원본이 살아남는 반쪽 상태를 막는다.
  const reissueOf = ((rawBody ?? {}) as Record<string, unknown>).reissue_of as string | undefined
  let reissueSnap: Awaited<ReturnType<typeof loadOrderSnapshot>> = null
  if (reissueOf) {
    reissueSnap = await loadOrderSnapshot(admin, reissueOf)
    if (!reissueSnap) return NextResponse.json({ error: '재등록할 원본 주문을 찾을 수 없습니다.' }, { status: 400 })
    if (reissueSnap.order.source !== 'direct') {
      return NextResponse.json({ error: '업로드 주문은 취소·재등록할 수 없습니다. (원본 보존)' }, { status: 403 })
    }
    if (reissueSnap.order.canceled_at) {
      return NextResponse.json({ error: '이미 취소된 주문입니다. 재등록 주문에서 진행해주세요.' }, { status: 400 })
    }
    if (!canCancelReissue(reissueSnap.order, me)) {
      return NextResponse.json({ error: '본인이 입력한 주문만 취소·재등록할 수 있습니다. (관리자 제외)' }, { status: 403 })
    }
    // 재등록으로 선결제 금액이 줄거나 주문처가 바뀌어 원래 거래처 잔액이 마이너스가 되면 차단
    const newPrepay = input.items.filter(it => it.item_name === '선결제').reduce((s, it) => s + lineTotal(it), 0)
    const prepayBlock = await prepayReductionBlock(admin, reissueOf, newPrepay, input.vendor_id, input.prepay_owner === undefined ? undefined : (input.prepay_owner === 'contact' && newPrepay !== 0 ? input.contact_id ?? null : null))
    if (prepayBlock) return NextResponse.json({ error: prepayBlock }, { status: 409 })
    const probe = await admin.from('erp_orders').select('canceled_at').limit(1)
    if (probe.error) {
      return NextResponse.json({
        error: '511 마이그레이션(취소·재등록)이 아직 적용되지 않았습니다. SQL 편집기에서 실행해주세요.',
      }, { status: 400 })
    }
  }

  // 매입처 = 매입처 목록에 있는 곳만 (2026-12-28)
  const vendorProblem = await checkItemVendors(admin, input.items, { allowBlank: false })
  if (vendorProblem) return NextResponse.json({ error: vendorProblem }, { status: 400 })

  // 선매입 재고 (1400): 재고 출고가 남은 재고보다 많거나, 재발행으로 이미 출고된 입고분이 줄면 저장 전에 차단
  const stockBlock = await stockPrecheck(admin, input.items, reissueOf ? [reissueOf] : [])
  if (stockBlock) return NextResponse.json({ error: stockBlock }, { status: 409 })

  // 상담일지 전환: consultation_id가 오면 소유 확인 후 주문에 연결
  const consultationId = (((rawBody ?? {}) as Record<string, unknown>).consultation_id as string | undefined)
    ?? (reissueSnap?.order.consultation_id as string | undefined)   // 재등록 시 상담 연결 승계
  if (consultationId && !reissueOf) {
    // 전환 권한: 작성자 · 주문 진행 요청을 받은 직원(705) · 관리자급 (role 판정 금지 — 109)
    const withReq = await admin.from('erp_consultations')
      .select('*').eq('id', consultationId).maybeSingle()
    const consult = (withReq.error
      ? (await admin.from('erp_consultations').select('id, employee_id').eq('id', consultationId).maybeSingle()).data
      : withReq.data) as { id: string; employee_id: string | null; order_assignee_id?: string | null; status?: string; deleted_at?: string | null } | null
    if (!consult || consult.deleted_at) return NextResponse.json({ error: '연결할 상담일지를 찾을 수 없습니다.' }, { status: 400 })
    // 종결된 상담은 전환 불가 (2026-11-10 — 화면 버튼과 같은 조건을 서버에서도)
    if (consult.status === '종결') {
      return NextResponse.json({ error: '종결된 상담은 주문으로 전환할 수 없습니다. 상담일지에서 재개한 뒤 전환하세요.' }, { status: 409 })
    }
    const mine = !!me.employeeId && consult.employee_id === me.employeeId
    const assigned = !!me.employeeId && consult.order_assignee_id === me.employeeId
    if (!mine && !assigned && !isManagerLike(me)) {
      return NextResponse.json({ error: '본인 상담일지 또는 나에게 주문 진행이 요청된 상담만 주문으로 전환할 수 있습니다.' }, { status: 403 })
    }
  }

  // 개인 고객(115): 업체 '개인'의 입력 창구로 들어오면 고객(인물)의 전용 매출처로 바꾼다
  if (input.prepay_owner === 'contact' && !input.contact_id && input.items.some(it => it.item_name === '선결제')) return NextResponse.json({ error: '고객 개인 선결제로 받으려면 주문의 고객을 먼저 골라야 합니다.' }, { status: 400 })
  const ind = await resolveIndividualVendorForSave(admin, { vendorId: input.vendor_id, contactId: input.contact_id, eventDate: input.order_date })
  if (ind) { input.vendor_id = ind.vendorId; input.contact_id = ind.contactId }

  // 이름과 소속 업체가 어긋난 매출처로는 주문을 저장하지 않는다(2026-12-17 — 주문 표기가 다른 업체로 찍힌다)
  {
    const mm = await vendorGroupMismatch(admin, input.vendor_id)
    if (mm && MISMATCH_SAVE_BLOCK) return NextResponse.json({ error: mismatchBlockMessage(mm, '주문'), group_mismatch: mm }, { status: 409 })
  }

  const vendorNames = await resolveVendorNames(admin, input.vendor_id)
  if ('error' in vendorNames) return NextResponse.json({ error: vendorNames.error }, { status: 400 })

  const names = await resolveDisplayNames(admin, input)
  if (names.error) return NextResponse.json({ error: names.error }, { status: 400 })

  const aliasId = await ensureAlias(admin, 'customer', vendorNames.aliasName, input.vendor_id)
  if (input.card_id) input.card_id = await existingCardId(admin, input.card_id)   // 결제 카드(122) — 실제 카드만 연결
  const { orderFields, shipFields, itemRows, total } = buildOrderRows(input, {
    managerName: names.managerName,
    counselorName: names.counselorName,
  })
  // 품목 줄 번호 (712) — 화면이 보내지 않은 줄은 여기서 만든다(상담 명단 연결 · 발주서 배송명단이 이 번호를 쓴다)
  for (const r of itemRows) if (!r.line_key) r.line_key = crypto.randomUUID()
  const insertFields: Record<string, unknown> = { ...orderFields }

  // 주문번호 발번 — 동시 입력 충돌 시 재시도
  let orderId: string | null = null
  let orderNo = ''
  for (let attempt = 0; attempt < 5 && !orderId; attempt++) {
    orderNo = await nextOrderNo(admin, input.order_date)
    const { data, error } = await admin.from('erp_orders').insert({
      ...insertFields,
      ...(hasShip(shipFields) ? shipFields : {}),   // 513 미적용 DB에서도 배송지 없이 저장되도록
      order_no: orderNo,
      source: 'direct',
      bank_name: vendorNames.bankName,
      branch_name: vendorNames.branchName,
      customer_alias_id: aliasId,
      staff_name: me.employeeName,
      created_by_employee_id: me.employeeId,
      outstanding_amount: total,
      collect_status: 'outstanding',
      ...(consultationId ? { consultation_id: consultationId } : {}),
    }).select('id').single()
    if (!error) { orderId = data.id as string; break }
    // 712 미적용 — 보내는분 명의 칸 없이 다시 (상담 값은 발주서가 상담에서 읽는다)
    if (/sender_name/.test(error.message) && 'sender_name' in insertFields) { delete insertFields.sender_name; attempt--; continue }
    if (/ship_/.test(error.message)) {
      return NextResponse.json({ error: '513 마이그레이션(배송지)이 아직 적용되지 않았습니다. SQL 편집기에서 실행하거나, 배송지를 비우고 저장해주세요.' }, { status: 500 })
    }
    if (!/duplicate|unique/i.test(error.message)) {
      const missing = /column|vendor_id|contact_id|counselor|created_by/i.test(error.message)
      return NextResponse.json({
        error: missing
          ? '500 마이그레이션(주문시스템 2단계)이 아직 적용되지 않았습니다. SQL 편집기에서 실행해주세요.'
          : `주문 저장 실패: ${error.message}`,
      }, { status: 500 })
    }
  }
  if (!orderId) return NextResponse.json({ error: '주문번호 발번에 실패했습니다. 다시 시도해주세요.' }, { status: 500 })

  const itemErr = await insertOrderItems(admin, orderId, itemRows)
  if (itemErr) {
    await admin.from('erp_orders').delete().eq('id', orderId)   // 반쪽 저장 방지
    return NextResponse.json({ error: `품목 저장 실패: ${itemErr}` }, { status: 500 })
  }

  // 취소·재등록 마무리: 원본 취소 + 상호 링크 + 수금·발주 승계 + 변경 이력
  if (reissueOf && reissueSnap) {
    const editor = { employeeId: me.employeeId, employeeName: me.employeeName }
    const cancelErr = await cancelOrder(
      admin, reissueOf, editor, `재등록 → ${orderNo}`, orderId,
    )
    if (cancelErr) {
      // 원본 취소 실패 시 새 주문을 되돌려 이중 집계를 막는다
      await admin.from('erp_orders').delete().eq('id', orderId)
      return NextResponse.json({ error: cancelErr }, { status: 500 })
    }
    await inheritToReissued(admin, reissueSnap.order, reissueSnap.items, orderId, total)
    // 발주서 자동 재연결 (2026-12-24 교육 트랙 점검 5번) — 당일 수정과 같게: 내용 키가 달라 승계되지 못한 줄도
    //  발주서에 적힐 값(품번 · 품명 · 구분 · 수량 · 매입가 · 매입배송비 · 메모)이 그대로면 새 품목 줄로 옮긴다(판매가만 바꾼 경우 '주문 수정됨' 방지)
    await autoRelinkAfterEdit(admin, orderId, reissueSnap.items.map(it => String(it.id)), editor).catch(() => 0)
    await writeEditLogs(admin, orderId, editor, [{
      field: '재등록',
      before: (reissueSnap.order.order_no as string) ?? null,
      after: orderNo,
    }])
  }

  // 선매입 재고 (1400): 재발행이면 원본 입고분 · 출고 원가를 새 주문으로 옮기고(원본 취소 뒤), 새 출고 행을 선입선출 배정
  const stockWarn = await syncOrderStock(admin, orderId,
    reissueSnap ? (reissueSnap.items as Record<string, unknown>[]).filter(it => !it.is_canceled).map(it => it.id as string) : [])

  // 고객 다올 담당이 비어 있으면 이 주문의 상담자로 자동 저장 (112, 2026-11-05 — 빈 경우만)
  await fillCustomerStaffIfEmpty(admin, input.vendor_id, input.contact_id, input.counselor_employee_id)
  // 담당직원이 한 명도 없는 매출처면 이 주문의 다올담당을 지점 담당직원으로 (2026-12-31 — 빈 경우만)
  const vendorStaffFilled = await fillVendorStaffIfEmpty(admin, input.vendor_id, input.counselor_employee_id)
  // 담당자 연락처 → 인물 마스터 (116, 빈 칸만): 핸드폰 = phone, 유선 = contact
  const phoneFilled = await fillContactPhonesIfEmpty(admin, input.contact_id, { phone: input.phone, tel: input.contact })

  // 선결제 품목 → 선결제 원장 입금 자동 등록 (업로드와 같은 규칙, 2026-11-05)
  const prepayWarn = await syncPrepayDeposits(admin, orderId)

  // 상담일지 상태 갱신 — 주문 전환 완료 (재등록은 이미 전환 상태)
  //  보내는분 그룹(713): 그룹이 하나면 지금처럼 바로 '주문전환', 둘 이상이면 모든 그룹이 주문으로 가야 '주문전환'(그 전에는 부분 전환)
  let rosterAttached = 0
  let groupInfo: Awaited<ReturnType<typeof recordConsultOrder>> | null = null
  if (consultationId && !reissueOf) {
    const rawGroup = ((rawBody ?? {}) as Record<string, unknown>).consult_group
    groupInfo = await recordConsultOrder(admin, consultationId, orderId, typeof rawGroup === 'string' ? rawGroup : null)
      .catch(async () => { await admin.from('erp_consultations').update({ status: '주문전환' }).eq('id', consultationId); return null })
    // 개별 배송 명단(707) — 상담 명단 행 중 이 주문에 들어간 품목의 행을 주문에 연결 (분할 전환 대응)
    rosterAttached = (await attachRosterToOrder(admin, consultationId, orderId,
      itemRows.map(r => ({ line_key: r.line_key, product_id: r.product_id, item_name: r.item_name, parent_line_no: r.parent_line_no })))
      .catch(() => ({ attached: 0 }))).attached
  }
  // "주문 입력됨" PC 알림 (2026-11-06 A안): 요청자 + 상담자 − 입력자 — 회신 받는 사람과 같은 기준. 신규 저장만(재등록 제외).
  // 회신 대상이 아닌 주문(받는 사람 계정 없음 등)이면 예전처럼 상담 요청자에게만
  if (!reissueOf) {
    const who = { employeeId: me.employeeId, employeeName: me.employeeName }
    const sent = await notifyOrderEntered(admin, orderId, orderNo, who)
    if (!sent && consultationId) await notifyOrderRequestDone(admin, consultationId, orderId, orderNo, who)
  }

  // 업무일지 자동 기재 — 상담에서 전환된 주문은 '주문전환'으로 구분
  await recordWorkLog(admin, {
    employeeId: me.employeeId,
    // erp_work_logs.action CHECK(700 트랙) 범위 내에서 기재 — 재등록은 내용으로 구분
    action: reissueOf ? '주문작성' : consultationId ? '주문전환' : '주문작성',
    content: orderContent({
      customer: [vendorNames.bankName, vendorNames.branchName].filter(Boolean).join(' '),
      orderNo, itemCount: itemRows.length, total,
    }, reissueOf
      ? `주문 취소·재등록 (원본 ${reissueSnap?.order.order_no ?? ''})`
      : consultationId ? '상담을 주문서로 전환' : '주문서 작성'),
    workDate: input.order_date,
    refType: 'order',
    refId: orderId,
  })

  // 프로젝트 칸 (1600 2단계) — 고른 경우만. 실패해도 주문은 저장된 상태라 경고로 알린다
  let projectWarn: string | null = null
  const projectId = ((rawBody ?? {}) as Record<string, unknown>).project_id
  if (typeof projectId === 'string' && projectId) {
    const pr = await setOrderProject(admin, orderId, projectId, { employeeId: me.employeeId, employeeName: me.employeeName })
    if ('error' in pr) projectWarn = `프로젝트 연결 실패: ${pr.error} — 주문 상세의 프로젝트 칸에서 다시 지정해 주세요.`
  }

  // 결제 진행 요청 (713) — 주문서의 결제 진행 요청 상자. 주문은 이미 저장됐으므로 실패는 경고로만 알린다(재등록은 수금을 이어받으므로 제외)
  let payWarn: string | null = null
  let payRequestId: string | null = null
  const rawPay = ((rawBody ?? {}) as Record<string, unknown>).pay_request
  if (rawPay && !reissueOf) {
    const pr = await sendOrderPayRequest(admin, {
      orderId, raw: rawPay, cardId: (input.card_id as string | null) ?? null,
      me: { employeeId: me.employeeId, employeeName: me.employeeName },
      consultationId: consultationId ?? null, groupSender: groupInfo?.sender ?? null,
    }).catch(e => ({ sent: null, warning: `결제 진행 요청은 보내지 못했습니다: ${e instanceof Error ? e.message : '오류'} — 주문 상세에서 다시 보내 주세요.` }))
    payWarn = pr.warning
    payRequestId = pr.sent?.id ?? null
  }

  return NextResponse.json({
    id: orderId, order_no: orderNo, total_amount: total,
    warning: [prepayWarn, stockWarn, projectWarn, payWarn].filter(Boolean).join(' / ') || null,
    roster_attached: rosterAttached, phone_filled: phoneFilled, vendor_staff_filled: vendorStaffFilled,
    pay_request_id: payRequestId,
    consult_groups_left: groupInfo?.multi ? groupInfo.remaining : 0,   // 남은 보내는분 그룹 수 — 화면이 보내는분별 주문서 화면으로 돌아간다
    consult_multi: groupInfo?.multi === true,
  })
}
