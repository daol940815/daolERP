import type { SupabaseClient } from '@supabase/supabase-js'

// 매출처 삭제 가드 (2026-12-17) — 연결된 데이터가 있으면 지우지 않는다(비활성으로).
// 매출처 관리의 삭제(/api/vendor-hub/[vendorId] DELETE)와 ERP 별칭 화면의 "거래처 삭제"(/api/vendors/[id] DELETE)가 함께 쓰는 한 곳.
// vendors 삭제는 담당자 배정 · 지점 담당을 CASCADE 로 지우고 주문 · 상담 · 별칭의 연결을 비운다 — 2026-12-16 점검에서 가드가 없는 것을 확인.
// 담당직원은 지금 담당 중인 배정만 센다(2026-12-29 사용자 결정) — 해제된 배정(ended_at)은 화면에 보이지도 지울 수도 없어
// "담당직원 0명"인데 삭제가 막혔다. 해제된 기록은 매출처를 지울 때 CASCADE 로 함께 지워진다.
export async function vendorLinkedCounts(admin: SupabaseClient, vendorId: string): Promise<Record<string, number>> {
  const count = async (table: string, activeOnly = false) => {
    let q = admin.from(table).select('id', { count: 'exact', head: true }).eq('vendor_id', vendorId)
    if (activeOnly) q = q.is('ended_at', null)
    const { count: n, error, status } = await q
    if (error && status === 404) return 0   // 없는 표(미적용 환경)
    // 세지 못했으면 '연결 없음'으로 보지 않는다 — 삭제는 되돌릴 수 없다
    if (error) throw new Error(`연결 검사 실패(${table}) — 잠시 뒤 다시 시도하세요. ${error.message}`.trim())
    return n ?? 0
  }
  const [aliases, orders, consults, taxInvoices, journal, transactions, assignments, staff, links] = await Promise.all([
    count('erp_vendor_aliases'), count('erp_orders'), count('erp_consultations'),
    count('tax_invoices'), count('journal_lines'), count('transactions'),
    count('contact_assignments'), count('vendor_staff', true), count('contact_name_links'),
  ])
  const all = { 주문별칭: aliases, 주문: orders, 상담: consults, 계산서: taxInvoices, 분개: journal, 통장거래: transactions, 담당자배정: assignments, 담당직원: staff, 표기연결: links }
  return Object.fromEntries(Object.entries(all).filter(([, n]) => n > 0))
}
