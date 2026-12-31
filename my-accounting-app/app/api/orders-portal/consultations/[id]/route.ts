import { loadOldLabels } from '@/lib/vendor-merge-relabel'
import { checkItemVendors } from '@/lib/purchase-vendor-check'
import { NextRequest, NextResponse } from 'next/server'
import { createAdminClient } from '@/lib/supabase-server'
import { applyIndividualToConsultFields } from '@/lib/individual-customer'
import { mismatchBlockMessage, vendorGroupMismatch } from '@/lib/vendor-group-mismatch'
import { MISMATCH_SAVE_BLOCK } from '@/lib/vendor-mismatch-policy'
import { getCurrentUser, type CurrentUser } from '@/lib/user-role'
import { isManagerLike } from '@/lib/permissions'
import { decryptPayment, encryptPayment, encryptionReady, maskPayment } from '@/lib/payment-crypto'
import { existingCardId } from '@/lib/customer-cards'
import { parseConsultBody, consultItemRows, insertConsultItems, compatConsultFields, CONSULT_509_HINT, CONSULT_706_HINT } from '@/lib/consultations'
import { customerStaffOf, fillVendorStaffIfEmpty } from '@/lib/customer-staff'
import { fillContactPhonesIfEmpty } from '@/lib/contact-phone-sync'
import { recordWorkLog, consultContent } from '@/lib/work-log'
import { isOrderAssignee, parseOrderRequest, saveOrderRequest, transferOrderRequest, loadRequestHistory, endRequestOnConsultEnd } from '@/lib/order-request'
import { resolveContact } from '@/lib/contact-resolve'
import { consultMasterLinked, PARTTIME_UNLINKED_SAVE_MSG } from '@/lib/consult-parttime'
import { loadConsultStatusMap } from '@/lib/consult-status'
import { loadConsultReqMap, CONSULT_REQ_LABEL } from '@/lib/order-reply'
import { REASON_MAX } from '@/lib/cancel-reasons'
import { CONSULT_713_HINT, is713Missing, senderLabel } from '@/lib/consult-groups'
import { buildPayGroupsForSave, consultLines, loadConsultGroupState } from '@/lib/consult-groups-server'

export const dynamic = 'force-dynamic'

// 상담일지 상세·수정·상태 변경
// GET  — 상세 (결제정보는 마스킹, ?reveal=1이면 전체 표시 — 본인/manager/admin)
// PATCH — 본문·품목 수정 (본인, 주문전환 · 종결 상태는 잠금) / { action: 'close', reason }|{ action: 'reopen' } 상태 변경
// DELETE ?reason= — 본인, 진행중 상태만. 숨김 삭제(709): 행은 남기고 deleted_* 기록
//  (2026-11-10 사용자 결정: 종결 · 삭제 사유 필수, 종결 상담 수정 잠금, 삭제는 숨김)

type Row = Record<string, unknown>

// 타인 상담 열람은 관리자급(isManagerLike — 승인권·마스터 포함, 109) 판정. role 직접 판정 금지.
const canAccess = (c: Row, me: CurrentUser) =>
  isManagerLike(me) || (!!me.employeeId && c.employee_id === me.employeeId)
// 열람 = 위 + 주문 진행 요청을 받은 직원 (705, 2026-11-05 — 요청받은 직원은 열람 · 전환만, 수정 불가)
const canView = (c: Row, me: CurrentUser) => canAccess(c, me) || isOrderAssignee(c, me.employeeId)

// 마스터 연결 완료 = 지점·담당자 모두 연결 (주문 전환 가능 조건과 동일)
const masterLinked = (c: Row) => !!c.vendor_id && !!c.contact_id

// 아르바이트는 마스터 미연결 상담 접근 불가 ((b) 정책, 2026-09-29 사용자 확정)
const parttimeBlocked = (c: Row, me: CurrentUser) =>
  me.employmentType === 'parttime' && !masterLinked(c)
const PARTTIME_MSG = '아르바이트 계정은 마스터 미연결 상담을 열 수 없습니다. 담당 직원에게 요청해주세요.'
const CONSULT_709_HINT = '709 마이그레이션(상담 종결 · 삭제 기록)이 아직 적용되지 않았습니다. SQL 편집기에서 실행해주세요.'
const is709Missing = (m: string) => /closed_at|closed_by|close_reason|deleted_at|deleted_by|delete_reason/i.test(m)
const DELETED_MSG = '삭제된 상담일지입니다.'
const where = (c: Row) => [c.bank_name, c.branch_name, c.manager_name].filter(Boolean).join(' ')

