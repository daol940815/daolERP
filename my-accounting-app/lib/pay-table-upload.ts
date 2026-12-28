// 급여 표 올리기 (212, 2026-12-21) — 회사 급여 표(직원 1줄 × 연도별 월급)를 모양 그대로 읽는다. 브라우저에서 돈다(파일을 서버로 보내지 않음).
// 표 모양(직급별_급여_TABLE_2026 확인): 머리줄 '이름 · 직위 · 입사일 · 월급 · 연봉 · 기타 …', 바로 위 줄에 '2024년' 같은 연도(병합 칸).
// 같은 해 월급 칸이 둘이면 고르게 한다(2023 — 사용자 결정 2026-12-21: '2023년 직원 급여' 칸이 실제). 구성(기본급 · 비과세 · 성과급)은 연도 표시가 없으면 마지막 해.
// 입사 전 연도 칸은 건너뛴다. 기존 줄과 같은 날 · 같은 금액은 건너뛰고, 금액이 다르면 '바꾸기'를 골라야 바꾼다(기확정 값 덮어쓰기 금지).
// 2026-12-21 ERP 양식(급여 표 양식 내려받기, /api/hr/salary/template): 같은 모양 + 숨은 '관리 키'(직원 id) 칸 — 있으면 이름 대신 그 칸으로 직원을 찾는다.
//   양식은 해마다 그 해 1월 1일(입사한 해는 입사일)에 적용되던 월급을 채워 내려주므로, 그 날 이미 적용 중인 월급과 같으면 '변경 없음'으로 건너뛴다.

export const PAY_KEY_HEADER = '관리 키'

export type Cell = string | number | boolean | Date | null | undefined
export interface Merge { s: { r: number; c: number }; e: { r: number; c: number } }

export interface PayCol { col: number; letter: string; year: number; label: string }
export interface SheetLayout {
  headerRow: number; nameCol: number; hireCol: number; keyCol: number | null
  years: number[]
  payCols: Record<number, PayCol[]>     // 연도 → 월급 칸 후보
  memoCols: Record<number, PayCol>      // 연도 → 기타(메모) 칸
  comp: { year: number; base: number | null; nontax: number | null; other: number | null } | null
}

export const colLetter = (c: number) => { let s = ''; let n = c + 1; while (n > 0) { const m = (n - 1) % 26; s = String.fromCharCode(65 + m) + s; n = Math.floor((n - 1) / 26) } return s }
const str = (v: Cell) => (v == null ? '' : v instanceof Date ? '' : String(v)).replace(/\s+/g, ' ').trim()
const yearOf = (v: Cell) => { const m = str(v).match(/(20\d{2})/); return m ? Number(m[1]) : null }

/** 병합 칸 값을 병합 범위 전체에 채운다 */
export function fillMerges(rows: Cell[][], merges: Merge[]): Cell[][] {
  const out = rows.map(r => [...r])
  for (const m of merges) {
    const v = out[m.s.r]?.[m.s.c]
    for (let r = m.s.r; r <= m.e.r; r++) for (let c = m.s.c; c <= m.e.c; c++) {
      if (!out[r]) out[r] = []
      if (out[r][c] == null || out[r][c] === '') out[r][c] = v
    }
  }
  return out
}

export function detectLayout(rows: Cell[][]): SheetLayout | { error: string } {
  const headerRow = rows.findIndex(r => r && r.some(v => str(v) === '이름') && r.some(v => str(v).includes('입사일')))
  if (headerRow < 0) return { error: "머리줄('이름' · '입사일' 칸)을 찾지 못했습니다. 급여 표 시트를 골랐는지 확인하세요." }
  const h = rows[headerRow]
  const nameCol = h.findIndex(v => str(v) === '이름')
  const hireCol = h.findIndex(v => str(v).includes('입사일'))
  const kc = h.findIndex(v => str(v) === PAY_KEY_HEADER)
  const keyCol = kc >= 0 ? kc : null
  const yr = rows[headerRow - 1] ?? []
  const payCols: Record<number, PayCol[]> = {}
  const memoCols: Record<number, PayCol> = {}
  let base: number | null = null, nontax: number | null = null, other: number | null = null, compYear: number | null = null
  for (let c = 0; c < h.length; c++) {
    const name = str(h[c])
    const y = yearOf(yr[c])
    const label = str(yr[c])
    if (name === '월급' && y) (payCols[y] ??= []).push({ col: c, letter: colLetter(c), year: y, label })
    else if (name === '기타' && y && !memoCols[y]) memoCols[y] = { col: c, letter: colLetter(c), year: y, label }
    else if (name === '기본급') { base = c; if (y) compYear = y }
    else if (name === '비과세') { nontax = c; if (y) compYear = y }
    else if (name.startsWith('성과급') || name === '수당') { other = c; if (y) compYear = y }
  }
  const years = Object.keys(payCols).map(Number).sort((a, b) => a - b)
  if (!years.length) return { error: "연도별 '월급' 칸을 찾지 못했습니다. 머리줄 바로 위 줄에 '2024년' 같은 연도가 있어야 합니다." }
  const comp = base != null || nontax != null || other != null ? { year: compYear ?? years[years.length - 1], base, nontax, other } : null
  return { headerRow, nameCol, hireCol, keyCol, years, payCols, memoCols, comp }
}

/** 같은 해 월급 칸이 둘 이상일 때 기본 선택 — '직원 급여'가 붙은 칸(2023 사용자 결정), 없으면 첫 칸 */
export function defaultPick(cands: PayCol[]): number {
  const hit = cands.find(c => c.label.includes('직원 급여'))
  return (hit ?? cands[0]).col
}

