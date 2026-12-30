'use client'

import { Fragment, useCallback, useEffect, useMemo, useState } from 'react'
import {
  LEAVE_TYPE_LABEL, leavePeriodText,
  type AttendanceLeave, type LeaveType,
} from '@/lib/attendance'
import {
  STEPS, STEP_ACTION_LABEL, emptyRoster, progressLabel, stageLabelOf, stageList, stageStep, turnLevel,
  type ApproveLevel, type ApproverRoster, type LeaveActions, type LeaveStep,
} from '@/lib/leave-approval'
import { defaultRange } from '@/lib/period-presets'
import PeriodPresets from '@/components/ui/PeriodPresets'
import LeaveSteps from '@/components/hr/LeaveSteps'
import { requestNotifRefresh, useNotifRefresh } from '@/lib/use-notif-refresh'

import { btnCls, chipCls } from '@/components/ui/kit'
import { useAskDialog } from '@/components/ui/ask-dialog'
import { confirmDialog } from '@/components/ui/confirm-dialog'
import { SortTh, useSort } from '@/components/ui/sort-th'
// 연차 내역 › 휴가 목록 탭 (2026-11-04 — 승인 대기 · 처리 내역을 한 목록으로 통합, 3단계 결재 · 전결)
// 2026-11-30 연차 내역으로 통합: 제목 · 휴가 신청 · 대리 등록 버튼은 leave-records.tsx(화면 틀), 이 탭 위에 내 연차 줄.
// 전 직원이 본다. 처리 버튼은 서버가 행마다 내려주는 actions 대로만 보인다(실제 차단은 API).
// 사유는 본인 · 결재 권한자 · 인사·총무 수정 권한자에게만 내려온다.
// 시안: docs/mockups/휴가목록_3단계결재_시안.html
// selfOnly(2026-12-07): 내 대시보드 › 내 연차 탭 — 본인 휴가만(API scope=self). 결재 · 팀 · 이름 검색 · 결재선 안내를 숨긴다.
// 전 직원 목록(scope=all)은 연차 내역 권한자만(lib/leave-visibility.ts — API 가 막는다).

type Row = AttendanceLeave & {
  employee: { name: string; team: string | null } | null
  decided_by_name: string | null
  decided_at: string | null
  days: number
  reason_hidden: boolean
  steps: LeaveStep[]
  current_step: ApproveLevel | null
  actions: LeaveActions & {
    cancel: boolean; cancel_approved: boolean
    cancel_request?: boolean; cancel_request_withdraw?: boolean; cancel_request_reject?: boolean   // 208 취소 요청
  }
  // 승인된 휴가 취소 요청 (208) — pending 요청 중 · rejected 반려 · done 처리됨
  cancel_request_status?: 'pending' | 'rejected' | 'done' | null
  cancel_requested_at?: string | null
  cancel_request_note?: string | null
  cancel_request_reply?: string | null
  // 진행 중 신청의 신청자 잔여(207) — 결재 권한자 · 인사·총무 · 본인에게만
  applicant_balance?: { remainBase: number; remainComp: number; remainTotal: number; over: number; managed: boolean } | null
  // 215 — 신청자 결재선 명단 · 이 휴가에서 내 결재 단계 · 결재선 이름
  roster?: ApproverRoster
  my_level?: ApproveLevel | null
  line_name?: string | null
}
interface Res {
  leaves: Row[]
  myEmployeeId: string
  myLevel: ApproveLevel | null
  stepsReady: boolean
  roster: ApproverRoster
  can_edit: boolean
  linesReady?: boolean
}
type Kpi = 'turn' | 'mine' | 'requested' | 'approved' | 'rejected' | 'canceled' | 'cancelreq'
type TypeChip = 'all' | 'annual' | 'half' | 'sick' | 'official' | 'unpaid' | 'other'
const TYPE_CHIPS: [TypeChip, string][] = [['all', '전체 종류'], ['annual', '연차'], ['half', '반차'], ['sick', '병가'], ['official', '공가'], ['unpaid', '무급휴가'], ['other', '기타']]
const typeOf = (t: LeaveType): TypeChip => (t === 'half_am' || t === 'half_pm' ? 'half' : t)

