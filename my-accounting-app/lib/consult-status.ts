import type { SupabaseClient } from '@supabase/supabase-js'
import { loadPoStatusMap } from './orders-portal-list'
import { loadReplyMap } from './order-reply'
import { fetchAllRows } from './fetch-all-rows'
import { loadPartialMap } from './consult-groups-server'

// ── 상담 상태 · 주문일 (2026-11-26 사용자 승인 — 시안 docs/mockups/상담_요청흐름_시안.html) ──
//  - 주문일 = 그 상담으로 만든 주문서의 주문일(취소 주문 제외). 2건 이상이면 가장 이른 날 + "외 N"
//  - 종결(자동) = DB 상태 '주문전환'이고 연결 주문(취소 제외)의 품목이 모두 발주서에 들어감 — 주문 목록 '발주완료'와 같은 기준
//    (loadPoStatusMap 'full'). 저장하지 않고 볼 때마다 계산 → 발주할 품목이 다시 생기면 '주문전환'으로 돌아간다.
//    단, 주문 진행 요청이 있었던 상담은 완료 회신(515)까지 끝나야 종결 — 회신 대기 주문이 남으면 '주문전환' (2026-11-30 사용자 결정)
//  - 종결(수동) = DB 상태 '종결'(709 — 주문 없이 끝난 상담, 사유)
//  - 상태 갱신일: 주문전환 = 첫 주문 입력(전환) 날짜, 종결 · 발주 완료 = 마지막 발주서 작성일(요청 상담은 마지막 회신일과 늦은 쪽), 종결(수동) = 종결한 날, 진행중 = 없음

export type ConsultStatusKind = 'open' | 'converted' | 'po_done' | 'closed'
export interface ConsultStatusInfo {
  status: '진행중' | '주문전환' | '종결'      // 화면에 보이는 상태
  kind: ConsultStatusKind
  label: string                                 // 칩 글자 — 진행중 / 주문전환 / 종결 · 발주 완료 / 종결 · {사유}
  date: string | null                           // 상태 갱신일 (YYYY-MM-DD, 한국 시간)
  order_date: string | null                     // 주문일 (가장 이른)
  order_count: number                           // 취소 제외 주문 수
  order_nos: string[]
  order_ids: string[]                           // 취소 제외 주문 id (결제 단계 계산용, 2026-11-30)
  partial?: { done: number; total: number }     // 부분 전환 (713) — 보내는분 그룹 중 일부만 주문서로 감(진행중)
}

const kstDate = (iso: string | null | undefined) =>
  iso ? new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Seoul' }).format(new Date(iso)) : null
const chunk = <T,>(arr: T[], n: number): T[][] => {
  const out: T[][] = []
  for (let i = 0; i < arr.length; i += n) out.push(arr.slice(i, i + n))
  return out
}
// 종결 사유 표시는 짧게 — "고객 취소 · 내년 재문의" → 첫 마디
const shortReason = (r: string | null | undefined) => (r ?? '').split(/[·\n—]/)[0].trim().slice(0, 12)