async function loadConsult(id: string) {
  const admin = createAdminClient()
  const { data: consult, error } = await admin.from('erp_consultations').select('*').eq('id', id).maybeSingle()
  if (error || !consult) return null
  const { data: items } = await admin.from('erp_consultation_items')
    .select('*').eq('consultation_id', id).order('line_no')
  return { consult, items: items ?? [] }
}

export async function GET(req: NextRequest, { params }: { params: { id: string } }) {
  const me = await getCurrentUser()
  if (!me) return NextResponse.json({ error: '로그인이 필요합니다.' }, { status: 401 })
  const snap = await loadConsult(params.id)
  if (!snap) return NextResponse.json({ error: '상담일지를 찾을 수 없습니다.' }, { status: 404 })
  if (!canView(snap.consult, me)) {
    return NextResponse.json({ error: '본인 작성 상담일지(또는 나에게 주문 진행이 요청된 상담)만 볼 수 있습니다.' }, { status: 403 })
  }
  if (parttimeBlocked(snap.consult, me)) {
    return NextResponse.json({ error: PARTTIME_MSG }, { status: 403 })
  }
  // 숨김 삭제된 상담은 관리자급만 연다 (목록 '삭제된 것 보기'와 같은 범위)
  if (snap.consult.deleted_at && !isManagerLike(me)) {
    return NextResponse.json({ error: DELETED_MSG }, { status: 404 })
  }

  // 결제정보 열람: 본인 작성분 또는 can_view_payment_info 계정만 ((b) 정책)
  const isOwner = !!me.employeeId && snap.consult.employee_id === me.employeeId
  const canPayment = isOwner || me.canViewPaymentInfo
  const reveal = new URL(req.url).searchParams.get('reveal') === '1' && canPayment
  const { payment_info_enc, ...rest } = snap.consult as Row & { payment_info_enc: string | null }
  let payment: string | null = null
  let paymentMasked: string | null = null
  if (payment_info_enc && canPayment) {
    const plain = decryptPayment(payment_info_enc)
    if (plain === null) paymentMasked = '(복호화 실패 — 암호화 키 확인 필요)'
    else {
      paymentMasked = maskPayment(plain)
      if (reveal) {
        // 옛 결제정보(자유 입력) 열람도 기록을 남긴다(1315, 2026-12-07). 기록을 남기지 못하면 보여 주지 않는다 — 1315 미적용(칸 없음)일 때만 예외
        const { error: lErr } = await createAdminClient().from('customer_card_views').insert({ consultation_id: params.id, employee_id: me.employeeId, employee_name: me.employeeName, screen: 'consult-legacy' })
        if (lErr && !/consultation_id|card_id|null value/i.test(lErr.message)) return NextResponse.json({ error: `열람 기록을 남기지 못해 결제정보를 보여 드리지 않습니다: ${lErr.message}` }, { status: 400 })
        payment = plain
      }
    }
  }

  const admin = createAdminClient()
  const { data: orders } = await admin.from('erp_orders')
    .select('id, order_no, order_date, total_amount')
    .eq('consultation_id', params.id).order('order_date', { ascending: false })

  // 주문 진행 요청 표시용 이름 (705)
  const c = snap.consult as Row
  const nameIds = [c.order_assignee_id, c.order_requested_by, c.closed_by, c.deleted_by].filter(Boolean) as string[]
  const names = new Map<string, string>()
  if (nameIds.length) {
    const { data: emps } = await admin.from('employees').select('id, name').in('id', nameIds)
    for (const e of emps ?? []) names.set(e.id as string, e.name as string)
  }
  const orderRequest = c.order_assignee_id ? {
    assignee_id: c.order_assignee_id as string,
    assignee_name: names.get(c.order_assignee_id as string) ?? null,
    requested_by_name: c.order_requested_by ? names.get(c.order_requested_by as string) ?? null : null,
    requested_at: (c.order_requested_at as string | null) ?? null,
    memo: (c.order_request_memo as string | null) ?? null,
  } : null

  // 요청 진행 상태 (515 완료 회신): 요청됨 / 처리 불가(되돌아옴) / 회신 대기 / 완료 · 변경 · 처리 불가 회신
  const reqInfo = (await loadConsultReqMap(admin, [c as unknown as Parameters<typeof loadConsultReqMap>[1][number]])).get(params.id) ?? null
  const requestStatus = reqInfo ? {
    state: reqInfo.state, label: CONSULT_REQ_LABEL[reqInfo.state],
    memo: reqInfo.last_memo, by: reqInfo.last_by, at: reqInfo.last_at,
    requested_by_name: c.order_requested_by ? names.get(c.order_requested_by as string) ?? null : null,
  } : null
  // 다른 직원에게 전달: 요청받은 직원 또는 관리자급(요청자 본인 제외). 처리 불가 회신은 2026-12-08 폐지
  const canTransfer = c.status === '진행중' && !!c.order_assignee_id
    && (isOrderAssignee(c, me.employeeId) || (isManagerLike(me) && c.order_requested_by !== me.employeeId))
  // 상태 · 주문일 (2026-11-26) · 요청 진행 이력 (711)
  const [statusMap, history] = await Promise.all([
    loadConsultStatusMap(admin, [{ id: params.id, status: c.status as string, closed_at: c.closed_at as string | null, close_reason: c.close_reason as string | null,
      order_assignee_id: (c.order_assignee_id as string | null) ?? null, order_requested_by: (c.order_requested_by as string | null) ?? null }]),
    loadRequestHistory(admin, c),
  ])
  const requester = (c.order_requested_by as string | null) ?? null
  // 보내는분 그룹 (713) — 그룹별 품목 · 결제 설정 · 어느 주문으로 갔는지
  const groupState = await loadConsultGroupState(admin, c, snap.items as Row[])
  const payIds = Array.from(new Set(groupState.groups.flatMap(g => [...(g.entry.pay_request?.assignee_ids ?? []), g.entry.pay_request?.set_by]).filter((x): x is string => !!x)))
  const payNames: Record<string, string> = {}
  if (payIds.length) {
    const { data: emps } = await admin.from('employees').select('id, name').in('id', payIds)
    for (const e of emps ?? []) payNames[e.id as string] = e.name as string
  }

  // 매출처 합치기로 업체 · 지점 표기가 바뀐 상담이면 옛 표기를 알려 준다 (124)
  const oldLabel = (await loadOldLabels(admin, 'consultation', [params.id]).catch(() => null))?.get(params.id) ?? null

  return NextResponse.json({
    consult: rest,
    merged_label: oldLabel ? [oldLabel.bank, oldLabel.branch].filter(Boolean).join(' ') || null : null,
    items: snap.items,
    group_state: groupState,
    pay_names: payNames,
    me_id: me.employeeId,
    order_request: orderRequest,
    request_status: requestStatus,
    can_transfer: canTransfer,   // 전달 = 진행자 · 관리자급
    // 요청자 쪽 재요청 · 취소: 요청자 본인 · 상담 작성자 · 관리자급 (진행 중이거나 처리 불가로 되돌아온 요청)
    can_rerequest: c.status === '진행중' && !!requester && canAccess(snap.consult, me) && !isOrderAssignee(c, me.employeeId),
    requested_by_name: requester ? names.get(requester) ?? null : null,
    status_info: statusMap.get(params.id) ?? null,
    request_history: history.items,
    has_711: history.has711,
    // 종결 · 삭제 기록 (709)
    closed_by_name: c.closed_by ? names.get(c.closed_by as string) ?? null : null,
    deleted_by_name: c.deleted_by ? names.get(c.deleted_by as string) ?? null : null,
    can_edit: canAccess(snap.consult, me),                 // 작성자 · 관리자급 — 요청받은 직원은 false
    is_assignee: isOrderAssignee(snap.consult, me.employeeId),
    payment_masked: paymentMasked,
    payment: reveal ? payment : undefined,
    payment_locked: !!payment_info_enc && !canPayment,   // 저장돼 있으나 열람 권한 없음
    orders: orders ?? [],          // 이 상담에서 전환된 주문들
    role: me.role,
    is_parttime: me.employmentType === 'parttime',
    is_owner: isOwner,
  })
}

