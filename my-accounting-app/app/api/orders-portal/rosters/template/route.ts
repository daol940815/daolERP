import { NextRequest, NextResponse } from 'next/server'
import { getCurrentUser } from '@/lib/user-role'
import { buildRosterTemplate } from '@/lib/delivery-roster'
import { COMPANY_TEL } from '@/lib/po-form'

export const dynamic = 'force-dynamic'

// 배송명단 양식 받기 — 발주서 배송명단 시트와 같은 양식 (712)
//  ?item=제품명 &qty=수량 &kind=지점|개별|샘플 &sender=보내는분 명의 &season=주문시기 — 품목 줄에서 받으면 미리 채워 준다(저장 전 문서도 가능)
//  발송인: 명의가 있으면 그 값, 없으면 주문시기 상시(또는 없음) = 다올커머스 · 명절 = 빈칸 (2026-12-11)
export async function GET(req: NextRequest) {
  const me = await getCurrentUser()
  if (!me) return NextResponse.json({ error: '로그인이 필요합니다.' }, { status: 401 })
  const sp = req.nextUrl.searchParams
  const item = (sp.get('item') ?? '').trim().slice(0, 200) || null
  const sender = (sp.get('sender') ?? '').trim().slice(0, 100)
  const buf = await buildRosterTemplate({
    sender, tel: COMPANY_TEL, item, quantity: Number(sp.get('qty')) || 1, individual: sp.get('kind') === '개별',
    season: (sp.get('season') ?? '').trim().slice(0, 20) || null,
  })
  const fileName = item ? `배송명단_${item.replace(/[\\/:*?"<>|]/g, '_')}.xlsx` : '배송명단 양식.xlsx'
  return new NextResponse(new Uint8Array(buf), {
    headers: {
      'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      'Content-Disposition': `attachment; filename*=UTF-8''${encodeURIComponent(fileName)}`,
    },
  })
}
