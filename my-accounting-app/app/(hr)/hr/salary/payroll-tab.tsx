'use client'
// 급여 · 퇴직연금 › 급여대장 (214, 2026-12-22 — 시안 docs/mockups/급여대장_DC납입_시안.html ①)
// 달을 고르면 그 달 재직자 × 임금 9항목 + 비임금 · 휴직 · 지급일. 칸을 벗어나면 저장(고친 기록은 이력으로).
// 대장이 없는 달은 DC 부담금 계산에서 월급 이력으로 추정한다. '월급 이력과 다름'은 확인용 표시(연장근로 · 입사 달 실지급 등).
import { useCallback, useEffect, useMemo, useState } from 'react'
import { Badge, Button, Chip, FilterRow, KpiCard, KpiGrid, TableCard, fieldBox, tbl } from '@/components/ui/kit'
import { CellBand, CellCalc, CellHead, CellInput, cellTableCls } from '@/components/ui/cell-grid'
import { useAskDialog } from '@/components/ui/ask-dialog'
import { confirmDialog } from '@/components/ui/confirm-dialog'
import { Modal } from '@/components/ui/modal'
import { PAYROLL_ITEMS, payrollWage, won, type PayrollItemKey } from '@/lib/dc-pension'
import { TEMPLATE_HEADER, templateRow } from '@/lib/payroll-sheet'
import PayrollUploadDialog from './payroll-upload-dialog'

type FieldKey = PayrollItemKey | 'non_wage'
export interface PayrollRowView {
  id: string; employee_id: string; pay_month: string; non_wage: number; on_leave: boolean; paid_on: string | null; memo: string | null; source: string; updated_at: string
  [k: string]: unknown
}
export interface PayrollLine {
  employee_id: string; name: string; team: string | null; position: string | null; hire_date: string | null; resign_date: string | null; login_id: string | null
  month: string; row: PayrollRowView | null; wage: number | null; estimate: number | null
  term: { monthly_pay: number; base_pay: number | null; nontax_pay: number | null; other_pay: number | null } | null
}
type Filter = 'all' | 'done' | 'diff' | 'none'
const KEYS: FieldKey[] = [...PAYROLL_ITEMS.map(i => i.key), 'non_wage']
const digits = (s: string) => s.replace(/[^\d]/g, '')
const kstNow = () => new Date(Date.now() + 9 * 3600_000).toISOString().slice(0, 7)
const shiftYm = (ym: string, n: number) => { const [y, m] = ym.split('-').map(Number); const d = new Date(Date.UTC(y, m - 1 + n, 1)); return d.toISOString().slice(0, 7) }

/** 월급 이력 → 빈 칸 채우기 값: 기본급 = 구성 기본급(없으면 월급 − 비과세 − 그 밖), 식대 = 비과세, 기타임금 = 그 밖 */
export function fillFromTerm(l: PayrollLine): Record<FieldKey, number> | null {
  if (!l.term || l.estimate == null) return null
  const t = l.term
  const full = t.monthly_pay
  const ratio = full > 0 ? l.estimate / full : 1   // 입사 · 퇴사 달 일할
  const nontax = t.nontax_pay ?? 0, other = t.other_pay ?? 0
  const base = t.base_pay ?? Math.max(0, full - nontax - other)
  const r = (v: number) => Math.round(v * ratio)
  const out = Object.fromEntries(KEYS.map(k => [k, 0])) as Record<FieldKey, number>
  out.base_pay = r(base); out.meal_pay = r(nontax); out.other_wage = r(other)
  const diff = l.estimate - (out.base_pay + out.meal_pay + out.other_wage)   // 반올림 차이는 기본급에
  out.base_pay += diff
  return out
}

