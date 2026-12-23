import { NextRequest, NextResponse } from 'next/server'
import { createAdminClient } from '@/lib/supabase-server'
import { getCurrentUser } from '@/lib/user-role'
import { ROSTER_BUCKET, is712Missing, without712 } from '@/lib/delivery-roster'
import { is714Missing, without714 } from '@/lib/delivery-roster'
import { keepSenderPhone } from '@/lib/roster-sender'

export const dynamic = 'force-dynamic'

// 명단 줄 편집 (여러 품목 명단 창 — 미연결 줄에 품목 줄 고르기 등) / 명단 삭제
// PATCH { rows: [{ id?, seq, recipient_name, phone, zip, addr1, addr2, item_name_raw, line_key, item_name, product_id, item_code, quantity, memo, sender_name }],
//         deleted: [id], order_id? }
//   품목 줄은 화면이 고른 값(line_key · 상품명)을 그대로 저장한다. line_key 를 비우면 미연결.
// DELETE → 명단과 줄 전부 삭제 (원본 파일 포함)

type Row = Record<string, unknown>
const t = (v: unknown) => { const s = String(v ?? '').trim(); return s || null }
const uuid = (v: unknown) => { const s = t(v); return s && /^[0-9a-f-]{36}$/i.test(s) ? s : null }

export async function PATCH(req: NextRequest, { params }: { params: { id: string } }) {
  const me = await getCurrentUser()
  if (!me) return NextResponse.json({ error: '로그인이 필요합니다.' }, { status: 401 })
  const admin = createAdminClient()
  const { data: roster } = await admin.from('erp_delivery_rosters').select('*').eq('id', params.id).maybeSingle()
  if (!roster) return NextResponse.json({ error: '명단을 찾을 수 없습니다.' }, { status: 404 })

  const body = await req.json().catch(() => ({})) as { rows?: Row[]; deleted?: string[]; order_id?: string | null }

  if (body.deleted?.length) {
    const { error } = await admin.from('erp_delivery_roster_rows').delete().in('id', body.deleted).eq('roster_id', params.id)
    if (error) return NextResponse.json({ error: error.message }, { status: 500 })
  }

  const upserts = (body.rows ?? []).map((r, i) => {
    const qty = Number(r.quantity)
    const lineKey = uuid(r.line_key)
    return {
      ...(t(r.id) ? { id: String(r.id) } : {}),
      roster_id: params.id,
      seq: Number(r.seq) || i + 1,
      recipient_name: t(r.recipient_name), phone: t(r.phone), zip: t(r.zip),
      addr1: t(r.addr1), addr2: t(r.addr2),
      item_name_raw: t(r.item_name_raw),
      line_key: lineKey,
      product_id: lineKey ? uuid(r.product_id) : null, item_code: lineKey ? t(r.item_code) : null,
      item_name: lineKey ? t(r.item_name) : null,
      quantity: Number.isFinite(qty) && qty > 0 ? Math.round(qty) : 1,
      memo: t(r.memo), sender_name: t(r.sender_name), sender_phone: keepSenderPhone(r.sender_phone),
      // 새 줄의 주문 연결: 주문 명단이면 그 주문, 상담 명단이면 화면이 보낸 order_id(주문 화면에서 추가 시)
      ...(t(r.id) ? {} : { order_id: (roster.order_id as string | null) ?? uuid(body.order_id) }),
    }
  })
  if (upserts.length) {
    let { error } = await admin.from('erp_delivery_roster_rows').upsert(upserts, { onConflict: 'id' })
    // 714 미적용 — 발송인 연락처 없이 다시
    if (error && is714Missing(error.message)) {
      ;({ error } = await admin.from('erp_delivery_roster_rows').upsert(upserts.map(r => without714(r)), { onConflict: 'id' }))
    }
    if (error && is712Missing(error.message)) {
      ;({ error } = await admin.from('erp_delivery_roster_rows').upsert(
        upserts.map(r => without712(r)), { onConflict: 'id' }))
    }
    if (error) return NextResponse.json({ error: error.message }, { status: 500 })
  }
  await admin.from('erp_delivery_rosters').update({ updated_at: new Date().toISOString() }).eq('id', params.id)
  return NextResponse.json({ ok: true })
}

export async function DELETE(_req: NextRequest, { params }: { params: { id: string } }) {
  const me = await getCurrentUser()
  if (!me) return NextResponse.json({ error: '로그인이 필요합니다.' }, { status: 401 })
  const admin = createAdminClient()
  const { data: roster } = await admin.from('erp_delivery_rosters').select('id, storage_path').eq('id', params.id).maybeSingle()
  if (!roster) return NextResponse.json({ error: '명단을 찾을 수 없습니다.' }, { status: 404 })
  const { data: files } = await admin.from('erp_delivery_roster_files').select('storage_path').eq('roster_id', params.id)
  const paths = [roster.storage_path, ...((files ?? []) as Row[]).map(f => f.storage_path)].filter(Boolean) as string[]
  if (paths.length) await admin.storage.from(ROSTER_BUCKET).remove(paths)
  const { error } = await admin.from('erp_delivery_rosters').delete().eq('id', params.id)
  if (error) return NextResponse.json({ error: error.message }, { status: 500 })
  return NextResponse.json({ ok: true })
}
