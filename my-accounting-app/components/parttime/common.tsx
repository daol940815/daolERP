'use client'
// 아르바이트 관리 화면 공용 (211) — 요청 · 배지 · 시간 입력. 계산 규칙은 lib/parttime.ts.
import { Badge, type Tone } from '@/components/ui/kit'
import type { WorkRow } from '@/lib/parttime-server'

export async function getJson<T>(url: string): Promise<{ data: T | null; error: string | null }> {
  const res = await fetch(url, { cache: 'no-store' })
  const j = await res.json().catch(() => ({}))
  return res.ok ? { data: j as T, error: null } : { data: null, error: (j as { error?: string }).error ?? '불러오지 못했습니다.' }
}

export async function postJson<T = Record<string, unknown>>(url: string, body: Record<string, unknown>): Promise<{ data: T | null; error: string | null }> {
  const res = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
  const j = await res.json().catch(() => ({}))
  return res.ok ? { data: j as T, error: null } : { data: null, error: (j as { error?: string }).error ?? '저장하지 못했습니다.' }
}

/** '8:30' · '8' · '830' → 분. 틀리면 null */
export function parseDur(s: string): number | null {
  const t = s.trim()
  if (!t) return 0
  const m = /^(\d{1,2})(?::(\d{1,2}))?$/.exec(t)
  if (!m) return null
  const mm = Number(m[2] ?? 0)
  if (mm >= 60) return null
  return Number(m[1]) * 60 + mm
}

export const STATUS_META: Record<WorkRow['status'], { label: string; tone: Tone }> = {
  confirmed: { label: '확인', tone: 'green' },
  changed: { label: '기록 바뀜 — 다시 확인', tone: 'amber' },
  pending: { label: '확인 대기', tone: 'amber' },
  pending_ot: { label: '연장 확인 대기', tone: 'amber' },
  missing_out: { label: '퇴근 누락', tone: 'red' },
  missing_in: { label: '출근 누락', tone: 'red' },
  absent: { label: '기록 없음', tone: 'gray' },
  off: { label: '휴무', tone: 'gray' },
  future: { label: '오늘 근무 중', tone: 'blue' },
}

export function StatusBadge({ row }: { row: WorkRow }) {
  const m = STATUS_META[row.status]
  if (row.status === 'confirmed' && row.confirmed) {
    return <Badge tone="green">{row.confirmed.confirmed_by_name ?? '확인'} {row.confirmed.confirmed_at.slice(5, 10)}{row.confirmed.adjusted ? ' · 고침' : ''}</Badge>
  }
  return <Badge tone={m.tone}>{m.label}</Badge>
}

export const WEEK_LABELS = ['일', '월', '화', '수', '목', '금', '토']
export const workDaysLabel = (days: number[]) => {
  const s = [...days].sort().join(',')
  if (s === '1,2,3,4,5') return '월~금'
  if (s === '1,2,3,4,5,6') return '월~토'
  return [...days].sort().map(d => WEEK_LABELS[d]).join(' · ')
}

/** 클립보드 복사 — 안 되는 브라우저는 숨긴 입력 칸으로 한 번 더 */
export async function copyText(text: string): Promise<boolean> {
  try {
    if (navigator.clipboard?.writeText) { await navigator.clipboard.writeText(text); return true }
  } catch { /* 아래로 */ }
  try {
    const ta = document.createElement('textarea')
    ta.value = text; ta.style.position = 'fixed'; ta.style.opacity = '0'
    document.body.appendChild(ta); ta.select()
    const ok = document.execCommand('copy')
    document.body.removeChild(ta)
    return ok
  } catch { return false }
}

export const fmtDateTime = (iso: string | null | undefined) => {
  if (!iso) return ''
  const d = new Date(new Date(iso).getTime() + 9 * 3600e3).toISOString()
  return `${d.slice(5, 10)} ${d.slice(11, 16)}`
}
