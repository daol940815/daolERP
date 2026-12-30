'use client'

import { useEffect, useState } from 'react'
import {
  LEAVE_TYPE_LABEL, REQUEST_LEAVE_TYPES, leaveDays,
  type AttendanceLeave, type HolidayMap, type LeaveType,
} from '@/lib/attendance'
import { emptyRoster, stageList, type ApproveLevel, type ApproverRoster, type StepStage } from '@/lib/leave-approval'
import { Modal } from '@/components/ui/modal'
import { btnCls, fieldBox, labelCls } from '@/components/ui/kit'

// 휴가 신청 창 — 연차 내역 화면 오른쪽 위 [+ 휴가 신청] (2026-11-30, 시안 docs/mockups/휴가연차_통합_시안.html).
// 예전 근태 · 휴가 › 휴가 탭의 입력 양식을 옮긴 것: 근무일 일수 미리보기 · 내 연차 잔여 · 초과 경고 · 결재선(1 · 2차 전결).
// 결재 규칙 · 막는 조건은 서버(/api/attendance/leaves action=request)가 판정한다. 아르바이트는 서버가 막는다.

const EMPTY_FORM = { leave_type: 'annual' as LeaveType, start_date: '', end_date: '', reason: '' }
const EMPTY_SKIP = { s1: false, s2: false, note: '' }   // 신청자 전결 (1 · 2차, 2026-11-04)
type Skip = typeof EMPTY_SKIP
type MyBal = { remainBase: number; remainComp: number; remainTotal: number; over: number }

