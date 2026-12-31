import { loadOrderRequesters } from '@/lib/order-people'
import { serverTimingHeader } from '@/lib/stage-timer'
import { NextRequest, NextResponse } from 'next/server'
import { isManagerLike } from '@/lib/permissions'
import { createAdminClient } from '@/lib/supabase-server'
import { getCurrentUser } from '@/lib/user-role'
import { filterFromSearchParams, loadFilteredOrders } from '@/lib/orders-portal-list'

export const dynamic = 'force-dynamic'

// 주문 현황 목록 (시안 v2) — KPI + 통합 검색(다중 조건 AND·품목 포함) + 칩 필터 + 페이지네이션
// 필터 로직은 엑셀 내보내기와 공용: lib/orders-portal-list.ts
//
// 규모 전제: 주문 ~1만 건 수준이라 필터된 집합을 메모리로 집계한다.
// (10만 단위로 커지면 102 hub_summary_json 패턴의 RPC로 이관 — 트랙 문서 참고)
//
// GET ?q=&c=<항목>:<값>(반복)&from=&to=&collect=&source=&prepay=1&vip=1&invoice=1&mine=journal|counselor|handled&reply=&page=1

const PER_PAGE = 50

export async function GET(req: NextRequest) {
  const startedAt = performance.now()
  const me = await getCurrentUser()
  const authMs = performance.now() - startedAt   // 로그인 · 직원 확인 (이 앞의 미들웨어 확인은 여기서 잴 수 없다)
  if (!me) return NextResponse.json({ error: '로그인이 필요합니다.' }, { status: 401 })
  const admin = createAdminClient()
  const sp = new URL(req.url).searchParams
  const page = Math.max(1, parseInt(sp.get('page') ?? '1', 10) || 1)

  const result = await loadFilteredOrders(admin, me, filterFromSearchParams(sp))
  if ('error' in result) return NextResponse.json({ error: result.error }, { status: 500 })
  const { filtered, prepayIds, vipIds, invoiceIds, newBranchIds, projectMap, projectCount, poStatus, replyMap, replyCounts, mineCounts, canceledCount, canceledOthers } = result

  // 취소 주문(511)은 금액·수금 KPI에서 제외 — 목록에는 취소 배지로 표시 (상계 효과)
  const active = filtered.filter(o => !o.canceled_at)
  const kpi = {
    count: active.length,   // 기간 주문 건수 — 취소 제외 (2026-12-23), 취소는 canceled_cnt 로 별도
    rows_cnt: filtered.length,   // 목록 줄 수 (전체 목록에는 취소 주문이 줄 그은 채 남음) — 쪽 나눔 표시용
    total: active.reduce((s, o) => s + (o.total_amount ?? 0), 0),
    outstanding: active.reduce((s, o) => s + (o.outstanding_amount ?? 0), 0),
    // 결제 상태(lib/pay-state.ts) — 요약 카드 보조 문구용
    open_cnt: active.filter(o => o.pay && o.pay.stage !== 'done').length,
    match_wait_cnt: active.filter(o => o.pay?.stage === 'match_wait' || o.pay?.stage === 'partial_match').length,
    canceled_cnt: filtered.filter(o => o.canceled_at).length + (canceledOthers?.hidden ? canceledOthers.count : 0),   // 숨긴 것까지 전체 취소 수
    canceled_others: canceledOthers,   // 다른 직원의 취소 주문 — 기본 목록에서 숨김 (2026-12-31)
    canceled_all_cnt: canceledCount,   // 취소만 칩 숫자 (수금 필터 적용 전)
    project_cnt: projectCount,   // 프로젝트 주문 칩 숫자 (1600 2단계)
    direct_cnt: filtered.filter(o => o.source === 'direct').length,
    // 발주 상태 (direct 주문만 집계 — 업로드 주문은 대상 아님)
    po_none_cnt: filtered.filter(o => poStatus.get(o.id) === 'none').length,
    po_partial_cnt: filtered.filter(o => poStatus.get(o.id) === 'partial').length,
    po_unsent_cnt: filtered.filter(o => poStatus.get(o.id) === 'unsent').length,   // '발송 전' 칩 숫자 (빠져 있어 늘 0이던 것, 2026-12-23)
    po_full_cnt: filtered.filter(o => poStatus.get(o.id) === 'full').length,
    // 완료 회신 (515) — 회신 필터 적용 전 숫자
    reply: replyCounts,
    // 내 상담일지 · 상담자 · 주문처리 건 버튼 숫자 (내 주문 필터 적용 전)
    mine: mineCounts,
  }

  const totalPages = Math.max(1, Math.ceil(filtered.length / PER_PAGE))
  const pageRows = filtered.slice((page - 1) * PER_PAGE, page * PER_PAGE)

  // 이번 쪽 줄의 부가 정보 4가지는 서로 무관 — 함께 읽는다 (2026-12-29 속도 개선 1단계)
  // 페이지 행의 품목 수·상담자 (첫 품목 channel)
  const itemInfo = new Map<string, { count: number; channel: string | null }>()
  const loadItemInfo = async () => {
    if (!pageRows.length) return
    const { data } = await admin.from('erp_order_items')
      .select('order_id, channel, line_no')
      .in('order_id', pageRows.map(r => r.id))
      .order('line_no')
    for (const it of data ?? []) {
      const cur = itemInfo.get(it.order_id as string)
      if (cur) cur.count += 1
      else itemInfo.set(it.order_id as string, { count: 1, channel: (it.channel as string) ?? null })
    }
  }

  // 거래처 담당자 고객코드 (2026-11-13 — 같은 사람 · 동명이인 구분, 목록에 항상 표시)
  const contactIds = Array.from(new Set(pageRows.map(o => o.contact_id).filter((v): v is string => !!v)))
  const contactCode = new Map<string, string | null>()
  const loadContactCodes = async () => {
    if (!contactIds.length) return
    const { data } = await admin.from('contacts').select('id, code, merged_into_id').in('id', contactIds)
    const merged: string[] = []
    for (const c of data ?? []) {
      contactCode.set(c.id as string, (c.code as string | null) ?? null)
      if (c.merged_into_id) merged.push(c.id as string)
    }
    // 병합된 인물은 남는 인물의 코드로
    if (merged.length) {
      const into = new Map((data ?? []).filter(c => c.merged_into_id).map(c => [c.id as string, c.merged_into_id as string]))
      const { data: tgt } = await admin.from('contacts').select('id, code').in('id', Array.from(new Set(Array.from(into.values()))))
      const tCode = new Map((tgt ?? []).map(t => [t.id as string, (t.code as string | null) ?? null]))
      Array.from(into.entries()).forEach(([src, dst]) => contactCode.set(src, tCode.get(dst) ?? null))
    }
  }

  // 취소한 직원 이름 (목록 취소 배지의 사유 창)
  const cancelerIds = Array.from(new Set(pageRows.map(o => o.canceled_by).filter((v): v is string => !!v)))
  const cancelerName = new Map<string, string>()
  const loadCancelers = async () => {
    if (!cancelerIds.length) return
    const { data } = await admin.from('employees').select('id, name').in('id', cancelerIds)
    for (const e of data ?? []) cancelerName.set(e.id as string, e.name as string)
  }

  // 주문내역 '진행 / 요청 / 담당'의 요청 (2026-12-02, lib/order-people.ts)
  const pageStart = performance.now()
  const [requester] = await Promise.all([loadOrderRequesters(admin, pageRows), loadItemInfo(), loadContactCodes(), loadCancelers()])
  // 구간별 시간 — 브라우저 개발자 도구 › 네트워크 › 타이밍, 화면 콘솔에도 한 줄 (lib/stage-timer.ts)
  const timings = [{ name: 'auth', ms: authMs }, ...result.timings, { name: 'page', ms: performance.now() - pageStart }]
  const serverTiming = serverTimingHeader(timings, performance.now() - startedAt)

  return NextResponse.json({
    rows: pageRows.map(o => ({
      ...o,
      contact_code: o.contact_id ? contactCode.get(o.contact_id) ?? null : null,
      total_amount: o.total_amount ?? 0,
      outstanding_amount: o.outstanding_amount ?? 0,
      source: o.source ?? 'upload',
      item_count: itemInfo.get(o.id)?.count ?? 0,
      channel: itemInfo.get(o.id)?.channel ?? null,
      requester_name: requester.get(o.id) ?? o.staff_name ?? null,
      is_prepay: prepayIds.has(o.id),
      is_vip: vipIds.has(o.id),   // 품명 'VIP' 품목 (매출 집계 제외)
      has_invoice: invoiceIds.has(o.id),
      is_new_branch: newBranchIds.has(o.id),   // 신규 지점의 첫 주문 (2026-12-03, lib/new-branch.ts)
      project: projectMap.get(o.id) ?? null,   // 프로젝트 꼬리표 (1600 2단계)
      po_status: poStatus.get(o.id) ?? null,   // direct 외에는 null
      reply_state: replyMap.get(o.id)?.state ?? null,   // 회신 대상 아니면 null
      canceled_by_name: o.canceled_by ? cancelerName.get(o.canceled_by) ?? null : null,
    })),
    kpi,
    page,
    per: PER_PAGE,
    total_pages: totalPages,
    role: isManagerLike(me) ? (me.role === 'sales' ? 'manager' : me.role) : 'sales',
  }, { headers: { 'Server-Timing': serverTiming } })
}
