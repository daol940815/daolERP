// 거래명세서 PDF (2026-12-07 사용자 결정 B안 — 서버에서 직접 생성, 외부 변환 서비스 없음)
// 엑셀 양식(lib/trade-statement.ts buildStatementExcel)과 같은 칸 · 행 높이 · 병합 · 로고 · 도장 위치를 PDF로 다시 그린다.
// 엑셀의 'A4 가로 · 한 장에 맞춤(fitToPage)'처럼 B~O열 · 1행~특이사항 행 전체를 인쇄 가능 영역에 같은 배율로 맞춘다.
// 글꼴: Noto Sans KR(SIL OFL 1.1 — @expo-google-fonts/noto-sans-kr 400Regular를 pyftsubset으로 한글 음절 · 자모 · 기호 · 전각만 남기고 GSUB/GPOS/GDEF 제거,
//   assets/fonts/NotoSansKR-Regular.ttf) — 엑셀의 맑은 고딕 대신. 한자는 들어 있지 않다(품명에 한자가 있으면 빈칸). 제목만 굵게(겹쳐 그리기).
// **양식을 고치면 엑셀(buildStatementExcel)과 이 파일을 함께 고칠 것.**
import { readFile } from 'fs/promises'
import path from 'path'
import { STMT_ADDRESS, STMT_BIZ_NO, STMT_CEO, STMT_COMPANY, STMT_JONGMOK, STMT_UPTAE, koreanAmount, type StatementData, type StatementItem } from './trade-statement'
import { COMPANY_FAX, COMPANY_TEL } from './po-form'
import { DAOL_LOGO_PNG_B64, DAOL_STAMP_PNG_B64 } from './statement-assets'

const FONT_PATH = path.join(process.cwd(), 'assets', 'fonts', 'NotoSansKR-Regular.ttf')
let fontCache: Buffer | null = null

// 엑셀 열 너비(숫자 '0' 글자 수) → px. 맑은 고딕 11의 숫자 폭 ≈ 8px. 배율은 아래에서 한 번에 맞추므로 비율만 맞으면 된다
const colPx = (w: number) => w * 8 + 5
const PT_PER_PX = 0.75

