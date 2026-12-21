import { redirect } from 'next/navigation'
import { getCurrentUser } from '@/lib/user-role'
import { salaryAccess, SALARY_DENIED } from '@/lib/dc-pension.server'
import { Page, PageHeader, Card } from '@/components/ui/kit'
import SalaryClient, { type SalaryTab } from './salary-client'

// 급여 · 퇴직연금 (212, 2026-12-21 — 시안 docs/mockups/연봉이력_DC정산_시안.html · docs/hr-track.md)
// 탭: 급여 이력(직원별 월급 · 급여 표 올리기) | DC 부담금(귀속 연도별 부담금 · 실제 납입 · 미납). 급여 열람 + 인사 · 총무 권한자만.
export default async function SalaryPage({ searchParams }: { searchParams: { tab?: string; year?: string } }) {
  const me = await getCurrentUser()
  if (!me) redirect('/login')
  if (me.employmentType === 'parttime') redirect('/me')
  const a = salaryAccess(me)
  if (!a.view) {
    return (
      <Page>
        <PageHeader title="급여 · 퇴직연금" />
        <Card><p className="text-sm text-slate-700">{SALARY_DENIED}</p></Card>
      </Page>
    )
  }
  const tab: SalaryTab = searchParams.tab === 'dc' ? 'dc' : 'history'
  const year = Number(searchParams.year) || null
  return <SalaryClient tab={tab} year={year} canEdit={a.edit} />
}
