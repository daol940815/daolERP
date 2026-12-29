'use client'

import PeriodPresets from '@/components/ui/PeriodPresets'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import Link from 'next/link'
import { useRouter, useSearchParams } from 'next/navigation'
import { BranchStdHint, ExistingVendorNote, GroupStdHint, NamePreview, useVendorNameCheck } from '@/components/vendors/vendor-name-hints'
import { BankBranchSuggest } from './bank-branch-suggest'
import { getPeriodRange } from '@/lib/period-presets'
import CustomerKpiTiles, { matchCategory, OTYPE_META } from './_components/CustomerKpiTiles'
import type { KpiCategory, KpiFlags, VendorFlag } from './_components/CustomerKpiTiles'

import { btnCls, fieldBox, kpiCls, kpiLabelCls } from '@/components/ui/kit'
import { confirmDialog, alertDialog } from '@/components/ui/confirm-dialog'
import Pager, { pageSlice } from '@/components/ui/pager'
import UnlinkedLabelsChip from './unlinked-labels'
import { MISMATCH_SAVE_BLOCK } from '@/lib/vendor-mismatch-policy'

// 한 쪽에 보이는 매출처 수 (2026-12-08 — 상위 300곳만 보이던 제한을 쪽 넘김으로 바꿈)
const PAGE_SIZES = [50, 100, 300]
const PAGE_SIZE_DEFAULT = 300   // 2026-12-09 사용자 결정(전에 한 번에 보이던 수 그대로)
// 매출처 관리 허브 — 목록(A)
// 기간 매출·수금·미수·담당·상태를 매출처 단위로 요약하고, 행 클릭 시 360° 상세로 드릴다운.

interface Row {
  vendor_id: string
  vendor_name: string
  biz_number: string | null
  is_active: boolean
  individual?: boolean    // 개인 고객 전용 매출처 (115)
  group_name?: string | null       // 소속 업체 (2026-12-17)
  group_mismatch?: string | null   // 이름이 가리키는 다른 업체 — 있으면 '업체 불일치'(주문 · 상담 저장 불가)
  alias_names: string[]
  old_names?: string[]   // 옛 이름(별칭) — 검색용 (2026-11-19)
  parent_vendor_id?: string | null    // 상위 조직(120)
  alias_count: number
  card_count: number
  staff_primary: string | null
  staff_extra: number
  staff_names?: string[]   // 현재 담당 전원(주 담당 먼저)
  contact_rep: string | null
  contact_extra: number
  order_count: number
  net: number
  collected: number
  outstanding: number
  over90: number
  vip_total: number
  last_order_date: string | null
  status: string
}
interface Summary {
  active_vendors: number
  net_total: number
  collected_total: number
  outstanding_total: number
  over90_total: number
  collect_ratio: number
}

const won = (n: number) => n.toLocaleString('ko-KR')
// 카드 금액은 1,000,000원 형식 그대로 — 억·만 축약은 정확한 금액 확인이 어려워 폐기 (2026-11-11 사용자 요청, 매입처와 동일)
const eok = (n: number) => `${won(n)}원`

const STATUS_META: Record<string, { label: string; cls: string }> = {
  normal:      { label: '정상',     cls: 'bg-green-100 text-green-700' },
  outstanding: { label: '미수',     cls: 'bg-amber-100 text-amber-700' },
  late:        { label: '수금지연', cls: 'bg-orange-100 text-orange-700' },
  over90:      { label: '미수 90일 초과', cls: 'bg-red-100 text-red-700' },
  dormant:     { label: '휴면 전환', cls: 'bg-slate-100 text-slate-600' },
  no_orders:   { label: '주문 없음', cls: 'bg-slate-100 text-slate-600' },
}

