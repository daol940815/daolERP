import { NextRequest, NextResponse } from 'next/server'
import { createAdminClient } from '@/lib/supabase-server'
import { fetchAllRows } from '@/lib/fetch-all-rows'

export const dynamic = 'force-dynamic'

// GET /api/erp-aliases?type=customer|purchase&unmatched=true&vendorId=
export async function GET(req: NextRequest) {
  const admin = createAdminClient()
  const { searchParams } = new URL(req.url)

  const type      = searchParams.get('type')
  const unmatched = searchParams.get('unmatched')
  const vendorId  = searchParams.get('vendorId')

  const run = (withPoFlags: boolean) => fetchAllRows<Record<string, unknown>>((from, to) => {
    let query = admin
      .from('erp_vendor_aliases')
      .select((withPoFlags
        ? '*, vendors(id, name, biz_number, type, contact_name, contact_phone, email, note, match_aliases, card_numbers, is_active, uses_custom_po, po_use_sale_price)'
        : '*, vendors(id, name, biz_number, type, contact_name, contact_phone, email, note, match_aliases, card_numbers, is_active)') as string)
      .order('erp_name')
    if (type === 'customer' || type === 'purchase') query = query.eq('alias_type', type)
    if (unmatched === 'true') query = query.is('vendor_id', null)
    if (vendorId) query = query.eq('vendor_id', vendorId)
    return query.range(from, to) as unknown as PromiseLike<{ data: Record<string, unknown>[] | null; error: { message: string } | null }>
  })
  // 발주 관련 플래그(507 uses_custom_po·509 po_use_sale_price)는 미적용 환경이면 없이 재조회
  let result = await run(true)
  if ('error' in result && /uses_custom_po|po_use_sale_price/i.test(result.error)) result = await run(false)
  if ('error' in result) return NextResponse.json({ error: result.error }, { status: 500 })

  return NextResponse.json({ data: result.data })
}

// PATCH /api/erp-aliases — body: { id, vendor_id?, payment_term? }
export async function PATCH(req: NextRequest) {
  const admin = createAdminClient()
  const body  = await req.json().catch(() => ({}))

  const id = body.id as string | undefined
  if (!id) return NextResponse.json({ error: 'id가 필요합니다.' }, { status: 400 })

  const patch: Record<string, unknown> = {}
  if ('vendor_id' in body)    patch.vendor_id = body.vendor_id
  if ('payment_term' in body) patch.payment_term = body.payment_term

  if (!Object.keys(patch).length) {
    return NextResponse.json({ error: '수정할 필드가 없습니다.' }, { status: 400 })
  }

  // 매출처 주문 표기의 연결 가드(2026-12-17): 이미 매출처에 붙어 있고 주문 · 선결제 원장이 달린 표기는 여기서 풀거나 바꿀 수 없다.
  //   풀면 그 주문이 어느 매출처 집계에도 안 잡히고(2026-12-16 실제 발생), 다른 매출처로 바꾸면 미수 · 선결제 잔액이 말없이 넘어간다.
  //   옮기기는 매출처 상세 › 이름 · 연결(미리보기 + 사유 + 이력, lib/vendor-names.ts)에서 한다. 처음 연결(미연결 → 매출처) · 주문 없는 표기 · 매입처 표기는 그대로.
  if ('vendor_id' in body) {
    const { data: cur } = await admin.from('erp_vendor_aliases').select('alias_type, erp_name, vendor_id').eq('id', id).maybeSingle()
    if (cur?.alias_type === 'customer' && cur.vendor_id && (body.vendor_id ?? null) !== cur.vendor_id) {
      const [o, p] = await Promise.all([
        admin.from('erp_orders').select('id', { count: 'exact', head: true }).eq('customer_alias_id', id),
        admin.from('erp_prepayments').select('id', { count: 'exact', head: true }).eq('alias_id', id),
      ])
      const orders = o.error ? 0 : o.count ?? 0
      const ledger = p.error ? 0 : p.count ?? 0
      if (orders || ledger) {
        const attached = [orders ? `주문 ${orders}건` : '', ledger ? `선결제 원장 ${ledger}줄` : ''].filter(Boolean).join(' · ')
        return NextResponse.json({
          error: body.vendor_id
            ? `'${cur.erp_name}'에는 ${attached}이 붙어 있어 여기서 매출처를 바꿀 수 없습니다 — 매출처 상세 › 이름 · 연결 › "다른 매출처로 옮기기"를 쓰세요(넘어가는 주문 · 선결제 잔액을 보여 주고 사유를 남깁니다).`
            : `'${cur.erp_name}'에는 ${attached}이 붙어 있어 연결을 풀 수 없습니다 — 풀면 그 주문이 어느 매출처 집계에도 잡히지 않습니다. 잘못 붙은 것이면 매출처 상세 › 이름 · 연결 › "다른 매출처로 옮기기"를 쓰세요.`,
        }, { status: 409 })
      }
    }
  }

  const { data, error } = await admin
    .from('erp_vendor_aliases')
    .update(patch)
    .eq('id', id)
    .select('*, vendors(id, name, biz_number, type, contact_name, contact_phone, email, note, match_aliases, card_numbers, is_active)')
    .single()

  if (error) return NextResponse.json({ error: error.message }, { status: 500 })

  return NextResponse.json({ data })
}