export default function LeaveRequestDialog({ onClose, onDone }: { onClose: () => void; onDone: (msg: string) => void }) {
  const [form, setForm] = useState({ ...EMPTY_FORM })
  const [myPeriod, setMyPeriod] = useState<{ label: string; start: string; end: string } | null>(null)
  const [skip, setSkip] = useState<Skip>({ ...EMPTY_SKIP })
  const [holidays, setHolidays] = useState<HolidayMap>({})
  const [approval, setApproval] = useState<{ ready: boolean; myLevel: ApproveLevel | null; roster: ApproverRoster; line: string | null; linesReady: boolean }>(
    { ready: false, myLevel: null, roster: emptyRoster(), line: null, linesReady: false })
  const [myBal, setMyBal] = useState<MyBal | null>(null)   // 연차 대상(그해 부여 있음)일 때만
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    // 공휴일(일수 미리보기) · 결재선은 내 휴가 조회 응답에 같이 온다
    fetch('/api/attendance/leaves?scope=self').then(r => r.json().then(j => ({ ok: r.ok, j }))).then(({ ok, j }) => {
      if (!ok) { setError(j.error ?? '결재선 조회 실패'); return }
      setHolidays(j.holidays ?? {})
      // 215 — 내 결재선(myApply)이 오면 그것을 쓴다. 없으면 회사 전체 결재선(204)
      const mine = j.myApply as { level: ApproveLevel | null; roster: ApproverRoster; line: string | null } | undefined
      setApproval({ ready: !!j.stepsReady, myLevel: mine ? mine.level : (j.myLevel ?? null), roster: mine?.roster ?? j.roster ?? emptyRoster(), line: mine?.line ?? null, linesReady: !!j.linesReady })
    }).catch(() => setError('결재선 조회 실패'))
  }, [])
  // 잔여는 휴가 시작일이 속한 기간 기준(2026-12-30 — 연말에 1월 휴가를 신청하면 2027 전환 기간 잔여, 입사일 지나는 휴가는 새 기간)
  useEffect(() => {
    const d = /^\d{4}-\d{2}-\d{2}$/.test(form.start_date) ? form.start_date : ''
    let alive = true
    fetch(`/api/attendance/my-balance${d ? `?date=${d}` : ''}`).then(r => r.json().then(j => ({ ok: r.ok, j }))).then(({ ok, j }) => {
      if (!alive) return
      setMyBal(ok && j.ready && j.managed ? j.balance : null)
      setMyPeriod(ok && j.ready && j.period ? { label: j.period.label as string, start: j.period.start as string, end: j.period.end as string } : null)
    }).catch(() => {})
    return () => { alive = false }
  }, [form.start_date])

  // 신청 전 미리보기 — 주말 · 공휴일을 뺀 근무일 일수 (서버도 같은 계산으로 0일 신청을 막는다)
  const formEnd = form.end_date || form.start_date
  const valid = !!form.start_date && formEnd >= form.start_date
  const formDays = valid ? leaveDays({ ...form, end_date: formEnd } as AttendanceLeave, undefined, undefined, holidays) : null
  const formSpan = valid ? Math.round((Date.parse(formEnd) - Date.parse(form.start_date)) / 86400_000) + 1 : 0
  const formWorkDates = valid    // 반차 배율 없이 센 근무일 수 — 빠진 날이 있는지 안내용
    ? leaveDays({ start_date: form.start_date, end_date: formEnd, leave_type: 'annual' } as AttendanceLeave, undefined, undefined, holidays)
    : 0

  const submit = async () => {
    if (!form.start_date) { setError('시작일을 입력하세요.'); return }
    if (formEnd < form.start_date) { setError('종료일이 시작일보다 빠릅니다.'); return }
    const skipSteps = [skip.s1 && 1, skip.s2 && 2].filter((n): n is number => !!n).filter(n => n > (approval.myLevel ?? 0) && approval.roster[n as 1 | 2].length > 0)
    if (skipSteps.length && !skip.note.trim()) { setError('전결할 때는 전결 사유를 입력하세요.'); return }
    setBusy(true); setError(null)
    const res = await fetch('/api/attendance/leaves', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'request', ...form, end_date: formEnd, skip_steps: skipSteps, skip_note: skip.note.trim() }),
    })
    const json = await res.json().catch(() => ({}))
    setBusy(false)
    if (!res.ok) { setError(json.error ?? '신청 실패'); return }
    onDone(approval.myLevel === 3 ? '휴가 신청 완료 (최종 결재자 — 자동 승인)' : '휴가 신청 완료 (결재 진행 중)')
  }

  return (
    <Modal title="휴가 신청" size="lg" onClose={busy ? undefined : onClose}
      footer={<>
        <button onClick={onClose} disabled={busy} className={btnCls('secondary', 'md')}>닫기</button>
        <button onClick={submit} disabled={busy || formDays === 0} className={btnCls('primary', 'md')}>{busy ? '신청 중...' : '신청'}</button>
      </>}>
      <div className="grid grid-cols-2 gap-3">
        <div>
          <label className={labelCls}>종류</label>
          <select value={form.leave_type} onChange={e => setForm(f => ({ ...f, leave_type: e.target.value as LeaveType }))} className={fieldBox()}>
            {REQUEST_LEAVE_TYPES.map(v => <option key={v} value={v}>{LEAVE_TYPE_LABEL[v]}</option>)}
          </select>
        </div>
        <div>
          <label className={labelCls}>사유 (선택)</label>
          <input value={form.reason} onChange={e => setForm(f => ({ ...f, reason: e.target.value }))} className={fieldBox()} />
        </div>
        <div>
          <label className={labelCls}>시작일</label>
          <input type="date" value={form.start_date} onChange={e => setForm(f => ({ ...f, start_date: e.target.value }))} className={fieldBox()} />
        </div>
        <div>
          <label className={labelCls}>종료일 (비우면 하루)</label>
          <input type="date" value={form.end_date} onChange={e => setForm(f => ({ ...f, end_date: e.target.value }))} className={fieldBox()} />
        </div>
      </div>

      {(formDays != null || myBal) && (
        <div className="mt-3 rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-xs text-slate-700 leading-6">
          {formDays != null && (
            <div className={formDays === 0 ? 'text-red-600' : ''}>
              {formDays === 0
                ? '선택한 기간에 근무일이 없습니다. 주말과 공휴일은 휴가 일수에서 제외됩니다.'
                : <>근무일 <b className="tabular-nums">{formDays}일</b>
                  {formSpan > formWorkDates && <span className="text-slate-500"> (달력 {formSpan}일 중 주말 · 공휴일 제외)</span>}</>}
            </div>
          )}
          {myBal && (() => {
            // 차감 종류(연차 · 반차 · 병가)만 잔여에 영향 — 초과여도 막지 않고 경고만 (2026-11-18 결정)
            const deduct = ['annual', 'half_am', 'half_pm', 'sick'].includes(form.leave_type) ? (formDays ?? 0) : 0
            const left = Math.round((myBal.remainTotal - myBal.over) * 10) / 10
            const after = Math.round((left - deduct) * 10) / 10
            return (
              <div>
                내 연차 잔여{myPeriod ? <span className="text-slate-500"> ({myPeriod.label})</span> : null} <b>기본 {myBal.remainBase} · 보상 {myBal.remainComp}</b>
                {myBal.over > 0 && <span className="text-red-600 font-semibold"> (이미 초과 {myBal.over}일 사용 중)</span>}
                {deduct > 0 && after < 0 && (
                  <span className="block text-amber-700">
                    잔여보다 {Math.min(deduct, -after)}일 많습니다. 신청은 할 수 있고, 승인되면 초과 사용({-after}일)으로 표시됩니다.
                  </span>
                )}
                {deduct > 0 && after >= 0 && <span className="text-slate-500"> → 승인 시 잔여 {after}일</span>}
                {valid && myPeriod && formEnd > myPeriod.end && (
                  <span className="block text-slate-600">휴가가 {myPeriod.end} 뒤 새 연차 기간으로 넘어갑니다 — 넘어간 날은 새 기간 연차에서 빠집니다.</span>
                )}
              </div>
            )
          })()}
        </div>
      )}

      {approval.ready && <ApprovalLine approval={approval} skip={skip} setSkip={setSkip} />}
      {error && <p className="mt-3 text-sm text-red-600">{error}</p>}
    </Modal>
  )
}