export async function PATCH(req: NextRequest, { params }: { params: { id: string } }) {
  const me = await getCurrentUser()
  if (!me) return NextResponse.json({ error: '로그인이 필요합니다.' }, { status: 401 })
  const admin = createAdminClient()
  const snap = await loadConsult(params.id)
  if (!snap) return NextResponse.json({ error: '상담일지를 찾을 수 없습니다.' }, { status: 404 })
  const body = await req.json().catch(() => ({})) as Record<string, unknown>
  const editor = { employeeId: me.employeeId, employeeName: me.employeeName }
  if (snap.consult.deleted_at) return NextResponse.json({ error: DELETED_MSG }, { status: 409 })

  // 처리 불가 회신 (515)은 2026-12-08 사용자 결정으로 폐지 — 진행할 수 없으면 다른 직원에게 전달하거나 요청자가 요청을 취소한다
  if (body.action === 'unable') {
    return NextResponse.json({ error: '처리 불가 회신은 없어졌습니다. 진행할 수 없으면 다른 직원에게 전달하세요.' }, { status: 410 })
  }

  // 다른 직원에게 전달 (711, 2026-11-26) — 진행자(수정 권한 없음) · 관리자급. 사유 필수
  if (body.action === 'transfer') {
    const err = await transferOrderRequest(admin, params.id, String(body.to ?? ''), String(body.reason ?? '').trim().slice(0, REASON_MAX) || null,
      editor, { manager: isManagerLike(me) })
    if (err) return NextResponse.json({ error: err }, { status: 400 })
    return NextResponse.json({ ok: true })
  }

  // 보내는분 그룹 전환 마감 (713) — 남은 그룹은 주문하지 않고 상담을 '주문전환'으로. 작성자 · 관리자급 · 주문 진행을 맡은 직원
  if (body.action === 'finish_split') {
    if (!canView(snap.consult, me)) return NextResponse.json({ error: '본인 상담일지 또는 나에게 주문 진행이 요청된 상담만 마감할 수 있습니다.' }, { status: 403 })
    if (snap.consult.status !== '진행중') return NextResponse.json({ error: '진행중인 상담만 마감할 수 있습니다.' }, { status: 409 })
    const st = await loadConsultGroupState(admin, snap.consult as Row, snap.items as Row[])
    if (!st.partial) return NextResponse.json({ error: '일부 보내는분 그룹만 주문서로 전환된 상담이 아닙니다.' }, { status: 409 })
    const left = st.groups.filter(g => !g.converted).map(g => senderLabel(g.sender))
    const { error } = await admin.from('erp_consultations').update({ status: '주문전환' }).eq('id', params.id)
    if (error) return NextResponse.json({ error: error.message }, { status: 500 })
    const c = snap.consult as Row
    await recordWorkLog(admin, {
      employeeId: me.employeeId, action: '상담수정',
      content: `${where(c) ? `${where(c)} ` : ''}보내는분 그룹 전환 마감 — 주문하지 않은 그룹: ${left.join(', ')}`,
      refType: 'consultation', refId: params.id,
    })
    return NextResponse.json({ ok: true })
  }

  if (!canAccess(snap.consult, me)) {
    return NextResponse.json({ error: '본인 작성 상담일지만 수정할 수 있습니다.' }, { status: 403 })
  }
  if (parttimeBlocked(snap.consult, me)) {
    return NextResponse.json({ error: PARTTIME_MSG }, { status: 403 })
  }
  // 부분 전환(713) — 보내는분 그룹 일부가 이미 주문서로 간 상담은 수정 · 종결을 막는다(주문과 상담이 어긋나지 않게)
  const liveOrders = snap.consult.status === '진행중' && body.action !== 'request'
    ? (await loadConsultGroupState(admin, snap.consult as Row, snap.items as Row[])).live_order_count : 0
  const PARTIAL_MSG = '일부 보내는분 그룹이 이미 주문서로 전환된 상담입니다 — 남은 그룹은 주문서에서 고치고, 주문하지 않을 그룹은 보내는분별 주문서 화면에서 전환 마감하세요.'

  // 주문 진행 요청만 변경 (목록 행 "요청" 버튼) — 작성자 · 관리자급
  if (body.action === 'request') {
    if (snap.consult.status !== '진행중') {
      return NextResponse.json({ error: '진행중인 상담만 주문 진행을 요청할 수 있습니다.' }, { status: 409 })
    }
    const input = parseOrderRequest(body.order_request) ?? { assignee_id: null, memo: null }
    const err = await saveOrderRequest(admin, params.id, input, editor)
    if (err) return NextResponse.json({ error: err }, { status: 400 })
    return NextResponse.json({ ok: true })
  }

  // 상태 변경 (종결/재개) — 종결은 사유 필수 + 종결한 사람 · 시각 기록 (709), 재개하면 기록을 비우고 업무일지에 남긴다
  if (body.action === 'close' || body.action === 'reopen') {
    const c = snap.consult as Row
    if (c.status === '주문전환') {
      return NextResponse.json({ error: '주문 전환된 상담은 상태를 바꿀 수 없습니다.' }, { status: 409 })
    }
    if (body.action === 'close') {
      if (c.status !== '진행중') return NextResponse.json({ error: '이미 종결된 상담입니다.' }, { status: 409 })
      if (liveOrders > 0) return NextResponse.json({ error: PARTIAL_MSG }, { status: 409 })
      const reason = String(body.reason ?? '').trim().slice(0, REASON_MAX)
      if (!reason) return NextResponse.json({ error: '종결 사유를 고르거나 적어주세요.' }, { status: 400 })
      const { error } = await admin.from('erp_consultations').update({
        status: '종결', closed_at: new Date().toISOString(), closed_by: me.employeeId, close_reason: reason,
      }).eq('id', params.id)
      if (error) return NextResponse.json({ error: is709Missing(error.message) ? CONSULT_709_HINT : error.message }, { status: 500 })
      await endRequestOnConsultEnd(admin, c, 'close', reason, editor)   // 요청 이력에 '종결로 끝남' (2026-12-24)
      await recordWorkLog(admin, {
        employeeId: me.employeeId, action: '상담수정',   // 700 CHECK 범위 안에서 기재 — 내용으로 구분
        content: `${where(c) ? `${where(c)} ` : ''}상담 종결 (${reason})`,
        refType: 'consultation', refId: params.id,
      })
      return NextResponse.json({ ok: true })
    }
    if (c.status !== '종결') return NextResponse.json({ error: '종결된 상담만 재개할 수 있습니다.' }, { status: 409 })
    // 종결로 끝난 주문 진행 요청은 재개해도 되살리지 않는다 — 필요하면 다시 요청(2026-12-24 사용자 승인, 전에는 진행자 목록에 조용히 다시 올라갔다)
    const hadRequest = !!(c.order_assignee_id || c.order_requested_by)
    const { error } = await admin.from('erp_consultations').update({
      status: '진행중', closed_at: null, closed_by: null, close_reason: null,
      ...(hadRequest ? { order_assignee_id: null, order_request_memo: null, order_requested_by: null, order_requested_at: null, order_reminded_at: null } : {}),
    }).eq('id', params.id)
    if (error) return NextResponse.json({ error: is709Missing(error.message) ? CONSULT_709_HINT : error.message }, { status: 500 })
    const prev = (c.close_reason as string | null) ?? null
    await recordWorkLog(admin, {
      employeeId: me.employeeId, action: '상담수정',
      content: `${where(c) ? `${where(c)} ` : ''}상담 재개${prev ? ` (이전 종결 사유: ${prev})` : ''}${hadRequest ? ' — 주문 진행 요청은 종결 때 끝남' : ''}`,
      refType: 'consultation', refId: params.id,
    })
    return NextResponse.json({ ok: true })
  }

  // 본문 수정 — 주문 전환된 상담은 잠금 (이력 보존), 종결된 상담도 잠금 (재개 후 수정, 2026-11-10)
  if (snap.consult.status === '주문전환') {
    return NextResponse.json({ error: '주문 전환된 상담일지는 수정할 수 없습니다. (이력 보존)' }, { status: 409 })
  }
  if (snap.consult.status === '종결') {
    return NextResponse.json({ error: '종결된 상담일지는 수정할 수 없습니다. 고치려면 먼저 재개하세요.' }, { status: 409 })
  }
  if (liveOrders > 0) return NextResponse.json({ error: PARTIAL_MSG }, { status: 409 })
  const parsed = parseConsultBody(body)
  if ('error' in parsed) return NextResponse.json({ error: parsed.error }, { status: 400 })
  // 매입처 = 매입처 목록에 있는 곳만 (2026-12-28)
  const vendorProblem = await checkItemVendors(admin, parsed.items, { allowBlank: true })
  if (vendorProblem) return NextResponse.json({ error: vendorProblem }, { status: 400 })

  const parttime = me.employmentType === 'parttime'
  // 개인 고객(115): 업체 '개인'이면 고객 전용 매출처로 (지점 공란) — 아르바이트는 이미 있는 고객만
  await applyIndividualToConsultFields(admin, parsed.fields, { allowCreate: !parttime })
  // 담당자 자동 연결 — 새 상담 저장(POST)과 같게 (2026-12-24 사용자 승인: 전에는 수정 저장에 없어 이름만 고치면 미연결로 남았다)
  if (!parsed.fields.contact_id && parsed.fields.vendor_id && parsed.fields.manager_name) {
    const r = await resolveContact(admin, {
      vendorId: parsed.fields.vendor_id, rawName: parsed.fields.manager_name,
      phone: parsed.fields.phone, tel: parsed.fields.tel, source: 'consultation', eventDate: parsed.fields.consult_date,
      findOnly: parttime,
    })
    if (r) parsed.fields.contact_id = r.contactId
  }
  if (parttime && !consultMasterLinked(parsed.fields)) {
    return NextResponse.json({ error: PARTTIME_UNLINKED_SAVE_MSG }, { status: 400 })
  }
  // 이름과 소속 업체가 어긋난 매출처로는 상담을 저장하지 않는다(2026-12-17 — 주문으로 넘기면 다른 업체로 찍힌다)
  if (parsed.fields.vendor_id) {
    const mm = await vendorGroupMismatch(admin, parsed.fields.vendor_id)
    if (mm && MISMATCH_SAVE_BLOCK) return NextResponse.json({ error: mismatchBlockMessage(mm, '상담'), group_mismatch: mm }, { status: 409 })
  }

  parsed.fields.card_id = await existingCardId(admin, parsed.fields.card_id)   // 결제 카드(122) — 실제 카드만 연결
  // 보내는분 그룹별 결제 정보 · 결제 진행 요청 대기 (713) — 저장 전에 검사
  const itemRows = consultItemRows(parsed.items)
  const prevGroups = (snap.consult as Row).pay_groups
  const pg = await buildPayGroupsForSave(admin, {
    raw: body.pay_groups, lines: consultLines(itemRows as unknown as Row[]), docSender: parsed.fields.sender_name,
    commonCardId: parsed.fields.card_id, prev: prevGroups, me: editor,
  })
  if ('error' in pg) return NextResponse.json({ error: pg.error }, { status: 400 })
  const sendGroups = pg.entries.length > 0 || (Array.isArray(prevGroups) && prevGroups.length > 0)
  // 결제정보: 빈 값이면 기존 유지, '__clear__'면 삭제, 새 값이면 재암호화
  let paymentEnc = (snap.consult as Row).payment_info_enc as string | null
  if (parsed.paymentPlain === '__clear__') paymentEnc = null
  else if (parsed.paymentPlain) {
    if (!encryptionReady()) {
      return NextResponse.json({ error: '결제정보 암호화 키(PAYMENT_ENC_KEY)가 설정되지 않았습니다.' }, { status: 400 })
    }
    paymentEnc = encryptPayment(parsed.paymentPlain)
  }

  const { error } = await admin.from('erp_consultations')
    .update({ ...compatConsultFields(parsed.fields), payment_info_enc: paymentEnc, ...(sendGroups ? { pay_groups: pg.entries } : {}) }).eq('id', params.id)
  if (error) {
    if (is713Missing(error.message)) return NextResponse.json({ error: CONSULT_713_HINT }, { status: 500 })
    if (/ship_name|ship_phone|ship_zip|ship_addr/i.test(error.message)) {
      return NextResponse.json({ error: CONSULT_706_HINT }, { status: 500 })
    }
    if (/invoice_email|biz_number|ceo_name|fax/i.test(error.message)) {
      return NextResponse.json({ error: CONSULT_509_HINT }, { status: 500 })
    }
    return NextResponse.json({ error: error.message }, { status: 500 })
  }

  const { error: dErr } = await admin.from('erp_consultation_items')
    .delete().eq('consultation_id', params.id)
  if (dErr) return NextResponse.json({ error: `품목 교체 실패: ${dErr.message}` }, { status: 500 })
  const itemErr = await insertConsultItems(admin, params.id, itemRows)
  if (itemErr) return NextResponse.json({ error: `품목 저장 실패: ${itemErr}` }, { status: 500 })
  // 담당자 연락처 → 인물 마스터 (116, 빈 칸만)
  const phoneFilled = await fillContactPhonesIfEmpty(admin, parsed.fields.contact_id, { phone: parsed.fields.phone, tel: parsed.fields.tel })
  // 담당직원이 한 명도 없는 매출처면 고른 고객의 다올 담당을 지점 담당직원으로 (2026-12-31 — 빈 경우만 · 작성자는 쓰지 않는다)
  await fillVendorStaffIfEmpty(admin, parsed.fields.vendor_id, await customerStaffOf(admin, parsed.fields.vendor_id, parsed.fields.contact_id))

  await recordWorkLog(admin, {
    employeeId: me.employeeId,
    action: '상담수정',
    content: consultContent(parsed.fields, '상담 내용 수정'),
    refType: 'consultation',
    refId: params.id,
  })
  // 주문 진행 요청 (705) — 본문은 저장된 상태로 두고 요청 실패만 따로 알려준다
  const orderReq = parseOrderRequest(body.order_request)
  const requestError = orderReq ? await saveOrderRequest(admin, params.id, orderReq, editor) : null
  return NextResponse.json({ ok: true, request_error: requestError, phone_filled: phoneFilled })
}

