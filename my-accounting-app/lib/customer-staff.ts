import type { SupabaseClient } from '@supabase/supabase-js'

// ── 고객별 다올 담당 (112, 2026-11-05 사용자 확정) ─────────────────────
// "데이터는 무조건 은행 - 지점 - 고객의 담당자가 기입되어야 해"
//  - 원본 = contact_assignments.staff_employee_id (현재 배정 = ended_at IS NULL) 한 곳
//  - 주문의 상담자 = 그 지점 · 고객의 다올 담당. 지점 담당(vendor_staff)으로 대신 채우지 않는다
//  - 비어 있으면 주문 입력 시 고른 상담자를 자동 저장 (빈 경우만 — 기존 값은 덮어쓰지 않음)
//  - 사용자가 매출처(customer · both)에 고객을 직접 등록 · 배정할 때는 다올 담당 필수

export const STAFF_112_HINT = '112 마이그레이션(고객별 다올 담당)이 아직 적용되지 않았습니다. SQL 편집기에서 실행해주세요.'
export const STAFF_REQUIRED_MSG = '다올 담당(자사 영업 직원)을 선택해주세요. 은행 · 지점 · 고객마다 담당이 기입되어야 합니다.'

// 이 거래처가 매출처인지 (매입처 담당자에는 다올 담당을 받지 않는다)
export async function isSalesVendor(admin: SupabaseClient, vendorId: string): Promise<boolean> {
  const { data } = await admin.from('vendors').select('type').eq('id', vendorId).maybeSingle()
  return !data || data.type === 'customer' || data.type === 'both'
}

// 고객 등록 · 배정 요청의 다올 담당 검사 — 매출처면 필수. 반환: 저장할 값 또는 오류
export async function requireStaff(
  admin: SupabaseClient, vendorId: string, raw: unknown,
): Promise<{ staff: string | null } | { error: string }> {
  const staff = typeof raw === 'string' && raw ? raw : null
  if (staff) return { staff }
  return (await isSalesVendor(admin, vendorId)) ? { error: STAFF_REQUIRED_MSG } : { staff: null }
}

// 주문 저장 시: 고객 다올 담당이 비어 있으면 상담자로 채운다 (있으면 그대로)
export async function fillCustomerStaffIfEmpty(
  admin: SupabaseClient, vendorId: string | null | undefined, contactId: string | null | undefined, employeeId: string | null | undefined,
): Promise<void> {
  if (!vendorId || !contactId || !employeeId) return
  await admin.from('contact_assignments')
    .update({ staff_employee_id: employeeId })
    .eq('vendor_id', vendorId).eq('contact_id', contactId)
    .is('ended_at', null).is('staff_employee_id', null)
    .then(() => null, () => null)
}

// ── 지점 담당직원(vendor_staff) 자동 지정 — 담당직원이 한 명도 없는 매출처만 (2026-12-31 사용자 지시) ──────
// "상담일지 혹은 주문서 작성시 담당직원이 없는 매출처일 경우 기재된 담당직원이 저장되게"
//   전에는 주문 저장이 고객별 다올 담당(contact_assignments)만 채웠다(개인 고객 매출처만 지점 담당까지 — lib/individual-customer.ts).
//   그래서 주문서에 다올담당을 적어도 매출처 관리 목록의 '담당직원' 칸은 비어 있었다.
//   - 주문 저장: 주문서의 다올담당 → 그 매출처의 주담당(현재 담당직원이 0명일 때만 — 한 명이라도 있으면 건드리지 않는다)
//   - 상담일지 저장: 상담일지에는 다올담당 칸이 없다 → 고른 고객의 다올 담당이 있으면 그 직원(작성자는 쓰지 않는다 — 2026-11-05 "상담자는 작성자가 아니다")
// 반환: 지정했으면 true. 실패는 조용히 넘긴다(주문 · 상담 저장을 막지 않는다).
const OWN_COMPANY = '다올커머스'   // lib/po-form.ts COMPANY_NAME 과 같은 값
export const isOwnCompanyVendor = (name: string | null | undefined) => (name ?? '').replace(/\s+/g, '').startsWith(OWN_COMPANY)
export async function fillVendorStaffIfEmpty(
  admin: SupabaseClient, vendorId: string | null | undefined, employeeId: string | null | undefined,
): Promise<boolean> {
  if (!vendorId || !employeeId) return false
  try {
    const { data: v } = await admin.from('vendors').select('type, status, name').eq('id', vendorId).maybeSingle()
    if (!v || v.status === 'merged' || !(v.type === 'customer' || v.type === 'both')) return false
    // 자사 매출처(다올커머스 — 내부 주문)는 주문마다 다올담당이 달라 한 사람을 담당으로 박지 않는다
    //   (2026-12-31 조회: 주문 31건에 다올담당 8명). 필요하면 매출처 상세에서 사람이 지정한다.
    if (isOwnCompanyVendor(v.name as string | null)) return false
    const { data: cur, error } = await admin.from('vendor_staff').select('id').eq('vendor_id', vendorId).is('ended_at', null).limit(1)
    if (error || cur?.length) return false
    const { data: e } = await admin.from('employees').select('id, is_active').eq('id', employeeId).maybeSingle()
    if (!e || e.is_active === false) return false   // 퇴사 · 비활성 직원은 담당으로 넣지 않는다
    const { error: ie } = await admin.from('vendor_staff').insert({
      vendor_id: vendorId, employee_id: employeeId, is_primary: true,
      started_at: new Date().toISOString().slice(0, 10), memo: '주문 · 상담 입력 때 자동 지정(담당직원 없던 매출처)',
    })
    return !ie
  } catch { return false }
}

// 이 지점 · 고객의 다올 담당(현재 소속) — 상담일지 저장 때 지점 담당직원을 채울 근거
export async function customerStaffOf(
  admin: SupabaseClient, vendorId: string | null | undefined, contactId: string | null | undefined,
): Promise<string | null> {
  if (!vendorId || !contactId) return null
  const { data, error } = await admin.from('contact_assignments').select('staff_employee_id')
    .eq('vendor_id', vendorId).eq('contact_id', contactId).is('ended_at', null).not('staff_employee_id', 'is', null).limit(1)
  if (error) return null
  return ((data ?? [])[0]?.staff_employee_id as string | undefined) ?? null
}
