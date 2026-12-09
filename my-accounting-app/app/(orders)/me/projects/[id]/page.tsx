import { Page } from '@/components/ui/kit'
import ProjectDetail from '@/components/projects/ProjectDetail'
import { getCurrentUser } from '@/lib/user-role'

// 프로젝트 상세 — 진행 기록 · 돈 · 관련 업체 · 할 일 · 파일 · 이전 회차 (1600 · docs/project-track.md)
export default async function ProjectDetailPage({ params, searchParams }: { params: { id: string }; searchParams: { tab?: string } }) {
  const me = await getCurrentUser()
  return <Page><ProjectDetail id={params.id} myId={me?.employeeId ?? null} initialTab={searchParams.tab} /></Page>
}
