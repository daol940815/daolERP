import { redirect } from 'next/navigation'
import { getCurrentUser } from '@/lib/user-role'
import { can, isHrAdmin } from '@/lib/permissions'
import ParttimeClient, { type PtTab } from './parttime-client'

// 아르바이트 관리 (2026-12-17 기획 승인, 211 — docs/hr-track.md '아르바이트 관리', 시안 docs/mockups/아르바이트관리_시안.html)
// 탭: 모집 · 면접 | 근무자 | 근무 기록 | 급여 정산(급여 열람 권한자만) | 설정. ?term= 은 근무 기록 · 급여 정산의 근무자.
// 담당 직원의 근무 확인은 내 대시보드 › 아르바이트 근무 확인 탭(/me?tab=parttime), 아르바이트 본인은 내 대시보드 › 내 급여 탭.
export default async function ParttimePage({ searchParams }: { searchParams: { tab?: string; term?: string } }) {
  const me = await getCurrentUser()
  if (!me) redirect('/login')
  if (me.employmentType === 'parttime') redirect('/me')
  const salary = (me.isMaster || me.canViewSalary) && can(me, 'hr', 'view')
  const tabs: PtTab[] = ['recruit', 'workers', 'work', ...(salary ? ['settle' as const] : []), 'policy']
  const t = searchParams.tab as PtTab | undefined
  const tab: PtTab = t && tabs.includes(t) ? t : 'recruit'
  return <ParttimeClient tab={tab} tabs={tabs} termId={searchParams.term ?? null} canEdit={isHrAdmin(me)} />
}