export default function PayrollTab({ canEdit }: { canEdit: boolean }) {
  const askDlg = useAskDialog()
  const [month, setMonth] = useState(() => shiftYm(kstNow(), -1))
  const [lines, setLines] = useState<PayrollLine[] | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [flash, setFlash] = useState<string | null>(null)
  const [missing214, setMissing214] = useState(false)
  const [filter, setFilter] = useState<Filter>('all')
  const [draft, setDraft] = useState<Record<string, string>>({})   // `${emp}:${key}` → 입력 중
  const [upload, setUpload] = useState(false)
  const [tpl, setTpl] = useState(false)
  const [logsFor, setLogsFor] = useState<PayrollLine | null>(null)

  const load = useCallback(async () => {
    setLines(null)
    const res = await fetch(`/api/hr/salary?view=payroll&month=${month}`)
    const json = await res.json().catch(() => ({}))
    if (!res.ok) { setError(json.error ?? '조회 실패'); setMissing214(json.missing214 === true); setLines([]); return }
    setError(null); setMissing214(false); setLines(json.lines); setDraft({})
  }, [month])
  useEffect(() => { load() }, [load])

  const all = useMemo(() => lines ?? [], [lines])
  const stateOf = (l: PayrollLine): Filter => !l.row ? 'none' : l.estimate != null && l.wage !== l.estimate ? 'diff' : 'done'
  const k = useMemo(() => ({
    total: all.length,
    done: all.filter(l => l.row).length,
    diff: all.filter(l => stateOf(l) === 'diff').length,
    none: all.filter(l => !l.row).length,
    wage: all.reduce((s, l) => s + (l.wage ?? 0), 0),
  }), [all])
  const shown = all.filter(l => filter === 'all' || stateOf(l) === filter)

  const post = async (body: Record<string, unknown>) => {
    const res = await fetch('/api/hr/salary', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
    const json = await res.json().catch(() => ({}))
    if (!res.ok) { setError(json.error ?? '저장 실패'); return null }
    setError(null); return json
  }
  const saveFields = async (l: PayrollLine, fields: Record<string, unknown>) => {
    if (await post({ action: 'save_payroll', employee_id: l.employee_id, month, fields })) load()
  }
  const valueOf = (l: PayrollLine, key: FieldKey) => (l.row ? Number(l.row[key] ?? 0) : null)
  const onBlur = (l: PayrollLine, key: FieldKey) => {
    const dk = `${l.employee_id}:${key}`
    if (!(dk in draft)) return
    const v = Number(digits(draft[dk]) || 0)
    if (l.row && valueOf(l, key) === v) { setDraft(d => { const n = { ...d }; delete n[dk]; return n }); return }
    if (!l.row && v === 0) { setDraft(d => { const n = { ...d }; delete n[dk]; return n }); return }
    saveFields(l, { [key]: v })
  }
  const cell = (l: PayrollLine, key: FieldKey) => {
    const dk = `${l.employee_id}:${key}`
    const cur = valueOf(l, key)
    const v = dk in draft ? draft[dk] : cur == null ? '' : cur ? cur.toLocaleString('ko-KR') : ''
    if (!canEdit) return <CellCalc group={key === 'non_wage' ? 'buy' : 'sale'}>{cur ? won(cur) : '-'}</CellCalc>
    return <CellInput group={key === 'non_wage' ? 'buy' : 'sale'} num value={v} inputMode="numeric" placeholder={l.row ? '0' : ''}
      onChange={ev => setDraft(d => ({ ...d, [dk]: digits(ev.target.value) ? Number(digits(ev.target.value)).toLocaleString('ko-KR') : '' }))}
      onBlur={() => onBlur(l, key)} onKeyDown={ev => { if (ev.key === 'Enter') (ev.target as HTMLInputElement).blur() }} />
  }

  // 빈 칸 채우기 — 대장이 없는 직원만. 저장 전 확인
  const fillEmpty = async (mode: 'term' | 'prev') => {
    const targets = all.filter(l => !l.row)
    if (!targets.length) { setFlash('빈 줄이 없습니다.'); return }
    let items: { employee_id: string; month: string; fields: Record<string, unknown> }[] = []
    if (mode === 'term') {
      items = targets.map(l => ({ l, f: fillFromTerm(l) })).filter(x => x.f).map(x => ({ employee_id: x.l.employee_id, month, fields: { ...x.f! } }))
    } else {
      const prev = shiftYm(month, -1)
      const res = await fetch(`/api/hr/salary?view=payroll&month=${prev}`)
      const json = await res.json().catch(() => ({}))
      if (!res.ok) { setError(json.error ?? '지난달 조회 실패'); return }
      const prevRows = new Map((json.lines as PayrollLine[]).filter(x => x.row).map(x => [x.employee_id, x.row!]))
      items = targets.filter(l => prevRows.has(l.employee_id)).map(l => {
        const r = prevRows.get(l.employee_id)!
        return { employee_id: l.employee_id, month, fields: Object.fromEntries(KEYS.map(key => [key, Number(r[key] ?? 0)])) }
      })
    }
    if (!items.length) { setFlash(mode === 'term' ? '월급 이력이 있는 빈 줄이 없습니다.' : `지난달(${shiftYm(month, -1)}) 대장이 있는 빈 줄이 없습니다.`); return }
    const label = mode === 'term' ? '월급 이력(입사 · 퇴사 달은 일할)' : `지난달(${shiftYm(month, -1)}) 대장`
    if (!(await confirmDialog(`${month} 빈 줄 ${items.length}명을 ${label}으로 채웁니다.\n연장근로 · 상여처럼 이번 달만 다른 지급은 채운 뒤 칸에서 고치세요.`, { confirmLabel: '채우기' }))) return
    const r = await post({ action: 'save_payroll_bulk', source: 'fill', items })
    if (r) { setFlash(`${r.added}명 채웠습니다.${r.errorCount ? ` (${r.errorCount}줄 못 넣음 — ${r.errors.join(' / ')})` : ''}`); load() }
  }

  const cancelRow = async (l: PayrollLine) => {
    if (!l.row) return
    const note = await askDlg.ask({ title: '급여대장 줄 지우기', desc: `${l.name} · ${month} · 임금총액 ${won(l.wage ?? 0)}원\n지운 줄은 사유와 함께 이력으로 남고, DC 계산은 월급 이력 추정으로 돌아갑니다.`, label: '사유', required: true, multiline: true, danger: true, confirmLabel: '지우기' })
    if (note === null) return
    if (await post({ action: 'cancel_payroll', id: l.row.id, note: note.trim() })) { setFlash('지웠습니다.'); load() }
  }

  const months = [0, -1, -2, -3].map(n => shiftYm(kstNow(), n))
  const badge = (l: PayrollLine) => !l.row ? <Badge tone="red">미입력</Badge>
    : stateOf(l) === 'diff' ? <Badge tone="amber">월급 이력 {(l.wage! - l.estimate!) > 0 ? '+' : ''}{won(l.wage! - l.estimate!)}</Badge>
    : <Badge tone="green">입력</Badge>

  return (
    <div>
      {askDlg.node}
      {error && <div className="mb-3 px-4 py-2.5 bg-red-50 text-red-700 text-sm rounded-lg">{error}</div>}
      {flash && <div className="mb-3 px-4 py-2.5 bg-emerald-50 text-emerald-800 text-sm rounded-lg" onClick={() => setFlash(null)}>{flash}</div>}
      <FilterRow>
        <span className="text-sm font-bold text-slate-700">지급 월</span>
        {months.map(m => <Chip key={m} on={month === m} onClick={() => setMonth(m)}>{m}</Chip>)}
        <input type="month" value={month} onChange={e => e.target.value && setMonth(e.target.value)} className={fieldBox({ size: 'sm', noWidth: true, extra: 'w-36' })} />
        <span className="flex-1" />
        {canEdit && !missing214 && <>
          <Button size="sm" onClick={() => fillEmpty('term')}>월급 이력으로 빈 칸 채우기</Button>
          <Button size="sm" onClick={() => fillEmpty('prev')}>지난달 복사</Button>
        </>}
        <Button size="sm" onClick={() => setTpl(true)} disabled={missing214}>엑셀 양식 내려받기</Button>
        {canEdit && <Button size="sm" variant="primary" onClick={() => setUpload(true)} disabled={missing214}>엑셀 올리기</Button>}
      </FilterRow>

      <KpiGrid cols={4}>
        <KpiCard label="입력 완료" value={`${k.done} / ${k.total}명`} tone="green" sub={`${month} 재직자 기준`} active={filter === 'done'} onClick={() => setFilter(f => f === 'done' ? 'all' : 'done')} />
        <KpiCard label="임금총액 합계" value={won(k.wage)} sub="비임금 제외 · 입력된 줄" active={filter === 'all'} onClick={() => setFilter('all')} />
        <KpiCard label="월급 이력과 다름" value={`${k.diff}명`} tone="amber" sub="연장근로 · 입사 달 등 — 확인용" active={filter === 'diff'} onClick={() => setFilter(f => f === 'diff' ? 'all' : 'diff')} />
        <KpiCard label="미입력" value={`${k.none}명`} tone="red" sub="DC 계산에서는 월급 이력으로 추정" active={filter === 'none'} onClick={() => setFilter(f => f === 'none' ? 'all' : 'none')} />
      </KpiGrid>

      <TableCard>
        {!lines ? <div className={tbl.empty}>불러오는 중...</div> : missing214 ? <div className={tbl.empty}>{error}</div> : (
          <table className={`${cellTableCls} text-xs min-w-[1400px]`}>
            <thead>
              <tr>
                <CellBand group="item" colSpan={2}>직원</CellBand>
                <CellBand group="sale" colSpan={9}>임금 (임금총액에 들어감)</CellBand>
                <CellBand group="buy">비임금</CellBand>
                <CellBand group="item" colSpan={2}>기타</CellBand>
                <CellBand group="result" colSpan={3}>결과</CellBand>
              </tr>
              <tr>
                <CellHead group="item" className="text-left w-36">직원</CellHead>
                <CellHead group="item" className="text-right w-24">월급 이력</CellHead>
                {PAYROLL_ITEMS.map(i => <CellHead key={i.key} group="sale" className="w-24">{i.label.replace('근로수당', '')}</CellHead>)}
                <CellHead group="buy" className="w-20" title="실비변상 · 경조사비 · 순수 복리후생 — 참고, 임금총액 제외">참고</CellHead>
                <CellHead group="item" className="w-12">휴직</CellHead>
                <CellHead group="item" className="w-32">지급일</CellHead>
                <CellHead group="result" className="w-28">임금총액</CellHead>
                <CellHead group="result" className="w-40">상태</CellHead>
                <CellHead group="result" className="w-24"> </CellHead>
              </tr>
            </thead>
            <tbody>
              {shown.map(l => (
                <tr key={l.employee_id}>
                  <td className="px-1 align-middle">
                    <span className="font-semibold text-slate-900 text-sm">{l.name}</span>
                    <span className="block text-xs text-slate-600">{[l.team, l.position].filter(Boolean).join(' · ')}
                      {l.hire_date && l.hire_date.slice(0, 7) === month && ` · ${l.hire_date.slice(5).replace('-', '/')} 입사`}
                      {l.resign_date && l.resign_date.slice(0, 7) <= month && ` · ${l.resign_date.slice(5).replace('-', '/')} 퇴사`}</span>
                  </td>
                  <td className="px-1 text-right tabular-nums text-slate-700 align-middle" title={l.estimate != null && l.term && l.estimate !== l.term.monthly_pay ? `그 달 재직일 일할 ${won(l.estimate)}` : undefined}>
                    {l.term ? won(l.term.monthly_pay) : <span className="text-slate-500">없음</span>}
                  </td>
                  {KEYS.map(key => <td key={key}>{cell(l, key)}</td>)}
                  <td className="text-center align-middle">
                    <input type="checkbox" disabled={!canEdit || !l.row} checked={l.row?.on_leave === true} title={l.row ? '휴직한 달 — 기록만 (부담금 계산식은 그대로)' : '먼저 금액을 넣으세요'}
                      onChange={e => saveFields(l, { on_leave: e.target.checked })} />
                  </td>
                  <td>{canEdit && l.row
                    ? <input type="date" defaultValue={l.row.paid_on ?? ''} onBlur={e => { if ((e.target.value || null) !== (l.row!.paid_on ?? null)) saveFields(l, { paid_on: e.target.value || null }) }}
                        className={fieldBox({ size: 'sm', noWidth: true, extra: 'w-32' })} />
                    : <span className="text-slate-600">{l.row?.paid_on?.slice(5) ?? ''}</span>}</td>
                  <td>{l.row ? <CellCalc group="result">{won(l.wage ?? 0)}</CellCalc> : <span className="block text-right text-slate-500 tabular-nums">{l.estimate != null ? `(추정 ${won(l.estimate)})` : '-'}</span>}</td>
                  <td className="align-middle">{badge(l)}{l.row?.source && l.row.source !== 'manual' && <span className="block text-xs text-slate-500">{l.row.source === 'upload' ? '엑셀로 넣음' : '채우기로 넣음'}</span>}</td>
                  <td className="align-middle whitespace-nowrap">
                    {l.row && <button className="text-xs text-blue-700 hover:underline mr-2" onClick={() => setLogsFor(l)}>이력</button>}
                    {l.row && canEdit && <button className="text-xs text-red-700 hover:underline" onClick={() => cancelRow(l)}>지우기</button>}
                  </td>
                </tr>
              ))}
              {!shown.length && <tr><td colSpan={17} className={tbl.empty}>{all.length ? '조건에 맞는 직원이 없습니다.' : `${month} 재직자가 없습니다(입사일 확인).`}</td></tr>}
            </tbody>
          </table>
        )}
      </TableCard>
      <p className="text-xs text-slate-600 mt-2 leading-relaxed">
        칸을 벗어나면 저장됩니다. 고친 값은 이전 값 · 고친 사람 · 시각이 이력으로 남습니다. 임금총액 = 임금 9칸 합 — 식대는 비과세여도 임금입니다.
        비임금(실비 · 경조사비 · 순수 복리후생)은 참고로만 적고 임금총액에 넣지 않습니다. 휴직 표시는 기록만 하고 부담금 계산식(÷ 12)은 바꾸지 않습니다(퇴직연금 규약 확인 전).
        퇴사 정산 연차수당을 다음 달에 줬으면 그 달 줄에 적으세요 — 퇴사 해 임금총액에 들어가고 자동 계산은 하지 않습니다.
      </p>

      {upload && <PayrollUploadDialog onClose={() => setUpload(false)} onDone={msg => { setUpload(false); setFlash(msg); load() }} />}
      {tpl && <TemplateDialog month={month} onClose={() => setTpl(false)} onError={setError} />}
      {logsFor?.row && <LogsDialog line={logsFor} month={month} onClose={() => setLogsFor(null)} />}
    </div>
  )
}

// 양식 내려받기 — 기간의 재직자 × 달 줄. 대장이 있는 달은 금액을 채워 주고, 없는 달은 빈 칸
function TemplateDialog({ month, onClose, onError }: { month: string; onClose: () => void; onError: (m: string) => void }) {
  const [from, setFrom] = useState(month)
  const [to, setTo] = useState(month)
  const [busy, setBusy] = useState(false)
  const download = async () => {
    if (to < from) { onError('끝 달이 시작 달보다 빠릅니다.'); return }
    setBusy(true)
    const res = await fetch(`/api/hr/salary?view=payroll_range&from=${from}&to=${to}`)
    const json = await res.json().catch(() => ({}))
    setBusy(false)
    if (!res.ok) { onError(json.error ?? '조회 실패'); return }
    const XLSX = await import('xlsx')
    const rows = (json.lines as PayrollLine[]).map(l => templateRow({
      employee_id: l.employee_id, login_id: l.login_id, name: l.name, month: l.month,
      values: l.row ? Object.fromEntries(KEYS.map(k => [k, Number(l.row![k] ?? 0)])) : null,
      on_leave: l.row?.on_leave, paid_on: l.row?.paid_on ?? null, memo: l.row?.memo ?? null,
    }))
    const ws = XLSX.utils.aoa_to_sheet([TEMPLATE_HEADER, ...rows])
    ws['!cols'] = TEMPLATE_HEADER.map((h, i) => (i === TEMPLATE_HEADER.length - 1 ? { hidden: true, wch: 38 } : { wch: Math.max(8, h.length * 2) }))
    const wb = XLSX.utils.book_new()
    XLSX.utils.book_append_sheet(wb, ws, '급여대장')
    XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([
      ['급여대장 양식 — 직원 1줄 × 달 1줄'],
      ['임금 9칸(기본급 ~ 기타임금)의 합이 임금총액입니다. 비임금(참고)은 실비 · 경조사비 · 순수 복리후생 — 임금총액에서 뺍니다.'],
      ['휴직여부는 Y/N. 지급일은 2026-11-28 처럼. 임금총액(자동) 칸은 올릴 때 무시하고 다시 더합니다.'],
      ['사번 = 로그인 아이디. 맨 끝 숨은 \'관리 키\' 칸은 지우지 마세요(직원을 정확히 찾는 데 씁니다). 줄을 새로 넣을 때는 사번 또는 성명만 있어도 됩니다.'],
      ['이미 있는 달과 금액이 다르면 올릴 때 바꿀지 하나씩 고릅니다.'],
    ]), '안내')
    XLSX.writeFile(wb, `급여대장_${from}${from === to ? '' : `_${to}`}.xlsx`)
    onClose()
  }
  return (
    <Modal title="급여대장 엑셀 양식 내려받기" desc="기간의 재직자 × 달 줄을 만듭니다. 대장이 있는 달은 금액이 채워지고, 없는 달은 빈 칸입니다." onClose={onClose}
      footer={<><Button onClick={onClose}>취소</Button><Button variant="primary" onClick={download} disabled={busy}>{busy ? '만드는 중...' : '내려받기'}</Button></>}>
      <div className="flex items-center gap-2 text-sm">
        <input type="month" value={from} onChange={e => setFrom(e.target.value)} className={fieldBox({ size: 'sm', noWidth: true, extra: 'w-36' })} />
        <span>~</span>
        <input type="month" value={to} onChange={e => setTo(e.target.value)} className={fieldBox({ size: 'sm', noWidth: true, extra: 'w-36' })} />
      </div>
      <p className="text-xs text-slate-600 mt-2">과거 몇 년치를 한 번에 넣으려면 기간을 넓게 잡으세요(최대 36개월).</p>
    </Modal>
  )
}

