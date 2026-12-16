'use client'

import { Fragment, useCallback, useEffect, useMemo, useState } from 'react'
import { LEAVE_TYPE_LABEL, type LeaveType } from '@/lib/attendance'
import { GRANT_KIND_LABEL, type LeaveBalance, type LeaveGrant } from '@/lib/leave-balance'
import { chipCls } from '@/components/ui/kit'
import { fmt } from './balance-types'
import { SortTh, useSort } from '@/components/ui/sort-th'

// 연차 내역 › 연차 관리 › 현황 — 입사일 기준(209, 2027-01-01~). 직원마다 기준일이 속한 "산정 기간"(전환 기간 · 기념일 기간 · 1년 미만)의
// 부여 · 사용 · 잔여. 기간이 끝나면 기본 잔여는 소멸 · 수당 대상, 보상 잔여는 다음 기간으로 이월(이번 달 갱신 탭에서 확정).
// 1~12월 사용 표는 행 펼침의 "달별 사용"으로 옮겼다(사람마다 기간이 달라 한 줄 비교가 어렵기 때문 — 시안 ②).

type Row = LeaveBalance & {
  employee_id: string; name: string; team: string | null; position: string | null; hire_date: string | null; has_login: boolean
  resign_date: string | null; period_start: string; period_end: string; period_kind: string; period_kind_label: string; years: number
  days_left: number; next_start: string; next_days: number | null; next_kind: string
}
interface Res { ready: boolean; date: string; today: string; rows: Row[]; grants: LeaveGrant[]; leaves: { id: string; employee_id: string; leave_type: LeaveType; start_date: string; end_date: string; source: string; days: number }[] }
type Kpi = 'soon' | 'over' | 'nolog' | null

