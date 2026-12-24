// 급여 · 퇴직연금 접근 판정 (214, 2026-12-22 사용자 승인) — 화면 · 메뉴 · API · 양식 · 퇴사 처리 DC 정산이 모두 이 규칙 하나를 쓴다.
// 2026-12-21 결정 '마스터 계정만'을 넓혀, 마스터가 계정 관리에서 지정한 **급여 담당**(employees.salary_manager)도 보고 입력한다.
// 급여 열람(can_view_salary) · 인사 · 총무 권한으로는 열리지 않는다. 아르바이트는 어떤 경우에도 불가.
// 서버 의존이 없는 순수 함수 — 메뉴 필터(lib/area-shell.ts)도 쓴다.
export function canSeeSalary(me: { isMaster?: boolean; salaryManager?: boolean; employmentType?: string; expired?: boolean }): boolean {
  if (me.employmentType === 'parttime' || me.expired) return false
  return me.isMaster === true || me.salaryManager === true
}
