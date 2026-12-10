// 시안 생성: 12월 4일 시트 숫자 → 엑셀(첨부 양식 기준) + 화면 · 인쇄 HTML
const ExcelJS = require('/home/user/daolERP/my-accounting-app/node_modules/exceljs')
const fs = require('fs')
const D = JSON.parse(fs.readFileSync(__dirname + '/d4.json', 'utf8'))
const OUT = process.argv[2]

// ── 데이터 정리 ──
const L = l => ({ c: l.C, b: l.D, m: l.E, n: l.F || '', g: l.G, h: l.H, i: l.I, k: l.K, q: +l.L || 0, dc: +l.M || 0, sp: +l.N || 0, sh: +l.O || 0, s: +l.P || 0, v: l.Q, vs: +l.R || 0, vp: +l.S || 0, t: +l.T || 0, memo: l.W || '', flag: null })
const blk = t => (D.blocks.find(b => b.title === t)?.lines ?? []).map(L)
const groups = [
  { key: 'support', label: '영업지원팀', lines: blk('상시팀') },
  { key: 'hong', label: '홍창의', lines: blk('홍창의') },
  { key: 'ok', label: '옥광일', lines: blk('옥광일') },
  { key: 'kim', label: '김재형', lines: blk('김재형') },
  { key: 'etc', label: '기타', lines: [
    { c: '하나은행', b: '(예시)지점', m: '홍길동 님', n: '', g: '강시현', h: '강시현', i: '(예시) 강시현 상담 품목 — 기타로 분류', k: '지점', q: 10, dc: 0, sp: 10000, sh: 0, s: 100000, v: '(예시)', vs: 0, vp: 8000, t: 80000, memo: '예시 줄', flag: null },
  ] },
]
const samples = []; const stockIn = []
const excluded = [
  { c: '하나은행', b: '(예시)지점', m: '홍길동 님', n: '', g: '김보현', h: '김보현', i: '(예시) VIP', k: '지점', q: 1, dc: 0, sp: 50000, sh: 0, s: 50000, v: '(예시)', vs: 0, vp: 40000, t: 40000, memo: 'VIP · 집계 제외 (예시 줄)', flag: 'vip' },
]
const sumOf = ls => ls.filter(l => !l.flag).reduce((a, l) => ({ s: a.s + l.s, t: a.t + l.t }), { s: 0, t: 0 })
const day = Object.fromEntries(groups.map(g => [g.key, sumOf(g.lines)]))
const mtd = { support: { s: D.mtd.support[0], t: D.mtd.support[1] }, hong: { s: D.mtd.hong[0], t: D.mtd.hong[1] }, ok: { s: D.mtd.ok[0], t: D.mtd.ok[1] }, kim: { s: D.mtd.kim[0], t: D.mtd.kim[1] }, etc: day.etc }
const total = o => Object.values(o).reduce((a, x) => ({ s: a.s + x.s, t: a.t + x.t }), { s: 0, t: 0 })
// 사람별(영업지원팀 · 기타) — 당일은 실제, 월 누적은 예시 나눔
const people = [
  { g: '영업지원팀', name: '김보현', d: day.support, m: { s: 6120400, t: 5034028 } },
  { g: '영업지원팀', name: '김승현', d: { s: 0, t: 0 }, m: { s: 3240000, t: 2660000 } },
  { g: '영업지원팀', name: '김주연', d: { s: 0, t: 0 }, m: { s: 1600000, t: 1340000 } },
  { g: '기타', name: '강시현', d: day.etc, m: day.etc },
]
const Y26 = D.y26; const Y25 = D.y25
const CUR_M = 12; const DAYN = 4
const range = (a, n) => a.slice(0, n).reduce((x, y) => x + (y || 0), 0)
const src26 = m => (m <= 10 ? '고정' : 'ERP')

