import { NextRequest, NextResponse } from 'next/server'
import { createAdminClient } from '@/lib/supabase-server'
import { recalcInvoiceStatus } from '@/lib/tax-invoice-payments.server'

export const dynamic = 'force-dynamic'

// POST /api/tax-invoices/unpair — body: { ids: [원 계산서, 취소 계산서] } (2026-12-21 사용자 요청 — 취소쌍 상계 해제)
//  두 장을 함께 푼다: '취소발행 상계…' 메모를 지우고, 수동 확인 표시를 끄고, 상태를 붙은 입금 기준으로 다시 계산한다(입금 없으면 미확인).
//  결제 확인의 취소 확정으로 만든 쌍(주문 연결에 취소 짝 — 1305)은 여기서 풀지 않는다 — 주문 쪽 연결과 어긋나기 때문.
//  원본 칸(금액 · 날짜 · 거래처)과 입금 연결은 건드리지 않는다. 분개 영향 없음(메모 · 상태만).
export async function POST(req: NextRequest) {
  const admin = createAdminClient()
  const body = await req.json().catch(() => null) as { ids?: string[] } | null
  const ids = Array.from(new Set((body?.ids ?? []).filter(x => typeof x === 'string' && x)))
  if (!ids.length || ids.length > 2) return NextResponse.json({ error: '풀 계산서를 지정하세요(한 쌍).' }, { status: 400 })

  const { data: invs, error } = await admin.from('tax_invoices').select('id, total_amount, payment_memo').in('id', ids)
  if (error) return NextResponse.json({ error: error.message }, { status: 500 })
  if ((invs ?? []).length !== ids.length) return NextResponse.json({ error: '계산서를 찾을 수 없습니다. 화면을 새로 고쳐 주세요.' }, { status: 404 })
  if (!(invs ?? []).some(v => String(v.payment_memo ?? '').startsWith('취소발행 상계'))) {
    return NextResponse.json({ error: '상계 처리 기록(메모)이 없는 계산서입니다.' }, { status: 400 })
  }
  // 결제 확인 취소 확정으로 만든 쌍은 막는다
  for (const col of ['tax_invoice_id', 'cancels_invoice_id'] as const) {
    const { data: links, error: le } = await admin.from('erp_order_invoices').select('id').not('cancels_invoice_id', 'is', null).in(col, ids).limit(1)
    if (!le && links?.length) return NextResponse.json({ error: '결제 확인의 취소 확정으로 주문에 연결된 쌍이라 여기서 풀 수 없습니다. ERP 담당에게 요청해 주세요.' }, { status: 400 })
  }

  for (const v of invs ?? []) {
    const patch: Record<string, unknown> = {}
    if (String(v.payment_memo ?? '').startsWith('취소발행 상계')) patch.payment_memo = null
    const { error: me } = await admin.from('tax_invoices').update({ ...patch, payment_manual: false }).eq('id', v.id)
    if (me) {   // 1302 전(payment_manual 칸 없음)
      if (Object.keys(patch).length) await admin.from('tax_invoices').update(patch).eq('id', v.id)
      await admin.from('tax_invoices').update({ payment_status: 'unmatched' }).eq('id', v.id)
    }
    await recalcInvoiceStatus(admin, v.id as string)
  }
  return NextResponse.json({ ok: true, count: (invs ?? []).length })
}
