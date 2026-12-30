// 연차 현황 CSV (연도 보기) — 2026-12-30 사용자 지정 양식(연차현황_2026.csv)과 똑같이 만든다.
// 칸: 이름 · 직함 · 팀 · 입사일 · 기본 · 보상 · 부여 합계 · 1월~12월 · 사용 합계 · 잔여 기본 · 잔여 보상 · 잔여 합계 · 초과사용
// 숫자는 소수 한 자리(19.0), 0은 '-'. 순서 = 입사일 오래된 순(같으면 이름 가나다), 입사일 없으면 아래.
// 입사일 기준 보기(2027~, 2026-12-30 사용자 결정 — 같은 양식): 1월~12월 = 그 사람 산정 기간 안의 달 번호별 사용(usedByMonthOf).
//   기간이 같은 달 번호를 두 번 지나면(예: 12-21 ~ 다음 해 12-20) 그 칸에 둘을 더한다.
// 파일 = UTF-8 BOM + 줄바꿈 CRLF + 마지막 줄도 CRLF (엑셀에서 저장한 CSV와 같은 모양).
export interface LeaveCsvRow {
  name: string; position: string | null; team: string | null; hire_date: string | null
  base: number; comp: number; granted: number; usedByMonth: number[]; used: number
  remainBase: number; remainComp: number; remainTotal: number; over: number
}

export const LEAVE_CSV_HEAD = ['이름', '직함', '팀', '입사일', '기본', '보상', '부여 합계',
  ...Array.from({ length: 12 }, (_, i) => `${i + 1}월`), '사용 합계', '잔여 기본', '잔여 보상', '잔여 합계', '초과사용']

const num = (v: number) => (!v || Math.abs(v) < 0.05 ? '-' : (Math.round(v * 10) / 10).toFixed(1))
const txt = (v: string | null | undefined) => {
  const s = v ?? ''
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s
}

export function leaveCsv(rows: LeaveCsvRow[]): string {
  const sorted = [...rows].sort((a, b) => Number(!a.hire_date) - Number(!b.hire_date)
    || (a.hire_date ?? '').localeCompare(b.hire_date ?? '') || a.name.localeCompare(b.name, 'ko'))
  const lines = sorted.map(r => [
    txt(r.name), txt(r.position), txt(r.team), txt(r.hire_date),
    num(r.base), num(r.comp), num(r.granted), ...Array.from({ length: 12 }, (_, i) => num(r.usedByMonth[i] ?? 0)),
    num(r.used), num(r.remainBase), num(r.remainComp), num(r.remainTotal), num(r.over),
  ].join(','))
  return '\uFEFF' + [LEAVE_CSV_HEAD.join(','), ...lines].join('\r\n') + '\r\n'
}

/** 산정 기간의 달별 사용(monthly: ym = YYYY-MM)을 1~12월 칸으로 — 같은 달 번호는 더한다 */
export function usedByMonthOf(monthly: { ym: string; used: number }[]): number[] {
  const out = Array.from({ length: 12 }, () => 0)
  for (const m of monthly) { const i = Number(m.ym.slice(5, 7)) - 1; if (i >= 0 && i < 12) out[i] = Math.round((out[i] + m.used) * 10) / 10 }
  return out
}
