import { redirect } from 'next/navigation'
import { getCurrentUser } from '@/lib/user-role'

// 옛 주소 — 근태(출퇴근 + 월별 기록)는 내 대시보드의 근태 탭으로 옮겼다 (2026-12-07 사용자 결정). 부품은 이 폴더의 attendance-client.tsx 그대로.
// 더 옛 주소 ?tab=leave(2026-11-30 이전 휴가 탭)는 내 연차 탭으로. 아르바이트는 내 연차 탭이 없으므로 근태 탭.
export default async function OldAttendancePage({ searchParams }: { searchParams: { tab?: string } }) {
  if (searchParams.tab === 'leave') {
    const me = await getCurrentUser()
    if (me?.employmentType !== 'parttime') redirect('/me?tab=leave')
  }
  redirect('/me?tab=attendance')
}
