import { NextRequest, NextResponse } from 'next/server'
import { createAdminClient } from '@/lib/supabase-server'
import { getCurrentUser } from '@/lib/user-role'
import { can } from '@/lib/permissions'
import { createCancel } from '@/lib/payment-cancel'
import { hasCancelCols } from '@/lib/payment-cancel-meta'
import { resolveReason } from '@/lib/payment-reasons'
import { createRecord, deleteRecord, loadCandidateOrders, loadRecKinds, updateRecord, validateRecordInput } from '@/lib/payment-records'
import { syncPaymentRequests } from '@/lib/work-request-payment'
import { purgeTempCard } from '@/lib/customer-cards'
import { createReleaseRequest, openReleaseRequestOf, releaseAssignee } from '@/lib/work-request-release'

// 결제 진행 요청(906, 업무요청 트랙) — 기록이 저장 · 수정 · 삭제 · 취소되면 열려 있는 결제 진행 요청을 다시 맞춘다(자동 처리 보고 · 되돌림).
//  실패해도 결제 기록 처리는 그대로 둔다.
const syncRequests = (admin: ReturnType<typeof createAdminClient>, editor: { employeeId: string | null; employeeName: string | null }) =>
  syncPaymentRequests(admin, editor).catch(() => null)

export const dynamic = 'force-dynamic'

// 결제 기록 (1300, 2026-11-13 사용자 확정) — 1차 입력: 영업지원팀(주문 · 발주 수정 권한)
//   GET    ?exclude=<record_id>   → 같은 결제로 함께 처리할 수 있는 주문(같은 매출처 · 청구처, 미결제)
//   POST   { method, pay_date, amount, card_entry?, vat_kind? (1304 — 새 기록은 필수, 계좌이체 제외), approval_number?, card_last4?, depositor_name?, due_date?, memo?, allocations: [{order_id, amount}] }
//   PATCH  ?record_id=  같은 본문 → 확인 대기 기록만 수정
//   DELETE ?record_id=  { reason }  → 확인 대기 기록만 삭제 (취소 줄도 여기서 삭제)
//   POST   ?cancel_of=<record_id>  { cancel_date, full | allocations, reason } → 취소 줄 남기기 (1305 — 삭제와 다르다: 실제 결제를 되돌린 것)
// 사유(1305, 2026-11-18): 취소 · 삭제는 항상, 수정은 금액 · 수단 · 승인번호 · 주문 배분 · 구분을 바꿀 때 필수(화면이 판단해 reason 을 보낸다 — 메모만 고치면 없음).
const DENY = '결제 기록은 주문 · 발주 수정 권한이 필요합니다. 영업지원팀 홍창의 부장 또는 ERP 담당에게 요청해주세요.'

async function guard() {
  const me = await getCurrentUser()
  if (!me) return { res: NextResponse.json({ error: '로그인이 필요합니다.' }, { status: 401 }) }
  if (!can(me, 'orders', 'edit')) return { res: NextResponse.json({ error: DENY }, { status: 403 }) }
  return { editor: { employeeId: me.employeeId, employeeName: me.employeeName } }
}

export async function GET(req: NextRequest, { params }: { params: { id: string } }) {
  const me = await getCurrentUser()
  if (!me) return NextResponse.json({ error: '로그인이 필요합니다.' }, { status: 401 })
  // 확인 해제 요청(907) 미리보기 — ?release_to=<record_id> → 받는 사람 · 이미 열린 요청
  const releaseTo = new URL(req.url).searchParams.get('release_to')
  if (releaseTo) {
    const admin = createAdminClient()
    const { data: rec } = await admin.from('order_payment_records').select('confirmed_by').eq('id', releaseTo).maybeSingle()
    const [to, open] = await Promise.all([releaseAssignee(admin, (rec?.confirmed_by as string | null) ?? null), openReleaseRequestOf(admin, releaseTo)])
    return NextResponse.json({ assignee: to ? { name: to.name, fallback: to.fallback } : null, open })
  }
  const r = await loadCandidateOrders(createAdminClient(), params.id, new URL(req.url).searchParams.get('exclude'))
  if ('error' in r) return NextResponse.json({ error: r.error }, { status: 400 })
  return NextResponse.json({ orders: r.data })
}

