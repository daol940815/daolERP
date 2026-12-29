'use client'

// 거래처 담당자 관리 — 매출처관리 하위
// 탭: 담당자 목록 / 담당 공백 거래처 / 미확인 담당자명 정리
// 상태·상담직원 칩 필터 + KPI 연동. 상태는 전부 자동 판정(수동 상태 없음).

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useRouter } from 'next/navigation'
import { contactLabel } from '@/lib/contact-label'
import CustomerKpiTiles, { matchCategory, OTYPE_META } from '../_components/CustomerKpiTiles'
import type { ContactFlag, KpiCategory, KpiFlags } from '../_components/CustomerKpiTiles'

import ContactRegisterDialog, { type RegisterPreset } from './contact-register-dialog'
import { btnCls, chipCls, fieldBox, kpiCls, kpiLabelCls } from '@/components/ui/kit'
import { confirmDialog } from '@/components/ui/confirm-dialog'
import Pager, { pageSlice } from '@/components/ui/pager'
import PhoneDupTab, { type PhoneDupGroup } from './phone-dup-tab'
const won = (n: number) => `${(n ?? 0).toLocaleString('ko-KR')}원`
const norm = (s: string | null | undefined) => (s ?? '').replace(/\s+/g, '').toLowerCase()

type ContactStatus = 'normal' | 'recent_move' | 'no_order_90' | 'no_order_180' | 'unassigned' | 'no_history'

interface ContactRow {
  contact_id: string; name: string; code: string | null; phone: string | null
  vendor_id: string | null; vendor_name: string | null; title: string | null
  is_representative: boolean; vendor_count: number; ended_note: string | null
  affiliations?: { vendor_id: string; vendor_name: string; title: string | null; is_representative: boolean }[]   // 현재 소속 전부(대표 소속 먼저, 2026-12-28)
  staff_names: string[]; total_sales: number; outstanding: number
  daol_staff?: string | null; staff_missing?: boolean
  assignment_id?: string | null; daol_staff_id?: string | null   // 목록에서 다올 담당을 바로 지정 (2026-12-29)
  last_order_date: string | null; no_order_days: number | null; status: ContactStatus
}
interface GapRow {
  vendor_id: string; vendor_name: string
  last_contact_name: string | null; last_contact_note: string | null
  gap_start: string | null; gap_days: number | null
  prev12_sales: number; after_gap_sales: number; staff_names: string[]; never_assigned: boolean
}
interface UnmatchedRow {
  vendor_id: string; vendor_name: string; raw_name: string
  order_count: number; last_order_date: string
  candidates: { contact_id: string; name: string; vendor_name: string | null; same_vendor: boolean }[]
}
// 자동 판별 확인 대기 (110) — 상담일지·주문 저장이 만든 자동 생성/이동/동명충돌
interface ReviewRow {
  id: string; contact_id: string; vendor_id: string | null
  event_type: 'auto_created' | 'moved' | 'name_conflict'
  source: string; created_at: string
  detail: {
    raw_name?: string; name?: string; title?: string | null; phone?: string | null
    candidates?: { contact_id: string; name: string; code: string | null; vendors: string[] }[]
    prev_assignments?: { assignment_id: string; vendor_id: string; vendor_name: string | null }[]
  }
  contacts?: { name?: string; code?: string | null; phone?: string | null } | null
  vendors?: { name?: string } | null
}
interface Bundle {
  kpi: { total: number; gap_vendors: number; unmatched: number; attention90: number; attention180: number; recent_moves: number; multi_affiliation?: number; phone_dups?: number }
  phone_dups?: PhoneDupGroup[]
  contacts: ContactRow[]; gaps: GapRow[]; unmatched: UnmatchedRow[]
  reviews?: ReviewRow[]
  staff_options: string[]; migration105: boolean
  can_edit?: boolean   // 거래처 관리 수정 권한 — 등록·배정·연결 버튼 노출 (2026-10-01)
  me_name?: string | null   // 로그인 직원 이름 — ?staff=me 기본값용 (2026-12-03)
}

const REVIEW_META: Record<ReviewRow['event_type'], { label: string; cls: string; desc: string }> = {
  auto_created:  { label: '자동 생성', cls: 'bg-emerald-50 text-emerald-700', desc: '어디에도 없는 이름이라 새 인물로 등록했습니다' },
  moved:         { label: '이동 감지', cls: 'bg-amber-50 text-amber-700',   desc: '핸드폰 일치 인물이 다른 소속에서 나타나 새 배정을 추가했습니다' },
  name_conflict: { label: '동명 충돌', cls: 'bg-red-50 text-red-600',       desc: '같은 이름이 다른 거래처에 있어 별개 인물로 생성했습니다 (동일인이면 병합)' },
}
const SOURCE_LABEL: Record<string, string> = {
  consultation: '상담일지', order_upload: '주문 업로드', order_form: '주문 입력',
}

const STATUS_META: Record<ContactStatus, { text: string; cls: string }> = {
  normal:      { text: '정상',        cls: 'bg-green-50 text-green-700' },
  recent_move: { text: '최근 이동',   cls: 'bg-amber-50 text-amber-700' },
  no_order_90: { text: '미주문',      cls: 'bg-orange-50 text-orange-700' },
  no_order_180:{ text: '미주문',      cls: 'bg-red-50 text-red-600' },
  unassigned:  { text: '소속 없음',   cls: 'bg-red-50 text-red-600' },
  no_history:  { text: '주문 이력 없음', cls: 'bg-slate-100 text-slate-600' },
}

type StatusFilter = 'all' | 'normal' | 'recent_move' | 'no_order_90' | 'no_order_180' | 'unassigned' | 'no_history'
type Tab = 'list' | 'gaps' | 'queue' | 'review' | 'dups'

