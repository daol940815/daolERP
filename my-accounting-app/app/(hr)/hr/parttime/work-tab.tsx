'use client'
// 아르바이트 관리 › 근무 기록 탭 (211) — 출퇴근 원본 + 인정 시간 + 확인. 담당 직원 화면(내 대시보드 › 아르바이트 근무 확인)과 같은 표.
import { useCallback, useEffect, useState } from 'react'
import { Card } from '@/components/ui/kit'
import WorkTable, { type WorkData } from '@/components/parttime/work-table'
import { getJson } from '@/components/parttime/common'
import TermPicker, { useTermList } from './term-picker'

const API = '/api/hr/parttime'

export default function WorkTab({ termId: initial }: { termId: string | null }) {
  const { items, err: listErr } = useTermList()
  const termId = initial ?? items?.find(i => i.state === 'working')?.term.id ?? items?.[0]?.term.id ?? null
  const [data, setData] = useState<WorkData | null>(null)
  const [err, setErr] = useState<string | null>(null)

  const load = useCallback(async () => {
    if (!termId) return
    const r = await getJson<WorkData>(`${API}?view=work&term=${termId}`)
    if (r.error) setErr(r.error); else { setErr(null); setData(r.data) }
  }, [termId])
  useEffect(() => { setData(null); load() }, [load])

  if (listErr) return <Card><p className="text-sm text-red-700">{listErr}</p></Card>
  if (!items) return <p className="text-sm text-slate-600">불러오는 중…</p>
  return (
    <div>
      <TermPicker tab="work" items={items} termId={termId} mode="work" />
      {err && <Card><p className="text-sm text-red-700">{err}</p></Card>}
      {termId && !data && !err && <p className="text-sm text-slate-600">불러오는 중…</p>}
      {data && <WorkTable api={API} data={data} onChanged={load} />}
    </div>
  )
}
