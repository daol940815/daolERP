import { checkItemVendors } from '@/lib/purchase-vendor-check'
import { NextRequest, NextResponse } from 'next/server'
import { createAdminClient } from '@/lib/supabase-server'
import { applyIndividualToConsultFields } from '@/lib/individual-customer'
import { mismatchBlockMessage, vendorGroupMismatch } from '@/lib/vendor-group-mismatch'
import { MISMATCH_SAVE_BLOCK } from '@/lib/vendor-mismatch-policy'
import { getCurrentUser } from '@/lib/user-role'
import { isManagerLike } from '@/lib/permissions'
import { encryptPayment, encryptionReady } from '@/lib/payment-crypto'
import { existingCardId } from '@/lib/customer-cards'
import { parseConsultBody, consultItemRows, insertConsultItems, compatConsultFields, CONSULT_MIGRATION_HINT, CONSULT_509_HINT, CONSULT_706_HINT } from '@/lib/consultations'
import { customerStaffOf, fillVendorStaffIfEmpty } from '@/lib/customer-staff'
import { fillContactPhonesIfEmpty } from '@/lib/contact-phone-sync'
import { recordWorkLog, consultContent } from '@/lib/work-log'
import { resolveContact } from '@/lib/contact-resolve'
import { consultMasterLinked, PARTTIME_UNLINKED_SAVE_MSG } from '@/lib/consult-parttime'
import { parseOrderRequest, saveOrderRequest } from '@/lib/order-request'
import { loadConsultReqMap, CONSULT_REQ_LABEL, type ConsultReqRow, type ConsultReqState } from '@/lib/order-reply'
import { REQ_GROUP } from '@/lib/order-request-list'
import { loadConsultStatusMap } from '@/lib/consult-status'
import { loadReceivableMap } from '@/lib/orders-portal-list'
import { loadPayStateMap } from '@/lib/pay-state-server'
import { combinePayStages, type PayStage } from '@/lib/pay-state'
import { fetchAllRows } from '@/lib/fetch-all-rows'
import { decodeConsultCond, matchConsultConds, parseConsultFreeText, type ConsultSearchCond } from '@/lib/consult-search-fields'
import { CONSULT_713_HINT, is713Missing } from '@/lib/consult-groups'
import { loadOldLabels } from '@/lib/vendor-merge-relabel'
import { buildPayGroupsForSave, consultLines } from '@/lib/consult-groups-server'

export const dynamic = 'force-dynamic'

// 상담일지 (사용자 확정 설계)
// GET  ?q=&c=<항목>:<값>&from=&to=&status=&type=&all=1&page=1 — 기본 본인 작성분, manager/admin은 all=1로 전체
//      기간(from~to, 상담일) · 항목별 검색 c(lib/consult-search-fields.ts, 2026-12-02 — 주문내역과 같은 방식)
// POST — 상담 생성. 필수는 상담일·구분뿐 (아는 만큼만 기록).
//        저장 시 업무일지(erp_work_logs)에 '상담작성' 한 줄 자동 기재.

const PER_PAGE = 50
const MIGRATION_HINT = CONSULT_MIGRATION_HINT