export default function ContactManagerPage() {
  const router = useRouter()
  const [bundle, setBundle] = useState<Bundle | null>(null)
  const [loading, setLoading] = useState(true)
  const [msg, setMsg] = useState<string | null>(null)
  const [tab, setTab] = useState<Tab>('list')
  const [search, setSearch] = useState('')
  const [statusFilter, setStatusFilter] = useState<StatusFilter>('all')
  const [staffFilter, setStaffFilter] = useState<string>('all')
  // 다올 담당 선택용 직원 목록 (112 — 매출처 고객 등록 · 배정 시 필수)
  const [emps, setEmps] = useState<{ id: string; name: string }[]>([])
  const [gapStaff, setGapStaff] = useState('')
  const [regPreset, setRegPreset] = useState<RegisterPreset | null>(null)   // 미연결 담당자명 → 신규 인물 등록 창
  const [regOpen, setRegOpen] = useState(false)   // 담당자 등록 창 (2026-12-04 — 브라우저 기본 창에서 화면 안의 창으로)
  const [missingOnly, setMissingOnly] = useState(false)   // 다올 담당 미기입만 (112)
  const [multiOnly, setMultiOnly] = useState(false)       // 겸임 고객만 — 현재 소속 2곳 이상 (2026-12-28)
  useEffect(() => {
    fetch('/api/vendor-hub/staff').then(r => r.json()).then(j => setEmps(j.employees ?? [])).catch(() => {})
  }, [])
  const [staffMore, setStaffMore] = useState(false)
  const [page, setPage] = useState(1)
  // 한 페이지 줄 수 — 기본 300명(2026-12-09 사용자 결정, 매출처 목록과 같게), 50 · 100 · 300 중 선택
  const [pageSize, setPageSize] = useState(300)
  // 담당 공백 거래처 표 — 상위 200곳만 보이던 제한을 페이지 넘김으로(2026-12-09)
  const [gapPage, setGapPage] = useState(1)
  const GAP_PAGE_SIZE = 100
  const gapRef = useRef<HTMLDivElement>(null)

  // 후임 지정/신규 등록 인라인 폼 상태
  const [gapForm, setGapForm] = useState<{ vendor_id: string; q: string } | null>(null)
  const [busy, setBusy] = useState(false)

  const showMsg = (m: string) => { setMsg(m); setTimeout(() => setMsg(null), 6000) }
  const canEdit = !!bundle?.can_edit

  const urlStaffApplied = useRef(false)
  const listRef = useRef<HTMLDivElement>(null)   // 페이지를 넘기면 표 머리로 올린다
  const load = useCallback(async () => {
    setLoading(true)
    const res = await fetch('/api/contact-manager')
    const json = await res.json()
    if (res.ok) {
      setBundle(json)
      // 주소의 ?staff=<이름|me> 를 처음 한 번만 적용 (2026-12-03 — 내 대시보드 '담당 고객' 카드 = 담당직원 나, lib/my-customers.ts)
      if (!urlStaffApplied.current) {
        urlStaffApplied.current = true
        const want = new URLSearchParams(window.location.search).get('staff')
        if (want === 'me') setStaffFilter(json.me_name ?? 'all')
        else if (want) setStaffFilter(want)
      }
    }
    else showMsg(`조회 실패: ${json.error ?? '알 수 없는 오류'}`)
    setLoading(false)
  }, [])
  // 상담 직원 필터를 주소에 남긴다 — 고객 상세에 갔다가 뒤로 와도 그대로
  useEffect(() => {
    if (!urlStaffApplied.current) return
    const p = new URLSearchParams(window.location.search)
    if (staffFilter !== 'all') p.set('staff', staffFilter); else p.delete('staff')
    const url = `${window.location.pathname}${p.toString() ? `?${p}` : ''}`
    if (window.location.pathname + window.location.search !== url) window.history.replaceState(window.history.state, '', url)
  }, [staffFilter])
  useEffect(() => { load() }, [load])
  useEffect(() => { setPage(1) }, [search, statusFilter, staffFilter, tab, multiOnly])

  const post = async (body: Record<string, unknown>, successMsg: string) => {
    setBusy(true)
    const res = await fetch('/api/contact-manager', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
    const json = await res.json()
    setBusy(false)
    if (!res.ok) { showMsg(`실패: ${json.error ?? '알 수 없는 오류'}`); return false }
    showMsg(successMsg)
    load()
    return true
  }

  // 다올 담당 지정 — 미기입 줄에서 바로 (매출처 상세 · 담당자 상세와 같은 API, 2026-12-29)
  const setStaff = async (assignmentId: string, employeeId: string, who: string) => {
    setBusy(true)
    const res = await fetch('/api/vendor-hub/contacts', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'set_staff', assignment_id: assignmentId, staff_employee_id: employeeId }),
    })
    const json = await res.json().catch(() => ({}))
    setBusy(false)
    if (!res.ok) { showMsg(`실패: ${json.error ?? '알 수 없는 오류'}`); return }
    showMsg(`${who} 다올 담당을 ${emps.find(e => e.id === employeeId)?.name ?? '선택한 직원'}(으)로 지정했습니다.`)
    load()
  }

  // 고객관리 집계 (108 RPC) — 타일 클릭 = 담당자 목록 필터
  const [kpiFlags, setKpiFlags] = useState<KpiFlags | null>(null)
  const [catFilter, setCatFilter] = useState<KpiCategory | null>(null)
  useEffect(() => {
    fetch('/api/vendor-hub/customer-kpi')
      .then(r => r.json())
      .then(j => { if (j.available) setKpiFlags(j) })
      .catch(() => {})
  }, [])
  useEffect(() => { setPage(1) }, [catFilter])
  const contactFlagMap = useMemo(() => {
    const m = new Map<string, ContactFlag>()
    kpiFlags?.contacts.forEach(f => m.set(`${f.contact_id}|${f.vendor_id}`, f))
    return m
  }, [kpiFlags])

  const filtered = useMemo(() => {
    if (!bundle) return []
    const nq = norm(search)
    return bundle.contacts.filter(c => {
      if (statusFilter !== 'all' && c.status !== statusFilter) return false
      if (staffFilter !== 'all' && !c.staff_names.includes(staffFilter)) return false
      if (missingOnly && !c.staff_missing) return false
      if (multiOnly && c.vendor_count < 2) return false
      if (catFilter) {
        const f = c.vendor_id ? contactFlagMap.get(`${c.contact_id}|${c.vendor_id}`) : null
        if (!f || !matchCategory(f, catFilter)) return false
      }
      if (nq) {
        const affs = (c.affiliations ?? []).map(a => `${a.vendor_name}${a.title ?? ''}`).join('')
        const hay = norm(`${c.name}${c.code ?? ''}${c.vendor_name ?? ''}${c.title ?? ''}${affs}${c.phone ?? ''}${c.ended_note ?? ''}`)
        if (!hay.includes(nq)) return false
      }
      return true
    })
  }, [bundle, search, statusFilter, staffFilter, catFilter, contactFlagMap, missingOnly, multiOnly])

  const filterActive = statusFilter !== 'all' || staffFilter !== 'all' || !!search.trim() || !!catFilter || multiOnly
  const kpiOf = useMemo(() => {
    if (!bundle) return null
    if (!filterActive) return bundle.kpi
    let a90 = 0, a180 = 0, moves = 0
    for (const c of filtered) {
      if (c.status === 'no_order_90' || c.status === 'no_order_180') a90 += 1
      if (c.status === 'no_order_180') a180 += 1
      if (c.status === 'recent_move') moves += 1
    }
    return { ...bundle.kpi, total: filtered.length, attention90: a90, attention180: a180, recent_moves: moves }
  }, [bundle, filtered, filterActive])

  const listPg = pageSlice(filtered.length, pageSize, page)
  const pageRows = filtered.slice(listPg.start, listPg.end)
  const gapPg = pageSlice(bundle?.gaps.length ?? 0, GAP_PAGE_SIZE, gapPage)
  const staffChips = useMemo(() => {
    if (!bundle) return []
    const shown = bundle.staff_options.slice(0, staffMore ? undefined : 6)
    // 주소로 고른 직원이 접힌 쪽에 있어도 칩이 보이게
    return staffFilter !== 'all' && !shown.includes(staffFilter) ? [...shown, staffFilter] : shown
  }, [bundle, staffMore, staffFilter])

  // 후임 지정: 이름으로 기존 담당자 검색 (클라이언트에서 bundle.contacts 활용)
  const gapCandidates = useMemo(() => {
    if (!bundle || !gapForm || !gapForm.q.trim()) return []
    const nq = norm(gapForm.q)
    return bundle.contacts.filter(c => norm(c.name).includes(nq)).slice(0, 6)
  }, [bundle, gapForm])

  const statusChip = (v: StatusFilter, label: string, danger?: boolean) => (
    <button key={v} onClick={() => setStatusFilter(statusFilter === v ? 'all' : v)}
      className={`px-2.5 py-1 text-xs rounded-full border transition-colors ${
        statusFilter === v
          ? 'bg-slate-900 text-white border-slate-900'
          : `bg-white border-slate-400 hover:border-slate-500 ${danger ? 'text-red-600' : 'text-slate-700'}`}`}>
      {label}
    </button>
  )

  return (
    <div className="w-full">
      <div className="flex items-start justify-between mb-1 flex-wrap gap-3">
        <div>
          <h1 className="text-2xl font-bold text-slate-900">매출처 관리 (고객)</h1>
          <p className="text-sm mt-1 text-slate-600">
            고객(거래처 담당자) 중심 관리 — 커넥션·매출·상태는 주문에서 자동 집계
          </p>
        </div>
        <div className="flex items-center gap-2">
          <button
            onClick={() => {
              const p = new URLSearchParams()
              if (search.trim()) p.set('q', search.trim())
              if (statusFilter !== 'all') p.set('status', statusFilter)
              if (staffFilter !== 'all') p.set('staff', staffFilter)
              const a = document.createElement('a'); a.href = `/api/contact-manager/export?${p}`; a.click()
            }}
            className={btnCls('secondary', 'md', 'whitespace-nowrap')}>
            ↓ 엑셀
          </button>
          {canEdit && <button
            onClick={() => setRegOpen(true)}
            className={btnCls('primary', 'md', 'whitespace-nowrap')}>
            담당자 등록
          </button>}
        </div>
      </div>

      {regPreset && bundle && (
        <ContactRegisterDialog key={`${regPreset.vendor.id}:${regPreset.rawName}`} preset={regPreset}
          existing={bundle.contacts} employees={emps} defaultStaffName={bundle.me_name}
          onClose={() => setRegPreset(null)}
          onDone={name => { setRegPreset(null); showMsg(`${name} 신규 등록 + 연결 완료`); load() }} />
      )}
      {regOpen && bundle && (
        <ContactRegisterDialog existing={bundle.contacts} employees={emps} defaultStaffName={bundle.me_name}
          onClose={() => setRegOpen(false)}
          onDone={name => { setRegOpen(false); showMsg(`${name} 등록됨`); setSearch(name); load() }} />
      )}
      {msg && <div className="mb-3 mt-2 px-4 py-2.5 bg-slate-900 text-white text-sm rounded-lg">{msg}</div>}
      {bundle && !bundle.migration105 && (
        <div className="mb-3 mt-2 px-4 py-2.5 bg-amber-50 border border-amber-200 text-amber-800 text-sm rounded-lg">
          마이그레이션 105(contact_manager)가 아직 실행되지 않았습니다 — 영업일지·담당자명 연결(무시) 기능이 비활성입니다.
          SQL 편집기에서 105_contact_manager.sql을 실행해 주세요.
        </div>
      )}

      {/* 고객관리 집계 — 투트랙 타일 (108 미적용 시 자동 숨김) */}
      <CustomerKpiTiles mode="contact" flags={kpiFlags} filter={catFilter}
        onFilter={c => { setCatFilter(c); if (c) setTab('list') }} />

      {/* KPI — 클릭 시 해당 필터/탭 */}
      {bundle && kpiOf && (
        <div className="grid grid-cols-2 md:grid-cols-4 xl:grid-cols-8 gap-3 my-4">
          <button onClick={() => { setTab('list'); setStatusFilter('all') }}
            className={kpiCls(false, true)}>
            <p className={kpiLabelCls}>등록 담당자{filterActive && tab === 'list' ? ' (필터)' : ''}</p>
            <p className="text-xl font-extrabold tabular-nums text-slate-900">{kpiOf.total.toLocaleString()}명</p>
            {filterActive && <p className={kpiLabelCls}>전체 {bundle.kpi.total.toLocaleString()}명</p>}
          </button>
          <button onClick={() => setTab('gaps')}
            className={kpiCls(false, true)}>
            <p className={kpiLabelCls}>담당 공백 거래처</p>
            <p className={`text-xl font-extrabold tabular-nums ${bundle.kpi.gap_vendors ? 'text-red-600' : 'text-slate-900'}`}>{bundle.kpi.gap_vendors.toLocaleString()}곳</p>
          </button>
          <button onClick={() => setTab('queue')}
            className={kpiCls(false, true)}>
            <p className={kpiLabelCls}>미확인 담당자명</p>
            <p className={`text-xl font-extrabold tabular-nums ${bundle.kpi.unmatched ? 'text-red-600' : 'text-slate-900'}`}>{bundle.kpi.unmatched.toLocaleString()}건</p>
          </button>
          <button onClick={() => { setTab('list'); setStatusFilter('no_order_90') }}
            className={kpiCls(false, true)}>
            <p className={kpiLabelCls}>미주문 주의</p>
            <p className={`text-xl font-extrabold tabular-nums ${kpiOf.attention90 ? 'text-orange-600' : 'text-slate-900'}`}>{kpiOf.attention90.toLocaleString()}명</p>
            <p className={kpiLabelCls}>90일 초과 (180일 초과 {kpiOf.attention180}명 포함)</p>
          </button>
          {/* 다올 담당 미기입 (112) — 은행 · 지점 · 고객마다 담당이 기입되어야 함. 클릭 = 미기입만 */}
          <button onClick={() => { setTab('list'); setStatusFilter('all'); setMissingOnly(v => !v) }}
            className={`border rounded-lg px-4 py-3 text-left bg-white hover:border-slate-400 ${missingOnly ? 'border-slate-800' : 'border-slate-300'}`}>
            <p className="text-xs text-slate-500 mb-1">다올 담당 미기입{missingOnly ? ' (보는 중)' : ''}</p>
            <p className={`text-lg font-bold ${(bundle.kpi as { staff_missing?: number }).staff_missing ? 'text-amber-700' : 'text-slate-900'}`}>{((bundle.kpi as { staff_missing?: number }).staff_missing ?? 0).toLocaleString()}명</p>
            <p className="text-xs text-slate-500">허브 상세에서 고객별로 지정</p>
          </button>
          <button onClick={() => { setTab('list'); setStatusFilter('recent_move') }}
            className={kpiCls(false, true)}>
            <p className={kpiLabelCls}>최근 30일 이동·진급</p>
            <p className="text-xl font-extrabold tabular-nums text-slate-900">{kpiOf.recent_moves.toLocaleString()}건</p>
          </button>
          {/* 겸임 고객 — 한 사람이 여러 지점에 현재 소속 (2026-12-28). 클릭 = 겸임만 */}
          <button onClick={() => { setTab('list'); setStatusFilter('all'); setMultiOnly(v => !v) }}
            className={kpiCls(multiOnly, true)}>
            <p className={kpiLabelCls}>겸임 고객{multiOnly ? ' (보는 중)' : ''}</p>
            <p className="text-xl font-extrabold tabular-nums text-slate-900">{(bundle.kpi.multi_affiliation ?? 0).toLocaleString()}명</p>
            <p className={kpiLabelCls}>현재 소속 2곳 이상</p>
          </button>
          {/* 같은 번호인데 다른 고객으로 등록된 묶음 — 사람이 판단 */}
          <button onClick={() => setTab('dups')}
            className={kpiCls(tab === 'dups', true)}>
            <p className={kpiLabelCls}>같은 번호 다른 고객</p>
            <p className={`text-xl font-extrabold tabular-nums ${bundle.kpi.phone_dups ? 'text-amber-700' : 'text-slate-900'}`}>{(bundle.kpi.phone_dups ?? 0).toLocaleString()}묶음</p>
            <p className={kpiLabelCls}>같은 사람이면 합치기</p>
          </button>
        </div>
      )}

      {/* 탭 */}
      <div className="flex items-center gap-1 mb-3 border-b border-slate-300">
        {([['list', '담당자 목록'], ['gaps', `담당 공백 거래처 ${bundle?.kpi.gap_vendors ?? ''}`], ['queue', `미확인 담당자명 정리 ${bundle?.kpi.unmatched ?? ''}`], ['review', `자동 처리 확인 ${bundle?.reviews?.length ?? ''}`], ['dups', `같은 번호 확인 ${bundle?.kpi.phone_dups ?? ''}`]] as [Tab, string][]).map(([v, label]) => (
          <button key={v} onClick={() => setTab(v)}
            className={`px-4 py-2 text-sm border-b-2 -mb-px transition-colors ${
              tab === v ? 'border-slate-900 text-slate-900 font-medium' : 'border-transparent text-slate-500 hover:text-slate-700'}`}>
            {label}
          </button>
        ))}
      </div>

      {loading ? (
        <div className="text-center py-20 text-slate-500">로딩 중...</div>
      ) : !bundle ? (
        <div className="text-center py-20 text-slate-500 text-sm">데이터를 불러오지 못했습니다.</div>
      ) : tab === 'list' ? (
        <>
          {/* 검색 + 칩 필터 */}
          <div className="flex items-center gap-2 mb-2 flex-wrap">
            <input value={search} onChange={e => setSearch(e.target.value)}
              placeholder="이름 · 고객코드 · 소속 거래처 · 직함 · 연락처 검색"
              className={fieldBox({ noWidth: true, extra: 'w-72' })} />
            {filterActive && (
              <button onClick={() => { setSearch(''); setStatusFilter('all'); setStaffFilter('all'); setMultiOnly(false) }}
                className="text-xs text-slate-500 hover:text-slate-700">✕ 필터 해제</button>
            )}
          </div>
          <div className="flex items-center gap-1.5 mb-1.5 flex-wrap">
            <span className="text-xs text-slate-500 w-14">상태</span>
            {statusChip('all', '전체')}
            {statusChip('normal', '정상')}
            {statusChip('recent_move', '최근 이동')}
            {statusChip('no_order_90', '미주문 90일 초과', true)}
            {statusChip('no_order_180', '미주문 180일 초과', true)}
            {statusChip('unassigned', '소속 없음', true)}
            {statusChip('no_history', '주문 이력 없음')}
            <button onClick={() => setMultiOnly(v => !v)} className={chipCls(multiOnly)}>겸임</button>
          </div>
          <div className="flex items-center gap-1.5 mb-4 flex-wrap">
            <span className="text-xs text-slate-500 w-14">상담 직원</span>
            <button onClick={() => setStaffFilter('all')}
              className={chipCls(staffFilter === 'all')}>
              전체
            </button>
            {staffChips.map(n => (
              <button key={n} onClick={() => setStaffFilter(staffFilter === n ? 'all' : n)}
                className={chipCls(staffFilter === n)}>
                {n}{n === bundle.me_name ? ' (나)' : ''}
              </button>
            ))}
            {bundle.staff_options.length > 6 && (
              <button onClick={() => setStaffMore(m => !m)} className="px-2 py-1 text-xs text-slate-500 hover:text-slate-700">
                {staffMore ? '접기' : `그 외 ${bundle.staff_options.length - 6}명 ▾`}
              </button>
            )}
          </div>

          <div ref={listRef} className="bg-white border border-slate-300 rounded-xl overflow-x-auto scroll-mt-3">
            <table className="w-full text-sm">
              <thead>
                <tr className="text-left text-xs text-slate-500 border-b border-slate-300">
                  <th className="py-2.5 px-3 font-medium">담당자</th>
                  <th className="py-2.5 px-3 font-medium">고객코드</th>
                  <th className="py-2.5 px-3 font-medium">현재 소속 (거래처 · 직함)</th>
                  <th className="py-2.5 px-3 font-medium">연락처</th>
                  <th className="py-2.5 px-3 font-medium text-right">담당 거래처</th>
                  <th className="py-2.5 px-3 font-medium" title="그 고객 한 사람을 맡은 자사 직원 (대표 소속 기준)">다올 담당</th>
                  <th className="py-2.5 px-3 font-medium" title="그 고객이 속한 지점을 맡은 자사 직원 — 담당직원 필터의 기준">지점 담당</th>
                  <th className="py-2.5 px-3 font-medium text-right">누적 매출</th>
                  <th className="py-2.5 px-3 font-medium text-right">미수</th>
                  <th className="py-2.5 px-3 font-medium">최근 주문</th>
                  <th className="py-2.5 px-3 font-medium">상태</th>
                  {kpiFlags && <th className="py-2.5 px-3 font-medium">고객관리</th>}
                </tr>
              </thead>
              <tbody>
                {pageRows.map(c => (
                  <tr key={c.contact_id}
                    onClick={() => router.push(`/sales-hub/contacts/${c.contact_id}`)}
                    className="border-b border-slate-200 hover:bg-slate-50 cursor-pointer">
                    <td className="py-2 px-3 whitespace-nowrap font-medium text-slate-900">
                      {contactLabel(c.name)}
                      {c.vendor_count > 1 && <span className="ml-1 px-1.5 py-0.5 rounded text-xs font-semibold bg-violet-50 text-violet-700">겸임</span>}
                    </td>
                    <td className="py-2 px-3 whitespace-nowrap text-xs text-slate-600 tabular-nums">{c.code ?? '-'}</td>
                    <td className="py-2 px-3 min-w-0 max-w-[280px]">
                      {c.vendor_name ? (
                        // 현재 소속 전부 — 대표 소속 먼저 (2026-12-28 겸임 관리)
                        (c.affiliations?.length ? c.affiliations : [{ vendor_id: c.vendor_id ?? '', vendor_name: c.vendor_name, title: c.title, is_representative: c.is_representative }]).map(a => (
                          <span key={a.vendor_id} className="block text-slate-900">
                            <span className="truncate">{a.vendor_name}</span>
                            {a.title && <span className="text-slate-600"> · {a.title}</span>}
                            {a.is_representative && (
                              <span className="ml-1 px-1.5 py-0.5 rounded text-xs bg-blue-50 text-blue-700">대표</span>
                            )}
                          </span>
                        ))
                      ) : (
                        <span className="text-xs text-red-500">{c.ended_note ? `배정 종료 ${c.ended_note}` : '소속 미지정'}</span>
                      )}
                    </td>
                    <td className="py-2 px-3 whitespace-nowrap text-xs text-slate-600">{c.phone ?? '-'}</td>
                    <td className="py-2 px-3 text-right whitespace-nowrap">
                      {c.vendor_count}곳

                    </td>
                    {/* 다올 담당(고객별) — 비어 있으면 줄에서 바로 지정. 칸을 눌러도 상세로 넘어가지 않게 막는다 */}
                    <td className="py-2 px-3 whitespace-nowrap text-xs text-slate-700" onClick={e => { if (!c.daol_staff && c.vendor_id) e.stopPropagation() }}>
                      {c.daol_staff
                        ? c.daol_staff
                        : !c.vendor_id ? '-'
                        : canEdit && c.assignment_id && c.staff_missing
                          ? (
                            <select id={`staff-${c.contact_id}`} value="" disabled={busy}
                              onChange={e => { if (e.target.value) setStaff(c.assignment_id!, e.target.value, contactLabel(c.name)) }}
                              title="이 고객을 맡은 자사 직원을 고르면 바로 저장됩니다"
                              className="border border-amber-300 bg-amber-50 text-amber-800 rounded px-1.5 py-0.5 text-xs">
                              <option value="">미기입 — 선택</option>
                              {emps.map(e => <option key={e.id} value={e.id}>{e.name}</option>)}
                            </select>
                          )
                          : c.staff_missing ? <span className="px-1 py-0.5 rounded text-xs bg-amber-50 text-amber-700 border border-amber-200">미기입</span> : '-'}
                      {c.daol_staff && c.staff_missing && <span className="ml-1 px-1 py-0.5 rounded text-xs bg-amber-50 text-amber-700 border border-amber-200" title="대표 소속이 아닌 다른 소속의 다올 담당이 비어 있습니다 — 상세에서 지정">다른 소속 미기입</span>}
                    </td>
                    <td className="py-2 px-3 whitespace-nowrap text-xs text-slate-700">
                      {c.staff_names.length ? `${c.staff_names.slice(0, 2).join(' · ')}${c.staff_names.length > 2 ? ` 외 ${c.staff_names.length - 2}` : ''}` : '-'}
                    </td>
                    <td className="py-2 px-3 text-right whitespace-nowrap">{won(c.total_sales)}</td>
                    <td className={`py-2 px-3 text-right whitespace-nowrap ${c.outstanding > 0 ? 'text-red-600 font-medium' : 'text-slate-500'}`}>
                      {won(c.outstanding)}
                    </td>
                    <td className="py-2 px-3 whitespace-nowrap text-xs text-slate-600">{c.last_order_date ?? '-'}</td>
                    <td className="py-2 px-3 whitespace-nowrap">
                      <span className={`px-1.5 py-0.5 rounded text-xs ${STATUS_META[c.status].cls}`}>
                        {(c.status === 'no_order_90' || c.status === 'no_order_180') && c.no_order_days != null
                          ? `미주문 ${c.no_order_days}일` : STATUS_META[c.status].text}
                      </span>
                    </td>
                    {kpiFlags && (() => {
                      const f = c.vendor_id ? contactFlagMap.get(`${c.contact_id}|${c.vendor_id}`) : null
                      const ot = f ? OTYPE_META[f.otype] : null
                      return (
                        <td className="py-2 px-3 whitespace-nowrap">
                          {ot && <span className={`inline-block px-1.5 py-0.5 rounded text-xs font-semibold ${ot.cls}`}>{ot.label}</span>}
                          {f?.is_new && <span className="ml-1 inline-block px-1.5 py-0.5 rounded text-xs font-semibold bg-emerald-100 text-emerald-700">신규</span>}
                          {f?.is_churn && <span className="ml-1 inline-block px-1.5 py-0.5 rounded text-xs font-semibold bg-red-100 text-red-700">이탈</span>}
                          {!f && <span className="text-slate-400">-</span>}
                        </td>
                      )
                    })()}
                  </tr>
                ))}
                {!pageRows.length && (
                  <tr><td colSpan={kpiFlags ? 12 : 11} className="py-14 text-center text-slate-500 text-sm">조건에 맞는 담당자가 없습니다.</td></tr>
                )}
              </tbody>
            </table>
          </div>

          <Pager className="mt-4" page={listPg.cur} total={filtered.length} pageSize={pageSize} unit="명" sizes={[50, 100, 300]} onSize={n => { setPageSize(n); setPage(1) }}
            onPage={n => { setPage(n); listRef.current?.scrollIntoView({ block: 'start' }) }} />
        </>
      ) : tab === 'gaps' ? (
        <>
          <p className="text-xs text-slate-500 mb-3">
            담당자 배정이 종료됐는데 후임이 없거나, 최근 12개월 매출이 있는데 담당자가 등록된 적 없는 거래처입니다.
            직전 매출이 크고 공백 후 매출이 0인 곳이 최우선 관리 대상입니다.
          </p>
          <div ref={gapRef} className="bg-white border border-slate-300 rounded-xl overflow-x-auto scroll-mt-3">
            <table className="w-full text-sm">
              <thead>
                <tr className="text-left text-xs text-slate-500 border-b border-slate-300">
                  <th className="py-2.5 px-3 font-medium">거래처</th>
                  <th className="py-2.5 px-3 font-medium">마지막 담당자</th>
                  <th className="py-2.5 px-3 font-medium">공백 시작</th>
                  <th className="py-2.5 px-3 font-medium text-right">공백 기간</th>
                  <th className="py-2.5 px-3 font-medium text-right">직전 12개월 매출</th>
                  <th className="py-2.5 px-3 font-medium text-right">공백 후 매출</th>
                  <th className="py-2.5 px-3 font-medium">주 상담 직원</th>
                  <th className="py-2.5 px-3 font-medium text-right">조치</th>
                </tr>
              </thead>
              <tbody>
                {bundle.gaps.slice(gapPg.start, gapPg.end).map(g => [
                  <tr key={g.vendor_id} className="border-b border-slate-200 hover:bg-slate-50">
                    <td className="py-2 px-3 font-medium text-slate-900 max-w-[240px] truncate">{g.vendor_name}</td>
                    <td className="py-2 px-3 text-xs">
                      {g.last_contact_name
                        ? <>{g.last_contact_name} <span className="text-slate-500">({g.last_contact_note})</span></>
                        : <span className="text-slate-500">담당자 등록 이력 없음</span>}
                    </td>
                    <td className="py-2 px-3 whitespace-nowrap text-xs text-slate-600">{g.gap_start ?? '-'}</td>
                    <td className="py-2 px-3 text-right whitespace-nowrap">
                      {g.gap_days != null ? <span className="text-red-600 font-medium">{g.gap_days}일</span> : '-'}
                    </td>
                    <td className="py-2 px-3 text-right whitespace-nowrap">{won(g.prev12_sales)}</td>
                    <td className={`py-2 px-3 text-right whitespace-nowrap ${g.after_gap_sales === 0 && g.gap_start ? 'text-red-600 font-medium' : ''}`}>
                      {g.gap_start ? won(g.after_gap_sales) : '-'}
                    </td>
                    <td className="py-2 px-3 whitespace-nowrap text-xs text-slate-700">{g.staff_names.slice(0, 2).join(' · ') || '-'}</td>
                    <td className="py-2 px-3 text-right whitespace-nowrap">
                      {canEdit && <button onClick={() => setGapForm(gapForm?.vendor_id === g.vendor_id ? null : { vendor_id: g.vendor_id, q: '' })}
                        className={btnCls('secondary', 'sm')}>
                        {g.never_assigned ? '담당자 등록' : '후임 지정'}
                      </button>}
                    </td>
                  </tr>,
                  gapForm?.vendor_id === g.vendor_id && (
                    <tr key={`${g.vendor_id}-form`} className="bg-slate-50 border-b border-slate-200">
                      <td colSpan={8} className="py-3 px-6">
                        <div className="flex items-center gap-2 flex-wrap">
                          <input autoFocus value={gapForm.q}
                            onChange={e => setGapForm({ ...gapForm, q: e.target.value })}
                            placeholder="담당자 이름 검색 또는 신규 이름 입력"
                            className={fieldBox({ noWidth: true, extra: 'w-64' })} />
                          <select value={gapStaff} onChange={e => setGapStaff(e.target.value)}
                            className={fieldBox({ noWidth: true })} title="이 고객의 다올 담당 — 필수">
                            <option value="">다올 담당 선택 *</option>
                            {emps.map(e => <option key={e.id} value={e.id}>{e.name}</option>)}
                          </select>
                          {gapCandidates.map(c => (
                            <button key={c.contact_id} disabled={busy}
                              onClick={() => post({ action: 'assign', contact_id: c.contact_id, vendor_id: g.vendor_id, staff_employee_id: gapStaff || undefined },
                                `${c.name} → ${g.vendor_name} 배정 완료`).then(okd => okd && setGapForm(null))}
                              className="px-2.5 py-1 text-xs rounded-full border border-green-300 bg-green-50 text-green-700 hover:bg-green-100">
                              {c.name}{c.vendor_name ? ` (현 ${c.vendor_name})` : ' (소속 없음)'} 배정
                            </button>
                          ))}
                          {gapForm.q.trim() && (
                            <button disabled={busy}
                              onClick={() => post({ action: 'create_contact', name: gapForm.q.trim(), vendor_id: g.vendor_id, staff_employee_id: gapStaff || undefined },
                                `${gapForm.q.trim()} 신규 등록 + ${g.vendor_name} 배정 완료`).then(okd => okd && setGapForm(null))}
                              className="px-2.5 py-1 text-xs rounded-full border border-slate-400 bg-white text-slate-800 hover:bg-slate-100">
                              &ldquo;{gapForm.q.trim()}&rdquo; 신규 인물로 등록
                            </button>
                          )}
                          <button onClick={() => setGapForm(null)} className="text-xs text-slate-500 hover:text-slate-700 ml-auto">닫기</button>
                        </div>
                        <p className="text-xs text-slate-500 mt-2">기존 인물을 선택하면 그 인물의 이력에 이 거래처 배정이 추가됩니다 (이동이면 상세에서 이동 처리 사용).</p>
                      </td>
                    </tr>
                  ),
                ])}
                {!bundle.gaps.length && (
                  <tr><td colSpan={8} className="py-14 text-center text-slate-500 text-sm">담당 공백 거래처가 없습니다.</td></tr>
                )}
              </tbody>
            </table>
          </div>
          {bundle.gaps.length > 0 && (
            <Pager className="mt-3" page={gapPg.cur} total={bundle.gaps.length} pageSize={GAP_PAGE_SIZE} unit="곳"
              note={<span className="text-slate-500">직전 12개월 매출이 큰 순</span>}
              onPage={n => { setGapPage(n); gapRef.current?.scrollIntoView({ block: 'start' }) }} />
          )}
        </>
      ) : tab === 'review' ? (
        <>
          <p className="text-xs text-slate-500 mb-3">
            상담일지·주문 저장이 자동으로 처리한 인물 등록·이동·동명 충돌입니다. 자동 처리는 이미 반영돼 있고,
            여기서는 결과가 맞는지 확인만 하면 됩니다 (동일인이면 병합, 이동이면 이전 소속 종료).
          </p>
          <div className="bg-white border border-slate-300 rounded-xl overflow-x-auto">
            <table className="w-full text-sm">
              <thead>
                <tr className="text-left text-xs text-slate-500 border-b border-slate-300">
                  <th className="py-2.5 px-3 font-medium">일시</th>
                  <th className="py-2.5 px-3 font-medium">유형</th>
                  <th className="py-2.5 px-3 font-medium">담당자</th>
                  <th className="py-2.5 px-3 font-medium">거래처</th>
                  <th className="py-2.5 px-3 font-medium">근거 (표기 · 전화)</th>
                  <th className="py-2.5 px-3 font-medium">경로</th>
                  <th className="py-2.5 px-3 font-medium text-right">처리</th>
                </tr>
              </thead>
              <tbody>
                {(bundle.reviews ?? []).map(ev => {
                  const meta = REVIEW_META[ev.event_type]
                  return (
                    <tr key={ev.id} className="border-b border-slate-200 hover:bg-slate-50 align-middle">
                      <td className="py-2 px-3 whitespace-nowrap text-xs text-slate-600">{ev.created_at.slice(0, 10)}</td>
                      <td className="py-2 px-3 whitespace-nowrap">
                        <span className={`px-1.5 py-0.5 rounded text-xs font-semibold ${meta.cls}`} title={meta.desc}>{meta.label}</span>
                      </td>
                      <td className="py-2 px-3 whitespace-nowrap">
                        <button onClick={() => router.push(`/sales-hub/contacts/${ev.contact_id}`)}
                          className="font-medium text-blue-700 hover:underline">
                          {contactLabel(ev.contacts?.name ?? ev.detail.name ?? '')}
                        </button>
                        {ev.contacts?.code && <span className="ml-1.5 text-xs text-slate-500 tabular-nums">{ev.contacts.code}</span>}
                      </td>
                      <td className="py-2 px-3 text-xs text-slate-700 max-w-[200px] truncate">{ev.vendors?.name ?? '-'}</td>
                      <td className="py-2 px-3 text-xs text-slate-600 max-w-[240px]">
                        <span className="truncate">{ev.detail.raw_name ?? '-'}</span>
                        {ev.detail.phone && <span className="ml-1 text-slate-500">· {ev.detail.phone}</span>}
                        {ev.event_type === 'moved' && !!ev.detail.prev_assignments?.length && (
                          <div className="text-xs text-amber-700 mt-0.5">
                            기존 소속: {ev.detail.prev_assignments.map(p => p.vendor_name ?? '?').join(', ')}
                          </div>
                        )}
                        {ev.event_type === 'name_conflict' && !!ev.detail.candidates?.length && (
                          <div className="text-xs text-red-500 mt-0.5">
                            동명: {ev.detail.candidates.map(c => `${c.name}${c.code ? ` ${c.code}` : ''} (${c.vendors.join('·') || '소속 없음'})`).join(' / ')}
                          </div>
                        )}
                      </td>
                      <td className="py-2 px-3 whitespace-nowrap text-xs text-slate-600">{SOURCE_LABEL[ev.source] ?? ev.source}</td>
                      <td className="py-2 px-3 text-right whitespace-nowrap">
                        {canEdit && (
                          <div className="flex flex-wrap gap-1 justify-end">
                            {ev.event_type === 'moved' && (ev.detail.prev_assignments ?? []).map(p => (
                              <button key={p.assignment_id} disabled={busy}
                                onClick={() => post({ action: 'end_assignment', assignment_id: p.assignment_id },
                                  `${p.vendor_name ?? '이전 소속'} 배정 종료`)}
                                className="px-2 py-1 text-xs border border-amber-300 text-amber-700 rounded hover:bg-amber-50">
                                {p.vendor_name ?? '이전 소속'} 종료
                              </button>
                            ))}
                            {ev.event_type === 'name_conflict' && (ev.detail.candidates ?? []).map(c => (
                              <button key={c.contact_id} disabled={busy}
                                onClick={async () => {
                                  if (!(await confirmDialog(`${ev.contacts?.name ?? ''}을(를) ${c.name}${c.code ? ` (${c.code})` : ''}와 동일인으로 병합할까요?`))) return
                                  post({ action: 'merge_review', event_id: ev.id, source_id: ev.contact_id, target_id: c.contact_id },
                                    `${c.name}와 병합 완료`)
                                }}
                                className={btnCls('danger', 'sm')}>
                                {c.name}{c.code ? ` ${c.code}` : ''}와 병합
                              </button>
                            ))}
                            <button disabled={busy}
                              onClick={() => post({ action: 'resolve_review', event_id: ev.id },
                                ev.event_type === 'name_conflict' ? '별개 인물로 확인 완료' : '확인 완료')}
                              className={btnCls('secondary', 'sm')}>
                              {ev.event_type === 'name_conflict' ? '별개 인물 확인' : '확인'}
                            </button>
                          </div>
                        )}
                      </td>
                    </tr>
                  )
                })}
                {!(bundle.reviews ?? []).length && (
                  <tr><td colSpan={7} className="py-14 text-center text-slate-500 text-sm">확인할 자동 처리 내역이 없습니다.</td></tr>
                )}
              </tbody>
            </table>
          </div>
        </>
      ) : tab === 'dups' ? (
        <PhoneDupTab groups={bundle.phone_dups ?? []} canEdit={canEdit}
          onDone={m => { showMsg(m); load() }} onError={m => showMsg(`실패: ${m}`)} />
      ) : (
        <>
          <p className="text-xs text-slate-500 mb-3">
            주문의 담당자 표기 중 인물과 연결되지 않은 값입니다. 후보를 확인해 연결하거나, 비인명 표기는 무시(공란 처리)하세요.
            원본 주문은 수정되지 않습니다.
          </p>
          <div className="bg-white border border-slate-300 rounded-xl overflow-x-auto">
            <table className="w-full text-sm">
              <thead>
                <tr className="text-left text-xs text-slate-500 border-b border-slate-300">
                  <th className="py-2.5 px-3 font-medium">주문 표기 (원본)</th>
                  <th className="py-2.5 px-3 font-medium text-right">주문 수</th>
                  <th className="py-2.5 px-3 font-medium">거래처</th>
                  <th className="py-2.5 px-3 font-medium">최근 주문</th>
                  <th className="py-2.5 px-3 font-medium">추천 후보</th>
                  <th className="py-2.5 px-3 font-medium text-right">처리</th>
                </tr>
              </thead>
              <tbody>
                {bundle.unmatched.map(u => (
                  <tr key={`${u.vendor_id}|${u.raw_name}`} className="border-b border-slate-200 hover:bg-slate-50">
                    <td className="py-2 px-3 font-medium text-slate-900 max-w-[220px] truncate">{u.raw_name}</td>
                    <td className="py-2 px-3 text-right whitespace-nowrap">{u.order_count}건</td>
                    <td className="py-2 px-3 text-xs text-slate-600 max-w-[200px] truncate">{u.vendor_name}</td>
                    <td className="py-2 px-3 whitespace-nowrap text-xs text-slate-600">{u.last_order_date}</td>
                    <td className="py-2 px-3">
                      {u.candidates.length ? (
                        <div className="flex flex-wrap gap-1">
                          {u.candidates.map(c => (
                            <button key={c.contact_id} disabled={busy || !canEdit}
                              onClick={() => post({ action: 'link_name', vendor_id: u.vendor_id, raw_name: u.raw_name, contact_id: c.contact_id },
                                `"${u.raw_name}" → ${c.name} 연결 완료`)}
                              className={`px-2 py-0.5 text-xs rounded-full border ${
                                c.same_vendor
                                  ? 'border-green-300 bg-green-50 text-green-700 hover:bg-green-100'
                                  : 'border-amber-300 bg-amber-50 text-amber-700 hover:bg-amber-100'}`}
                              title={c.same_vendor ? '같은 거래처 소속 — 동일 추정' : '다른 거래처 동일 이름 — 동명이인 확인 필요'}>
                              {c.name}{c.vendor_name ? ` (${c.vendor_name})` : ''}{c.same_vendor ? '' : ' — 확인'}
                            </button>
                          ))}
                        </div>
                      ) : <span className="text-xs text-slate-500">후보 없음</span>}
                    </td>
                    <td className="py-2 px-3 text-right whitespace-nowrap">
                      {canEdit && <><button disabled={busy}
                        onClick={() => {
                          // 주문 표기에서 이름 · 직함을 미리 나눠 창에 채운다 (2026-12-04 — 브라우저 기본 창 3개에서 등록 창 하나로)
                          const parts = u.raw_name.replace(/님$/, '').trim().split(/\s+/)
                          setRegPreset({ vendor: { id: u.vendor_id, name: u.vendor_name }, rawName: u.raw_name, name: parts[0] ?? '', title: parts.slice(1).join(' ') })
                        }}
                        className={btnCls('secondary', 'sm', 'mr-1')}>
                        신규 인물
                      </button>
                      <button disabled={busy}
                        onClick={() => post({ action: 'ignore_name', vendor_id: u.vendor_id, raw_name: u.raw_name },
                          `"${u.raw_name}" 무시 처리 (공란 취급)`)}
                        className={btnCls('secondary', 'sm')}>
                        무시
                      </button></>}
                    </td>
                  </tr>
                ))}
                {!bundle.unmatched.length && (
                  <tr><td colSpan={6} className="py-14 text-center text-slate-500 text-sm">미확인 담당자명이 없습니다.</td></tr>
                )}
              </tbody>
            </table>
          </div>
        </>
      )}
    </div>
  )
}