export async function DELETE(req: NextRequest, { params }: { params: { id: string } }) {
  const me = await getCurrentUser()
  if (!me) return NextResponse.json({ error: '로그인이 필요합니다.' }, { status: 401 })
  const admin = createAdminClient()
  const snap = await loadConsult(params.id)
  if (!snap) return NextResponse.json({ error: '상담일지를 찾을 수 없습니다.' }, { status: 404 })
  if (!canAccess(snap.consult, me)) {
    return NextResponse.json({ error: '본인 작성 상담일지만 삭제할 수 있습니다.' }, { status: 403 })
  }
  if (parttimeBlocked(snap.consult, me)) {
    return NextResponse.json({ error: PARTTIME_MSG }, { status: 403 })
  }
  if (snap.consult.deleted_at) return NextResponse.json({ error: '이미 삭제된 상담일지입니다.' }, { status: 409 })
  if (snap.consult.status !== '진행중') {
    return NextResponse.json({ error: '진행중 상태의 상담만 삭제할 수 있습니다.' }, { status: 409 })
  }
  // 부분 전환(713) — 주문서가 이미 만들어진 상담은 삭제하지 않는다
  if ((await loadConsultGroupState(admin, snap.consult as Row, snap.items as Row[])).live_order_count > 0) {
    return NextResponse.json({ error: '이미 주문서로 전환된 보내는분 그룹이 있어 삭제할 수 없습니다.' }, { status: 409 })
  }
  // 숨김 삭제 (709) — 사유 필수, 행 · 품목은 보존
  const reason = (new URL(req.url).searchParams.get('reason') ?? '').trim().slice(0, REASON_MAX)
  if (!reason) return NextResponse.json({ error: '삭제 사유를 고르거나 적어주세요.' }, { status: 400 })
  const { error } = await admin.from('erp_consultations').update({
    deleted_at: new Date().toISOString(), deleted_by: me.employeeId, delete_reason: reason,
  }).eq('id', params.id)
  if (error) return NextResponse.json({ error: is709Missing(error.message) ? CONSULT_709_HINT : error.message }, { status: 500 })
  const c = snap.consult as Row
  await endRequestOnConsultEnd(admin, c, 'delete', reason, { employeeId: me.employeeId, employeeName: me.employeeName })
  await recordWorkLog(admin, {
    employeeId: me.employeeId, action: '상담수정',
    content: `${where(c) ? `${where(c)} ` : ''}상담일지 삭제 (${reason})`,
    refType: 'consultation', refId: params.id,
  })
  return NextResponse.json({ ok: true })
}
