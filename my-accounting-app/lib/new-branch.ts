// 주문내역 '신규 지점' (2026-12-03 사용자 결정 — 시안 docs/mockups/주문내역_신규지점_시안.html)
//  - 신규 지점 주문 = 그 매출처(vendor_id)의 첫 주문(취소 제외, 주문일 → 입력 시각 순으로 가장 이른 것)
//    **이고** 고객관리문서 매출이력(doc_sales_snapshot — 11-02 기준 과거 매출)에 그 매출처 기록이 없을 때. 첫 주문 1건에만.
//  - ERP 주문을 10-30에 전량 삭제하고 10-01부터 새로 쌓아서 '첫 주문'만으로는 오래된 지점도 신규가 된다 — 과거 매출 기록으로 거른다.
//    매출이력 1,601줄 중 지점 미연결 9줄(2026-12-03 확인) — 그 지점은 첫 주문에 신규로 잘못 나올 수 있다(매출처 허브에서 연결하면 사라짐).
//  - 판정은 전체 주문 기준(목록 기간 필터와 무관). 111 미적용이면 과거 매출 없음으로 보지 않고 아무것도 표시하지 않는다.
import type { SupabaseClient } from '@supabase/supabase-js'
import { fetchAllRows } from '@/lib/fetch-all-rows'

type Row = { id: string; vendor_id: string | null; order_date: string | null; created_at: string | null; canceled_at?: string | null }

export async function loadNewBranchOrderIds(admin: SupabaseClient): Promise<Set<string>> {
  const load = (cols: string) => fetchAllRows<Row>((pf, pt) =>
    admin.from('erp_orders').select(cols).not('vendor_id', 'is', null).range(pf, pt) as unknown as PromiseLike<{ data: Row[] | null; error: { message: string } | null }>)
  const [ordersRes, snapRes] = await Promise.all([
    (async () => {
      const r = await load('id, vendor_id, order_date, created_at, canceled_at')
      return 'error' in r ? load('id, vendor_id, order_date, created_at') : r   // 511 미적용
    })(),
    fetchAllRows<{ vendor_id: string | null }>((pf, pt) =>
      admin.from('doc_sales_snapshot').select('vendor_id').not('vendor_id', 'is', null).range(pf, pt)),
  ])
  if ('error' in ordersRes || 'error' in snapRes) return new Set()
  const hasHistory = new Set(snapRes.data.map(s => s.vendor_id as string))
  const first = new Map<string, Row>()
  const key = (o: Row) => `${o.order_date ?? ''}|${o.created_at ?? ''}`
  for (const o of ordersRes.data) {
    if (!o.vendor_id || o.canceled_at || hasHistory.has(o.vendor_id)) continue
    const cur = first.get(o.vendor_id)
    if (!cur || key(o) < key(cur)) first.set(o.vendor_id, o)
  }
  return new Set(Array.from(first.values()).map(o => o.id))
}
