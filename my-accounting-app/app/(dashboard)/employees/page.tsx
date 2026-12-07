'use client'

import { useCallback, useEffect, useState } from 'react'
import { GROUP_KEYS, type Permissions } from '@/lib/permissions'
import PermissionPanel, { type PermEmp } from './permission-panel'
import StorageUsageCard from '@/components/attachments/StorageUsageCard'
import CardViewLogCard from '@/components/customer-cards/card-view-log'
import ResignDialog from './resign-dialog'
import { dDay, resignState } from '@/lib/resign'

import { btnCls, fieldBox } from '@/components/ui/kit'
import { useAskDialog } from '@/components/ui/ask-dialog'
import { confirmDialog } from '@/components/ui/confirm-dialog'
// 계정 관리 (2026-12-01 '직원 · 계정 · 권한'에서 이름 변경) — 인사·총무 수정 권한. 권한 편집은 마스터만
// 직원 등록 시 로그인 계정(ID 방식)을 함께 발급한다. 목록에서 수정·삭제·비번 재설정·권한 편집.

interface Emp extends PermEmp {
  phone: string | null
  work_phone?: string | null     // 업무용 핸드폰 (205) — 발주서 발주자 연락처
  hire_date: string | null
  birth_date: string | null
  role: 'sales' | 'manager' | 'admin'
  is_active: boolean
  auth_user_id: string | null
  created_at?: string | null
  // 퇴사 처리 (210)
  resign_date?: string | null
  resign_status?: 'draft' | 'done' | null
  resign_step?: number | null
  resign_due?: number            // 노무 체크 기한 3일 안 · 지남 건수
  has_records?: boolean          // 업무 기록 있음 → 삭제 대신 퇴사 처리
}

// 목록 순서 (2026-12-01 사용자 요청): 재직 → 퇴사 예정(210) → 비활성, 그 안에서 입사일 오래된 순. 입사일이 없으면 맨 아래에 등록(생성)일 순.
const rank = (e: Emp) => (!e.is_active ? 2 : e.resign_date ? 1 : 0)
const byHire = (a: Emp, b: Emp) =>
  rank(a) - rank(b)
  || Number(!a.hire_date) - Number(!b.hire_date)
  || (a.hire_date ?? '').localeCompare(b.hire_date ?? '')
  || (a.created_at ?? '').localeCompare(b.created_at ?? '')
  || a.name.localeCompare(b.name, 'ko')

const TEAMS = ['영업팀', '영업지원팀', '경영지원팀']
const EMPTY = { name: '', team: '', position: '', phone: '', work_phone: '', hire_date: '', birth_date: '', role: 'sales', login_id: '', password: '' }

const permSummary = (e: Emp) => {
  if (e.is_master) return '마스터 (전 영역)'
  const p = (e.permissions ?? {}) as Permissions
  const edit = GROUP_KEYS.filter(k => p[k] === 'edit').length
  const view = GROUP_KEYS.filter(k => p[k] === 'view').length
  if (!edit && !view) return '없음'
  return `수정 ${edit} · 조회 ${view}`
}