export async function POST(req: NextRequest, { params }: { params: { id: string } }) {
  const g = await guard(); if ('res' in g) return g.res
  const admin = createAdminClient()
  // 확인 해제 요청(907) — 확인된 기록을 잘못 적었을 때, 그 기록을 확인한 사람에게
  const releaseReq = new URL(req.url).searchParams.get('release_request')
  if (releaseReq) {
    const me = await getCurrentUser()
    const b = await req.json().catch(() => ({})) as { reason?: string; note?: string | null }
    const r = await createReleaseRequest(admin, { recordId: releaseReq, requester: { id: g.editor.employeeId ?? me?.employeeId ?? '', name: g.editor.employeeName }, reason: String(b.reason ?? ''), note: typeof b.note === 'string' ? b.note : null })
    if ('error' in r) return NextResponse.json({ error: r.error }, { status: 400 })
    return NextResponse.json(r)
  }
  const cancelOf = new URL(req.url).searchParams.get('cancel_of')
  if (cancelOf) {
    const r = await createCancel(admin, cancelOf, await req.json().catch(() => ({})), g.editor)
    if ('error' in r) return NextResponse.json({ error: r.error }, { status: 400 })
    await syncRequests(admin, g.editor)
    return NextResponse.json(r)
  }
  // 새 기록은 방식 · 과세 구분 필수 (1304 미적용이면 받지 않는다). 이전 기록 수정(PATCH)은 선택.
  // 새 카드 기록은 결제 카드 필수(2026-12-04) — 122(고객 카드) 미적용 환경에서는 받지 않는다
  const cardsReady = !(await admin.from('customer_cards').select('id', { head: true, count: 'exact' }).limit(1)).error
  const raw = await req.json().catch(() => ({})) as Record<string, unknown>
  const input = validateRecordInput(raw, (await loadRecKinds(admin, [])) != null, cardsReady)
  if ('error' in input) return NextResponse.json({ error: input.error }, { status: 400 })
  const r = await createRecord(admin, params.id, input, g.editor)
  if ('error' in r) return NextResponse.json({ error: r.error }, { status: 400 })
  // 이번 결제용 임시 카드(1318)는 결제 기록을 남기면 전체 번호 · 유효기간을 바로 지운다(실패해도 기록은 그대로 — 기한이 오면 크론이 지운다)
  // keep_card(2026-12-22 사용자 결정) — "이 카드로 다른 주문도 결제"에 체크했으면 지우지 않는다. 임시 기한(3일)은 그대로라 기한이 오면 아침 크론이 지운다
  if (input.method === 'card' && raw.keep_card !== true) await purgeTempCard(admin, input.card_id, 'paid', { skipOrderIds: input.allocations.map(a => a.order_id) }).catch(() => null)
  await syncRequests(admin, g.editor)
  return NextResponse.json(r)
}

export async function PATCH(req: NextRequest) {
  const g = await guard(); if ('res' in g) return g.res
  const recordId = new URL(req.url).searchParams.get('record_id')
  if (!recordId) return NextResponse.json({ error: 'record_id가 필요합니다.' }, { status: 400 })
  const body = await req.json().catch(() => ({})) as Record<string, unknown>
  const input = validateRecordInput(body)
  if ('error' in input) return NextResponse.json({ error: input.error }, { status: 400 })
  const admin = createAdminClient()
  let reason = null
  if (body.reason && await hasCancelCols(admin)) {
    const rr = resolveReason('update', body.reason)
    if ('error' in rr) return NextResponse.json({ error: rr.error }, { status: 400 })
    reason = rr
  }
  const r = await updateRecord(admin, recordId, input, g.editor, reason)
  if ('error' in r) return NextResponse.json({ error: r.error }, { status: 400 })
  if (input.method === 'card' && body.keep_card !== true) await purgeTempCard(admin, input.card_id, 'paid', { skipOrderIds: input.allocations.map(a => a.order_id) }).catch(() => null)
  await syncRequests(admin, g.editor)
  return NextResponse.json(r)
}

export async function DELETE(req: NextRequest) {
  const g = await guard(); if ('res' in g) return g.res
  const recordId = new URL(req.url).searchParams.get('record_id')
  if (!recordId) return NextResponse.json({ error: 'record_id가 필요합니다.' }, { status: 400 })
  const admin = createAdminClient()
  let reason = null
  if (await hasCancelCols(admin)) {   // 1305 적용 뒤에는 삭제 사유 필수
    const body = await req.json().catch(() => ({})) as Record<string, unknown>
    const rr = resolveReason('delete', body.reason)
    if ('error' in rr) return NextResponse.json({ error: rr.error }, { status: 400 })
    reason = rr
  }
  const r = await deleteRecord(admin, recordId, g.editor, reason)
  if ('error' in r) return NextResponse.json({ error: r.error }, { status: 400 })
  await syncRequests(admin, g.editor)
  return NextResponse.json(r)
}
