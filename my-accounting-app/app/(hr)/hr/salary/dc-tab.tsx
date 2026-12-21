'use client'
// 급여 · 퇴직연금 › DC 부담금 (212) — 귀속 연도별 직원 부담금(그 해 임금총액 ÷ 12) · 실제 납입 · 미납.
// 월급 외 지급 · 실제 납입은 손 입력(퇴직연금 사업자 납입 내역 기준) — 칸을 벗어나면 저장. 부담금 · 미납은 저장하지 않고 그때 계산.
import { useCallback, useEffect, useMemo, useState } from 'react'
import { Badge, Button, Chip, FilterRow, KpiCard, KpiGrid, TableCard, fieldBox, tbl } from '@/components/ui/kit'
import { DC_STATUS_LABEL, won, type DcYearRow } from '@/lib/dc-pension'

type Row = DcYearRow & { employee_id: string; name: string; team: string | null; position: string | null; resign_date: string | null; hire_date: string | null }
type Filter = 'all' | 'blocked' | 'unknown' | 'unpaid' | 'done'
const TONE: Record<DcYearRow['status'], 'red' | 'amber' | 'green' | 'gray' | 'blue'> = { nopay: 'red', gap: 'red', unknown: 'gray', unpaid: 'amber', done: 'green', over: 'blue' }
const digits = (s: string) => s.replace(/[^\d]/g, '')

