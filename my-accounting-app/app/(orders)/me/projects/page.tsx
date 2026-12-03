import { Page } from '@/components/ui/kit'
import ProjectsList from '@/components/projects/ProjectsList'
import { getCurrentUser } from '@/lib/user-role'

// 프로젝트 내역 — 내 업무(전 직원 열람, 1600 · docs/project-track.md · 시안 docs/mockups/프로젝트내역_시안.html)
export default async function ProjectsPage() {
  const me = await getCurrentUser()
  return <Page><ProjectsList myId={me?.employeeId ?? null} /></Page>
}
