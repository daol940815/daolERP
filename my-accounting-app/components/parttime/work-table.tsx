'use client'
// 아르바이트 근무 기록 표 (211) — 출퇴근 원본 + 인정 시간 + 담당 직원 확인.
// 인사 · 총무 화면(/hr/parttime?tab=work)과 담당 직원 화면(/me/parttime)이 같이 쓴다. api 만 다르다.
// 출퇴근 시각(원본)은 여기서 고치지 않는다 — [시간 고치기]는 '인정 시간'만 바꾸고 사유를 남긴다.
import { useMemo, useState } from 'react'
import { Badge, Button, Field, Input, Textarea, tbl } from '@/components/ui/kit'
import { Modal } from '@/components/ui/modal'
import { confirmDialog } from '@/components/ui/confirm-dialog'
import { dateLabel, fmtDur, type PtTerm } from '@/lib/parttime'
import { kstTime } from '@/lib/attendance'
import type { WorkRow } from '@/lib/parttime-server'
import { StatusBadge, parseDur, postJson, workDaysLabel } from './common'

export interface WorkData { term: PtTerm & { employee: { name: string; login_id: string | null }; supervisor_name: string | null; season_name: string | null }; rows: WorkRow[]; canConfirm: boolean }

export default function WorkTable({ api, data, onChanged }: { api: string; data: WorkData; onChanged: () => void }) {
  const { term: t, rows, canConfirm } = data
  const [sel, setSel] = useState<Set<string>>(new Set())
  const [busy, setBusy] = useState(false)
  const [msg, setMsg] = useState<string | null>(null)
  const [edit, setEdit] = useState<WorkRow | null>(null)
  const [onlyTodo, setOnlyTodo] = useState(false)
  const flash = (m: string) => { setMsg(m); setTimeout(() => setMsg(null), 5000) }

  const confirmable = (r: WorkRow) => (r.status === 'pending' || r.status === 'pending_ot' || r.status === 'changed') && r.auto.ok
  const shown = useMemo(() => [...rows].reverse().filter(r => !onlyTodo || r.status !== 'confirmed'), [rows, onlyTodo])
  const totals = useMemo(() => rows.reduce((s, r) => {
    if (r.confirmed) { s.reg += r.confirmed.regular_min; s.ot += r.confirmed.overtime_min; s.night += r.confirmed.night_min; s.days += 1 }
    if (r.status !== 'confirmed' && r.status !== 'absent' && r.status !== 'future') s.todo += 1
    return s
  }, { reg: 0, ot: 0, night: 0, days: 0, todo: 0 }), [rows])

  const send = async (body: Record<string, unknown>, ok: string) => {
    setBusy(true)
    const r = await postJson<{ done?: number; skipped?: string[] }>(api, { term_id: t.id, ...body })
    setBusy(false)
    if (r.error) { flash(r.error); return false }
    const skipped = r.data?.skipped?.length ? ` (${r.data.skipped.length}일은 출퇴근이 비어 건너뜀 — 시간 고치기로 넣으세요)` : ''
    flash(ok + skipped); setSel(new Set()); onChanged(); return true
  }
  const confirmSelected = async () => {
    const items = rows.filter(r => sel.has(r.date) && confirmable(r)).map(r => ({ date: r.date, approve_overtime: false }))
    if (!items.length) { flash('확인할 날을 고르세요.'); return }
    const hasOt = rows.some(r => sel.has(r.date) && r.auto.overtime > 0)
    if (hasOt && !(await confirmDialog('고른 날 중 연장 시간이 있는 날은 연장을 빼고 확인합니다. 연장을 인정하려면 그 줄의 [연장 인정]을 누르세요. 계속할까요?'))) return
    await send({ action: 'confirm_days', items }, `${items.length}일을 확인했습니다.`)
  }

  return (
    <div>
      <div className="flex flex-wrap items-center gap-2 mb-2 text-sm text-slate-700">
        <span className="font-semibold text-slate-900">{t.employee.name}</span>
        <span>{t.employee.login_id ?? ''}</span>
        <span>· {t.start_date} ~ {t.end_date}</span>
        <span>· {workDaysLabel(t.work_days)} {t.work_start}~{t.work_end}</span>
        {t.break_start && t.break_end && <span>· 휴게 {t.break_start}~{t.break_end} 자동 차감</span>}
        <span>· 담당 {t.supervisor_name ?? '미지정'}</span>
        <div className="ml-auto flex items-center gap-1.5">
          <label className="flex items-center gap-1 text-sm"><input type="checkbox" checked={onlyTodo} onChange={e => setOnlyTodo(e.target.checked)} /> 확인 안 된 날만</label>
          {canConfirm && <Button variant="primary" size="sm" disabled={busy || sel.size === 0} onClick={confirmSelected}>고른 날 확인 ({sel.size})</Button>}
        </div>
      </div>
      {msg && <div className="mb-2 text-sm text-slate-900 bg-amber-50 border border-amber-300 rounded-lg px-3 py-1.5">{msg}</div>}
      <div className="overflow-x-auto border border-slate-300 rounded-xl bg-white">
        <table className={tbl.table}>
          <thead><tr>
            {canConfirm && <th className={tbl.th}>
              <input type="checkbox" aria-label="확인할 수 있는 날 모두"
                checked={rows.filter(confirmable).length > 0 && rows.filter(confirmable).every(r => sel.has(r.date))}
                onChange={e => setSel(e.target.checked ? new Set(rows.filter(confirmable).map(r => r.date)) : new Set())} />
            </th>}
            <th className={tbl.th}>날짜</th><th className={tbl.th}>출근(원본)</th><th className={tbl.th}>퇴근(원본)</th>
            <th className={tbl.thNum}>휴게</th><th className={tbl.thNum}>인정 시간</th><th className={tbl.thNum}>연장</th><th className={tbl.thNum}>야간</th>
            <th className={tbl.th}>확인</th><th className={tbl.th}></th>
          </tr></thead>
          <tbody>
            {shown.length === 0 && <tr><td colSpan={10} className={tbl.empty}>{onlyTodo ? '확인할 날이 없습니다.' : '아직 근무 기록이 없습니다.'}</td></tr>}
            {shown.map(r => {
              const c = r.confirmed
              const reg = c ? c.regular_min : r.auto.regular
              const ot = c ? c.overtime_min : r.auto.overtime
              const night = c ? c.night_min : r.auto.nightRegular + r.auto.nightOvertime
              const brk = c ? c.break_min : r.auto.breakMin
              const dim = !c && !r.auto.ok
              return (
                <tr key={r.date} className={tbl.tr}>
                  {canConfirm && <td className={tbl.td}>{confirmable(r) && (
                    <input type="checkbox" checked={sel.has(r.date)} aria-label={`${r.date} 고르기`}
                      onChange={e => setSel(s => { const n = new Set(s); if (e.target.checked) n.add(r.date); else n.delete(r.date); return n })} />)}</td>}
                  <td className={tbl.td}>{dateLabel(r.date)}{!r.contract && <span className={tbl.sub}>근무 요일 아님</span>}</td>
                  <td className={tbl.td}>{kstTime(r.check_in_at) ?? '-'}{r.edited && <span className={tbl.sub}>보정됨</span>}</td>
                  <td className={tbl.td}>{kstTime(r.check_out_at) ?? (r.check_in_at ? <span className="text-red-700">(미체크)</span> : '-')}</td>
                  <td className={tbl.tdNum}>{dim ? '-' : fmtDur(brk)}</td>
                  <td className={tbl.tdNum}>{dim ? '-' : fmtDur(reg)}</td>
                  <td className={tbl.tdNum}>{dim || !ot ? '-' : <span className={c && !c.overtime_approved ? 'text-slate-500' : 'font-bold'}>{fmtDur(ot)}</span>}</td>
                  <td className={tbl.tdNum}>{dim || !night ? '-' : fmtDur(night)}</td>
                  <td className={tbl.td}>
                    <StatusBadge row={r} />
                    {c?.adjusted && c.adjust_note && <span className={tbl.sub}>사유: {c.adjust_note}</span>}
                    {!c && r.auto.overtime > 0 && <span className={tbl.sub}>연장 {fmtDur(r.auto.overtime)} 은 인정해야 정산에 들어감</span>}
                  </td>
                  <td className={`${tbl.td} whitespace-nowrap`}>
                    {canConfirm && (
                      <div className="flex gap-1 justify-end">
                        {confirmable(r) && r.auto.overtime > 0 && (
                          <Button size="sm" variant="primary" disabled={busy}
                            onClick={() => send({ action: 'confirm_days', items: [{ date: r.date, approve_overtime: true }] }, `${dateLabel(r.date)} 연장 포함 확인했습니다.`)}>연장 인정</Button>)}
                        {confirmable(r) && (
                          <Button size="sm" disabled={busy}
                            onClick={() => send({ action: 'confirm_days', items: [{ date: r.date, approve_overtime: false }] }, `${dateLabel(r.date)} 확인했습니다.`)}>
                            {r.auto.overtime > 0 ? '연장 빼고 확인' : '확인'}</Button>)}
                        {r.status !== 'future' && <Button size="sm" disabled={busy} onClick={() => setEdit(r)}>시간 고치기</Button>}
                        {c && <Button size="sm" variant="link" disabled={busy}
                          onClick={async () => { if (await confirmDialog(`${dateLabel(r.date)} 확인을 풉니다. 다시 확인해야 정산에 들어갑니다.`)) send({ action: 'unconfirm_day', date: r.date }, '확인을 풀었습니다.') }}>확인 풀기</Button>}
                      </div>
                    )}
                  </td>
                </tr>
              )
            })}
          </tbody>
          <tfoot><tr className={tbl.foot}>
            {canConfirm && <td className={tbl.td}></td>}
            <td className={tbl.td} colSpan={4}>확인된 {totals.days}일 · 남은 확인 {totals.todo}일</td>
            <td className={tbl.tdNum}>{fmtDur(totals.reg)}</td><td className={tbl.tdNum}>{fmtDur(totals.ot)}</td><td className={tbl.tdNum}>{fmtDur(totals.night)}</td>
            <td className={tbl.td} colSpan={2}></td>
          </tr></tfoot>
        </table>
      </div>
      <p className="mt-2 text-xs text-slate-600">
        인정 시간 = 퇴근 − 출근 − 휴게. 계약 시작 전 출근은 시작 시각부터, 계약 종료 뒤 · 근무 요일이 아닌 날은 연장 — [연장 인정]을 눌러야 정산에 들어갑니다. 22:00 이후는 야간.
        출퇴근 시각 자체가 틀렸으면 인사 · 총무가 근태 현황에서 보정합니다(그러면 이 줄이 &lsquo;기록 바뀜 — 다시 확인&rsquo;이 됩니다).
      </p>
      {edit && <AdjustDialog row={edit} busy={busy} onClose={() => setEdit(null)}
        onSave={async v => { if (await send({ action: 'adjust_day', date: edit.date, ...v }, `${dateLabel(edit.date)} 인정 시간을 고쳤습니다.`)) setEdit(null) }} />}
      {!canConfirm && <p className="mt-1 text-xs text-slate-600"><Badge>조회 전용</Badge> 근무 확인은 담당 직원 또는 인사 · 총무 수정 권한자가 합니다.</p>}
    </div>
  )
}