/** 엑셀과 같은 내용의 거래명세서 PDF */
export async function buildStatementPdf(data: StatementData): Promise<Buffer> {
  const { PDFDocument, rgb } = await import('pdf-lib')
  const fontkit = (await import('@pdf-lib/fontkit')).default
  const doc = await PDFDocument.create()
  doc.registerFontkit(fontkit)
  if (!fontCache) fontCache = await readFile(FONT_PATH)
  // subset: true 는 이 글꼴에서 글자가 빠진다(pdf-lib 서브셋 문제 — fontkit 0.0.4 · 1.1.1 모두 재현, 2026-12-07 확인).
  // 글꼴은 미리 한글 · 기호만 남기고 조합 표(GSUB · GPOS)를 뺀 2.6MB 서브셋이라 통째로 넣는다 — PDF 1장 약 1.1MB(메일 첨부 한도 10MB 안)
  const font = await doc.embedFont(fontCache, { subset: false })
  doc.setTitle('거래명세서')
  doc.setCreator('daolERP')

  // ── 칸 너비 (엑셀과 같은 규칙 — 긴 품명이면 E열을 넓힌다) ──
  const widths = [2.62, 8.62, 6.62, 4.62, 33.75, 8.62, 3.62, 9.62, 12.62, 3.62, 10.62, 6.62, 7.62, 8.62, 20.62, 2.62, 9.0]
  const nameUnits = (name: string) => {
    let w = 0
    for (const ch of name) w += /[ᄀ-ᇿ⺀-꓏가-힯豈-﫿＀-￯℀-⅏]/.test(ch) ? 1.9 : 1.05
    return w
  }
  const longest = Math.max(0, ...data.items.map(it => nameUnits(String(it.item_name ?? ''))))
  widths[4] = Math.max(widths[4], Math.ceil((longest + 2 - widths[2] - widths[3]) * 100) / 100)

  // ── 행 (엑셀 행 번호 그대로, 높이 pt) ──
  const rows: (StatementItem | null)[] = [...data.items]
  while (rows.length < 6) rows.push(null)
  const itemFirst = 15
  const itemLast = itemFirst + rows.length - 1
  const sumRow = itemLast + 1
  const spacerRow = sumRow + 1
  const noteRow = spacerRow + 1
  const rowH: Record<number, number> = { 1: 9.95, 2: 80.1, 3: 20.1, 9: 9.95, 10: 27.95, 11: 9.95, 12: 35.1, 13: 20.1, 14: 27.95 }
  for (let r = 4; r <= 8; r++) rowH[r] = 27.95
  for (let r = itemFirst; r <= sumRow; r++) rowH[r] = 27.95
  rowH[spacerRow] = 15
  rowH[noteRow] = 111.75

  // 인쇄 영역 B(2)~O(15) × 1~noteRow, A4 가로 · 여백(엑셀 값: 좌우 0.236in · 위아래 0.748in) 안에 한 장으로 맞춤 · 가로 가운데
  const PAGE_W = 841.89, PAGE_H = 595.28
  const ML = 0.2362 * 72, MT = 0.748 * 72
  const areaW = PAGE_W - ML * 2, areaH = PAGE_H - MT * 2
  const rawColW = (c: number) => colPx(widths[c - 1]) * PT_PER_PX   // c = 1(A)…
  let rawW = 0
  for (let c = 2; c <= 15; c++) rawW += rawColW(c)
  let rawH = 0
  for (let r = 1; r <= noteRow; r++) rawH += rowH[r] ?? 20.1
  const k = Math.min(1, areaW / rawW, areaH / rawH)
  const x0 = (PAGE_W - rawW * k) / 2
  const y0 = MT   // 위에서부터
  const colX: Record<number, number> = {}
  { let x = x0; for (let c = 2; c <= 16; c++) { colX[c] = x; if (c <= 15) x += rawColW(c) * k } }
  const rowY: Record<number, number> = {}   // 행 위쪽 y(위에서부터 거리)
  { let y = y0; for (let r = 1; r <= noteRow + 1; r++) { rowY[r] = y; y += (rowH[r] ?? 20.1) * k } }

  const page = doc.addPage([PAGE_W, PAGE_H])
  const BLACK = rgb(0, 0, 0), GRAY = rgb(0xd9 / 255, 0xd9 / 255, 0xd9 / 255), RED = rgb(1, 0, 0)
  const LINE = 0.6 * Math.max(k, 0.6)
  const yy = (top: number) => PAGE_H - top   // 위에서부터 → pdf 좌표
  const colIdx = (letter: string) => letter.charCodeAt(0) - 64
  // 'C4:E4' 같은 범위 → 사각형
  const rect = (range: string) => {
    const [a, b = a] = range.split(':')
    const c1 = colIdx(a[0]), r1 = Number(a.slice(1)), c2 = colIdx(b[0]), r2 = Number(b.slice(1))
    return { x: colX[c1], top: rowY[r1], w: colX[c2 + 1] - colX[c1], h: rowY[r2 + 1] - rowY[r1] }
  }
  const fill = (range: string, color = GRAY) => {
    const r = rect(range)
    page.drawRectangle({ x: r.x, y: yy(r.top + r.h), width: r.w, height: r.h, color })
  }
  const hline = (x1: number, x2: number, top: number, t = LINE) => page.drawLine({ start: { x: x1, y: yy(top) }, end: { x: x2, y: yy(top) }, thickness: t, color: BLACK })
  const vline = (x: number, t1: number, t2: number, t = LINE) => page.drawLine({ start: { x, y: yy(t1) }, end: { x, y: yy(t2) }, thickness: t, color: BLACK })
  const box = (range: string) => {
    const r = rect(range)
    hline(r.x, r.x + r.w, r.top); hline(r.x, r.x + r.w, r.top + r.h)
    vline(r.x, r.top, r.top + r.h); vline(r.x + r.w, r.top, r.top + r.h)
  }
  const fs11 = 11 * k
  type Align = 'center' | 'left' | 'right' | 'dist'
  const text = (range: string, s: string, o: { size?: number; align?: Align; color?: ReturnType<typeof rgb>; bold?: boolean; indent?: number } = {}) => {
    if (!s) return
    const r = rect(range)
    let size = o.size ?? fs11
    const pad = (o.indent ?? 0) * 8 * PT_PER_PX * k + 2 * k
    // 칸보다 길면 글자를 줄인다(엑셀은 칸 밖으로 넘치거나 잘림 — PDF는 잘리지 않게)
    const maxW = r.w - pad * 2
    while (size > 5 && font.widthOfTextAtSize(s, size) > maxW) size -= 0.25
    const tw = font.widthOfTextAtSize(s, size)
    const by = yy(r.top + r.h / 2) - size * 0.36   // 세로 가운데(글꼴 기준선 보정)
    const draw = (str: string, x: number) => {
      page.drawText(str, { x, y: by, size, font, color: o.color ?? BLACK })
      if (o.bold) { page.drawText(str, { x: x + size * 0.025, y: by, size, font, color: o.color ?? BLACK }); page.drawText(str, { x: x + size * 0.05, y: by, size, font, color: o.color ?? BLACK }) }
    }
    if (o.align === 'dist' && s.length > 1) {
      // 양쪽 맞춤(엑셀 distributed + 들여쓰기) — 글자를 칸 너비에 고르게 펼친다
      const chars = Array.from(s)
      const ws = chars.map(ch => font.widthOfTextAtSize(ch, size))
      const gap = (maxW - ws.reduce((a, b) => a + b, 0)) / (chars.length - 1)
      let x = r.x + pad
      chars.forEach((ch, i) => { draw(ch, x); x += ws[i] + gap })
      return
    }
    const x = o.align === 'left' ? r.x + pad : o.align === 'right' ? r.x + r.w - pad - tw : r.x + (r.w - tw) / 2
    draw(s, x)
  }
  // 엑셀 회계 서식(#,##0 · 0은 '-')처럼 오른쪽 맞춤
  const acct = (n: number) => (Math.round(n) === 0 ? '-' : Math.round(n).toLocaleString('ko-KR'))

  // ── 제목 (2행, 위아래 이중선) ──
  text('B2:O2', '거 래 명 세 서', { size: 30 * k, bold: true })
  const t2 = rect('B2:O2')
  for (const top of [t2.top, t2.top + t2.h]) { hline(t2.x, t2.x + t2.w, top - 1.2 * k); hline(t2.x, t2.x + t2.w, top + 1.2 * k) }

  // ── 정보 표 (4~8행) ──
  const dateTxt = (() => {
    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(data.order_date ?? '')
    return m ? `${m[2]}-${m[3]}-${m[1].slice(2)}` : (data.order_date ?? '')   // 엑셀 표시 형식 mm-dd-yy 와 같게
  })()
  const customer = [data.bank_name, data.branch_name].filter(Boolean).join(' ')
  const info: { range: string; v: string; label?: boolean; left?: boolean }[] = [
    { range: 'B4:C4', v: '일자', label: true }, { range: 'D4:G4', v: dateTxt },
    { range: 'I4:J4', v: '사업자번호', label: true }, { range: 'K4:O4', v: STMT_BIZ_NO },
    { range: 'B5:C5', v: '제목', label: true }, { range: 'D5:G5', v: '거래명세서' },
    { range: 'I5:J5', v: '상호', label: true }, { range: 'K5:L5', v: STMT_COMPANY },
    { range: 'M5:N5', v: '대표자', label: true }, { range: 'O5', v: STMT_CEO, left: true },
    { range: 'B6:C6', v: '거래처', label: true }, { range: 'D6:G6', v: customer },
    { range: 'I6:J6', v: '소재지', label: true }, { range: 'K6:O6', v: STMT_ADDRESS },
    { range: 'B7:C7', v: '담당자', label: true }, { range: 'D7:G7', v: data.manager_name ?? '' },
    { range: 'I7:J7', v: '업태', label: true }, { range: 'K7:L7', v: STMT_UPTAE },
    { range: 'M7:N7', v: '종목', label: true }, { range: 'O7', v: STMT_JONGMOK },
    { range: 'B8:C8', v: '연락처', label: true }, { range: 'D8:G8', v: data.phone ?? '' },
    { range: 'I8:J8', v: '전화번호', label: true }, { range: 'K8:L8', v: COMPANY_TEL },
    { range: 'M8:N8', v: '팩스', label: true }, { range: 'O8', v: COMPANY_FAX },
  ]
  for (const c of info) if (c.label) fill(c.range)
  for (const c of info) {
    box(c.range)
    text(c.range, c.v, c.label ? { align: 'dist', indent: 1 } : c.left ? { align: 'left', indent: 1 } : {})
  }

  // ── 총 금액 (12행 — 윤곽선만) ──
  const r12 = rect('B12:O12')
  hline(r12.x, r12.x + r12.w, r12.top); hline(r12.x, r12.x + r12.w, r12.top + r12.h)
  vline(r12.x, r12.top, r12.top + r12.h); vline(r12.x + r12.w, r12.top, r12.top + r12.h)
  text('B12:K12', `총 금액 : 일금${koreanAmount(data.total_amount)}원정`, { size: 13 * k, align: 'left', indent: 1 })
  text('L12:N12', `₩ ${Math.round(data.total_amount).toLocaleString('ko-KR')}`, { size: 13 * k })
  const allExempt = data.items.length > 0 && data.items.every(it => it.tax_exempt)
  text('O12', allExempt ? '(면세)' : '(VAT포함)', { size: 13 * k, color: RED })

  // ── 품목 표 ──
  const head: [string, string][] = [['B14', 'NO'], ['C14:E14', '품명'], ['F14', '수량'], ['G14:H14', '단가'], ['I14', '공급가액'], ['J14:K14', '부가세'], ['L14:M14', '합계'], ['N14:O14', '비고']]
  for (const [rg] of head) fill(rg)
  for (const [rg, label] of head) { box(rg); text(rg, label) }
  const supplyOf = (it: StatementItem) => (it.tax_exempt ? it.amount : it.amount / 1.1)
  rows.forEach((it, i) => {
    const r = itemFirst + i
    const cells: [string, string, Align][] = [
      [`B${r}`, it ? String(i + 1) : '', 'center'],
      [`C${r}:E${r}`, it?.item_name ?? '', 'center'],
      [`F${r}`, it ? acct(it.quantity) : '', 'right'],
      [`G${r}:H${r}`, it ? acct(it.unit_price) : '', 'right'],
      [`I${r}`, it ? acct(supplyOf(it)) : '', 'right'],
      [`J${r}:K${r}`, it ? acct(it.amount - supplyOf(it)) : '', 'right'],
      [`L${r}:M${r}`, it ? acct(it.amount) : '', 'right'],
      [`N${r}:O${r}`, it?.memo ?? '', 'center'],
    ]
    for (const [rg, v, al] of cells) { box(rg); text(rg, v, { align: al, indent: al === 'right' ? 0.5 : 0 }) }
  })
  // 합계 행 — 회색, 단가 · 공급가액 · 부가세 · 합계 합(엑셀 수식과 같은 값), 합계는 빨간 글씨
  const supplySum = data.items.reduce((s, it) => s + supplyOf(it), 0)
  const unitSum = data.items.reduce((s, it) => s + it.unit_price, 0)
  const sumCells: [string, string, Align, boolean][] = [
    [`B${sumRow}:E${sumRow}`, '합계', 'center', false], [`F${sumRow}`, '', 'right', false],
    [`G${sumRow}:H${sumRow}`, acct(unitSum), 'right', false], [`I${sumRow}`, acct(supplySum), 'right', false],
    [`J${sumRow}:K${sumRow}`, acct(data.total_amount - supplySum), 'right', false],
    [`L${sumRow}:M${sumRow}`, acct(data.total_amount), 'right', true], [`N${sumRow}:O${sumRow}`, '', 'center', false],
  ]
  fill(`B${sumRow}:O${sumRow}`)
  for (const [rg, v, al, red] of sumCells) { box(rg); text(rg, v, { align: al, indent: al === 'right' ? 0.5 : 0, color: red ? RED : undefined }) }

  // 특이사항 칸(비움)
  box(`B${noteRow}:O${noteRow}`)

  // ── 로고 · 도장 (엑셀과 같은 자리: EMU 오프셋 → px → pt, 같은 배율) ──
  const EMU_PX = 9525
  const placeImg = async (b64: string, col0: number, colOffEmu: number, row0: number, rowOffEmu: number, wPx: number, hPx: number) => {
    const img = await doc.embedPng(Buffer.from(b64, 'base64'))
    const x = colX[col0 + 1] + (colOffEmu / EMU_PX) * PT_PER_PX * k
    const top = rowY[row0 + 1] + (rowOffEmu / EMU_PX) * PT_PER_PX * k
    const w = wPx * PT_PER_PX * k, h = hPx * PT_PER_PX * k
    page.drawImage(img, { x, y: yy(top + h), width: w, height: h })
  }
  await placeImg(DAOL_LOGO_PNG_B64, 13, 299223, 1, 235323, 127.93, 66.65)
  await placeImg(DAOL_STAMP_PNG_B64, 14, 760319, 2, 44823, 73.92, 76.94)

  return Buffer.from(await doc.save())
}

export const statementPdfFileName = (xlsxName: string) => xlsxName.replace(/\.xlsx$/i, '.pdf')