export async function loadConsultStatusMap(
  admin: SupabaseClient,
  consults: {
    id: string; status: string | null; closed_at?: string | null; close_reason?: string | null
    order_assignee_id?: string | null; order_requested_by?: string | null   // 요청이 있었는지 (705)
  }[],
): Promise<Map<string, ConsultStatusInfo>> {
  const out = new Map<string, ConsultStatusInfo>()
  if (!consults.length) return out
  const ids = consults.map(c => c.id)

  type O = { id: string; order_no: string; order_date: string; created_at: string; consultation_id: string; canceled_at: string | null }
  const orders: O[] = []
  await Promise.all(chunk(ids, 150).map(async ch => {
    const { data } = await admin.from('erp_orders')
      .select('id, order_no, order_date, created_at, consultation_id, canceled_at').in('consultation_id', ch)
    orders.push(...((data ?? []) as O[]))
  }))
  const byConsult = new Map<string, O[]>()
  for (const o of orders) {
    if (o.canceled_at) continue
    const arr = byConsult.get(o.consultation_id)
    if (arr) arr.push(o); else byConsult.set(o.consultation_id, [o])
  }

  // 주문전환 상담의 주문만 발주 상태 · 발주서 날짜를 본다
  const convertedOrderIds = consults.filter(c => c.status === '주문전환').flatMap(c => (byConsult.get(c.id) ?? []).map(o => o.id))
  // 요청이 있었던 상담의 주문은 완료 회신 상태도 본다 (515 미적용 · 회신 대상 아닌 주문은 맵에 없음 = 회신 필요 없음)
  const requested = new Set(consults.filter(c => c.order_assignee_id || c.order_requested_by).map(c => c.id))
  const replyOrderIds = consults.filter(c => c.status === '주문전환' && requested.has(c.id)).flatMap(c => (byConsult.get(c.id) ?? []).map(o => o.id))
  const [po, replyMap] = await Promise.all([
    loadPoStatusMap(admin, convertedOrderIds),
    loadReplyMap(admin, replyOrderIds),   // id가 없으면 바로 빈 맵
  ])
  const lastPo = new Map<string, string>()   // order_id → 마지막 유효 발주서 작성 시각
  if (convertedOrderIds.length) {
    await Promise.all(chunk(convertedOrderIds, 150).map(async ch => {
      const { data, error } = await admin.from('erp_purchase_orders').select('order_id, created_at').eq('status', 'active').in('order_id', ch)
      if (error) return
      for (const p of data ?? []) {
        const k = p.order_id as string
        if (!lastPo.has(k) || (p.created_at as string) > lastPo.get(k)!) lastPo.set(k, p.created_at as string)
      }
    }))
  }

  // 부분 전환 (713) — 진행중인데 주문이 있는 상담 = 보내는분 그룹 일부만 주문서로 간 상담
  const partialMap = await loadPartialMap(admin, consults.filter(c => c.status !== '종결' && c.status !== '주문전환' && (byConsult.get(c.id)?.length ?? 0) > 0).map(c => c.id))
    .catch(() => new Map<string, { done: number; total: number }>())

  for (const c of consults) {
    const os = (byConsult.get(c.id) ?? []).sort((a, b) => a.order_date.localeCompare(b.order_date) || a.created_at.localeCompare(b.created_at))
    const base = { order_date: os[0]?.order_date ?? null, order_count: os.length, order_nos: os.map(o => o.order_no), order_ids: os.map(o => o.id) }
    if (c.status === '종결') {
      const r = shortReason(c.close_reason)
      out.set(c.id, { ...base, status: '종결', kind: 'closed', label: r ? `종결 · ${r}` : '종결', date: kstDate(c.closed_at) })
      continue
    }
    if (c.status === '주문전환') {
      const firstAt = os.map(o => o.created_at).sort()[0] ?? null
      const allDone = os.length > 0 && os.every(o => po.get(o.id) === 'full')
      const replied = !requested.has(c.id) || os.every(o => replyMap.get(o.id)?.state !== 'waiting')
      if (allDone && replied) {
        const last = [
          ...os.map(o => lastPo.get(o.id) ?? ''),
          ...(requested.has(c.id) ? os.map(o => replyMap.get(o.id)?.last_at ?? '') : []),
        ].filter(Boolean).sort().pop() ?? null
        out.set(c.id, { ...base, status: '종결', kind: 'po_done', label: '종결 · 발주 완료', date: kstDate(last) })
      } else {
        out.set(c.id, { ...base, status: '주문전환', kind: 'converted', label: '주문전환', date: kstDate(firstAt) })
      }
      continue
    }
    const part = partialMap.get(c.id)
    out.set(c.id, part && part.done < part.total
      ? { ...base, status: '진행중', kind: 'open', label: `부분 전환 ${part.done}/${part.total}`, date: kstDate(os.map(o => o.created_at).sort()[0] ?? null), partial: part }
      : { ...base, status: '진행중', kind: 'open', label: '진행중', date: null })
  }
  return out
}

// ── 직원 업무량 (5번) — 주문 진행 담당을 고를 때 이름 옆 숫자 ──
//  요청 대기 = 그 직원에게 와 있는 주문 진행 요청 중 아직 전환 안 된 것(진행중 · 삭제 안 됨)
//  진행 중 주문 = 그 직원이 입력한 직접 입력 주문(취소 제외) 중 발주가 끝나지 않은 것(미발주 · 부분발주) — 종결 기준과 같은 뜻
export async function loadWorkload(admin: SupabaseClient): Promise<Record<string, { req: number; orders: number }>> {
  const out: Record<string, { req: number; orders: number }> = {}
  const bump = (id: string, k: 'req' | 'orders') => { (out[id] ??= { req: 0, orders: 0 })[k] += 1 }
  // 서버가 한 번에 1000행까지만 주므로 끝까지 나눠 읽는다 (2026-11-30 — 전에는 limit(5000)이 1000에서 잘렸다)
  type RQ = { order_assignee_id: string }
  const reqQ = (with709: boolean) => fetchAllRows<RQ>((f, t) => {
    const q = admin.from('erp_consultations').select('order_assignee_id')
      .eq('status', '진행중').not('order_assignee_id', 'is', null)
    return (with709 ? q.is('deleted_at', null) : q).order('id').range(f, t) as unknown as PromiseLike<{ data: RQ[] | null; error: { message: string } | null }>
  })
  let reqRes = await reqQ(true)
  if ('error' in reqRes && /deleted_at/i.test(reqRes.error)) reqRes = await reqQ(false)
  if (!('error' in reqRes)) for (const r of reqRes.data) bump(r.order_assignee_id, 'req')

  // 진행 중 주문 = 발주가 끝나지 않은 주문. 발주 완료는 저장된 값이 아니라 품목 · 발주서 대조로 계산하므로 주문은 전부 읽는다
  // (사용자 결정 2026-11-30: 기간 제한 대신 완료 주문 제외 — 오래된 미완료 주문도 빠지지 않게)
  type OR = { id: string; created_by_employee_id: string }
  const ordRes = await fetchAllRows<OR>((f, t) => admin.from('erp_orders').select('id, created_by_employee_id')
    .eq('source', 'direct').is('canceled_at', null).not('created_by_employee_id', 'is', null).order('id').range(f, t) as unknown as PromiseLike<{ data: OR[] | null; error: { message: string } | null }>)
  const list = 'error' in ordRes ? [] : ordRes.data
  const po = await loadPoStatusMap(admin, list.map(o => o.id))
  for (const o of list) if (po.get(o.id) !== 'full') bump(o.created_by_employee_id, 'orders')
  return out
}