export default function DcTab({ canEdit, initialYear }: { canEdit: boolean; initialYear: number | null }) {
  const thisYear = new Date().getFullYear()
  const [year, setYear] = useState(initialYear ?? thisYear)
  const [rows, setRows] = useState<Row[] | null>(null)
  const [missing, setMissing] = useState<{ employee_id: string; name: string; reason: string }[]>([])
  const [error, setError] = useState<string | null>(null)
  const [filter, setFilter] = useState<Filter>('all')
  const [draft, setDraft] = useState<Record<string, string>>({})   // `${employee_id}:extra|paid` → 입력 중 값

  const load = useCallback(async () => {
    setRows(null)
    const res = await fetch(`/api/hr/salary?view=dc&year=${year}`)
    const json = await res.json().catch(() => ({}))
    if (!res.ok) { setError(json.error ?? '조회 실패'); setRows([]); return }
    setError(null); setRows(json.rows); setMissing(json.missing ?? []); setDraft({})
  }, [year])
  useEffect(() => { load() }, [load])

  const all = useMemo(() => rows ?? [], [rows])
  const k = useMemo(() => {
    const ok = all.filter(r => r.status !== 'nopay')
    return {
      due: ok.reduce((s, r) => s + r.due, 0),
      paid: all.reduce((s, r) => s + (r.paid ?? 0), 0),
      unpaid: ok.reduce((s, r) => s + (r.paid == null ? r.due : Math.max(0, r.due - r.paid)), 0),
      blocked: all.filter(r => r.status === 'nopay' || r.status === 'gap').length,
      unknown: all.filter(r => r.status === 'unknown').length,
      unpaidN: all.filter(r => r.status === 'unpaid').length,
      done: all.filter(r => r.status === 'done' || r.status === 'over').length,
    }
  }, [all])
  const shown = all.filter(r => filter === 'all' || (filter === 'blocked' ? r.status === 'nopay' || r.status === 'gap' : filter === 'done' ? r.status === 'done' || r.status === 'over' : r.status === filter))

  const save = async (r: Row, field: 'extra' | 'paid') => {
    const key = `${r.employee_id}:${field}`
    if (!(key in draft)) return
    const raw = digits(draft[key])
    const before = field === 'extra' ? String(r.extra || '') : r.paid == null ? '' : String(r.paid)
    if (raw === before) { setDraft(d => { const n = { ...d }; delete n[key]; return n }); return }
    const body = field === 'extra' ? { extra_pay: raw || 0 } : { paid_amount: raw === '' ? null : raw }
    const res = await fetch('/api/hr/salary', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action: 'save_dc', employee_id: r.employee_id, year, ...body }) })
    const json = await res.json().catch(() => ({}))
    if (!res.ok) { setError(json.error ?? '저장 실패'); return }
    load()
  }
  const cell = (r: Row, field: 'extra' | 'paid') => {
    const key = `${r.employee_id}:${field}`
    const v = key in draft ? draft[key] : field === 'extra' ? (r.extra ? won(r.extra) : '') : r.paid == null ? '' : won(r.paid)
    if (!canEdit) return field === 'extra' ? won(r.extra) : r.paid == null ? <span className="text-slate-500">모름</span> : won(r.paid)
    return <input value={v} inputMode="numeric" placeholder={field === 'paid' ? '모름' : '0'}
      onChange={ev => setDraft(d => ({ ...d, [key]: digits(ev.target.value) ? Number(digits(ev.target.value)).toLocaleString('ko-KR') : '' }))}
      onBlur={() => save(r, field)} onKeyDown={ev => { if (ev.key === 'Enter') (ev.target as HTMLInputElement).blur() }}
      className={fieldBox({ size: 'sm', noWidth: true, extra: 'w-28 text-right tabular-nums' })} />
  }

  const download = async () => {
    const XLSX = await import('xlsx')
    const data = [['직원', '팀', '직위', '입사일', '퇴사일', '재직 시작', '재직 끝', '월급 환산 임금', '월급 구성', '월급 외 지급', '퇴사 연차수당', '임금총액', '부담금(÷12)', '실제 납입', '미납', '상태'],
      ...all.map(r => [r.name, r.team ?? '', r.position ?? '', r.hire_date ?? '', r.resign_date ?? '', r.from, r.to, r.wage, r.summary, r.extra, r.leavePay, r.gross, r.due, r.paid ?? '', r.unpaid ?? '', DC_STATUS_LABEL[r.status]])]
    const ws = XLSX.utils.aoa_to_sheet(data)
    const wb = XLSX.utils.book_new()
    XLSX.utils.book_append_sheet(wb, ws, `${year} DC 부담금`)
    XLSX.writeFile(wb, `DC부담금_${year}.xlsx`)
  }

  const years = Array.from({ length: 6 }, (_, i) => thisYear - 5 + i)
  return (
    <div>
      <div className="flex justify-end -mt-2 mb-2"><Button onClick={download} disabled={!all.length}>엑셀 내려받기</Button></div>
      {error && <div className="mb-3 px-4 py-2.5 bg-red-50 text-red-700 text-sm rounded-lg">{error}</div>}
      <FilterRow>
        <span className="text-sm font-bold text-slate-700">귀속 연도</span>
        {years.map(y => <Chip key={y} on={year === y} onClick={() => setYear(y)}>{y}</Chip>)}
      </FilterRow>
      <KpiGrid cols={4}>
        <KpiCard label={`${year} 넣어야 할 부담금`} value={won(k.due)} sub={`${all.length}명 · 급여 없는 직원 제외`} active={filter === 'all'} onClick={() => setFilter('all')} />
        <KpiCard label="실제 납입 (입력)" value={won(k.paid)} tone="green" sub={`납입 완료 ${k.done}명 · 모름 ${k.unknown}명`} active={filter === 'done'} onClick={() => setFilter('done')} />
        <KpiCard label="미납 (계산상)" value={won(k.unpaid)} tone="amber" sub={`납입 모르는 해는 부담금 전액 · 미납 ${k.unpaidN}명`} active={filter === 'unpaid'} onClick={() => setFilter('unpaid')} />
        <KpiCard label="계산 불가" value={`${k.blocked}명`} tone="red" sub="급여 없음 · 빈 기간 — 급여 이력 보완" active={filter === 'blocked'} onClick={() => setFilter('blocked')} />
      </KpiGrid>
      <TableCard>
        {!rows ? <div className={tbl.empty}>불러오는 중...</div> : (
          <table className={tbl.table}>
            <thead><tr>
              <th className={tbl.th}>직원</th><th className={tbl.th}>그 해 재직</th><th className={tbl.thNum}>월급 환산 임금</th>
              <th className={tbl.thNum}>월급 외 지급</th><th className={tbl.thNum}>임금총액</th><th className={tbl.thNum}>부담금 (÷12)</th>
              <th className={tbl.thNum}>실제 납입</th><th className={tbl.thNum}>미납</th><th className={tbl.th}>상태</th>
            </tr></thead>
            <tbody>
              {shown.map(r => (
                <tr key={r.employee_id} className={`${tbl.tr} ${r.status === 'nopay' || r.status === 'gap' ? 'bg-amber-50/60' : ''}`}>
                  <td className={tbl.td}><span className={tbl.name}>{r.name}</span>{r.resign_date && <Badge tone="gray" className="ml-1.5">퇴사 {r.resign_date.slice(2).replace(/-/g, '/')}</Badge>}
                    <span className={tbl.sub}>{[r.team, r.position].filter(Boolean).join(' · ')}</span></td>
                  <td className={tbl.td}>{r.from.slice(5).replace('-', '/')} ~ {r.to.slice(5).replace('-', '/')}</td>
                  <td className={tbl.tdNum}>{r.status === 'nopay' ? '-' : won(r.wage)}<span className={tbl.sub}>{r.summary}</span>
                    {r.gapDays > 0 && r.status !== 'nopay' && <span className="block text-xs text-red-700">{r.gapFrom?.slice(5)} ~ {r.gapTo?.slice(5)} 급여 없음</span>}</td>
                  <td className={tbl.tdNum}>{cell(r, 'extra')}{r.leavePay > 0 && <span className={tbl.sub}>+ {r.leavePayNote} {won(r.leavePay)}</span>}</td>
                  <td className={tbl.tdNum}>{r.status === 'nopay' ? '-' : won(r.gross)}</td>
                  <td className={tbl.tdNum}><b>{r.status === 'nopay' ? '-' : won(r.due)}</b></td>
                  <td className={tbl.tdNum}>{cell(r, 'paid')}</td>
                  <td className={`${tbl.tdNum} ${(r.unpaid ?? 0) > 0 ? tbl.neg : ''}`}>{r.unpaid == null ? (r.status === 'nopay' ? '-' : <span className="text-slate-500">{won(r.due)}?</span>) : won(r.unpaid)}</td>
                  <td className={tbl.td}><Badge tone={TONE[r.status]}>{DC_STATUS_LABEL[r.status]}</Badge></td>
                </tr>
              ))}
              {rows && !shown.length && <tr><td colSpan={9} className={tbl.empty}>조건에 맞는 직원이 없습니다.</td></tr>}
            </tbody>
          </table>
        )}
      </TableCard>
      {missing.length > 0 && <p className="text-xs text-amber-800 mt-2">입사일이 없어 계산하지 못한 재직자: {missing.map(m => m.name).join(' · ')} — 계정 관리에서 입사일을 넣으세요.</p>}
      <p className="text-xs text-slate-600 mt-2">
        부담금 = 그 해 임금총액 ÷ 12 (원 미만 올림). 임금총액 = 월급(세전, 비과세 포함) × 재직 개월(입사 · 퇴사 달 · 해 중간 변경은 그 달 일수로 나눔) + 월급 외 지급(상여 · 연차수당 등)
        + 그 해 퇴사(확정)한 직원의 퇴사 연차수당. 실제 납입은 퇴직연금 사업자 납입 내역의 그 해 합계를 넣고, 모르면 비워 두세요(미납 계산에서 부담금 전액으로 봄).
      </p>
    </div>
  )
}