// ── 엑셀 ──
async function excel() {
  const wb = new ExcelJS.Workbook()
  wb.calcProperties.fullCalcOnLoad = true
  const ws = wb.addWorksheet('12월4일', {
    views: [{ showGridLines: false, zoomScale: 40 }],
    pageSetup: { paperSize: 8, orientation: 'landscape', fitToPage: true, fitToWidth: 1, fitToHeight: 0, margins: { left: 0.3, right: 0.3, top: 0.4, bottom: 0.4, header: 0.2, footer: 0.2 } },
  })
  ws.properties.defaultRowHeight = 26.25
  ws.getColumn(1).width = 9; ws.getColumn(2).width = 9.125
  for (let c = 3; c <= 26; c++) ws.getColumn(c).width = 32.625
  const FONT = '맑은 고딕'
  const NUM = '_-* #,##0_-;\\-* #,##0_-;_-* "-"_-;_-@_-'
  const thin = { style: 'thin' }; const box = { top: thin, left: thin, bottom: thin, right: thin }
  const GRAY = 'FFD9D9D9'; const LIGHT = 'FFF2F2F2'
  const cell = (addr, v, o = {}) => {
    const c = ws.getCell(addr); c.value = v
    c.font = { name: FONT, size: o.sz ?? 24, bold: !!o.b }
    c.alignment = { horizontal: o.al ?? 'center', vertical: 'middle', wrapText: !!o.wrap }
    if (o.fmt) c.numFmt = o.fmt
    if (o.fill) c.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: o.fill } }
    if (o.box) c.border = box
    return c
  }
  const merge = (rng, v, o = {}) => {
    ws.mergeCells(rng); const [a, b] = rng.split(':')
    cell(a, v, o)
    if (o.box) { // 합친 칸 전체 테두리
      const s = ws.getCell(a), e = ws.getCell(b)
      for (let r = s.row; r <= e.row; r++) for (let c = s.col; c <= e.col; c++) ws.getCell(r, c).border = box
    }
  }
  const col = n => { let s = ''; while (n > 0) { const m = (n - 1) % 26; s = String.fromCharCode(65 + m) + s; n = Math.floor((n - 1) / 26) } return s }
  const F = (f, result) => ({ formula: f, result })

  // 머리
  ws.getRow(2).height = 200.1
  merge('B2:Z2', '매입매출현황표', { sz: 72 })
  ws.getRow(3).height = 85
  merge('B3:Z3', '<영업지원팀 / 홍창의 / 옥광일 / 김재형 / 기타>', { sz: 26 })
  for (const r of [4, 5, 6]) ws.getRow(r).height = 70
  merge('B4:E4', new Date(Date.UTC(2026, 11, 4)), { sz: 26, b: true, al: 'left', fmt: '[$-F800]dddd\\,\\ mmmm\\ dd\\,\\ yyyy' })
  merge('B5:E5', '작성자 : 김보현 주임', { sz: 26, b: true, al: 'left' })
  // 결재
  ws.mergeCells('W4:W6'); cell('W4', '결재', { box: true }); ws.getCell('W5').border = box; ws.getCell('W6').border = box
  ;['X', 'Y', 'Z'].forEach((c, i) => { cell(`${c}4`, ['부 장', '대 표', '대 표'][i], { box: true }); ws.mergeCells(`${c}5:${c}6`); ws.getCell(`${c}5`).border = box; ws.getCell(`${c}6`).border = box })

  // <총괄표>
  let r = 8
  merge(`B${r}:D${r}`, '<총괄표>', { sz: 26, b: true, al: 'left' }); r++
  const yearBlock = (label, Y, isCur) => {
    ws.getRow(r).height = 69.95
    merge(`B${r}:D${r}`, label, { fill: GRAY, box: true })
    for (let m = 1; m <= 12; m++) cell(`${col(4 + m)}${r}`, m === CUR_M && isCur ? `12월(~${DAYN}일, 진행 중)` : `${m}월`, { fill: GRAY, box: true, wrap: true })
    merge(`Q${r}:T${r}`, `1~${CUR_M - 1}월 합계 (같은 범위)`, { fill: GRAY, box: true })
    merge(`U${r}:X${r}`, isCur ? `연 합계 (~12/${DAYN})` : '연 합계', { fill: GRAY, box: true })
    const head = r; r++
    const rows = {}
    for (const [k, lab] of [['s', '매출'], ['t', '매입'], ['p', isCur ? '이익금 ①' : '이익금 ②'], ['m', '마진율']]) {
      ws.getRow(r).height = 69.95
      merge(`B${r}:D${r}`, lab, { box: true }); rows[k] = r
      for (let m = 1; m <= 12; m++) {
        const c = col(4 + m)
        const sv = Y.sales[m - 1], tv = Y.cost[m - 1]
        if (k === 's') cell(`${c}${r}`, sv ?? null, { box: true, fmt: NUM })
        if (k === 't') cell(`${c}${r}`, tv ?? null, { box: true, fmt: NUM })
        if (k === 'p') cell(`${c}${r}`, sv == null ? null : F(`${c}${rows.s}-${c}${rows.t}`, sv - tv), { box: true, fmt: NUM })
        if (k === 'm') cell(`${c}${r}`, sv == null ? null : F(`IFERROR(${c}${rows.p}/${c}${rows.s},0)`, (sv - tv) / sv), { box: true, fmt: '0.0%' })
      }
      const agg = n => { const S = range(Y.sales, n), T = range(Y.cost, n); return { s: S, t: T, p: S - T, m: S ? (S - T) / S : 0 } }
      const same = k === 'm' ? F(`IFERROR(Q${rows.p}/Q${rows.s},0)`, agg(CUR_M - 1).m) : F(`SUM(E${r}:${col(4 + CUR_M - 1)}${r})`, agg(CUR_M - 1)[k])
      const all = k === 'm' ? F(`IFERROR(U${rows.p}/U${rows.s},0)`, agg(12).m) : F(`SUM(E${r}:P${r})`, agg(12)[k])
      merge(`Q${r}:T${r}`, same, { box: true, fmt: k === 'm' ? '0.0%' : NUM })
      merge(`U${r}:X${r}`, all, { box: true, fmt: k === 'm' ? '0.0%' : NUM })
      r++
    }
    return { head, rows }
  }
  const a = yearBlock('2026년', Y26, true)
  const b = yearBlock('2025년', Y25, false)
  const pr = (Y, i) => Y.sales[i] - Y.cost[i]
  const prR = (Y, n) => range(Y.sales, n) - range(Y.cost, n)
  const dv = (x, y) => [x - y, y ? (x - y) / Math.abs(y) : 0]
  for (const [lab, fn, fmt, j] of [['직전 대비 (①-②)', c => `${c}${a.rows.p}-${c}${b.rows.p}`, NUM, 0], ['증감율', c => `IFERROR((${c}${a.rows.p}-${c}${b.rows.p})/ABS(${c}${b.rows.p}),0)`, '0.0%', 1]]) {
    ws.getRow(r).height = 69.95
    merge(`B${r}:D${r}`, lab, { box: true })
    for (let m = 1; m <= 12; m++) cell(`${col(4 + m)}${r}`, F(fn(col(4 + m)), dv(pr(Y26, m - 1), pr(Y25, m - 1))[j]), { box: true, fmt })
    merge(`Q${r}:T${r}`, F(fn('Q'), dv(prR(Y26, CUR_M - 1), prR(Y25, CUR_M - 1))[j]), { box: true, fmt })
    merge(`U${r}:X${r}`, '', { box: true })
    r++
  }
  ws.getRow(r).height = 48
  merge(`B${r}:Z${r}`, '26년 1~10월 · 25년 1~12월 = 이전 엑셀 실적(고정값), 26년 11월부터 ERP. 12월은 진행 중 — 작년 12월 전체와 비교. 같은 범위 합계 = 두 해 모두 1월 ~ 지난달.', { sz: 18, al: 'left' })
  r += 2

  // <월 누적> · <일 누적> — 가로 배열
  const GK = ['support', 'hong', 'ok', 'kim', 'etc']
  const GL = { support: '영업지원팀', hong: '홍창의', ok: '옥광일', kim: '김재형', etc: '기타' }
  const starts = { support: 2, hong: 7, ok: 11, kim: 15, etc: 19 } // 영업지원팀 = B:C 합친 매출 + D E F
  const sumBlock = (title, S) => {
    merge(`B${r}:D${r}`, title, { sz: 26, b: true, al: 'left' }); r++
    ws.getRow(r).height = 69.95
    merge(`B${r}:F${r}`, GL.support, { fill: GRAY, box: true })
    for (const k of GK.slice(1)) merge(`${col(starts[k])}${r}:${col(starts[k] + 3)}${r}`, GL[k], { fill: LIGHT, box: true })
    merge(`W${r}:Z${r}`, '합계', { fill: GRAY, box: true }); r++
    ws.getRow(r).height = 69.95
    const labs = ['매출', '매입', '이익금', '마진율']
    ws.mergeCells(`B${r}:C${r}`); cell(`B${r}`, '매출', { box: true }); ws.getCell(`C${r}`).border = box
    ;['D', 'E', 'F'].forEach((c, i) => cell(`${c}${r}`, labs[i + 1], { box: true }))
    for (const k of GK.slice(1)) labs.forEach((l, i) => cell(`${col(starts[k] + i)}${r}`, l, { box: true }))
    labs.forEach((l, i) => cell(`${col(23 + i)}${r}`, l, { box: true })); r++
    ws.getRow(r).height = 69.95
    const put = (sc, tc, pc, mc, v) => {
      cell(`${sc}${r}`, v.s, { box: true, fmt: NUM }); cell(`${tc}${r}`, v.t, { box: true, fmt: NUM })
      cell(`${pc}${r}`, F(`${sc}${r}-${tc}${r}`, v.s - v.t), { box: true, fmt: NUM })
      cell(`${mc}${r}`, F(`IFERROR(${pc}${r}/${sc}${r},0)`, v.s ? (v.s - v.t) / v.s : 0), { box: true, fmt: '0.0%' })
    }
    ws.mergeCells(`B${r}:C${r}`); ws.getCell(`C${r}`).border = box
    put('B', 'D', 'E', 'F', S.support)
    for (const k of GK.slice(1)) put(col(starts[k]), col(starts[k] + 1), col(starts[k] + 2), col(starts[k] + 3), S[k])
    const tot = total(S)
    const sumF = c => GK.map(k => `${k === 'support' ? 'B' : col(starts[k] + c)}${r}`).join('+')
    const sumT = GK.map(k => `${k === 'support' ? 'D' : col(starts[k] + 1)}${r}`).join('+')
    cell(`W${r}`, F(sumF(0), tot.s), { box: true, fmt: NUM, b: true }); cell(`X${r}`, F(sumT, tot.t), { box: true, fmt: NUM, b: true })
    cell(`Y${r}`, F(`W${r}-X${r}`, tot.s - tot.t), { box: true, fmt: NUM, b: true }); cell(`Z${r}`, F(`IFERROR(Y${r}/W${r},0)`, tot.s ? (tot.s - tot.t) / tot.s : 0), { box: true, fmt: '0.0%', b: true })
    r += 2
  }
  sumBlock('<월 누적 (12/1 ~ 12/4)>', mtd)
  sumBlock('<일 누적 (12/4)>', day)

  // 사람별
  merge(`B${r}:E${r}`, '<영업지원팀 · 기타 사람별>', { sz: 26, b: true, al: 'left' }); r++
  ws.getRow(r).height = 69.95
  merge(`B${r}:C${r}`, '묶음', { fill: GRAY, box: true }); cell(`D${r}`, '이름', { fill: GRAY, box: true })
  merge(`E${r}:H${r}`, '일 누적 (12/4)', { fill: LIGHT, box: true }); merge(`I${r}:L${r}`, '월 누적 (12/1 ~ 12/4)', { fill: LIGHT, box: true }); r++
  ws.getRow(r).height = 69.95
  merge(`B${r}:C${r}`, '', { box: true }); cell(`D${r}`, '', { box: true })
  ;['매출', '매입', '이익금', '마진율', '매출', '매입', '이익금', '마진율'].forEach((l, i) => cell(`${col(5 + i)}${r}`, l, { box: true })); r++
  for (const p of people) {
    ws.getRow(r).height = 60
    merge(`B${r}:C${r}`, p.g, { box: true, sz: 21 }); cell(`D${r}`, p.name, { box: true, sz: 21 })
    for (const [o, v] of [[5, p.d], [9, p.m]]) {
      const [s, t, pc, m] = [col(o), col(o + 1), col(o + 2), col(o + 3)]
      cell(`${s}${r}`, v.s, { box: true, fmt: NUM, sz: 21 }); cell(`${t}${r}`, v.t, { box: true, fmt: NUM, sz: 21 })
      cell(`${pc}${r}`, F(`${s}${r}-${t}${r}`, v.s - v.t), { box: true, fmt: NUM, sz: 21 })
      cell(`${m}${r}`, F(`IFERROR(${pc}${r}/${s}${r},0)`, v.s ? (v.s - v.t) / v.s : 0), { box: true, fmt: '0.0%', sz: 21 })
    }
    r++
  }
  r += 1

  // 명세 블록
  const HEAD = [['B', 'No.'], ['C', '업체명'], ['D', '지점명'], ['E', '담당자'], ['F', '신규'], ['G', '상담자'], ['H', '처리자'], ['I', '품명'], ['K', '배송타입'], ['L', '수량'], ['M', '할인금액'], ['N', '판매가'], ['O', '배송비'], ['P', '매출합계'], ['Q', '매입처'], ['R', '매입배송비'], ['S', '매입단가'], ['T', '매입합계']]
  const detail = (title, lines, counted) => {
    ws.getRow(r).height = 48
    merge(`B${r}:C${r}`, `<${title}>`, { sz: 26, b: true, al: 'left' }); r++
    ws.getRow(r).height = 48
    for (const [c, l] of HEAD) { if (c === 'I') merge(`I${r}:J${r}`, l, { sz: 21, fill: LIGHT, box: true }); else cell(`${c}${r}`, l, { sz: 21, fill: LIGHT, box: true }) }
    if (counted) { cell(`U${r}`, '이익금', { sz: 21, fill: LIGHT, box: true }); cell(`V${r}`, '마진율', { sz: 21, fill: LIGHT, box: true }); merge(`W${r}:X${r}`, '비고', { sz: 21, fill: LIGHT, box: true }) }
    else merge(`U${r}:X${r}`, '비고', { sz: 21, fill: LIGHT, box: true })
    r++
    const first = r; const skip = []
    const rows = lines.length ? lines : [null]
    rows.forEach((l, i) => {
      ws.getRow(r).height = 48
      const o = { sz: 21, box: true }; const n = { ...o, fmt: NUM }
      cell(`B${r}`, i + 1, o)
      cell(`C${r}`, l?.c ?? '', o); cell(`D${r}`, l?.b ?? '', o); cell(`E${r}`, l?.m ?? '', o); cell(`F${r}`, l?.n ?? '', o)
      cell(`G${r}`, l?.g ?? '', o); cell(`H${r}`, l?.h ?? '', o); merge(`I${r}:J${r}`, l?.i ?? '', o); cell(`K${r}`, l?.k ?? '', o)
      cell(`L${r}`, l ? l.q : null, n); cell(`M${r}`, l ? l.dc : null, n); cell(`N${r}`, l ? l.sp : null, n); cell(`O${r}`, l ? l.sh : null, n)
      cell(`P${r}`, l ? l.s : null, n); cell(`Q${r}`, l?.v ?? '', o); cell(`R${r}`, l ? l.vs : null, n)
      cell(`S${r}`, l ? l.vp : null, { ...o, fmt: '_-* #,##0.##_-;\\-* #,##0.##_-;_-* "-"_-;_-@_-' }); cell(`T${r}`, l ? l.t : null, n)
      if (counted) {
        cell(`U${r}`, l ? F(`P${r}-T${r}`, l.s - l.t) : null, n)
        cell(`V${r}`, l ? F(`IFERROR((P${r}-T${r})/ABS(P${r}),0)`, l.s ? (l.s - l.t) / Math.abs(l.s) : 0) : null, { ...o, fmt: '0.0%' })
        merge(`W${r}:X${r}`, l?.memo ?? '', o)
      } else merge(`U${r}:X${r}`, l?.memo ?? '', o)
      if (l?.flag) skip.push(r)
      r++
    })
    const last = r - 1
    ws.getRow(r).height = 48
    const minus = c => skip.map(x => `-${c}${x}`).join('')
    const ss = counted ? sumOf(lines) : lines.reduce((a, l) => ({ s: a.s + l.s, t: a.t + l.t }), { s: 0, t: 0 })
    cell(`P${r}`, F(`SUM(P${first}:P${last})${counted ? minus('P') : ''}`, ss.s), { sz: 21, fmt: NUM, b: true })
    cell(`T${r}`, F(`SUM(T${first}:T${last})${counted ? minus('T') : ''}`, ss.t), { sz: 21, fmt: NUM, b: true })
    if (counted) { cell(`U${r}`, F(`P${r}-T${r}`, ss.s - ss.t), { sz: 21, fmt: NUM, b: true }); cell(`V${r}`, F(`IFERROR((P${r}-T${r})/ABS(P${r}),0)`, ss.s ? (ss.s - ss.t) / Math.abs(ss.s) : 0), { sz: 21, fmt: '0.0%', b: true }) }
    r += 2
  }
  for (const g of groups) detail(g.label, g.lines, true)
  detail('샘플', samples, false)
  detail('선매입', stockIn, false)
  if (excluded.length) detail('집계 제외 (취소 · VIP · 선결제)', excluded, false)

  ws.pageSetup.printArea = `B1:Z${r}`
  await wb.xlsx.writeFile(OUT + '/매입매출현황표_시안_2026-12-04.xlsx')
}

