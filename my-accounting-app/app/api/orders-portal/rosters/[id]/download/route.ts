import { NextRequest, NextResponse } from 'next/server'
import { createAdminClient } from '@/lib/supabase-server'
import { getCurrentUser } from '@/lib/user-role'
import { ROSTER_BUCKET, buildRosterExcel, lineLabel, normName, type RosterRowInput } from '@/lib/delivery-roster'
import { docSenderName, rosterCandidates } from '@/lib/delivery-roster-server'
import { COMPANY_TEL } from '@/lib/po-form'

export const dynamic = 'force-dynamic'

// 명단 받기 — 수령인 개인정보라 누가 언제 받았는지 기록한다 (erp_delivery_roster_downloads)
//  ?kind=excel   지금 명단을 발주서 배송명단 시트 양식으로 (&line_key= 한 품목 줄만, &order_id= 그 주문 줄만)
//  ?kind=original 올린 원본 (&file_id= 품목 줄 원본, 없으면 여러 품목 한 번에 올린 원본)
export async function GET(req: NextRequest, { params }: { params: { id: string } }) {
  const me = await getCurrentUser()
  if (!me) return NextResponse.json({ error: '로그인이 필요합니다.' }, { status: 401 })
  const admin = createAdminClient()
  const sp = new URL(req.url).searchParams
  const kind = sp.get('kind') === 'original' ? 'original' : 'excel'

  const { data: roster } = await admin.from('erp_delivery_rosters').select('*').eq('id', params.id).maybeSingle()
  if (!roster) return NextResponse.json({ error: '명단을 찾을 수 없습니다.' }, { status: 404 })

  if (kind === 'original') {
    let path = roster.storage_path as string | null
    let name = String(roster.file_name ?? 'roster.xlsx')
    const fileId = sp.get('file_id')
    if (fileId) {
      const { data: f } = await admin.from('erp_delivery_roster_files').select('file_name, storage_path')
        .eq('id', fileId).eq('roster_id', params.id).maybeSingle()
      if (!f) return NextResponse.json({ error: '원본 파일을 찾을 수 없습니다.' }, { status: 404 })
      path = f.storage_path as string; name = String(f.file_name)
    }
    if (!path) return NextResponse.json({ error: '원본 파일이 없는 명단입니다(직접 작성).' }, { status: 404 })
    await admin.from('erp_delivery_roster_downloads').insert({ roster_id: params.id, employee_id: me.employeeId, kind })
    const { data: blob, error } = await admin.storage.from(ROSTER_BUCKET).download(path)
    if (error || !blob) return NextResponse.json({ error: `다운로드 실패: ${error?.message ?? '파일 없음'}` }, { status: 500 })
    const buf = Buffer.from(await blob.arrayBuffer())
    return new NextResponse(new Uint8Array(buf), {
      headers: {
        'Content-Type': 'application/octet-stream',
        'Content-Disposition': `attachment; filename*=UTF-8''${encodeURIComponent(name)}`,
      },
    })
  }

  await admin.from('erp_delivery_roster_downloads').insert({ roster_id: params.id, employee_id: me.employeeId, kind })
  const lineKey = sp.get('line_key')
  const orderId = sp.get('order_id')
  let q = admin.from('erp_delivery_roster_rows').select('*').eq('roster_id', params.id).order('seq')
  if (lineKey) q = q.eq('line_key', lineKey)
  if (orderId) q = q.eq('order_id', orderId)
  const { data: rows } = await q.limit(5000)

  // 제품명: 같은 상품이 두 줄 이상이면 옵션까지 — 매입처가 받는 사람별 옵션을 알 수 있게
  const key = orderId ? { orderId } : { consultationId: roster.consultation_id as string | null, orderId: roster.order_id as string | null }
  const cands = await rosterCandidates(admin, key)
  const dup = new Set<string>()
  const seen = new Set<string>()
  for (const c of cands) { const k = normName(c.item_name); if (seen.has(k)) dup.add(k); seen.add(k) }
  const byLine = new Map(cands.filter(c => c.line_key).map(c => [c.line_key as string, c]))
  const labelOf = (r: RosterRowInput) => {
    const c = r.line_key ? byLine.get(r.line_key) : undefined
    if (!c) return r.item_name ?? r.item_name_raw ?? ''
    return dup.has(normName(c.item_name)) ? lineLabel(c) : c.item_name
  }
  const docSender = await docSenderName(admin, key)
  // 명의가 없을 때 발송인 = 그 품목의 주문시기(상시 = 다올커머스, 명절 = 빈칸 — 2026-12-11). 품목을 못 찾은 줄은 상시로 본다
  const seasonOf = (r: RosterRowInput) => (r.line_key ? byLine.get(r.line_key)?.order_season ?? null : null)
  const buf = await buildRosterExcel((rows ?? []) as unknown as RosterRowInput[], { docSender, tel: COMPANY_TEL, labelOf, seasonOf })
  return new NextResponse(new Uint8Array(buf), {
    headers: {
      'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      'Content-Disposition': `attachment; filename*=UTF-8''${encodeURIComponent('배송명단.xlsx')}`,
    },
  })
}
