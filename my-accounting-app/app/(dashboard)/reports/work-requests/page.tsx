'use client'

// 업무 요청 현황 — 경영 현황(조회 전용). 통계 중심(2026-11-02): 월 요약 KPI · 직원별 집계 · 지금 신경 쓸 것.
// 2026-11-10(904): 업무 계열별 집계 표 추가 — 태그가 여러 개라 계열 합은 요청 건수보다 클 수 있다(합계 행은 요청 건수 기준).
// 목록은 내 업무 › 업무 요청(공용)으로 드릴다운한다 — KPI·직원 행을 누르면 그 조건의 목록으로 이동.

import Link from 'next/link'
import { useCallback, useEffect, useMemo, useState } from 'react'
import { useRouter } from 'next/navigation'
import { kstParts, fmtDue, assigneeSummary, type WrRow, type WrTag } from '@/lib/work-requests'
import { TagChip, NoTagChip } from '@/components/work-requests/tag-chip'

import { btnCls, fieldBox } from '@/components/ui/kit'
interface Overview {
  summary: { month: string; created: number; completed: number; canceled: number; rejected: number; open: number; overdue: number; unread_24h: number; avg_hours_to_report: number | null }
  employees: { id: string; name: string; team: string | null; received: number; open: number; overdue: number; completed: number; sent: number }[]
  attention: (WrRow & { reason: 'overdue' | 'unread' })[]
  rows: WrRow[]
  tags?: WrTag[]   // 904 — 태그 마스터
  by_tag?: { tag_id: string; created: number; open: number; overdue: number; completed: number; avg_hours: number | null; top: { id: string; name: string; n: number }[] }[]
}

