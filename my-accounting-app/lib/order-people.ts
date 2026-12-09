// 주문내역 '진행 / 요청 / 담당' (2026-12-02 사용자 결정 — 시안 docs/mockups/주문내역_진행요청담당_시안.html)
//  - 진행 = 주문을 진행(저장)한 직원: erp_orders.staff_name (저장 때 기록)
//  - 요청 = 상담일지에서 '주문 진행 요청'을 보낸 직원(erp_consultations.order_requested_by — 전달 · 재요청해도 처음 요청한 사람, 711)
//           → 요청 없이 전환한 주문은 상담일지 작성자(employee_id) → 상담일지 없이 입력한 주문은 진행한 직원
//  - 담당 = 주문서에서 고른 상담자(고객의 다올 담당, 주문 당시 값): 품목 channel · counselor_employee_id — 읽는 쪽이 이미 갖고 있다
// 같은 사람이어도 세 칸 모두 반복 표기. 목록 API · 엑셀이 이 파일 하나를 쓴다.
import type { SupabaseClient } from '@supabase/supabase-js'

const CHUNK = 150

/** 주문 id → 요청한 직원 이름 (규칙대로 폴백까지 끝낸 값) */
export async function loadOrderRequesters(
  admin: SupabaseClient,
  orders: { id: string; consultation_id?: string | null; staff_name?: string | null }[],
): Promise<Map<string, string | null>> {
  const consultIds = Array.from(new Set(orders.map(o => o.consultation_id).filter((v): v is string => !!v)))
  const byConsult = new Map<string, { requested_by: string | null; writer: string | null }>()
  for (let i = 0; i < consultIds.length; i += CHUNK) {
    const ids = consultIds.slice(i, i + CHUNK)
    let res = await admin.from('erp_consultations').select('id, employee_id, order_requested_by').in('id', ids)
    if (res.error && /order_requested_by/.test(res.error.message)) {
      res = await admin.from('erp_consultations').select('id, employee_id').in('id', ids) as typeof res   // 705 미적용
    }
    for (const c of (res.data ?? []) as { id: string; employee_id: string | null; order_requested_by?: string | null }[]) {
      byConsult.set(c.id, { requested_by: c.order_requested_by ?? null, writer: c.employee_id ?? null })
    }
  }
  const empIds = Array.from(new Set(Array.from(byConsult.values()).flatMap(c => [c.requested_by, c.writer]).filter((v): v is string => !!v)))
  const empName = new Map<string, string>()
  for (let i = 0; i < empIds.length; i += CHUNK) {
    const { data } = await admin.from('employees').select('id, name').in('id', empIds.slice(i, i + CHUNK))
    for (const e of data ?? []) empName.set(e.id as string, e.name as string)
  }
  const out = new Map<string, string | null>()
  for (const o of orders) {
    const c = o.consultation_id ? byConsult.get(o.consultation_id) : undefined
    const id = c ? (c.requested_by ?? c.writer) : null
    out.set(o.id, (id ? empName.get(id) : null) ?? o.staff_name ?? null)
  }
  return out
}
