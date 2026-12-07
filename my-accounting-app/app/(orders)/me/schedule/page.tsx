import { redirect } from 'next/navigation'

// 옛 주소 — 내 일정은 내 대시보드의 일정 탭으로 옮겼다 (2026-12-07 사용자 결정).
// PC 알림 링크(?event=<id>)는 그대로 넘겨 일정 상세가 열린다. 옛 ?tab=events(일정 목록)는 ?view=list.
export default function OldMySchedulePage({ searchParams }: { searchParams: { tab?: string; event?: string } }) {
  const qs = new URLSearchParams({ tab: 'schedule' })
  if (searchParams.tab === 'events') qs.set('view', 'list')
  if (searchParams.event) qs.set('event', searchParams.event)
  redirect(`/me?${qs}`)
}
