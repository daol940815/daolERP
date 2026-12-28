'use client'
// 내 대시보드 › 아르바이트 근무 확인 탭 — 담당 직원 (211, 결정 6: 근무 확인 = 담당 직원).
// 내가 담당인 아르바이트(근무 중 · 시작 전 · 끝난 지 30일 안)의 출퇴근을 확인한다. 금액은 보이지 않는다.
import { useCallback, useEffect, useState } from 'react'
import { Badge, Card, Chip, FilterRow } from '@/components/ui/kit'
import { fmtDur } from '@/lib/parttime'
import { getJson } from '@/components/parttime/common'
import WorkTable, { type WorkData } from '@/components/parttime/work-table'

interface Sum { term: { id: string; start_date: string; end_date: string; season_name: string | null; employee: { name: string } }; confirmedDays: number; confirmedMin: number; pending: number; missing: number }
interface Data { terms: Sum[]; termId: string | null; detail: WorkData | null }

export default function ParttimeSupervise() {
  const [term, setTerm] = useState<string | null>(null)
  const [data, setData] = useState<Data | null>(null)
  const [err, setErr] = useState<string | null>(null)
  const load = useCallback(async () => {
    const r = await getJson<Data>(`/api/me/parttime?view=supervise${term ? `&term=${term}` : ''}`)
    if (r.error) setErr(r.error); else { setErr(null); setData(r.data) }
  }, [term])
  useEffect(() => { load() }, [load])

  if (err) return <Card><p className="text-sm text-red-700">{err}</p></Card>
  if (!data) return <p className="text-sm text-slate-600">불러오는 중…</p>
  if (!data.terms.length) return <Card><p className="text-sm text-slate-700">내가 담당인 아르바이트가 없습니다.</p></Card>
  return (
    <div>
      <p className="text-sm text-slate-700 mb-2">출퇴근 기록을 보고 [확인]을 눌러 주세요. 확인한 시간만 급여 정산에 들어갑니다. 계약 시간 밖 근무는 [연장 인정]을 눌러야 들어갑니다.</p>
      <FilterRow className="mb-3">
        {data.terms.map(s => (
          <Chip key={s.term.id} on={s.term.id === data.termId} onClick={() => setTerm(s.term.id)}>
            {s.term.employee.name}
            <span className="ml-1 font-normal opacity-80">{s.term.start_date.slice(5)}~{s.term.end_date.slice(5)} · 확인 {s.confirmedDays}일 {fmtDur(s.confirmedMin)}</span>
            {s.pending + s.missing > 0 && <Badge tone="amber" className="ml-1">{s.pending + s.missing}</Badge>}
          </Chip>
        ))}
      </FilterRow>
      {data.detail && <WorkTable api="/api/me/parttime" data={data.detail} onChanged={load} />}
    </div>
  )
}
