'use client'

import { useCallback, useEffect, useMemo, useState } from 'react'
import { btnCls, chipCls } from '@/components/ui/kit'
import { requestNotifRefresh } from '@/lib/use-notif-refresh'
import { confirmDialog } from '@/components/ui/confirm-dialog'
import { fmt } from './balance-types'
import { SortTh, useSort } from '@/components/ui/sort-th'

// 연차 내역 › 연차 관리 › 이번 달 갱신 (209 — 2027-01-01 입사일 기준 전환, 2026-12-16 대표 승인. "연말 · 연초 정리"를 대신한다)
// 그달에 생기는 기념일 부여 · 전환 비례(2027년 1월) · 1년 미만 월 발생 · 보상 이월을 추천 → 체크한 행만 확정.
// 이번 달에 날짜가 오는 것만 나온다(미리 확정 가능). 월 발생은 결근한 달이면 체크를 빼고 확정한다(시안 ③ · 결정 D).

type Kind = 'transition' | 'base' | 'monthly' | 'carry'
const KIND_LABEL: Record<Kind, string> = { transition: '전환 비례', base: '기념일 부여', monthly: '월 발생', carry: '보상 이월' }
const KIND_TONE: Record<Kind, string> = {
  transition: 'bg-violet-100 text-violet-800', base: 'bg-green-100 text-green-800', monthly: 'bg-sky-100 text-sky-800', carry: 'bg-amber-100 text-amber-800',
}
interface Row {
  key: string; employee_id: string; name: string; position: string | null; hire_date: string
  date: string; kind: Kind; days: number | null; rule: string
  period_start: string; period_end: string; period_kind: string; prev_start?: string; prev_end?: string; exists: boolean; note: string
}
interface Res {
  month: string; today: string; basisFrom: string; periodReady: boolean; hint: string | null
  rows: Row[]
  ends: { employee_id: string; name: string; prev_start: string; prev_end: string; remainBase: number; remainComp: number; over: number; ended: boolean }[]
  noHire: string[]; can_edit: boolean
}

