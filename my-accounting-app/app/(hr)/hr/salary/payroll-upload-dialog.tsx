'use client'
// 급여대장 엑셀 올리기 (214 — 시안 docs/mockups/급여대장_DC납입_시안.html ②). 파일은 브라우저에서 읽고(lib/payroll-sheet.ts),
// 지금 대장과 비교해 새로 넣음 · 같음(건너뜀) · 다름(바꾸기 체크해야 반영) · 못 넣음으로 나눠 보여 준 뒤 고른 줄만 보낸다.
import { useMemo, useState } from 'react'
import { Modal } from '@/components/ui/modal'
import { Badge, Button, Chip, KpiCard, KpiGrid, fieldBox, tbl } from '@/components/ui/kit'
import { PAYROLL_ITEMS, payrollWage, won } from '@/lib/dc-pension'
import { detectPayrollLayout, parsePayrollRows, type ParsedLine, type PayrollEmpLite, type SheetCell } from '@/lib/payroll-sheet'
import type { PayrollLine } from './payroll-tab'

type Kind = 'new' | 'same' | 'diff' | 'bad'
interface Planned extends ParsedLine { kind: Kind; current: number | null; key: string }
const KEYS = [...PAYROLL_ITEMS.map(i => i.key), 'non_wage'] as const

