'use client'
// 아르바이트 관리 화면 틀 (211) — 제목 + 탭. 각 탭은 자기 데이터를 불러온다.
import { Page, PageHeader } from '@/components/ui/kit'
import PageTabs from '@/components/ui/PageTabs'
import RecruitTab from './recruit-tab'
import WorkersTab from './workers-tab'
import WorkTab from './work-tab'
import SettleTab from './settle-tab'
import PolicyTab from './policy-tab'

export type PtTab = 'recruit' | 'workers' | 'work' | 'settle' | 'policy'
const LABEL: Record<PtTab, string> = { recruit: '모집 · 면접', workers: '근무자', work: '근무 기록', settle: '급여 정산', policy: '설정' }

export default function ParttimeClient({ tab, tabs, termId, canEdit }: { tab: PtTab; tabs: PtTab[]; termId: string | null; canEdit: boolean }) {
  return (
    <Page>
      <PageHeader title="아르바이트 관리"
        desc={canEdit ? '모집 · 면접 → 합격자 계정 → 출퇴근 확인 → 급여 정산 · 임금명세서까지 한 화면에서 합니다.' : '조회 권한으로 보고 있습니다. 등록 · 확인 · 정산은 인사 · 총무 수정 권한이 필요합니다.'} />
      <PageTabs className="mb-4" active={tab} tabs={tabs.map(k => ({ key: k, label: LABEL[k], href: `/hr/parttime${k === 'recruit' ? '' : `?tab=${k}`}` }))} />
      {tab === 'recruit' && <RecruitTab />}
      {tab === 'workers' && <WorkersTab />}
      {tab === 'work' && <WorkTab key={termId ?? 'none'} termId={termId} />}
      {tab === 'settle' && <SettleTab key={termId ?? 'none'} termId={termId} />}
      {tab === 'policy' && <PolicyTab />}
    </Page>
  )
}
