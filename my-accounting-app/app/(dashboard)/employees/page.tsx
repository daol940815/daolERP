'use client'

import { Fragment, useCallback, useEffect, useMemo, useState } from 'react'
import { GROUP_KEYS, type Permissions } from '@/lib/permissions'
import PermissionPanel, { type PermEmp } from './permission-panel'
import StorageUsageCard from '@/components/attachments/StorageUsageCard'
import CardViewLogCard from '@/components/customer-cards/card-view-log'
import ResignDialog from './resign-dialog'
import { LeaveLinesCard, LeaveLinesManager, useLeaveLines } from './leave-lines'
import { needsLine } from '@/lib/leave-lines'
import { dDay, resignState } from '@/lib/resign'

import { btnCls, chipCls, fieldBox } from '@/components/ui/kit'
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
  company?: 'daol' | 'yoalab'    // 소속 법인 (213)
  leave_line_id?: string | null  // 휴가 결재선 (215)
  usage?: { vendors: number; consults: number; journals: number; last: string | null }   // 계정 없음 탭 '쓰인 곳'
}

// 분류 (2026-12-21 사용자 결정 — 시안 docs/mockups/계정관리_분류_시안.html)
// 탭: 직원 | 마스터 | 아르바이트 | 계정 없음 | 퇴사. 한 사람은 먼저 걸리는 탭 하나에만: 퇴사 → 아르바이트 → 마스터 → 계정 없음 → 직원.
// 직원 탭은 법인(다올커머스 → 요아럽 자회사) → 팀(영업팀 → 영업지원팀 → 경영지원팀 → 그 밖 → 팀 미지정) 묶음. 퇴사 예정자는 직원 탭(원래 팀) 노란 줄.
type Tab = 'staff' | 'master' | 'parttime' | 'nologin' | 'gone'
const TAB_LABEL: Record<Tab, string> = { staff: '직원', master: '마스터', parttime: '아르바이트', nologin: '계정 없음', gone: '퇴사' }
const tabOf = (e: Emp): Tab => (!e.is_active ? 'gone' : e.employment_type === 'parttime' ? 'parttime' : e.is_master ? 'master' : !e.auth_user_id ? 'nologin' : 'staff')
const COMPANY_LABEL = { daol: '다올커머스', yoalab: '요아럽 (자회사)' } as const
const TAB_HINT: Record<Tab, string> = {
  staff: '재직 중인 정규 · 계약직(로그인 계정 있음). 법인 → 팀별로 묶고, 묶음 안은 입사일 순. 퇴사 예정자는 노란 줄로 원래 팀에 남습니다.',
  master: '마스터 계정 — 권한 편집 · 급여 · 퇴직연금 등 전 영역. 사장님 · ERP 총괄.',
  parttime: '아르바이트 — 근무 중 → 근무 예정 → 종료 순. 근무 조건 · 근무 기록 · 급여 정산은 아르바이트 관리 화면에서 합니다.',
  nologin: '로그인 계정 없이 이름만 있는 사람(거래처 엑셀 적재 때 들어온 상담자 등). "쓰인 곳"을 보고 직원이면 [계정 발급], 더 쓰지 않으면 [퇴사로 정리]. 기록이 없는 이름만 삭제할 수 있습니다.',
  gone: '퇴사 · 비활성 — 퇴사일 최신순. 근태 · 휴가 · 담당 이력은 3년 보존. 퇴사 기록 · 노무 체크를 이어서 볼 수 있습니다.',
}
const teamRank = (t: string | null) => { const i = TEAMS_ORDER.indexOf(t ?? ''); return i >= 0 ? i : t ? 50 : 99 }
const TEAMS_ORDER = ['영업팀', '영업지원팀', '경영지원팀']

// 목록 순서 (2026-12-01 사용자 요청): 재직 → 퇴사 예정(210) → 비활성, 그 안에서 입사일 오래된 순. 입사일이 없으면 맨 아래에 등록(생성)일 순.
const rank = (e: Emp) => (!e.is_active ? 2 : e.resign_date ? 1 : 0)
const byHire = (a: Emp, b: Emp) =>
  rank(a) - rank(b)
  || Number(!a.hire_date) - Number(!b.hire_date)
  || (a.hire_date ?? '').localeCompare(b.hire_date ?? '')
  || (a.created_at ?? '').localeCompare(b.created_at ?? '')
  || a.name.localeCompare(b.name, 'ko')

