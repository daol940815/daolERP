'use client'
// 급여 · 퇴직연금 화면 틀 (212 · 214) — 제목 + 탭. 각 탭은 자기 데이터를 불러온다.
// 탭: 급여 이력(월급 이력 · 급여 표 올리기) | 급여대장(달마다 실지급, 214) | DC 부담금 | 납입 내역(건별, 214)
import { useRouter } from 'next/navigation'
import { Page, PageHeader } from '@/components/ui/kit'
import PageTabs from '@/components/ui/PageTabs'
import HistoryTab from './history-tab'
import PayrollTab from './payroll-tab'
import DcTab from './dc-tab'
import PaymentsTab from './payments-tab'

export type SalaryTab = 'history' | 'payroll' | 'dc' | 'payments'

export default function SalaryClient({ tab, year, canEdit }: { tab: SalaryTab; year: number | null; canEdit: boolean }) {
  const router = useRouter()
  return (
    <Page>
      <PageHeader title="급여 · 퇴직연금"
        desc={<>매달 실제 지급한 급여(급여대장)로 해마다 DC 퇴직연금에 넣을 부담금(그 해 임금총액 ÷ 12)을 계산하고, 실제 납입과 맞춰 봅니다.
          급여대장이 없는 달은 월급 이력으로 추정합니다. 마스터 계정과 급여 담당만 볼 수 있습니다.</>} />
      <PageTabs className="mb-4" active={tab} tabs={[
        { key: 'history', label: '급여 이력', href: '/hr/salary' },
        { key: 'payroll', label: '급여대장', href: '/hr/salary?tab=payroll' },
        { key: 'dc', label: 'DC 부담금', href: '/hr/salary?tab=dc' },
        { key: 'payments', label: '납입 내역', href: '/hr/salary?tab=payments' },
      ]} />
      {tab === 'history' ? <HistoryTab canEdit={canEdit} />
        : tab === 'payroll' ? <PayrollTab canEdit={canEdit} />
        : tab === 'payments' ? <PaymentsTab canEdit={canEdit} />
        : <DcTab canEdit={canEdit} initialYear={year} onOpenPayments={() => router.push('/hr/salary?tab=payments')} />}
    </Page>
  )
}