const STATUS_RANK: Record<string, number> = { requested: 0, approved: 1, rejected: 2, canceled: 3 }
const SORT_GETTERS = {
  name: (r: Row) => r.employee?.name ?? null,
  type: (r: Row) => LEAVE_TYPE_LABEL[r.leave_type],
  start: (r: Row) => r.start_date,
  days: (r: Row) => r.days,
  status: (r: Row) => STATUS_RANK[r.status] ?? 9,
  reason: (r: Row) => (r.reason_hidden ? null : r.reason),
  created: (r: Row) => r.created_at,
}

const kst = (iso: string | null | undefined, withTime = false) => {
  if (!iso) return ''
  const d = new Date(new Date(iso).getTime() + 9 * 3600 * 1000).toISOString()
  return withTime ? `${d.slice(0, 10)} ${d.slice(11, 16)}` : `${d.slice(5, 7)}/${d.slice(8, 10)}`
}
const STATUS_BADGE: Record<string, string> = {
  requested: 'bg-amber-100 text-amber-700', approved: 'bg-green-100 text-green-700',
  rejected: 'bg-red-100 text-red-600', canceled: 'bg-slate-100 text-slate-600',
}

type MyBal = { granted: number; base: number; comp: number; used: number; remainBase: number; remainComp: number; over: number }