export default function EmployeesPage() {
  const askDlg = useAskDialog()   // 브라우저 기본 입력 창 대신 화면 안의 창 (2026-12-07)
  const [rows, setRows] = useState<Emp[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [msg, setMsg] = useState<string | null>(null)
  const [form, setForm] = useState({ ...EMPTY })
  const [showForm, setShowForm] = useState(false)
  const [busy, setBusy] = useState(false)
  const [editId, setEditId] = useState<string | null>(null)
  const [edit, setEdit] = useState({ name: '', team: '', position: '', phone: '', work_phone: '', hire_date: '', birth_date: '', login_id: '' })
  const [birthdayReady, setBirthdayReady] = useState(true)
  const [leaveLevelReady, setLeaveLevelReady] = useState(false)   // 휴가 결재 단계(204)
  const [cardViewReady, setCardViewReady] = useState(false)       // 고객 카드 정보 보기(122)
  const [workPhoneReady, setWorkPhoneReady] = useState(false)     // 업무용 핸드폰(205)
  const [selected, setSelected] = useState<Set<string>>(new Set())
  const [meInfo, setMeInfo] = useState<{ employeeId: string | null; isMaster: boolean; canEdit: boolean }>({ employeeId: null, isMaster: false, canEdit: false })
  const [permReady, setPermReady] = useState(true)
  const [permTarget, setPermTarget] = useState<Emp | null>(null)
  const [resignReady, setResignReady] = useState(false)          // 퇴사 처리(210)
  const [resignId, setResignId] = useState<string | null>(null)
  const today = new Date(Date.now() + 9 * 3600_000).toISOString().slice(0, 10)

  const flash = (m: string) => { setMsg(m); setTimeout(() => setMsg(null), 4000) }

  const load = useCallback(async () => {
    setLoading(true); setError(null)
    const res = await fetch('/api/employees')
    const json = await res.json()
    if (!res.ok) setError(json.error ?? '조회 실패')
    else {
      setRows([...(json.employees as Emp[])].sort(byHire))
      setResignReady(json.resignReady === true)
      if (json.me) setMeInfo(json.me)
      setPermReady(json.permissionsReady !== false); setBirthdayReady(json.birthdayReady !== false)
      setLeaveLevelReady(json.leaveLevelReady === true); setCardViewReady(json.cardViewReady === true); setWorkPhoneReady(json.workPhoneReady === true)
    }
    setSelected(new Set())
    setLoading(false)
  }, [])
  useEffect(() => { load() }, [load])

  const post = async (body: Record<string, unknown>) => {
    setBusy(true)
    const res = await fetch('/api/employees', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
    })
    const json = await res.json().catch(() => ({}))
    setBusy(false)
    if (!res.ok) { flash(json.error ?? '실패'); return false }
    return true
  }

  const create = async () => {
    if (!form.name.trim()) { flash('이름을 입력하세요.'); return }
    if (form.login_id && !form.password) { flash('계정을 발급하려면 비밀번호도 입력하세요.'); return }
    const { work_phone, ...rest } = form
    if (await post({ action: 'create', ...rest, ...(workPhoneReady ? { work_phone } : {}) })) {
      flash('직원 등록 완료' + (form.login_id ? ' (로그인 계정 발급됨)' : ''))
      setForm({ ...EMPTY }); setShowForm(false); load()
    }
  }

  const startEdit = (r: Emp) => {
    setEditId(r.id)
    setEdit({
      name: r.name, team: r.team ?? '', position: r.position ?? '',
      phone: r.phone ?? '', work_phone: r.work_phone ?? '', hire_date: r.hire_date ?? '', birth_date: r.birth_date ?? '', login_id: r.login_id ?? '',
    })
  }
  const saveEdit = async () => {
    if (!editId) return
    const { work_phone, ...rest } = edit
    if (await post({ action: 'update', id: editId, ...rest, ...(workPhoneReady ? { work_phone } : {}) })) {
      flash('수정 완료'); setEditId(null); load()
    }
  }

  const resetPassword = async (r: Emp) => {
    const issuing = !r.auth_user_id
    const pw = await askDlg.ask(issuing
      ? { title: '로그인 계정 발급', desc: `${r.name} 님의 로그인 계정(ID: ${r.login_id})을 발급합니다.`, label: '초기 비밀번호', required: true, confirmLabel: '발급' }
      : { title: '비밀번호 재설정', desc: `${r.name} 님의 새 비밀번호를 정합니다. 본인에게 따로 알려 주세요.`, label: '새 비밀번호', required: true, confirmLabel: '재설정' })
    if (!pw) return
    if (await post({ action: 'set_password', id: r.id, password: pw })) {
      flash(issuing ? '로그인 계정이 발급되었습니다.' : '비밀번호가 재설정되었습니다.')
      load()
    }
  }

  const remove = async (r: Emp) => {
    if (!(await confirmDialog(`${r.name} 님을 완전히 삭제할까요?\n로그인 계정과 거래처 담당 배정이 함께 삭제되며 되돌릴 수 없습니다.\n(퇴사 처리는 삭제 대신 '비활성화'를 권장합니다)`))) return
    if (await post({ action: 'delete', id: r.id })) { flash('삭제되었습니다.'); load() }
  }

  const toggleSelect = (id: string) => setSelected(prev => {
    const n = new Set(prev)
    if (n.has(id)) { n.delete(id) } else { n.add(id) }
    return n
  })
  // 업무 기록이 있는 직원은 삭제 대상에서 뺀다 (210 — 퇴사 처리로)
  const deletable = rows.filter(r => !(resignReady && r.has_records))
  const allSelected = deletable.length > 0 && deletable.every(r => selected.has(r.id))
  const toggleSelectAll = () => setSelected(allSelected ? new Set() : new Set(deletable.map(r => r.id)))

  const bulkRemove = async () => {
    if (!selected.size) return
    const names = rows.filter(r => selected.has(r.id)).map(r => r.name).slice(0, 8).join(', ')
    if (!(await confirmDialog(`선택한 ${selected.size}명을 완전히 삭제할까요?\n(${names}${selected.size > 8 ? ' 외' : ''})\n로그인 계정과 거래처 담당 배정이 함께 삭제되며 되돌릴 수 없습니다.\n(퇴사 처리는 삭제 대신 '비활성화'를 권장합니다)`))) return
    setBusy(true)
    const res = await fetch('/api/employees', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'bulk_delete', ids: Array.from(selected) }),
    })
    const json = await res.json().catch(() => ({}))
    setBusy(false)
    if (!res.ok) { flash(json.error ?? '삭제 실패'); return }
    flash(`${json.deleted}명 삭제됨${json.skipped_self ? ' (본인 계정은 제외됨)' : ''}`)
    load()
  }

  const inp = 'w-full border border-slate-400 rounded px-2 py-1 text-xs'

  return (
    <div className="w-full">
      <h1 className="text-2xl font-bold text-slate-900">계정 관리</h1>
      <p className="text-sm mt-1 text-slate-600">
        직원 등록 시 로그인 계정(ID 방식)이 함께 발급됩니다. 권한은 마스터 계정이 직원별로
        영역(그룹)마다 없음 / 조회 / 수정을 지정합니다 — 권한 버튼.
      </p>
      {!permReady && (
        <div className="my-3 px-4 py-2.5 bg-amber-50 text-amber-800 text-sm rounded-lg">
          109 마이그레이션(직원 권한)이 아직 적용되지 않았습니다. 적용 전에는 레거시 등급(직원/중간 관리자/전체 관리자)으로 동작합니다.
        </div>
      )}

      {msg && <div className="my-3 px-4 py-2.5 bg-slate-900 text-white text-sm rounded-lg">{msg}</div>}
      {error && <div className="my-3 px-4 py-2.5 bg-red-50 text-red-700 text-sm rounded-lg">{error}</div>}

      {leaveLevelReady && !loading && <LeaveApprovalLine rows={rows} />}
      {meInfo.isMaster && <StorageUsageCard />}
      {meInfo.isMaster && <CardViewLogCard />}

      {resignReady && !loading && (() => {
        const active = rows.filter(r => r.is_active && !r.resign_date)
        const leaving = rows.filter(r => r.is_active && r.resign_date)
        const gone = rows.filter(r => !r.is_active)
        const due = rows.filter(r => (r.resign_due ?? 0) > 0)
        const Card = ({ label, value, hint, tone }: { label: string; value: string; hint: string; tone: string }) => (
          <div className="bg-white border border-slate-300 rounded-xl px-3.5 py-2.5">
            <div className="text-xs font-bold text-slate-700">{label}</div>
            <div className={`text-xl font-extrabold tabular-nums ${tone}`}>{value}</div>
            <div className="text-xs text-slate-500 truncate" title={hint}>{hint}</div>
          </div>
        )
        return (
          <div className="grid grid-cols-2 lg:grid-cols-4 gap-2 mt-4">
            <Card label="재직" value={`${active.length}명`} hint={`로그인 계정 ${active.filter(r => r.auth_user_id).length} · 계정 없음 ${active.filter(r => !r.auth_user_id).length}`} tone="text-slate-900" />
            <Card label="퇴사 예정" value={`${leaving.length}명`} tone="text-amber-600"
              hint={leaving.map(r => `${r.name} ${r.resign_date?.slice(5).replace('-', '/')}${r.resign_status === 'done' ? ' 확정' : ''}`).join(' · ') || '없음'} />
            <Card label="정산 기한 임박" value={`${due.length}명`} tone={due.length ? 'text-red-600' : 'text-slate-900'}
              hint={due.length ? due.map(r => r.name).join(' · ') : '금품 청산 · 4대보험 신고 3일 안'} />
            <Card label="퇴사 · 비활성" value={`${gone.length}명`} hint="기록 보존 (3년)" tone="text-slate-600" />
          </div>
        )
      })()}

      <div className="flex justify-end items-center gap-2 my-4">
        {selected.size > 0 && (
          <button onClick={bulkRemove} disabled={busy}
            className={btnCls('danger', 'md')}>
            선택 {selected.size}명 삭제
          </button>
        )}
        <button onClick={() => setShowForm(s => !s)}
          className={btnCls('primary', 'md')}>
          {showForm ? '입력 닫기' : '+ 직원 등록'}
        </button>
      </div>

      {showForm && (
        <div className="bg-white border border-slate-300 rounded-xl p-4 mb-4">
          <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
            {([
              ['name', '이름 *', 'text'], ['team', '팀', 'text'], ['position', '직급', 'text'],
              ['work_phone', '업무용 핸드폰 (발주서에 기재)', 'text'], ['phone', '개인 연락처', 'text'],
              ['hire_date', '입사일', 'date'], ['birth_date', '생일', 'date'],
              ['login_id', '로그인 ID (영문·숫자)', 'text'], ['password', '초기 비밀번호', 'text'],
            ] as const).map(([k, label, type]) => (
              <div key={k}>
                <label className="block text-xs text-slate-600 font-semibold mb-1">{label}</label>
                <input type={type} value={form[k]} list={k === 'team' ? 'team-list' : undefined}
                  onChange={e => setForm(f => ({ ...f, [k]: e.target.value }))}
                  className={fieldBox()} />
              </div>
            ))}
            <datalist id="team-list">{TEAMS.map(t => <option key={t} value={t} />)}</datalist>
          </div>
          <div className="flex justify-between items-center mt-3">
            <p className="text-xs text-slate-500">
              ID를 비우면 담당 배정용 직원으로만 등록됩니다(로그인 불가, 나중에 발급 가능).
              비밀번호는 인증 서버 최소 기준(6자)만 넘으면 됩니다. 권한은 등록 후 권한 버튼에서 지정합니다(기본 없음).
            </p>
            <button onClick={create} disabled={busy}
              className={btnCls('primary', 'md')}>
              등록
            </button>
          </div>
        </div>
      )}

      <div className="bg-white border border-slate-300 rounded-xl overflow-x-auto">
        {loading ? <div className="text-center py-16 text-slate-500">로딩 중...</div> : (
          <table className="w-full text-sm min-w-[960px]">
            <thead>
              <tr className="bg-slate-50 text-slate-600 text-xs border-b border-slate-300">
                <th className="py-2 px-3 w-8">
                  <input type="checkbox" checked={allSelected} onChange={toggleSelectAll} />
                </th>
                <th className="py-2 px-3 text-left font-medium">이름</th>
                <th className="py-2 px-3 text-left font-medium">팀/직급</th>
                <th className="py-2 px-3 text-left font-medium">연락처 <span className="font-normal text-slate-500">업무 · 개인</span></th>
                <th className="py-2 px-3 text-left font-medium">로그인 ID</th>
                <th className="py-2 px-3 text-left font-medium">권한</th>
                <th className="py-2 px-3 text-left font-medium">입사일</th>
                <th className="py-2 px-3 text-left font-medium">생일</th>
                <th className="py-2 px-3 text-left font-medium">상태</th>
                <th className="py-2 px-3 text-right font-medium w-56"></th>
              </tr>
            </thead>
            <tbody>
              {rows.map(r => editId === r.id ? (
                <tr key={r.id} className="border-b border-slate-200 bg-blue-50/40">
                  <td className="py-2 px-3"></td>
                  <td className="py-2 px-3"><input value={edit.name} onChange={e => setEdit(s => ({ ...s, name: e.target.value }))} className={inp} /></td>
                  <td className="py-2 px-3">
                    <div className="flex gap-1">
                      <input value={edit.team} list="team-list" onChange={e => setEdit(s => ({ ...s, team: e.target.value }))} placeholder="팀" className={inp} />
                      <input value={edit.position} onChange={e => setEdit(s => ({ ...s, position: e.target.value }))} placeholder="직급" className={inp} />
                    </div>
                  </td>
                  <td className="py-2 px-3">
                    <div className="flex flex-col gap-1">
                      <input value={edit.work_phone} disabled={!workPhoneReady} title={workPhoneReady ? '업무용 핸드폰 — 발주서 발주자 연락처' : '205 마이그레이션 실행 후 입력 가능'}
                        onChange={e => setEdit(s => ({ ...s, work_phone: e.target.value }))} placeholder="업무용" className={inp} />
                      <input value={edit.phone} onChange={e => setEdit(s => ({ ...s, phone: e.target.value }))} placeholder="개인" className={inp} />
                    </div>
                  </td>
                  <td className="py-2 px-3"><input value={edit.login_id} onChange={e => setEdit(s => ({ ...s, login_id: e.target.value }))} className={inp} /></td>
                  <td className="py-2 px-3 text-xs text-slate-500">{permSummary(r)}</td>
                  <td className="py-2 px-3"><input type="date" value={edit.hire_date} onChange={e => setEdit(s => ({ ...s, hire_date: e.target.value }))} className={inp} /></td>
                  <td className="py-2 px-3"><input type="date" value={edit.birth_date} disabled={!birthdayReady} title={birthdayReady ? '' : '203 마이그레이션 실행 후 입력 가능'} onChange={e => setEdit(s => ({ ...s, birth_date: e.target.value }))} className={inp} /></td>
                  <td className="py-2 px-3"></td>
                  <td className="py-2 px-3 text-right whitespace-nowrap">
                    <button onClick={saveEdit} disabled={busy} className={btnCls('primary', 'sm', 'mr-1')}>저장</button>
                    <button onClick={() => setEditId(null)} className="text-xs px-2 py-1 border border-slate-400 rounded">취소</button>
                  </td>
                </tr>
              ) : (
                <tr key={r.id} className={`border-b border-slate-200 ${r.is_active ? '' : 'opacity-45'} ${selected.has(r.id) ? 'bg-red-50/40' : ''}`}>
                  <td className="py-2 px-3">
                    <input type="checkbox" checked={selected.has(r.id)} onChange={() => toggleSelect(r.id)}
                      disabled={resignReady && r.has_records} title={resignReady && r.has_records ? '업무 기록이 있어 삭제 대상이 아닙니다' : ''} />
                  </td>
                  <td className="py-2 px-3 font-semibold">{r.name}</td>
                  <td className="py-2 px-3 text-slate-700">{[r.team, r.position].filter(Boolean).join(' · ') || '-'}</td>
                  <td className="py-2 px-3 text-slate-700 text-xs leading-5 whitespace-nowrap">
                    <div><span className="text-xs text-violet-600 font-semibold mr-1">업무</span>{r.work_phone ?? <span className="text-slate-400">-</span>}</div>
                    <div><span className="text-xs text-slate-500 font-semibold mr-1">개인</span>{r.phone ?? <span className="text-slate-400">-</span>}</div>
                  </td>
                  <td className="py-2 px-3">
                    {r.login_id
                      ? <>
                          <span className="text-slate-900 font-mono text-xs">{r.login_id}</span>
                          {!r.auth_user_id && (
                            <span className="ml-1 px-1.5 py-0.5 rounded text-xs bg-amber-50 text-amber-700">계정 미발급</span>
                          )}
                        </>
                      : <span className="text-slate-500 text-xs">미발급</span>}
                  </td>
                  <td className="py-2 px-3 whitespace-nowrap">
                    <button onClick={() => setPermTarget(r)} disabled={!permReady}
                      className={`text-xs px-2 py-1 rounded border ${r.is_master ? 'border-slate-900 bg-slate-900 text-white' : 'border-slate-400 hover:bg-slate-50'}`}>
                      {permSummary(r)}
                    </button>
                    {r.can_approve && !r.is_master && <span className="ml-1 px-1.5 py-0.5 rounded text-xs bg-blue-50 text-blue-700">승인</span>}
                    {r.leave_approve_level && <span className="ml-1 px-1.5 py-0.5 rounded text-xs bg-violet-50 text-violet-700">휴가 {r.leave_approve_level}차</span>}
                    {r.employment_type === 'parttime' && <span className="ml-1 px-1.5 py-0.5 rounded text-xs bg-amber-50 text-amber-700">아르바이트{r.work_end ? ` ~${r.work_end}` : ''}</span>}
                  </td>
                  <td className="py-2 px-3 tabular-nums text-slate-600 text-xs">{r.hire_date ?? '-'}</td>
                  <td className="py-2 px-3 tabular-nums text-slate-600 text-xs">{r.birth_date ?? '-'}</td>
                  <td className="py-2 px-3">
                    {(() => {
                      const st = resignState(r, today)
                      if (st === 'leaving') return (
                        <span className="px-2 py-0.5 rounded text-xs font-semibold bg-amber-100 text-amber-800 whitespace-nowrap">
                          퇴사 예정 {r.resign_date!.slice(5).replace('-', '/')} · D-{dDay(r.resign_date!, today)}{r.resign_status === 'done' ? ' · 확정' : ''}
                        </span>
                      )
                      if (st === 'passed') return (
                        <span className="px-2 py-0.5 rounded text-xs font-semibold bg-red-100 text-red-700 whitespace-nowrap"
                          title="퇴사일이 지나 로그인은 막혔습니다. 퇴사 처리를 확정하면 비활성으로 넘어갑니다.">
                          퇴사일 지남 · {r.resign_status === 'done' ? '정리 중' : '미확정'}
                        </span>
                      )
                      return (
                        <span className={`px-2 py-0.5 rounded text-xs font-semibold whitespace-nowrap ${r.is_active ? 'bg-green-100 text-green-700' : 'bg-slate-100 text-slate-600'}`}>
                          {r.is_active ? '재직' : r.resign_date ? `퇴사 ${r.resign_date}` : '비활성'}
                        </span>
                      )
                    })()}
                  </td>
                  <td className="py-2 px-3 text-right whitespace-nowrap">
                    <button onClick={() => startEdit(r)} className="text-xs px-2 py-1 border border-slate-400 rounded mr-1 hover:bg-slate-50">수정</button>
                    {r.auth_user_id ? (
                      <button onClick={() => resetPassword(r)} disabled={busy}
                        className="text-xs px-2 py-1 border border-slate-400 rounded mr-1 hover:bg-slate-50">비번</button>
                    ) : r.login_id ? (
                      <button onClick={() => resetPassword(r)} disabled={busy}
                        title="ID는 있으나 로그인 계정이 아직 발급되지 않았습니다"
                        className="text-xs px-2 py-1 border border-amber-300 text-amber-700 rounded mr-1 hover:bg-amber-50">계정 발급</button>
                    ) : null}
                    {resignReady && meInfo.canEdit && r.is_active && !r.resign_status && (
                      <button onClick={() => setResignId(r.id)} className="text-xs px-2 py-1 border border-slate-400 rounded mr-1 hover:bg-slate-50">퇴사 처리</button>
                    )}
                    {resignReady && r.resign_status && (
                      <button onClick={() => setResignId(r.id)}
                        className={r.is_active && r.resign_status === 'draft' ? btnCls('primary', 'sm', 'mr-1') : 'text-xs px-2 py-1 border border-slate-400 rounded mr-1 hover:bg-slate-50'}>
                        {!r.is_active ? '퇴사 기록' : r.resign_status === 'draft' ? `퇴사 처리 계속 (${r.resign_step ?? 1}/4)` : '퇴사 기록 · 체크'}
                      </button>
                    )}
                    {resignReady && meInfo.canEdit && r.is_active && r.resign_status && (
                      <button disabled={busy} className="text-xs px-2 py-1 border border-slate-400 rounded mr-1 hover:bg-slate-50"
                        onClick={async () => {
                          const note = await askDlg.ask({ title: '퇴사 예정 취소', desc: `${r.name} 님의 퇴사 예정을 취소합니다. 퇴사일이 지워지고 로그인은 그대로 유지됩니다.`, label: '사유', required: true, multiline: true, confirmLabel: '예정 취소' })
                          if (!note?.trim()) return
                          setBusy(true)
                          const res = await fetch('/api/employees/resign', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action: 'cancel_plan', employee_id: r.id, note: note.trim() }) })
                          const j = await res.json().catch(() => ({}))
                          setBusy(false)
                          if (!res.ok) { flash(j.error ?? '실패'); return }
                          flash('퇴사 예정을 취소했습니다.'); load()
                        }}>예정 취소</button>
                    )}
                    <button disabled={busy}
                      onClick={async () => {
                        const act = r.is_active ? 'deactivate' : 'reactivate'
                        if (r.is_active && !(await confirmDialog(`${r.name} 님을 비활성화할까요? 로그인이 차단됩니다 (이력 유지).`))) return
                        if (await post({ action: act, id: r.id })) { flash(r.is_active ? '비활성화됨' : '재활성화됨'); load() }
                      }}
                      className="text-xs px-2 py-1 border border-slate-400 rounded mr-1 hover:bg-slate-50">
                      {r.is_active ? '비활성화' : '재활성화'}
                    </button>
                    <button onClick={() => remove(r)} disabled={busy || (resignReady && r.has_records)}
                      title={resignReady && r.has_records ? '업무 기록(근태 · 휴가 · 연차 · 업무일지 · 담당)이 있어 삭제할 수 없습니다 — 퇴사 처리를 쓰세요' : ''}
                      className={btnCls('danger', 'sm')}>삭제</button>
                  </td>
                </tr>
              ))}
              {!rows.length && <tr><td colSpan={10} className="text-center py-12 text-slate-500 text-sm">등록된 직원이 없습니다.</td></tr>}
            </tbody>
          </table>
        )}
      </div>

      {resignId && (
        <ResignDialog employeeId={resignId} onClose={() => { setResignId(null); load() }}
          onChanged={m => { if (m) flash(m) }} />
      )}

      {permTarget && (
        <PermissionPanel
          emp={permTarget}
          others={rows.filter(r => r.id !== permTarget.id)}
          canEdit={meInfo.isMaster}
          leaveLevelReady={leaveLevelReady}
          cardViewReady={cardViewReady}
          onClose={() => setPermTarget(null)}
          onSaved={() => { setPermTarget(null); flash('권한이 저장되었습니다.'); load() }}
        />
      )}
      {askDlg.node}
    </div>
  )
}

