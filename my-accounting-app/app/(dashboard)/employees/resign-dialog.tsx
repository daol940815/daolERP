'use client'

import { useCallback, useEffect, useState } from 'react'
import { Modal } from '@/components/ui/modal'
import { btnCls, fieldBox, labelCls } from '@/components/ui/kit'
import { LEAVE_TYPE_LABEL, type LeaveType } from '@/lib/attendance'
import { GRANT_KIND_LABEL, type GrantKind } from '@/lib/leave-balance'
import { planFromSheet, type PlanRow } from '@/lib/resign-upload'
import { RESIGN_REASON_LABEL, dueSoon, type CheckItem, type ResignReason, type ResignRecord, type ResignSettlement } from '@/lib/resign'
import { won, type DcSettlement } from '@/lib/dc-pension'

import { useAskDialog } from '@/components/ui/ask-dialog'
import { confirmDialog } from '@/components/ui/confirm-dialog'
// 퇴사 처리 창 (210, 2026-12-03 — 시안 docs/mockups/퇴사처리_시안.html)
// ① 퇴사 정보 → ② 연차 정산(일수만) → ③ 업무 정리(담당 거래처 이관 등) → ④ 노무 체크 · 퇴사 확정. 단계마다 저장, 닫아도 이어서.
// 확정한 기록은 읽기 전용(노무 체크만 계속). 실제 차단 · 판정은 /api/employees/resign.

interface Ctx {
  employee: { id: string; name: string; team: string | null; position: string | null; hire_date: string | null; resign_date: string | null; is_active: boolean; leave_approve_level: number | null }
  record: ResignRecord | null
  settlement: ResignSettlement | null
  vendors: { assignment_id: string; vendor_id: string; vendor_name: string; is_primary: boolean }[]
  requests: { id: string; title: string; status: string; role: 'assignee' | 'requester' }[]
  futureLeaves: { id: string; leave_type: LeaveType; start_date: string; end_date: string; status: string }[]
  futureGrants?: { id: string; kind: string; days: number; grant_date: string }[]
  consultations: { id: string; bank_name: string | null; branch_name: string | null; consult_date: string | null }[]
  checklist: CheckItem[]
  targets: { id: string; name: string; team: string | null; position: string | null }[]
  today: string
  can_edit: boolean
  dc?: DcSettlement | null          // 212 — 마스터 계정에게만 (2026-12-21)
  dcError?: string | null
  dc_view?: boolean
  dc_edit?: boolean
}
const STEPS = ['퇴사 정보', '연차 정산', '업무 정리', '노무 체크']
const n1 = (v: number | null | undefined) => (v == null ? '-' : String(Math.round(v * 10) / 10))