export default function RenewalTab({ onDone }: { onDone?: (m: string) => void }) {
  const now = new Date(Date.now() + 9 * 3600_000).toISOString().slice(0, 7)
  const [month, setMonth] = useState(now < '2027-01' ? '2027-01' : now)
  const [data, setData] = useState<Res | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [msg, setMsg] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [checked, setChecked] = useState<Set<string>>(new Set())
  const [days, setDays] = useState<Record<string, string>>({})
  const [kind, setKind] = useState<Kind | 'all'>('all')

  const load = useCallback(async () => {
    const res = await fetch(`/api/attendance/balance/renewal?month=${month}`)
    const json = await res.json().catch(() => ({}))
    if (!res.ok) { setError(json.error ?? '조회 실패'); setData(null); return }
    const d = json as Res
    setError(null); setData(d)
    setChecked(new Set(d.rows.filter(r => !r.exists && (r.days ?? 0) > 0).map(r => r.key)))
    setDays(Object.fromEntries(d.rows.map(r => [r.key, r.days == null ? '' : String(r.days)])))
  }, [month])
  useEffect(() => { load() }, [load])

  const filtered = useMemo(() => (data?.rows ?? []).filter(r => kind === 'all' || r.kind === kind), [data, kind])
  // 머리줄 눌러 정렬 · 전체 체크 (2026-12-16 사용자 요청)
  const { sorted: rows, sort, toggle } = useSort(filtered, {
    date: r => r.date, name: r => r.name, kind: r => KIND_LABEL[r.kind], days: r => (r.exists ? r.days : Number(days[r.key])) ?? null,
    period: r => r.period_start, rule: r => r.rule,
  }, { key: 'date', dir: 'asc' })
  const checkable = rows.filter(r => !r.exists)
  const allOn = checkable.length > 0 && checkable.every(r => checked.has(r.key))
  const toggleAll = () => setChecked(s => {
    const n = new Set(s)
    if (allOn) checkable.forEach(r => n.delete(r.key)); else checkable.forEach(r => n.add(r.key))
    return n
  })
  const count = (k: Kind) => (data?.rows ?? []).filter(r => r.kind === k).length
  const toConfirm = (data?.rows ?? []).filter(r => checked.has(r.key) && !r.exists)

  const confirm = async () => {
    if (!toConfirm.length) return
    if (!(await confirmDialog(`체크한 ${toConfirm.length}건을 부여로 확정할까요? 이미 부여된 것은 건너뜁니다.`, { title: '연차 갱신 확정', confirmLabel: '확정' }))) return
    setBusy(true)
    const res = await fetch('/api/attendance/balance/renewal', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        action: 'confirm',
        items: toConfirm.map(r => ({
          employee_id: r.employee_id, kind: r.kind, days: Number(days[r.key]), date: r.date,
          period_start: r.period_start, period_end: r.period_end,
          reason: `${KIND_LABEL[r.kind]} — ${r.rule}`,
        })),
      }),
    })
    const json = await res.json().catch(() => ({}))
    setBusy(false)
    if (!res.ok) { setError(json.error ?? '확정 실패'); return }
    const m = `${json.inserted}건 확정${json.skipped ? ` (이미 있어 건너뜀 ${json.skipped})` : ''}`
    setMsg(m); setTimeout(() => setMsg(null), 4000); onDone?.(m); requestNotifRefresh(); load()
  }

  const shift = (n: number) => {
    const [y, m] = month.split('-').map(Number)
    const d = new Date(Date.UTC(y, m - 1 + n, 1)).toISOString().slice(0, 7)
    setMonth(d)
  }

  return (
    <div>
      {msg && <div className="mb-3 px-4 py-2.5 bg-slate-900 text-white text-sm rounded-lg">{msg}</div>}
      {error && <div className="mb-3 px-4 py-2.5 bg-red-50 text-red-700 text-sm rounded-lg">{error}</div>}
      {data?.hint && <div className="mb-3 px-4 py-2.5 bg-amber-50 border border-amber-200 text-amber-800 text-sm rounded-lg">{data.hint}</div>}

      <div className="flex items-center gap-2 flex-wrap mb-3">
        <button onClick={() => shift(-1)} className={btnCls('secondary', 'sm')}>이전 달</button>
        <input type="month" value={month} min="2027-01" onChange={e => e.target.value && setMonth(e.target.value)} className="border border-slate-400 rounded-lg px-2 py-1 text-sm font-semibold" />
        <button onClick={() => shift(1)} className={btnCls('secondary', 'sm')}>다음 달</button>
        <div className="flex gap-1 flex-wrap">
          <button onClick={() => setKind('all')} className={chipCls(kind === 'all')}>전체 {data?.rows.length ?? 0}</button>
          {(Object.keys(KIND_LABEL) as Kind[]).map(k => count(k) > 0 && (
            <button key={k} onClick={() => setKind(k)} className={chipCls(kind === k)}>{KIND_LABEL[k]} {count(k)}</button>
          ))}
        </div>
        {data?.can_edit && (
          <button onClick={confirm} disabled={busy || !toConfirm.length || !data.periodReady} className={btnCls('primary', 'md', 'ml-auto')}>
            체크한 {toConfirm.length}건 확정
          </button>
        )}
      </div>

      <div className="bg-white border border-slate-300 rounded-xl overflow-x-auto">
        <table className="w-full text-sm min-w-[980px]">
          <thead>
            <tr>
              <th className="py-2 px-2 w-8">
                <input type="checkbox" checked={allOn} disabled={!checkable.length || !data?.can_edit} onChange={toggleAll}
                  title={allOn ? '보이는 줄 체크 모두 빼기' : '보이는 줄 모두 체크(이미 부여된 줄 제외)'} />
              </th>
              <SortTh k="date" sort={sort} onSort={toggle}>날짜</SortTh>
              <SortTh k="name" sort={sort} onSort={toggle}>직원</SortTh>
              <SortTh k="kind" sort={sort} onSort={toggle}>구분</SortTh>
              <SortTh k="days" sort={sort} onSort={toggle} align="right">일수</SortTh>
              <SortTh k="period" sort={sort} onSort={toggle}>들어갈 기간</SortTh>
              <SortTh k="rule" sort={sort} onSort={toggle}>근거</SortTh>
            </tr>
          </thead>
          <tbody>
            {rows.map(r => (
              <tr key={r.key} className={`border-b border-slate-200 ${r.exists ? 'text-slate-500' : ''}`}>
                <td className="py-1.5 px-2">
                  <input type="checkbox" disabled={r.exists || !data?.can_edit} checked={!r.exists && checked.has(r.key)}
                    onChange={e => setChecked(s => { const n = new Set(s); if (e.target.checked) n.add(r.key); else n.delete(r.key); return n })} />
                </td>
                <td className="py-1.5 px-2 tabular-nums whitespace-nowrap">{r.date.slice(5).replace('-', '/')}</td>
                <td className="py-1.5 px-2 whitespace-nowrap"><b>{r.name}</b>{r.position && <span className="ml-1 text-xs text-slate-500">{r.position}</span>}</td>
                <td className="py-1.5 px-2"><span className={`px-1.5 py-0.5 rounded text-xs font-semibold ${KIND_TONE[r.kind]}`}>{KIND_LABEL[r.kind]}</span></td>
                <td className="py-1.5 px-2 text-right">
                  {r.exists ? <span className="text-xs">{fmt(r.days ?? 0)} · 부여됨</span> : (
                    <input value={days[r.key] ?? ''} inputMode="decimal" disabled={!data?.can_edit}
                      onChange={e => { const v = e.target.value; setDays(d => ({ ...d, [r.key]: v })) }}
                      className="w-16 border border-slate-400 rounded px-1.5 py-0.5 text-right tabular-nums" />
                  )}
                </td>
                <td className="py-1.5 px-2 text-xs tabular-nums whitespace-nowrap">{r.period_start} ~ {r.period_end} <span className="text-slate-500">{r.period_kind}</span></td>
                <td className="py-1.5 px-2 text-xs text-slate-700">{r.rule}{r.note && <span className="block text-amber-700">{r.note}</span>}</td>
              </tr>
            ))}
            {!rows.length && (
              <tr><td colSpan={7} className="py-10 text-center text-slate-500 text-sm">
                {data && month < data.basisFrom.slice(0, 7) ? `입사일 기준 갱신은 ${data.basisFrom}부터입니다.` : '이 달에 생기는 갱신이 없습니다.'}
              </td></tr>
            )}
          </tbody>
        </table>
      </div>

      {!!data?.ends.length && (
        <div className="mt-4 bg-white border border-slate-300 rounded-xl p-3">
          <div className="text-sm font-bold text-slate-900 mb-1">이 달에 끝나는 기간</div>
          <table className="w-full text-sm">
            <thead><tr><th className="py-1.5 px-2 text-left">직원</th><th className="py-1.5 px-2 text-left">기간</th><th className="py-1.5 px-2 text-right">남은 기본</th><th className="py-1.5 px-2 text-right">남은 보상</th><th className="py-1.5 px-2 text-left">처리</th></tr></thead>
            <tbody>
              {data.ends.map(e => (
                <tr key={`${e.employee_id}:${e.prev_end}`} className="border-b border-slate-200">
                  <td className="py-1.5 px-2"><b>{e.name}</b></td>
                  <td className="py-1.5 px-2 text-xs tabular-nums">{e.prev_start} ~ {e.prev_end}{!e.ended && <span className="ml-1 text-amber-700">(아직 안 끝남)</span>}</td>
                  <td className={`py-1.5 px-2 text-right tabular-nums ${e.remainBase > 0 ? 'font-semibold text-red-600' : ''}`}>{fmt(e.remainBase)}</td>
                  <td className="py-1.5 px-2 text-right tabular-nums">{fmt(e.remainComp)}</td>
                  <td className="py-1.5 px-2 text-xs text-slate-700">
                    {e.remainBase > 0 ? '기본 잔여 → 소멸 · 수당 대상' : ''}{e.remainBase > 0 && e.remainComp > 0 ? ' / ' : ''}{e.remainComp > 0 ? '보상 잔여 → 다음 기간 이월(위 표)' : ''}
                    {e.over > 0 && <span className="text-red-600"> 초과 {fmt(e.over)}일 — 넘기지 않음</span>}
                    {!e.remainBase && !e.remainComp && !e.over ? '남은 것 없음' : ''}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          <p className="text-xs text-slate-500 mt-1">기간이 끝난 기본 잔여는 연차 사용 촉진(근로기준법 61조)을 하지 않았다면 소멸이 아니라 미사용 수당 대상입니다. 금액은 계산하지 않습니다.</p>
        </div>
      )}
      {!!data?.noHire.length && (
        <p className="mt-3 text-xs text-amber-800 bg-amber-50 border border-amber-200 rounded-lg px-3 py-2">
          입사일이 없어 갱신을 계산하지 못한 직원: {data.noHire.slice(0, 12).join(', ')}{data.noHire.length > 12 ? ` 외 ${data.noHire.length - 12}명` : ''} — 연차 대상이면 계정 관리에서 입사일을 넣으세요.
        </p>
      )}
      <p className="text-xs text-slate-500 mt-2">
        전환 비례 = 2027년 1월 1일에 받았을 일수 × 전환 기간(1/1 ~ 기념일 전날) ÷ 365, 0.5 올림 · 기념일 부여 = 15 + (근속-1)/2 내림(최대 25) ·
        월 발생 = 입사 1년 전까지 한 달 개근마다 1일(결근한 달은 체크 빼기) · 보상 이월 = 끝난 기간의 보상 잔여. 숫자는 고쳐서 확정할 수 있습니다.
      </p>
    </div>
  )
}
