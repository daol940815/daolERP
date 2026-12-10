// 일일 매출정산 엑셀 — 옛 엑셀 「매입매출현황표」 양식(사용자 첨부 _2026년_12월.xlsx '12월4일' 시트)과 같은 배치 · 서식
// (보고자료 출력 트랙, docs/report-print-track.md — 2026-12-10 사용자 결정, 시안 docs/mockups/매출정산_권장안/)
//
//   머리: 제목 → 묶음 → 기준일 → 결재(부장 · 대표 · 대표). 작성자 줄 없음(사용자 지시).
//   <총괄표>(년정산) → <월 누적> → <일 누적>(가로 배열, 기타 열 때문에 Z열까지) → <영업지원팀 · 기타 사람별>
//   → 묶음별 명세(<영업지원팀> · <홍창의> · <옥광일> · <김재형> · <기타>) → <샘플> → <선매입> → <집계 제외 (취소 · VIP · 선결제)>
//   매입합계 = ERP 값(재고 원가 포함), 이익금 · 마진율 · 소계 · 합계 = 수식(칸을 고치면 다시 계산). 주문번호 칸 없음(양식과 같음).

import ExcelJS from 'exceljs'
import { FLAG_LABEL, type DailyLine, type DailySalesReport, type Sum } from '@/lib/report-daily-sales'

const FONT = '맑은 고딕'
const NUM = '_-* #,##0_-;\\-* #,##0_-;_-* "-"_-;_-@_-'
const UNIT = '_-* #,##0.##_-;\\-* #,##0.##_-;_-* "-"_-;_-@_-'
const PCT = '0.0%'
const GRAY = 'FFD9D9D9'
const LIGHT = 'FFF2F2F2'
const thin: Partial<ExcelJS.Border> = { style: 'thin' }
const box: Partial<ExcelJS.Borders> = { top: thin, left: thin, bottom: thin, right: thin }

const col = (n: number) => { let s = ''; while (n > 0) { const m = (n - 1) % 26; s = String.fromCharCode(65 + m) + s; n = Math.floor((n - 1) / 26) } return s }
const F = (formula: string, result: number | null): ExcelJS.CellFormulaValue => ({ formula, result: result ?? 0 })
const rate = (s: number, c: number) => (s ? (s - c) / Math.abs(s) : 0)

interface CellOpt { sz?: number; b?: boolean; al?: 'left' | 'center' | 'right'; fmt?: string; fill?: string; box?: boolean; wrap?: boolean }

export function sheetNameOf(from: string, to: string) {
  const md = (d: string) => `${Number(d.slice(5, 7))}월${Number(d.slice(8))}일`
  if (from === to) return md(to)
  return from.slice(0, 7) === to.slice(0, 7) ? `${md(from)}~${Number(to.slice(8))}일` : `${md(from)}~${md(to)}`
}