// 결재선 — 단계별 권한자 · 본인 단계 자동 통과 · 1 · 2차 전결 선택 (2026-11-04 결정)
// 2026-12-30: 결재자 수만큼만 줄을 보인다(같은 사람이 맡은 단계는 한 줄, 마지막은 '최종' — stageList). 저장은 1 · 2 · 3차 그대로.
function ApprovalLine({ approval, skip, setSkip }: {
  approval: { myLevel: ApproveLevel | null; roster: ApproverRoster; line?: string | null; linesReady?: boolean }
  skip: Skip
  setSkip: (f: (s: Skip) => Skip) => void
}) {
  const lv = approval.myLevel ?? 0
  const roster = approval.roster
  const empty = (l: ApproveLevel) => l < 3 && !roster[l].length   // 결재선에 이 단계 결재자가 없음(경영지원 등) — 다음 단계가 함께 결재
  const anySkip = (skip.s1 && lv < 1 && !empty(1)) || (skip.s2 && lv < 2 && !empty(2))
  const deputy = roster[2].map(p => p.name).join(' · ')
  const Row = ({ g }: { g: StepStage }) => {
    const filled = g.steps.filter(l => roster[l].length)          // 결재자가 있는 단계
    const top = filled[filled.length - 1]
    const names = top ? roster[top].map(p => `${p.name}${p.position ? ` ${p.position}` : ''}`).join(' · ') : '지정된 결재자 없음'
    const mine = g.steps.every(l => l <= lv)
    const skippable = filled.filter(l => l < 3 && l > lv)
    const checked = skippable.length > 0 && skippable.every(l => (l === 1 ? skip.s1 : skip.s2))
    return (
      <div className="flex items-center gap-3 py-1">
        <span className="w-8 text-xs font-bold text-slate-600">{g.label}</span>
        <span className="w-48 text-xs text-slate-800 truncate">{mine ? '본인' : names}</span>
        {mine ? <span className="text-xs text-slate-500">자동 통과</span>
          : g.steps.includes(3) ? <span className="text-xs text-slate-500">신청자 전결 불가{deputy ? ` — 부재 시 ${deputy} 전결` : ''}</span>
          : skippable.length ? (
            <label className="text-xs text-slate-800 flex items-center gap-1.5 cursor-pointer">
              <input type="checkbox" checked={checked}
                onChange={e => { const v = e.target.checked; setSkip(s => ({ ...s, ...(skippable.includes(1) ? { s1: v } : {}), ...(skippable.includes(2) ? { s2: v } : {}) })) }} />
              전결 (결재자 부재)
            </label>
          ) : null}
      </div>
    )
  }
  return (
    <div className="mt-3 border border-slate-300 rounded-lg px-3 py-2">
      <div className="text-xs font-bold text-slate-600 mb-0.5">결재선{approval.line ? ` · ${approval.line}` : approval.linesReady ? ' · 지정 안 됨 (최종 결재자가 한 번에 결재)' : ''}</div>
      {stageList(roster).map(g => <Row key={g.steps.join('')} g={g} />)}
      {lv === 3 && <p className="text-xs text-slate-600 mt-1">최종 결재자 본인 신청은 신청 즉시 승인되고 마스터 계정에 알림이 갑니다.</p>}
      {anySkip && (
        <div className="mt-1.5">
          <label className={labelCls}>전결 사유 (필수)</label>
          <input value={skip.note} onChange={e => { const v = e.target.value; setSkip(s => ({ ...s, note: v })) }}
            placeholder="예: 팀장 출장" className={fieldBox()} />
          <p className="text-xs text-amber-700 mt-1">전결한 단계의 승인권자에게는 나중에 알림이 가고, 휴가 목록에 &ldquo;신청자 전결&rdquo;과 사유가 남습니다.</p>
        </div>
      )}
    </div>
  )
}
