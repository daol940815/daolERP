// 발주서 발송 직후 완료 회신 창 (2026-12-15 사용자 결정 나안 — 자동 완료 아님, 회신은 사람이 보낸다)
//  발송(메일 · 수동 기록)이 성공한 뒤, 그 주문이 회신 대상이고 발주가 모두 끝났으면(발주완료 = 발송까지, 수정본 미발송 없음) 화면에 회신 창을 띄우게 알려 준다.
//   - 회신 대기 → 기본 '완료'
//   - 이미 회신했는데 다시 발송(고객 요청 · 품목 · 수량 오기재로 발주서를 고쳐 재발송) → 기본 '완료(변경 있음)' — 요청자에게 바뀐 점을 알리게.
//     바뀐 것이 없으면(같은 발주서를 다시 보냄 등) 창을 닫으면 된다.
//  orders-portal-list 가 order-reply 를 불러오므로 서로 불러오지 않게 따로 둔다.
import type { SupabaseClient } from '@supabase/supabase-js'
import { loadPoStatusMap } from './orders-portal-list'
import { loadReplyMap, type ReplyState } from './order-reply'

export interface ReplyPrompt {
  order_id: string
  order_no: string | null
  state: ReplyState                 // 지금 회신 상태 — waiting 이면 첫 회신
  recipients: string[]              // 받는 사람 이름
  suggest: 'done' | 'changed'
}

export async function replyPromptAfterSend(admin: SupabaseClient, orderId: string | null | undefined): Promise<ReplyPrompt | null> {
  if (!orderId) return null
  const info = (await loadReplyMap(admin, [orderId])).get(orderId)
  if (!info) return null   // 회신 대상 아님(요청자 = 입력자 · 적용 전 주문 · 받는 사람 계정 없음 등)
  if ((await loadPoStatusMap(admin, [orderId])).get(orderId) !== 'full') return null   // 아직 보낼 발주서가 남음
  const [{ data: o }, { data: emps }] = await Promise.all([
    admin.from('erp_orders').select('order_no').eq('id', orderId).maybeSingle(),
    info.recipients.length ? admin.from('employees').select('id, name').in('id', info.recipients) : Promise.resolve({ data: [] as { id: string; name: string }[] }),
  ])
  return {
    order_id: orderId,
    order_no: (o?.order_no as string | null) ?? null,
    state: info.state,
    recipients: ((emps ?? []) as { name: string }[]).map(e => e.name).filter(Boolean),
    suggest: info.state === 'waiting' ? 'done' : 'changed',
  }
}