export async function buildDailySalesXlsx(rep: DailySalesReport): Promise<Buffer> {
  const wb = new ExcelJS.Workbook()
  wb.calcProperties.fullCalcOnLoad = true
  const ws = wb.addWorksheet(sheetNameOf(rep.from, rep.to), {
    views: [{ showGridLines: false, zoomScale: 40 }],
    pageSetup: {
      paperSize: 8 as unknown as ExcelJS.PaperSize, orientation: 'landscape', fitToPage: true, fitToWidth: 1, fitToHeight: 0,
      margins: { left: 0.3, right: 0.3, top: 0.4, bottom: 0.4, header: 0.2, footer: 0.2 },
    },
  })
  ws.properties.defaultRowHeight = 26.25
  ws.getColumn(1).width = 9
  ws.getColumn(2).width = 9.125
  for (let c = 3; c <= 26; c++) ws.getColumn(c).width = 32.625

  const cell = (addr: string, v: ExcelJS.CellValue, o: CellOpt = {}) => {
    const c = ws.getCell(addr)
    c.value = v
    c.font = { name: FONT, size: o.sz ?? 24, bold: !!o.b }
    c.alignment = { horizontal: o.al ?? 'center', vertical: 'middle', wrapText: !!o.wrap }
    if (o.fmt) c.numFmt = o.fmt
    if (o.fill) c.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: o.fill } }
    if (o.box) c.border = box
    return c
  }
  const merge = (rng: string, v: ExcelJS.CellValue, o: CellOpt = {}) => {
    ws.mergeCells(rng)
    const [a, b] = rng.split(':')
    cell(a, v, o)
    if (o.box) {
      const s = ws.getCell(a), e = ws.getCell(b)
      for (let r = Number(s.row); r <= Number(e.row); r++) for (let c = Number(s.col); c <= Number(e.col); c++) ws.getCell(r, c).border = box
    }
  }
  const height = (r: number, h: number) => { ws.getRow(r).height = h }

  const { year, months, sameTo } = rep.monthly
  const toMonth = Number(rep.to.slice(5, 7))
  const lastDay = Number(rep.to.slice(8))

  // ── 머리 ──
  height(2, 200.1); merge('B2:Z2', '매입매출현황표', { sz: 72 })
  height(3, 85); merge('B3:Z3', `<${rep.groups.map(g => g.label).join(' / ')}>`, { sz: 26 })
  for (const r of [4, 5, 6]) height(r, 70)
  if (rep.from === rep.to) {
    const [y, m, d] = rep.to.split('-').map(Number)
    merge('B4:E4', new Date(Date.UTC(y, m - 1, d)), { sz: 26, b: true, al: 'left', fmt: '[$-F800]dddd\\,\\ mmmm\\ dd\\,\\ yyyy' })
  } else merge('B4:E4', `${rep.from} ~ ${rep.to}`, { sz: 26, b: true, al: 'left' })
  ws.mergeCells('W4:W6'); cell('W4', '결재', { box: true }); ws.getCell('W5').border = box; ws.getCell('W6').border = box
  ;(['X', 'Y', 'Z'] as const).forEach((c, i) => {
    cell(`${c}4`, ['부 장', '대 표', '대 표'][i], { box: true })
    ws.mergeCells(`${c}5:${c}6`); ws.getCell(`${c}5`).border = box; ws.getCell(`${c}6`).border = box
  })

  // ── <총괄표> (년정산) ──
  let r = 8
  merge(`B${r}:D${r}`, '<총괄표>', { sz: 26, b: true, al: 'left' }); r++
  const sameLabel = sameTo ? `1~${sameTo}월 합계 (같은 범위)` : '같은 범위'
  const yearBlock = (isCur: boolean) => {
    const pick = (m: (typeof months)[number]) => (isCur ? m.cur : m.prev)
    height(r, 69.95)
    merge(`B${r}:D${r}`, `${isCur ? year : year - 1}년`, { fill: GRAY, box: true })
    for (const m of months) cell(`${col(4 + m.month)}${r}`, isCur && m.month === toMonth ? `${m.month}월(~${lastDay}일, 진행 중)` : `${m.month}월`, { fill: GRAY, box: true, wrap: true })
    merge(`Q${r}:T${r}`, sameLabel, { fill: GRAY, box: true })
    merge(`U${r}:X${r}`, isCur ? `연 합계 (~${toMonth}/${lastDay})` : '연 합계', { fill: GRAY, box: true })
    r++
    const rows = { s: 0, t: 0, p: 0 }
    const same = isCur ? rep.monthly.curSame : rep.monthly.prevSame
    const all = isCur ? rep.monthly.cur : rep.monthly.prev
    const lastSame = col(4 + sameTo)
    const lines: [keyof typeof rows | 'm', string][] = [['s', '매출'], ['t', '매입'], ['p', isCur ? '이익금 ①' : '이익금 ②'], ['m', '마진율']]
    for (const [k, lab] of lines) {
      height(r, 69.95)
      merge(`B${r}:D${r}`, lab, { box: true })
      if (k !== 'm') rows[k] = r
      for (const m of months) {
        const c = col(4 + m.month); const s = pick(m)
        if (!s) { cell(`${c}${r}`, null, { box: true }); continue }
        if (k === 's') cell(`${c}${r}`, s.sales, { box: true, fmt: NUM })
        if (k === 't') cell(`${c}${r}`, s.cost, { box: true, fmt: NUM })
        if (k === 'p') cell(`${c}${r}`, F(`${c}${rows.s}-${c}${rows.t}`, s.sales - s.cost), { box: true, fmt: NUM })
        if (k === 'm') cell(`${c}${r}`, F(`IFERROR(${c}${rows.p}/${c}${rows.s},0)`, rate(s.sales, s.cost)), { box: true, fmt: PCT })
      }
      const val = (x: Sum) => (k === 's' ? x.sales : k === 't' ? x.cost : x.sales - x.cost)
      const sameV = !sameTo ? '' : k === 'm' ? F(`IFERROR(Q${rows.p}/Q${rows.s},0)`, rate(same.sales, same.cost)) : F(`SUM(E${r}:${lastSame}${r})`, val(same))
      const allV = k === 'm' ? F(`IFERROR(U${rows.p}/U${rows.s},0)`, rate(all.sales, all.cost)) : F(`SUM(E${r}:P${r})`, val(all))
      merge(`Q${r}:T${r}`, sameV, { box: true, fmt: k === 'm' ? PCT : NUM })
      merge(`U${r}:X${r}`, allV, { box: true, fmt: k === 'm' ? PCT : NUM })
      r++
    }
    return rows
  }
  const a = yearBlock(true)
  const b = yearBlock(false)
  const pr = (s: Sum | null) => (s ? s.sales - s.cost : null)
  const dv = (x: number | null, y: number | null): [number | null, number | null] =>
    x == null || y == null ? [null, null] : [x - y, y ? (x - y) / Math.abs(y) : 0]
  const diffs: [string, (c: string) => string, string, 0 | 1][] = [
    ['직전 대비 (①-②)', c => `${c}${a.p}-${c}${b.p}`, NUM, 0],
    ['증감율', c => `IFERROR((${c}${a.p}-${c}${b.p})/ABS(${c}${b.p}),0)`, PCT, 1],
  ]
  for (const [lab, fn, fmt, j] of diffs) {
    height(r, 69.95)
    merge(`B${r}:D${r}`, lab, { box: true })
    for (const m of months) {
      const v = dv(pr(m.cur), pr(m.prev))[j]
      cell(`${col(4 + m.month)}${r}`, v == null ? null : F(fn(col(4 + m.month)), v), { box: true, fmt })
    }
    const sv = dv(pr(rep.monthly.curSame), pr(rep.monthly.prevSame))[j]
    merge(`Q${r}:T${r}`, sameTo && sv != null ? F(fn('Q'), sv) : '', { box: true, fmt })
    merge(`U${r}:X${r}`, '', { box: true })
    r++
  }
  height(r, 48)
  const srcNote = months.filter(m => m.curSrc === 'fixed').length || months.filter(m => m.prevSrc === 'fixed').length
    ? 'ERP 이전 달 = 이전 엑셀 실적(고정값), 그 뒤는 ERP 주문 원본 계산. ' : ''
  merge(`B${r}:Z${r}`, `${srcNote}이번 달은 진행 중 — 작년 같은 달 전체와 비교. 같은 범위 합계 = 두 해 모두 1월 ~ 지난달. 집계 제외: 상품권 · 샘플 · 선매입 입고 · 취소 · VIP · 선결제.`, { sz: 18, al: 'left' })
  r += 2

  // ── <월 누적> · <일 누적> — 가로 배열 ──
  const groups = rep.groups
  // 첫 묶음 = B:C 합친 매출 + D E F, 그다음부터 4칸씩(G~), 합계는 그 뒤 4칸
  const startOf = (i: number) => (i === 0 ? 2 : 3 + i * 4)
  const totalStart = startOf(groups.length)
  const sumBlock = (title: string, pickSum: (x: { day: Sum; mtd: Sum }) => Sum) => {
    merge(`B${r}:E${r}`, title, { sz: 26, b: true, al: 'left' }); r++
    height(r, 69.95)
    groups.forEach((g, i) => {
      const s = startOf(i); const e = i === 0 ? 6 : s + 3
      merge(`${col(s)}${r}:${col(e)}${r}`, g.label, { fill: i === 0 ? GRAY : LIGHT, box: true })
    })
    merge(`${col(totalStart)}${r}:${col(totalStart + 3)}${r}`, '합계', { fill: GRAY, box: true }); r++
    height(r, 69.95)
    const labs = ['매출', '매입', '이익금', '마진율']
    const colsOf = (i: number) => (i === 0 ? ['B', 'D', 'E', 'F'] : [0, 1, 2, 3].map(k => col(startOf(i) + k)))
    groups.forEach((_, i) => {
      if (i === 0) { ws.mergeCells(`B${r}:C${r}`); ws.getCell(`C${r}`).border = box }
      colsOf(i).forEach((c, k) => cell(`${c}${r}`, labs[k], { box: true }))
    })
    labs.forEach((l, k) => cell(`${col(totalStart + k)}${r}`, l, { box: true })); r++
    height(r, 69.95)
    const put = (cs: string[], v: Sum, bold = false) => {
      const [sc, tc, pc, mc] = cs
      cell(`${sc}${r}`, v.sales, { box: true, fmt: NUM, b: bold }); cell(`${tc}${r}`, v.cost, { box: true, fmt: NUM, b: bold })
      cell(`${pc}${r}`, F(`${sc}${r}-${tc}${r}`, v.sales - v.cost), { box: true, fmt: NUM, b: bold })
      cell(`${mc}${r}`, F(`IFERROR(${pc}${r}/${sc}${r},0)`, rate(v.sales, v.cost)), { box: true, fmt: PCT, b: bold })
    }
    ws.mergeCells(`B${r}:C${r}`); ws.getCell(`C${r}`).border = box
    groups.forEach((g, i) => put(colsOf(i), pickSum(g)))
    const tot = pickSum(rep)
    const [ts, tt, tp, tm] = [0, 1, 2, 3].map(k => col(totalStart + k))
    const sumOfCol = (k: number) => groups.map((_, i) => `${colsOf(i)[k]}${r}`).join('+')
    cell(`${ts}${r}`, F(sumOfCol(0), tot.sales), { box: true, fmt: NUM, b: true })
    cell(`${tt}${r}`, F(sumOfCol(1), tot.cost), { box: true, fmt: NUM, b: true })
    cell(`${tp}${r}`, F(`${ts}${r}-${tt}${r}`, tot.sales - tot.cost), { box: true, fmt: NUM, b: true })
    cell(`${tm}${r}`, F(`IFERROR(${tp}${r}/${ts}${r},0)`, rate(tot.sales, tot.cost)), { box: true, fmt: PCT, b: true })
    r += 2
  }
  const md = (d: string) => `${Number(d.slice(5, 7))}/${Number(d.slice(8))}`
  const dayTitle = rep.from === rep.to ? md(rep.to) : `${md(rep.from)} ~ ${md(rep.to)}`
  sumBlock(`<월 누적 (${md(rep.monthStart)} ~ ${md(rep.to)})>`, x => x.mtd)
  sumBlock(`<일 누적 (${dayTitle})>`, x => x.day)

  // ── 사람별 (영업지원팀 · 기타) ──
  const people = groups.filter(g => g.key === 'support' || g.key === 'etc').flatMap(g => g.people.map(p => ({ g: g.label, p })))
  if (people.length) {
    merge(`B${r}:E${r}`, '<영업지원팀 · 기타 사람별>', { sz: 26, b: true, al: 'left' }); r++
    height(r, 69.95)
    merge(`B${r}:C${r}`, '묶음', { fill: GRAY, box: true }); cell(`D${r}`, '이름', { fill: GRAY, box: true })
    merge(`E${r}:H${r}`, `일 누적 (${dayTitle})`, { fill: LIGHT, box: true })
    merge(`I${r}:L${r}`, `월 누적 (${md(rep.monthStart)} ~ ${md(rep.to)})`, { fill: LIGHT, box: true }); r++
    height(r, 69.95)
    merge(`B${r}:C${r}`, '', { box: true }); cell(`D${r}`, '', { box: true })
    ;['매출', '매입', '이익금', '마진율', '매출', '매입', '이익금', '마진율'].forEach((l, i) => cell(`${col(5 + i)}${r}`, l, { box: true })); r++
    for (const { g, p } of people) {
      height(r, 60)
      merge(`B${r}:C${r}`, g, { box: true, sz: 21 }); cell(`D${r}`, p.name, { box: true, sz: 21 })
      for (const [o, v] of [[5, p.day], [9, p.mtd]] as [number, Sum][]) {
        const [s, t, pc, m] = [col(o), col(o + 1), col(o + 2), col(o + 3)]
        cell(`${s}${r}`, v.sales, { box: true, fmt: NUM, sz: 21 }); cell(`${t}${r}`, v.cost, { box: true, fmt: NUM, sz: 21 })
        cell(`${pc}${r}`, F(`${s}${r}-${t}${r}`, v.sales - v.cost), { box: true, fmt: NUM, sz: 21 })
        cell(`${m}${r}`, F(`IFERROR(${pc}${r}/${s}${r},0)`, rate(v.sales, v.cost)), { box: true, fmt: PCT, sz: 21 })
      }
      r++
    }
    r += 1
  }

  // ── 명세 ──
  const HEAD: [string, string][] = [['B', 'No.'], ['C', '업체명'], ['D', '지점명'], ['E', '담당자'], ['F', '신규'], ['G', '상담자'], ['H', '처리자'], ['I', '품명'],
    ['K', '배송타입'], ['L', '수량'], ['M', '할인금액'], ['N', '판매가'], ['O', '배송비'], ['P', '매출합계'], ['Q', '매입처'], ['R', '매입배송비'], ['S', '매입단가'], ['T', '매입합계']]
  const noteOf = (l: DailyLine) => [
    l.flag === 'gift' ? '상품권 · 집계 제외' : l.flag_note || (l.flag ? FLAG_LABEL[l.flag] : ''),
    l.qty < 0 ? '반품' : '', l.cost_pending ? '재고 원가 미정' : '', l.memo,
  ].filter(Boolean).join(' · ')
  const detail = (title: string, lines: DailyLine[], counted: boolean) => {
    height(r, 48); merge(`B${r}:D${r}`, `<${title}>`, { sz: 26, b: true, al: 'left' }); r++
    height(r, 48)
    for (const [c, l] of HEAD) {
      if (c === 'I') merge(`I${r}:J${r}`, l, { sz: 21, fill: LIGHT, box: true })
      else cell(`${c}${r}`, l, { sz: 21, fill: LIGHT, box: true })
    }
    if (counted) {
      cell(`U${r}`, '이익금', { sz: 21, fill: LIGHT, box: true }); cell(`V${r}`, '마진율', { sz: 21, fill: LIGHT, box: true })
      merge(`W${r}:X${r}`, '비고', { sz: 21, fill: LIGHT, box: true })
    } else merge(`U${r}:X${r}`, '비고', { sz: 21, fill: LIGHT, box: true })
    r++
    const first = r; const skip: number[] = []
    const rows: (DailyLine | null)[] = lines.length ? lines : [null]
    rows.forEach((l, i) => {
      height(r, 48)
      const o: CellOpt = { sz: 21, box: true }; const nOpt: CellOpt = { ...o, fmt: NUM }
      cell(`B${r}`, i + 1, o)
      cell(`C${r}`, l?.bank ?? '', o); cell(`D${r}`, l?.branch ?? '', o); cell(`E${r}`, l?.manager ?? '', o); cell(`F${r}`, l?.is_new ? '신규' : '', o)
      cell(`G${r}`, l?.counselor ?? '', o); cell(`H${r}`, l?.processor ?? '', o); merge(`I${r}:J${r}`, l?.item_name ?? '', o); cell(`K${r}`, l?.kind ?? '', o)
      cell(`L${r}`, l ? l.qty : null, { ...o, fmt: UNIT }); cell(`M${r}`, l ? l.discount : null, nOpt); cell(`N${r}`, l ? l.sale_price : null, nOpt)
      cell(`O${r}`, l ? l.shipping : null, nOpt); cell(`P${r}`, l ? l.sales : null, nOpt); cell(`Q${r}`, l?.purchase_vendor ?? '', o)
      cell(`R${r}`, l ? l.purchase_shipping : null, nOpt); cell(`S${r}`, l ? l.purchase_price : null, { ...o, fmt: UNIT }); cell(`T${r}`, l ? l.cost : null, nOpt)
      if (counted) {
        cell(`U${r}`, l ? F(`P${r}-T${r}`, l.sales - l.cost) : null, nOpt)
        cell(`V${r}`, l ? F(`IFERROR((P${r}-T${r})/ABS(P${r}),0)`, rate(l.sales, l.cost)) : null, { ...o, fmt: PCT })
        merge(`W${r}:X${r}`, l ? noteOf(l) : '', { ...o, wrap: true })
      } else merge(`U${r}:X${r}`, l ? noteOf(l) : '', { ...o, wrap: true })
      if (l?.flag) skip.push(r)
      r++
    })
    const last = r - 1
    height(r, 48)
    const inc = counted ? lines.filter(l => !l.flag) : lines
    const ss = inc.reduce((acc, l) => ({ s: acc.s + l.sales, t: acc.t + l.cost }), { s: 0, t: 0 })
    const minus = (c: string) => (counted ? skip.map(x => `-${c}${x}`).join('') : '')
    cell(`P${r}`, F(`SUM(P${first}:P${last})${minus('P')}`, ss.s), { sz: 21, fmt: NUM, b: true })
    cell(`T${r}`, F(`SUM(T${first}:T${last})${minus('T')}`, ss.t), { sz: 21, fmt: NUM, b: true })
    if (counted) {
      cell(`U${r}`, F(`P${r}-T${r}`, ss.s - ss.t), { sz: 21, fmt: NUM, b: true })
      cell(`V${r}`, F(`IFERROR((P${r}-T${r})/ABS(P${r}),0)`, rate(ss.s, ss.t)), { sz: 21, fmt: PCT, b: true })
    }
    r += 2
  }
  for (const g of groups) detail(g.label, g.lines, true)
  detail('샘플', rep.excluded.filter(l => l.flag === 'sample'), false)
  detail('선매입', rep.excluded.filter(l => l.flag === 'stock_in'), false)
  // 집계 제외 — 사유별로 따로(2026-12-10 사용자 요청), 있을 때만
  for (const f of ['canceled', 'vip', 'prepay'] as const) {
    const ls = rep.excluded.filter(l => l.flag === f)
    if (ls.length) detail(`집계 제외 — ${FLAG_LABEL[f]}`, ls, false)
  }

  ws.pageSetup.printArea = `B1:Z${r}`
  return Buffer.from(await wb.xlsx.writeBuffer())
}
