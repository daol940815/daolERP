'use client'
// 급여 표 올리기 창 (212) — 회사 급여 표(직원 1줄 × 연도별 월급)를 브라우저에서 읽어 칸을 맞추고, 바뀌는 것만 미리 보여 준 뒤 올린다.
// 규칙은 lib/pay-table-upload.ts. 파일은 서버로 보내지 않고 고른 줄(직원 · 날짜 · 금액)만 보낸다.
import { useMemo, useState } from 'react'
import { Modal } from '@/components/ui/modal'
import { Badge, Button, KpiCard, KpiGrid, fieldBox, tbl } from '@/components/ui/kit'
import { confirmDialog } from '@/components/ui/confirm-dialog'
import { won } from '@/lib/dc-pension'
import { defaultPick, detectLayout, fillMerges, planRows, type Cell, type Merge, type SheetLayout } from '@/lib/pay-table-upload'
import type { Emp } from './history-tab'

interface Book { file: string; sheets: { name: string; rows: Cell[][]; layout: SheetLayout | null }[] }

export default function UploadDialog({ emps, onClose, onDone }: { emps: Emp[]; onClose: () => void; onDone: (msg: string) => void }) {
  const [book, setBook] = useState<Book | null>(null)
  const [sheet, setSheet] = useState('')
  const [pick, setPick] = useState<Record<number, number | null>>({})
  const [month, setMonth] = useState<Record<number, number>>({})
  const [manual, setManual] = useState<Record<number, string | null>>({})   // 줄 → 직접 고른 직원('' = 건너뛰기)
  const [replace, setReplace] = useState<Record<string, boolean>>({})       // `${line}:${year}` → 바꾸기
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  const cur = book?.sheets.find(s => s.name === sheet) ?? null
  const lay = cur?.layout ?? null

  const choose = (b: Book, name: string) => {
    setSheet(name)
    const l = b.sheets.find(s => s.name === name)?.layout
    if (!l) return
    const p: Record<number, number | null> = {}, m: Record<number, number> = {}
    for (const y of l.years) { p[y] = defaultPick(l.payCols[y]); m[y] = 1 }
    setPick(p); setMonth(m); setManual({}); setReplace({})
  }
  const read = async (file: File) => {
    setError(null)
    try {
      const XLSX = await import('xlsx')
      const wb = XLSX.read(await file.arrayBuffer(), { type: 'array', cellDates: true })
      const sheets = wb.SheetNames.map(name => {
        const ws = wb.Sheets[name]
        const rows = fillMerges(XLSX.utils.sheet_to_json<Cell[]>(ws, { header: 1, defval: '', raw: true }), (ws['!merges'] ?? []) as Merge[])
        const l = detectLayout(rows)
        return { name, rows, layout: 'error' in l ? null : l }
      })
      const ok = sheets.filter(s => s.layout)
      if (!ok.length) { setError("연도별 '월급' 칸이 있는 시트를 찾지 못했습니다. 머리줄에 '이름 · 입사일 · 월급', 그 위 줄에 '2024년' 같은 연도가 있어야 합니다."); return }
      const b = { file: file.name, sheets }
      setBook(b)
      choose(b, ok[0].name)
    } catch {
      setError('엑셀을 읽지 못했습니다. 비밀번호가 걸린 파일이면 풀고 올려 주세요.')
    }
  }

  const employees = useMemo(() => emps.map(e => ({ id: e.id, name: e.name, hire_date: e.hire_date })), [emps])
  const existing = useMemo(() => Object.fromEntries(emps.map(e => [e.id, e.terms.map(t => ({ id: t.id, effective_from: t.effective_from, monthly_pay: t.monthly_pay }))])), [emps])
  const plan = useMemo(() => (cur && lay ? planRows(cur.rows, lay, { pick, month }, employees, existing, manual) : []), [cur, lay, pick, month, employees, existing, manual])

  const k = useMemo(() => {
    let add = 0, same = 0, before = 0, conflict = 0, memo = 0
    for (const r of plan) for (const t of r.terms) {
      if (!r.employee_id) continue
      if (t.kind === 'add') add++
      else if (t.kind === 'same' || t.kind === 'nochange') same++
      else if (t.kind === 'before') before++
      else conflict++
      if (t.memo && (t.kind === 'add' || t.kind === 'conflict')) memo++
    }
    return { add, same, before, conflict, memo, nomatch: plan.filter(r => !r.employee_id && manual[r.line - 1] !== '').length }
  }, [plan, manual])

  const items = plan.filter(r => r.employee_id).flatMap(r => r.terms
    .filter(t => t.kind === 'add' || (t.kind === 'conflict' && replace[`${r.line}:${t.year}`]))
    .map(t => ({ employee_id: r.employee_id, effective_from: t.effective_from, monthly_pay: t.monthly_pay, base_pay: t.base_pay, nontax_pay: t.nontax_pay, other_pay: t.other_pay, memo: t.memo, replace_id: t.kind === 'conflict' ? t.replace_id : undefined })))
  const nReplace = items.filter(i => i.replace_id).length

  const submit = async () => {
    if (!items.length) return
    if (!(await confirmDialog(`${items.length - nReplace}건 추가${nReplace ? ` · ${nReplace}건 바꾸기` : ''}를 올릴까요?${k.nomatch ? `\n직원을 못 찾은 ${k.nomatch}줄은 건너뜁니다.` : ''}`))) return
    setBusy(true)
    const res = await fetch('/api/hr/salary', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action: 'upload', items }) })
    const json = await res.json().catch(() => ({}))
    setBusy(false)
    if (!res.ok) { setError(json.error ?? '실패'); return }
    onDone(`급여 표 올림 — 추가 ${json.added}건 · 바꿈 ${json.replaced}건 · 건너뜀 ${json.skipped}건${json.errors?.length ? ` · 실패 ${json.errors.length}건(${json.errors[0]})` : ''}`)
  }

  const kindBadge = (kind: string) => kind === 'add' ? <Badge tone="green">추가</Badge> : kind === 'same' ? <Badge tone="gray">이미 있음</Badge> : kind === 'nochange' ? <Badge tone="gray">변경 없음</Badge> : kind === 'before' ? <Badge tone="gray">입사 전</Badge> : <Badge tone="amber">금액 다름</Badge>

  return (
    <Modal size="xl" onClose={busy ? undefined : onClose} title="급여 표 올리기"
      desc="[양식 내려받기]로 받은 ERP 급여 표, 또는 같은 모양(직원 1줄 × 연도별 월급)의 표를 고르세요. 머리줄을 읽어 연도별 월급 칸을 찾고, 관리 키(ERP 양식) 또는 이름 · 입사일로 직원을 맞춥니다. 파일은 서버로 보내지 않습니다."
      footer={<>
        <Button onClick={onClose} disabled={busy}>취소</Button>
        <Button variant="primary" onClick={submit} disabled={busy || !items.length}>{items.length ? `${items.length - nReplace}건 추가${nReplace ? ` · ${nReplace}건 바꾸기` : ''}` : '올릴 것 없음'}</Button>
      </>}>
      {error && <div className="mb-3 px-3 py-2 bg-red-50 text-red-700 text-sm rounded-lg">{error}</div>}
      <div className="flex items-center gap-2 flex-wrap">
        <input type="file" accept=".xlsx,.xls" onChange={ev => { const f = ev.target.files?.[0]; if (f) read(f); ev.target.value = '' }} className="text-sm" />
        {book && (
          <select value={sheet} onChange={ev => choose(book, ev.target.value)} className={fieldBox({ kind: 'pick', noWidth: true, size: 'sm' })}>
            {book.sheets.filter(s => s.layout).map(s => <option key={s.name} value={s.name}>{s.name}</option>)}
          </select>
        )}
      </div>

      {lay && (
        <>
          <div className="mt-3 border border-slate-200 rounded-lg p-3">
            <div className="text-sm font-bold text-slate-900 mb-1">칸 맞추기 <span className="text-xs font-normal text-slate-600">합계 · 평균 · 최저시급 줄은 자동 제외</span></div>
            <table className={tbl.table}>
              <thead><tr><th className={tbl.th}>연도</th><th className={tbl.th}>월급 칸</th><th className={tbl.th}>메모 칸</th><th className={tbl.th}>구성 칸</th><th className={tbl.th}>적용 시작</th></tr></thead>
              <tbody>
                {lay.years.map(y => (
                  <tr key={y} className="border-b border-slate-200">
                    <td className={tbl.td}>{y}</td>
                    <td className={tbl.td}>
                      <select value={pick[y] ?? ''} onChange={ev => setPick(p => ({ ...p, [y]: ev.target.value === '' ? null : Number(ev.target.value) }))} className={fieldBox({ kind: 'pick', noWidth: true, size: 'sm' })}>
                        {lay.payCols[y].map(c => <option key={c.col} value={c.col}>{c.letter}열 월급 ({c.label})</option>)}
                        <option value="">이 해는 올리지 않음</option>
                      </select>
                    </td>
                    <td className={tbl.td}>{lay.memoCols[y] ? `${lay.memoCols[y].letter}열 기타` : '-'}</td>
                    <td className={tbl.td}>{lay.comp?.year === y ? '기본급 · 비과세 · 성과급' : '-'}</td>
                    <td className={tbl.td}>
                      <select value={month[y] ?? 1} onChange={ev => setMonth(m => ({ ...m, [y]: Number(ev.target.value) }))} className={fieldBox({ kind: 'pick', noWidth: true, size: 'sm' })}>
                        {Array.from({ length: 12 }, (_, i) => i + 1).map(n => <option key={n} value={n}>{y}-{String(n).padStart(2, '0')}-01부터</option>)}
                      </select>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
            <p className="text-xs text-slate-600 mt-1">같은 해 월급 칸이 여럿이면(2023) 실제 지급한 칸을 고르세요 — 기본은 &ldquo;직원 급여&rdquo; 칸. 입사한 해는 입사일부터 적용됩니다.</p>
          </div>

          <KpiGrid cols={5}>
            <KpiCard label="새로 추가" value={k.add} tone="green" />
            <KpiCard label="이미 있음 · 변경 없음" value={k.same} sub="건너뜀" />
            <KpiCard label="입사 전 연도 (건너뜀)" value={k.before} tone="gray" />
            <KpiCard label="금액 다름" value={k.conflict} tone="amber" sub="바꾸기를 골라야 바뀜" />
            <KpiCard label="직원 못 찾음" value={k.nomatch} tone="red" sub="직원 고르기 · 건너뛰기" />
          </KpiGrid>
          {k.memo > 0 && <p className="text-xs text-amber-800 bg-amber-50 border border-amber-200 rounded-lg px-3 py-2 mb-2">메모가 있는 칸 {k.memo}개 — 해 중간 변경(예: &ldquo;2025-08-01 …원&rdquo;)이면 올린 뒤 급여 이력에서 그 날짜로 한 줄 더 등록하세요. 메모는 급여 줄에 함께 저장됩니다.</p>}

          <div className="overflow-x-auto border border-slate-300 rounded-lg">
            <table className={tbl.table}>
              <thead><tr>
                <th className={tbl.th}>줄</th><th className={tbl.th}>표 이름 · 입사일</th><th className={tbl.th}>ERP 직원</th>
                {lay.years.map(y => <th key={y} className={tbl.thNum}>{y}</th>)}
              </tr></thead>
              <tbody>
                {plan.map(r => {
                  const skip = manual[r.line - 1] === ''
                  return (
                    <tr key={r.line} className={`border-b border-slate-200 ${!r.employee_id && !skip ? 'bg-red-50/60' : ''}`}>
                      <td className={tbl.td}>{r.line}</td>
                      <td className={tbl.td}><b>{r.sheetName}</b><span className={tbl.sub}>{r.sheetHire ?? '입사일 없음'}</span></td>
                      <td className={tbl.td}>
                        <select value={r.line - 1 in manual ? (manual[r.line - 1] ?? '') : (r.employee_id ?? '')}
                          onChange={ev => setManual(m => ({ ...m, [r.line - 1]: ev.target.value }))} className={fieldBox({ kind: 'pick', noWidth: true, size: 'sm' })}>
                          <option value="">{r.employee_id || r.line - 1 in manual ? '건너뛰기' : '직원 고르기'}</option>
                          {emps.map(e => <option key={e.id} value={e.id}>{e.name}{e.hire_date ? ` (${e.hire_date})` : ''}{!e.is_active ? ' 퇴사' : ''}</option>)}
                        </select>
                        {r.matchNote && <span className="block text-xs text-amber-800">{r.matchNote}</span>}
                      </td>
                      {lay.years.map(y => {
                        const t = r.terms.find(x => x.year === y)
                        if (!t) return <td key={y} className={tbl.tdNum}>-</td>
                        const rk = `${r.line}:${y}`
                        return (
                          <td key={y} className={tbl.tdNum}>
                            <div className={t.kind === 'before' || t.kind === 'same' || t.kind === 'nochange' ? 'text-slate-500' : ''}>{won(t.monthly_pay)}</div>
                            {r.employee_id && <div>{kindBadge(t.kind)}</div>}
                            {t.effective_from.slice(5) !== '01-01' && t.kind !== 'before' && <div className="text-xs text-slate-600">{t.effective_from.slice(5).replace('-', '/')}부터</div>}
                            {t.kind === 'conflict' && (
                              <label className="text-xs flex items-center justify-end gap-1">
                                <input type="checkbox" checked={!!replace[rk]} onChange={ev => setReplace(x => ({ ...x, [rk]: ev.target.checked }))} />
                                기존 {won(t.old_pay)} → 바꾸기
                              </label>
                            )}
                            {t.memo && (t.kind === 'add' || t.kind === 'conflict') && <div className="text-xs text-amber-800 max-w-[10rem] ml-auto truncate" title={t.memo}>메모: {t.memo}</div>}
                          </td>
                        )
                      })}
                    </tr>
                  )
                })}
                {!plan.length && <tr><td colSpan={3 + lay.years.length} className={tbl.empty}>직원 줄을 찾지 못했습니다.</td></tr>}
              </tbody>
            </table>
          </div>
        </>
      )}
    </Modal>
  )
}