export default function ListTab({ reloadKey, initialKpi, onFlash, selfOnly = false }: { reloadKey: number; initialKpi: 'mine' | null; onFlash: (m: string) => void; selfOnly?: boolean }) {
  const askDlg = useAskDialog()   // 브라우저 기본 입력 창 대신 화면 안의 창 (2026-12-07)
  const init = defaultRange('analysis')     // 당년
  const [from, setFrom] = useState(init.from)
  const [to, setTo] = useState(init.to)
  const [data, setData] = useState<Res | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  // 내 연차 (그 기간 부여 있을 때만) — 2027-01-01부터 입사일 기준 산정 기간(209)
  const [myBal, setMyBal] = useState<{ year: number; b: MyBal; period?: { label: string; kind: string; daysLeft: number }; next?: { start: string; days: number } | null } | null>(null)
  const [busy, setBusy] = useState(false)
  const [kpi, setKpi] = useState<Kpi | null>(initialKpi)
  const [typeChip, setTypeChip] = useState<TypeChip>('all')
  const [team, setTeam] = useState<string>('all')
  const [q, setQ] = useState('')
  const [open, setOpen] = useState<string | null>(null)
  const flash = onFlash

  const load = useCallback(async () => {
    const res = await fetch(`/api/attendance/leaves?scope=${selfOnly ? 'self' : 'all'}&from=${from}&to=${to}&pending=1`)
    const json = await res.json().catch(() => ({}))
    setLoading(false)
    if (!res.ok) { setError(json.error ?? '조회 실패'); return }
    setError(null); setData(json)
  }, [from, to, selfOnly])
  useEffect(() => { setLoading(true); load() }, [load, reloadKey])
  useEffect(() => {
    fetch('/api/attendance/my-balance').then(r => r.json().then(j => ({ ok: r.ok, j })))
      .then(({ ok, j }) => setMyBal(ok && j.ready && j.managed ? { year: j.year, b: j.balance, period: j.period, next: j.next } : null)).catch(() => {})
  }, [reloadKey])
  useNotifRefresh(load)

  const rows = useMemo(() => data?.leaves ?? [], [data])
  const me = data?.myEmployeeId ?? null
  const approver = !!data && (data.stepsReady ? !!data.myLevel : rows.some(r => r.actions.approve))
  const roster = data?.roster ?? emptyRoster()

  const counts = useMemo(() => ({
    turn: rows.filter(r => r.actions.myTurn).length,
    mine: rows.filter(r => r.employee_id === me).length,
    requested: rows.filter(r => r.status === 'requested').length,
    approved: rows.filter(r => r.status === 'approved').length,
    rejected: rows.filter(r => r.status === 'rejected').length,
    canceled: rows.filter(r => r.status === 'canceled').length,
    cancelreq: rows.filter(r => r.status === 'approved' && r.cancel_request_status === 'pending').length,
  }), [rows, me])

  const teams = useMemo(() => Array.from(new Set(rows.map(r => r.employee?.team).filter((t): t is string => !!t))).sort(), [rows])

  const shown = useMemo(() => {
    const kw = q.trim()
    return rows
      .filter(r => !kpi
        || (kpi === 'turn' ? r.actions.myTurn : kpi === 'mine' ? r.employee_id === me
          : kpi === 'cancelreq' ? (r.status === 'approved' && r.cancel_request_status === 'pending') : r.status === kpi))
      .filter(r => typeChip === 'all' || typeOf(r.leave_type) === typeChip)
      .filter(r => team === 'all' || r.employee?.team === team)
      .filter(r => !kw || (r.employee?.name ?? '').includes(kw) || (r.reason ?? '').includes(kw))
      // 내 차례 → 진행 중 → 나머지(신청 최신순)
      .sort((a, b) => Number(b.actions.myTurn) - Number(a.actions.myTurn)
        || Number(!!b.actions.cancel_request_reject) - Number(!!a.actions.cancel_request_reject)   // 인사·총무: 처리할 취소 요청
        || Number(b.status === 'requested') - Number(a.status === 'requested')
        || b.created_at.localeCompare(a.created_at))
  }, [rows, kpi, typeChip, team, q, me])

  // 머리줄 정렬 (2026-12-16) — 처음은 기본 순서(위), 같은 칸 세 번째 클릭 · [기본 순서로] 로 돌아온다
  const { sorted, sort, toggle, reset } = useSort(shown, SORT_GETTERS, { key: null, dir: 'asc' })

  const post = async (body: Record<string, unknown>, ok: string) => {
    setBusy(true)
    const res = await fetch('/api/attendance/leaves', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
    })
    const json = await res.json().catch(() => ({}))
    setBusy(false)
    if (!res.ok) { flash(json.error ?? '실패'); load(); return }
    flash(json.approved ? `${ok} 최종 승인되었습니다.` : ok)
    load(); requestNotifRefresh()
  }

  const who = (r: Row) => `${r.employee?.name ?? ''} ${LEAVE_TYPE_LABEL[r.leave_type]} (${leavePeriodText(r, r.days)})`

  const approve = async (r: Row) => {
    const s = r.current_step
    const lv = r.my_level !== undefined ? r.my_level : data?.myLevel
    // 상위 결재 — 처리자 단계까지 한 번에 통과한다는 것을 알린다
    const span = data?.stepsReady && s && lv && lv > s ? STEPS.filter(x => x >= s && x <= lv && !r.steps.some(y => y.step === x)) : []
    // 화면 단계 이름으로(같은 사람이 맡은 단계는 한 칸 — 2026-12-30)
    const labels = Array.from(new Set(span.map(x => stageLabelOf(x, r.roster ?? data?.roster, r.steps))))
    const text = labels.length > 1 ? `${labels.join(' · ')} 결재를 함께 승인합니다.` : '승인합니다.'
    if (!(await confirmDialog(`${who(r)}\n${text}`))) return
    post({ action: 'approve', id: r.id }, '승인했습니다.')
  }
  const proxy = async (r: Row) => {
    const note = await askDlg.ask({ title: '최종 전결', desc: `${who(r)}\n최종 결재자가 부재일 때 대신 결재합니다.`, label: '전결 사유', required: true, multiline: true, confirmLabel: '전결 승인' })
    if (note === null) return
    post({ action: 'proxy', id: r.id, note: note.trim() }, '최종 전결로 승인했습니다.')
  }
  const reject = async (r: Row) => {
    const note = await askDlg.ask({ title: '휴가 반려', desc: who(r), label: '반려 사유 (선택)', multiline: true, danger: true, confirmLabel: '반려' })
    if (note === null) return
    post({ action: 'reject', id: r.id, note: note.trim() }, '반려했습니다.')
  }
  const cancel = async (r: Row) => {
    if (!(await confirmDialog(`${who(r)}\n이 휴가 신청을 취소할까요?`))) return
    post({ action: 'cancel', id: r.id }, '신청을 취소했습니다.')
  }
  const cancelApproved = async (r: Row) => {
    const note = await askDlg.ask({ title: '승인 취소', desc: `${who(r)}\n승인을 취소합니다. 해당 날짜는 다시 근무일로 계산됩니다.`, label: '취소 사유', required: true, multiline: true, danger: true, confirmLabel: '승인 취소',
      defaultValue: r.cancel_request_status === 'pending' && r.cancel_request_note ? `직원 취소 요청: ${r.cancel_request_note}` : '' })
    if (note === null) return
    post({ action: 'cancel', id: r.id, note: note.trim() }, '승인을 취소했습니다. 해당 날짜는 다시 근무일로 계산됩니다.')
  }

  // 승인된 휴가 취소 요청 (208) — 직원은 요청 · 철회, 인사·총무는 승인 취소 또는 요청 반려
  const requestCancel = async (r: Row) => {
    const note = await askDlg.ask({ title: '휴가 취소 요청', desc: `${who(r)}\n승인된 휴가의 취소를 인사 · 총무에 요청합니다.`, label: '취소 사유', required: true, multiline: true, confirmLabel: '취소 요청' })
    if (note === null) return
    post({ action: 'cancel_request', id: r.id, note: note.trim() }, '취소를 요청했습니다. 인사 · 총무가 확인하면 휴가가 취소됩니다.')
  }
  const withdrawCancelRequest = async (r: Row) => {
    if (!(await confirmDialog(`${who(r)}\n취소 요청을 철회할까요? 휴가는 그대로 승인 상태로 남습니다.`))) return
    post({ action: 'cancel_request_withdraw', id: r.id }, '취소 요청을 철회했습니다.')
  }
  const rejectCancelRequest = async (r: Row) => {
    const note = await askDlg.ask({ title: '취소 요청 반려', desc: `${who(r)}\n직원의 취소 요청을 반려합니다. 휴가는 승인 상태로 남습니다.`, label: '반려 사유', required: true, multiline: true, danger: true, confirmLabel: '요청 반려' })
    if (note === null) return
    post({ action: 'cancel_request_reject', id: r.id, note: note.trim() }, '취소 요청을 반려했습니다.')
  }

  const myPending = rows.filter(r => r.employee_id === me && r.status === 'requested').length
  // 215 — 결재선이 부서별이면 1 · 2차는 결재선마다 다르므로 공통 3차만 확인(결재선 확인은 계정 관리 › 휴가 결재선)
  const missingLevels = data?.stepsReady && !selfOnly ? STEPS.filter(l => (data.linesReady ? l === 3 : true) && !roster[l].length) : []

  const KpiCard = ({ k, label, tone }: { k: Kpi; label: string; tone: string }) => (
    <button onClick={() => setKpi(kpi === k ? null : k)}
      className={`text-left bg-white border rounded-xl px-3.5 py-2.5 transition-colors ${kpi === k ? 'border-slate-900 ring-1 ring-slate-900' : 'border-slate-300 hover:border-slate-400'}`}>
      <div className="text-xs font-bold text-slate-700">{label}</div>
      <div className={`text-xl font-extrabold mt-0.5 tabular-nums ${tone}`}>{counts[k]}</div>
    </button>
  )
  const Chip = ({ on, onClick, children }: { on: boolean; onClick: () => void; children: React.ReactNode }) => (
    <button onClick={onClick} className={chipCls(on)}>{children}</button>
  )

  return (
    <div>
      {!selfOnly && <p className="text-sm text-slate-600 mt-3">
        전 직원의 휴가 신청과 결재 진행을 한 목록에서 봅니다. 내 차례인 건은 노란 줄로 표시되고 그 줄에서 바로 처리합니다.
        휴가 신청은 오른쪽 위 [+ 휴가 신청]에서 합니다.
      </p>}
      {myBal && (
        <div className="mt-3 flex items-center gap-5 flex-wrap bg-slate-50 border border-slate-300 rounded-xl px-4 py-2.5">
          <div>
            <div className="text-xs font-bold text-slate-700">{myBal.period && myBal.period.kind !== 'year' ? `내 연차 ${myBal.period.label}` : `${myBal.year}년 내 연차`}</div>
            <div className="text-xs text-slate-600">부여 {myBal.b.granted}일 (기본 {myBal.b.base} · 보상 {myBal.b.comp})</div>
          </div>
          {([
            ['사용', myBal.b.used, 'text-slate-900'], ['남은 기본', myBal.b.remainBase, 'text-slate-900'], ['남은 보상', myBal.b.remainComp, 'text-violet-700'],
            ...(myBal.b.over > 0 ? [['초과 사용', myBal.b.over, 'text-red-600']] : []),
            ['진행 중 신청', myPending, 'text-amber-600'],
          ] as [string, number, string][]).map(([label, v, tone]) => (
            <div key={label}>
              <div className="text-xs font-bold text-slate-700">{label}</div>
              <div className={`text-lg font-extrabold tabular-nums ${tone}`}>{v}</div>
            </div>
          ))}
          <div className="ml-auto text-xs text-slate-500 text-right">
            {myBal.period && myBal.period.kind !== 'year'
              ? <>기간 끝까지 D-{myBal.period.daysLeft}{myBal.next ? ` · 다음 연차 ${myBal.next.start.slice(5).replace('-', '/')}에 ${myBal.next.days}일` : ''}<br />남은 기본은 기간 끝에 종료, 보상만 다음 기간으로 이월 · 진행 중 신청은 위 기간 안의 건</>
              : '남은 기본 연차는 연말 소멸, 보상 연차만 다음 해로 이월 · 진행 중 신청은 위 기간 안의 건'}
          </div>
        </div>
      )}
      {error && <div className="my-3 px-4 py-2.5 bg-red-50 text-red-700 text-sm rounded-lg">{error}</div>}
      {data && !data.stepsReady && (
        <div className="my-3 px-4 py-2.5 bg-amber-50 border border-amber-200 text-amber-800 text-sm rounded-lg">
          3단계 결재(204 마이그레이션)가 아직 적용되지 않아 기존 1단계 승인으로 동작합니다.
        </div>
      )}
      {missingLevels.length > 0 && (
        <div className="my-3 px-4 py-2.5 bg-amber-50 border border-amber-200 text-amber-800 text-sm rounded-lg">
          휴가 결재 {missingLevels.map(l => (l === 3 ? '최종(3차)' : `${l}차`)).join(' · ')} 결재자가 지정되지 않았습니다.
          {missingLevels.includes(3) ? ' 최종 결재자가 없으면 모든 휴가가 앞 단계 결재자의 전결로만 끝납니다.' : ' 그 단계는 다음 상위 단계 권한자 차례로 넘어갑니다.'}
          {' '}지정은 계정 관리 화면에서 마스터 계정이 합니다.
        </div>
      )}

      <div className={`grid grid-cols-2 gap-2 mt-4 ${selfOnly ? 'lg:grid-cols-4' : ['lg:grid-cols-5', 'lg:grid-cols-6', 'lg:grid-cols-7'][Number(approver) + Number(!!data?.can_edit)]}`}>
        {approver && !selfOnly && <KpiCard k="turn" label="내 차례" tone="text-amber-600" />}
        {!selfOnly && <KpiCard k="mine" label="내 신청" tone="text-slate-900" />}
        <KpiCard k="requested" label="진행 중" tone="text-slate-900" />
        <KpiCard k="approved" label="승인" tone="text-green-700" />
        <KpiCard k="rejected" label="반려" tone="text-red-600" />
        <KpiCard k="canceled" label="취소" tone="text-slate-600" />
        {data?.can_edit && !selfOnly && <KpiCard k="cancelreq" label="취소 요청" tone="text-amber-600" />}
      </div>

      <PeriodPresets from={from} to={to} onChange={(f, t) => { setFrom(f); setTo(t) }} className="mt-3" future />
      <div className="flex items-center gap-2 flex-wrap mt-2">
        <input type="date" value={from} onChange={e => setFrom(e.target.value)} className="border border-slate-400 rounded-lg px-2 py-1 text-sm" />
        <span className="text-slate-500 text-sm">~</span>
        <input type="date" value={to} onChange={e => setTo(e.target.value)} className="border border-slate-400 rounded-lg px-2 py-1 text-sm" />
        <input value={q} onChange={e => setQ(e.target.value)} placeholder={selfOnly ? '사유 검색' : '이름 · 사유 검색'}
          className="border border-slate-400 rounded-lg px-2.5 py-1 text-sm w-44" />
        <div className="flex gap-1 flex-wrap">
          {TYPE_CHIPS.map(([k, label]) => <Chip key={k} on={typeChip === k} onClick={() => setTypeChip(k)}>{label}</Chip>)}
        </div>
        {teams.length > 1 && !selfOnly && (
          <div className="flex gap-1 flex-wrap">
            <Chip on={team === 'all'} onClick={() => setTeam('all')}>전체 팀</Chip>
            {teams.map(t => <Chip key={t} on={team === t} onClick={() => setTeam(t)}>{t}</Chip>)}
          </div>
        )}
      </div>

      <div className="bg-white border border-slate-300 rounded-xl mt-3 overflow-x-auto">
        {loading ? <div className="text-center py-16 text-slate-500">로딩 중...</div> : (
          <table className="w-full text-sm min-w-[980px]">
            <thead>
              <tr className="text-xs text-slate-600 bg-slate-50 border-b border-slate-300">
                <SortTh k="name" sort={sort} onSort={toggle} px="px-3">신청자</SortTh>
                <SortTh k="type" sort={sort} onSort={toggle} px="px-3">종류</SortTh>
                <th className="py-2 px-3 text-left font-medium whitespace-nowrap">
                  <SortBtn k="start" sort={sort} onSort={toggle}>기간</SortBtn>
                  <span className="mx-1">·</span>
                  <SortBtn k="days" sort={sort} onSort={toggle}>일수</SortBtn>
                </th>
                <th className="py-2 px-3 text-left font-medium">결재 진행</th>
                <SortTh k="status" sort={sort} onSort={toggle} px="px-3">상태</SortTh>
                <SortTh k="reason" sort={sort} onSort={toggle} px="px-3">사유</SortTh>
                <SortTh k="created" sort={sort} onSort={toggle} px="px-3">신청일</SortTh>
                <th className="py-2 px-3 text-right font-medium">처리</th>
              </tr>
            </thead>
            <tbody>
              {sorted.map(r => {
                const mine = r.employee_id === me
                const a = r.actions
                const isOpen = open === r.id
                return (
                  <Fragment key={r.id}>
                    <tr onClick={() => setOpen(isOpen ? null : r.id)}
                      className={`border-b border-slate-200 cursor-pointer ${a.myTurn || a.cancel_request_reject ? 'bg-amber-50/70' : 'hover:bg-slate-50/60'}`}>
                      <td className="py-2 px-3 whitespace-nowrap">
                        <span className="font-semibold">{r.employee?.name ?? '-'}</span>
                        {r.employee?.team && <span className="ml-1.5 text-xs text-slate-500">{r.employee.team}</span>}
                        {mine && <span className="ml-1.5 text-xs px-1.5 rounded-full bg-amber-100 text-amber-800 font-bold">본인</span>}
                      </td>
                      <td className="py-2 px-3 whitespace-nowrap">{LEAVE_TYPE_LABEL[r.leave_type]}</td>
                      <td className="py-2 px-3 tabular-nums text-xs whitespace-nowrap">
                        {leavePeriodText(r, r.days)}
                        {(r.end_date < from || r.start_date > to) && <span className="ml-1 px-1.5 py-0.5 rounded text-xs bg-amber-50 text-amber-800" title="고른 기간 밖이지만 처리할 건(결재 대기 · 취소 요청)이라 함께 보입니다">기간 밖</span>}
                      </td>
                      <td className="py-2 px-3">
                        {r.line_name && <span className="block text-xs text-slate-500 mb-0.5">{r.line_name}</span>}
                        <LeaveSteps steps={r.steps} status={r.status} myTurn={a.myTurn} roster={r.roster ?? roster}
                          applicantId={r.employee_id} decidedByName={r.decided_by_name} stepsReady={!!data?.stepsReady} source={r.source} />
                      </td>
                      <td className="py-2 px-3 whitespace-nowrap">
                        <span className={`px-2 py-0.5 rounded text-xs font-semibold ${STATUS_BADGE[r.status]}`}>
                          {progressLabel(r.status, r.steps, !!data?.stepsReady, r.roster ?? roster)}
                        </span>
                        {r.status !== 'requested' && r.decided_at && <span className="ml-1.5 text-xs text-slate-500">{kst(r.decided_at)}</span>}
                        {r.status === 'approved' && r.cancel_request_status === 'pending' && (
                          <span className="ml-1.5 px-1.5 py-0.5 rounded text-xs font-semibold bg-amber-100 text-amber-800">취소 요청</span>
                        )}
                        {r.status === 'approved' && r.cancel_request_status === 'rejected' && (
                          <span className="ml-1.5 text-xs text-slate-500">취소 요청 반려</span>
                        )}
                      </td>
                      <td className="py-2 px-3 text-xs text-slate-700 max-w-[220px]">
                        {r.reason_hidden ? <span className="text-slate-400">-</span> : (r.reason ?? <span className="text-slate-400">-</span>)}
                        {r.decide_note && <span className="text-slate-500"> · {r.status === 'rejected' ? '반려' : '처리'}: {r.decide_note}</span>}
                        {r.cancel_request_note && r.cancel_request_status !== 'done' && <span className="block text-amber-700">취소 요청 사유: {r.cancel_request_note}</span>}
                        {r.cancel_request_status === 'rejected' && r.cancel_request_reply && <span className="block text-slate-500">반려: {r.cancel_request_reply}</span>}
                      </td>
                      <td className="py-2 px-3 text-xs text-slate-500 tabular-nums whitespace-nowrap">{kst(r.created_at)}</td>
                      <td className="py-2 px-3 text-right whitespace-nowrap" onClick={e => e.stopPropagation()}>
                        {a.approve && <button onClick={() => approve(r)} disabled={busy}
                          className={btnCls('primary', 'sm', 'mr-1')}>승인</button>}
                        {a.proxy && <button onClick={() => proxy(r)} disabled={busy}
                          className="text-xs px-2.5 py-1 border border-violet-300 bg-violet-50 text-violet-700 rounded mr-1 hover:bg-violet-100 disabled:opacity-50">최종 전결</button>}
                        {a.reject && <button onClick={() => reject(r)} disabled={busy}
                          className={btnCls('danger', 'sm', 'mr-1')}>반려</button>}
                        {mine && r.status === 'requested' && !selfOnly && <span className="text-xs text-slate-500 mr-1.5">본인 건 결재 불가</span>}
                        {a.cancel && <button onClick={() => cancel(r)} disabled={busy}
                          className="text-xs px-2.5 py-1 border border-slate-400 rounded hover:bg-slate-50 disabled:opacity-50">신청 취소</button>}
                        {a.cancel_approved && <button onClick={() => cancelApproved(r)} disabled={busy}
                          className={`text-xs px-2.5 py-1 rounded disabled:opacity-50 ${a.cancel_request_reject ? 'bg-slate-900 text-white hover:bg-slate-700 mr-1' : 'border border-slate-400 hover:bg-slate-50'}`}>승인 취소</button>}
                        {a.cancel_request_reject && <button onClick={() => rejectCancelRequest(r)} disabled={busy}
                          className={btnCls('danger', 'sm')}>요청 반려</button>}
                        {a.cancel_request && <button onClick={() => requestCancel(r)} disabled={busy}
                          className="text-xs px-2.5 py-1 border border-slate-400 rounded hover:bg-slate-50 disabled:opacity-50">취소 요청</button>}
                        {a.cancel_request_withdraw && <button onClick={() => withdrawCancelRequest(r)} disabled={busy}
                          className="text-xs px-2.5 py-1 border border-slate-400 rounded hover:bg-slate-50 disabled:opacity-50">요청 철회</button>}
                      </td>
                    </tr>
                    {isOpen && (
                      <tr className="bg-slate-50/70 border-b border-slate-200">
                        <td colSpan={8} className="py-2.5 pl-10 pr-4">
                          <History r={r} roster={r.roster ?? roster} stepsReady={!!data?.stepsReady} />
                        </td>
                      </tr>
                    )}
                  </Fragment>
                )
              })}
              {!shown.length && (
                <tr><td colSpan={8} className="py-10 text-center text-slate-500 text-sm">조건에 맞는 휴가가 없습니다.</td></tr>
              )}
            </tbody>
          </table>
        )}
      </div>
      <p className="text-xs text-slate-500 mt-2">
        머리줄을 누르면 그 항목으로 정렬됩니다(다시 누르면 반대 순서, 세 번째는 기본 순서 — {selfOnly ? '진행 중 → 최신 신청순' : '내 차례 → 진행 중 → 최신 신청순'}).
        {sort.key && <button type="button" onClick={reset} className="ml-1.5 underline text-slate-700 hover:text-slate-900">기본 순서로</button>}
        {' '}행을 누르면 단계별 결재 이력이 펼쳐집니다. 상위 결재 = 상위 단계 권한자가 하위 단계를 함께 처리 · 자동 통과 = 신청자 본인 단계 이하 ·
        신청자 전결 = 신청할 때 넘긴 단계 · 전결 = 최종 결재자 부재 시 바로 앞 단계 결재자가 처리. 같은 사람이 맡은 단계는 한 칸으로 보입니다.
      </p>
      {askDlg.node}
    </div>
  )
}

