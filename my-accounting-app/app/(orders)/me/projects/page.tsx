import { Page, PageHeader } from '@/components/ui/kit'
import PageTabs from '@/components/ui/PageTabs'
import ProjectsBoard from '@/components/projects/ProjectsBoard'
import ProjectsList from '@/components/projects/ProjectsList'
import ProjectCreateButtons from '@/components/projects/ProjectCreateButtons'
import { getCurrentUser } from '@/lib/user-role'

// 프로젝트 내역 — 내 업무(전 직원 열람, 1600 · docs/project-track.md · 시안 docs/mockups/프로젝트내역_시안.html)
// 탭: 진행 현황(기본 — 일정 · 진행률, 금액 없음, 2026-12-08 사용자 요청 · 시안 docs/mockups/프로젝트내역_첫화면_일정진행_시안.html) | 목록 · 금액
export default async function ProjectsPage({ searchParams }: { searchParams: { tab?: string } }) {
  const me = await getCurrentUser()
  const tab = searchParams.tab === 'list' ? 'list' : 'board'
  const canCreate = !!me?.employeeId && me.employmentType !== 'parttime'
  return (
    <Page>
      <PageHeader title="프로젝트 내역"
        desc="행사처럼 상품 주문이 아닌 일을 프로젝트로 관리합니다. 일정 · 할 일로 진행을 보고, 돈은 원본(주문 · 계산서 · 통장 · 카드)을 연결해 모읍니다."
        actions={canCreate ? <ProjectCreateButtons myId={me?.employeeId ?? null} /> : undefined} />
      <PageTabs className="mb-3" active={tab} tabs={[
        { key: 'board', label: '진행 현황', href: '/me/projects' },
        { key: 'list', label: '목록 · 금액', href: '/me/projects?tab=list' },
      ]} />
      {tab === 'list' ? <ProjectsList /> : <ProjectsBoard />}
    </Page>
  )
}
