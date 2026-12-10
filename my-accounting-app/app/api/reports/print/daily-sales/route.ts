import { NextRequest, NextResponse } from 'next/server'
import { createAdminClient } from '@/lib/supabase-server'
import { getCurrentUser } from '@/lib/user-role'
import { can } from '@/lib/permissions'
import { kstToday } from '@/lib/orders-portal'
import {
  buildDailySales, prevBizRange, yesterdayOf, type DailySalesReport,
} from '@/lib/report-daily-sales'
import { buildDailySalesXlsx } from '@/lib/report-daily-sales-xlsx'

export const dynamic = 'force-dynamic'
export const maxDuration = 60

// GET /api/reports/print/daily-sales?from=&to=[&format=xlsx] — 보고자료 출력 › 일일 매출정산 (docs/report-print-track.md)
// 주문 · 발주 조회 권한(미들웨어) + 아르바이트 제외(매입가 · 마진이 보임). 날짜가 없으면 전 영업일 기간.

const DATE = /^\d{4}-\d{2}-\d{2}$/

export async function GET(req: NextRequest) {
  const me = await getCurrentUser()
  if (!me) return NextResponse.json({ error: '로그인이 필요합니다.' }, { status: 401 })
  if (!can(me, 'orders', 'view'))
    return NextResponse.json({ error: '주문 · 발주 조회 권한이 필요합니다. 마스터 계정(경영지원팀)에 요청하세요.' }, { status: 403 })
  if (me.employmentType === 'parttime')
    return NextResponse.json({ error: '매입가 · 마진이 들어 있어 아르바이트 계정은 볼 수 없습니다.' }, { status: 403 })

  const admin = createAdminClient()
  const sp = new URL(req.url).searchParams
  const today = kstToday()
  const { data: hols } = await admin.from('attendance_holidays').select('holiday_date, name')
    .gte('holiday_date', `${Number(today.slice(0, 4)) - 1}-12-01`).lte('holiday_date', today)
  const holidays: Record<string, string> = {}
  for (const h of hols ?? []) holidays[h.holiday_date as string] = (h.name as string) ?? ''
  const prevBiz = prevBizRange(today, holidays)
  const yesterday = yesterdayOf(today)

  let from = sp.get('from') ?? ''
  let to = sp.get('to') ?? ''
  if (!DATE.test(from) || !DATE.test(to)) { from = prevBiz.from; to = prevBiz.to }
  if (from > to) [from, to] = [to, from]
  if (Date.parse(to) - Date.parse(from) > 31 * 86400000)
    return NextResponse.json({ error: '기간은 한 달(31일) 안으로 골라 주세요.' }, { status: 400 })

  const rep = await buildDailySales(admin, from, to)
  if ('error' in rep) return NextResponse.json({ error: rep.error }, { status: 500 })

  if (sp.get('format') === 'xlsx') return xlsxResponse(rep)
  return NextResponse.json({ ...rep, presets: { yesterday, prevBiz }, today })
}

// ── 엑셀 (옛 엑셀 양식과 같게 — lib/report-daily-sales-xlsx.ts) ──
async function xlsxResponse(rep: DailySalesReport) {
  const buf = await buildDailySalesXlsx(rep)
  const filename = encodeURIComponent(`매입매출현황표_${rep.from === rep.to ? rep.to : `${rep.from}_${rep.to}`}.xlsx`)
  return new NextResponse(new Uint8Array(buf), {
    headers: {
      'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      'Content-Disposition': `attachment; filename*=UTF-8''${filename}`,
    },
  })
}