// 탭마다 정렬 — 화면 표와 엑셀 시트가 같은 순서
function sortTab(list: Emp[], t: Tab, today: string): Emp[] {
  if (t === 'staff') return [...list].sort((a, b) => Number((a.company ?? 'daol') === 'yoalab') - Number((b.company ?? 'daol') === 'yoalab')
    || teamRank(a.team) - teamRank(b.team) || (a.team ?? '').localeCompare(b.team ?? '', 'ko') || byHire(a, b))
  if (t === 'gone') return [...list].sort((a, b) => Number(!a.resign_date) - Number(!b.resign_date) || (b.resign_date ?? '').localeCompare(a.resign_date ?? '') || a.name.localeCompare(b.name, 'ko'))
  if (t === 'nologin') return [...list].sort((a, b) => a.name.localeCompare(b.name, 'ko'))
  if (t === 'parttime') {
    const st = (r: Emp) => (r.work_end && r.work_end < today ? 2 : r.work_start && r.work_start > today ? 1 : 0)
    return [...list].sort((a, b) => st(a) - st(b) || (a.work_start ?? '').localeCompare(b.work_start ?? '') || a.name.localeCompare(b.name, 'ko'))
  }
  return [...list].sort(byHire)
}

// 상태 글 — 화면 상태 칸과 같은 판정(엑셀용)
function statusText(e: Emp, today: string): string {
  if (!e.is_active) return e.resign_date ? `퇴사 ${e.resign_date}` : '비활성'
  if (e.resign_date) return e.resign_date < today ? `퇴사일 지남 (${e.resign_date}) · ${e.resign_status === 'done' ? '정리 중' : '미확정'}` : `퇴사 예정 ${e.resign_date}${e.resign_status === 'done' ? ' · 확정' : ''}`
  if (e.employment_type === 'parttime') return e.work_end && e.work_end < today ? '근무 종료' : e.work_start && e.work_start > today ? '근무 예정' : '근무 중'
  return '재직'
}

