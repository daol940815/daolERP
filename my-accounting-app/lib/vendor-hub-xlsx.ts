import ExcelJS from 'exceljs'

// 매출처 관리(지점) 엑셀 — 서식 한 곳 (2026-12-31 사용자 제공 양식 '매출처관리_지점_2026-12-31_옥광일.xlsx' 그대로)
//  · 시트: '매출처 관리(지점)'(전체) + 은행 5곳(하나은행 · IBK기업은행 · 우리은행 · 신한은행 · KB국민은행) + '기타업체'.
//    은행 시트는 소속 업체(업체명)가 그 은행이거나 이름이 '은행명 …'으로 시작하는 줄(hubXlsxBankOf), 나머지는 모두 기타업체. 줄 순서는 첫 시트와 같다.
//  · 은행 · 기타업체 시트는 매출처명 · 담당직원 두 칸만 보이고 나머지 칸은 숨김(값은 들어 있음 — 숨기기 취소로 펼친다).
//  · 머리줄: 남색 바탕 · 흰 굵은 글자 · 가운데, 칸 사이 흰 선. 본문: 맑은 고딕 10, 줄마다 옅은 회색 가로선, 눈금선 없음.
//  · 첫 줄 · 첫 칸 고정, 자동 필터, 상태 칸 조건부 서식(수금지연 빨강 · 정상 초록 · 주문 없음 회색), A4 가로 · 한 쪽 너비 · 머리줄 반복 인쇄.
// 칸을 추가 · 삭제 · 이동하면 HUB_XLSX_COLUMNS 한 곳만 고친다(너비 · 정렬 · 숫자 서식이 같이 따라온다).

type Kind = 'name' | 'text' | 'center' | 'num' | 'pct'
export const HUB_XLSX_COLUMNS: { key: string; width: number; kind: Kind }[] = [
  { key: '매출처명', width: 41.44140625, kind: 'name' },
  { key: '업체명', width: 40.33203125, kind: 'text' },
  { key: '지점명', width: 25.44140625, kind: 'text' },
  { key: '업체 불일치', width: 14.77734375, kind: 'text' },
  { key: '상위 조직', width: 17.33203125, kind: 'text' },
  { key: '활성', width: 9.88671875, kind: 'center' },
  { key: '사업자번호', width: 14.21875, kind: 'center' },
  { key: '담당직원', width: 12.77734375, kind: 'text' },
  { key: '추가담당', width: 12.77734375, kind: 'text' },
  { key: '거래처 담당자', width: 25, kind: 'text' },
  { key: '주문수', width: 11.33203125, kind: 'num' },
  { key: '기간매출', width: 12.77734375, kind: 'num' },
  { key: '수금액', width: 11.33203125, kind: 'num' },
  { key: '수금율(%)', width: 14.77734375, kind: 'pct' },
  { key: '미수잔액', width: 12.77734375, kind: 'num' },
  { key: '90일초과미수', width: 16.44140625, kind: 'num' },
  { key: 'VIP누적', width: 13.21875, kind: 'num' },
  { key: '최근주문일', width: 14.21875, kind: 'center' },
  { key: '상태', width: 9.88671875, kind: 'center' },
  { key: '주문유형', width: 12.77734375, kind: 'center' },
  { key: '신규', width: 9.88671875, kind: 'center' },
  { key: '이탈', width: 9.88671875, kind: 'center' },
]
export const HUB_XLSX_MAIN_SHEET = '매출처 관리(지점)'
export const HUB_XLSX_BANKS = ['하나은행', 'IBK기업은행', '우리은행', '신한은행', 'KB국민은행']
export const HUB_XLSX_ETC_SHEET = '기타업체'
const SHOWN_IN_GROUP_SHEETS = new Set(['매출처명', '담당직원'])   // 은행 · 기타업체 시트에서 보이는 칸

export type HubXlsxRow = Record<string, string | number>

const FONT = '맑은 고딕'
const INK = 'FF262626', LINE = 'FFD9D9D9', WHITE = 'FFFFFFFF', NAVY = 'FF1F3864'
const NUM_FMT = '#,##0;\\-#,##0;"-"'   // 0은 '-'로
const thin = (argb: string) => ({ style: 'thin' as const, color: { argb } })