export default function ResignDialog({ employeeId, onClose, onChanged }: { employeeId: string; onClose: () => void; onChanged: (msg?: string) => void }) {
  const askDlg = useAskDialog()   // 브라우저 기본 입력 창 대신 화면 안의 창 (2026-12-07)
  const [ctx, setCtx] = useState<Ctx | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [step, setStep] = useState(1)
  const [f, setF] = useState({ resign_date: '', last_work_date: '', reason: 'voluntary' as ResignReason, letter_date: '', memo: '', past_grant_total: '' })
  const [moveTo, setMoveTo] = useState<Record<string, string>>({})   // assignment_id → 넘겨받을 직원('' = 배정만 종료)
  const [bulkTo, setBulkTo] = useState('')
  const [upPlan, setUpPlan] = useState<{ file: string; rows: PlanRow[] } | null>(null)   // 엑셀 올리기 미리 보기

  const load = useCallback(async (keepStep = false) => {
    const res = await fetch(`/api/employees/resign?employee_id=${employeeId}`)
    const json = await res.json().catch(() => ({}))
    if (!res.ok) { setError(json.error ?? '조회 실패'); return }
    const c = json as Ctx
    setCtx(c); setError(null)
    const r = c.record
    if (r) {
      setF({
        resign_date: r.resign_date, last_work_date: r.last_work_date ?? '', reason: r.reason ?? 'voluntary',
        letter_date: r.letter_date ?? '', memo: r.memo ?? '', past_grant_total: r.past_grant_total == null ? '' : String(r.past_grant_total),
      })
      if (!keepStep) setStep(r.status === 'done' ? 4 : Math.min(4, r.step))
    }
  }, [employeeId])
  useEffect(() => { load() }, [load])

  const post = async (body: Record<string, unknown>) => {
    setBusy(true)
    const res = await fetch('/api/employees/resign', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
    const json = await res.json().catch(() => ({}))
    setBusy(false)
    if (!res.ok) { setError(json.error ?? '실패'); return { ok: false as const, json } }
    setError(null); return { ok: true as const, json }
  }

  const save = async (nextStep: number) => {
    if (!f.resign_date) { setError('퇴사일을 입력하세요.'); return }
    const r = await post({ action: 'save', employee_id: employeeId, step: nextStep, ...f, last_work_date: f.last_work_date || f.resign_date })
    if (!r.ok) return
    await load(true); setStep(nextStep); onChanged()
  }

  if (!ctx) {
    return (
      <Modal title="퇴사 처리" size="xl" onClose={onClose} footer={<button onClick={onClose} className={btnCls('secondary', 'md')}>닫기</button>}>
        {error ? <p className="text-sm text-red-600">{error}</p> : <p className="text-sm text-slate-500">불러오는 중...</p>}
      </Modal>
    )
  }

  const e = ctx.employee
  const rec = ctx.record
  const done = rec?.status === 'done'
  const ro = done || !ctx.can_edit || !e.is_active
  const s = done && rec?.settlement ? rec.settlement : ctx.settlement
  const maxStep = rec ? (done ? 4 : Math.min(4, rec.step)) : 1
  const leftCount = ctx.vendors.length + ctx.requests.length + ctx.consultations.length + (e.leave_approve_level ? 1 : 0)
  const nameOf = (id: string) => ctx.targets.find(t => t.id === id)?.name ?? ''

  const transfer = async (items: { assignment_id: string; to_employee_id: string | null }[]) => {
    const r = await post({ action: 'transfer_vendors', employee_id: employeeId, items })
    if (r.ok) { await load(true); onChanged(`담당 거래처 ${r.json.ended}곳 정리 (넘김 ${r.json.moved}곳)`) }
  }
  // 엑셀 올리기 — 브라우저에서 읽어 미리 보기 → 확인 후 기존 이관(transfer_vendors) 한 번 (2026-12-04 사용자 요청)
  const readUpload = async (file: File) => {
    setError(null)
    try {
      const XLSX = await import('xlsx')
      const wb = XLSX.read(await file.arrayBuffer(), { type: 'array' })
      const ws = wb.Sheets['담당 지점'] ?? wb.Sheets[wb.SheetNames[0]]
      const rows = XLSX.utils.sheet_to_json<unknown[]>(ws, { header: 1, defval: '' })
      const r = planFromSheet(rows, ctx?.vendors ?? [], ctx?.targets ?? [])
      if (r.error) { setError(r.error); setUpPlan(null); return }
      setUpPlan({ file: file.name, rows: r.plan })
    } catch {
      setError('엑셀을 읽지 못했습니다. 이 창에서 내려받은 .xlsx 파일인지 확인하세요.')
    }
  }
  const applyUpload = async () => {
    if (!upPlan) return
    const items = upPlan.rows.filter(r => r.kind === 'move' || r.kind === 'end')
      .map(r => ({ assignment_id: r.assignment_id!, to_employee_id: r.kind === 'move' ? r.to_employee_id : null }))
    if (!items.length) return
    const errs = upPlan.rows.filter(r => r.kind === 'error').length
    if (!(await confirmDialog(`${items.length}곳을 엑셀대로 처리할까요?${errs ? `\n확인 필요 ${errs}곳은 건너뜁니다.` : ''}`))) return
    await transfer(items)
    setUpPlan(null)
  }
  const confirm = async () => {
    if (!(await confirmDialog(`${e.name} 님의 퇴사를 확정할까요?\n퇴사일 ${f.resign_date} 다음 날부터 로그인이 막히고, 퇴사일 뒤 휴가는 취소됩니다. 정산 숫자는 지금 값으로 고정됩니다.`))) return
    let r = await post({ action: 'confirm', employee_id: employeeId })
    if (!r.ok && Array.isArray(r.json.left)) {
      const note = await askDlg.ask({ title: '정리가 남았습니다', desc: `남은 것: ${(r.json.left as string[]).join(' · ')}\n남긴 채 퇴사를 확정하려면 사유를 적어 주세요.`, label: '사유', required: true, multiline: true, danger: true, confirmLabel: '남긴 채 확정' })
      if (!note?.trim()) return
      r = await post({ action: 'confirm', employee_id: employeeId, override_note: note.trim() })
    }
    if (r.ok) { await load(true); onChanged(r.json.deactivated ? '퇴사 확정 — 비활성 처리했습니다.' : `퇴사 확정 — ${f.resign_date} 다음 날부터 로그인이 막힙니다.`) }
  }
  // DC 퇴직연금 실제 납입 — 급여 · 퇴직연금 화면과 같은 기록(dc_contributions)에 저장
  const saveDcPaid = async (year: number, value: string) => {
    const raw = value.replace(/[^\d]/g, '')
    setBusy(true)
    const res = await fetch('/api/hr/salary', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action: 'save_dc', employee_id: employeeId, year, paid_amount: raw === '' ? null : raw }) })
    const json = await res.json().catch(() => ({}))
    setBusy(false)
    if (!res.ok) { setError(json.error ?? '저장 실패'); return }
    await load(true)
  }
  const toggleCheck = async (key: string, on: boolean) => {
    if (!rec) return
    const r = await post({ action: 'check', record_id: rec.id, key, on })
    if (r.ok) { await load(true); onChanged() }
  }
  const downloadCsv = () => {
    if (!s) return
    const lines: (string | number)[][] = [
      ['항목', '일수'], ['기본 부여', s.base], ['보상 부여', s.comp], ['사용(승인)', s.used],
      ['남은 기본', s.remainBase], ['남은 보상', s.remainComp], ['초과 사용', s.over], ['초과 사용 중 차액으로 메움', s.overOffset ?? 0], ['남은 초과 사용(공제 확인)', s.overLeft ?? s.over],
      ['입사일 기준 누적(법정)', s.legalTotal], ['회계연도 기준 실제 부여', s.fiscalTotal ?? '확인 필요'], ['차액', s.diff ?? '확인 필요'], ['수당 대상 일수', s.payDays],
    ]
    const dcv = done && rec?.dc_settlement ? rec.dc_settlement : ctx.dc
    if (ctx.dc_view && dcv) {
      lines.push([''], ['DC 퇴직연금 귀속 연도', '임금총액', '부담금', '실제 납입', '미납'])
      for (const r of dcv.rows) lines.push([r.year, r.gross, r.due, r.paid ?? '모름', r.paid == null ? r.due : r.unpaid ?? 0])
      lines.push(['DC 계좌에 넣을 금액', dcv.unpaid], ['납입 기한', dcv.due ?? ''])
    }
    const blob = new Blob(['﻿' + [`${e.name} 퇴사 연차 정산 (퇴사일 ${f.resign_date})`, ...lines.map(l => l.join(','))].join('\n')], { type: 'text/csv;charset=utf-8' })
    const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = `퇴사정산_${e.name}_${f.resign_date}.csv`; a.click()
  }

  const footer = (
    <>
      <button onClick={onClose} disabled={busy} className={btnCls('secondary', 'md')}>닫기</button>
      {step > 1 && <button onClick={() => setStep(step - 1)} disabled={busy} className={btnCls('secondary', 'md')}>이전</button>}
      {!ro && step < 4 && (
        <button onClick={() => (step === 3 ? save(4) : save(step + 1))} disabled={busy} className={btnCls('primary', 'md')}>저장하고 다음</button>
      )}
      {ro && step < 4 && <button onClick={() => setStep(step + 1)} className={btnCls('primary', 'md')}>다음</button>}
      {!ro && step === 4 && <button onClick={confirm} disabled={busy} className={btnCls('primary', 'md')}>퇴사 확정</button>}
    </>
  )

  return (
    <>
    <Modal size="xl" onClose={busy ? undefined : onClose} footer={footer}
      title={`퇴사 처리 — ${e.name}${e.position ? ` ${e.position}` : ''}`}
      desc={<>
        {[e.team, e.hire_date ? `입사 ${e.hire_date}` : '입사일 없음'].filter(Boolean).join(' · ')}
        {done && <> · <b className="text-green-700">확정됨</b>{rec?.confirmed_by_name ? ` (${rec.confirmed_by_name} · ${rec.confirmed_at?.slice(0, 10)})` : ''}</>}
        {!done && ' · 단계마다 저장되고, 닫아도 이어서 할 수 있습니다.'}
      </>}>
      <div className="flex gap-1.5 mb-3">
        {STEPS.map((label, i) => {
          const n = i + 1
          const can = n <= maxStep || ro
          return (
            <button key={n} onClick={() => can && setStep(n)} disabled={!can}
              className={`flex-1 rounded-lg py-1.5 text-xs font-semibold ${step === n ? 'bg-slate-900 text-white' : n < maxStep || (done && n <= 4) ? 'bg-green-100 text-green-800' : 'bg-slate-100 text-slate-500'}`}>
              {n} {label}
            </button>
          )
        })}
      </div>
      {error && <div className="mb-3 px-3 py-2 bg-red-50 text-red-700 text-sm rounded-lg">{error}</div>}

      {step === 1 && (
        <div className="space-y-3">
          <div className="grid grid-cols-2 gap-3">
            <div><label className={labelCls}>퇴사일 *</label>
              <input type="date" value={f.resign_date} disabled={ro} onChange={ev => setF(x => ({ ...x, resign_date: ev.target.value }))} className={fieldBox()} /></div>
            <div><label className={labelCls}>마지막 근무일 (비우면 퇴사일)</label>
              <input type="date" value={f.last_work_date} disabled={ro} onChange={ev => setF(x => ({ ...x, last_work_date: ev.target.value }))} className={fieldBox()} /></div>
            <div><label className={labelCls}>퇴사 사유</label>
              <select value={f.reason} disabled={ro} onChange={ev => setF(x => ({ ...x, reason: ev.target.value as ResignReason }))} className={fieldBox({ kind: 'pick' })}>
                {(Object.keys(RESIGN_REASON_LABEL) as ResignReason[]).map(k => <option key={k} value={k}>{RESIGN_REASON_LABEL[k]}</option>)}
              </select></div>
            <div><label className={labelCls}>사직서 접수일</label>
              <input type="date" value={f.letter_date} disabled={ro} onChange={ev => setF(x => ({ ...x, letter_date: ev.target.value }))} className={fieldBox()} /></div>
          </div>
          <div><label className={labelCls}>메모</label>
            <input value={f.memo} disabled={ro} onChange={ev => setF(x => ({ ...x, memo: ev.target.value }))} className={fieldBox()} /></div>
          <p className="text-xs text-amber-800 bg-amber-50 border border-amber-200 rounded-lg px-3 py-2">
            퇴사일 다음 날부터 로그인이 자동으로 막힙니다. 그 전까지는 평소처럼 쓰고, 계정 관리 목록에 &ldquo;퇴사 예정&rdquo;으로 보입니다.
            사유는 이직확인서(실업급여) 작성에 쓰입니다.
          </p>
        </div>
      )}

      {step === 2 && (
        <div className="space-y-3">
          {!s ? <p className="text-sm text-slate-600">연차 부여 원장(207)이 없거나 퇴사일이 없어 정산을 계산하지 못했습니다.</p> : (
            <>
              <div className="border border-slate-200 rounded-lg p-3">
                <div className="text-sm font-bold text-slate-900 mb-2">{s.year}년 연차 — 퇴사일 {f.resign_date} 기준{done ? ' (확정 시점 값)' : ''}</div>
                <table className="w-full text-sm">
                  <thead><tr><th className="text-left py-1.5 px-2">구분</th><th className="text-right py-1.5 px-2">부여</th><th className="text-right py-1.5 px-2">남음</th><th className="text-left py-1.5 px-2">처리</th></tr></thead>
                  <tbody>
                    <tr className="border-b border-slate-200"><td className="py-1.5 px-2">기본 연차</td><td className="py-1.5 px-2 text-right tabular-nums">{n1(s.base)}</td><td className="py-1.5 px-2 text-right tabular-nums font-bold">{n1(s.remainBase)}</td><td className="py-1.5 px-2 text-xs text-slate-600">미사용 연차 수당</td></tr>
                    <tr className="border-b border-slate-200"><td className="py-1.5 px-2">보상 연차 (주말근무 등)</td><td className="py-1.5 px-2 text-right tabular-nums">{n1(s.comp)}</td><td className="py-1.5 px-2 text-right tabular-nums font-bold">{n1(s.remainComp)}</td><td className="py-1.5 px-2 text-xs text-slate-600">미사용 수당 (보상휴가 — 사용 촉진으로 없앨 수 없음)</td></tr>
                    <tr><td className="py-1.5 px-2">초과 사용</td><td className="py-1.5 px-2 text-right">-</td><td className={`py-1.5 px-2 text-right tabular-nums font-bold ${s.over > 0 ? 'text-red-600' : ''}`}>{n1(s.over)}</td><td className="py-1.5 px-2 text-xs text-slate-600">{(s.overOffset ?? 0) > 0
                      ? <>입사일 기준 차액에서 {n1(s.overOffset)}일 메움{(s.overLeft ?? 0) > 0 ? <> · 남은 {n1(s.overLeft)}일은 공제 근거(취업규칙 · 본인 동의) 확인</> : ' — 공제 없음'}</>
                      : '있으면 공제 근거(취업규칙 · 본인 동의) 확인'}</td></tr>
                  </tbody>
                </table>
                <p className="text-xs text-slate-500 mt-1">사용 {n1(s.used)}일 — 승인된 연차 · 반차 · 병가, 퇴사일 뒤에 시작하는 휴가는 빼고 계산.</p>
              </div>
              <div className="border border-slate-200 rounded-lg p-3">
                <div className="text-sm font-bold text-slate-900 mb-2">입사일 기준 누적과 대조 <span className="ml-1 text-xs font-semibold text-amber-700">회계연도 기준 회사 — 퇴사 시 차액 정산</span></div>
                <table className="w-full text-sm">
                  <tbody>
                    <tr className="border-b border-slate-200"><td className="py-1.5 px-2 w-48">입사일 기준 (법정)</td><td className="py-1.5 px-2 text-right tabular-nums font-bold w-20">{n1(s.legalTotal)}</td><td className="py-1.5 px-2 text-xs text-slate-600">{s.legalDetail} (개근 가정)</td></tr>
                    <tr className="border-b border-slate-200"><td className="py-1.5 px-2">회계연도 기준 (실제 부여)</td><td className="py-1.5 px-2 text-right tabular-nums font-bold">{s.fiscalTotal == null ? '-' : n1(s.fiscalTotal)}</td>
                      <td className="py-1.5 px-2 text-xs text-slate-600">
                        ERP 부여 {n1(s.erpGrantTotal)} + 2025년까지 기본 연차 부여 합계{' '}
                        <input value={f.past_grant_total} disabled={ro} inputMode="decimal" placeholder="손 입력"
                          onChange={ev => setF(x => ({ ...x, past_grant_total: ev.target.value }))} className={fieldBox({ noWidth: true, extra: 'w-24 inline-block' })} />
                        {!ro && <button onClick={() => save(2)} disabled={busy} className={btnCls('secondary', 'sm', 'ml-1')}>반영</button>}
                      </td></tr>
                    <tr><td className="py-1.5 px-2 font-bold">차액</td><td className={`py-1.5 px-2 text-right tabular-nums font-bold ${(s.diff ?? 0) > 0 ? 'text-red-600' : ''}`}>{s.diff == null ? '확인 필요' : n1(s.diff)}</td>
                      <td className="py-1.5 px-2 text-xs text-slate-600">양수면 회계연도 기준으로 덜 받은 일수 → 수당에 더해 정산</td></tr>
                  </tbody>
                </table>
                <p className="text-xs text-slate-500 mt-1">손 입력 칸 = 입사일부터 2025-12-31까지 회사가 실제로 준 기본 연차(발생 일수)의 합계입니다 — 1년 미만 월 발생 · 연초 비례분 · 매년 1/1 부여를 모두 더하고, 사용 일수 · 보상 연차(주말근무 등)는 넣지 않습니다.
                  2025년까지 기록은 ERP에 없어(2026년 이관부터) 옛 연차 엑셀에서 옮깁니다. 비워 두면 &ldquo;확인 필요&rdquo;로 남습니다.</p>
              </div>
              <div className="rounded-lg bg-slate-50 border border-slate-200 px-3 py-2 text-sm flex items-center gap-2 flex-wrap">
                <span>수당 대상: 남은 기본 <b>{n1(s.remainBase)}</b> + 보상 <b>{n1(s.remainComp)}</b>{s.diff != null && s.diff > 0 ? <> + 차액 <b>{n1(s.diff)}</b></> : null}{(s.overOffset ?? 0) > 0 ? <> − 초과 사용 <b>{n1(s.overOffset)}</b></> : null} = <b className="text-base">{n1(s.payDays)}일</b>
                  {(s.overLeft ?? s.over) > 0 && <span className="text-red-600"> · 초과 {n1(s.overLeft ?? s.over)}일</span>}</span>
                <button onClick={downloadCsv} className={btnCls('secondary', 'sm', 'ml-auto')}>정산표 내려받기 (CSV)</button>
              </div>
              <p className="text-xs text-slate-500">금액은 계산하지 않습니다 — 일수를 급여 담당에게 넘깁니다. 확정하면 이 숫자가 퇴사 기록에 그대로 남습니다.</p>
            </>
          )}
          {!done && ctx.futureLeaves.length > 0 && (
            <p className="text-xs text-amber-800 bg-amber-50 border border-amber-200 rounded-lg px-3 py-2">
              퇴사일 뒤로 잡힌 휴가 {ctx.futureLeaves.length}건 — 퇴사 확정 때 자동으로 취소됩니다(사유 &ldquo;퇴사&rdquo;).
            </p>
          )}
          {ctx.dc_view && <DcBox dc={done && rec?.dc_settlement ? rec.dc_settlement : ctx.dc ?? null} error={ctx.dcError ?? null} fixed={!!(done && rec?.dc_settlement)}
            canEdit={!!ctx.dc_edit && !done} busy={busy} onSave={saveDcPaid} />}
          {!done && (ctx.futureGrants?.length ?? 0) > 0 && (
            <p className="text-xs text-amber-800 bg-amber-50 border border-amber-200 rounded-lg px-3 py-2">
              퇴사일 뒤에 생기는 연차 부여 {ctx.futureGrants!.length}건({ctx.futureGrants!.map(g => `${g.grant_date} ${GRANT_KIND_LABEL[g.kind as GrantKind] ?? g.kind} ${n1(g.days)}일`).join(' · ')}) — 받지 못하는 연차라 정산에서 뺐고, 퇴사 확정 때 자동으로 취소됩니다.
            </p>
          )}
        </div>
      )}

      {step === 3 && (
        <div className="space-y-3">
          <div className="border border-slate-200 rounded-lg p-3">
            <div className="text-sm font-bold text-slate-900 mb-2 flex items-center gap-1">
              담당 거래처 {ctx.vendors.length}곳 {ctx.vendors.length > 0 && <span className="ml-1 text-xs text-amber-700">넘길 사람 필요</span>}
              {ctx.vendors.length > 0 && (
                // 실무자 협의용 엑셀 — 같은 지점 다른 담당자 · 최근 1년 주문 · 빈 "넘겨받을 직원" 칸 (2026-12-04 사용자 요청). API 주소라 Link 대신 a
                <a href={`/api/employees/resign/export?employee_id=${employeeId}`} className={btnCls('secondary', 'sm', 'ml-auto')}>엑셀로 내려받기</a>
              )}
              {ctx.vendors.length > 0 && !ro && (
                <label className={btnCls('secondary', 'sm', 'cursor-pointer')}>
                  엑셀 올리기
                  <input type="file" accept=".xlsx,.xls" className="hidden"
                    onChange={ev => { const file = ev.target.files?.[0]; ev.target.value = ''; if (file) readUpload(file) }} />
                </label>
              )}
            </div>
            {upPlan && (() => {
              const cnt = (k: PlanRow['kind']) => upPlan.rows.filter(r => r.kind === k).length
              const TONE: Record<PlanRow['kind'], string> = { move: 'text-green-700', end: 'text-slate-700', skip: 'text-slate-500', error: 'text-red-600' }
              const LABEL: Record<PlanRow['kind'], string> = { move: '넘김', end: '배정만 종료', skip: '건너뜀', error: '확인 필요' }
              return (
                <div className="mb-3 rounded-lg border border-blue-200 bg-blue-50 p-3">
                  <div className="flex items-center gap-2 flex-wrap text-sm">
                    <b className="text-slate-900">엑셀 미리 보기</b><span className="text-xs text-slate-600">{upPlan.file}</span>
                    <span className="text-xs text-slate-700">넘김 {cnt('move')} · 배정만 종료 {cnt('end')} · 건너뜀 {cnt('skip')} · <span className={cnt('error') ? 'text-red-600 font-semibold' : ''}>확인 필요 {cnt('error')}</span></span>
                    <span className="ml-auto flex gap-1">
                      <button onClick={() => setUpPlan(null)} disabled={busy} className={btnCls('secondary', 'sm')}>취소</button>
                      <button onClick={applyUpload} disabled={busy || !(cnt('move') + cnt('end'))} className={btnCls('primary', 'sm')}>{cnt('move') + cnt('end')}곳 적용</button>
                    </span>
                  </div>
                  <div className="mt-2 max-h-60 overflow-y-auto bg-white rounded border border-slate-200">
                    <table className="w-full text-sm">
                      <thead><tr><th className="text-left py-1 px-2">행</th><th className="text-left py-1 px-2">매출처</th><th className="text-left py-1 px-2">엑셀의 넘겨받을 직원</th><th className="text-left py-1 px-2">처리</th></tr></thead>
                      <tbody>
                        {upPlan.rows.map((r, i) => (
                          <tr key={i} className="border-b border-slate-200">
                            <td className="py-1 px-2 text-xs text-slate-500 tabular-nums">{r.line}</td>
                            <td className="py-1 px-2">{r.vendor_name}{r.is_primary != null && <span className="ml-1 text-xs text-slate-500">{r.is_primary ? '주' : '부'}</span>}</td>
                            <td className="py-1 px-2 text-xs">{r.to_text || '-'}</td>
                            <td className={`py-1 px-2 text-xs font-semibold ${TONE[r.kind]}`}>{r.kind === 'move' ? `넘김 → ${r.to_name}` : LABEL[r.kind]}{r.note && <span className="ml-1 font-normal text-slate-600">{r.note}</span>}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                  <p className="mt-1 text-xs text-slate-600">적용하면 기존 배정은 퇴사일로 끝나고 새 배정이 시작됩니다. 확인 필요 · 건너뜀 줄은 바뀌지 않습니다.</p>
                </div>
              )
            })()}
            {ctx.vendors.length === 0 ? <p className="text-sm text-slate-500">현재 담당 거래처가 없습니다.</p> : (
              <>
                {!ro && (
                  <div className="flex items-center gap-2 mb-2">
                    <span className="text-xs font-bold text-slate-700">한 번에 넘기기</span>
                    <select value={bulkTo} onChange={ev => setBulkTo(ev.target.value)} className={fieldBox({ kind: 'pick', noWidth: true, extra: 'w-48' })}>
                      <option value="">직원 선택</option>
                      {ctx.targets.map(t => <option key={t.id} value={t.id}>{t.name}{t.position ? ` ${t.position}` : ''}</option>)}
                    </select>
                    <button disabled={busy || !bulkTo} className={btnCls('primary', 'sm')}
                      onClick={async () => (await confirmDialog(`담당 거래처 ${ctx.vendors.length}곳을 모두 ${nameOf(bulkTo)} 님에게 넘길까요?`)) && transfer(ctx.vendors.map(v => ({ assignment_id: v.assignment_id, to_employee_id: bulkTo })))}>
                      {ctx.vendors.length}곳 모두 넘기기
                    </button>
                    <span className="text-xs text-slate-500">— 또는 아래에서 거래처마다</span>
                  </div>
                )}
                <table className="w-full text-sm">
                  <thead><tr><th className="text-left py-1.5 px-2">매출처</th><th className="text-left py-1.5 px-2">구분</th><th className="text-left py-1.5 px-2">넘겨받을 직원</th></tr></thead>
                  <tbody>
                    {ctx.vendors.map(v => (
                      <tr key={v.assignment_id} className="border-b border-slate-200">
                        <td className="py-1.5 px-2">{v.vendor_name}</td>
                        <td className="py-1.5 px-2 text-xs">{v.is_primary ? '주담당' : '부담당'}</td>
                        <td className="py-1.5 px-2">
                          {!ro && (
                            <div className="flex gap-1">
                              <select value={moveTo[v.assignment_id] ?? ''} onChange={ev => setMoveTo(m => ({ ...m, [v.assignment_id]: ev.target.value }))}
                                className={fieldBox({ kind: 'pick', noWidth: true, extra: 'w-48' })}>
                                <option value="">(넘기지 않고 배정만 종료)</option>
                                {ctx.targets.map(t => <option key={t.id} value={t.id}>{t.name}{t.position ? ` ${t.position}` : ''}</option>)}
                              </select>
                              <button disabled={busy} className={btnCls('secondary', 'sm')}
                                onClick={() => transfer([{ assignment_id: v.assignment_id, to_employee_id: moveTo[v.assignment_id] || null }])}>적용</button>
                            </div>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
                <p className="text-xs text-slate-500 mt-1">기존 배정은 퇴사일로 끝내고 새 배정을 시작합니다 — 누가 언제까지 담당이었는지 이력이 남습니다.</p>
              </>
            )}
          </div>
          <div className="border border-slate-200 rounded-lg p-3 text-sm">
            <div className="font-bold text-slate-900 mb-1">그 밖에 남은 것</div>
            <Item ok={!ctx.requests.length} label={`열린 업무 요청 ${ctx.requests.length}건`}
              hint={ctx.requests.length ? <>{ctx.requests.slice(0, 3).map(r => `${r.role === 'assignee' ? '담당' : '보냄'} · ${r.title}`).join(' / ')}{ctx.requests.length > 3 ? ' …' : ''} — 업무 요청 화면에서 넘기거나 닫기</> : null} />
            <Item ok label={`퇴사일 뒤 휴가 ${ctx.futureLeaves.length}건`}
              hint={ctx.futureLeaves.length ? <>{ctx.futureLeaves.map(l => `${l.start_date} ${LEAVE_TYPE_LABEL[l.leave_type] ?? l.leave_type}`).join(' · ')} — 확정 때 자동 취소</> : null} />
            {(ctx.futureGrants?.length ?? 0) > 0 && <Item ok label={`퇴사일 뒤 연차 부여 ${ctx.futureGrants!.length}건`}
              hint={<>{ctx.futureGrants!.map(g => `${g.grant_date} ${GRANT_KIND_LABEL[g.kind as GrantKind] ?? g.kind} ${n1(g.days)}일`).join(' · ')} — 확정 때 자동 취소</>} />}
            <Item ok={!ctx.consultations.length} label={`진행 중 상담 ${ctx.consultations.length}건`}
              hint={ctx.consultations.length ? <><a href="/orders/consultations" className="underline">상담일지</a>에서 담당 변경 또는 종결</> : null} />
            <Item ok={!e.leave_approve_level} label={e.leave_approve_level ? `휴가 결재 ${e.leave_approve_level}차 권한자` : '휴가 결재 단계 — 없음'}
              hint={e.leave_approve_level ? '마스터 계정이 계정 관리 › 권한에서 다른 사람에게 지정' : null} />
            {!done && leftCount > 0 && (
              <p className="mt-2 text-xs text-amber-800 bg-amber-50 border border-amber-200 rounded-lg px-3 py-2">
                남은 것이 있으면 퇴사 확정 때 사유를 입력해야 합니다.
              </p>
            )}
          </div>
        </div>
      )}

      {step === 4 && (
        <div className="space-y-3">
          {!rec ? <p className="text-sm text-slate-600">퇴사 정보를 먼저 저장하세요.</p> : (
            <div className="border border-slate-200 rounded-lg p-3">
              <div className="text-sm font-bold text-slate-900 mb-1">법정 처리 — 퇴사일 {rec.resign_date} 기준</div>
              {ctx.checklist.map(c => {
                const on = c.auto ? (c.key === 'letter' ? !!rec.letter_date : true) : !!rec.checklist?.[c.key]
                const soon = !on && dueSoon(rec, ctx.today).some(x => x.key === c.key)
                return (
                  <label key={c.key} className="flex items-start gap-2 py-1.5 border-b border-dashed border-slate-200 last:border-0 text-sm">
                    <input type="checkbox" className="mt-1" checked={on} disabled={c.auto || busy || !ctx.can_edit || rec.status === 'canceled'}
                      onChange={ev => toggleCheck(c.key, ev.target.checked)} />
                    <span className="flex-1">{c.label}
                      {!c.auto && rec.checklist?.[c.key] && <span className="block text-xs text-slate-500">체크 {rec.checklist[c.key].slice(0, 10)} {rec.checklist[c.key].split(' ').slice(1).join(' ')}</span>}
                    </span>
                    <span className={`text-xs font-semibold whitespace-nowrap ${on ? 'text-green-700' : soon ? 'text-red-600' : 'text-amber-700'}`}>{on && !c.auto ? '완료' : c.dueText}</span>
                  </label>
                )
              })}
              <p className="text-xs text-slate-500 mt-2">ERP가 신고하지는 않습니다. 기한 3일 전부터 인사 · 총무 알림에 뜹니다. 확정 후에도 체크할 수 있습니다.</p>
            </div>
          )}
          {!done && rec && (
            <div className="rounded-lg bg-slate-50 border border-slate-200 px-3 py-2 text-sm leading-6">
              <b>퇴사 확정</b>하면: 퇴사일 다음 날부터 로그인 차단 · 그 뒤 재직 목록에서 빠짐(비활성) · 퇴사일 뒤 휴가 취소 · 연차 정산 숫자 고정.
              근태 · 휴가 · 연차 · 업무일지 · 담당 이력은 그대로 남습니다.
              {leftCount > 0 && <span className="block text-amber-700">정리가 {leftCount}건 남아 있습니다 — 확정하려면 사유가 필요합니다.</span>}
            </div>
          )}
          {done && rec?.cleanup && (rec.cleanup as { override_note?: string | null }).override_note && (
            <p className="text-xs text-slate-600">확정 사유(정리 남김): {(rec.cleanup as { override_note?: string }).override_note}</p>
          )}
        </div>
      )}
    </Modal>
    {askDlg.node}
    </>
  )
}

// DC 퇴직연금 정산 (212) — 입사 해 ~ 퇴사 해 부담금 − 실제 납입 = 퇴사 후 14일 안에 넣을 금액
function DcBox({ dc, error, fixed, canEdit, busy, onSave }: { dc: DcSettlement | null; error: string | null; fixed: boolean; canEdit: boolean; busy: boolean; onSave: (year: number, v: string) => void }) {
  const [draft, setDraft] = useState<Record<number, string>>({})
  return (
    <div className="border border-slate-200 rounded-lg p-3">
      <div className="text-sm font-bold text-slate-900 mb-1">DC 퇴직연금 정산 <span className="ml-1 text-xs font-semibold text-slate-600">확정기여형 — 입사 ~ 퇴사 부담금 − 실제 납입 = 퇴사 후 14일 안에 DC 계좌로 넣을 금액{fixed ? ' (확정 시점 값)' : ''}</span></div>
      {error ? <p className="text-sm text-amber-800">{error}</p> : !dc ? <p className="text-sm text-slate-600">입사일 · 퇴사일이 있어야 계산합니다.</p> : (
        <>
          <table className="w-full text-sm">
            <thead><tr><th className="text-left py-1.5 px-2">귀속 연도</th><th className="text-left py-1.5 px-2">재직</th><th className="text-left py-1.5 px-2">적용 월급</th>
              <th className="text-right py-1.5 px-2">임금총액</th><th className="text-right py-1.5 px-2">부담금</th><th className="text-right py-1.5 px-2">실제 납입</th><th className="text-right py-1.5 px-2">미납</th></tr></thead>
            <tbody>
              {dc.rows.map(r => {
                const v = r.year in draft ? draft[r.year] : r.paid == null ? '' : won(r.paid)
                const bad = r.status === 'nopay' || r.status === 'gap'
                return (
                  <tr key={r.year} className={`border-b border-slate-200 ${bad ? 'bg-red-50/60' : ''}`}>
                    <td className="py-1.5 px-2">{r.year}</td>
                    <td className="py-1.5 px-2 whitespace-nowrap">{r.from.slice(5).replace('-', '/')} ~ {r.to.slice(5).replace('-', '/')}</td>
                    <td className="py-1.5 px-2 text-xs">{r.summary}
                      {r.extra > 0 && <span className="block text-slate-600">+ 월급 외 지급 {won(r.extra)}</span>}
                      {r.leavePay > 0 && <span className="block text-slate-600">+ {r.leavePayNote} {won(r.leavePay)}</span>}
                      {r.gapDays > 0 && <span className="block text-red-700">{r.gapFrom} ~ {r.gapTo} 급여 기록 없음 — 급여 · 퇴직연금에서 보완</span>}</td>
                    <td className="py-1.5 px-2 text-right tabular-nums">{won(r.gross)}</td>
                    <td className="py-1.5 px-2 text-right tabular-nums">{won(r.due)}</td>
                    <td className="py-1.5 px-2 text-right">
                      {dc.ledger ? <span className="tabular-nums">{r.paid == null ? '납입 없음' : won(r.paid)}</span>
                        : canEdit ? <input value={v} inputMode="numeric" placeholder="모름" disabled={busy}
                        onChange={ev => { const d = ev.target.value.replace(/[^\d]/g, ''); setDraft(x => ({ ...x, [r.year]: d ? Number(d).toLocaleString('ko-KR') : '' })) }}
                        onBlur={() => { if (r.year in draft) { onSave(r.year, draft[r.year]); setDraft(x => { const n = { ...x }; delete n[r.year]; return n }) } }}
                        className={fieldBox({ size: 'sm', noWidth: true, extra: 'w-28 text-right tabular-nums' })} />
                        : <span className="tabular-nums">{r.paid == null ? '모름' : won(r.paid)}</span>}
                    </td>
                    <td className={`py-1.5 px-2 text-right tabular-nums ${(r.paid == null ? r.due : r.unpaid ?? 0) > 0 ? 'text-red-700 font-semibold' : ''}`}>{won(r.paid == null ? r.due : r.unpaid)}</td>
                  </tr>
                )
              })}
              <tr className="bg-slate-100 font-bold"><td className="py-1.5 px-2" colSpan={4}>합계</td><td className="py-1.5 px-2 text-right tabular-nums">{won(dc.total)}</td>
                <td className="py-1.5 px-2 text-right tabular-nums">{won(dc.paid)}</td><td className="py-1.5 px-2 text-right tabular-nums text-red-700">{won(dc.unpaid)}</td></tr>
            </tbody>
          </table>
          <div className="mt-2 rounded-lg bg-slate-50 border border-slate-200 px-3 py-2 text-sm">
            DC 계좌에 넣을 금액 <b className="text-base">{won(dc.unpaid)}원</b> · 기한 <b>{dc.due}</b> (퇴사 후 14일, 늦으면 지연이자)
            {dc.unknownYears.length > 0 && <span className="block text-xs text-amber-800">납입이 없는 해({dc.unknownYears.join(' · ')})는 부담금 전액을 넣을 금액으로 봤습니다 — {dc.ledger
              ? <>인사 · 총무 › 급여 · 퇴직연금 › <a href="/hr/salary?tab=payments" className="underline">납입 내역</a>에 퇴직연금 사업자 납입 명세를 적으세요.</>
              : '퇴직연금 사업자 납입 내역으로 채우세요.'}</span>}
            {dc.blocked && <span className="block text-xs text-red-700">급여 기록이 빈 해가 있어 금액이 모자랄 수 있습니다 — 인사 · 총무 › 급여 · 퇴직연금에서 보완하세요.</span>}
          </div>
          <p className="text-xs text-slate-600 mt-1">월급은 급여 · 퇴직연금 화면의 급여 이력, 퇴사 해에는 위 연차 정산의 수당 대상 일수를 연차수당(통상시급 = 월급 ÷ 209 × 8시간)으로 더합니다. 실제 납입은 그 화면의 DC 부담금 탭과 같은 기록입니다.</p>
        </>
      )}
    </div>
  )
}

function Item({ ok, label, hint }: { ok: boolean; label: string; hint?: React.ReactNode }) {
  return (
    <div className="flex items-start gap-2 py-1.5 border-b border-dashed border-slate-200 last:border-0">
      <span className={`mt-0.5 inline-block w-3.5 h-3.5 rounded-sm border flex-none ${ok ? 'bg-slate-900 border-slate-900' : 'border-slate-400'}`} />
      <span className="flex-1">{label}{hint && <span className="block text-xs text-slate-600">{hint}</span>}</span>
      <span className={`text-xs font-semibold whitespace-nowrap ${ok ? 'text-slate-500' : 'text-amber-700'}`}>{ok ? '-' : '정리 필요'}</span>
    </div>
  )
}
