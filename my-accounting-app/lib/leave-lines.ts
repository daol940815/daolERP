// 휴가 결재선 부서별(215, 2026-12-30 사용자 결정) — 화면 · 서버 공용 규칙.
// 결재선 = 1 · 2차 결재자 묶음. 3차는 모든 결재선 공통(employees.leave_approve_level = 3).
// 직원마다 결재선 하나(employees.leave_line_id). 관리는 마스터 계정만(계정 관리 › 휴가 결재선).

export interface LeaveLine {
  id: string
  name: string
  sort: number
  active: boolean
  /** 1 · 2차 결재자 employee id */
  step1: string[]
  step2: string[]
}

/** 팀 · 법인으로 정하는 기본 결재선 이름 — 신규 직원 자동 배정 · '팀 기준과 다름' 표시.
 *  물류에서 일하면 법인과 상관없이 물류(구본신 · 김혜성은 요아럽 법인이지만 물류 — 팀이 물류가 아니면 수동 배정).
 *  215 의 처음 배정 규칙과 같다. */
export function defaultLineName(team: string | null | undefined, company?: string | null): string | null {
  const t = (team ?? '').replace(/\s+/g, '')
  if (t.includes('물류')) return '물류'
  if (t.includes('요아럽') || company === 'yoalab') return '요아럽'
  if (t.includes('경영')) return '경영지원'
  if (t.includes('영업')) return '영업 · 영업지원'
  return null
}

/** 결재선 대상 직원인가 — 재직 · 로그인 계정 있음 · 아르바이트 아님 */
export const needsLine = (e: { is_active?: boolean | null; auth_user_id?: string | null; employment_type?: string | null }) =>
  e.is_active !== false && !!e.auth_user_id && e.employment_type !== 'parttime'