const bodyFont = { name: FONT, size: 10, color: { argb: INK } }
const bodyStyle = (kind: Kind, first: boolean): Partial<ExcelJS.Style> => ({
  font: kind === 'name' ? { ...bodyFont, bold: true } : bodyFont,
  // 줄마다 위 · 아래 옅은 선 — 첫 시트의 머리줄 바로 아래 줄만 아래 선만(양식 그대로. 은행 · 기타업체 시트는 첫 줄도 위 · 아래)
  border: first ? { bottom: thin(LINE) } : { top: thin(LINE), bottom: thin(LINE) },
  alignment: kind === 'name' || kind === 'text' ? { horizontal: 'left', vertical: 'middle', indent: 1 }
    : kind === 'center' ? { horizontal: 'center', vertical: 'middle' }
    : { horizontal: 'right', vertical: 'middle' },
  ...(kind === 'num' ? { numFmt: NUM_FMT } : kind === 'pct' ? { numFmt: '0' } : {}),
})
const headStyle = (i: number, last: number): Partial<ExcelJS.Style> => ({
  font: { name: FONT, size: 10, bold: true, color: { argb: WHITE } },
  fill: { type: 'pattern', pattern: 'solid', fgColor: { argb: NAVY } },
  alignment: { horizontal: 'center', vertical: 'middle' },
  border: i === 0 ? { right: thin(WHITE) } : i === last ? { left: thin(WHITE) } : { left: thin(WHITE), right: thin(WHITE) },
})

function addSheet(wb: ExcelJS.Workbook, name: string, rows: HubXlsxRow[], compact: boolean) {
  const cols = HUB_XLSX_COLUMNS
  const lastCol = cols.length - 1
  const ws = wb.addWorksheet(name, {
    views: [{ state: 'frozen', xSplit: 1, ySplit: 1, showGridLines: false }],
    properties: { defaultRowHeight: 17.25 },
    pageSetup: {
      paperSize: 9, orientation: 'landscape', fitToPage: true, fitToWidth: 1, fitToHeight: 0, horizontalCentered: true,
      margins: { left: 0.7, right: 0.7, top: 0.75, bottom: 0.75, header: 0.3, footer: 0.3 },
      printTitlesRow: '1:1',
    },
  })
  cols.forEach((c, i) => {
    const col = ws.getColumn(i + 1)
    col.width = c.width
    if (compact && !SHOWN_IN_GROUP_SHEETS.has(c.key)) col.hidden = true
  })

  const head = ws.getRow(1)
  head.height = 27.95
  cols.forEach((c, i) => { const cell = head.getCell(i + 1); cell.value = c.key; cell.style = headStyle(i, lastCol) })

  // 같은 모양의 서식은 한 개만 만들어 나눠 쓴다(줄 수가 많다)
  const styles = { first: cols.map(c => bodyStyle(c.kind, true)), rest: cols.map(c => bodyStyle(c.kind, false)) }
  rows.forEach((r, ri) => {
    const row = ws.getRow(ri + 2)
    row.height = 18.95
    cols.forEach((c, i) => {
      const cell = row.getCell(i + 1)
      cell.value = r[c.key] ?? ''
      cell.style = (ri === 0 && !compact ? styles.first : styles.rest)[i]
    })
  })

  const last = Math.max(rows.length + 1, 2)
  ws.autoFilter = { from: 'A1', to: `${ws.getColumn(cols.length).letter}${rows.length + 1}` }
  const statusLetter = ws.getColumn(cols.findIndex(c => c.key === '상태') + 1).letter
  const tint = (argb: string): ExcelJS.Fill => ({ type: 'pattern', pattern: 'solid', bgColor: { argb } })
  ws.addConditionalFormatting({
    ref: `${statusLetter}2:${statusLetter}${last}`,
    rules: [
      { type: 'containsText', operator: 'containsText', text: '수금지연', priority: 1, style: { font: { bold: true, italic: false, color: { argb: 'FFC00000' } }, fill: tint('FFFDE9E7') } },
      { type: 'containsText', operator: 'containsText', text: '정상', priority: 2, style: { font: { color: { argb: 'FF1E6B3A' } }, fill: tint('FFE6F4EA') } },
      { type: 'containsText', operator: 'containsText', text: '주문 없음', priority: 3, style: { font: { color: { argb: 'FF8C8C8C' } } } },
    ],
  })
}

