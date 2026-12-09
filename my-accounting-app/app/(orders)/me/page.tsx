import Link from 'next/link'
import PageTabs from '@/components/ui/PageTabs'
import { chipCls } from '@/components/ui/kit'
import CalendarView from '@/components/schedule/CalendarView'
import EventsList from '@/components/schedule/EventsList'
import AttendanceClient from '@/app/(hr)/hr/attendance/attendance-client'
import { getCurrentUser } from '@/lib/user-role'
import DashboardSummary from './dashboard-summary'
import MyLeaveTab from './my-leave-tab'

// 내 대시보드 — 탭 [요약 | 일정 | 근태 | 내 연차] (2026-12-07 사용자 결정, 시안 docs/mockups/내업무_메뉴정리_대시보드탭_시안.html)
//  요약   = 기존 내 대시보드(dashboard-summary.tsx)
//  일정   = 옛 내 일정 /me/schedule (캘린더 | 목록, ?view=list). 스케줄러 트랙 부품(CalendarView · EventsList)을 그대로 쓴다.
//           ?event=<id> — PC 알림을 누르면 그 일정 상세가 열린다(옛 주소도 이리로 넘어온다)
//  근태   = 옛 근태 /hr/attendance (출퇴근 + 월별 기록). 인사 · 총무 트랙 부품(attendance-client)을 그대로 쓴다.
//  내 연차 = 연차 신청 · 본인 휴가 · 본인 부여 내역. 전 직원 휴가 목록은 연차 내역(권한자만, lib/leave-visibility.ts).
//           아르바이트는 연차 대상이 아니라 이 탭이 없다(휴가는 근태 탭에서).
// 탭은 누를 때만 그 탭 부품을 그린다(요약이 기본).
type Tab = 'summary' | 'schedule' | 'attendance' | 'leave'

export default async function MyDashboardPage({ searchParams }: { searchParams: { tab?: string; view?: string; event?: string } }) {
  const me = await getCurrentUser()
  const parttime = me?.employmentType === 'parttime'
  const t = searchParams.tab
  const tab: Tab = t === 'schedule' || t === 'attendance' || (t === 'leave' && !parttime) ? t : 'summary'
  const tabs = [
    { key: 'summary', label: '요약', href: '/me' },
    { key: 'schedule', label: '일정', href: '/me?tab=schedule' },
    { key: 'attendance', label: '근태', href: '/me?tab=attendance' },
    ...(parttime ? [] : [{ key: 'leave', label: '내 연차', href: '/me?tab=leave' }]),
  ]
  const listView = searchParams.view === 'list'
  return (
    <div>
      <h1 className="text-2xl font-bold text-slate-900">내 대시보드</h1>
      <PageTabs className="mt-3 mb-4" active={tab} tabs={tabs} />
      {tab === 'summary' && <DashboardSummary />}
      {tab === 'schedule' && (
        <div>
          <div className="flex items-center gap-2 flex-wrap mb-3">
            <p className="text-sm text-slate-700 mr-auto">{parttime
              ? '나와 관련된 일정과 내 휴가 · 공휴일을 봅니다.'
              : '회사 일정과 내가 관련된 일정, 동료 휴가(이름만)를 봅니다. 회의 · 외근 · 교육 · 행사는 여기서 직접 등록하면 관련 인원에게 PC 알림이 갑니다.'}</p>
            <Link href="/me?tab=schedule" className={chipCls(!listView)}>캘린더</Link>
            <Link href="/me?tab=schedule&view=list" className={chipCls(listView)}>목록</Link>
          </div>
          {listView
            ? <EventsList myId={me?.employeeId ?? null} />
            : <CalendarView api="/api/me/schedule" initialEventId={searchParams.event} myId={me?.employeeId ?? null} />}
        </div>
      )}
      {tab === 'attendance' && <AttendanceClient />}
      {tab === 'leave' && <MyLeaveTab />}
    </div>
  )
}
