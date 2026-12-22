// 급여대장 엑셀 양식 · 올리기 (214, 2026-12-22 — 시안 docs/mockups/급여대장_DC납입_시안.html ②)
// 양식 = 직원 1줄 × 달 1줄. 사용자가 보낸 'DC형 퇴직연금 납입액 산정' 엑셀의 '월별급여' 시트와 같은 머리줄을 읽는다
// (임금총액 · 산입임금 칸은 계산값이라 무시하고 9항목에서 다시 더한다). 파일은 브라우저에서 읽고 줄 단위 값만 서버로 보낸다.
// 직원 찾기 순서: 관리 키(양식이 숨겨 둔 직원 id) → 사번(로그인 아이디) → 이름(같은 이름이 하나뿐일 때).
import { PAYROLL_ITEMS, payrollWage, type PayrollItemKey } from '@/lib/dc-pension'

export type SheetCell = string | number | boolean | Date | null | undefined
export type PayrollFieldValues = Record<PayrollItemKey | 'non_wage', number> & { on_leave: boolean; paid_on: string | null; memo: string | null }

/** 머리줄 이름 → 칸 키. 여러 표기를 받는다(보낸 엑셀 · ERP 양식) */
const HEADER_ALIASES: Record<string, string[]> = {
  key: ['관리 키', '관리키'],
  login: ['사번', '아이디', '로그인 아이디', 'ID'],
  name: ['성명', '이름', '직원'],
  year: ['연도', '년도'],
  month: ['월'],
  ym: ['지급 월', '지급월', '귀속 월', '귀속월'],
  base_pay: ['기본급'],
  overtime_pay: ['연장근로수당', '연장', '연장수당'],
  night_pay: ['야간근로수당', '야간', '야간수당'],
  holiday_pay: ['휴일근로수당', '휴일', '휴일수당'],
  position_pay: ['직책수당', '직책'],
  bonus_pay: ['정기상여', '상여', '상여금'],
  leave_pay: ['연차수당', '연차'],
  meal_pay: ['식대(임금성)', '식대'],
  other_wage: ['기타임금', '기타'],
  non_wage: ['비임금(참고)', '비임금'],
  on_leave: ['휴직여부(Y/N)', '휴직여부', '휴직'],
  paid_on: ['지급일'],
  memo: ['비고', '메모'],
}
const norm = (s: unknown) => String(s ?? '').replace(/\s+/g, '').toLowerCase()

export interface SheetLayout { headerRow: number; col: Partial<Record<string, number>> }

/** 머리줄 찾기 — '성명'(또는 사번) + 기본급 + (연도 · 월 또는 지급 월)이 있는 첫 줄 */
export function detectPayrollLayout(rows: SheetCell[][]): SheetLayout | { error: string } {
  for (let r = 0; r < Math.min(rows.length, 30); r++) {
    const cells = rows[r].map(norm)
    const col: Partial<Record<string, number>> = {}
    for (const [k, names] of Object.entries(HEADER_ALIASES)) {
      const idx = cells.findIndex(c => names.some(n => norm(n) === c))
      if (idx >= 0) col[k] = idx
    }
    const hasWho = col.name != null || col.login != null || col.key != null
    const hasWhen = col.ym != null || (col.year != null && col.month != null)
    if (hasWho && hasWhen && col.base_pay != null) return { headerRow: r, col }
  }
  return { error: "머리줄을 찾지 못했습니다. '성명(또는 사번) · 연도 · 월 · 기본급' 칸이 있어야 합니다. ERP 양식을 내려받아 쓰면 가장 안전합니다." }
}

const toNum = (v: SheetCell): number | null => {
  if (v == null || v === '') return 0
  if (typeof v === 'number') return Math.round(v)
  const n = Number(String(v).replace(/[,\s원]/g, ''))
  return Number.isFinite(n) ? Math.round(n) : null
}
const pad = (n: number) => String(n).padStart(2, '0')
const toDate = (v: SheetCell): string | null => {
  if (v instanceof Date && !Number.isNaN(v.getTime())) return `${v.getFullYear()}-${pad(v.getMonth() + 1)}-${pad(v.getDate())}`
  const s = String(v ?? '').trim()
  const m = s.match(/^(\d{4})[-./](\d{1,2})[-./](\d{1,2})/)
  return m ? `${m[1]}-${pad(Number(m[2]))}-${pad(Number(m[3]))}` : null
}
const toYm = (row: SheetCell[], col: SheetLayout['col']): string | null => {
  if (col.ym != null) {
    const v = row[col.ym]
    if (v instanceof Date) return `${v.getFullYear()}-${pad(v.getMonth() + 1)}`
    const m = String(v ?? '').trim().match(/^(\d{4})[-./년\s]*(\d{1,2})/)
    return m && Number(m[2]) >= 1 && Number(m[2]) <= 12 ? `${m[1]}-${pad(Number(m[2]))}` : null
  }
  const y = Number(String(row[col.year!] ?? '').replace(/[^\d]/g, ''))
  const mo = Number(String(row[col.month!] ?? '').replace(/[^\d]/g, ''))
  return y >= 2000 && y <= 2100 && mo >= 1 && mo <= 12 ? `${y}-${pad(mo)}` : null
}