export async function GET(req: NextRequest) {
  const me = await getCurrentUser()
  if (!me) return NextResponse.json({ error: '로그인이 필요합니다.' }, { status: 401 })
  const admin = createAdminClient()
  const sp = new URL(req.url).searchParams
  const q = (sp.get('q') ?? '').trim()
  // 검색 조건(모두 만족): 항목별 c + 전체 항목 q(옛 주소 · 지정어 "작성자-김승현")
  const conds: ConsultSearchCond[] = [
    ...sp.getAll('c').map(decodeConsultCond).filter((c): c is ConsultSearchCond => !!c),
    ...(q ? parseConsultFreeText(q) : []),
  ]
  const isDate = (v: string | null) => !!v && /^\d{4}-\d{2}-\d{2}$/.test(v)
  const from = isDate(sp.get('from')) ? sp.get('from')! : null
  const to = isDate(sp.get('to')) ? sp.get('to')! : null
  const status = sp.get('status') ?? 'all'
  const type = sp.get('type') ?? 'all'
  const all = sp.get('all') === '1' && isManagerLike(me)   // 전체 보기 = 관리자급 (role 직접 판정 금지, 109)
  const page = Math.max(1, parseInt(sp.get('page') ?? '1', 10) || 1)
  // 숨김 삭제(709): 기본은 삭제 안 된 것만, 관리자급은 deleted=1로 삭제된 것도 함께 (2026-11-10)
  const showDeleted = sp.get('deleted') === '1' && isManagerLike(me)

  // 주문 진행 요청 (705, 2026-11-05): scope = mine(내가 쓴 것 + 나에게 요청된 것) | assigned(나에게 요청 · 진행 대기)
  //   | requested(내가 요청 · 진행 대기) | done(요청 완료 · 이번 달 요청분). 705 미적용이면 요청 열 없이 기존 동작.
  const scope = sp.get('scope') ?? 'mine'
  const me705 = me.employeeId
  const monthStart = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Seoul' }).format(new Date()).slice(0, 8) + '01'
  // 705 적용 후에는 상담일지 → 직원 연결이 여럿이라 작성자 연결을 이름으로 지정, 미적용이면 예전처럼(연결 1개)
  const baseCols = (with705: boolean) => 'id, consult_date, consult_type, bank_name, branch_name, manager_name, phone, tel, sender_name, vendor_id, contact_id, status, employee_id, memo, created_at, '
    + (with705 ? 'writer:employees!erp_consultations_employee_id_fkey(name)' : 'writer:employees(name)')
  const closeCols = ', closed_at, close_reason, deleted_at, delete_reason, closer:employees!erp_consultations_closed_by_fkey(name), deleter:employees!erp_consultations_deleted_by_fkey(name)'
  const reqCols = ', order_assignee_id, order_requested_by, order_requested_at, order_request_memo, assignee:employees!erp_consultations_order_assignee_id_fkey(name), requester:employees!erp_consultations_order_requested_by_fkey(name)'
  const build = (with705: boolean, with709 = false) => {
    let query = admin.from('erp_consultations')
      .select(baseCols(with705) + (with705 ? reqCols : '') + (with709 ? closeCols : ''))
      .order('consult_date', { ascending: false })
      .order('created_at', { ascending: false })
    if (!all || scope !== 'mine') {
      if (!with705 || scope === 'mine') {
        query = with705
          ? query.or(`employee_id.eq.${me705},order_assignee_id.eq.${me705}`)
          : query.eq('employee_id', me705!)
      } else if (scope === 'assigned') {
        query = query.eq('order_assignee_id', me705!).eq('status', '진행중')
      } else if (scope === 'requested') {
        query = query.eq('order_requested_by', me705!).eq('status', '진행중')
      } else if (scope === 'done') {
        query = query.or(`order_requested_by.eq.${me705},order_assignee_id.eq.${me705}`)
          .not('order_assignee_id', 'is', null).eq('status', '주문전환').gte('order_requested_at', monthStart)
      }
    }
    // 종결 = 수동 종결 + 발주가 끝난 주문전환(자동, 아래에서 계산해 거른다 — 2026-11-26)
    if (status === '종결') query = query.in('status', ['종결', '주문전환'])
    else if (status !== 'all') query = query.eq('status', status)
    if (type !== 'all') query = query.eq('consult_type', type)
    if (with709 && !showDeleted) query = query.is('deleted_at', null)
    if (from) query = query.gte('consult_date', from)
    if (to) query = query.lte('consult_date', to)
    return query
  }
  // 끝까지 읽기 (2026-12-02) — 전에는 limit(2000)이었지만 PostgREST max-rows 1000에서 잘려, 상담이 1,000건을 넘으면 오래된 상담이 목록 · 검색에서 빠졌다
  type Res = { data: Record<string, unknown>[] } | { error: string }
  const run = (with705: boolean, with709 = false): Promise<Res> => fetchAllRows<Record<string, unknown>>((f, t) =>
    build(with705, with709).range(f, t) as unknown as PromiseLike<{ data: Record<string, unknown>[] | null; error: { message: string } | null }>)
  if (!all && !me.employeeId) return NextResponse.json({ rows: [], page: 1, total_pages: 1, total: 0 })
  let res = await run(true, true)
  let has709 = !('error' in res)
  if ('error' in res && /closed_|close_reason|deleted_|delete_reason|closer|deleter/i.test(res.error)) {
    res = await run(true); has709 = false
  }
  const has705 = !('error' in res)
  if ('error' in res && /order_|relationship|assignee|requester/i.test(res.error)) res = await run(false)
  const data = 'error' in res ? null : res.data
  const error = 'error' in res ? { message: res.error } : null

  // 요청 카드 숫자(request_kpi)는 2026-12-02 '주문 진행 요청' 화면(/api/orders-portal/order-requests)으로 옮김 — 목록 화면은 더 읽지 않는다.
  // 삭제된 것 보기 칩 숫자 (관리자급)
  let deletedCount = 0
  if (has709 && isManagerLike(me)) {
    const { count } = await admin.from('erp_consultations').select('id', { count: 'exact', head: true }).not('deleted_at', 'is', null)
    deletedCount = count ?? 0
  }
  if (error) {
    const missing = /relation|erp_consultations|does not exist/i.test(error.message)
    return NextResponse.json({ error: missing ? MIGRATION_HINT : error.message }, { status: 500 })
  }

  // 품목 로드 — 목록은 품목 행 단위 (실무자 피드백 7, 2안: 상품 1개 = 1줄,
  // 부자재(옵션 행)·배송비 행은 줄로 만들지 않고 본 상품 줄만)
  const ids = (data ?? []).map(r => r.id as string)
  type ItemRow = {
    consultation_id: string; line_no: number; parent_line_no: number | null
    item_name: string | null; quantity: number; line_total: number
    discount_amount: number; status: string | null; is_shipping: boolean | null
  }
  const byConsult = new Map<string, ItemRow[]>()
  const totals = new Map<string, number>()
  const CHUNK = 150
  const chunks: string[][] = []
  for (let i = 0; i < ids.length; i += CHUNK) chunks.push(ids.slice(i, i + CHUNK))
  // 청크마다 품목이 1,000줄을 넘을 수 있어 끝까지 읽고, 청크는 함께 읽는다 (2026-12-02)
  const itemChunks = await Promise.all(chunks.map(ch => fetchAllRows<ItemRow>((f, t) => admin.from('erp_consultation_items')
    .select('consultation_id, line_no, parent_line_no, item_name, quantity, line_total, discount_amount, status, is_shipping')
    .in('consultation_id', ch).order('consultation_id').order('line_no').range(f, t) as unknown as PromiseLike<{ data: ItemRow[] | null; error: { message: string } | null }>)))
  for (const ic of itemChunks) {
    for (const raw of ('error' in ic ? [] : ic.data)) {
      const arr = byConsult.get(raw.consultation_id)
      if (arr) arr.push(raw)
      else byConsult.set(raw.consultation_id, [raw])
      totals.set(raw.consultation_id, (totals.get(raw.consultation_id) ?? 0) + (raw.line_total ?? 0))
    }
  }

  // 요청 진행 상태 (515 완료 회신) — 요청됨 / 처리 불가 / 회신 대기 / 완료 …
  const [reqMap, statusMap] = await Promise.all([
    has705 ? loadConsultReqMap(admin, (data ?? []) as unknown as ConsultReqRow[]) : Promise.resolve(new Map()),
    // 상태 · 주문일 · 상태 갱신일 (2026-11-26) — 종결(자동) = 연결 주문의 발주 완료 (+ 요청 상담은 완료 회신)
    loadConsultStatusMap(admin, (data ?? []).map(r => ({
      id: r.id as string, status: (r.status as string | null) ?? null,
      closed_at: (r.closed_at as string | null) ?? null, close_reason: (r.close_reason as string | null) ?? null,
      // 요청이 있었던 상담은 완료 회신까지 끝나야 종결 (2026-11-30)
      order_assignee_id: (r.order_assignee_id as string | null) ?? null, order_requested_by: (r.order_requested_by as string | null) ?? null,
    }))),
  ])

  // 상담 × 본 상품 → 행 전개. 품목 없는 상담도 1줄은 남긴다.
  // 상태 칩 필터는 화면에 보이는 상태 기준 (주문전환 중 발주 완료는 종결로)
  // 주문 진행 칩 (2026-11-30, 구분 칩 대신) — 요청됨 / 처리 불가 / 회신 대기 / 완료 / 요청 없음
  //   묶음은 주문 진행 요청 화면과 같은 lib/order-request-list.ts REQ_GROUP (2026-12-02 — 주문 입력됨(회신 받을 사람 없음)은 완료로)
  const reqGroupOf = (id: string): string => { const st = reqMap.get(id)?.state as ConsultReqState | undefined; return st ? REQ_GROUP[st] ?? 'none' : 'none' }
  const reqFilter = sp.get('req') ?? 'all'
  const visible = (data ?? []).filter(r => (status === 'all' || statusMap.get(r.id as string)?.status === status)
    && (reqFilter === 'all' || reqGroupOf(r.id as string) === reqFilter))
  let rows = visible.flatMap(r => {
    const nm = (v: unknown) => (Array.isArray(v) ? v[0]?.name : (v as { name?: string } | null)?.name) ?? null
    const base = {
      ...r,
      id: r.id as string,
      writer: nm(r.writer),
      assignee_name: nm(r.assignee),          // 주문 진행 담당 (705)
      requester_name: nm(r.requester),
      closed_by_name: nm(r.closer),           // 종결 · 삭제 기록 (709)
      deleted_by_name: nm(r.deleter),
      req_state: reqMap.get(r.id as string)?.state ?? null,
      req_label: reqMap.has(r.id as string) ? CONSULT_REQ_LABEL[reqMap.get(r.id as string)!.state as keyof typeof CONSULT_REQ_LABEL] : null,
      req_reply_by: reqMap.get(r.id as string)?.last_by ?? null,
      assigned_to_me: !!me.employeeId && r.order_assignee_id === me.employeeId,
      is_owner: !!me.employeeId && r.employee_id === me.employeeId,
      consult_total: totals.get(r.id as string) ?? 0,     // 상담 전체 합계 (전 품목·옵션·배송비 포함)
      status_info: statusMap.get(r.id as string) ?? null,   // 보이는 상태 · 갱신일 · 주문일 (2026-11-26)
      // (b) 정책: 지점·담당자가 모두 마스터에 연결된 상담만 주문 전환 가능
      master_linked: !!r.vendor_id && !!r.contact_id,
    }
    const mains = (byConsult.get(r.id as string) ?? [])
      .filter(it => it.parent_line_no == null && it.is_shipping !== true)
    if (!mains.length) {
      return [{
        ...base, line_no: null as number | null, item_name: null as string | null,
        quantity: 0, line_total: 0, has_discount: false, item_status: null as string | null,
        line_count: 0,
      }]
    }
    return mains.map(it => ({
      ...base,
      line_no: it.line_no,
      item_name: it.item_name,
      quantity: it.quantity ?? 0,
      line_total: it.line_total ?? 0,
      has_discount: (it.discount_amount ?? 0) > 0,
      item_status: it.status ?? null,           // '단가변경'·'품절' 등 배지 표시용
      line_count: mains.length,
    }))
  })
  if (conds.length) {
    // 항목별 검색 (2026-12-02) — 작성자 · 주문진행 · 주문번호 포함. 품목은 그 줄의 상품명, 나머지는 상담 단위
    // 매출처 합치기로 표기가 바뀐 상담(124)은 옛 표기로도 찾는다
    const oldLabels = await loadOldLabels(admin, 'consultation').catch(() => new Map<string, { bank: string | null; branch: string | null }>())
    rows = rows.filter(r => matchConsultConds({
      ...(r as unknown as Record<string, string | null | undefined>),
      old_bank_name: oldLabels.get(r.id)?.bank ?? null, old_branch_name: oldLabels.get(r.id)?.branch ?? null,
      order_nos: r.status_info?.order_nos ?? [],
    }, conds))
  }

  const totalPages = Math.max(1, Math.ceil(rows.length / PER_PAGE))
  // 결제 단계 (2026-11-30) — 이 쪽에 보이는 상담의 주문만 계산(결제 확인 화면과 같은 규칙 lib/pay-state.ts)
  const pageRows = rows.slice((page - 1) * PER_PAGE, page * PER_PAGE)
  const pageOrderIds = Array.from(new Set(pageRows.flatMap(r => r.status_info?.order_ids ?? [])))
  const payByConsult = new Map<string, PayStage | null>()
  if (pageOrderIds.length) {
    try {
      const recv = await loadReceivableMap(admin, pageOrderIds)
      const payMap = await loadPayStateMap(admin, pageOrderIds.map(id => ({ id, canceled: false })), recv)
      for (const r of pageRows) {
        if (payByConsult.has(r.id)) continue
        const st = (r.status_info?.order_ids ?? []).map(id => payMap.get(id)?.stage).filter((x): x is PayStage => !!x)
        payByConsult.set(r.id, combinePayStages(st))
      }
    } catch { /* 결제 표 미적용 · 오류면 칩 없이 */ }
  }
  return NextResponse.json({
    rows: pageRows.map(r => ({ ...r, pay_stage: payByConsult.get(r.id) ?? null })),
    page, total_pages: totalPages, total: rows.length, role: me.role,
    manager: isManagerLike(me),
    is_parttime: me.employmentType === 'parttime',
    deleted_count: deletedCount,
    has_709: has709,
  })
}