export default function WorkRequestsOverviewPage() {
  const router = useRouter()
  const [month, setMonth] = useState(() => kstParts(new Date()).date.slice(0, 7))
  const [team, setTeam] = useState('')
  const [data, setData] = useState<Overview | null>(null)
  const [err, setErr] = useState<string | null>(null)

  const load = useCallback(async () => {
    const res = await fetch(`/api/work-requests/overview?month=${month}`, { cache: 'no-store' })
    const json = await res.json()
    if (!res.ok) { setErr(json.error ?? '조회 실패'); return }
    setData(json); setErr(null)
  }, [month])
  useEffect(() => { load() }, [load])

  const teams = useMemo(() => Array.from(new Set((data?.employees ?? []).map(e => e.team).filter((t): t is string => !!t))).sort((a, b) => a.localeCompare(b, 'ko')), [data])
  const employees = useMemo(() => (data?.employees ?? []).filter(e => !team || e.team === team), [data, team])
  const listHref = (extra: Record<string, string> = {}) => { const p = new URLSearchParams({ tab: 'all', month, ...extra }); return `/me/requests?${p}` }

  if (err) return <div className="px-4 py-3 bg-amber-50 border border-amber-200 text-amber-800 text-sm rounded-lg">{err}</div>
  if (!data) return <div className="text-center py-20 text-slate-500">로딩 중...</div>
  const s = data.summary
  const hoursLabel = (h: number | null) => h === null ? '-' : h < 48 ? `${h}시간` : `${(h / 24).toFixed(1)}일`
  const kpi = (k: string, v: React.ReactNode, href: string, sub?: string) => (
    <Link href={href} className="bg-white border border-slate-300 rounded-xl px-3.5 py-2.5 hover:bg-slate-50 hover:border-slate-400 transition-colors">
      <p className="text-xs font-bold text-slate-700">{k}</p><p className="text-xl font-extrabold mt-0.5 tabular-nums">{v}</p>{sub && <p className="text-xs text-slate-500 mt-0.5">{sub}</p>}
    </Link>
  )

  return (
    <div className="w-full">
      <div className="flex items-center gap-3 flex-wrap">
        <h1 className="text-2xl font-bold text-slate-900">업무 요청 현황</h1>
        <Link href={listHref()} className={btnCls('secondary', 'md', 'ml-auto')}>전체 목록 보기 →</Link>
      </div>
      <p className="text-sm mt-1 text-slate-600">직원별 업무 요청 진행 상태 요약. 숫자나 직원을 누르면 업무 요청 목록(전체)으로 이동합니다. 조회 전용이며 평가 지표로 쓰지 않습니다.</p>
      <div className="flex items-center gap-2 flex-wrap mt-3 mb-4">
        <input type="month" value={month} onChange={e => setMonth(e.target.value)} className={fieldBox({ noWidth: true })} />
        <select value={team} onChange={e => setTeam(e.target.value)} className={fieldBox({ noWidth: true })}>
          <option value="">팀: 전체</option>
          {teams.map(t => <option key={t} value={t}>{t}</option>)}
        </select>
      </div>
      <div className="grid grid-cols-2 lg:grid-cols-5 gap-3 mb-4">
        {kpi('이달 요청', s.created, listHref(), `완료 ${s.completed} · 취소 ${s.canceled} · 반려 ${s.rejected}`)}
        {kpi('진행 중', <span className="text-blue-700">{s.open}</span>, listHref({ filter: 'open' }), '지금 열린 건 전체')}
        {kpi('마감 지남', <span className={s.overdue ? 'text-red-600' : ''}>{s.overdue}</span>, listHref({ filter: 'overdue' }), '처리 보고 전')}
        {kpi('미확인 24시간 초과', <span className={s.unread_24h ? 'text-amber-600' : ''}>{s.unread_24h}</span>, listHref({ filter: 'unread' }))}
        {kpi('평균 처리', s.avg_hours_to_report === null ? '-' : s.avg_hours_to_report < 48 ? `${s.avg_hours_to_report}시간` : `${(s.avg_hours_to_report / 24).toFixed(1)}일`, listHref(), '요청 → 처리 보고 (이달 보고분)')}
      </div>

      {data.rows.some(r => r.kind === 'payment') && (() => {
        // 요청 유형별 (906) — 이달 생성분 + 지금 열린 건 기준. 누르면 그 유형의 목록으로
        const now = Date.now()
        const line = (k: 'general' | 'payment', label: string) => {
          const rs = data.rows.filter(r => (r.kind === 'payment') === (k === 'payment'))
          const open = rs.filter(r => ['requested', 'accepted', 'in_progress', 'done_reported'].includes(r.status))
          const late = open.filter(r => r.status !== 'done_reported' && new Date(r.due_at).getTime() < now)
          return <Link key={k} href={listHref({ type: k })} className="px-3 py-1.5 rounded-lg border border-slate-300 bg-white hover:bg-slate-50 text-sm">
            <b>{label}</b> <span className="tabular-nums">{rs.length}</span>건 <span className="text-slate-600">· 진행 중 {open.length}{late.length ? <span className="text-red-700 font-semibold"> · 마감 지남 {late.length}</span> : null}</span>
          </Link>
        }
        return <div className="flex items-center gap-2 flex-wrap mb-4"><span className="text-xs font-bold text-slate-700">요청 유형</span>{line('general', '일반')}{line('payment', '결제 진행')}</div>
      })()}
      {data.tags && data.tags.length > 0 && data.by_tag && (
        <div className="bg-white border border-slate-300 rounded-xl p-4 mb-4 overflow-x-auto">
          <h2 className="text-sm font-bold text-slate-900 mb-2">업무 계열별 <span className="text-xs text-slate-500 font-normal">숫자를 누르면 그 계열의 목록</span></h2>
          <table className="w-full text-sm">
            <thead><tr className="text-left text-xs text-slate-500 border-b border-slate-200"><th className="py-1.5 font-medium">업무 계열</th><th className="py-1.5 font-medium text-right">이달 생성</th><th className="py-1.5 font-medium text-right">진행 중</th><th className="py-1.5 font-medium text-right">마감 지남</th><th className="py-1.5 font-medium text-right">이달 완료</th><th className="py-1.5 font-medium text-right" title="요청 → 처리 보고 (이달 보고분)">평균 처리</th><th className="py-1.5 pl-4 font-medium">많이 받은 사람</th></tr></thead>
            <tbody>
              {data.by_tag.map(a => {
                const tag = data.tags!.find(t => t.id === a.tag_id)
                const num = (n: number, extra: Record<string, string>, cls = '') => n ? <Link href={listHref({ tag: a.tag_id, ...extra })} className={`hover:underline ${cls}`}>{n}</Link> : <span className="text-slate-400">0</span>
                return (
                  <tr key={a.tag_id} className="border-b border-slate-200">
                    <td className="py-1.5">{tag ? <TagChip tag={tag} title={tag.active ? undefined : '숨긴 태그'} /> : <NoTagChip />}</td>
                    <td className="py-1.5 text-right tabular-nums">{num(a.created, {})}</td>
                    <td className="py-1.5 text-right tabular-nums">{num(a.open, { filter: 'open' }, 'text-blue-700')}</td>
                    <td className="py-1.5 text-right tabular-nums">{num(a.overdue, { filter: 'overdue' }, 'text-red-600 font-medium')}</td>
                    <td className="py-1.5 text-right tabular-nums">{num(a.completed, {})}</td>
                    <td className="py-1.5 text-right tabular-nums text-slate-700">{hoursLabel(a.avg_hours)}</td>
                    <td className="py-1.5 pl-4 text-xs text-slate-600">{a.top.length ? a.top.map(p => `${p.name} ${p.n}`).join(' · ') : '-'}</td>
                  </tr>
                )
              })}
              <tr className="border-t-2 border-slate-300 font-semibold">
                <td className="py-1.5">요청 건수 합계</td>
                <td className="py-1.5 text-right tabular-nums">{s.created}</td>
                <td className="py-1.5 text-right tabular-nums">{s.open}</td>
                <td className="py-1.5 text-right tabular-nums">{s.overdue}</td>
                <td className="py-1.5 text-right tabular-nums">{s.completed}</td>
                <td className="py-1.5 text-right tabular-nums text-slate-700">{hoursLabel(s.avg_hours_to_report)}</td>
                <td></td>
              </tr>
            </tbody>
          </table>
          <p className="text-xs text-amber-700 mt-2">태그를 여러 개 붙일 수 있어 계열별 숫자를 더하면 요청 건수보다 커집니다. 합계 행은 계열의 합이 아니라 실제 요청 건수(중복 없음)입니다. 태그가 없는 요청은 미분류로 셉니다.</p>
        </div>
      )}

      <div className="grid gap-4 lg:grid-cols-2">
        <div className="bg-white border border-slate-300 rounded-xl p-4">
          <h2 className="text-sm font-bold text-slate-900 mb-2">직원별 <span className="text-xs text-slate-500 font-normal">행을 누르면 그 직원 관련 목록</span></h2>
          {employees.length === 0 ? <p className="text-xs text-slate-500 py-4">요청이 없습니다.</p> : (
            <table className="w-full text-sm">
              <thead><tr className="text-left text-xs text-slate-500 border-b border-slate-200"><th className="py-1.5 font-medium">직원</th><th className="py-1.5 font-medium">팀</th><th className="py-1.5 font-medium text-right" title="담당자 행 기준 — 공동 요청 1건은 담당자마다 1건, 선착에서 해제된 사람은 제외">받은</th><th className="py-1.5 font-medium text-right">진행 중</th><th className="py-1.5 font-medium text-right">지남</th><th className="py-1.5 font-medium text-right">완료</th><th className="py-1.5 font-medium text-right">보낸</th></tr></thead>
              <tbody>{employees.map(e => (
                <tr key={e.id} onClick={() => router.push(listHref({ employee: e.id }))} className="border-b border-slate-200 cursor-pointer hover:bg-slate-50">
                  <td className="py-1.5 font-semibold text-slate-900">{e.name}</td><td className="py-1.5 text-xs text-slate-600">{e.team ?? '-'}</td>
                  <td className="py-1.5 text-right tabular-nums">{e.received}</td><td className="py-1.5 text-right tabular-nums text-blue-700">{e.open || <span className="text-slate-400">-</span>}</td>
                  <td className="py-1.5 text-right tabular-nums text-red-600">{e.overdue || <span className="text-slate-400">-</span>}</td><td className="py-1.5 text-right tabular-nums">{e.completed}</td><td className="py-1.5 text-right tabular-nums">{e.sent}</td>
                </tr>
              ))}</tbody>
            </table>
          )}
        </div>
        <div className="bg-white border border-slate-300 rounded-xl p-4">
          <h2 className="text-sm font-bold text-slate-900 mb-2">지금 신경 쓸 것</h2>
          {data.attention.length === 0 ? <p className="text-xs text-slate-500 py-4">마감 지남 · 미확인 24시간 초과 건이 없습니다.</p> : (
            <table className="w-full text-sm">
              <thead><tr className="text-left text-xs text-slate-500 border-b border-slate-200"><th className="py-1.5 font-medium">요청</th><th className="py-1.5 font-medium">담당</th><th className="py-1.5 font-medium">마감</th><th className="py-1.5 font-medium">상태</th></tr></thead>
              <tbody>{data.attention.slice(0, 15).map(r => (
                <tr key={r.id} className="border-b border-slate-200">
                  <td className="py-1.5 max-w-[260px] truncate"><Link href={`/me/requests/${r.id}`} className="hover:underline">{r.is_urgent && <span className="text-xs px-1 rounded bg-red-600 text-white mr-1">긴급</span>}{r.title}</Link></td>
                  <td className="py-1.5 text-slate-800 whitespace-nowrap">{assigneeSummary(r).main}{assigneeSummary(r).sub && r.assignees.length > 1 && <span className="text-xs text-slate-500 ml-1">{assigneeSummary(r).sub}</span>}</td>
                  <td className="py-1.5 text-xs tabular-nums whitespace-nowrap text-red-600">{fmtDue(r.due_at)}</td>
                  <td className="py-1.5"><span className={`inline-block px-2 py-0.5 rounded text-xs font-semibold ${r.reason === 'overdue' ? 'bg-red-100 text-red-700' : 'bg-amber-100 text-amber-700'}`}>{r.reason === 'overdue' ? '지남' : '미확인 24h+'}</span></td>
                </tr>
              ))}</tbody>
            </table>
          )}
          <p className="text-xs text-slate-500 mt-3">비공개 요청은 집계에는 포함되지만 승인권자가 아니면 제목이 가려집니다.</p>
        </div>
      </div>
    </div>
  )
}
