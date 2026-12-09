import { NextRequest, NextResponse } from 'next/server'
import ExcelJS from 'exceljs'
import { createAdminClient } from '@/lib/supabase-server'
import { getCurrentUser } from '@/lib/user-role'
import { can } from '@/lib/permissions'
import { kstToday } from '@/lib/orders-portal'
import {
  FLAG_LABEL, buildDailySales, marginOf, prevBizRange, yesterdayOf,
  type DailyLine, type DailySalesReport, type Sum,
} from '@/lib/report-daily-sales'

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

  if (sp.get('format') === 'xlsx') return xlsxResponse(rep, me.employeeName ?? '')
  return NextResponse.json({ ...rep, presets: { yesterday, prevBiz }, today, writer: me.employeeName ?? '' })
}

// ── 엑셀 ────────────────────────────────────────────────
const pct = (s: Sum) => marginOf(s.sales, s.cost)

async function xlsxResponse(rep: DailySalesReport, writer: string) {
  const wb = new ExcelJS.Workbook()
  const ws = wb.addWorksheet('일일 매출정산', { pageSetup: { paperSize: 8 as unknown as ExcelJS.PaperSize, orientation: 'landscape', fitToPage: true, fitToWidth: 1, fitToHeight: 0 } })
  const NUM = '#,##0;-#,##0;0'
  const PCT = '0.0%'
  const bold = { bold: true }
  const head = (r: ExcelJS.Row) => { r.font = bold; r.eachCell(c => { c.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFE2E8F0' } } }) }
  const period = rep.from === rep.to ? rep.to : `${rep.from} ~ ${rep.to}`

  ws.addRow(['일일 매출정산 (매입매출현황표)']).font = { bold: true, size: 14 }
  ws.addRow([`기준일 ${period} · 작성자 ${writer} · 단위: 원 · 상품권 · 샘플 · 선매입 입고 · 취소 · VIP · 선결제 집계 제외`])
  ws.addRow([])

  ws.addRow(['1. 년정산 (월별)']).font = bold
  const mh = ws.addRow([`${rep.monthly.year}년`, ...rep.monthly.months.map(m => `${m.month}월${m.partial ? ` (~${rep.to.slice(8)}일)` : ''}`), '합계']); head(mh)
  const line = (label: string, pick: (s: Sum) => number | null, src: 'cur' | 'prev', fmt: string) => {
    const r = ws.addRow([label, ...rep.monthly.months.map(m => { const s = m[src]; return s ? pick(s) : null }), (rep.monthly[src].count ? pick(rep.monthly[src]) : null)])
    r.eachCell((c, i) => { if (i > 1) c.numFmt = fmt })
  }
  line('매출', s => s.sales, 'cur', NUM); line('매입', s => s.cost, 'cur', NUM)
  line('이익', s => s.sales - s.cost, 'cur', NUM); line('마진율', pct, 'cur', PCT)
  line('작년 같은 기간 매출', s => s.sales, 'prev', NUM); line('작년 같은 기간 이익', s => s.sales - s.cost, 'prev', NUM)
  ws.addRow([])

  // 2. 월정산 · 3. 일정산 — 묶음 줄 아래 사람 줄(영업지원팀 · 기타)
  const sumTable = (title: string, pickSum: (x: { day: Sum; mtd: Sum }) => Sum) => {
    ws.addRow([title]).font = bold
    head(ws.addRow(['묶음', '매출', '매입', '이익', '마진']))
    const sumRow = (label: string, s: Sum, isBold = false) => {
      const r = ws.addRow([label, s.sales, s.cost, s.sales - s.cost, pct(s)])
      r.eachCell((c, i) => { if (i > 1) c.numFmt = i === 5 ? PCT : NUM })
      if (isBold) r.font = bold
    }
    for (const g of rep.groups) {
      sumRow(g.label, pickSum(g), true)
      if (g.key === 'support' || g.key === 'etc') for (const p of g.people) sumRow(`  ${p.name}`, pickSum(p))
    }
    sumRow('합계', pickSum(rep), true)
    ws.addRow([])
  }
  sumTable(`2. 월정산 (${rep.monthStart} ~ ${rep.to})`, x => x.mtd)
  sumTable(`3. 일정산 (${period})`, x => x.day)

  ws.addRow([`4. 일정산 내역 (${period})`]).font = { bold: true, size: 12 }
  ws.addRow([])
  const cols = ['주문일', '주문번호', '매출처', '담당자', '신규', '상담자', '처리자', '품명', '수량', '할인', '판매가', '배송비', '매출합계', '매입처', '매입배송비', '매입단가', '매입합계', '이익', '마진', '비고']
  const detail = (title: string, lines: DailyLine[], counted: boolean) => {
    ws.addRow([`<${title}>`]).font = { bold: true, size: 12 }
    head(ws.addRow(cols))
    if (!lines.length) ws.addRow(['이 기간 없음'])
    for (const l of lines) {
      const tag = l.flag ? (l.flag === 'gift' ? '상품권 · 집계 제외' : FLAG_LABEL[l.flag]) : ''
      const r = ws.addRow([l.order_date, l.order_no, l.customer, l.manager, l.is_new ? '신규' : '', l.counselor, l.processor, l.item_name,
        l.qty, l.discount, l.sale_price, l.shipping, l.sales, l.purchase_vendor, l.purchase_shipping, l.purchase_price, l.cost,
        l.flag ? null : l.profit, l.flag ? null : l.margin, [tag, l.qty < 0 ? '반품' : '', l.cost_pending ? '재고 원가 미정' : '', l.memo].filter(Boolean).join(' · ')])
      r.eachCell((c, i) => { if (i >= 9 && i <= 18 && i !== 14) c.numFmt = i === 16 ? '#,##0.##' : NUM; if (i === 19) c.numFmt = PCT })
    }
    if (counted && lines.length) {
      const inc = lines.filter(l => !l.flag)
      const s = inc.reduce((a, l) => ({ sales: a.sales + l.sales, cost: a.cost + l.cost }), { sales: 0, cost: 0 })
      const r = ws.addRow(['소계', `${inc.length}줄`, '', '', '', '', '', '', '', '', '', '', s.sales, '', '', '', s.cost, s.sales - s.cost, marginOf(s.sales, s.cost)])
      r.font = bold
      r.eachCell((c, i) => { if (i >= 13 && i <= 18) c.numFmt = NUM; if (i === 19) c.numFmt = PCT })
    }
    ws.addRow([]); ws.addRow([])
  }
  for (const g of rep.groups) detail(g.label, g.lines, true)
  if (rep.excluded.length) detail('집계 제외 내역 (취소 · VIP · 선결제 · 샘플 · 선매입 입고 — 비고에 구분)', rep.excluded, false)

  ws.getColumn(1).width = 14
  for (let i = 2; i <= 20; i++) ws.getColumn(i).width = i === 3 || i === 8 ? 26 : 12

  const buf = Buffer.from(await wb.xlsx.writeBuffer())
  const filename = encodeURIComponent(`일일매출정산_${rep.from === rep.to ? rep.to : `${rep.from}_${rep.to}`}.xlsx`)
  return new NextResponse(new Uint8Array(buf), {
    headers: {
      'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      'Content-Disposition': `attachment; filename*=UTF-8''${filename}`,
    },
  })
}