export default function PeriodStatus({ year, yearSelect, reloadKey }: { year: number; yearSelect: React.ReactNode; reloadKey: number }) {
  const today = new Date(Date.now() + 9 * 3600_000).toISOString().slice(0, 10)
  const [date, setDate] = useState(() => (today.slice(0, 4) === String(year) ? today : `${year}-01-01`))
  useEffect(() => { setDate(today.slice(0, 4) === String(year) ? today : `${year}-01-01`) }, [year, today])
  const [data, setData] = useState<Res | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [loading, setLoading] = useState(true)
  const [q, setQ] = useState('')
  const [team, setTeam] = useState('all')
  const [kpi, setKpi] = useState<Kpi>(null)
  const [open, setOpen] = useState<string | null>(null)

  const load = useCallback(async () => {
    setLoading(true)
    const res = await fetch(`/api/attendance/balance?date=${date}`)
    const json = await res.json().catch(() => ({}))
    setLoading(false)
    if (!res.ok || json.ready === false) { setError(json.error ?? '조회 실패'); setData(null); return }
    setError(null); setData(json)
  }, [date])
  useEffect(() => { load() }, [load, reloadKey])

  const rows = useMemo(() => data?.rows ?? [], [data])
  const teams = useMemo(() => Array.from(new Set(rows.map(r => r.team).filter((t): t is string => !!t))).sort(), [rows])
  const soon = (r: Row) => r.days_left <= 60 && r.remainBase > 0
  const filteredRows = rows
    .filter(r => team === 'all' || r.team === team)
    .filter(r => kpi !== 'soon' || soon(r))
    .filter(r => kpi !== 'over' || r.over > 0)
    .filter(r => kpi !== 'nolog' || !r.has_login)
    .filter(r => !q.trim() || r.name.includes(q.trim()))
  // 머리줄 눌러 정렬 (2026-12-16 사용자 요청) — 기본은 기간 끝이 가까운 순
  const { sorted: shown, sort, toggle } = useSort(filteredRows, {
    name: r => r.name, hire: r => r.hire_date, years: r => r.years, period: r => r.period_start,
    base: r => r.base, comp: r => r.comp, used: r => r.used, remainBase: r => r.remainBase, remainComp: r => r.remainComp,
    left: r => (r.over > 0 ? -r.over : r.days_left), next: r => r.next_start,
  }, { key: 'left', dir: 'asc' })
  const ym = date.slice(0, 7)
  const renewThisMonth = rows.filter(r => r.next_start.slice(0, 7) === ym).length

  const download = () => {
    const head = ['이름', '직함', '팀', '입사일', '근속', '기간 시작', '기간 끝', '구분', '기본', '보상 · 이월', '사용', '남은 기본', '남은 보상', '초과', '기간 끝까지(일)', '다음 갱신', '다음 기본']
    const lines = shown.map(r => [r.name, r.position ?? '', r.team ?? '', r.hire_date ?? '', r.years, r.period_start, r.period_end, r.period_kind_label, r.base, r.comp, r.used, r.remainBase, r.remainComp, r.over, r.days_left, r.next_start, r.next_days ?? ''].join(','))
    const blob = new Blob(['﻿' + [head.join(','), ...lines].join('\n')], { type: 'text/csv;charset=utf-8' })
    const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = `연차현황_입사일기준_${date}.csv`; a.click()
  }

  const Kcard = ({ k, label, value, hint, tone }: { k: Kpi; label: string; value: string; hint: string; tone: string }) => (
    <button onClick={() => k && setKpi(kpi === k ? null : k)} disabled={!k}
      className={`text-left bg-white border rounded-xl px-3.5 py-2.5 ${k && kpi === k ? 'border-slate-900 ring-1 ring-slate-900' : 'border-slate-300'} ${k ? 'hover:border-slate-400' : 'cursor-default'}`}>
      <div className="text-xs font-bold text-slate-700">{label}</div>
      <div className={`text-xl font-extrabold mt-0.5 tabular-nums ${tone}`}>{value}</div>
      <div className="text-xs text-slate-500 mt-0.5 truncate" title={hint}>{hint}</div>
    </button>
  )
  const soonRows = rows.filter(soon)
  const overRows = rows.filter(r => r.over > 0)

  return (
    <div>
      {error && <div className="mb-3 px-4 py-2.5 bg-amber-50 border border-amber-200 text-amber-800 text-sm rounded-lg">{error}</div>}
      <div className="flex items-center gap-2 flex-wrap mb-3">
        {yearSelect}
        <label className="text-xs font-bold text-slate-700">기준일</label>
        <input type="date" value={date} onChange={e => e.target.value && setDate(e.target.value)} className="border border-slate-400 rounded-lg px-2 py-1 text-sm" />
        <input value={q} onChange={e => setQ(e.target.value)} placeholder="이름 검색" className="border border-slate-400 rounded-lg px-2.5 py-1 text-sm w-40" />
        {teams.length > 0 && (
          <div className="flex gap-1 flex-wrap">
            <button onClick={() => setTeam('all')} className={chipCls(team === 'all')}>전체 팀</button>
            {teams.map(t => <button key={t} onClick={() => setTeam(t)} className={chipCls(team === t)}>{t}</button>)}
          </div>
        )}
        <button onClick={download} disabled={!rows.length} className="ml-auto px-3 py-1.5 border border-slate-400 rounded-lg text-xs font-medium hover:bg-slate-50 disabled:opacity-40">엑셀(CSV) 다운로드</button>
      </div>

      <div className="grid grid-cols-2 lg:grid-cols-4 gap-2 mb-3">
        <Kcard k="nolog" label="관리 대상" value={`${rows.length}명`} hint={`로그인 계정 없음 ${rows.filter(r => !r.has_login).length}명 (누르면 그분들만)`} tone="text-slate-900" />
        <Kcard k={null} label="이번 달 갱신" value={`${renewThisMonth}명`} hint="다음 기간이 이번 달에 시작 — 이번 달 갱신 탭에서 확정" tone="text-amber-600" />
        <Kcard k="soon" label="기간 끝 60일 안 · 기본 잔여 있음" value={`${soonRows.length}명`} hint={soonRows.map(r => `${r.name} ${fmt(r.remainBase)}일(${r.period_end.slice(5)})`).join(' · ') || '없음 — 있으면 사용 권유 대상'} tone="text-red-600" />
        <Kcard k="over" label="초과 사용" value={`${overRows.length}명`} hint={overRows.map(r => `${r.name} ${fmt(r.over)}`).join(' · ') || '없음'} tone="text-red-600" />
      </div>

      <div className="bg-white border border-slate-300 rounded-xl overflow-x-auto">
        {loading ? <div className="text-center py-16 text-slate-500">로딩 중...</div> : (
          <table className="w-full text-xs min-w-[1080px]">
            <thead>
              <tr>
                <SortTh k="name" sort={sort} onSort={toggle}>이름</SortTh>
                <SortTh k="hire" sort={sort} onSort={toggle} align="center">입사일</SortTh>
                <SortTh k="years" sort={sort} onSort={toggle} align="center">근속</SortTh>
                <SortTh k="period" sort={sort} onSort={toggle}>현재 기간</SortTh>
                <SortTh k="base" sort={sort} onSort={toggle} align="center">기본</SortTh>
                <SortTh k="comp" sort={sort} onSort={toggle} align="center">보상 · 이월</SortTh>
                <SortTh k="used" sort={sort} onSort={toggle} align="center">사용</SortTh>
                <SortTh k="remainBase" sort={sort} onSort={toggle} align="center">남은 기본</SortTh>
                <SortTh k="remainComp" sort={sort} onSort={toggle} align="center">남은 보상</SortTh>
                <SortTh k="left" sort={sort} onSort={toggle} align="center">기간 끝까지</SortTh>
                <SortTh k="next" sort={sort} onSort={toggle}>다음 갱신</SortTh>
              </tr>
            </thead>
            <tbody>
              {shown.map(r => {
                const isOpen = open === r.employee_id
                return (
                  <Fragment key={r.employee_id}>
                    <tr onClick={() => setOpen(isOpen ? null : r.employee_id)}
                      className={`border-b border-slate-200 cursor-pointer text-center tabular-nums ${isOpen ? 'bg-slate-50' : 'hover:bg-slate-50/60'}`}>
                      <td className="py-1.5 px-2 text-left whitespace-nowrap">
                        <span className="font-semibold">{r.name}</span>{r.position && <span className="ml-1 text-slate-500">{r.position}</span>}
                        {!r.has_login && <span className="ml-1 text-xs px-1.5 rounded-full bg-slate-100 text-slate-600">계정 없음</span>}
                        {r.resign_date && <span className="ml-1 text-xs px-1.5 rounded-full bg-amber-100 text-amber-800">퇴사 {r.resign_date.slice(5).replace('-', '/')}</span>}
                      </td>
                      <td className="py-1.5 px-2 text-slate-600">{r.hire_date ?? '-'}</td>
                      <td className="py-1.5 px-2 text-slate-600">{r.years ? `${r.years}년` : '1년 미만'}</td>
                      <td className="py-1.5 px-2 text-left whitespace-nowrap">
                        {r.period_start} ~ {r.period_end.slice(2)}
                        {r.period_kind !== 'anniv' && <span className={`ml-1 text-xs px-1.5 rounded ${r.period_kind === 'transition' ? 'bg-violet-100 text-violet-800' : r.period_kind === 'first' ? 'bg-sky-100 text-sky-800' : 'bg-slate-100 text-slate-600'}`}>{r.period_kind_label}</span>}
                      </td>
                      <td className="py-1.5 px-1.5">{fmt(r.base)}</td>
                      <td className="py-1.5 px-1.5">{fmt(r.comp)}</td>
                      <td className="py-1.5 px-1.5">{fmt(r.used)}</td>
                      <td className={`py-1.5 px-1.5 font-semibold ${soon(r) ? 'text-red-600' : ''}`}>{fmt(r.remainBase)}</td>
                      <td className="py-1.5 px-1.5">{fmt(r.remainComp)}</td>
                      <td className={`py-1.5 px-2 ${r.days_left <= 60 ? 'text-amber-700 font-semibold' : 'text-slate-600'}`}>
                        {r.over > 0 ? <span className="text-red-600 font-semibold">초과 {fmt(r.over)}</span> : `D-${r.days_left}`}
                      </td>
                      <td className="py-1.5 px-2 text-left text-slate-700 whitespace-nowrap">
                        {r.next_start.slice(2).replace(/-/g, '.')}{r.next_days != null ? ` 기본 ${r.next_days}일` : r.next_kind === 'year' ? ' 회계연도' : ''}
                      </td>
                    </tr>
                    {isOpen && data && (
                      <tr className="bg-slate-50/70 border-b border-slate-200">
                        <td colSpan={11} className="py-3 px-4"><Detail r={r} data={data} /></td>
                      </tr>
                    )}
                  </Fragment>
                )
              })}
              {!shown.length && <tr><td colSpan={11} className="py-10 text-center text-slate-500 text-sm">{rows.length ? '조건에 맞는 직원이 없습니다.' : '이 기준일의 기간에 부여된 연차가 없습니다. 이번 달 갱신 탭에서 확정하세요.'}</td></tr>}
            </tbody>
          </table>
        )}
      </div>
      <p className="text-xs text-slate-500 mt-2">
        직원마다 입사 기념일부터 다음 기념일 전날까지가 한 기간입니다(2027년은 1월 1일 ~ 기념일 전날이 전환 기간). 기간이 끝나면 남은 기본 연차는 종료되고(연차 사용 촉진을 하지 않았다면 수당 대상), 보상 연차는 다음 기간으로 넘어갑니다.
        행을 누르면 그 기간의 부여 · 사용 · 달별 사용이 펼쳐집니다.
      </p>
    </div>
  )
}