function AdjustDialog({ row, busy, onClose, onSave }: { row: WorkRow; busy: boolean; onClose: () => void; onSave: (v: { regular_min: number; overtime_min: number; night_min: number; note: string }) => void }) {
  const c = row.confirmed
  const [reg, setReg] = useState(fmtDur(c ? c.regular_min : row.auto.regular))
  const [ot, setOt] = useState(fmtDur(c ? c.overtime_min : row.auto.overtime))
  const [night, setNight] = useState(fmtDur(c ? c.night_min : row.auto.nightRegular + row.auto.nightOvertime))
  const [note, setNote] = useState(c?.adjust_note ?? '')
  const [err, setErr] = useState('')
  const save = () => {
    const r = parseDur(reg), o = parseDur(ot), n = parseDur(night)
    if (r === null || o === null || n === null) { setErr('시간은 8:30 처럼 시:분으로 입력하세요.'); return }
    if (!note.trim()) { setErr('고친 사유를 입력하세요.'); return }
    onSave({ regular_min: r, overtime_min: o, night_min: n, note: note.trim() })
  }
  return (
    <Modal title={`인정 시간 고치기 — ${dateLabel(row.date)}`} onClose={onClose}
      desc={`원본 출근 ${kstTime(row.check_in_at) ?? '없음'} · 퇴근 ${kstTime(row.check_out_at) ?? '없음'}. 원본 시각은 바뀌지 않고 정산에 쓰는 인정 시간만 바뀝니다.`}
      footer={<><Button onClick={onClose}>취소</Button><Button variant="primary" disabled={busy} onClick={save}>저장(확인 처리)</Button></>}>
      <div className="grid grid-cols-3 gap-2">
        <Field label="계약 시간 안"><Input value={reg} onChange={e => setReg(e.target.value)} placeholder="8:00" /></Field>
        <Field label="연장(인정)"><Input value={ot} onChange={e => setOt(e.target.value)} placeholder="0:00" /></Field>
        <Field label="그중 야간"><Input value={night} onChange={e => setNight(e.target.value)} placeholder="0:00" /></Field>
      </div>
      <Field label="고친 사유" required className="mt-2"><Textarea rows={2} value={note} onChange={e => setNote(e.target.value)} placeholder="예: 21:00까지 업무 지시, 이후는 개인 사정" /></Field>
      {err && <p className="mt-2 text-sm text-red-700">{err}</p>}
    </Modal>
  )
}