// 한 머리 칸에 두 기준(기간 · 일수)을 두는 작은 정렬 버튼 — SortTh 와 같은 표시
function SortBtn<K extends string>({ k, sort, onSort, children }: { k: K; sort: { key: K | null; dir: 'asc' | 'desc' }; onSort: (k: K) => void; children: React.ReactNode }) {
  const on = sort.key === k
  return (
    <button type="button" onClick={() => onSort(k)} title="눌러서 정렬" aria-pressed={on}
      className="inline-flex items-center gap-1 font-bold hover:underline">
      {children}
      <span className={on ? '' : 'opacity-40'}>{on ? (sort.dir === 'asc' ? '▲' : '▼') : '⇅'}</span>
    </button>
  )
}

function History({ r, roster, stepsReady }: { r: Row; roster: ApproverRoster; stepsReady: boolean }) {
  const pending = r.status === 'requested' ? r.current_step : null
  return (
    <div className="text-xs leading-7 text-slate-800">
      <div><b className="inline-block w-12 text-slate-600">신청</b>{r.employee?.name} · {kst(r.created_at, true)}
        {r.reason && <> · 사유 &ldquo;{r.reason}&rdquo;</>}
      </div>
      {r.applicant_balance?.managed && (
        <div><b className="inline-block w-12 text-slate-600">잔여</b>
          기본 {r.applicant_balance.remainBase} · 보상 {r.applicant_balance.remainComp}
          {r.applicant_balance.over > 0
            ? <span className="text-red-600 font-semibold"> · 이미 초과 {r.applicant_balance.over}일</span>
            : <span> · 합계 {r.applicant_balance.remainTotal}일</span>}
          {['annual', 'half_am', 'half_pm', 'sick'].includes(r.leave_type) && (() => {
            const after = Math.round((r.applicant_balance!.remainTotal - r.applicant_balance!.over - r.days) * 10) / 10
            return <span className={after < 0 ? 'text-red-600 font-semibold' : 'text-slate-600'}> → 이 신청 승인 시 {after < 0 ? `초과 ${-after}일` : `잔여 ${after}일`}</span>
          })()}
        </div>
      )}
      {stepsReady && stageList(roster, r.steps).map(g => {
        // 화면 단계(2026-12-30) — 같은 사람이 맡은 단계는 한 줄, 마지막은 '최종'
        const st = stageStep(g, r.steps)
        const row = r.steps.find(x => x.step === st)
        const key = g.steps.join('')
        if (row) {
          const up = row.action === 'approve' && (row.actor_level ?? st) > st
          return (
            <div key={key}><b className="inline-block w-12 text-slate-600">{g.label}</b>
              {row.action === 'auto' || row.action === 'skip' ? `${STEP_ACTION_LABEL[row.action]}` : `${row.actor_name ?? ''} ${up ? '상위 결재' : STEP_ACTION_LABEL[row.action]}`}
              {' · '}{kst(row.created_at, true)}
              {row.note && <span className="text-slate-600"> · 사유 &ldquo;{row.note}&rdquo;</span>}
            </div>
          )
        }
        if (pending && g.steps.includes(pending)) {
          const lv = turnLevel(pending, roster, r.employee_id)
          const names = lv ? roster[lv].filter(p => p.id !== r.employee_id).map(p => `${p.name}${p.position ? ` ${p.position}` : ''}`) : []
          const deputy = roster[2].filter(p => p.id !== r.employee_id).map(p => p.name)
          return (
            <div key={key}><b className="inline-block w-12 text-slate-600">{g.label}</b>
              <span className="text-amber-700 font-semibold">대기</span>
              {names.length ? ` — 결재자: ${names.join(' · ')}${names.length > 1 ? ' (한 명만 처리)' : ''}` : ' — 지정된 결재자가 없습니다'}
              {g.steps.includes(3) && pending === 3 && deputy.length > 0 && <span className="text-slate-500"> · 부재 시 {deputy.join(' · ')} 전결</span>}
            </div>
          )
        }
        return <div key={key} className="text-slate-400"><b className="inline-block w-12">{g.label}</b>-</div>
      })}
      {r.status !== 'requested' && (
        <div><b className="inline-block w-12 text-slate-600">결과</b>
          {progressLabel(r.status, r.steps, stepsReady, roster)}{r.decided_by_name ? ` · ${r.decided_by_name}` : ''} · {kst(r.decided_at, true)}
          {r.decide_note && <span className="text-slate-600"> · 사유 &ldquo;{r.decide_note}&rdquo;</span>}
        </div>
      )}
    </div>
  )
}
