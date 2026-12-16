import { NextRequest, NextResponse } from 'next/server'
import { createAdminClient } from '@/lib/supabase-server'
import { getCurrentUser } from '@/lib/user-role'
import { can } from '@/lib/permissions'
import { confirmRecord, releaseRecord, type ConfirmSource, type ExcessChoice } from '@/lib/payment-records'
import { syncInvoicesForOrders } from '@/lib/link-sync'
import { resolveReason } from '@/lib/payment-reasons'
import { releaseViaInvoice } from '@/lib/payment-invoice-prior'
import { loadInvoiceRest } from '@/lib/journal/bank-invoice-confirm'
import { syncReleaseRequests } from '@/lib/work-request-release'

export const dynamic = 'force-dynamic'

// 결제 확인(2차) · 확인 해제 (1300, 2026-11-13 사용자 확정) — 수금 · 정산 작업 수정 권한자 누구나
//   POST   { sources: [{ source_type: 'bank'|'card', source_id, amount }], learn_keyword? }  → 기록의 주문별 금액대로 수금 매칭 생성
//          excess?: { kind: 'prior', reason, memo } | { kind: 'other' } — 카드 금액이 기록보다 클 때 남는 금액(2026-12-04, 1313). 없으면 남는 카드 금액이 있을 때 거부
//          learn_keyword: 통장 확정 뒤 입금자 표기를 기록 매출처의 통장 키워드로 기록(2026-11-25, 화면 체크 칸 기본 체크)
//   DELETE { reason: { code, text } }                                        → 매칭 삭제, 기록은 매칭 대기로 복귀. 사유는 항목에서 고른다(필수, 1307)
const DENY = '결제 확인은 수금 · 정산 작업 수정 권한이 필요합니다. 경영지원팀 오철준 과장 또는 ERP 담당에게 요청해주세요.'

async function guard() {
  const me = await getCurrentUser()
  if (!me) return { res: NextResponse.json({ error: '로그인이 필요합니다.' }, { status: 401 }) }
  if (!can(me, 'collections', 'edit')) return { res: NextResponse.json({ error: DENY }, { status: 403 }) }
  return { editor: { employeeId: me.employeeId, employeeName: me.employeeName } }
}

// 확정 · 해제로 주문 수금이 바뀌면, 그 주문에 연결된 계산서의 입금도 맞춘다 (1302 2단계)
async function syncInvoicesOfRecord(admin: ReturnType<typeof createAdminClient>, recordId: string) {
  const { data } = await admin.from('order_payment_record_orders').select('order_id').eq('record_id', recordId)
  await syncInvoicesForOrders(admin, (data ?? []).map(r => r.order_id as string))
}

export async function POST(req: NextRequest, { params }: { params: { id: string } }) {
  const g = await guard(); if ('res' in g) return g.res
  const body = await req.json().catch(() => ({})) as { sources?: ConfirmSource[]; learn_keyword?: string | null; excess?: ExcessChoice | null }
  const admin = createAdminClient()
  const ex = body.excess && (body.excess.kind === 'prior' || body.excess.kind === 'other') ? body.excess : null
  const r = await confirmRecord(admin, params.id, body.sources ?? [], g.editor, { learnKeyword: typeof body.learn_keyword === 'string' ? body.learn_keyword : null, excess: ex })
  if ('error' in r) return NextResponse.json({ error: r.error }, { status: 400 })
  await syncInvoicesOfRecord(admin, params.id)
  // 통장 입금 중 계산서 대금이 일부인 것 — 화면이 나머지 금액의 계정을 묻는다(1319)
  const need_rest = await loadInvoiceRest(admin, (body.sources ?? []).filter(x => x?.source_type === 'bank').map(x => x.source_id))
  return NextResponse.json({ ...r, need_rest })
}

export async function DELETE(req: NextRequest, { params }: { params: { id: string } }) {
  const g = await guard(); if ('res' in g) return g.res
  const body = await req.json().catch(() => ({})) as { reason?: unknown }
  const reason = resolveReason('release', body.reason)
  if ('error' in reason) return NextResponse.json({ error: reason.error }, { status: 400 })
  const admin = createAdminClient()
  // 계산서 합계 입금으로 확정한 기록(1316)은 계산서에 붙인 입금부터 푼다 — 다 풀려 대기로 돌아갔으면 여기서 끝
  const via = await releaseViaInvoice(admin, params.id, reason, g.editor)
  if (via.error) return NextResponse.json({ error: via.error }, { status: 400 })
  if (via.handled) { await syncInvoicesOfRecord(admin, params.id); await syncReleaseRequests(admin, g.editor, [params.id]); return NextResponse.json({ ok: true }) }
  const r = await releaseRecord(admin, params.id, reason, g.editor)
  if ('error' in r) return NextResponse.json({ error: r.error }, { status: 400 })
  await syncInvoicesOfRecord(admin, params.id)
  await syncReleaseRequests(admin, g.editor, [params.id])   // 확인 해제 요청(907)이 열려 있으면 자동 처리 보고
  return NextResponse.json(r)
}
