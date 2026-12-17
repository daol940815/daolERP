'use client'
// 근무 기록 · 급여 정산 탭의 근무자 고르기 (211) — 근무자 목록(view=workers)에서 고른다. 주소 ?term= 과 맞춘다.
import { useEffect, useState } from 'react'
import { useRouter } from 'next/navigation'
import { Badge, Chip, FilterRow } from '@/components/ui/kit'
import { getJson } from '@/components/parttime/common'

interface Item { term: { id: string; start_date: string; end_date: string; employee: { name: string }; season_name: string | null }; pending: number; missing: number; state: string; settlement: { paid_on: string | null } | null }

export function useTermList() {
  const [items, setItems] = useState<Item[] | null>(null)
  const [err, setErr] = useState<string | null>(null)
  useEffect(() => {
    getJson<{ rows: Item[] }>('/api/hr/parttime?view=workers').then(r => { if (r.error) setErr(r.error); else setItems(r.data!.rows) })
  }, [])
  return { items, err }
}

export default function TermPicker({ tab, items, termId, mode }: { tab: string; items: Item[]; termId: string | null; mode: 'work' | 'settle' }) {
  const router = useRouter()
  const [showEnded, setShowEnded] = useState(false)
  const list = items.filter(i => showEnded || i.state !== 'ended' || i.term.id === termId || (mode === 'settle' && !i.settlement?.paid_on))
  return (
    <FilterRow className="mb-3">
      <span className="text-xs font-bold text-slate-700">근무자</span>
      {list.map(i => (
        <Chip key={i.term.id} on={i.term.id === termId} onClick={() => router.replace(`/hr/parttime?tab=${tab}&term=${i.term.id}`)}>
          {i.term.employee.name}
          <span className="ml-1 font-normal opacity-80">{i.term.season_name ?? i.term.start_date.slice(2, 7)}</span>
          {mode === 'work' && i.pending + i.missing > 0 && <Badge tone="amber" className="ml-1">{i.pending + i.missing}</Badge>}
        </Chip>
      ))}
      {!list.length && <span className="text-sm text-slate-600">근무자가 없습니다.</span>}
      <Chip on={showEnded} onClick={() => setShowEnded(v => !v)}>{showEnded ? '끝난 근무 숨기기' : '끝난 근무도 보기'}</Chip>
    </FilterRow>
  )
}