interface LogRow { id: string; action: string; before_state: Record<string, unknown> | null; after_state: Record<string, unknown> | null; note: string | null; source: string | null; changed_at: string; changer: { name: string } | { name: string }[] | null }
const LABEL: Record<string, string> = { ...Object.fromEntries(PAYROLL_ITEMS.map(i => [i.key, i.label])), non_wage: '비임금', on_leave: '휴직', paid_on: '지급일', memo: '비고' }
function LogsDialog({ line, month, onClose }: { line: PayrollLine; month: string; onClose: () => void }) {
  const [logs, setLogs] = useState<LogRow[] | null>(null)
  useEffect(() => {
    fetch(`/api/hr/salary?view=payroll_logs&id=${line.row!.id}`).then(r => r.json()).then(j => setLogs(j.logs ?? [])).catch(() => setLogs([]))
  }, [line])
  const fmt = (k: string, v: unknown) => (k === 'on_leave' ? (v ? '휴직' : '-') : typeof v === 'number' ? won(v) : String(v ?? '-'))
  return (
    <Modal title={`${line.name} · ${month} 급여대장 이력`} size="lg" onClose={onClose} footer={<Button onClick={onClose}>닫기</Button>}>
      {!logs ? <p className="text-sm text-slate-600">불러오는 중...</p> : !logs.length ? <p className="text-sm text-slate-600">이력이 없습니다.</p> : (
        <table className={tbl.table}>
          <thead><tr><th className={tbl.th}>시각</th><th className={tbl.th}>누가</th><th className={tbl.th}>무엇</th><th className={tbl.th}>바뀐 칸</th></tr></thead>
          <tbody>{logs.map(g => {
            const who = Array.isArray(g.changer) ? g.changer[0]?.name : g.changer?.name
            const keys = Object.keys(g.after_state ?? g.before_state ?? {})
            return (
              <tr key={g.id} className={tbl.tr}>
                <td className={tbl.td}>{g.changed_at.slice(0, 16).replace('T', ' ')}</td>
                <td className={tbl.td}>{who ?? '-'}</td>
                <td className={tbl.td}>{g.action === 'create' ? '만듦' : g.action === 'update' ? '고침' : '지움'}{g.source && g.source !== 'manual' ? ` (${g.source === 'upload' ? '엑셀' : '채우기'})` : ''}{g.note ? ` — ${g.note}` : ''}</td>
                <td className={tbl.td}>{g.action === 'update'
                  ? keys.filter(k => LABEL[k] && String(g.before_state?.[k] ?? '') !== String(g.after_state?.[k] ?? '')).map(k => `${LABEL[k]} ${fmt(k, g.before_state?.[k])} → ${fmt(k, g.after_state?.[k])}`).join(' · ') || '-'
                  : g.action === 'create' ? `임금총액 ${won(payrollWage(g.after_state ?? {}))}` : `임금총액 ${won(payrollWage(g.before_state ?? {}))}`}</td>
              </tr>
            )
          })}</tbody>
        </table>
      )}
    </Modal>
  )
}
