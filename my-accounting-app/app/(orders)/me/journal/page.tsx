import { redirect } from 'next/navigation'

// 옛 주소 — 영업일지는 일지 화면(/me/logs)의 영업일지 탭으로 옮겼다 (2026-12-07).
export default function OldJournalPage({ searchParams }: { searchParams: Record<string, string | string[] | undefined> }) {
  const qs = new URLSearchParams({ tab: 'journal' })
  for (const [k, v] of Object.entries(searchParams)) for (const x of [v].flat()) if (x != null && k !== 'tab') qs.append(k, x)
  redirect(`/me/logs?${qs}`)
}