// ── HTML (화면 · 인쇄 시안) ──
function html() {
  const w = v => (v == null ? '' : Math.round(v).toLocaleString('ko-KR'))
  const pc = (s, t) => (s ? `${(((s - t) / Math.abs(s)) * 100).toFixed(1)}%` : '-')
  const pcs = (a, b) => (b ? `${((a / Math.abs(b)) * 100).toFixed(1)}%` : '-')
  const th = 'class="th"'; const n = 'class="n"'
  const ycell = (Y, m) => Y.sales[m - 1]
  const same26 = { s: range(Y26.sales, CUR_M - 1), t: range(Y26.cost, CUR_M - 1) }
  const same25 = { s: range(Y25.sales, CUR_M - 1), t: range(Y25.cost, CUR_M - 1) }
  const all26 = { s: range(Y26.sales, 12), t: range(Y26.cost, 12) }
  const all25 = { s: range(Y25.sales, 12), t: range(Y25.cost, 12) }
  const yearRows = (label, Y, isCur, same, all) => `
    <tr><th ${th}>${label}</th>${[...Array(12)].map((_, i) => `<th ${th}>${i + 1}월${isCur && i + 1 === CUR_M ? `<br><span class="tag">~${DAYN}일 · 진행 중</span>` : ''}${isCur && i < 12 ? `<br><span class="src">${i + 1 === CUR_M ? 'ERP' : src26(i + 1)}</span>` : ''}</th>`).join('')}<th ${th}>1~${CUR_M - 1}월<br>(같은 범위)</th><th ${th}>연 합계</th></tr>
    ${[['매출', (s, t) => w(s)], ['매입', (s, t) => w(t)], [isCur ? '이익금 ①' : '이익금 ②', (s, t) => w(s - t)], ['마진율', (s, t) => pc(s, t)]].map(([lab, f]) => `<tr><td class="lab">${lab}</td>${[...Array(12)].map((_, i) => `<td ${n}>${Y.sales[i] == null ? '' : f(Y.sales[i], Y.cost[i])}</td>`).join('')}<td ${n}><b>${f(same.s, same.t)}</b></td><td ${n}>${f(all.s, all.t)}</td></tr>`).join('')}`
  const diff = i => (Y26.sales[i] - Y26.cost[i]) - (Y25.sales[i] - Y25.cost[i])
  const diffRow = `<tr><td class="lab">직전 대비 (①-②)</td>${[...Array(12)].map((_, i) => `<td ${n}>${w(diff(i))}</td>`).join('')}<td ${n}><b>${w((same26.s - same26.t) - (same25.s - same25.t))}</b></td><td class="n muted">-</td></tr>
    <tr><td class="lab">증감율</td>${[...Array(12)].map((_, i) => `<td ${n}>${pcs(diff(i), Y25.sales[i] - Y25.cost[i])}</td>`).join('')}<td ${n}><b>${pcs((same26.s - same26.t) - (same25.s - same25.t), same25.s - same25.t)}</b></td><td class="n muted">-</td></tr>`

  const GK = ['support', 'hong', 'ok', 'kim', 'etc']; const GL = { support: '영업지원팀', hong: '홍창의', ok: '옥광일', kim: '김재형', etc: '기타' }
  const across = (title, S) => {
    const tot = total(S)
    return `<div class="blk"><h3>${title}</h3><table><thead>
      <tr>${GK.map(k => `<th colspan="4" class="grp">${GL[k]}</th>`).join('')}<th colspan="4" class="grp tot">합계</th></tr>
      <tr>${[...GK, 'tot'].map(() => ['매출', '매입', '이익금', '마진율'].map(l => `<th ${th}>${l}</th>`).join('')).join('')}</tr></thead>
      <tbody><tr>${[...GK.map(k => S[k]), tot].map((v, i) => `<td ${n}>${i === 5 ? '<b>' : ''}${w(v.s)}</td><td ${n}>${w(v.t)}</td><td ${n}>${w(v.s - v.t)}</td><td ${n}>${pc(v.s, v.t)}</td>`).join('')}</tr></tbody></table></div>`
  }
  const ppl = `<div class="blk"><h3>영업지원팀 · 기타 사람별 <span class="note">(월 누적 숫자는 예시 — 실제는 ERP에서 계산)</span></h3><table class="narrow"><thead>
    <tr><th rowspan="2" ${th}>묶음</th><th rowspan="2" ${th}>이름</th><th colspan="4" class="grp">일 누적 (12/4)</th><th colspan="4" class="grp">월 누적 (12/1 ~ 12/4)</th></tr>
    <tr>${['매출', '매입', '이익금', '마진율', '매출', '매입', '이익금', '마진율'].map(l => `<th ${th}>${l}</th>`).join('')}</tr></thead><tbody>
    ${people.map(p => `<tr><td>${p.g}</td><td>${p.name}</td>${[p.d, p.m].map(v => `<td ${n}>${w(v.s)}</td><td ${n}>${w(v.t)}</td><td ${n}>${w(v.s - v.t)}</td><td ${n}>${pc(v.s, v.t)}</td>`).join('')}</tr>`).join('')}
    </tbody></table></div>`
  const COLS = ['No.', '주문번호', '업체명', '지점명', '담당자', '신규', '상담자', '처리자', '품명', '배송타입', '수량', '할인금액', '판매가', '배송비', '매출합계', '매입처', '매입배송비', '매입단가', '매입합계', '이익금', '마진율', '비고']
  let ono = 2512040001
  const det = (title, lines, counted) => {
    const s = sumOf(lines)
    return `<div class="blk"><h3 class="bar">${title} <span class="note">${lines.length ? lines.length + '줄' : '이 기간 없음'}</span></h3>${lines.length ? `<table class="dense"><thead><tr>${COLS.map(c => `<th ${th}>${c}</th>`).join('')}</tr></thead><tbody>
      ${lines.map((l, i) => `<tr class="${l.flag ? 'muted' : ''}"><td>${i + 1}</td><td><a>D${ono++}</a></td><td>${l.c}</td><td>${l.b}</td><td>${l.m}</td><td>${l.n}</td><td>${l.g}</td><td>${l.h}</td><td>${l.i}</td><td>${l.k}</td><td ${n}>${w(l.q)}</td><td ${n}>${w(l.dc)}</td><td ${n}>${w(l.sp)}</td><td ${n}>${w(l.sh)}</td><td ${n}>${l.flag ? `(${w(l.s)})` : w(l.s)}</td><td>${l.v ?? ''}</td><td ${n}>${w(l.vs)}</td><td ${n}>${l.vp.toLocaleString('ko-KR', { maximumFractionDigits: 2 })}</td><td ${n}>${l.flag ? `(${w(l.t)})` : w(l.t)}</td><td ${n}>${l.flag ? '-' : w(l.s - l.t)}</td><td ${n}>${l.flag ? '-' : pc(l.s, l.t)}</td><td>${[l.q < 0 ? '반품' : '', l.memo].filter(Boolean).join(' · ')}</td></tr>`).join('')}
      ${counted ? `<tr class="sub"><td colspan="14">소계 ${lines.filter(l => !l.flag).length}줄</td><td ${n}>${w(s.s)}</td><td colspan="3"></td><td ${n}>${w(s.t)}</td><td ${n}>${w(s.s - s.t)}</td><td ${n}>${pc(s.s, s.t)}</td><td></td></tr>` : ''}
      </tbody></table>` : ''}</div>`
  }
  return `<!DOCTYPE html><html lang="ko"><head><meta charset="utf-8"><title>매출정산 시안 — 권장안 (2026-12-10)</title><style>
  body{font-family:'Pretendard','맑은 고딕',sans-serif;background:#f1f5f9;color:#0f172a;margin:0;padding:24px}
  .memo{max-width:1500px;margin:0 auto 16px;background:#fffbeb;border:1px solid #f59e0b;border-radius:10px;padding:12px 16px;font-size:13px;line-height:1.7}
  .paper{max-width:1500px;margin:0 auto 20px;background:#fff;border:1px solid #cbd5e1;border-radius:12px;padding:28px}
  h1{font-size:22px;margin:0} h2{font-size:16px;margin:28px 0 8px;border-bottom:2px solid #334155;padding-bottom:4px}
  h3{font-size:14px;margin:0 0 6px} h3.bar{border-left:4px solid #64748b;padding-left:8px} .note{font-weight:400;color:#475569;font-size:12px}
  .blk{margin-bottom:28px;overflow-x:auto} table{border-collapse:collapse;width:100%;font-size:12px} table.narrow{width:auto}
  th,td{border:1px solid #cbd5e1;padding:4px 6px;white-space:nowrap} .th{background:#e2e8f0;font-weight:700;border-color:#94a3b8;text-align:center}
  .grp{background:#cbd5e1;font-weight:700;text-align:center;border-color:#94a3b8} .grp.tot{background:#94a3b8}
  .n{text-align:right;font-variant-numeric:tabular-nums} .lab{font-weight:600} .muted{color:#64748b}
  .tag{font-size:11px;color:#b45309;font-weight:600} .src{font-size:10px;color:#475569;font-weight:400}
  .sub td{background:#f1f5f9;font-weight:700} table.dense td{font-size:11.5px} a{color:#1d4ed8;text-decoration:underline dotted}
  .sign{border-collapse:collapse;width:auto} .sign td{height:52px;width:76px}
  .top{display:flex;justify-content:space-between;align-items:flex-start}
  </style></head><body>
  <div class="memo"><b>시안 안내</b> — 보내 주신 12월 4일 시트 숫자로 만든 권장안입니다. <b>예시</b>라고 적힌 줄(기타 · 집계 제외 · 사람별 월 누적)은 구성을 보여 주기 위한 가짜 숫자입니다.
  엑셀 다운로드 시안은 같은 폴더의 <b>매입매출현황표_시안_2026-12-04.xlsx</b>(첨부 양식 기준)입니다. 이 HTML은 화면 미리보기 · A3 인쇄본 시안입니다.</div>
  <div class="paper">
    <div class="top"><div><h1>일일 매출정산 (매입매출현황표)</h1><div style="font-size:13px;margin-top:4px">기준일 <b>2026년 12월 4일 (금)</b> · 작성자 김보현 · 묶음: 영업지원팀 / 홍창의 / 옥광일 / 김재형 / 기타</div></div>
    <table class="sign"><tr><th rowspan="2" class="th">결<br>재</th><th class="th">부 장</th><th class="th">대 표</th><th class="th">대 표</th></tr><tr><td></td><td></td><td></td></tr></table></div>
    <div style="font-size:12px;color:#334155;margin-top:6px">단위: 원 · 집계 제외: 상품권 · 샘플 · 선매입 입고 · 취소 · VIP · 선결제</div>

    <h2>1. 년정산</h2>
    <div class="blk"><table>${yearRows('2026년', Y26, true, same26, all26)}${yearRows('2025년', Y25, false, same25, all25)}${diffRow}</table>
    <div class="note" style="margin-top:4px">26년 1~10월 · 25년 1~12월 = 이전 엑셀 실적(고정값, 월 머리에 '고정'), 26년 11월부터 ERP 계산. 12월은 진행 중 — 작년 12월 전체와 비교.
    '같은 범위' 합계 = 두 해 모두 1월 ~ 지난달(11월) — 직전 대비 · 증감율은 이 칸으로 봅니다. (시안의 11월은 엑셀 값을 넣었습니다 — 실제는 ERP 계산값)</div></div>

    <h2>2. 월정산</h2>${across('월 누적 (12/1 ~ 12/4)', mtd)}
    <h2>3. 일정산</h2>${across('일 누적 (12/4)', day)}${ppl}
  </div>
  <div class="paper">
    <h2 style="margin-top:0">4. 일정산 내역 · 2026년 12월 4일 (금)</h2>
    ${groups.map(g => det(g.label, g.lines, true)).join('')}
    ${det('샘플 — 집계 제외', samples, false)}${det('선매입 입고 — 집계 제외', stockIn, false)}
    ${det('집계 제외 내역 — 취소 · VIP · 선결제', excluded, false)}
    <div class="note">화면에서는 주문번호를 누르면 주문 상세가 새 창으로 열립니다(시안의 주문번호는 가짜). 엑셀에는 주문번호 칸이 없습니다(첨부 양식과 동일).</div>
  </div></body></html>`
}

excel().then(() => { fs.writeFileSync(OUT + '/매출정산_시안_권장안.html', html()); console.log('ok') })