// 현재 휴가 결재선 요약 (204, 2026-11-04) — 단계별 지정자 + 비어 있는 단계 경고. 지정은 권한 버튼(마스터)
function LeaveApprovalLine({ rows }: { rows: Emp[] }) {
  const active = rows.filter(r => r.is_active !== false)
  const at = (l: number) => active.filter(r => r.leave_approve_level === l)
  const missing = [1, 2, 3].filter(l => !at(l).length)
  const tone: Record<number, string> = { 1: 'bg-sky-50 text-sky-800', 2: 'bg-violet-50 text-violet-800', 3: 'bg-pink-50 text-pink-800' }
  return (
    <div className="bg-white border border-slate-300 rounded-xl px-4 py-3 mt-4">
      <div className="flex items-center gap-x-5 gap-y-1.5 flex-wrap text-sm">
        <span className="font-bold text-slate-900">휴가 결재선</span>
        {[3, 2, 1].map(l => (
          <span key={l} className="flex items-center gap-1.5">
            <b className="text-xs text-slate-600">{l}차</b>
            {at(l).length
              ? at(l).map(r => <span key={r.id} className={`px-2 py-0.5 rounded-full text-xs ${tone[l]}`}>{r.name}{r.position ? ` ${r.position}` : ''}</span>)
              : <span className="text-xs text-slate-500">없음</span>}
          </span>
        ))}
      </div>
      {missing.length > 0 && (
        <p className="text-xs text-amber-700 mt-1.5">
          {missing.join(' · ')}차 권한자가 없습니다.
          {missing.includes(3) ? ' 3차가 없으면 모든 휴가가 2차 전결로만 끝납니다.' : ' 그 단계는 다음 상위 단계 권한자 차례로 넘어갑니다.'}
          {' '}권한 버튼에서 휴가 결재 단계를 지정하세요(마스터 계정).
        </p>
      )}
    </div>
  )
}