function Detail({ r, data }: { r: Row; data: Res }) {
  const grants = data.grants.filter(g => g.employee_id === r.employee_id)
  const leaves = data.leaves.filter(l => l.employee_id === r.employee_id)
  return (
    <div className="grid grid-cols-1 lg:grid-cols-3 gap-4 text-xs">
      <div>
        <div className="font-bold text-slate-800 mb-1">부여 ({r.period_start} ~ {r.period_end})</div>
        {grants.length ? grants.map(g => (
          <div key={g.id} className={`flex gap-2 py-0.5 ${g.status === 'canceled' ? 'text-slate-500 line-through' : 'text-slate-800'}`}>
            <span className="tabular-nums w-20">{g.grant_date}</span>
            <span className="w-16 font-semibold">{GRANT_KIND_LABEL[g.kind]}</span>
            <span className="tabular-nums w-10 text-right">{fmt(Number(g.days))}</span>
            <span className="truncate">{g.reason ?? ''}</span>
          </div>
        )) : <p className="text-slate-500">부여 없음 — 이번 달 갱신 탭에서 확정</p>}
      </div>
      <div>
        <div className="font-bold text-slate-800 mb-1">사용 (기간 안 근무일)</div>
        {leaves.length ? leaves.map(l => (
          <div key={l.id} className="flex gap-2 py-0.5 text-slate-800">
            <span className="tabular-nums w-44">{l.start_date}{l.end_date !== l.start_date ? ` ~ ${l.end_date}` : ''}</span>
            <span className="w-20">{LEAVE_TYPE_LABEL[l.leave_type]}</span>
            <span className="tabular-nums w-10 text-right">{fmt(l.days)}일</span>
          </div>
        )) : <p className="text-slate-500">사용 없음</p>}
      </div>
      <div>
        <div className="font-bold text-slate-800 mb-1">달별 사용</div>
        <div className="flex flex-wrap gap-1">
          {r.monthly.map(m => (
            <span key={m.ym} className={`px-1.5 py-0.5 rounded border tabular-nums ${m.used ? 'border-slate-400 text-slate-900' : 'border-slate-200 text-slate-500'}`}>
              {m.ym.slice(2).replace('-', '.')} {fmt(m.used)}
            </span>
          ))}
        </div>
      </div>
    </div>
  )
}
