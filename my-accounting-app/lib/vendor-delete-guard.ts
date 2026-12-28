import type { SupabaseClient } from '@supabase/supabase-js'

// 매출처 삭제 가드 (2026-12-17) — 연결된 데이터가 있으면 지우지 않는다(비활성으로).
// 매출처 관리의 삭제(/api/vendor-hub/[vendorId] DELETE)와 같은 기준을 ERP 별칭 화면의 "거래처 삭제"(/api/vendors/[id] DELETE)에도 쓴다.
// vendors 삭제는 담당자 배정 · 지점 담당을 CASCADE 로 지우고 주문 · 상담 · 별칭의 연결을 비운다 — 2026-12-16 점검에서 가드가 없는 것을 확인.
export async function vendorLinkedCounts(admin: SupabaseClient, vendorId: string): Promise<Record<string, number>> {
  const count = async (table: string, col: string) => {
    const { count: n, error } = await admin.from(table).select('id', { count: 'exact', head: true }).eq(col, vendorId)
    return error ? 0 : n ?? 0   // 없는 표(미적용 환경)는 0
  }
  const [aliases, orders, consults, taxInvoices, journal, transactions, assignments, staff, links] = await Promise.all([
    count('erp_vendor_aliases', 'vendor_id'), count('erp_orders', 'vendor_id'), count('erp_consultations', 'vendor_id'),
    count('tax_invoices', 'vendor_id'), count('journal_lines', 'vendor_id'), count('transactions', 'vendor_id'),
    count('contact_assignments', 'vendor_id'), count('vendor_staff', 'vendor_id'), count('contact_name_links', 'vendor_id'),
  ])
  const all = { 주문별칭: aliases, 주문: orders, 상담: consults, 계산서: taxInvoices, 분개: journal, 통장거래: transactions, 담당자배정: assignments, 담당직원: staff, 표기연결: links }
  return Object.fromEntries(Object.entries(all).filter(([, n]) => n > 0))
}