export default function SalesHubPage() {
  // 주소로 필터를 받는다 (2026-12-03): ?from=&to= 또는 period=all(전체 기간) · staff=<이름|me>. staff=me = 로그인 직원(API me_name으로 바꿔 끼움).
  // 내 대시보드 '담당 지점' 카드 = lib/my-customers.ts. 옛 '내 고객'(?mine=1)도 같은 필터로 연다 — 메뉴는 폐지.
  const sp = useSearchParams()
  const legacyMine = sp.get('mine') === '1'
  const allPeriod = legacyMine || sp.get('period') === 'all'
  const [from, setFrom] = useState(() => sp.get('from') ?? getPeriodRange(allPeriod ? '전체 기간' : '당년').from)   // 관리·분석 화면 기본 = 당년
  const [to, setTo] = useState(() => sp.get('to') ?? getPeriodRange(allPeriod ? '전체 기간' : '당년').to)
  const [rows, setRows] = useState<Row[]>([])
  const [summary, setSummary] = useState<Summary | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)

  const [search, setSearch] = useState('')
  const [staffFilter, setStaffFilter] = useState(() => sp.get('staff') ?? (legacyMine ? 'me' : ''))
  const [meName, setMeName] = useState<string | null>(null)
  const [statusFilter, setStatusFilter] = useState('')
  const [vipOnly, setVipOnly] = useState(false)
  const [outstandingOnly, setOutstandingOnly] = useState(false)
  const [showInactive, setShowInactive] = useState(false)   // 비활성 거래처는 기본 숨김
  const [view, setView] = useState<'list' | 'tree'>('list')   // 조직도 보기 (하위 조직 120, 2026-11-20)
  const [indFilter, setIndFilter] = useState<'' | 'only' | 'exclude'>('')   // 개인 고객 (115)
  const [mismatchOnly, setMismatchOnly] = useState(false)   // 이름과 소속 업체가 어긋난 곳만 (2026-12-17)
  // 쪽 넘김: 목록은 이미 전부 받아 와 있고 화면에서 나눠 보인다. 쪽 · 한 쪽 줄 수는 주소에 남겨 상세에 갔다 와도 그대로
  const [page, setPage] = useState(() => Math.max(parseInt(sp.get('page') ?? '1', 10) || 1, 1))
  const [pageSize, setPageSize] = useState(() => { const n = parseInt(sp.get('size') ?? '', 10); return PAGE_SIZES.includes(n) ? n : PAGE_SIZE_DEFAULT })
  const listRef = useRef<HTMLDivElement>(null)

  // 고객관리 집계 (108 RPC) — 기간 필터와 독립, 기준연도 자동
  const [kpiFlags, setKpiFlags] = useState<KpiFlags | null>(null)
  const [catFilter, setCatFilter] = useState<KpiCategory | null>(null)
  useEffect(() => {
    fetch('/api/vendor-hub/customer-kpi')
      .then(r => r.json())
      .then(j => { if (j.available) setKpiFlags(j) })
      .catch(() => {})
  }, [])
  const vendorFlagMap = useMemo(() => {
    const m = new Map<string, VendorFlag>()
    kpiFlags?.vendors.forEach(f => m.set(f.vendor_id, f))
    return m
  }, [kpiFlags])

  // 신규 매출처 등록 (고객·영업 수정 권한자만 — 노출은 can_edit, 차단은 미들웨어)
  const [canEdit, setCanEdit] = useState(false)
  // 업체명 = 업체(은행·그룹), 지점명 = 지점 — 고객관리문서 은행명/지점명 칸과 같은 규칙 (2026-11-05)
  // 계산서 발행처(청구처, 114): self = 이 매출처로 발행 / other = 다른 법인(예: 주식회사 하나은행)으로 발행
  const ADD_EMPTY = { open: false, group: '', branch: '', biz: '', note: '', busy: false, msg: null as string | null,
    billMode: 'self' as 'self' | 'other', billQ: '', billId: '', billName: '' }
  const [addForm, setAddForm] = useState(ADD_EMPTY)
  // 업체명 자동 표준화 (2026-11-19) — 표준 업체명 · 지점명 정리 · 이미 있는 매출처 확인
  const nameCheck = useVendorNameCheck('/api/vendor-hub/name-check', addForm.group, addForm.branch, { enabled: addForm.open })
  const router = useRouter()
  const [billOpts, setBillOpts] = useState<{ id: string; name: string; biz_number: string | null }[]>([])
  useEffect(() => {
    if (!addForm.open || addForm.billMode !== 'other') return
    const t = setTimeout(() => {
      fetch(`/api/vendor-hub/billing?entities=1&q=${encodeURIComponent(addForm.billQ.trim())}`).then(r => r.json())
        .then(j => setBillOpts(j.entities ?? [])).catch(() => setBillOpts([]))
    }, 250)
    return () => clearTimeout(t)
  }, [addForm.open, addForm.billMode, addForm.billQ])
  const [groupNames, setGroupNames] = useState<string[]>([])
  useEffect(() => {
    if (!addForm.open || groupNames.length) return
    fetch('/api/vendor-hub?groups=1').then(r => r.json())
      .then(j => setGroupNames(((j.groups ?? []) as { name: string }[]).map(g => g.name))).catch(() => {})
  }, [addForm.open, groupNames.length])

  const load = useCallback(async (f: string, t: string) => {
    setLoading(true); setError(null)
    try {
      const res = await fetch(`/api/vendor-hub?from=${f}&to=${t}`)
      const json = await res.json()
      if (!res.ok) throw new Error(json.error ?? '조회 실패')
      setRows(json.rows); setSummary(json.summary); setCanEdit(!!json.can_edit); setMeName(json.me_name ?? null)
    } catch (e) {
      setError(e instanceof Error ? e.message : '조회 실패')
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => { load(from, to) }, [load, from, to])

  // staff=me → 로그인 직원 이름 (직원 연결이 없는 계정이면 전체)
  useEffect(() => {
    if (staffFilter === 'me' && !loading) setStaffFilter(meName ?? '')
  }, [staffFilter, meName, loading])

  // 이 화면에 있는 채로 사이드바 '매출처 관리'(쿼리 없는 주소)를 누르면 기본 필터로 되돌린다 — 아래 동기화가 주소에 항상 쿼리를 남기므로 빈 쿼리 = 새 진입
  const spKey = sp.toString()
  useEffect(() => {
    if (spKey) return
    const d = getPeriodRange('당년')
    setFrom(d.from); setTo(d.to); setStaffFilter(''); setPage(1); setPageSize(PAGE_SIZE_DEFAULT)
  }, [spKey])

  // 필터를 주소에 남긴다 — 상세에 갔다가 뒤로 와도 기간 · 담당직원이 그대로 (화면 재조회 없이 주소만 바꿈)
  useEffect(() => {
    if (staffFilter === 'me') return
    const p = new URLSearchParams({ from, to })
    if (staffFilter) p.set('staff', staffFilter)
    if (page > 1) p.set('page', String(page))
    if (pageSize !== PAGE_SIZE_DEFAULT) p.set('size', String(pageSize))
    const url = `/sales-hub?${p}`
    if (window.location.pathname + window.location.search !== url) window.history.replaceState(window.history.state, '', url)
  }, [from, to, staffFilter, page, pageSize])


  // 담당직원 목록 = 주 · 보조 담당 전원 (2026-12-03 — 보조로 맡은 지점도 걸리게)
  const staffOf = (r: Row) => r.staff_names ?? (r.staff_primary ? [r.staff_primary] : [])
  const staffNames = useMemo(() => {
    const s = new Set<string>()
    rows.forEach(r => staffOf(r).forEach(n => s.add(n)))
    if (staffFilter && staffFilter !== 'me') s.add(staffFilter)   // 맡은 지점이 없어도 고른 이름은 보이게
    return Array.from(s).sort((a, b) => a.localeCompare(b, 'ko'))
  }, [rows, staffFilter])

  // 검색: 거래처명 + ERP 별칭 표기 + 사업자번호(숫자 3자리 이상), 공백·대소문자 무시
  const norm = (s: string) => s.toLowerCase().replace(/\s+/g, '')
  const visible = useMemo(() => rows.filter(r => {
    if (search) {
      const q = norm(search)
      const digits = search.replace(/\D/g, '')
      const hit = norm(r.vendor_name).includes(q)
        || r.alias_names.some(a => norm(a).includes(q))
        || (r.old_names ?? []).some(a => norm(a).includes(q))
        || (digits.length >= 3 && (r.biz_number ?? '').replace(/\D/g, '').includes(digits))
      if (!hit) return false
    }
    if (staffFilter && staffFilter !== 'me' && !staffOf(r).includes(staffFilter)) return false
    if (statusFilter && r.status !== statusFilter) return false
    if (vipOnly && r.vip_total <= 0) return false
    if (outstandingOnly && r.outstanding <= 0) return false
    if (!showInactive && r.is_active === false) return false
    if (mismatchOnly && !r.group_mismatch) return false
    if (indFilter === 'only' && !r.individual) return false
    if (indFilter === 'exclude' && r.individual) return false
    if (catFilter) {
      const f = vendorFlagMap.get(r.vendor_id)
      if (!f || !matchCategory(f, catFilter)) return false
    }
    return true
  }), [rows, search, staffFilter, statusFilter, vipOnly, outstandingOnly, showInactive, catFilter, vendorFlagMap, indFilter, mismatchOnly])

  // 조직도 보기: 걸러진 행 + 그 상위들(맥락)을 트리 순서로. 하위가 있는 행은 하위 포함 합계를 함께 보인다.
  const rowById = useMemo(() => new Map(rows.map(r => [r.vendor_id, r])), [rows])
  const hasOrg = useMemo(() => rows.some(r => r.parent_vendor_id), [rows])
  const display = useMemo(() => {
    type D = { r: Row; depth: number; kids: number; subNet: number; subOut: number; context: boolean }
    if (view === 'list' || !hasOrg) return visible.map(r => ({ r, depth: 0, kids: 0, subNet: r.net, subOut: r.outstanding, context: false }) as D)
    const inSet = new Set(visible.map(r => r.vendor_id))
    const ctx = new Set<string>()
    for (const r of visible) {
      let p = r.parent_vendor_id, guard = 0
      while (p && rowById.has(p) && guard++ < 10) { if (!inSet.has(p)) ctx.add(p); p = rowById.get(p)!.parent_vendor_id }
    }
    const ids = new Set([...Array.from(inSet), ...Array.from(ctx)])
    const kids = new Map<string, Row[]>()
    for (const id of Array.from(ids)) {
      const r = rowById.get(id)!; const p = r.parent_vendor_id
      if (p && ids.has(p)) kids.set(p, [...(kids.get(p) ?? []), r])
    }
    const roots = Array.from(ids).map(id => rowById.get(id)!).filter(r => !r.parent_vendor_id || !ids.has(r.parent_vendor_id))
      .sort((a, b) => a.vendor_name.localeCompare(b.vendor_name, 'ko'))
    const sum = (r: Row): [number, number] => (kids.get(r.vendor_id) ?? []).reduce<[number, number]>((a, k) => { const [n, o] = sum(k); return [a[0] + n, a[1] + o] }, [r.net, r.outstanding])
    const out: D[] = []
    const walk = (r: Row, depth: number) => {
      const ks = (kids.get(r.vendor_id) ?? []).sort((a, b) => a.vendor_name.localeCompare(b.vendor_name, 'ko'))
      const [n, o] = sum(r)
      out.push({ r, depth, kids: ks.length, subNet: n, subOut: o, context: ctx.has(r.vendor_id) })
      for (const k of ks) walk(k, depth + 1)
    }
    for (const r of roots) walk(r, 0)
    return out
  }, [view, hasOrg, visible, rowById])

  // 조건(검색 · 필터 · 기간 · 보기 · 한 쪽 줄 수)이 바뀌면 1쪽으로. 첫 조회와 staff=me 치환이 끝나기 전에는 주소의 쪽을 그대로 둔다
  const filterKey = [search, staffFilter, statusFilter, vipOnly, outstandingOnly, showInactive, view, indFilter, mismatchOnly, catFilter ?? '', from, to, pageSize].join('|')
  const filterKeyRef = useRef<string | null>(null)
  useEffect(() => {
    if (loading || staffFilter === 'me') return
    if (filterKeyRef.current !== null && filterKeyRef.current !== filterKey) setPage(1)
    filterKeyRef.current = filterKey
  }, [filterKey, loading, staffFilter])

  const pg = pageSlice(display.length, pageSize, page)
  const pageRows = useMemo(() => display.slice(pg.start, pg.end), [display, pg.start, pg.end])
  // 조직도 보기에서 쪽이 하위 조직 줄부터 시작하면, 어느 상위 조직의 이어지는 줄인지 맨 위에 알려 준다
  const carryOver = useMemo(() => {
    const first = pageRows[0]
    if (!first || first.depth === 0) return null
    const names: string[] = []
    let p = first.r.parent_vendor_id, guard = 0
    while (p && rowById.has(p) && guard++ < 10) { names.unshift(rowById.get(p)!.vendor_name); p = rowById.get(p)!.parent_vendor_id }
    return names.length ? names.join(' › ') : null
  }, [pageRows, rowById])
  const pageSum = useMemo(() => {
    const own = pageRows.filter(d => !d.context)
    return { count: own.length, net: own.reduce((t, d) => t + d.r.net, 0), collected: own.reduce((t, d) => t + d.r.collected, 0), outstanding: own.reduce((t, d) => t + d.r.outstanding, 0) }
  }, [pageRows])
  const goPage = (n: number) => { setPage(n); listRef.current?.scrollIntoView({ block: 'start' }) }
  const contextCount = display.length - visible.length   // 조직도 보기에서 맥락으로 함께 보이는 상위 조직
  const pager = (extra?: string) => (
    <Pager page={pg.cur} total={display.length} pageSize={pageSize} unit="곳" onPage={goPage} sizes={PAGE_SIZES} onSize={setPageSize} className={extra}
      note={contextCount > 0 ? <span className="text-slate-500">조건에 맞는 {visible.length.toLocaleString()}곳 + 상위 조직 {contextCount.toLocaleString()}곳</span> : undefined} />
  )

  const filterActive = !!(search || (staffFilter && staffFilter !== 'me') || statusFilter || vipOnly || outstandingOnly || catFilter || indFilter || mismatchOnly)
  const mismatchCount = useMemo(() => rows.filter(r => r.group_mismatch && (showInactive || r.is_active !== false)).length, [rows, showInactive])
  const individualCount = useMemo(() => rows.filter(r => r.individual && (showInactive || r.is_active !== false)).length, [rows, showInactive])

  // KPI는 화면에 보이는(필터 적용된) 매출처 기준으로 집계
  const kpi = useMemo(() => {
    const active = visible.filter(r => r.order_count > 0)
    const net = active.reduce((s, r) => s + r.net, 0)
    const out = active.reduce((s, r) => s + r.outstanding, 0)
    return {
      active_vendors: active.length,
      net_total: net,
      collected_total: net - out,
      outstanding_total: out,
      over90_total: active.reduce((s, r) => s + r.over90, 0),
      collect_ratio: net > 0 ? (net - out) / net : 1,
    }
  }, [visible])

  return (
    <div>
      <div className="flex items-start justify-between gap-3 flex-wrap">
        <div>
          <h1 className="text-2xl font-bold text-slate-900">매출처 관리 (지점)</h1>
          <p className="text-sm mt-0.5 text-slate-700">
            ERP 주문 기준 매출·수금·미수와 담당을 매출처 단위로 봅니다. 행 클릭 시 거래처 360° 상세로 이동합니다.
          </p>
        </div>
        <div className="flex items-center gap-2">
          <button onClick={() => {
            const p = new URLSearchParams({ from, to })
            if (search.trim()) p.set('q', search.trim())
            if (staffFilter && staffFilter !== 'me') p.set('staff', staffFilter)
            if (statusFilter) p.set('status', statusFilter)
            if (vipOnly) p.set('vip', '1')
            if (outstandingOnly) p.set('outstanding', '1')
            if (showInactive) p.set('inactive', '1')
            if (indFilter) p.set('individual', indFilter)
            if (catFilter) p.set('cat', catFilter)
            const a = document.createElement('a'); a.href = `/api/vendor-hub/export?${p}`; a.click()
          }}
            className={btnCls('secondary', 'md', 'whitespace-nowrap')}>
            ↓ 엑셀
          </button>
          <Link href="/sales-hub/bank-branches" title="은행연합회 점포 전체 — 거래 없는 점포를 찾아 매출처로 등록"
            className={btnCls('secondary', 'md', 'whitespace-nowrap')}>
            은행 점포
          </Link>
          {canEdit && (
            <Link href="/sales-hub/billing"
              className={btnCls('secondary', 'md', 'whitespace-nowrap')}>
              청구처 지정
            </Link>
          )}
          {canEdit && (
            <button onClick={() => setAddForm(f => ({ ...f, open: true, msg: null }))}
              className={btnCls('primary', 'md', 'whitespace-nowrap')}>
              매출처 등록
            </button>
          )}
        </div>
      </div>

      {addForm.open && (
        <div className="fixed inset-0 bg-slate-900/40 flex items-center justify-center z-50" onClick={() => setAddForm(f => ({ ...f, open: false }))}>
          <div className="bg-white rounded-xl shadow-2xl p-6 w-96 mx-4" onClick={e => e.stopPropagation()}>
            <h3 className="text-base font-bold text-slate-900 mb-1">신규 매출처 등록</h3>
            <p className="text-xs text-slate-500 mb-4">업체명은 은행·회사·기관 이름, 지점명은 그 아래 지점·부서입니다. 지점이 없는 단독 업체는 지점명을 비웁니다.</p>
            {addForm.msg && <p className="text-red-500 text-xs mb-3">{addForm.msg}</p>}
            <div className="space-y-3">
              <div>
                <label className="block text-xs font-medium text-slate-800 mb-1">업체명 <span className="text-red-500">*</span></label>
                <input autoFocus list="vendor-group-names" value={addForm.group} onChange={e => setAddForm(f => ({ ...f, group: e.target.value }))}
                  placeholder="예: 하나은행 · 서울대학교 · 육군본부"
                  className={fieldBox()} />
                <datalist id="vendor-group-names">
                  {groupNames.map(n => <option key={n} value={n} />)}
                </datalist>
                {nameCheck.input.group.changed || nameCheck.input.hint
                  ? <GroupStdHint c={nameCheck} onSuggest={n => setAddForm(f => ({ ...f, group: n }))} />
                  : (
                    <p className="text-xs text-slate-500 mt-1">
                      {!addForm.group.trim() ? '목록에 있는 업체를 고르면 그 업체에 연결됩니다.'
                        : groupNames.some(n => n.replace(/\s+/g, '') === addForm.group.trim().replace(/\s+/g, ''))
                          ? '기존 업체에 연결됩니다.' : '새 업체로 등록됩니다 — 오타가 아닌지 확인하세요.'}
                    </p>
                  )}
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-800 mb-1">지점명 <span className="text-slate-500">(선택 — 단독 업체는 비움)</span></label>
                <input value={addForm.branch} onChange={e => setAddForm(f => ({ ...f, branch: e.target.value }))}
                  placeholder="예: 계동지점 · 에너지자원공학과 동창회"
                  className={fieldBox()} />
                <BranchStdHint c={nameCheck} />
                <BankBranchSuggest group={addForm.group} branch={addForm.branch}
                  onError={m => setAddForm(f => ({ ...f, msg: m }))}
                  onRegistered={id => { setAddForm(ADD_EMPTY); router.push(`/sales-hub/${id}`) }} />
              </div>
              {addForm.group.trim() && <NamePreview c={nameCheck} />}
              <ExistingVendorNote c={nameCheck} />
              <div>
                <label className="block text-xs font-medium text-slate-800 mb-1">사업자번호 <span className="text-slate-500">(선택)</span></label>
                <input value={addForm.biz} onChange={e => setAddForm(f => ({ ...f, biz: e.target.value }))}
                  placeholder="000-00-00000"
                  className={fieldBox()} />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-800 mb-1">계산서 발행처</label>
                <div className="flex gap-3 text-sm text-slate-800">
                  <label className="flex items-center gap-1.5">
                    <input type="radio" checked={addForm.billMode === 'self'} onChange={() => setAddForm(f => ({ ...f, billMode: 'self' }))} />
                    이 매출처
                  </label>
                  <label className="flex items-center gap-1.5">
                    <input type="radio" checked={addForm.billMode === 'other'} onChange={() => setAddForm(f => ({ ...f, billMode: 'other' }))} />
                    다른 법인 (본점 등)
                  </label>
                </div>
                {addForm.billMode === 'other' && (
                  <div className="mt-2">
                    {addForm.billId ? (
                      <div className="flex items-center justify-between text-xs bg-blue-50 border border-blue-200 rounded-lg px-3 py-2">
                        <span className="text-blue-800 font-medium">{addForm.billName}</span>
                        <button onClick={() => setAddForm(f => ({ ...f, billId: '', billName: '' }))} className="text-blue-600 hover:underline">변경</button>
                      </div>
                    ) : (
                      <>
                        <input value={addForm.billQ} onChange={e => setAddForm(f => ({ ...f, billQ: e.target.value }))}
                          placeholder="법인명 검색 (사업자번호 있는 거래처)"
                          className={fieldBox()} />
                        <div className="max-h-36 overflow-y-auto mt-1 border border-slate-200 rounded-lg">
                          {billOpts.length === 0 && <p className="text-xs text-slate-500 px-3 py-2">검색 결과 없음</p>}
                          {billOpts.map(o => (
                            <button key={o.id} onClick={() => setAddForm(f => ({ ...f, billId: o.id, billName: o.name }))}
                              className="w-full text-left px-3 py-1.5 text-xs hover:bg-slate-50 flex justify-between gap-2">
                              <span className="text-slate-900">{o.name}</span>
                              <span className="text-slate-500 tabular-nums">{o.biz_number}</span>
                            </button>
                          ))}
                        </div>
                      </>
                    )}
                    <p className="text-xs text-slate-500 mt-1">계산서가 본점 법인 이름으로 발행되는 부서라면 그 법인을 고릅니다. 사업자번호는 비워 둡니다.</p>
                  </div>
                )}
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-800 mb-1">메모 <span className="text-slate-500">(선택)</span></label>
                <input value={addForm.note} onChange={e => setAddForm(f => ({ ...f, note: e.target.value }))}
                  className={fieldBox()} />
              </div>
            </div>
            <div className="flex gap-2 mt-5 justify-end">
              <button onClick={() => setAddForm(f => ({ ...f, open: false }))}
                className={btnCls('secondary', 'md')}>취소</button>
              {nameCheck.existing ? (
                <button onClick={() => { const id = nameCheck.existing!.id; const q = nameCheck.mismatch?.kind === 'vendor_wrong' ? '?group_change=1' : ''; setAddForm(ADD_EMPTY); router.push(`/sales-hub/${id}${q}`) }}
                  className="h-9 px-3.5 bg-blue-600 text-white rounded-lg text-sm font-semibold hover:bg-blue-700">기존 매출처 사용</button>
              ) : (
              <button disabled={addForm.busy} onClick={async () => {
                if (!addForm.group.trim()) { setAddForm(f => ({ ...f, msg: '업체명을 입력하세요.' })); return }
                if (addForm.billMode === 'other' && !addForm.billId) { setAddForm(f => ({ ...f, msg: '계산서 발행 법인을 고르세요.' })); return }
                setAddForm(f => ({ ...f, busy: true, msg: null }))
                const res = await fetch('/api/vendor-hub', {
                  method: 'POST', headers: { 'Content-Type': 'application/json' },
                  body: JSON.stringify({
                    group_name: addForm.group.trim(), branch_name: addForm.branch.trim() || undefined,
                    biz_number: addForm.biz.trim() || undefined, note: addForm.note.trim() || undefined,
                    billing_vendor_id: addForm.billMode === 'other' ? addForm.billId : undefined,
                  }),
                })
                const json = await res.json().catch(() => ({}))
                if (res.status === 409 && json.vendor_id) {
                  if (await confirmDialog(`${json.error}\n그 매출처를 열까요? (새로 만들지 않습니다)`)) { setAddForm(ADD_EMPTY); router.push(`/sales-hub/${json.vendor_id}`) }
                  else setAddForm(f => ({ ...f, busy: false, msg: json.error }))
                  return
                }
                if (!res.ok) { setAddForm(f => ({ ...f, busy: false, msg: json.error ?? '등록 실패' })); return }
                if (json.billing_warning) await alertDialog(`매출처는 등록되었습니다. 다만 청구처 지정은 실패했습니다: ${json.billing_warning}`)
                setAddForm(ADD_EMPTY)
                setGroupNames([])
                load(from, to)
              }}
                className={btnCls('primary', 'md')}>
                {addForm.busy ? '등록 중...' : '등록'}
              </button>
              )}
            </div>
          </div>
        </div>
      )}

      {staffFilter && staffFilter !== 'me' && staffFilter === meName && !loading && !error && !rows.some(r => staffOf(r).includes(staffFilter)) && (
        <div className="mt-4 bg-white border border-slate-300 rounded-xl px-6 py-6 text-center">
          <p className="text-base font-semibold text-slate-900">담당 지점 없음</p>
          <p className="text-sm text-slate-600 mt-1">내 이름으로 지정된 담당 지점이 없습니다. 담당 지정은 거래처 상세에서 합니다. 담당직원 필터를 풀면 전체 매출처가 보입니다.</p>
        </div>
      )}

      {/* 기간 빠른 선택 — 다른 목록 화면(거래내역·법인카드·ERP 주문내역)과 동일하게 필터 바 위 별도 행 */}
      <PeriodPresets from={from} to={to} onChange={(f, t) => { setFrom(f); setTo(t) }} className="mt-4 mb-2" />

      {/* 필터 — 검색창이 맨 앞 */}
      <div className="flex items-center gap-1.5 flex-wrap">
        <input value={search} onChange={e => setSearch(e.target.value)} placeholder="매출처명 · 옛 이름 · 주문 표기 · 사업자번호 검색"
          className="border border-slate-400 rounded-lg px-3 py-1 text-xs w-72" />
        <input type="date" value={from} onChange={e => setFrom(e.target.value)}
          className="border border-slate-400 rounded px-2 py-1 text-xs" />
        <span className="text-slate-500 text-xs">~</span>
        <input type="date" value={to} onChange={e => setTo(e.target.value)}
          className="border border-slate-400 rounded px-2 py-1 text-xs" />
        <select value={staffFilter} onChange={e => setStaffFilter(e.target.value)}
          className="border border-slate-400 rounded px-2 py-1 text-xs">
          <option value="">담당직원: 전체</option>
          {staffNames.map(n => <option key={n} value={n}>담당직원: {n}{n === meName ? ' (나)' : ''}</option>)}
        </select>
        <select value={statusFilter} onChange={e => setStatusFilter(e.target.value)}
          className="border border-slate-400 rounded px-2 py-1 text-xs">
          <option value="">상태: 전체</option>
          {Object.entries(STATUS_META).map(([k, v]) => <option key={k} value={k}>{v.label}</option>)}
        </select>
        <label className="text-xs text-slate-700 flex items-center gap-1">
          <input type="checkbox" checked={vipOnly} onChange={e => setVipOnly(e.target.checked)} /> VIP 매출 있는 곳
        </label>
        <label className="text-xs text-slate-700 flex items-center gap-1">
          <input type="checkbox" checked={outstandingOnly} onChange={e => setOutstandingOnly(e.target.checked)} /> 미수 있는 곳만
        </label>
        <label className="text-xs text-slate-700 flex items-center gap-1">
          <input type="checkbox" checked={showInactive} onChange={e => setShowInactive(e.target.checked)} /> 비활성 포함
        </label>
        {hasOrg && (
          <span className="inline-flex border border-slate-400 rounded-lg overflow-hidden" title="하위 조직(팀 · 부서)을 상위 조직 아래로 묶어 봅니다">
            <button onClick={() => setView('list')} className={`px-2.5 py-1 text-xs ${view === 'list' ? 'bg-slate-900 text-white font-bold' : 'bg-white text-slate-700'}`}>목록</button>
            <button onClick={() => setView('tree')} className={`px-2.5 py-1 text-xs ${view === 'tree' ? 'bg-slate-900 text-white font-bold' : 'bg-white text-slate-700'}`}>조직도</button>
          </span>
        )}
        {/* 0곳이어도 늘 보인다(2026-12-18 사용자 결정) — 안 보이면 "없는 것"인지 "기능이 없는 것"인지 알 수 없었다 */}
        <button onClick={() => setMismatchOnly(v => !v)} disabled={mismatchCount === 0 && !mismatchOnly}
          title={mismatchCount === 0
            ? `이름과 소속 업체가 어긋난 매출처가 없습니다${showInactive ? '' : '(비활성 매출처는 "비활성 포함"을 켜야 셉니다)'}`
            : `이름은 다른 업체로 시작하는데 소속 업체가 다른 매출처 — ${MISMATCH_SAVE_BLOCK ? '주문 · 상담을 저장할 수 없습니다' : '주문에 소속 업체 이름이 찍힙니다'}. 매출처 상세 › 소속 업체 변경에서 고칩니다`}
          className={`px-2.5 py-1 rounded-full text-xs font-bold border ${mismatchOnly ? 'bg-red-600 text-white border-red-600'
            : mismatchCount === 0 ? 'bg-white text-slate-600 border-slate-300 cursor-default' : 'bg-red-50 text-red-700 border-red-300'}`}>
          업체 불일치 {mismatchCount}
        </button>
        <UnlinkedLabelsChip onChanged={() => load(from, to)} />
        {individualCount > 0 && (
          <select value={indFilter} onChange={e => setIndFilter(e.target.value as '' | 'only' | 'exclude')}
            className="border border-slate-400 rounded px-2 py-1 text-xs">
            <option value="">개인 고객: 포함</option>
            <option value="only">개인 고객만 ({individualCount})</option>
            <option value="exclude">개인 고객 제외</option>
          </select>
        )}
      </div>

      {/* KPI — 필터 적용된 목록 기준으로 집계 */}
      {summary && (
        <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 mt-4">
          <div className={kpiCls()}>
            <div className={kpiLabelCls}>활성 매출처{filterActive && <span className="ml-1 text-blue-600 font-semibold">(필터 적용)</span>}</div>
            <div className="text-xl font-extrabold tabular-nums">{kpi.active_vendors.toLocaleString()}곳</div>
            <div className="text-xs text-slate-500 mt-0.5">
              {filterActive ? `전체 ${summary.active_vendors.toLocaleString()}곳 중` : '기간 내 주문 발생 기준'}
            </div>
          </div>
          <div className={kpiCls()}>
            <div className={kpiLabelCls}>기간 매출 (ERP 순매출)</div>
            <div className="text-xl font-extrabold tabular-nums">{eok(kpi.net_total)}</div>
            <div className="text-xs text-slate-500 mt-0.5">
              {filterActive ? `전체 ${eok(summary.net_total)} 중` : '취소·VIP·선결제 품목 제외'}
            </div>
          </div>
          <div className={kpiCls()}>
            <div className={kpiLabelCls}>수금율 (ERP 기준)</div>
            <div className="text-xl font-extrabold tabular-nums">{(kpi.collect_ratio * 100).toFixed(1)}%</div>
            <div className="text-xs text-slate-500 mt-0.5">수금 {eok(kpi.collected_total)}</div>
          </div>
          <div className={kpiCls()}>
            <div className={kpiLabelCls}>미수 잔액</div>
            <div className="text-xl font-extrabold tabular-nums text-red-600">{eok(kpi.outstanding_total)}</div>
            <div className="text-xs text-slate-500 mt-0.5">90일 초과 {eok(kpi.over90_total)} 포함</div>
          </div>
        </div>
      )}

      {/* 고객관리 집계 — 투트랙 타일 (108 미적용 시 자동 숨김) */}
      <CustomerKpiTiles mode="vendor" flags={kpiFlags} filter={catFilter} onFilter={setCatFilter} />

      {error && <div className="mt-4 px-4 py-2.5 bg-red-50 text-red-700 text-sm rounded-lg">{error}</div>}

      {/* 목록 — 쪽 넘김은 표 위 · 아래 두 곳 */}
      <div ref={listRef} className="scroll-mt-3">{!loading && display.length > 0 && pager('mt-4')}</div>
      <div className="bg-white border border-slate-300 rounded-xl mt-2 overflow-x-auto">
        {loading ? (
          <div className="text-center py-20 text-slate-500">집계 중...</div>
        ) : (
          <table className="w-full text-sm min-w-[980px]">
            <thead>
              <tr className="bg-slate-50 text-slate-600 text-xs border-b border-slate-300">
                <th className="py-2 px-3 text-left font-medium">매출처</th>
                <th className="py-2 px-3 text-left font-medium">담당직원</th>
                <th className="py-2 px-3 text-left font-medium">거래처 담당자</th>
                {kpiFlags && <th className="py-2 px-3 text-left font-medium">고객관리</th>}
                <th className="py-2 px-3 text-right font-medium">기간 매출</th>
                <th className="py-2 px-3 text-right font-medium">수금액</th>
                <th className="py-2 px-3 text-left font-medium w-32">수금율</th>
                <th className="py-2 px-3 text-right font-medium">미수잔액</th>
                <th className="py-2 px-3 text-left font-medium">최근 주문</th>
                <th className="py-2 px-3 text-left font-medium">상태</th>
                {canEdit && <th className="py-2 px-3 text-left font-medium">관리</th>}
              </tr>
            </thead>
            <tbody>
              {carryOver && (
                <tr className="border-b border-slate-200 bg-slate-50">
                  <td colSpan={(kpiFlags ? 10 : 9) + (canEdit ? 1 : 0)} className="py-1.5 px-3 text-xs text-slate-600">앞 페이지에서 이어짐 — 상위: <b className="text-slate-800">{carryOver}</b></td>
                </tr>
              )}
              {pageRows.map(({ r, depth, kids, subNet, subOut, context }) => {
                const ratio = r.net > 0 ? r.collected / r.net : 1
                const parentName = r.parent_vendor_id ? rowById.get(r.parent_vendor_id)?.vendor_name ?? null : null
                const meta = STATUS_META[r.status] ?? STATUS_META.normal
                return (
                  <tr key={r.vendor_id} className={`border-b border-slate-200 hover:bg-blue-50/40 ${context ? 'opacity-60' : ''}`}>
                    <td className="py-2 px-3">
                      <Link href={`/sales-hub/${r.vendor_id}?from=${from}&to=${to}${staffFilter && staffFilter !== 'me' ? `&staff=${encodeURIComponent(staffFilter)}` : ''}`} className="block" style={depth ? { paddingLeft: `${depth * 1.1}rem` } : undefined}>
                        <div className="font-semibold text-slate-900">
                          {depth > 0 && <span className="text-slate-400 font-normal mr-1">└</span>}
                          {r.vendor_name}
                          {kids > 0 && <span className="ml-1.5 px-1.5 py-0.5 rounded text-xs font-semibold bg-slate-100 text-slate-600 align-middle">하위 {kids}</span>}
                          {r.individual && <span className="ml-1.5 px-1.5 py-0.5 rounded text-xs font-semibold bg-violet-100 text-violet-700 align-middle">개인 고객</span>}
                          {r.group_mismatch && <span className="ml-1.5 px-1.5 py-0.5 rounded text-xs font-semibold bg-red-100 text-red-700 align-middle" title={`소속 업체는 ${r.group_name ?? '-'}인데 이름이 ${r.group_mismatch}(으)로 시작합니다`}>업체 불일치</span>}
                          {r.is_active === false && <span className="ml-1.5 px-1.5 py-0.5 rounded text-xs font-semibold bg-slate-200 text-slate-700 align-middle">비활성</span>}
                        </div>
                        <div className="text-xs text-slate-500">
                          {r.group_name && !r.individual && <span className={r.group_mismatch ? 'text-red-700 font-bold' : 'text-slate-600'}>{r.group_name} · </span>}
                          {view === 'list' && parentName && <span className="text-slate-600">상위: {parentName} · </span>}
                          주문 표기 {r.alias_count} · 카드 {r.card_count || '-'}{r.vip_total > 0 ? ` · VIP 누적 ${eok(r.vip_total)}` : ''}
                        </div>
                      </Link>
                    </td>
                    <td className="py-2 px-3 whitespace-nowrap">
                      {r.staff_primary ?? <span className="text-slate-400">-</span>}
                      {r.staff_extra > 0 && <span className="ml-1 px-1.5 py-0.5 bg-slate-100 text-slate-600 rounded-full text-xs font-bold">+{r.staff_extra}</span>}
                    </td>
                    <td className="py-2 px-3 whitespace-nowrap">
                      {r.contact_rep ?? <span className="text-slate-400">-</span>}
                      {r.contact_extra > 0 && <span className="ml-1 px-1.5 py-0.5 bg-slate-100 text-slate-600 rounded-full text-xs font-bold">+{r.contact_extra}</span>}
                    </td>
                    {kpiFlags && (() => {
                      const f = vendorFlagMap.get(r.vendor_id)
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
                    <td className="py-2 px-3 text-right tabular-nums">
                      {won(r.net)}
                      {kids > 0 && subNet !== r.net && <div className="text-xs text-slate-500">하위 포함 {won(subNet)}</div>}
                      {kids > 0 && subOut > 0 && <div className="text-xs text-red-500">하위 포함 미수 {won(subOut)}</div>}
                    </td>
                    <td className="py-2 px-3 text-right tabular-nums">{won(r.collected)}</td>
                    <td className="py-2 px-3">
                      <div className="flex items-center gap-2">
                        <div className="w-16 h-2 bg-slate-100 rounded-full overflow-hidden">
                          <div className="h-full bg-blue-600 rounded-full" style={{ width: `${Math.min(100, ratio * 100)}%` }} />
                        </div>
                        <span className="tabular-nums text-xs">{(ratio * 100).toFixed(0)}%</span>
                      </div>
                    </td>
                    <td className={`py-2 px-3 text-right tabular-nums ${r.outstanding > 0 ? 'text-red-600 font-medium' : 'text-slate-500'}`}>
                      {won(r.outstanding)}
                    </td>
                    <td className="py-2 px-3 tabular-nums text-slate-600 text-xs">{r.last_order_date ?? '-'}</td>
                    <td className="py-2 px-3">
                      <span className={`inline-block px-2 py-0.5 rounded text-xs font-semibold ${meta.cls}`}>{meta.label}</span>
                    </td>
                    {canEdit && (
                      <td className="py-2 px-3 whitespace-nowrap">
                        {r.is_active === false ? (
                          <button onClick={async () => {
                            const res = await fetch(`/api/vendor-hub/${r.vendor_id}`, {
                              method: 'PATCH', headers: { 'Content-Type': 'application/json' },
                              body: JSON.stringify({ is_active: true }),
                            })
                            if (res.ok) load(from, to)
                          }}
                            className="px-2 py-0.5 border border-emerald-200 text-emerald-700 rounded text-xs hover:bg-emerald-50">재활성</button>
                        ) : (
                          <button onClick={async () => {
                            if (!(await confirmDialog(`'${r.vendor_name}' 매출처를 삭제할까요?\n연결된 데이터가 있으면 삭제 대신 비활성 처리를 안내합니다.\n이미 해제된 담당직원 기록은 매출처와 함께 지워집니다.`))) return
                            const res = await fetch(`/api/vendor-hub/${r.vendor_id}`, { method: 'DELETE' })
                            const json = await res.json().catch(() => ({}))
                            if (res.ok) { load(from, to); return }
                            if (res.status === 409) {
                              const summary = Object.entries(json.linked ?? {}).map(([k, v]) => `${k} ${v}건`).join(' · ')
                              if (await confirmDialog(`연결된 데이터가 있어 삭제할 수 없습니다 (${summary}).\n대신 비활성 처리할까요? 이력·회계 연결은 보존됩니다.`)) {
                                const r2 = await fetch(`/api/vendor-hub/${r.vendor_id}`, {
                                  method: 'PATCH', headers: { 'Content-Type': 'application/json' },
                                  body: JSON.stringify({ is_active: false }),
                                })
                                if (r2.ok) load(from, to)
                              }
                            } else await alertDialog(json.error ?? '삭제 실패')
                          }}
                            className={btnCls('danger', 'sm')}>삭제</button>
                        )}
                      </td>
                    )}
                  </tr>
                )
              })}
              {!visible.length && (
                <tr><td colSpan={(kpiFlags ? 10 : 9) + (canEdit ? 1 : 0)} className="text-center py-14 text-slate-500 text-sm">조건에 맞는 매출처가 없습니다.</td></tr>
              )}
            </tbody>
            {/* 이 페이지 소계 — 지금 보이는 줄만 더한 것(위 요약 카드는 전체 기준). 조직도 보기의 맥락 줄(흐린 상위 조직)은 뺀다 */}
            {pg.pages > 1 && pageSum.count > 0 && (
              <tfoot>
                <tr className="border-t-2 border-slate-300 bg-slate-50 font-semibold text-slate-900">
                  <td colSpan={3 + (kpiFlags ? 1 : 0)} className="py-2 px-3">
                    이 페이지 소계 <span className="font-normal text-slate-600">{pageSum.count.toLocaleString()}곳 · 전체 합계는 위 요약 카드</span>
                  </td>
                  <td className="py-2 px-3 text-right tabular-nums">{won(pageSum.net)}</td>
                  <td className="py-2 px-3 text-right tabular-nums">{won(pageSum.collected)}</td>
                  <td className="py-2 px-3 tabular-nums text-xs">{pageSum.net > 0 ? `${((pageSum.collected / pageSum.net) * 100).toFixed(0)}%` : '-'}</td>
                  <td className={`py-2 px-3 text-right tabular-nums ${pageSum.outstanding > 0 ? 'text-red-600' : ''}`}>{won(pageSum.outstanding)}</td>
                  <td colSpan={2 + (canEdit ? 1 : 0)} />
                </tr>
              </tfoot>
            )}
          </table>
        )}
      </div>
      {!loading && pg.pages > 1 && pager('mt-3')}
      <p className="text-xs text-slate-500 mt-2">
        {`${visible.length.toLocaleString()}곳 · `}
        매출·미수는 ERP 원본(주문·미수금) 기준 · 휴면 = 최근 6개월 주문 없음
      </p>
    </div>
  )
}