// 어느 은행 시트에 넣을 줄인가 — 소속 업체(업체명)가 그 은행이면 그 은행, 아니면 매출처 이름이 '은행명 …'으로 시작할 때
// (소속 업체를 아직 지정하지 않은 지점 — 양식에서도 은행 시트에 들어 있었다). 어디에도 안 맞으면 기타업체.
export function hubXlsxBankOf(r: HubXlsxRow): string | null {
  const group = String(r['업체명'] ?? ''), name = String(r['매출처명'] ?? '')
  return HUB_XLSX_BANKS.find(b => group === b) ?? HUB_XLSX_BANKS.find(b => name === b || name.startsWith(`${b} `)) ?? null
}

export async function buildHubXlsx(rows: HubXlsxRow[]): Promise<Buffer> {
  const wb = new ExcelJS.Workbook()
  addSheet(wb, HUB_XLSX_MAIN_SHEET, rows, false)
  const bankOf = rows.map(hubXlsxBankOf)
  for (const b of HUB_XLSX_BANKS) addSheet(wb, b, rows.filter((_, i) => bankOf[i] === b), true)
  addSheet(wb, HUB_XLSX_ETC_SHEET, rows.filter((_, i) => bankOf[i] === null), true)
  return finishXlsx(Buffer.from(await wb.xlsx.writeBuffer()))
}

// 저장된 파일을 양식과 같게 두 군데 손본다(exceljs가 쓰지 못하는 것).
//  ① 기본 글꼴(표준 스타일)을 맑은 고딕 12로 — 엑셀은 열 너비를 '기본 글꼴의 숫자 한 글자 폭' 단위로 계산하는데 exceljs는 기본 글꼴을
//     Calibri 11로 고정해 써서, 같은 너비 숫자라도 양식보다 칸이 좁게 그려진다(거래명세서에서 같은 문제 — lib/trade-statement.ts).
//     styles.xml의 첫 글꼴만 바꾼다 — 칸에 직접 지정한 글꼴(맑은 고딕 10)은 그대로.
//  ② 조건부 서식 '특정 텍스트 포함' 규칙에 operator · text 속성을 채운다 — exceljs는 수식만 쓰는데, 속성이 없으면
//     엑셀이 아닌 프로그램(한셀 · LibreOffice 등)에서 색이 칠해지지 않고 엑셀의 규칙 관리 창에도 글자가 비어 보인다.
async function finishXlsx(buf: Buffer): Promise<Buffer> {
  const JSZip = (await import('jszip')).default
  const zip = await JSZip.loadAsync(buf)
  let changed = false
  const patch = async (path: string, fn: (xml: string) => string) => {
    const file = zip.file(path)
    if (!file) return
    const xml = await file.async('string')
    const fixed = fn(xml)
    if (fixed !== xml) { zip.file(path, fixed); changed = true }
  }
  await patch('xl/styles.xml', xml => xml.replace(/(<fonts[^>]*>)<font>[\s\S]*?<\/font>/,
    '$1<font><sz val="12"/><color theme="1"/><name val="맑은 고딕"/><family val="2"/><charset val="129"/></font>'))
  for (const path of Object.keys(zip.files).filter(f => /^xl\/worksheets\/sheet\d+\.xml$/.test(f))) {
    await patch(path, xml => xml.replace(/<cfRule type="containsText"((?: (?:dxfId|priority)="\d+")+)>(<formula>NOT\(ISERROR\(SEARCH\(&quot;([^&<]*)&quot;,)/g,
      '<cfRule type="containsText"$1 operator="containsText" text="$3">$2'))
  }
  return changed ? Buffer.from(await zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' })) : buf
}
