import { redirect } from 'next/navigation'

// 옛 주소 — 연차 관리는 연차 내역 › 연차 관리 탭으로 통합 (2026-11-30). 옛 ?tab=grants|yearend 는 sub 로 넘긴다.
export default function LeaveBalanceRedirect({ searchParams }: { searchParams: { tab?: string } }) {
  const sub = searchParams.tab === 'grants' || searchParams.tab === 'yearend' ? `&sub=${searchParams.tab}` : ''
  redirect(`/hr/leaves?tab=balance${sub}`)
}
