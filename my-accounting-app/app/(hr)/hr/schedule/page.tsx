import PageTabs from '@/components/ui/PageTabs'
import { Page, PageHeader } from '@/components/ui/kit'
import CalendarView from '@/components/schedule/CalendarView'
import EventsList from '@/components/schedule/EventsList'
import { getCurrentUser } from '@/lib/user-role'
import RulesTab from './rules-tab'

// 스케줄 — 캘린더 / 일정 목록 / 관리(반복 규칙) 탭 (스케줄러 트랙, docs/scheduler-track.md)
// 캘린더는 ERP 원본에서 파생 + 직접 등록 일정(1500). 일정 목록은 직접 등록 일정만, 관리는 반복 규칙(202).
// ?event=<id> 로 들어오면 그 일정 상세를 연다(알림 링크는 /me/schedule 로 가지만 같은 방식).
export default async function SchedulePage({ searchParams }: { searchParams: { tab?: string; event?: string } }) {
  const tab = searchParams.tab === 'rules' ? 'rules' : searchParams.tab === 'events' ? 'events' : 'calendar'
  const me = await getCurrentUser()
  return (
    <Page>
      <PageHeader title="스케줄" desc={<>
        휴가 · 공휴일 · 아르바이트 근무기간 · 직원 생일 · 대출 상환일은 ERP 데이터에서 그대로 따라옵니다.
        회의 · 외근 · 교육 · 행사는 직접 등록하고, 급여일 · 세무 마감처럼 반복되는 일정은 관리 탭의 규칙으로 둡니다.
      </>} />
      <PageTabs className="mb-4" active={tab} tabs={[
        { key: 'calendar', label: '캘린더', href: '/hr/schedule' },
        { key: 'events', label: '일정 목록', href: '/hr/schedule?tab=events' },
        { key: 'rules', label: '관리 (반복 규칙)', href: '/hr/schedule?tab=rules' },
      ]} />
      {tab === 'rules' ? <RulesTab />
        : tab === 'events' ? <EventsList myId={me?.employeeId ?? null} />
        : <CalendarView api="/api/schedule" initialEventId={searchParams.event} myId={me?.employeeId ?? null} />}
    </Page>
  )
}
