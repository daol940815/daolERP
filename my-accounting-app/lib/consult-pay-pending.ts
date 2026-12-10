// 상담에서 정해 둔 결제 진행 요청(대기)이 쓰는 카드 (713) — lib/customer-cards.ts 의 임시 카드 파기가 읽는다(서로 불러오지 않게 따로 둠)
import type { SupabaseClient } from '@supabase/supabase-js'
import { cleanPayGroups } from '@/lib/consult-groups'

type Row = Record<string, unknown>

/** 대기 중인 결제 진행 요청(상담에서 정해 두고 아직 주문 전환 전)이 쓰는 카드 — '이번 결제에만 사용' 카드를 그동안 파기하지 않는다(1318 예외, 2026-12-10 사용자 결정) */
export async function pendingPayCardIds(admin: SupabaseClient): Promise<Set<string>> {
  const out = new Set<string>()
  const { data, error } = await admin.from('erp_consultations').select('card_id, pay_groups, deleted_at')
    .eq('status', '진행중').neq('pay_groups', '[]').limit(1000)
  if (error) return out   // 713 미적용 등 — 예외 없음(기존 규칙대로 파기)
  for (const c of (data ?? []) as Row[]) {
    if (c.deleted_at) continue
    for (const e of cleanPayGroups(c.pay_groups)) {
      if (!e.pay_request || e.sent || e.order_id) continue
      const id = e.own ? e.card_id : (c.card_id as string | null)
      if (id) out.add(id)
    }
  }
  return out
}