const TEAMS = ['영업팀', '영업지원팀', '경영지원팀']
const EMPTY = { name: '', company: 'daol', team: '', position: '', phone: '', work_phone: '', hire_date: '', birth_date: '', role: 'sales', login_id: '', password: '' }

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
  const [edit, setEdit] = useState({ name: '', company: 'daol', team: '', position: '', phone: '', work_phone: '', hire_date: '', birth_date: '', login_id: '' })
  const [companyReady, setCompanyReady] = useState(false)          // 소속 법인(213)
  const [tab, setTabState] = useState<Tab>(() => {
    if (typeof window === 'undefined') return 'staff'
    const t = new URLSearchParams(window.location.search).get('tab') as Tab | null
    return t && t in TAB_LABEL ? t : 'staff'
  })
  const setTab = (t: Tab) => {
    setTabState(t); setSelected(new Set()); setTeamF('all'); setCheckOnly(false)
    try { const u = new URL(window.location.href); if (t === 'staff') u.searchParams.delete('tab'); else u.searchParams.set('tab', t); window.history.replaceState(null, '', u.toString()) } catch { /* 주소 갱신 실패는 무시 */ }
  }
  const [companyF, setCompanyF] = useState<'all' | 'daol' | 'yoalab'>('all')
  const [teamF, setTeamF] = useState<string>('all')
  const [checkOnly, setCheckOnly] = useState(false)
  const [q, setQ] = useState('')
  const [birthdayReady, setBirthdayReady] = useState(true)
  const [leaveLevelReady, setLeaveLevelReady] = useState(false)   // 휴가 결재 단계(204)
  const [cardViewReady, setCardViewReady] = useState(false)       // 고객 카드 정보 보기(122)
  const [salaryManagerReady, setSalaryManagerReady] = useState(false)   // 급여 담당(214)
  const [workPhoneReady, setWorkPhoneReady] = useState(false)     // 업무용 핸드폰(205)
  const [selected, setSelected] = useState<Set<string>>(new Set())
  const [meInfo, setMeInfo] = useState<{ employeeId: string | null; isMaster: boolean; canEdit: boolean }>({ employeeId: null, isMaster: false, canEdit: false })
  const [permReady, setPermReady] = useState(true)
  const [permTarget, setPermTarget] = useState<Emp | null>(null)
  const [resignReady, setResignReady] = useState(false)          // 퇴사 처리(210)
  const [resignId, setResignId] = useState<string | null>(null)
  const [linesReady, setLinesReady] = useState(false)            // 휴가 결재선 부서별(215)
  const [linesOpen, setLinesOpen] = useState(false)
  const [linesKey, setLinesKey] = useState(0)
  const lines = useLeaveLines(linesReady ? linesKey : null)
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
      setSalaryManagerReady(json.salaryManagerReady === true)
      setCompanyReady(json.companyReady === true)
      setLinesReady(json.linesReady === true); setLinesKey(k => k + 1)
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
    const { work_phone, company, ...rest } = form
    if (await post({ action: 'create', ...rest, ...(workPhoneReady ? { work_phone } : {}), ...(companyReady ? { company } : {}) })) {
      flash('직원 등록 완료' + (form.login_id ? ' (로그인 계정 발급됨)' : ''))
      setForm({ ...EMPTY }); setShowForm(false); load()
    }
  }

  const startEdit = (r: Emp) => {
    setEditId(r.id)
    setEdit({
      name: r.name, company: r.company ?? 'daol', team: r.team ?? '', position: r.position ?? '',
      phone: r.phone ?? '', work_phone: r.work_phone ?? '', hire_date: r.hire_date ?? '', birth_date: r.birth_date ?? '', login_id: r.login_id ?? '',
    })
  }
  const saveEdit = async () => {
    if (!editId) return
    const { work_phone, company, ...rest } = edit
    if (await post({ action: 'update', id: editId, ...rest, ...(workPhoneReady ? { work_phone } : {}), ...(companyReady ? { company } : {}) })) {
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
  // 휴가 결재선(215) — 직원 배정은 결재선 API 값이 최신(관리 창에서 저장한 직후에도 맞게)
  const lineInfo = useMemo(() => lines.data && linesReady ? {
    assign: lines.data.assign,
    activeIds: new Set(lines.data.lines.filter(l => l.active).map(l => l.id)),
    name: new Map(lines.data.lines.map(l => [l.id, l.name])),
  } : null, [lines.data, linesReady])
  const lineRows = useMemo(() => (lines.data ? rows.map(r => ({ ...r, leave_line_id: lines.data!.assign[r.id] ?? null })) : rows), [rows, lines.data])
  // 확인 필요 — 입사일 없음 · 팀 없음(직원 · 마스터) · 아르바이트 근무 종료일 지남(재직 상태)
  const needsCheck = (r: Emp): string[] => {
    const t = tabOf(r)
    const out: string[] = []
    if ((t === 'staff' || t === 'master') && !r.hire_date) out.push('입사일 없음')
    if (t === 'staff' && !r.team) out.push('팀 없음')
    if (lineInfo && (t === 'staff' || t === 'master') && needsLine(r) && !lineInfo.activeIds.has(lineInfo.assign[r.id] ?? '')) out.push('결재선 없음')
    if (t === 'parttime' && r.is_active && r.work_end && r.work_end < today) out.push('근무 종료일 지남')
    return out
  }
  const counts = useMemo(() => {
    const c: Record<Tab, number> = { staff: 0, master: 0, parttime: 0, nologin: 0, gone: 0 }
    for (const r of rows) c[tabOf(r)]++
    return c
  }, [rows])
  const inTab = useMemo(() => rows.filter(r => tabOf(r) === tab), [rows, tab])
  const teams = useMemo(() => Array.from(new Set(inTab.map(r => r.team ?? ''))).sort((a, b) => teamRank(a || null) - teamRank(b || null) || a.localeCompare(b, 'ko')), [inTab])
  const shown = useMemo(() => {
    const kw = q.trim().toLowerCase()
    const list = inTab
      .filter(r => companyF === 'all' || (r.company ?? 'daol') === companyF)
      .filter(r => teamF === 'all' || (r.team ?? '') === teamF)
      .filter(r => !checkOnly || needsCheck(r).length > 0)
      .filter(r => !kw || r.name.toLowerCase().includes(kw) || (r.login_id ?? '').toLowerCase().includes(kw))
    return sortTab(list, tab, today)
    // needsCheck 는 today 만 본다
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [inTab, companyF, teamF, checkOnly, q, tab, today])
  const checkCount = inTab.filter(r => needsCheck(r).length > 0).length
  const groupKey = (r: Emp) => `${r.company ?? 'daol'}|${r.team ?? ''}`
  const groupLabel = (r: Emp, n: number) => {
    const co = companyReady && (r.company ?? 'daol') === 'yoalab' ? `${COMPANY_LABEL.yoalab} · ` : companyReady && rows.some(x => x.company === 'yoalab') ? `${COMPANY_LABEL.daol} · ` : ''
    return `${co}${r.team || '팀 미지정'} — ${n}명`
  }

  // 업무 기록이 있는 직원은 삭제 대상에서 뺀다 (210 — 퇴사 처리로)
  const deletable = shown.filter(r => !(resignReady && r.has_records))
  const allSelected = deletable.length > 0 && deletable.every(r => selected.has(r.id))
  const toggleSelectAll = () => setSelected(allSelected ? new Set() : new Set(deletable.map(r => r.id)))

  // 엑셀 내려받기 (2026-12-29 사용자 요청) — 화면에 불러온 목록 그대로. 시트 = 전체(분류 칸) + 탭마다 1장, 화면 정렬과 같은 순서.
  // 비밀번호는 어디에도 저장하지 않으므로 들어가지 않는다. 검색 · 칩 필터와 무관하게 전원.
  const downloadExcel = async () => {
    const XLSX = await import('xlsx')
    const head = ['분류', '법인', '팀', '직급', '이름', '로그인 ID', '로그인 계정', '권한', '휴가 결재', '휴가 결재선', '고용 형태', '근무 기간(아르바이트)',
      '입사일', '생일', '업무용 핸드폰', '개인 연락처', '상태', '퇴사일', '확인 필요', '쓰인 곳(계정 없음)']
    const line = (e: Emp) => [
      TAB_LABEL[tabOf(e)],
      companyReady ? COMPANY_LABEL[e.company ?? 'daol'] : '',
      e.team ?? '', e.position ?? '', e.name, e.login_id ?? '',
      e.auth_user_id ? '발급' : e.login_id ? 'ID만 있음' : '없음',
      permSummary(e) + (e.can_approve && !e.is_master ? ' · 승인' : ''),
      e.leave_approve_level ? `${e.leave_approve_level}차` : '',
      lineInfo ? lineInfo.name.get(lineInfo.assign[e.id] ?? '') ?? '' : '',
      e.employment_type === 'parttime' ? '아르바이트' : '정규 · 계약',
      e.employment_type === 'parttime' ? [e.work_start, e.work_end].filter(Boolean).join(' ~ ') : '',
      e.hire_date ?? '', e.birth_date ?? '', e.work_phone ?? '', e.phone ?? '',
      statusText(e, today), e.resign_date ?? '',
      needsCheck(e).join(', '),
      e.usage ? (e.usage.vendors + e.usage.consults + e.usage.journals === 0 ? '없음'
        : `담당 지점 ${e.usage.vendors} · 상담일지 ${e.usage.consults} · 영업일지 ${e.usage.journals}${e.usage.last ? ` · 마지막 ${e.usage.last}` : ''}`) : '',
    ]
    const widths = [8, 14, 11, 9, 10, 12, 10, 16, 8, 14, 10, 22, 11, 11, 14, 14, 24, 11, 18, 40].map(w => ({ wch: w }))
    const wb = XLSX.utils.book_new()
    const order: Tab[] = ['staff', 'master', 'parttime', 'nologin', 'gone']
    const all = order.flatMap(t => sortTab(rows.filter(r => tabOf(r) === t), t, today))
    const add = (name: string, list: Emp[]) => {
      const ws = XLSX.utils.aoa_to_sheet([head, ...list.map(line)])
      ws['!cols'] = widths
      ws['!autofilter'] = { ref: `A1:T${list.length + 1}` }
      XLSX.utils.book_append_sheet(wb, ws, name)
    }
    add(`전체 ${all.length}명`, all)
    for (const t of order) { const list = sortTab(rows.filter(r => tabOf(r) === t), t, today); if (list.length) add(`${TAB_LABEL[t]} ${list.length}명`, list) }
    XLSX.writeFile(wb, `계정관리_${today}.xlsx`)
  }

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

      <div className="flex gap-1 border-b border-slate-300 mt-4">
        {(Object.keys(TAB_LABEL) as Tab[]).map(t => (
          <button key={t} type="button" onClick={() => setTab(t)}
            className={`px-4 py-2 -mb-px text-sm font-medium border-b-2 whitespace-nowrap ${tab === t ? 'border-slate-900 text-slate-900' : 'border-transparent text-slate-600 hover:text-slate-900'}`}>
            {TAB_LABEL[t]} <span className={`ml-1 px-1.5 rounded-full text-xs tabular-nums ${tab === t ? 'bg-slate-900 text-white' : 'bg-slate-200 text-slate-700'}`}>{loading ? '-' : counts[t]}</span>
          </button>
        ))}
      </div>

      {msg && <div className="my-3 px-4 py-2.5 bg-slate-900 text-white text-sm rounded-lg">{msg}</div>}
      {error && <div className="my-3 px-4 py-2.5 bg-red-50 text-red-700 text-sm rounded-lg">{error}</div>}

      {tab === 'staff' && leaveLevelReady && !loading && (linesReady
        ? (lines.data && <LeaveLinesCard rows={lineRows} data={lines.data} canEdit={meInfo.isMaster} onManage={() => setLinesOpen(true)} />)
        : <LeaveApprovalLine rows={rows} />)}
      {linesOpen && lines.data && (
        <LeaveLinesManager rows={lineRows} data={lines.data} onClose={() => { setLinesOpen(false); load() }}
          onSaved={(d, m) => { lines.setData(d); flash(m) }} />
      )}
      {tab === 'master' && meInfo.isMaster && <StorageUsageCard />}
      {tab === 'master' && meInfo.isMaster && <CardViewLogCard />}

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

      <div className="flex items-center gap-2 flex-wrap mt-4">
        <input value={q} onChange={e => setQ(e.target.value)} placeholder="이름 · 로그인 ID 검색" className={fieldBox({ size: 'sm', noWidth: true, extra: 'w-48' })} />
        {companyReady && rows.some(r => r.company === 'yoalab') && (['all', 'daol', 'yoalab'] as const).map(c => (
          <button key={c} type="button" onClick={() => setCompanyF(c)} className={chipCls(companyF === c)}>{c === 'all' ? '전체 법인' : COMPANY_LABEL[c]}</button>
        ))}
        {(tab === 'staff' || tab === 'nologin' || tab === 'gone') && teams.length > 1 && (
          <>
            <button type="button" onClick={() => setTeamF('all')} className={chipCls(teamF === 'all')}>전체 팀</button>
            {teams.map(t => <button key={t || '-'} type="button" onClick={() => setTeamF(t)} className={chipCls(teamF === t)}>{t || '팀 미지정'}</button>)}
          </>
        )}
        {checkCount > 0 && (
          <button type="button" onClick={() => setCheckOnly(v => !v)} className={chipCls(checkOnly, checkOnly ? '' : 'border-amber-400 text-amber-800 bg-amber-50')}>확인 필요 {checkCount}</button>
        )}
      </div>
      <p className="text-xs text-slate-600 mt-1.5">{TAB_HINT[tab]}</p>

      <div className="flex justify-end items-center gap-2 my-3">
        {selected.size > 0 && (
          <button onClick={bulkRemove} disabled={busy}
            className={btnCls('danger', 'md')}>
            선택 {selected.size}명 삭제
          </button>
        )}
        <button onClick={downloadExcel} disabled={loading || !rows.length} className={btnCls('secondary', 'md')}>엑셀 내려받기</button>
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
            {companyReady && (
              <div>
                <label className="block text-xs text-slate-600 font-semibold mb-1">소속 법인</label>
                <select value={form.company} onChange={e => setForm(f => ({ ...f, company: e.target.value }))} className={fieldBox({ kind: 'pick' })}>
                  <option value="daol">{COMPANY_LABEL.daol}</option><option value="yoalab">{COMPANY_LABEL.yoalab}</option>
                </select>
              </div>
            )}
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
              {shown.map((r, i) => (
                <Fragment key={r.id}>
                {tab === 'staff' && (i === 0 || groupKey(shown[i - 1]) !== groupKey(r)) && (
                  <tr className="bg-slate-100 border-y border-slate-300">
                    <td colSpan={10} className="py-1.5 px-3 text-xs font-bold text-slate-800">{groupLabel(r, shown.filter(x => groupKey(x) === groupKey(r)).length)}</td>
                  </tr>
                )}
                {editId === r.id ? (
                <tr className="border-b border-slate-200 bg-blue-50/40">
                  <td className="py-2 px-3"></td>
                  <td className="py-2 px-3"><input value={edit.name} onChange={e => setEdit(s => ({ ...s, name: e.target.value }))} className={inp} /></td>
                  <td className="py-2 px-3">
                    {companyReady && (
                      <select value={edit.company} onChange={e => setEdit(s => ({ ...s, company: e.target.value }))} className={`${inp} mb-1 bg-blue-50`} title="소속 법인">
                        <option value="daol">{COMPANY_LABEL.daol}</option><option value="yoalab">{COMPANY_LABEL.yoalab}</option>
                      </select>
                    )}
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
                <tr className={`border-b border-slate-200 ${r.is_active && r.resign_date ? 'bg-amber-50/60' : ''} ${selected.has(r.id) ? 'bg-red-50/40' : ''}`}>
                  <td className="py-2 px-3">
                    <input type="checkbox" checked={selected.has(r.id)} onChange={() => toggleSelect(r.id)}
                      disabled={resignReady && r.has_records} title={resignReady && r.has_records ? '업무 기록이 있어 삭제 대상이 아닙니다' : ''} />
                  </td>
                  <td className="py-2 px-3">
                    <span className="font-semibold">{r.name}</span>
                    {needsCheck(r).map(x => <span key={x} className="ml-1 px-1.5 py-0.5 rounded text-xs bg-amber-50 text-amber-800">{x}</span>)}
                    {tab === 'nologin' && r.usage && (
                      <span className="block text-xs text-slate-600">
                        {r.usage.vendors + r.usage.consults + r.usage.journals === 0 ? '쓰인 곳 없음'
                          : `담당 지점 ${r.usage.vendors} · 상담일지 ${r.usage.consults} · 영업일지 ${r.usage.journals}${r.usage.last ? ` · 마지막 ${r.usage.last}` : ''}`}
                      </span>
                    )}
                  </td>
                  <td className="py-2 px-3 text-slate-700">
                    {companyReady && r.company === 'yoalab' && <span className="mr-1 px-1.5 py-0.5 rounded text-xs bg-teal-50 text-teal-800">요아럽</span>}
                    {[r.team, r.position].filter(Boolean).join(' · ') || '-'}
                  </td>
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
                    {r.leave_approve_level && <span className="ml-1 px-1.5 py-0.5 rounded text-xs bg-violet-50 text-violet-700">휴가 {r.leave_approve_level === 3 && lineInfo ? '3차(공통)' : `${r.leave_approve_level}차`}</span>}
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
                      {r.is_active ? (tab === 'nologin' ? '퇴사로 정리' : '비활성화') : '재활성화'}
                    </button>
                    <button onClick={() => remove(r)} disabled={busy || (resignReady && r.has_records)}
                      title={resignReady && r.has_records ? '업무 기록(근태 · 휴가 · 연차 · 업무일지 · 담당)이 있어 삭제할 수 없습니다 — 퇴사 처리를 쓰세요' : ''}
                      className={btnCls('danger', 'sm')}>삭제</button>
                  </td>
                </tr>
                )}
                </Fragment>
              ))}
              {!shown.length && <tr><td colSpan={10} className="text-center py-12 text-slate-500 text-sm">{rows.length ? '이 탭에 해당하는 사람이 없습니다.' : '등록된 직원이 없습니다.'}</td></tr>}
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
          linesReady={linesReady}
          cardViewReady={cardViewReady}
          salaryManagerReady={salaryManagerReady}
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
