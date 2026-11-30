import PageTabs from '@/components/ui/PageTabs'
import { getCurrentUser } from '@/lib/user-role'
import AttendanceClient from './attendance-client'

// 근태 · 휴가 (내 업무) — 2026-11-30 사용자 요청으로 근태 탭 / 휴가 탭 분리.
// 근태: 오늘 출퇴근 체크 + 월별 기록 / 휴가: 휴가 신청 · 내 연차 잔여 · 내 휴가 목록(취소 · 취소 요청).
// 아르바이트(employment_type=parttime)는 휴가 탭을 보여주지 않는다 — ?tab=leave 로 들어와도 근태 탭,
// 휴가 신청 API 도 서버에서 막는다(같은 날 결정).
export default async function AttendancePage({ searchParams }: { searchParams: { tab?: string } }) {
  const me = await getCurrentUser()
  const partTime = me?.employmentType === 'parttime'
  const tab = !partTime && searchParams.tab === 'leave' ? 'leave' : 'work'
  return (
    <div>
      <h1 className="text-2xl font-bold text-slate-900">{partTime ? '근태' : '근태 · 휴가'}</h1>
      {!partTime && (
        <PageTabs className="mt-3" active={tab} tabs={[
          { key: 'work', label: '근태', href: '/hr/attendance' },
          { key: 'leave', label: '휴가', href: '/hr/attendance?tab=leave' },
        ]} />
      )}
      <AttendanceClient tab={tab} />
    </div>
  )
}
