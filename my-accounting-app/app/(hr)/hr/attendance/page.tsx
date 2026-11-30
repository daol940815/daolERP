import { redirect } from 'next/navigation'
import { getCurrentUser } from '@/lib/user-role'
import AttendanceClient from './attendance-client'

// 근태 (내 업무) — 오늘 출퇴근 체크 + 월별 기록.
// 2026-11-30: 휴가 탭(신청 · 내 연차 · 내 휴가)은 연차 내역(/hr/leaves)으로 옮겼다. 옛 주소 ?tab=leave 는 연차 내역의
// "내 신청"으로 넘긴다. 아르바이트는 연차 내역이 막혀 있으므로 그대로 근태에 둔다.
export default async function AttendancePage({ searchParams }: { searchParams: { tab?: string } }) {
  if (searchParams.tab === 'leave') {
    const me = await getCurrentUser()
    if (me?.employmentType !== 'parttime') redirect('/hr/leaves?kpi=mine')
  }
  return (
    <div>
      <h1 className="text-2xl font-bold text-slate-900">근태</h1>
      <AttendanceClient />
    </div>
  )
}
