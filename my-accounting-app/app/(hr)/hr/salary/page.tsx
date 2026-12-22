import { redirect } from 'next/navigation'
import { getCurrentUser } from '@/lib/user-role'
import { salaryAccess } from '@/lib/dc-pension.server'
import SalaryClient, { type SalaryTab } from './salary-client'

// 급여 · 퇴직연금 (212, 2026-12-21 — 시안 docs/mockups/연봉이력_DC정산_시안.html · docs/hr-track.md)
// 탭: 급여 이력 | 급여대장(214) | DC 부담금 | 납입 내역(214). 마스터 계정 · 급여 담당만(salaryAccess — lib/salary-access.ts).
export default async function SalaryPage({ searchParams }: { searchParams: { tab?: string; year?: string } }) {
  const me = await getCurrentUser()
  if (!me) redirect('/login')
  if (me.employmentType === 'parttime') redirect('/me')
  const a = salaryAccess(me)
  if (!a.view) redirect('/me')   // 마스터 · 급여 담당 외에는 화면 자체를 열지 않는다 (SALARY_DENIED)
  const tab: SalaryTab = searchParams.tab === 'dc' ? 'dc' : searchParams.tab === 'payroll' ? 'payroll' : searchParams.tab === 'payments' ? 'payments' : 'history'
  const year = Number(searchParams.year) || null
  return <SalaryClient tab={tab} year={year} canEdit={a.edit} />
}
