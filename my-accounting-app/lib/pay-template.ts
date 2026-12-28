// 급여 표 양식 엑셀 만들기 (2026-12-21) — /api/hr/salary/template 이 쓴다. 모양은 회사 급여 표를 따르고, 올리기(lib/pay-table-upload.ts)가 그대로 읽는다.
import ExcelJS from 'exceljs'
import { sortTerms, termAt, type PayTerm } from '@/lib/dc-pension'
import { PAY_KEY_HEADER } from '@/lib/pay-table-upload'

export interface TemplateEmp { id: string; name: string; position: string | null; hire_date: string | null; resign_date: string | null }

export function buildPayTemplate({ emps, terms: termMap, years, today }: { emps: TemplateEmp[]; terms: Map<string, PayTerm[]>; years: number[]; today: string }): ExcelJS.Workbook {
  const t = { map: termMap }
  // ── 엑셀 ──
  const wb = new ExcelJS.Workbook()
  const ws = wb.addWorksheet('급여 표')
  const font = { name: '맑은 고딕', size: 10 }
  const fill = (argb: string) => ({ type: 'pattern' as const, pattern: 'solid' as const, fgColor: { argb } })
  const border = { style: 'thin' as const, color: { argb: 'FF94A3B8' } }
  const box = { top: border, left: border, bottom: border, right: border }

  // 칸 배치: A 번호 · B 이름 · C 직위 · D 입사일 · 연도마다 [월급, 기타] · 마지막 해 구성 3칸 · 관리 키
  const yCol = (i: number) => 5 + i * 2           // 월급 칸(1부터)
  const compCol = 5 + years.length * 2            // 기본급
  const keyCol = compCol + 3
  const lastYear = years[years.length - 1]

  ws.mergeCells(1, 1, 1, keyCol - 1)
  ws.getCell(1, 1).value = `직원 급여 표 (월급 · 세전) — ERP 급여 · 퇴직연금 양식 · 작성 ${today}`
  ws.getCell(1, 1).font = { ...font, size: 13, bold: true }
  // 2줄: 연도(병합) — 올리기가 이 줄로 연도를 읽는다
  ws.getCell(2, 1).value = '직원'
  ws.mergeCells(2, 1, 2, 4)
  years.forEach((y, i) => { ws.mergeCells(2, yCol(i), 2, yCol(i) + 1); ws.getCell(2, yCol(i)).value = `${y}년` })
  ws.mergeCells(2, compCol, 2, compCol + 2)
  ws.getCell(2, compCol).value = `${lastYear}년`
  // 3줄: 머리줄
  const head: [number, string][] = [[1, '번호'], [2, '이름'], [3, '직위'], [4, '입사일'], [compCol, '기본급'], [compCol + 1, '비과세'], [compCol + 2, '성과급'], [keyCol, PAY_KEY_HEADER]]
  years.forEach((_, i) => { head.push([yCol(i), '월급']); head.push([yCol(i) + 1, '기타']) })
  for (let r = 2; r <= 3; r++) for (let c = 1; c <= keyCol; c++) {
    const cell = ws.getCell(r, c)
    cell.font = { ...font, bold: true }
    cell.alignment = { horizontal: 'center', vertical: 'middle', wrapText: true }
    cell.fill = fill(c >= compCol && c < keyCol ? 'FFE0F2FE' : 'FFE2E8F0')
    cell.border = box
  }
  head.forEach(([c, h]) => { ws.getCell(3, c).value = h })
  ws.getRow(3).height = 20

  const shortDate = (d: string) => `${d.slice(2, 4)}.${d.slice(5, 7)}.${d.slice(8, 10)}`
  let r = 4
  emps.forEach((e, idx) => {
    const terms = sortTerms(t.map.get(e.id) ?? []) as PayTerm[]
    const row = ws.getRow(r)
    row.getCell(1).value = idx + 1
    row.getCell(2).value = e.name
    row.getCell(3).value = e.position ?? ''
    row.getCell(4).value = e.hire_date ?? ''
    years.forEach((y, i) => {
      const start = e.hire_date && e.hire_date > `${y}-01-01` ? e.hire_date : `${y}-01-01`
      const notYet = !e.hire_date || e.hire_date > `${y}-12-31` || (e.resign_date && e.resign_date < `${y}-01-01`)
      const cell = row.getCell(yCol(i))
      const cur = notYet ? null : termAt(terms, start)
      cell.value = cur ? cur.monthly_pay : null
      cell.numFmt = '#,##0'
      if (notYet) cell.fill = fill('FFF1F5F9')
      // 그 해 중간 변경(1월 1일 · 입사일이 아닌 날) — 글로 보여 준다. 고칠 때는 ERP 화면에서 날짜로 등록
      const mid = terms.filter(x => x.effective_from > start && x.effective_from <= `${y}-12-31`)
      const memo = mid.map(x => `${shortDate(x.effective_from)}부터 ${x.monthly_pay.toLocaleString('ko-KR')}원`).join(', ')
      row.getCell(yCol(i) + 1).value = notYet ? '' : memo
    })
    const lastStart = e.hire_date && e.hire_date > `${lastYear}-01-01` ? e.hire_date : `${lastYear}-01-01`
    // 구성은 마지막 해 안에서 시작한 줄일 때만 채운다(앞선 해 구성이 새 인상 줄에 붙지 않게) · 그 해 재직하지 않으면 비움
    const lastIn = !!e.hire_date && e.hire_date <= `${lastYear}-12-31` && !(e.resign_date && e.resign_date < `${lastYear}-01-01`)
    const lastTerm = lastIn ? termAt(terms, lastStart) : null
    const last = lastTerm && lastTerm.effective_from >= `${lastYear}-01-01` ? lastTerm : null
    ;[last?.base_pay, last?.nontax_pay, last?.other_pay].forEach((v, j) => { const c = row.getCell(compCol + j); c.value = v ?? null; c.numFmt = '#,##0' })
    row.getCell(keyCol).value = e.id
    for (let c = 1; c <= keyCol; c++) {
      const cell = row.getCell(c)
      const isMemo = c > 4 && c < compCol && (c - 5) % 2 === 1
      cell.font = font
      cell.border = box
      cell.alignment = { vertical: 'middle', horizontal: c === 1 || c === 3 || c === 4 ? 'center' : isMemo || c === 2 ? 'left' : 'right', wrapText: isMemo }
    }
    if (e.resign_date) row.getCell(2).note = `퇴사 ${e.resign_date}`
    r++
  })
  if (!emps.length) { ws.getCell(4, 1).value = '대상 직원이 없습니다.'; ws.getCell(4, 1).font = font }

  ws.getColumn(1).width = 5; ws.getColumn(2).width = 10; ws.getColumn(3).width = 9; ws.getColumn(4).width = 11
  years.forEach((_, i) => { ws.getColumn(yCol(i)).width = 12; ws.getColumn(yCol(i) + 1).width = 18 })
  ;[0, 1, 2].forEach(j => { ws.getColumn(compCol + j).width = 11 })
  ws.getColumn(keyCol).width = 38
  ws.getColumn(keyCol).hidden = true   // 관리 키 — 올릴 때 직원 찾기용
  ws.views = [{ state: 'frozen', xSplit: 4, ySplit: 3 }]

  // 작성 방법 시트
  const guide = wb.addWorksheet('작성 방법')
  const lines = [
    '급여 표 작성 방법',
    '',
    `1. 칸마다 그 해 월급(세전 합계, 비과세 포함)을 원 단위로 적습니다. 미리 채워진 값은 ERP에 기록된, 그 해 1월 1일(입사한 해는 입사일)에 적용되던 월급입니다.`,
    '2. 새해 인상분은 그 해 칸에 적고 올리면, 그 해 1월 1일부터 적용되는 줄이 추가됩니다(올릴 때 적용 시작 월을 바꿀 수 있음).',
    '3. 해 중간에 바뀐 월급은 이 양식에 넣지 말고 ERP 급여 · 퇴직연금 › 급여 이력에서 바뀐 날짜로 등록하세요. "기타" 칸에 보이는 해 중간 변경은 참고용입니다.',
    `4. 구성(기본급 · 비과세 · 성과급)은 ${lastYear}년 것만 적습니다. 비워도 됩니다(계산은 월급 합계로 함).`,
    '5. 회색 칸은 입사 전이거나 퇴사 뒤인 해입니다 — 적어도 올릴 때 건너뜁니다.',
    `6. 숨은 "${PAY_KEY_HEADER}" 칸(맨 오른쪽)은 지우거나 바꾸지 마세요 — 올릴 때 직원을 찾는 데 씁니다. 새 직원은 ERP 계정 관리에 먼저 등록한 뒤 양식을 다시 받으세요.`,
    '7. 다 적으면 ERP 급여 · 퇴직연금 › 급여 이력 › [급여 표 올리기]로 올립니다. 미리 보기에서 추가 · 금액 다름(바꾸기 체크해야 바뀜) · 변경 없음을 확인한 뒤 올립니다.',
    '',
    '이 파일에는 급여 금액이 들어 있습니다. 대외비로 다루고, 작업이 끝나면 지워 주세요.',
  ]
  lines.forEach((l, i) => { const c = guide.getCell(i + 1, 1); c.value = l; c.font = { ...font, bold: i === 0 || i === lines.length - 1, size: i === 0 ? 13 : 10 } })
  guide.getColumn(1).width = 120

  return wb
}
