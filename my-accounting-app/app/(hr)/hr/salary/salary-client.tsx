'use client'
// 급여 · 퇴직연금 화면 틀 (212) — 제목 + 탭. 각 탭은 자기 데이터를 불러온다.
import { Page, PageHeader } from '@/components/ui/kit'
import PageTabs from '@/components/ui/PageTabs'
import HistoryTab from './history-tab'
import DcTab from './dc-tab'

export type SalaryTab = 'history' | 'dc'

export default function SalaryClient({ tab, year, canEdit }: { tab: SalaryTab; year: number | null; canEdit: boolean }) {
  return (
    <Page>
      <PageHeader title="급여 · 퇴직연금"
        desc={<>직원별 월급(세전) 이력으로 해마다 DC 퇴직연금에 넣을 부담금(그 해 임금총액 ÷ 12)을 계산합니다. 회사 급여 표를 그대로 올릴 수 있습니다.
          {!canEdit && ' 조회 권한으로 보고 있습니다 — 입력은 인사 · 총무 수정 권한이 필요합니다.'}</>} />
      <PageTabs className="mb-4" active={tab} tabs={[
        { key: 'history', label: '급여 이력', href: '/hr/salary' },
        { key: 'dc', label: 'DC 부담금', href: '/hr/salary?tab=dc' },
      ]} />
      {tab === 'history' ? <HistoryTab canEdit={canEdit} /> : <DcTab canEdit={canEdit} initialYear={year} />}
    </Page>
  )
}
