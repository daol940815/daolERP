'use client'
// 급여 줄 등록 · 수정 창 (212). 수정은 옛 줄을 사유와 함께 취소하고 같은 날짜로 새 줄을 만든다(덮어쓰지 않음).
import { useState } from 'react'
import { Modal } from '@/components/ui/modal'
import { Button, Field, fieldBox } from '@/components/ui/kit'
import { won } from '@/lib/dc-pension'
import type { Emp, Term } from './history-tab'

export type TermEdit = { mode: 'add'; employee?: Emp } | { mode: 'edit'; employee: Emp; term: Term }

const digits = (s: string) => s.replace(/[^\d]/g, '')
const fmt = (s: string) => (digits(s) ? Number(digits(s)).toLocaleString('ko-KR') : '')

export default function TermDialog({ edit, emps, onClose, onSaved }: { edit: TermEdit; emps: Emp[]; onClose: () => void; onSaved: (msg: string) => void }) {
  const t = edit.mode === 'edit' ? edit.term : null
  const [employeeId, setEmployeeId] = useState(edit.employee?.id ?? '')
  const [from, setFrom] = useState(t?.effective_from ?? '')
  const [pay, setPay] = useState(t ? fmt(String(t.monthly_pay)) : '')
  const [basePay, setBasePay] = useState(t?.base_pay != null ? fmt(String(t.base_pay)) : '')
  const [nontax, setNontax] = useState(t?.nontax_pay != null ? fmt(String(t.nontax_pay)) : '')
  const [other, setOther] = useState(t?.other_pay != null ? fmt(String(t.other_pay)) : '')
  const [memo, setMemo] = useState(t?.memo ?? '')
  const [note, setNote] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const parts = [basePay, nontax, other].filter(v => digits(v))
  const partSum = parts.reduce((s, v) => s + Number(digits(v)), 0)
  const mismatch = parts.length > 0 && digits(pay) && partSum !== Number(digits(pay))
  const emp = emps.find(e => e.id === employeeId)

  const submit = async () => {
    if (!employeeId) { setError('직원을 고르세요.'); return }
    if (!from) { setError('적용 시작일을 입력하세요.'); return }
    if (!digits(pay)) { setError('월급(세전)을 입력하세요.'); return }
    if (edit.mode === 'edit' && !note.trim()) { setError('수정 사유를 입력하세요.'); return }
    setBusy(true)
    const body = {
      action: edit.mode === 'edit' ? 'edit_term' : 'add_term',
      ...(edit.mode === 'edit' ? { id: t!.id, note: note.trim() } : { employee_id: employeeId, effective_from: from }),
      monthly_pay: digits(pay), base_pay: digits(basePay) || null, nontax_pay: digits(nontax) || null, other_pay: digits(other) || null, memo,
    }
    const res = await fetch('/api/hr/salary', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
    const json = await res.json().catch(() => ({}))
    setBusy(false)
    if (!res.ok) { setError(json.error ?? '실패'); return }
    onSaved(edit.mode === 'edit' ? '급여 줄을 고쳤습니다(옛 줄은 기록으로 남음).' : '급여 변경을 등록했습니다.')
  }

  const money = (label: string, v: string, set: (s: string) => void, required = false) => (
    <Field label={label} required={required}>
      <input value={v} inputMode="numeric" onChange={ev => set(fmt(ev.target.value))} className={fieldBox({ extra: 'text-right tabular-nums' })} placeholder="원" />
    </Field>
  )

  return (
    <Modal size="lg" onClose={busy ? undefined : onClose}
      title={edit.mode === 'edit' ? `급여 줄 수정 — ${edit.employee.name}` : '급여 변경 등록'}
      desc={edit.mode === 'edit' ? `${t!.effective_from}부터 월급 ${won(t!.monthly_pay)}원 → 고친 값. 옛 줄은 사유와 함께 남습니다.` : '이 날부터 다음 변경 전까지 적용되는 월급(세전)입니다. 해 중간 인상도 날짜로 한 줄 등록합니다.'}
      footer={<>
        <Button onClick={onClose} disabled={busy}>취소</Button>
        <Button variant="primary" onClick={submit} disabled={busy}>{edit.mode === 'edit' ? '고치기' : '등록'}</Button>
      </>}>
      {error && <div className="mb-3 px-3 py-2 bg-red-50 text-red-700 text-sm rounded-lg">{error}</div>}
      <div className="grid grid-cols-2 gap-3">
        <Field label="직원" required>
          <select value={employeeId} disabled={!!edit.employee} onChange={ev => setEmployeeId(ev.target.value)} className={fieldBox({ kind: 'pick' })}>
            <option value="">직원 고르기</option>
            {emps.filter(e => e.is_active || e.resign_date).map(e => <option key={e.id} value={e.id}>{e.name}{e.position ? ` ${e.position}` : ''}{!e.is_active ? ' (퇴사)' : ''}</option>)}
          </select>
        </Field>
        <Field label="적용 시작일" required hint={emp?.hire_date ? `입사일 ${emp.hire_date}` : undefined}>
          <input type="date" value={from} disabled={edit.mode === 'edit'} onChange={ev => setFrom(ev.target.value)} className={fieldBox()} />
        </Field>
        {money('월급 (세전 합계)', pay, setPay, true)}
        <Field label="연봉 환산"><input readOnly value={digits(pay) ? (Number(digits(pay)) * 12).toLocaleString('ko-KR') : ''} className={fieldBox({ kind: 'auto', extra: 'text-right tabular-nums' })} /></Field>
      </div>
      <div className="mt-3 text-xs font-bold text-slate-700">구성 (선택 — 있으면 적어 두세요)</div>
      <div className="grid grid-cols-3 gap-3 mt-1">
        {money('기본급', basePay, setBasePay)}
        {money('비과세 (식대 · 차량유지비 등)', nontax, setNontax)}
        {money('기타 (성과급 등)', other, setOther)}
      </div>
      {mismatch && <p className="mt-1 text-xs text-amber-800">구성 합계 {partSum.toLocaleString('ko-KR')}원이 월급과 다릅니다. 계산은 월급 합계로 합니다.</p>}
      <Field label="메모" className="mt-3"><input value={memo} onChange={ev => setMemo(ev.target.value)} className={fieldBox()} placeholder="예: 정기 인상, 해 중간 조정" /></Field>
      {edit.mode === 'edit' && (
        <Field label="수정 사유" required className="mt-3"><input value={note} onChange={ev => setNote(ev.target.value)} className={fieldBox()} placeholder="예: 급여 표 금액 잘못 옮김" /></Field>
      )}
    </Modal>
  )
}
