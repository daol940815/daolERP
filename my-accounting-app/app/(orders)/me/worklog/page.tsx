import { redirect } from 'next/navigation'

// 옛 주소 — 업무일지는 일지 화면(/me/logs)의 업무일지 탭으로 옮겼다 (2026-12-07). 쿼리(팀 업무 현황의 ?employee=)는 그대로 넘긴다.
export default function OldWorklogPage({ searchParams }: { searchParams: Record<string, string | string[] | undefined> }) {
  const qs = new URLSearchParams()
  for (const [k, v] of Object.entries(searchParams)) for (const x of [v].flat()) if (x != null && k !== 'tab') qs.append(k, x)
  redirect(`/me/logs${qs.toString() ? `?${qs}` : ''}`)
}
