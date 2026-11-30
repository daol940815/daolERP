import { can, isHrAdmin } from '@/lib/permissions'
import { getCurrentUser } from '@/lib/user-role'
import LeaveRecords, { type BalanceSub } from './leave-records'

// 연차 내역 (2026-11-30 — 휴가 목록 + 연차 관리 통합, 이름은 사용자 결정. 시안 docs/mockups/휴가연차_통합_시안.html)
// 탭: 휴가 목록(전 직원, 기본) | 연차 관리(인사 · 총무 조회 권한자만 — 안에 현황 · 부여 내역 · 연말 · 연초 정리).
// 휴가 신청은 화면 오른쪽 위 [+ 휴가 신청] 창. 아르바이트는 화면 자체가 막힌다(메뉴 noParttime).
// 옛 주소: /hr/leave-balance → ?tab=balance, /hr/attendance?tab=leave → ?kpi=mine (리다이렉트 스텁).
export default async function LeaveRecordsPage({ searchParams }: { searchParams: { tab?: string; sub?: string; kpi?: string } }) {
  const me = await getCurrentUser()
  const canBalance = !!me && (can(me, 'hr', 'view') || isHrAdmin(me))
  const tab = canBalance && searchParams.tab === 'balance' ? 'balance' : 'list'
  const sub: BalanceSub = searchParams.sub === 'grants' ? 'grants' : searchParams.sub === 'yearend' ? 'yearend' : 'status'
  return (
    <LeaveRecords tab={tab} sub={sub} canBalance={canBalance} canEdit={!!me && isHrAdmin(me)}
      initialKpi={searchParams.kpi === 'mine' ? 'mine' : null} />
  )
}
