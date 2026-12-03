'use client'

// 프로젝트 내역 목록 (1600, 시안 1번 — docs/project-track.md)
// 기간 기본 = 당년(관리 화면). 상태는 기간 · 정산 데이터로 자동 판정. KPI 를 누르면 그 상태만.

import { useCallback, useEffect, useMemo, useState } from 'react'
import { useRouter } from 'next/navigation'
import PeriodPresets from '@/components/ui/PeriodPresets'
import { Badge, Button, Chip, FilterRow, Input, KpiCard, KpiGrid, PageHeader, TableCard, tbl, type Tone } from '@/components/ui/kit'
import { defaultRange } from '@/lib/period-presets'
import { useNotifRefresh } from '@/lib/use-notif-refresh'
import {
  PROJECT_KINDS, PROJECT_KIND_LABEL, PROJECT_STATUS_LABEL, periodText, won,
  type MoneySummary, type ProjectKind, type ProjectRow, type ProjectStatus,
} from '@/lib/projects'
import ProjectFormModal from '@/components/projects/ProjectFormModal'

type Row = ProjectRow & {
  owner_name: string | null; customer_name: string | null; member_count: number; summary: MoneySummary; status: ProjectStatus
  last_post: { body: string; kind: string; at: string; author: string | null } | null; mine: boolean; unread: boolean
}
export const KIND_TONE: Record<ProjectKind, Tone> = { client: 'blue', internal: 'green', promo: 'amber' }
export const STATUS_TONE: Record<ProjectStatus, Tone> = { prep: 'gray', run: 'amber', settle: 'red', done: 'green' }

const ago = (iso: string) => {
  const m = Math.floor((Date.now() - Date.parse(iso)) / 60000)
  if (m < 1) return '방금'
  if (m < 60) return `${m}분 전`
  const h = Math.floor(m / 60)
  if (h < 24) return `${h}시간 전`
  const d = Math.floor(h / 24)
  return d < 7 ? `${d}일 전` : new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Seoul' }).format(new Date(iso)).slice(5)
}

