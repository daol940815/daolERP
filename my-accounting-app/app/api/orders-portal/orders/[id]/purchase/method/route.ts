import { NextRequest, NextResponse } from 'next/server'
import { createAdminClient } from '@/lib/supabase-server'
import { getCurrentUser } from '@/lib/user-role'
import { isOrderMethod } from '@/lib/order-method'

export const dynamic = 'force-dynamic'

// 주문 상세 발주 칸 — 줄 단위 주문 방법 지정 · 구매(주문) 완료 체크 (1000, 품목관리 트랙 2026-12-02)
// POST { item_id, action: 'set_method', method: 'po'|'online'|'direct'|'none'|null, reason }
//        method null = 지정 해제(품목 · 규칙을 따름). 지정할 때는 사유 필수.
//      { item_id, action: 'mark_bought', done: boolean, memo? }
//        온라인 구매 · 발주서 없이 주문 품목의 완료 체크 — 누가 · 언제 남김, done false면 되돌림.
// 원본(품목 · 금액 · 수량)은 건드리지 않는 처리 정보만 쓴다. 미들웨어가 POST에 영업 · 주문 수정 권한을 요구.

const MIGRATION_HINT = '1000 마이그레이션(주문 방법)이 아직 적용되지 않았습니다. SQL 편집기에서 실행해주세요.'

export async function POST(req: NextRequest, { params }: { params: { id: string } }) {
  const me = await getCurrentUser()
  if (!me) return NextResponse.json({ error: '로그인이 필요합니다.' }, { status: 401 })
  const body = await req.json().catch(() => null) as {
    item_id?: string; action?: string; method?: string | null; reason?: string; done?: boolean; memo?: string
  } | null
  if (!body?.item_id) return NextResponse.json({ error: '품목이 필요합니다.' }, { status: 400 })
  const admin = createAdminClient()

  const { data: item, error: iErr } = await admin.from('erp_order_items')
    .select('id, order_id, is_canceled').eq('id', body.item_id).maybeSingle()
  if (iErr) return NextResponse.json({ error: iErr.message }, { status: 500 })
  if (!item || item.order_id !== params.id) return NextResponse.json({ error: '이 주문의 품목이 아닙니다.' }, { status: 400 })
  if (item.is_canceled) return NextResponse.json({ error: '취소된 품목입니다.' }, { status: 400 })
  const now = new Date().toISOString()

  let patch: Record<string, unknown>
  if (body.action === 'set_method') {
    const m = body.method ?? null
    if (m !== null && !isOrderMethod(m)) return NextResponse.json({ error: '알 수 없는 주문 방법입니다.' }, { status: 400 })
    const reason = (body.reason ?? '').trim()
    if (m !== null && !reason) return NextResponse.json({ error: '이 줄만 바꾸는 사유를 적어 주세요.' }, { status: 400 })
    patch = m === null
      ? { order_method: null, order_method_reason: null, order_method_by: me.employeeId ?? null, order_method_at: now }
      : { order_method: m, order_method_reason: reason, order_method_by: me.employeeId ?? null, order_method_at: now }
  } else if (body.action === 'mark_bought') {
    patch = body.done
      ? { bought_at: now, bought_by: me.employeeId ?? null, bought_memo: (body.memo ?? '').trim() || null }
      : { bought_at: null, bought_by: null, bought_memo: null }
  } else {
    return NextResponse.json({ error: '알 수 없는 조작입니다.' }, { status: 400 })
  }

  const { error } = await admin.from('erp_order_items').update(patch).eq('id', item.id)
  if (error) {
    const missing = /order_method|bought_/i.test(error.message)
    return NextResponse.json({ error: missing ? MIGRATION_HINT : error.message }, { status: missing ? 400 : 500 })
  }
  return NextResponse.json({ ok: true })
}
