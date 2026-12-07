import { can, isHrAdmin, type PermSubject } from '@/lib/permissions'

// 연차 내역(전 직원 휴가 목록 · 결재) 열람 권한 — 2026-12-07 사용자 결정 (docs/my-dashboard-track.md)
// 일반 직원끼리 서로의 휴가 사용을 보면 보상 연차 등 형평성 의문이 생길 수 있어, 전 직원 휴가는 권한자만 본다.
//   권한자 = 마스터 · 인사 · 총무 조회 권한(또는 레거시 isHrAdmin) · 휴가 결재 단계(204 leave_approve_level) 지정 직원
// 권한이 없는 직원은 내 대시보드 › 내 연차 탭에서 신청 · 본인 내역만 본다. 동료 휴가는 내 일정 캘린더에 '이름 + 휴가'만.
// 메뉴(menu-registry leaveViewer) · 화면(/hr/leaves) · API(GET /api/attendance/leaves?scope=all)가 모두 이 함수로 판정한다.
export function isLeaveViewer(me: PermSubject & { leaveApproveLevel?: number | null; employmentType?: 'regular' | 'parttime' }): boolean {
  if (me.expired) return false
  if (me.employmentType === 'parttime') return false
  return me.isMaster || can(me, 'hr', 'view') || isHrAdmin(me) || me.leaveApproveLevel != null
}