export default function ProjectsList({ myId }: { myId: string | null }) {
  const router = useRouter()
  const init = defaultRange('analysis')
  const [from, setFrom] = useState(init.from)
  const [to, setTo] = useState(init.to)
  const [rows, setRows] = useState<Row[]>([])
  const [ready, setReady] = useState(true)
  const [hint, setHint] = useState<string | null>(null)
  const [canCreate, setCanCreate] = useState(false)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [q, setQ] = useState('')
  const [kinds, setKinds] = useState<ProjectKind[]>([])
  const [repeatOnly, setRepeatOnly] = useState(false)
  const [mineOnly, setMineOnly] = useState(false)
  const [kpi, setKpi] = useState<ProjectStatus | null>(null)
  const [form, setForm] = useState<'create' | 'continue' | null>(null)

  const load = useCallback(async (quiet = false) => {
    if (!quiet) setLoading(true)
    const res = await fetch(`/api/me/projects?from=${from}&to=${to}`)
    const j = await res.json().catch(() => ({}))
    if (!quiet) setLoading(false)
    if (!res.ok) { setError(j.error ?? '조회 실패'); return }
    setError(null); setRows(j.projects ?? []); setReady(j.ready !== false); setHint(j.hint ?? null); setCanCreate(!!j.canCreate)
  }, [from, to])
  useEffect(() => { load() }, [load])
  useNotifRefresh(() => load(true))

  const base = useMemo(() => {
    const s = q.trim().toLowerCase()
    return rows.filter(r => {
      if (kinds.length && !kinds.includes(r.kind)) return false
      if (repeatOnly && r.repeat_kind === 'none' && !r.series_id) return false
      if (mineOnly && !r.mine) return false
      if (s) {
        const hay = [r.name, r.customer_name, r.customer_label, r.owner_name, r.memo].filter(Boolean).join(' ').toLowerCase()
        if (!hay.includes(s)) return false
      }
      return true
    })
  }, [rows, q, kinds, repeatOnly, mineOnly])
  const shown = kpi ? base.filter(r => r.status === kpi) : base
  const count = (s: ProjectStatus) => base.filter(r => r.status === s).length
  const settlePayable = base.filter(r => r.status === 'settle').reduce((a, r) => a + r.summary.payable, 0)
  const totalCost = base.reduce((a, r) => a + r.summary.cost, 0)
  const totalSales = base.reduce((a, r) => a + r.summary.sales, 0)
  const toggleKind = (k: ProjectKind) => setKinds(s => s.includes(k) ? s.filter(x => x !== k) : [...s, k])

  if (!ready) return <>
    <PageHeader title="프로젝트 내역" />
    <div className="px-4 py-3 bg-amber-50 text-amber-900 text-sm rounded-lg">{hint}</div>
  </>

  return (
    <div>
      <PageHeader title="프로젝트 내역" desc="행사처럼 상품 주문이 아닌 일을 프로젝트로 관리합니다. 돈은 원본(주문 · 계산서 · 통장 · 카드)을 연결해 모읍니다."
        actions={canCreate ? <>
          <Button onClick={() => setForm('continue')}>이전 회차에서 이어 만들기</Button>
          <Button variant="primary" onClick={() => setForm('create')}>+ 새 프로젝트</Button>
        </> : undefined} />
      <PeriodPresets from={from} to={to} onChange={(a, b) => { setFrom(a); setTo(b) }} />
      <div className="flex items-center gap-1.5 mt-2">
        <Input type="date" fieldSize="sm" className="w-40" value={from} onChange={e => e.target.value && setFrom(e.target.value)} />
        <span className="text-slate-500">~</span>
        <Input type="date" fieldSize="sm" className="w-40" value={to} onChange={e => e.target.value && setTo(e.target.value)} />
        <span className="text-xs text-slate-600">기간과 겹치는 프로젝트</span>
      </div>

      {error && <div className="my-3 px-4 py-2.5 bg-red-50 text-red-700 text-sm rounded-lg">{error}</div>}

      <KpiGrid cols={5}>
        {(['prep', 'run', 'settle', 'done'] as ProjectStatus[]).map(s => (
          <KpiCard key={s} label={PROJECT_STATUS_LABEL[s]} value={count(s)}
            tone={s === 'run' ? 'amber' : s === 'settle' ? 'red' : s === 'done' ? 'green' : 'default'}
            sub={s === 'settle' && settlePayable ? `아직 줄 돈 ${won(settlePayable)}` : undefined}
            active={kpi === s} onClick={() => setKpi(k => k === s ? null : s)} />
        ))}
        <KpiCard label="기간 프로젝트 비용" value={won(totalCost)} sub={`매출 ${won(totalSales)}`} />
      </KpiGrid>

      <FilterRow>
        <Input value={q} onChange={e => setQ(e.target.value)} placeholder="프로젝트명 · 고객사 · 담당 · 메모 검색" className="w-72" fieldSize="sm" />
        <Chip on={!kinds.length} onClick={() => setKinds([])}>성격 전체</Chip>
        {PROJECT_KINDS.map(k => <Chip key={k} on={kinds.includes(k)} onClick={() => toggleKind(k)}>{PROJECT_KIND_LABEL[k]}</Chip>)}
        <span className="w-px h-5 bg-slate-300 mx-1" />
        <Chip on={repeatOnly} onClick={() => setRepeatOnly(x => !x)}>반복 프로젝트만</Chip>
        <Chip on={mineOnly} onClick={() => setMineOnly(x => !x)}>내가 참여</Chip>
      </FilterRow>

      <TableCard>
        {loading ? <div className={tbl.empty}>불러오는 중...</div> : (
          <table className={`${tbl.table} min-w-[1100px]`}>
            <thead><tr>
              <th className={tbl.th}>프로젝트</th><th className={tbl.th}>성격</th><th className={tbl.th}>기간</th><th className={tbl.th}>담당 · 참여</th>
              <th className={tbl.thNum}>매출</th><th className={tbl.thNum}>매입 · 비용</th><th className={tbl.thNum}>손익</th><th className={tbl.thNum}>아직 줄 돈</th>
              <th className={tbl.th}>상태</th><th className={tbl.th}>최근 기록</th>
            </tr></thead>
            <tbody>
              {shown.map(r => (
                <tr key={r.id} onClick={() => router.push(`/me/projects/${r.id}`)} className={`${tbl.tr} cursor-pointer`}>
                  <td className={tbl.td}>
                    <span className={tbl.name}>{r.name}</span>
                    {r.round > 1 || r.series_id ? <span className="ml-1.5 text-xs font-bold text-violet-700">{r.round}회차</span> : null}
                    {(r.customer_name || r.customer_label) && <span className={tbl.sub}>{[r.customer_name, r.customer_label].filter(Boolean).join(' ')}</span>}
                  </td>
                  <td className={tbl.td}><Badge tone={KIND_TONE[r.kind]}>{PROJECT_KIND_LABEL[r.kind]}</Badge></td>
                  <td className={`${tbl.td} whitespace-nowrap tabular-nums`}>{periodText(r)}</td>
                  <td className={`${tbl.td} whitespace-nowrap`}>{r.owner_name ?? '-'}{r.member_count > 1 && <span className={tbl.sub}>외 {r.member_count - 1}명</span>}</td>
                  <td className={tbl.tdNum}>{r.summary.sales ? won(r.summary.sales) : <span className="text-slate-400">-</span>}</td>
                  <td className={tbl.tdNum}>{won(r.summary.cost)}</td>
                  <td className={`${tbl.tdNum} font-semibold ${r.summary.profit < 0 ? 'text-red-700' : r.summary.profit > 0 ? 'text-blue-700' : ''}`}>{r.summary.profit > 0 ? '+' : ''}{won(r.summary.profit)}</td>
                  <td className={`${tbl.tdNum} ${r.summary.payable ? 'text-red-700 font-semibold' : ''}`}>{r.summary.payable ? won(r.summary.payable) : <span className="text-slate-400">-</span>}</td>
                  <td className={tbl.td}><Badge tone={STATUS_TONE[r.status]}>{PROJECT_STATUS_LABEL[r.status]}</Badge></td>
                  <td className={`${tbl.td} max-w-[16rem]`}>
                    {r.last_post ? <>
                      <span className="whitespace-nowrap">{r.unread && <span className="inline-block w-2 h-2 rounded-full bg-blue-600 mr-1.5 align-middle" />}{ago(r.last_post.at)}{r.last_post.author ? ` · ${r.last_post.author}` : ''}</span>
                      <span className={`${tbl.sub} truncate`}>{r.last_post.body}</span>
                    </> : <span className="text-slate-400">-</span>}
                  </td>
                </tr>
              ))}
              {!shown.length && <tr><td colSpan={10} className={tbl.empty}>{rows.length ? '조건에 맞는 프로젝트가 없습니다.' : '아직 프로젝트가 없습니다. 오른쪽 위 "+ 새 프로젝트"로 만들어 주세요.'}</td></tr>}
            </tbody>
          </table>
        )}
      </TableCard>
      <p className="mt-2 text-xs text-slate-600">금액은 부가세 포함. 손익 = 매출 − 매입 · 비용. 아직 줄 돈 = 연결된 매입 계산서 중 지급이 안 된 몫(매입처 관리와 같은 규칙).</p>

      {form && <ProjectFormModal mode={form} myId={myId} onClose={() => setForm(null)} onSaved={id => { setForm(null); router.push(`/me/projects/${id}`) }} />}
    </div>
  )
}