export async function POST(req: NextRequest) {
  const me = await getCurrentUser()
  if (!me) return NextResponse.json({ error: '로그인이 필요합니다.' }, { status: 401 })
  const admin = createAdminClient()
  const body = await req.json().catch(() => ({})) as Record<string, unknown>

  const parsed = parseConsultBody(body)
  if ('error' in parsed) return NextResponse.json({ error: parsed.error }, { status: 400 })
  // 매입처 = 매입처 목록에 있는 곳만 (2026-12-28)
  const vendorProblem = await checkItemVendors(admin, parsed.items, { allowBlank: true })
  if (vendorProblem) return NextResponse.json({ error: vendorProblem }, { status: 400 })


  const parttime = me.employmentType === 'parttime'
  // 개인 고객(115): 업체 '개인'이면 고객 전용 매출처로 (지점 공란) — 일반 판별보다 먼저
  // 아르바이트는 이미 있는 고객만 연결(마스터 등록 불가 — 2026-12-24 교육 트랙 점검)
  await applyIndividualToConsultFields(admin, parsed.fields, { allowCreate: !parttime })
  // 이름과 소속 업체가 어긋난 매출처로는 상담을 저장하지 않는다(2026-12-17 — 주문으로 넘기면 다른 업체로 찍힌다)
  if (parsed.fields.vendor_id) {
    const mm = await vendorGroupMismatch(admin, parsed.fields.vendor_id)
    if (mm && MISMATCH_SAVE_BLOCK) return NextResponse.json({ error: mismatchBlockMessage(mm, '상담'), group_mismatch: mm }, { status: 409 })
  }

  // 인물 자동 판별 (2026-10-16): 담당자를 마스터에서 고르지 않고 이름만 적어도
  // 거래처가 특정되면 자동으로 인물을 찾거나 만들어 연결한다. 실패해도 저장은 계속.
  if (!parsed.fields.contact_id && parsed.fields.vendor_id && parsed.fields.manager_name) {
    const r = await resolveContact(admin, {
      vendorId: parsed.fields.vendor_id,
      rawName: parsed.fields.manager_name,
      phone: parsed.fields.phone,
      tel: parsed.fields.tel,
      source: 'consultation',
      eventDate: parsed.fields.consult_date,
      findOnly: parttime,
    })
    if (r) parsed.fields.contact_id = r.contactId
  }
  // 아르바이트는 마스터 미연결 상담을 열 수 없으므로 미연결로는 저장하지 않는다(2026-12-24 — 전에는 저장 뒤 본인도 못 열었다)
  if (parttime && !consultMasterLinked(parsed.fields)) {
    return NextResponse.json({ error: PARTTIME_UNLINKED_SAVE_MSG }, { status: 400 })
  }

  parsed.fields.card_id = await existingCardId(admin, parsed.fields.card_id)   // 결제 카드(122) — 실제 카드만 연결
  // 보내는분 그룹별 결제 정보 · 결제 진행 요청 대기 (713) — 저장 전에 검사
  const itemRows = consultItemRows(parsed.items)
  const pg = await buildPayGroupsForSave(admin, {
    raw: body.pay_groups, lines: consultLines(itemRows as unknown as Record<string, unknown>[]), docSender: parsed.fields.sender_name,
    commonCardId: parsed.fields.card_id, prev: [], me: { employeeId: me.employeeId, employeeName: me.employeeName },
  })
  if ('error' in pg) return NextResponse.json({ error: pg.error }, { status: 400 })
  let paymentEnc: string | null = null
  if (parsed.paymentPlain) {
    if (!encryptionReady()) {
      return NextResponse.json({
        error: '결제정보 암호화 키(PAYMENT_ENC_KEY)가 설정되지 않았습니다. Vercel 환경변수에 추가 후 다시 시도하거나, 결제정보를 비우고 저장해주세요.',
      }, { status: 400 })
    }
    paymentEnc = encryptPayment(parsed.paymentPlain)
  }

  const { data: created, error } = await admin.from('erp_consultations').insert({
    ...compatConsultFields(parsed.fields),
    payment_info_enc: paymentEnc,
    employee_id: me.employeeId,
    ...(pg.entries.length ? { pay_groups: pg.entries } : {}),
  }).select('id').single()
  if (error) {
    if (is713Missing(error.message)) return NextResponse.json({ error: CONSULT_713_HINT }, { status: 500 })
    if (/ship_name|ship_phone|ship_zip|ship_addr/i.test(error.message)) {
      return NextResponse.json({ error: CONSULT_706_HINT }, { status: 500 })
    }
    if (/invoice_email|biz_number|ceo_name|fax/i.test(error.message)) {
      return NextResponse.json({ error: CONSULT_509_HINT }, { status: 500 })
    }
    const missing = /relation|erp_consultations|does not exist/i.test(error.message)
    return NextResponse.json({ error: missing ? MIGRATION_HINT : error.message }, { status: 500 })
  }

  const itemErr = await insertConsultItems(admin, created.id as string, itemRows)
  if (itemErr) {
    await admin.from('erp_consultations').delete().eq('id', created.id)
    return NextResponse.json({ error: `품목 저장 실패: ${itemErr}` }, { status: 500 })
  }

  // 담당자 연락처 → 인물 마스터 (116, 빈 칸만) — 다음 상담·주문에서 담당자를 고르면 바로 채워지게
  const phoneFilled = await fillContactPhonesIfEmpty(admin, parsed.fields.contact_id, { phone: parsed.fields.phone, tel: parsed.fields.tel })
  // 담당직원이 한 명도 없는 매출처면 고른 고객의 다올 담당을 지점 담당직원으로 (2026-12-31 — 빈 경우만 · 작성자는 쓰지 않는다)
  await fillVendorStaffIfEmpty(admin, parsed.fields.vendor_id, await customerStaffOf(admin, parsed.fields.vendor_id, parsed.fields.contact_id))

  // 업무일지 자동 기재 (실패해도 상담 저장은 유지)
  // 영업일지(contact_activities)가 아니라 업무일지 — 상담일지 작성은 "ERP에서 한 업무"다.
  const workLogged = await recordWorkLog(admin, {
    employeeId: me.employeeId,
    action: '상담작성',
    content: consultContent(parsed.fields, '상담'),
    workDate: parsed.fields.consult_date,
    refType: 'consultation',
    refId: created.id as string,
  })

  // 주문 진행 요청 (705) — 상담은 저장된 상태로 두고, 요청 실패는 따로 알려준다
  const orderReq = parseOrderRequest(body.order_request)
  const requestError = orderReq?.assignee_id
    ? await saveOrderRequest(admin, created.id as string, orderReq, { employeeId: me.employeeId, employeeName: me.employeeName })
    : null

  return NextResponse.json({ id: created.id, work_logged: workLogged, request_error: requestError, phone_filled: phoneFilled })
}
