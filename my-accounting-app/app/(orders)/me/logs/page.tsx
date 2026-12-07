import PageTabs from '@/components/ui/PageTabs'
import { createAdminClient } from '@/lib/supabase-server'
import { getCurrentUser } from '@/lib/user-role'
import WorklogTab from './worklog-tab'
import JournalTab from './journal-tab'

// 일지 — 탭 [업무일지 | 영업일지] (2026-12-07 사용자 결정, 시안 docs/mockups/내업무_메뉴정리_대시보드탭_시안.html)
// 옛 주소 /me/worklog · /me/journal 은 이리로 넘어온다(쿼리 보존 — 팀 업무 현황의 ?employee= 포함).
// 영업일지 탭은 영업팀이거나 영업일지 기록이 있는 직원에게만(2026-09-29 결정 — 영업일지는 영업팀만 씀). 주소로 들어오면 언제든 열린다.
export default async function MyLogsPage({ searchParams }: { searchParams: { tab?: string } }) {
  const me = await getCurrentUser()
  const asked = searchParams.tab === 'journal'
  let showJournal = asked || (me?.team ?? '') === '영업팀'
  if (!showJournal && me?.employeeId) {
    const { count } = await createAdminClient().from('contact_activities')
      .select('id', { count: 'exact', head: true }).eq('employee_id', me.employeeId)
    showJournal = (count ?? 0) > 0
  }
  const tab = asked ? 'journal' : 'work'
  return (
    <div>
      <h1 className="text-2xl font-bold text-slate-900">일지</h1>
      <PageTabs className="mt-3 mb-4" active={tab} tabs={[
        { key: 'work', label: '업무일지', href: '/me/logs' },
        ...(showJournal ? [{ key: 'journal', label: '영업일지', href: '/me/logs?tab=journal' }] : []),
      ]} />
      {tab === 'journal' ? <JournalTab /> : <WorklogTab />}
    </div>
  )
}
