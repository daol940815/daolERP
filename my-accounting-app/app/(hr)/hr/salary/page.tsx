import { redirect } from 'next/navigation'
import { getCurrentUser } from '@/lib/user-role'
import { salaryAccess } from '@/lib/dc-pension.server'
import SalaryClient, { type SalaryTab } from './salary-client'

// 급여 · 퇴직연금 (212, 2026-12-21 — 시안 docs/mockups/연봉이력_DC정산_시안.html · docs/hr-track.md)
// 탭: 급여 이력(직원별 월급 · 급여 표 올리기) | DC 부담금(귀속 연도별 부담금 · 실제 납입 · 미납). 마스터 계정만(salaryAccess).
export default async function SalaryPage({ searchParams }: { searchParams: { tab?: string; year?: string } }) {
  const me = await getCurrentUser()
  if (!me) redirect('/login')
  if (me.employmentType === 'parttime') redirect('/me')
  const a = salaryAccess(me)
  if (!a.view) redirect('/me')   // 마스터 외에는 화면 자체를 열지 않는다 (SALARY_DENIED)
  const tab: SalaryTab = searchParams.tab === 'dc' ? 'dc' : 'history'
  const year = Number(searchParams.year) || null
  return <SalaryClient tab={tab} year={year} canEdit={a.edit} />
}