export default function PayrollUploadDialog({ onClose, onDone }: { onClose: () => void; onDone: (msg: string) => void }) {
  const [file, setFile] = useState<string | null>(null)
  const [plan, setPlan] = useState<Planned[] | null>(null)
  const [replace, setReplace] = useState<Record<string, boolean>>({})
  const [show, setShow] = useState<Kind | 'all'>('all')
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  const read = async (f: File) => {
    setError(null); setPlan(null); setBusy(true)
    try {
      const XLSX = await import('xlsx')
      const wb = XLSX.read(await f.arrayBuffer(), { type: 'array', cellDates: true })
      let rows: SheetCell[][] | null = null, lay = null as ReturnType<typeof detectPayrollLayout> | null
      for (const name of wb.SheetNames) {
        const r = XLSX.utils.sheet_to_json<SheetCell[]>(wb.Sheets[name], { header: 1, defval: '', raw: true })
        const l = detectPayrollLayout(r)
        if (!('error' in l)) { rows = r; lay = l; break }
        lay = l
      }
      if (!rows || !lay || 'error' in lay) { setError(lay && 'error' in lay ? lay.error : '시트를 읽지 못했습니다.'); setBusy(false); return }
      const er = await fetch('/api/hr/salary?view=employees').then(r => r.json())
      const emps = (er.employees ?? []) as PayrollEmpLite[]
      const parsed = parsePayrollRows(rows, lay, emps)
      if (!parsed.length) { setError('올릴 줄이 없습니다.'); setBusy(false); return }
      const months = parsed.map(p => p.month).filter(Boolean).sort() as string[]
      const cur = new Map<string, Record<string, unknown>>()
      if (months.length) {
        // 지금 대장 — 36개월씩 나눠 읽는다
        let from = months[0]
        const last = months[months.length - 1]
        while (from <= last) {
          const [y, m] = from.split('-').map(Number)
          const end = new Date(Date.UTC(y, m - 1 + 35, 1)).toISOString().slice(0, 7)
          const to = end < last ? end : last
          const res = await fetch(`/api/hr/salary?view=payroll_range&from=${from}&to=${to}`)
          const json = await res.json().catch(() => ({}))
          if (!res.ok) { setError(json.error ?? '지금 대장을 읽지 못했습니다.'); setBusy(false); return }
          for (const l of json.lines as PayrollLine[]) if (l.row) cur.set(`${l.employee_id}|${l.month}`, l.row as Record<string, unknown>)
          const [ty, tm] = to.split('-').map(Number)
          from = new Date(Date.UTC(ty, tm, 1)).toISOString().slice(0, 7)
        }
      }
      const seen = new Set<string>()
      const out: Planned[] = parsed.map(p => {
        const key = `${p.employee_id}|${p.month}`
        if (p.error) return { ...p, kind: 'bad', current: null, key }
        if (seen.has(key)) return { ...p, kind: 'bad', current: null, key, error: '파일 안에 같은 직원 · 달 줄이 또 있음' }
        seen.add(key)
        const c = cur.get(key)
        if (!c) return { ...p, kind: 'new', current: null, key }
        const same = KEYS.every(k => Number(c[k] ?? 0) === Number(p.fields![k] ?? 0)) && (c.on_leave === true) === p.fields!.on_leave
        return { ...p, kind: same ? 'same' : 'diff', current: payrollWage(c), key }
      })
      setFile(f.name); setPlan(out); setReplace({})
    } catch {
      setError('엑셀을 읽지 못했습니다. 비밀번호가 걸린 파일이면 풀고 올려 주세요.')
    }
    setBusy(false)
  }

  const k = useMemo(() => {
    const p = plan ?? []
    const of = (kind: Kind) => p.filter(x => x.kind === kind)
    return { new: of('new'), same: of('same'), diff: of('diff'), bad: of('bad') }
  }, [plan])
  const sendable = (plan ?? []).filter(p => p.kind === 'new' || (p.kind === 'diff' && replace[p.key]))
  const save = async () => {
    if (!sendable.length) return
    setBusy(true)
    const items = sendable.map(p => ({ employee_id: p.employee_id, month: p.month, fields: p.fields, replace: p.kind === 'diff' }))
    let added = 0, replaced = 0, errs: string[] = []
    for (let i = 0; i < items.length; i += 500) {
      const res = await fetch('/api/hr/salary', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action: 'save_payroll_bulk', source: 'upload', items: items.slice(i, i + 500) }) })
      const json = await res.json().catch(() => ({}))
      if (!res.ok) { setError(json.error ?? '저장 실패'); setBusy(false); return }
      added += json.added ?? 0; replaced += json.replaced ?? 0; errs = errs.concat(json.errors ?? [])
    }
    setBusy(false)
    onDone(`엑셀 ${file}: 새로 ${added}줄 · 바꿈 ${replaced}줄 저장${errs.length ? ` · 못 넣음 ${errs.length}줄 (${errs.slice(0, 3).join(' / ')})` : ''}`)
  }

  const rows = (plan ?? []).filter(p => show === 'all' || p.kind === show)
  const range = (list: Planned[]) => { const ms = list.map(x => x.month).filter(Boolean).sort() as string[]; return ms.length ? `${ms[0]} ~ ${ms[ms.length - 1]}` : '' }
  return (
    <Modal title="급여대장 엑셀 올리기" size="xl" onClose={onClose}
      desc={<>직원 1줄 × 달 1줄 양식입니다(보내 주신 &apos;월별급여&apos; 시트 모양 그대로 읽음). 직원은 관리 키 → 사번(로그인 아이디) → 이름 순으로 찾습니다.
        이미 있는 달과 금액이 다르면 &apos;바꾸기&apos;를 체크한 줄만 바뀝니다(바꾼 기록은 이력으로 남음).</>}
      footer={<><Button onClick={onClose}>취소</Button><Button variant="primary" onClick={save} disabled={busy || !sendable.length}>{busy ? '처리 중...' : `${sendable.length}줄 저장`}</Button></>}>
      <input type="file" accept=".xlsx,.xls,.csv" onChange={e => { const f = e.target.files?.[0]; if (f) read(f) }} className={fieldBox({ size: 'sm' })} />
      {error && <div className="mt-2 px-3 py-2 bg-red-50 text-red-700 text-sm rounded-lg">{error}</div>}
      {busy && !plan && <p className="mt-2 text-sm text-slate-600">읽는 중...</p>}
      {plan && <>
        <KpiGrid cols={4}>
          <KpiCard label="새로 넣음" value={`${k.new.length}줄`} tone="green" sub={range(k.new)} active={show === 'new'} onClick={() => setShow(s => s === 'new' ? 'all' : 'new')} />
          <KpiCard label="같음 · 건너뜀" value={`${k.same.length}줄`} sub="이미 같은 금액" active={show === 'same'} onClick={() => setShow(s => s === 'same' ? 'all' : 'same')} />
          <KpiCard label="기존과 다름" value={`${k.diff.length}줄`} tone="amber" sub="바꾸기 체크해야 반영" active={show === 'diff'} onClick={() => setShow(s => s === 'diff' ? 'all' : 'diff')} />
          <KpiCard label="못 넣음" value={`${k.bad.length}줄`} tone="red" sub="직원 못 찾음 · 입사 전 달 등" active={show === 'bad'} onClick={() => setShow(s => s === 'bad' ? 'all' : 'bad')} />
        </KpiGrid>
        {k.diff.length > 0 && <div className="flex items-center gap-2 mb-2 text-sm">
          <Chip on={k.diff.every(p => replace[p.key])} onClick={() => { const all = k.diff.every(p => replace[p.key]); setReplace(Object.fromEntries(k.diff.map(p => [p.key, !all]))) }}>다른 줄 모두 바꾸기</Chip>
        </div>}
        <div className="max-h-[50vh] overflow-auto border border-slate-200 rounded-lg">
          <table className={tbl.table}>
            <thead><tr><th className={tbl.th}>줄</th><th className={tbl.th}>직원</th><th className={tbl.th}>달</th><th className={tbl.thNum}>임금총액(파일)</th><th className={tbl.thNum}>지금 대장</th><th className={tbl.th}>판정</th><th className={tbl.th}>바꾸기</th></tr></thead>
            <tbody>{rows.slice(0, 500).map(p => (
              <tr key={`${p.line}`} className={tbl.tr}>
                <td className={tbl.td}>{p.line}</td>
                <td className={tbl.td}>{p.name}{p.login && <span className={tbl.sub}>{p.login}</span>}</td>
                <td className={tbl.td}>{p.month ?? '-'}</td>
                <td className={tbl.tdNum}>{won(p.wage)}{p.fields?.on_leave && <span className={tbl.sub}>휴직</span>}</td>
                <td className={tbl.tdNum}>{p.current == null ? '-' : won(p.current)}</td>
                <td className={tbl.td}>{p.kind === 'new' ? <Badge tone="green">새로</Badge> : p.kind === 'same' ? <Badge tone="gray">같음</Badge>
                  : p.kind === 'diff' ? <Badge tone="amber">다름 {p.current != null ? `${p.wage - p.current > 0 ? '+' : ''}${won(p.wage - p.current)}` : ''}</Badge>
                  : <Badge tone="red">{p.error}</Badge>}</td>
                <td className={tbl.td}>{p.kind === 'diff' && <input type="checkbox" checked={replace[p.key] === true} onChange={e => setReplace(r => ({ ...r, [p.key]: e.target.checked }))} />}</td>
              </tr>
            ))}</tbody>
          </table>
          {rows.length > 500 && <p className="p-2 text-xs text-slate-600">앞 500줄만 보입니다(저장은 전부).</p>}
        </div>
      </>}
    </Modal>
  )
}