const NOT_PERSON = /합계|평균|구분|최저|인상|시급|월급|연봉/
const num = (v: Cell): number | null => {
  if (typeof v === 'number') return Number.isFinite(v) ? Math.round(v) : null
  const s = str(v).replace(/[,원\s]/g, '')
  if (!s || !/^-?\d+(\.\d+)?$/.test(s)) return null
  return Math.round(Number(s))
}
const pad = (n: number) => String(n).padStart(2, '0')
export function dateOf(v: Cell): string | null {
  if (v instanceof Date && !Number.isNaN(v.getTime())) return `${v.getFullYear()}-${pad(v.getMonth() + 1)}-${pad(v.getDate())}`
  if (typeof v === 'number' && v > 20000 && v < 80000) { const d = new Date(Math.round((v - 25569) * 86400_000)); return d.toISOString().slice(0, 10) }
  const m = str(v).match(/(20\d{2}|19\d{2})[-./ ]\s*(\d{1,2})[-./ ]\s*(\d{1,2})/)
  return m ? `${m[1]}-${pad(Number(m[2]))}-${pad(Number(m[3]))}` : null
}

export interface PlanEmp { id: string; name: string; hire_date: string | null }
export interface ExistingTerm { id: string; effective_from: string; monthly_pay: number }
export interface PlanTerm {
  year: number; effective_from: string; monthly_pay: number
  base_pay: number | null; nontax_pay: number | null; other_pay: number | null
  memo: string | null
  kind: 'add' | 'same' | 'conflict' | 'before' | 'nochange'   // nochange = 그 날 이미 같은 월급이 적용 중(앞선 줄이 이어짐)
  replace_id?: string; old_pay?: number
}
export interface PlanRow {
  line: number; sheetName: string; sheetHire: string | null
  employee_id: string | null; matchNote: string | null   // null = 못 찾음(직원 고르기)
  terms: PlanTerm[]
}

export interface PlanOptions { pick: Record<number, number | null>; month: Record<number, number> }   // 연도 → 고른 월급 칸(null = 안 올림) · 적용 시작 월

export function planRows(rows: Cell[][], lay: SheetLayout, opt: PlanOptions, emps: PlanEmp[], existing: Record<string, ExistingTerm[]>, manual: Record<number, string | null> = {}): PlanRow[] {
  const out: PlanRow[] = []
  const key = (s: string) => s.replace(/\s+/g, '')
  for (let r = lay.headerRow + 1; r < rows.length; r++) {
    const row = rows[r] ?? []
    const name = str(row[lay.nameCol])
    if (!name || NOT_PERSON.test(name) || /\d/.test(name)) continue
    const pays = lay.years.map(y => { const c = opt.pick[y]; return c == null ? null : num(row[c]) })
    if (!pays.some(p => p != null && p > 0)) continue
    const sheetHire = dateOf(row[lay.hireCol])
    // 직원 찾기: 사람이 고른 값 → 이름(공백 무시) → 같은 이름이 여럿이면 입사일
    let emp: PlanEmp | null = null
    let matchNote: string | null = null
    if (r in manual) { emp = emps.find(e => e.id === manual[r]) ?? null; matchNote = emp ? '직접 고름' : null }
    else if (lay.keyCol != null && str(row[lay.keyCol]) && emps.some(e => e.id === str(row[lay.keyCol!]))) {
      emp = emps.find(e => e.id === str(row[lay.keyCol!]))!
      matchNote = key(emp.name) !== key(name) ? `표 이름과 다름 (ERP ${emp.name})` : null
    } else {
      const same = emps.filter(e => key(e.name) === key(name))
      emp = same.length === 1 ? same[0] : same.find(e => e.hire_date && e.hire_date === sheetHire) ?? null
      matchNote = emp ? (emp.hire_date && sheetHire && emp.hire_date !== sheetHire ? `입사일 다름 (ERP ${emp.hire_date})` : null) : null
    }
    const hire = emp?.hire_date ?? sheetHire
    const terms: PlanTerm[] = []
    lay.years.forEach((y, i) => {
      const p = pays[i]
      if (p == null || p <= 0) return
      const month = opt.month[y] ?? 1
      let eff = `${y}-${pad(month)}-01`
      const hireYear = hire ? Number(hire.slice(0, 4)) : null
      const memoCol = lay.memoCols[y]?.col
      const memo = memoCol != null ? str(row[memoCol]) || null : null
      const isComp = lay.comp && lay.comp.year === y
      const t: PlanTerm = {
        year: y, effective_from: eff, monthly_pay: p,
        base_pay: isComp && lay.comp!.base != null ? num(row[lay.comp!.base]) : null,
        nontax_pay: isComp && lay.comp!.nontax != null ? num(row[lay.comp!.nontax]) : null,
        other_pay: isComp && lay.comp!.other != null ? num(row[lay.comp!.other]) : null,
        memo, kind: 'add',
      }
      if (hire && hireYear != null && y < hireYear) { t.kind = 'before'; terms.push(t); return }
      if (hire && eff < hire) eff = t.effective_from = hire   // 입사한 해는 입사일부터
      const list = emp ? [...(existing[emp.id] ?? [])].sort((a, b) => a.effective_from.localeCompare(b.effective_from)) : []
      const ex = list.find(x => x.effective_from === eff)
      if (ex) {
        if (ex.monthly_pay === p) t.kind = 'same'
        else { t.kind = 'conflict'; t.replace_id = ex.id; t.old_pay = ex.monthly_pay }
      } else {
        const applying = list.filter(x => x.effective_from <= eff).pop()
        if (applying && applying.monthly_pay === p) t.kind = 'nochange'
      }
      terms.push(t)
    })
    out.push({ line: r + 1, sheetName: name, sheetHire, employee_id: emp?.id ?? null, matchNote, terms })
  }
  return out
}