export interface PayrollEmpLite { id: string; name: string; login_id: string | null; hire_date: string | null }
export interface ParsedLine {
  line: number                 // 엑셀 줄 번호(1부터)
  name: string; login: string | null
  employee_id: string | null
  month: string | null
  fields: PayrollFieldValues | null
  wage: number
  error: string | null
}

/** 시트 → 줄. 빈 줄 · 합계 줄은 건너뛴다 */
export function parsePayrollRows(rows: SheetCell[][], lay: SheetLayout, emps: PayrollEmpLite[]): ParsedLine[] {
  const { col } = lay
  const byId = new Map(emps.map(e => [e.id, e]))
  const byLogin = new Map(emps.filter(e => e.login_id).map(e => [norm(e.login_id), e]))
  const byName = new Map<string, PayrollEmpLite[]>()
  for (const e of emps) { const k = norm(e.name); byName.set(k, [...(byName.get(k) ?? []), e]) }
  const out: ParsedLine[] = []
  for (let r = lay.headerRow + 1; r < rows.length; r++) {
    const row = rows[r] ?? []
    const name = String(col.name != null ? row[col.name] ?? '' : '').trim()
    const login = col.login != null ? String(row[col.login] ?? '').trim() || null : null
    const key = col.key != null ? String(row[col.key] ?? '').trim() || null : null
    if (!name && !login && !key) continue
    if (/합계|소계|total/i.test(name)) continue
    let emp: PayrollEmpLite | null = (key && byId.get(key)) || (login && byLogin.get(norm(login))) || null
    let error: string | null = null
    if (!emp && name) {
      const same = byName.get(norm(name)) ?? []
      if (same.length === 1) emp = same[0]
      else if (same.length > 1) error = `같은 이름 직원이 ${same.length}명 — 사번(로그인 아이디) 칸을 채워 주세요`
    }
    if (!emp && !error) error = '직원 못 찾음 — 예시 줄이거나 ERP에 없는 직원'
    const month = toYm(row, col)
    if (!month && !error) error = '연도 · 월을 읽지 못함'
    if (emp?.hire_date && month && `${month}-31` < emp.hire_date && !error) error = `입사(${emp.hire_date}) 전 달`
    const f = {} as PayrollFieldValues
    for (const it of [...PAYROLL_ITEMS.map(i => i.key), 'non_wage'] as const) {
      const v = col[it] != null ? toNum(row[col[it]!]) : 0
      if (v == null || v < 0) { if (!error) error = `${it === 'non_wage' ? '비임금' : PAYROLL_ITEMS.find(i => i.key === it)!.label} 칸이 숫자가 아님`; f[it] = 0 } else f[it] = v
    }
    f.on_leave = col.on_leave != null && /^(y|yes|예|o|휴직)$/i.test(String(row[col.on_leave] ?? '').trim())
    f.paid_on = col.paid_on != null ? toDate(row[col.paid_on]) : null
    f.memo = col.memo != null ? String(row[col.memo] ?? '').trim() || null : null
    if (f.memo && /예시/.test(f.memo)) f.memo = null   // 보낸 엑셀의 '예시 데이터' 비고는 옮기지 않는다
    out.push({ line: r + 1, name: emp?.name ?? name, login, employee_id: emp?.id ?? null, month, fields: f, wage: payrollWage(f), error })
  }
  return out
}

/** 양식 머리줄 — 이 순서로 만든다(마지막 '관리 키'는 숨김 칸) */
export const TEMPLATE_HEADER = ['사번', '성명', '연도', '월', ...PAYROLL_ITEMS.map(i => i.label), '비임금(참고)', '휴직여부(Y/N)', '지급일', '비고', '임금총액(자동)', '관리 키']

export interface TemplateLine {
  employee_id: string; login_id: string | null; name: string; month: string
  values: Partial<Record<PayrollItemKey | 'non_wage', number>> | null
  on_leave?: boolean; paid_on?: string | null; memo?: string | null
}
/** 양식 1줄 — 대장이 없는 달은 금액 칸을 비워 둔다(채워서 올리면 새로 들어감) */
export function templateRow(l: TemplateLine): (string | number)[] {
  const [y, m] = l.month.split('-').map(Number)
  const v = l.values
  return [l.login_id ?? '', l.name, y, m,
    ...PAYROLL_ITEMS.map(i => (v ? v[i.key] ?? 0 : '')), v ? v.non_wage ?? 0 : '',
    l.on_leave ? 'Y' : 'N', l.paid_on ?? '', l.memo ?? '', v ? payrollWage(v) : '', l.employee_id]
}
