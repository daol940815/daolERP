import PageTabs from '@/components/ui/PageTabs'
import { Page, PageHeader } from '@/components/ui/kit'
import CalendarView from '@/components/schedule/CalendarView'
import EventsList from '@/components/schedule/EventsList'
import { getCurrentUser } from '@/lib/user-role'

// 내 일정 — 내 업무(전원, 스케줄러 1500 · docs/scheduler-track.md)
// 보이는 것: 공휴일 · 내 휴가 · 직접 등록 일정(공개 범위 안) · 전체 공개 규칙 일정(급여일 등).
// 다른 직원의 휴가 · 생일 · 대출 · 세무는 인사 · 총무 / 경영 현황의 스케줄 화면에서만. 아르바이트는 본인 관련 일정만 보고 등록하지 않는다.
// ?event=<id> — PC 알림을 누르면 그 일정 상세가 열린다.
export default async function MySchedulePage({ searchParams }: { searchParams: { tab?: string; event?: string } }) {
  const tab = searchParams.tab === 'events' ? 'events' : 'calendar'
  const me = await getCurrentUser()
  const parttime = me?.employmentType === 'parttime'
  return (
    <Page>
      <PageHeader title="내 일정" desc={parttime
        ? '나와 관련된 일정과 내 휴가 · 공휴일을 봅니다.'
        : '회사 일정과 내가 관련된 일정을 봅니다. 회의 · 외근 · 교육 · 행사는 여기서 직접 등록하면 관련 인원에게 PC 알림이 갑니다.'} />
      <PageTabs className="mb-4" active={tab} tabs={[
        { key: 'calendar', label: '캘린더', href: '/me/schedule' },
        { key: 'events', label: '일정 목록', href: '/me/schedule?tab=events' },
      ]} />
      {tab === 'events'
        ? <EventsList myId={me?.employeeId ?? null} />
        : <CalendarView api="/api/me/schedule" initialEventId={searchParams.event} myId={me?.employeeId ?? null} />}
    </Page>
  )
}
