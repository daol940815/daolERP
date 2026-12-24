'use client'

import PeriodPresets from '@/components/ui/PeriodPresets'
import { Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useSearchParams } from 'next/navigation'
import { AgGridReact } from 'ag-grid-react'
import {
  AllCommunityModule,
  ModuleRegistry,
  type ColDef,
  type CellValueChangedEvent,
  type ICellRendererParams,
  type ValueGetterParams,
  type ValueSetterParams,
  type ValueFormatterParams,
  type RowStyle,
} from 'ag-grid-community'
import 'ag-grid-community/styles/ag-grid.css'
import 'ag-grid-community/styles/ag-theme-quartz.css'
import type { Transaction, Account } from '@/types/transaction'
import type { BankAccount } from '@/types/bank-account'
import type { Vendor } from '@/types/tax-invoice'
import SearchableCellEditor from '@/components/ui/SearchableCellEditor'
import TxFilterBar from '@/components/transactions/TxFilterBar'
import { STATUS_LABEL, describeFilter, highlightTerms, matchAll, parseQuery, serializeQuery, type TxFilter, type TxStatus } from '@/lib/tx-filter'

import { btnCls, chipCls, fieldBox } from '@/components/ui/kit'
import { confirmDialog } from '@/components/ui/confirm-dialog'
import { BankMatchPreview } from '@/components/tax-invoices/bank-match-preview'
import { VendorBulkDialog, VendorPickDialog, type LinkReq } from '@/components/transactions/vendor-link-dialogs'
import { SKIP_LABEL, type SuggestGroup, type SuggestResult } from '@/lib/tx-vendor-suggest-types'
ModuleRegistry.registerModules([AllCommunityModule])

// 적요 셀 — 검색어와 일치한 부분을 노란 표시 (통합 검색 2026-11-10)
function DescriptionCell(p: ICellRendererParams<Transaction> & { terms?: string[] }) {
  const text = String(p.value ?? '')
  const terms = (p.terms ?? []).filter(Boolean)
  if (!terms.length || !text) return <>{text}</>
  const re = new RegExp(`(${terms.map(t => t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|')})`, 'gi')
  // 캡처 그룹으로 split하면 홀수 인덱스가 일치 구간
  const parts = text.split(re)
  return (
    <>
      {parts.map((s, i) => i % 2 === 1
        ? <mark key={i} className="bg-yellow-100 rounded-sm">{s}</mark>
        : <span key={i}>{s}</span>)}
    </>
  )
}

// 금액 포맷터
const amountFmt = (p: ValueFormatterParams<Transaction, number>) =>
  p.value ? p.value.toLocaleString('ko-KR') + '원' : ''

// 거래일자 포맷터 — tx_time이 있으면 "YYYY-MM-DD HH:MM:SS"로 표시
// (같은 분 안에 여러 거래가 있는 날이 흔해서 초까지 보여야 순서 확인이 된다)
const txDateFmt = (p: ValueFormatterParams<Transaction, string>) => {
  if (!p.value) return ''
  const tx_time = p.data?.tx_time
  return tx_time ? `${p.value} ${tx_time.slice(0, 8)}` : p.value
}

// 거래일자+시간 정렬 비교 — tx_time이 없는 행은 같은 날짜 내에서 뒤로 정렬
const txDateComparator = (
  valueA: string, valueB: string,
  nodeA: { data?: Transaction } | null, nodeB: { data?: Transaction } | null,
) => {
  const a = `${valueA ?? ''} ${nodeA?.data?.tx_time ?? ''}`
  const b = `${valueB ?? ''} ${nodeB?.data?.tx_time ?? ''}`
  return a < b ? -1 : a > b ? 1 : 0
}

// 상태 배지 렌더러
function StatusBadge(p: ICellRendererParams<Transaction>) {
  const map: Record<string, { label: string; cls: string }> = {
    pending:   { label: '미검토',  cls: 'bg-slate-100 text-slate-700' },
    reviewed:  { label: '검토완료', cls: 'bg-yellow-100 text-yellow-700' },
    confirmed: { label: '확정',    cls: 'bg-green-100 text-green-700' },
  }
  const s = map[p.value as string] ?? { label: p.value, cls: 'bg-slate-100 text-slate-600' }
  return (
    <span className={`inline-block px-2 py-0.5 rounded text-xs font-medium ${s.cls}`}>
      {s.label}
    </span>
  )
}

// 이번달 기본 날짜 범위 계산
function defaultDateRange() {
  const now = new Date()
  const localFmt = (d: Date) =>
    `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
  return {
    from: localFmt(new Date(now.getFullYear(), now.getMonth(), 1)),
    to:   localFmt(now),
  }
}

// 서버 조회 조건 — 기간·계좌·거래처만. 상태·출처·금액·검색어는 불러온 행에 즉시 적용하는
// 클라이언트 필터(TxFilter, lib/tx-filter.ts)로 옮겼다 (통합 검색 2026-11-10).
interface Filters {
  from: string
  to: string
  bankAccountId: string
  vendorId: string
}

// 렌더마다 새 객체로 넘기면 AG Grid가 컬럼 정의를 매번 재적용해
// 헤더가 계속 재구성된다(필터 버튼 클릭 불가·모델 갱신 루프) — 모듈 상수로 고정
const DEFAULT_COL_DEF = { sortable: true, resizable: true, filter: true }

// 거래처 셀 에디터의 신규 등록 진입 옵션 — 계산서·ERP 어디에도 없는 실거래처를
// 통장 화면에서 만나는 즉시 등록하기 위한 흐름 (거래처 연동 재정비 3단계)
const NEW_VENDOR_OPTION = '+ 새 거래처로 등록'

// 새 거래처 등록 모달 — 등록과 동시에 해당 거래에 연결한다.
function NewVendorModal({ tx, vendors, onClose, onCreated }: {
  tx: Transaction
  vendors: Vendor[]
  onClose: () => void
  onCreated: (vendor: Vendor, txId: string) => void
}) {
  const [name, setName] = useState(((tx.counterparty_name ?? tx.description) ?? '').trim())
  const [type, setType] = useState((tx.amount_out ?? 0) > 0 ? 'vendor' : 'customer')
  const [bizNumber, setBizNumber] = useState('')
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)

  // 유사 이름 기존 거래처 경고 (중복 생성 방지)
  const normSimple = (s: string) => s.replace(/\s|주식회사|\(주\)|㈜|（주）/g, '').toLowerCase()
  const similar = useMemo(() => {
    const n = normSimple(name)
    if (n.length < 2) return []
    return vendors.filter(v => {
      const vn = normSimple(v.name)
      return vn === n || (n.length >= 3 && (vn.includes(n) || n.includes(vn)))
    }).slice(0, 3)
  }, [name, vendors])

  const submit = async () => {
    if (!name.trim()) { setError('거래처명을 입력하세요.'); return }
    setSaving(true)
    setError(null)
    const res = await fetch('/api/vendors', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: name.trim(), type, biz_number: bizNumber.trim() || undefined }),
    })
    const json = await res.json()
    if (!res.ok || !json.data) { setSaving(false); setError(json.error ?? '등록에 실패했습니다.'); return }
    const vendor: Vendor = json.data
    const patch = await fetch(`/api/transactions/${tx.id}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ vendor_id: vendor.id }),
    })
    setSaving(false)
    if (!patch.ok) { setError('거래처는 등록됐지만 거래 연결에 실패했습니다. 셀에서 다시 선택해주세요.') ; return }
    onCreated(vendor, tx.id)
    onClose()
  }

  return (
    <div className="fixed inset-0 bg-slate-900/40 flex items-center justify-center z-50" onClick={onClose}>
      <div className="bg-white rounded-xl shadow-xl p-6 w-full max-w-md" onClick={e => e.stopPropagation()}>
        <h2 className="text-lg font-bold text-slate-900 mb-1">새 거래처 등록</h2>
        <p className="text-sm text-slate-600 mb-4">
          등록과 동시에 이 거래에 연결됩니다. 이후 세금계산서가 올라오면 사업자번호가 자동 보완됩니다.
        </p>
        <label className="block text-xs text-slate-600 mb-1">거래처명</label>
        <input autoFocus value={name} onChange={e => setName(e.target.value)}
          className={fieldBox()} />
        <label className="block text-xs text-slate-600 mb-1 mt-3">유형</label>
        <select value={type} onChange={e => setType(e.target.value)}
          className={fieldBox()}>
          <option value="vendor">매입처{(tx.amount_out ?? 0) > 0 ? ' (출금 거래라 기본값)' : ''}</option>
          <option value="customer">매출처{(tx.amount_in ?? 0) > 0 ? ' (입금 거래라 기본값)' : ''}</option>
          <option value="both">매입·매출 겸용</option>
        </select>
        <label className="block text-xs text-slate-600 mb-1 mt-3">사업자번호 (선택)</label>
        <input value={bizNumber} onChange={e => setBizNumber(e.target.value)} placeholder="000-00-00000"
          className={fieldBox()} />
        {similar.length > 0 && (
          <p className="text-xs text-amber-700 bg-amber-50 border border-amber-200 rounded-lg px-3 py-2 mt-3">
            유사한 기존 거래처가 있습니다: {similar.map(v => v.name).join(', ')} — 같은 곳이면 등록 대신 셀에서 그 거래처를 선택하세요.
          </p>
        )}
        {error && <p className="text-xs text-red-500 mt-2">{error}</p>}
        <div className="flex gap-2 mt-5 justify-end">
          <button onClick={onClose} className={btnCls('secondary', 'md')}>취소</button>
          <button onClick={submit} disabled={saving}
            className={btnCls('primary', 'md')}>
            {saving ? '등록 중...' : '등록하고 이 거래에 연결'}
          </button>
        </div>
      </div>
    </div>
  )
}

interface PreviewTx {
  id: string
  tx_date: string
  tx_time?: string | null
  description: string | null
  account_alias: string | null
  bank_account_id: string | null
  amount_out?: number
  amount_in?: number
}

// 이체쌍 검토용 일시 표시 — 초까지 있어야 같은 분의 여러 이체를 구분할 수 있다
const dateTimeStr = (tx: { tx_date?: string | null; tx_time?: string | null } | null | undefined) => {
  if (!tx?.tx_date) return '—'
  const t = (tx.tx_time ?? '').slice(0, 8)
  return t ? `${tx.tx_date.slice(0, 10)} ${t}` : tx.tx_date.slice(0, 10)
}
interface PreviewPair {
  out: PreviewTx
  in: PreviewTx
  pairType?: string  // 'standard' | 'minus-account'
}

interface MatchedPair {
  pair_id: string
  out: PreviewTx
  in: PreviewTx
}

function TransactionsContent() {
  const searchParams = useSearchParams()
  const bankAccountIdParam = searchParams.get('bankAccountId') ?? ''
  const vendorIdParam      = searchParams.get('vendorId') ?? ''
  // 드릴다운 진입(이중계상 검사·원본 레코드 화면): 이 거래의 날짜·계좌로 필터를 맞추고 행을 강조
  const focusTxId          = searchParams.get('txId') ?? ''
  // 통합 검색·필터 — 주소 ?q= 에 단축 입력 문법으로 남겨 새로 고침·링크 공유에도 유지
  const qParam             = searchParams.get('q') ?? ''

  const gridRef    = useRef<AgGridReact<Transaction>>(null)
  const [txFilters, setTxFilters] = useState<TxFilter[]>(() => parseQuery(qParam))
  const txFiltersRef = useRef(txFilters)
  const uploadRef  = useRef<HTMLInputElement>(null)
  const [rowData,   setRowData]   = useState<Transaction[]>([])
  const [accounts,  setAccounts]  = useState<Account[]>([])
  const [vendors,   setVendors]   = useState<Vendor[]>([])
  const [banks,     setBanks]     = useState<BankAccount[]>([])
  const [loading,   setLoading]   = useState(false)
  const [classifying, setClassifying] = useState(false)
  const [matching,   setMatching]   = useState(false)
  // 새 거래처 등록 모달 — 대상 거래 행
  const [newVendorFor, setNewVendorFor] = useState<Transaction | null>(null)
  const [matchingVendors, setMatchingVendors] = useState(false)
  const [previewing,   setPreviewing]   = useState(false)
  const [previewPairs, setPreviewPairs] = useState<PreviewPair[] | null>(null)
  const [matchedPairs,    setMatchedPairs]    = useState<MatchedPair[] | null>(null)
  const [matchedTruncated, setMatchedTruncated] = useState(false)
  const [unlinking,       setUnlinking]       = useState<string | null>(null)
  const [importing,    setImporting]    = useState(false)
  const [selectedCount, setSelectedCount] = useState(0)
  const [acceptableCount, setAcceptableCount] = useState(0)   // 선택 중 추천만 있는 미검토 행 (검토 확정 대상)
  // 선택 작업 줄 (2026-11-16 버튼 정리): 버튼마다 실제 처리될 건수를 보여 준다
  const [selInfo, setSelInfo] = useState({ pending: 0, reviewed: 0, confirmed: 0, confirmable: 0 })
  const [moreOpen, setMoreOpen] = useState(false)
  // 계산서 매칭 미리보기 — 체크한 입금(또는 출금) 기준, 계산서 내역과 같은 창 (2026-12-14)
  const [invMatch, setInvMatch] = useState<{ direction: 'sales' | 'purchase'; ids: string[] } | null>(null)
  const [excelOpen, setExcelOpen] = useState(false)
  // 계좌 간 이체 묶기 창 — 탭 두 개(묶을 후보 | 묶인 이체). 후보는 체크한 쌍만 묶는다
  const [transferTab, setTransferTab] = useState<'cand' | 'done' | null>(null)
  const [pairSel, setPairSel] = useState<Set<number>>(new Set())
  const [transferCandCount, setTransferCandCount] = useState<number | null>(null)
  // 거래처 추천 (2026-12-21 — 방식 A): 거래처 없는 거래를 표기별로 묶은 추천(저장 없음). 목록의 거래처 칸 · 칩 · 연결 창이 함께 쓴다
  const [sug, setSug] = useState<SuggestResult | null>(null)
  const sugByTx = useMemo(() => { const m = new Map<string, SuggestGroup>(); for (const g of sug?.groups ?? []) for (const id of g.tx_ids) m.set(id, g); return m }, [sug])
  const sugRef = useRef(sugByTx)
  const [bulkOpen, setBulkOpen] = useState(false)
  const [pickOne, setPickOne] = useState<{ group: SuggestGroup; txId: string | null } | null>(null)   // 거래처 칸에서 연 작은 창
  const [pickQueue, setPickQueue] = useState<{ list: SuggestGroup[]; index: number } | null>(null)      // 고르기 이어서
  const [linkBusy, setLinkBusy] = useState(false)
  const [vendorChip, setVendorChip] = useState<'' | 'todo' | 'skip'>('')
  const vendorChipRef = useRef(vendorChip)
  const [confirmProgress, setConfirmProgress] = useState<string | null>(null)
  const [autoFetchFlag, setAutoFetchFlag] = useState(0)
  // 마지막으로 실제 불러온 조회 조건 — 기간을 바꾸고 조회를 안 누른 상태를 알려주기 위해
  // (통합 필터는 불러온 행 안에서만 거르므로, 기간만 바꾸고 검색하면 "결과 없음"이 된다 — 2026-11-10 보고)
  const [fetched, setFetched] = useState<Filters | null>(null)
  const [filters, setFilters]     = useState<Filters>(() => {
    // ?from=&to= 가 오면 그 기간으로 시작 (매입처 상세 '거래처 미연결 출금 보기' 등 드릴다운)
    const d = defaultDateRange()
    const isDate = (v: string | null) => !!v && /^\d{4}-\d{2}-\d{2}$/.test(v)
    const pf = searchParams.get('from'), pt = searchParams.get('to')
    return { from: isDate(pf) ? pf! : d.from, to: isDate(pt) ? pt! : d.to, bankAccountId: bankAccountIdParam, vendorId: vendorIdParam }
  })
  // 거래처 셀에서 직접 지정했을 때 "이 적요를 통장 키워드로 추가할까요?" (423 — 계정과목 키워드 학습과 같은 흐름)
  const [vendorKwPrompt, setVendorKwPrompt] = useState<{ vendorId: string; vendorName: string; keyword: string } | null>(null)
  const [toast, setToast]         = useState<{ msg: string; type: 'ok' | 'err' } | null>(null)
  const [keywordPrompt, setKeywordPrompt] = useState<{ accountId: string; accountName: string; keyword: string } | null>(null)
  const [journalPreview, setJournalPreview] = useState<{
    tx: Transaction
    data: {
      preview: { entry_date: string; description: string | null; lines: { side: string; account_code: string | null; account_name: string; amount: number; vendor_name: string | null }[] } | null
      reason?: string; balanced?: boolean; debit?: number; credit?: number
    }
  } | null>(null)

  // 토스트 메시지 (3초 후 자동 닫힘)
  const showToast = useCallback((msg: string, type: 'ok' | 'err' = 'ok') => {
    setToast({ msg, type })
    setTimeout(() => setToast(null), 3000)
  }, [])

  // 계정과목 맵 (id → name)
  const accountMap = useMemo(
    () => Object.fromEntries(accounts.map(a => [a.id, a])),
    [accounts],
  )

  // 거래처 맵 (id → name) — 이미 지정된 거래처 이름을 보여주는 용도라 비활성도 포함
  const vendorMap = useMemo(
    () => Object.fromEntries(vendors.map(v => [v.id, v])),
    [vendors],
  )

  // 거래처 드롭다운 보기용 라벨 (2026-10-14)
  //  · 비활성(중복 정리로 병합된) 거래처는 목록에서 뺀다 — 같은 이름이 여러 번 보이던 원인
  //  · 활성인데도 이름이 같은 거래처가 남아 있으면 사업자번호 뒤 4자리를 붙여 구분한다
  //    (이름으로 매핑하면 첫 건만 선택돼 나머지는 고를 수 없었다)
  //  · 라벨 → id 로 매핑한다
  const vendorChoices = useMemo(() => {
    const active = vendors.filter(v => v.is_active !== false)
    const nameCount = new Map<string, number>()
    for (const v of active) nameCount.set(v.name, (nameCount.get(v.name) ?? 0) + 1)
    const labelOf = (v: Vendor) => {
      if ((nameCount.get(v.name) ?? 0) <= 1) return v.name
      const tail = v.biz_number ? `사업자 …${v.biz_number.replace(/[^0-9]/g, '').slice(-4)}` : `등록 ${v.created_at.slice(0, 10)}`
      return `${v.name} (${tail})`
    }
    const byLabel = new Map<string, Vendor>()
    for (const v of active) byLabel.set(labelOf(v), v)
    return { labels: Array.from(byLabel.keys()), byLabel, labelOf }
  }, [vendors])

  // URL param(bankAccountId/vendorId) 변경 시 필터 동기화 + 자동 조회
  useEffect(() => {
    setFilters(f => ({ ...f, bankAccountId: bankAccountIdParam, vendorId: vendorIdParam }))
    // 필터 파라미터가 바뀌면 현재 필터(날짜·상태·출처)를 유지한 채 즉시 재조회
    setAutoFetchFlag(n => n + 1)
  }, [bankAccountIdParam, vendorIdParam])

  // 계정과목 + 거래처 목록 로드 (마운트 1회)
  useEffect(() => {
    fetch('/api/accounts')
      .then(r => r.json())
      .then(d => { if (d.data) setAccounts(d.data) })
      .catch(() => null)
    fetch('/api/vendors?all=true')
      .then(r => r.json())
      .then(d => { if (d.data) setVendors(d.data) })
      .catch(() => null)
  }, [])

  // 은행 계좌 목록(잔액 포함) 조회 — 거래 변경 후 잔액 갱신에 재사용
  const fetchBanks = useCallback(() => {
    fetch('/api/bank-accounts', { cache: 'no-store' })
      .then(r => r.json())
      .then(d => { if (d.data) setBanks(d.data) })
      .catch(() => null)
  }, [])

  useEffect(() => { fetchBanks() }, [fetchBanks])

  // 거래 내역 조회
  const fetchTransactions = useCallback(async () => {
    setLoading(true)
    try {
      const params = new URLSearchParams({
        status: 'all',
        source: 'all',
        ...(filters.from           && { from: filters.from }),
        ...(filters.to             && { to:   filters.to   }),
        ...(filters.bankAccountId  && { bankAccountId: filters.bankAccountId }),
        ...(filters.vendorId       && { vendorId: filters.vendorId }),
      })
      const res  = await fetch(`/api/transactions?${params}`)
      const json = await res.json()
      if (json.data) { setRowData(json.data); setFetched({ from: filters.from, to: filters.to, bankAccountId: filters.bankAccountId, vendorId: filters.vendorId }) }
      else showToast(json.error ?? '조회 실패', 'err')
    } catch {
      showToast('서버 연결 실패', 'err')
    } finally {
      setLoading(false)
    }
  }, [filters, showToast])

  // 초기 로드 + bankAccountId 변경 시 자동 재조회
  useEffect(() => { fetchTransactions() }, [autoFetchFlag]) // eslint-disable-line react-hooks/exhaustive-deps

  // 조회 조건이 불러온 것과 다른가 (기간 칩·날짜를 바꾸고 아직 조회 전)
  const stale = !!fetched && (fetched.from !== filters.from || fetched.to !== filters.to
    || fetched.bankAccountId !== filters.bankAccountId || fetched.vendorId !== filters.vendorId)

  // ?txId= 드릴다운: 거래의 날짜·계좌로 필터를 바꾼 뒤 재조회 → 조회 결과가 오면 그 행으로 이동
  useEffect(() => {
    if (!focusTxId) return
    let cancelled = false
    fetch(`/api/transactions/${focusTxId}`, { cache: 'no-store' })
      .then(r => r.json())
      .then(j => {
        if (cancelled || !j.data) return
        const d = String(j.data.tx_date).slice(0, 10)
        setFilters(f => ({ ...f, from: d, to: d, bankAccountId: j.data.bank_account_id ?? '', vendorId: '' }))
        setTxFilters([])
        setAutoFetchFlag(n => n + 1)
      })
      .catch(() => null)
    return () => { cancelled = true }
  }, [focusTxId])

  // 통합 필터 변경 → 그리드 외부 필터 재평가 + 주소 ?q= 갱신(내비게이션 없이)
  useEffect(() => {
    txFiltersRef.current = txFilters
    gridRef.current?.api?.onFilterChanged()
    if (typeof window === 'undefined') return
    const url = new URL(window.location.href)
    const q = serializeQuery(txFilters)
    if (q) url.searchParams.set('q', q); else url.searchParams.delete('q')
    window.history.replaceState(window.history.state, '', url.toString())
  }, [txFilters])
  const filterCtx = useMemo(() => ({ accountMap, vendorMap }), [accountMap, vendorMap])
  const filterCtxRef = useRef(filterCtx)
  useEffect(() => { filterCtxRef.current = filterCtx; gridRef.current?.api?.onFilterChanged() }, [filterCtx])
  const isExternalFilterPresent = useCallback(() => txFiltersRef.current.length > 0 || vendorChipRef.current !== '', [])
  const doesExternalFilterPass = useCallback((node: { data?: Transaction }) => {
    if (!node.data) return true
    if (vendorChipRef.current) {   // 거래처 연결 대상 / 연결 불필요 칩 (2026-12-21)
      const g = sugRef.current.get(node.data.id)
      if (!g || node.data.vendor_id) return false
      if (vendorChipRef.current === 'skip' ? g.status !== 'skip' : g.status === 'skip') return false
    }
    return matchAll(node.data, txFiltersRef.current, filterCtxRef.current)
  }, [])
  const terms = useMemo(() => highlightTerms(txFilters), [txFilters])
  useEffect(() => {
    if (!focusTxId || !rowData.length) return
    const api = gridRef.current?.api
    if (!api) return
    api.forEachNode(node => {
      if (node.data?.id !== focusTxId || node.rowIndex == null) return
      api.paginationGoToPage(Math.floor(node.rowIndex / 50))
      api.ensureIndexVisible(node.rowIndex, 'middle')
    })
  }, [focusTxId, rowData])

  // 셀 편집 저장 (계정과목 / 메모)
  const onCellValueChanged = useCallback(async (event: CellValueChangedEvent<Transaction>) => {
    const { data, colDef } = event
    const colId = colDef.colId ?? colDef.field ?? ''

    let body: Record<string, unknown> = {}

    if (colId === 'account') {
      // valueSetter에서 confirmed_account_id를 이미 갱신해 둠
      body = {
        confirmed_account_id: data.confirmed_account_id ?? null,
        status: data.confirmed_account_id ? 'reviewed' : 'pending',
      }
      // 행 상태도 즉시 반영
      data.status = data.confirmed_account_id ? 'reviewed' : 'pending'
      event.api.refreshCells({ rowNodes: [event.node!], columns: ['status'], force: true })
    } else if (colId === 'vendor') {
      // valueSetter에서 vendor_id를 이미 갱신해 둠
      body = { vendor_id: data.vendor_id ?? null }
      if (data.vendor_id) {
        const v = vendors.find(x => x.id === data.vendor_id)
        const kw = ((data.counterparty_name ?? data.description) ?? '').trim()
        const already = (v?.bank_keywords ?? v?.match_aliases ?? []).some(k => k && kw.toLowerCase().includes(k.toLowerCase()))
        if (v && kw.length >= 2 && kw !== v.name && !already) setVendorKwPrompt({ vendorId: v.id, vendorName: v.name, keyword: kw })
      }
    } else if (colDef.field === 'memo') {
      body = { memo: data.memo ?? null }
    } else {
      return
    }

    const res = await fetch(`/api/transactions/${data.id}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    })
    if (!res.ok) { showToast('저장 실패', 'err'); return }

    // 자동 분류 결과와 다른 계정으로 직접 분류한 경우 → 키워드 학습 제안
    if (colId === 'account' && data.confirmed_account_id && data.confirmed_account_id !== data.suggested_account_id) {
      const account = accounts.find(a => a.id === data.confirmed_account_id)
      const desc = (data.description ?? '').trim()
      const already = (account?.keywords ?? []).some(kw => desc.toLowerCase().includes(kw.toLowerCase()))
      if (account && desc && !already) {
        setKeywordPrompt({ accountId: account.id, accountName: account.name, keyword: desc })
      }
    }
  }, [showToast, accounts, vendors])

  // 통장 키워드 학습 제안 적용 — vendors.bank_keywords (423 전이면 서버가 거부 → 안내)
  const handleAddVendorKeyword = useCallback(async () => {
    if (!vendorKwPrompt) return
    const kw = vendorKwPrompt.keyword.trim()
    if (!kw) { setVendorKwPrompt(null); return }
    const v = vendors.find(x => x.id === vendorKwPrompt.vendorId)
    const existing = v?.bank_keywords ?? []
    const res = await fetch(`/api/vendors/${vendorKwPrompt.vendorId}`, {
      method: 'PATCH', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ bank_keywords: Array.from(new Set([...existing, kw])) }),
    })
    const json = await res.json().catch(() => ({}))
    if (res.ok) {
      setVendors(prev => prev.map(x => x.id === vendorKwPrompt.vendorId ? { ...x, bank_keywords: json.data?.bank_keywords ?? [...existing, kw] } : x))
      const warn: string[] = json.warnings ?? []
      showToast(warn.length ? `키워드 추가됨 · 주의: ${warn.join(' / ')}` : `"${kw}" 통장 키워드 추가 완료`, warn.length ? 'err' : 'ok')
    } else showToast(json.error ?? '키워드 추가 실패', 'err')
    setVendorKwPrompt(null)
  }, [vendorKwPrompt, vendors, showToast])

  // 키워드 학습 제안 적용
  const handleAddKeyword = useCallback(async () => {
    if (!keywordPrompt) return
    const kw = keywordPrompt.keyword.trim()
    if (!kw) { setKeywordPrompt(null); return }
    const account = accounts.find(a => a.id === keywordPrompt.accountId)
    const existing = account?.keywords ?? []
    if (existing.includes(kw)) { showToast('이미 등록된 키워드입니다'); setKeywordPrompt(null); return }

    const res = await fetch(`/api/accounts/${keywordPrompt.accountId}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ keywords: [...existing, kw] }),
    })
    if (res.ok) {
      setAccounts(prev => prev.map(a => a.id === keywordPrompt.accountId ? { ...a, keywords: [...existing, kw] } : a))
      showToast(`"${kw}" 키워드 추가 완료`)
    } else {
      showToast('키워드 추가 실패', 'err')
    }
    setKeywordPrompt(null)
  }, [keywordPrompt, accounts, showToast])

  // 일괄 확정/해제 — 대량 선택 시 URL·시간 제한을 피하기 위해 청크로 나눠 순차 호출
  const CONFIRM_CHUNK = 150

  const runBulkConfirm = useCallback(async (confirm: boolean) => {
    const selected = gridRef.current?.api.getSelectedRows() as Transaction[]
    if (!selected?.length || confirmProgress) return
    // 체크한 행 중 실제 대상만 보낸다 — 과목 확정: 계정과목이 정해진 미확정 행(이체쌍 제외) / 해제: 확정된 행
    const ids = selected
      .filter(r => confirm ? (!!r.confirmed_account_id && !r.transfer_pair_id && r.status !== 'confirmed') : r.status === 'confirmed')
      .map(r => r.id)
    if (!ids.length) { showToast(confirm ? '체크한 행 중 과목 확정할 수 있는 행이 없습니다 (계정과목이 정해진 행만)' : '체크한 행 중 확정된 행이 없습니다'); return }
    if (!(await confirmDialog(confirm
      ? `체크한 ${selected.length}건 중 ${ids.length}건을 확정하고 분개를 만듭니다.\n(계정과목이 없는 행 · 이체쌍 · 이미 확정된 행은 제외)\n\n진행할까요?`
      : `체크한 행 중 확정된 ${ids.length}건의 확정을 해제하고 분개를 취소합니다.\n\n진행할까요?`))) return
    let done = 0, skipped = 0, errors = 0
    try {
      for (let i = 0; i < ids.length; i += CONFIRM_CHUNK) {
        setConfirmProgress(`${confirm ? '확정' : '해제'} ${Math.min(i + CONFIRM_CHUNK, ids.length)}/${ids.length}건 처리 중...`)
        const res = await fetch('/api/transactions/confirm', {
          method: 'POST', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ ids: ids.slice(i, i + CONFIRM_CHUNK), confirm }),
        })
        const json = await res.json().catch(() => ({}))
        if (!res.ok) { showToast(json.error ?? `${confirm ? '확정' : '해제'} 실패 (${done}건 처리 후 중단)`, 'err'); return }
        done    += (confirm ? json.confirmed : json.unconfirmed) ?? 0
        skipped += json.skipped?.length ?? 0
        errors  += json.errors?.length ?? 0
      }
      const parts = [`${done}건 ${confirm ? '확정·전기' : '확정 해제'}`]
      if (skipped) parts.push(`${skipped}건 건너뜀(계정/이체)`)
      if (errors)  parts.push(`${errors}건 오류`)
      showToast(parts.join(' · '), errors ? 'err' : 'ok')
    } finally {
      setConfirmProgress(null)
      fetchTransactions()
    }
  }, [confirmProgress, fetchTransactions, showToast])

  // 선택된 행의 시스템 추천을 받아들여 '검토완료'로 (분개 없음 — 전기는 선택 확정이 한다)
  // 시스템이 맞게 추천한 건을 행마다 셀을 열어 같은 계정을 다시 고르던 수고를 없앤다 (2026-10-22).
  const handleAcceptSuggestions = useCallback(async () => {
    const selected = (gridRef.current?.api.getSelectedRows() ?? []) as Transaction[]
    const ids = selected
      .filter(r => r.status === 'pending' && !r.confirmed_account_id && (r.suggested_account_id || r.transfer_pair_id))
      .map(r => r.id)
    if (!ids.length || confirmProgress) { if (!ids.length) showToast('선택한 행에 받아들일 추천이 없습니다'); return }
    let accepted = 0, skipped = 0, errors = 0
    try {
      for (let i = 0; i < ids.length; i += CONFIRM_CHUNK) {
        setConfirmProgress(`추천 수락 ${Math.min(i + CONFIRM_CHUNK, ids.length)}/${ids.length}건 처리 중...`)
        const res = await fetch('/api/transactions/accept-suggestions', {
          method: 'POST', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ ids: ids.slice(i, i + CONFIRM_CHUNK) }),
        })
        const json = await res.json().catch(() => ({}))
        if (!res.ok) { showToast(json.error ?? `추천 수락 실패 (${accepted}건 처리 후 중단)`, 'err'); return }
        accepted += json.accepted ?? 0
        skipped  += (json.skipped?.no_suggestion ?? 0) + (json.skipped?.already_set ?? 0) + (json.skipped?.transfer ?? 0)
        errors   += json.errors?.length ?? 0
      }
      const parts = [`${accepted}건 검토완료`]
      if (skipped) parts.push(`${skipped}건 건너뜀`)
      if (errors)  parts.push(`${errors}건 오류`)
      showToast(parts.join(' · '), errors ? 'err' : 'ok')
    } finally {
      setConfirmProgress(null)
      fetchTransactions()
    }
  }, [confirmProgress, fetchTransactions, showToast])

  // 선택된 행 일괄 확정 (분개 자동 전기)
  const handleBulkConfirm = useCallback(() => runBulkConfirm(true), [runBulkConfirm])

  // 선택된 행 일괄 확정 해제 (분개 취소)
  const handleBulkUnconfirm = useCallback(() => runBulkConfirm(false), [runBulkConfirm])

  // 분개 미리보기 (단건 선택)
  const handlePreviewJournal = useCallback(async () => {
    const selected = gridRef.current?.api.getSelectedRows() as Transaction[]
    if (selected?.length !== 1) { showToast('미리보기는 1건만 선택하세요.', 'err'); return }
    const res = await fetch(`/api/transactions/${selected[0].id}/journal-preview`)
    const json = await res.json()
    if (!res.ok) { showToast(json.error ?? '미리보기 실패', 'err'); return }
    setJournalPreview({ tx: selected[0], data: json })
  }, [showToast])

  // 선택된 행 삭제
  const handleBulkDelete = useCallback(async () => {
    const selected = gridRef.current?.api.getSelectedRows() as Transaction[]
    if (!selected?.length) return
    if (!(await confirmDialog(`선택한 ${selected.length}건을 삭제하시겠습니까?\n이 작업은 되돌릴 수 없습니다.`))) return

    const ids = selected.map(r => r.id)
    const res = await fetch('/api/transactions', {
      method: 'DELETE',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ids }),
    })
    if (res.ok) {
      showToast(`${ids.length}건 삭제 완료`)
      fetchTransactions()
      fetchBanks()  // 거래 삭제로 최신 잔액이 바뀌므로 계좌 잔액도 갱신
    } else {
      showToast('삭제 실패', 'err')
    }
  }, [fetchTransactions, fetchBanks, showToast])

  // 자동 분류 실행
  const handleClassify = useCallback(async () => {
    const scope = filters.bankAccountId ? '지금 고른 계좌' : '전체 계좌'
    if (!(await confirmDialog(`계정과목이 없는 거래에 추천을 붙입니다.\n\n· 범위: ${scope}, 화면의 기간과 무관하게 전부\n· 추천만 붙습니다(회색 기울임). 확정은 따로 합니다.\n\n실행할까요?`))) return
    setClassifying(true)
    try {
      const body = filters.bankAccountId ? { bank_account_id: filters.bankAccountId } : {}
      const res  = await fetch('/api/transactions/classify', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      })
      const json = await res.json()
      showToast(json.message ?? '분류 완료')
      fetchTransactions()
    } catch {
      showToast('자동 분류 실패', 'err')
    } finally {
      setClassifying(false)
    }
  }, [filters.bankAccountId, fetchTransactions, showToast])

  // 이체 거래 쌍 자동 매칭
  const handleMatchTransfers = useCallback(async (pairs?: [string, string][]) => {
    setMatching(true)
    try {
      const body = { ...(filters.bankAccountId ? { bank_account_id: filters.bankAccountId } : {}), ...(pairs ? { pairs } : {}) }
      const res  = await fetch('/api/transactions/match-transfers', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      })
      const json = await res.json()
      if (json.matched > 0) {
        showToast(`${json.matched}쌍을 계좌 간 이체로 묶었습니다`)
        fetchTransactions()
      } else {
        showToast('묶을 수 있는 이체가 없습니다')
      }
      setTransferCandCount(null)
    } catch {
      showToast('이체 묶기 실패', 'err')
    } finally {
      setMatching(false)
    }
  }, [filters.bankAccountId, fetchTransactions, showToast])

  // 거래처 추천 불러오기 — 무거운 계산이라 화면을 막지 않고 뒤에서
  const loadSuggest = useCallback(async (): Promise<SuggestResult | null> => {
    try {
      const res = await fetch('/api/transactions/match-vendors', { cache: 'no-store' })
      const json = await res.json()
      if (!res.ok) return null
      setSug(json as SuggestResult)
      return json as SuggestResult
    } catch { return null }
  }, [])
  // 업로드 결과의 '거래처 추천' 링크(?vendorLink=1)로 오면 추천을 불러온 뒤 연결 창을 바로 연다
  useEffect(() => {
    loadSuggest().then(r => { if (r && searchParams.get('vendorLink') === '1' && (r.counts.sure || r.counts.pick)) setBulkOpen(true) })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [loadSuggest])
  useEffect(() => { sugRef.current = sugByTx; gridRef.current?.api?.refreshCells({ columns: ['vendor'], force: true }); gridRef.current?.api?.onFilterChanged() }, [sugByTx])
  useEffect(() => { vendorChipRef.current = vendorChip; gridRef.current?.api?.onFilterChanged() }, [vendorChip])

  // [거래처 자동 연결] — 최신 추천을 다시 계산해 확실한 것만 담은 목록 창을 연다
  const handleMatchVendors = useCallback(async () => {
    setMatchingVendors(true)
    const r = await loadSuggest()
    setMatchingVendors(false)
    if (!r) { showToast('거래처 추천을 불러오지 못했습니다', 'err'); return }
    if (!r.counts.sure && !r.counts.pick) { showToast(`연결할 수 있는 거래가 없습니다 (못 찾음 ${r.counts.none} · 연결 불필요 ${r.counts.skip})`); return }
    setBulkOpen(true)
  }, [loadSuggest, showToast])

  // 체크 · 고른 것만 연결
  const linkVendors = useCallback(async (links: LinkReq[]): Promise<boolean> => {
    if (!links.length) return false
    setLinkBusy(true)
    try {
      const res = await fetch('/api/transactions/match-vendors', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ links }) })
      const json = await res.json().catch(() => ({}))
      if (!res.ok) { showToast(json.error ?? '거래처 연결 실패', 'err'); return false }
      showToast(`${json.matched}건에 거래처를 연결했습니다${json.skipped ? ` (이미 바뀐 ${json.skipped}건 제외)` : ''}`)
      fetchTransactions(); loadSuggest()
      return true
    } catch { showToast('거래처 연결 실패', 'err'); return false }
    finally { setLinkBusy(false) }
  }, [fetchTransactions, loadSuggest, showToast])

  // 미분류 거래 엑셀 다운로드
  const handleExport = useCallback(() => {
    const params = new URLSearchParams({
      ...(filters.from          && { from: filters.from }),
      ...(filters.to            && { to:   filters.to   }),
      ...(filters.bankAccountId && { bankAccountId: filters.bankAccountId }),
    })
    const a = document.createElement('a')
    a.href = `/api/transactions/export-unclassified?${params}`
    a.click()
  }, [filters.from, filters.to, filters.bankAccountId])

  // 기간 전체 내려받기 — 통합 필터 · 머리글 필터는 무시하고 불러온 기간 · 계좌 · 거래처 전부 (서버)
  const handleExportAll = useCallback(() => {
    const f = fetched ?? filters
    const params = new URLSearchParams({
      ...(f.from          && { from: f.from }),
      ...(f.to            && { to:   f.to   }),
      ...(f.bankAccountId && { bankAccountId: f.bankAccountId }),
      ...(f.vendorId      && { vendorId: f.vendorId }),
    })
    const a = document.createElement('a')
    a.href = `/api/transactions/export?${params}`
    a.click()
  }, [filters, fetched])

  // 지금 보이는 N건 내려받기 (2026-11-16 사용자 요청) — 기간 · + 필터 · 검색어 · 머리글 필터 · 정렬을 화면 그대로.
  // 서버로 조건을 다시 보내면 화면과 어긋날 수 있어, 그리드가 걸러 놓은 행을 그대로 파일로 만든다.
  const handleExportVisible = useCallback(async () => {
    const api = gridRef.current?.api
    if (!api) return
    const rows: Transaction[] = []
    api.forEachNodeAfterFilterAndSort(n => { if (n.data) rows.push(n.data) })
    if (!rows.length) { showToast('내려받을 거래가 없습니다', 'err'); return }
    const f = fetched ?? filters
    const conds = txFiltersRef.current.map(x => { const d = describeFilter(x); return d.value ? `${d.label}: ${d.value}` : d.label })
    const bank = banks.find(b => b.id === f.bankAccountId)
    const info = [`기간 ${f.from} ~ ${f.to}`, bank && `계좌 ${bank.bank_name}`, f.vendorId && `거래처 ${vendorMap[f.vendorId]?.name ?? ''}`, ...conds]
      .filter(Boolean).join(' / ')
    const header = ['거래일자', '시각', '계좌', '내용/적요', '보낸분/받는분', '입금액', '출금액', '잔액', '계정과목', '추천 계정과목', '거래처', '상태', '메모', '연결', '출처']
    const linkOf = (r: Transaction) => [
      r.invoice_links?.length ? `계산서 ${r.invoice_links.length}건 ${r.invoice_links.reduce((x, l) => x + l.amount, 0).toLocaleString('ko-KR')}원` : '',
      r.cash_receipt_links?.length ? `현금영수증 ${r.cash_receipt_links.length}건 ${r.cash_receipt_links.reduce((x, l) => x + l.amount, 0).toLocaleString('ko-KR')}원` : '',
      r.transfer_pair_id ? '이체쌍' : '',
    ].filter(Boolean).join(', ')
    const body = rows.map(r => [
      r.tx_date.slice(0, 10), (r.tx_time ?? '').slice(0, 8), r.account_alias ?? '', r.description ?? '', r.counterparty_name ?? '',
      r.amount_in || '', r.amount_out || '', r.balance ?? '',
      r.confirmed_account_id ? accountMap[r.confirmed_account_id]?.name ?? '' : '',
      !r.confirmed_account_id && r.suggested_account_id ? accountMap[r.suggested_account_id]?.name ?? '' : '',
      r.vendor_id ? vendorMap[r.vendor_id]?.name ?? '' : '',
      STATUS_LABEL[r.status as TxStatus] ?? r.status, r.memo ?? '', linkOf(r),
      r.source === 'bank' ? '은행' : r.source === 'card' ? '카드' : r.source,
    ])
    const XLSX = await import('xlsx')
    const ws = XLSX.utils.aoa_to_sheet([[`${info} — ${rows.length.toLocaleString('ko-KR')}건`], [], header, ...body])
    ws['!cols'] = [12, 10, 18, 40, 20, 14, 14, 14, 20, 20, 24, 10, 30, 28, 8].map(wch => ({ wch }))
    const wb = XLSX.utils.book_new()
    XLSX.utils.book_append_sheet(wb, ws, '통장내역')
    XLSX.writeFile(wb, `통장내역_${f.from}~${f.to}_${rows.length}건.xlsx`)
  }, [fetched, filters, banks, vendorMap, accountMap, showToast])

  // 엑셀 업로드 → 계정과목 일괄 업데이트
  const handleImport = useCallback(async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0]
    if (!file) return
    e.target.value = ''  // 같은 파일 재업로드 허용

    setImporting(true)
    try {
      const form = new FormData()
      form.append('file', file)
      const res  = await fetch('/api/transactions/import-classifications', { method: 'POST', body: form })
      const json = await res.json()
      if (!res.ok) { showToast(json.error ?? '업로드 실패', 'err'); return }

      let msg = `${json.updated}건 계정과목 업데이트 완료`
      if (json.unknownAccounts?.length) {
        msg += ` (미인식 계정: ${(json.unknownAccounts as string[]).join(', ')})`
      }
      showToast(msg, json.unknownAccounts?.length ? 'err' : 'ok')
      fetchTransactions()
    } catch {
      showToast('업로드 실패', 'err')
    } finally {
      setImporting(false)
    }
  }, [fetchTransactions, showToast])

  // 계좌 간 이체 묶기 창 열기 — 묶을 후보(저장 없음)와 이미 묶인 쌍을 함께 불러온다
  const openTransfers = useCallback(async () => {
    setPreviewing(true)
    try {
      const params = new URLSearchParams()
      if (filters.bankAccountId) params.set('bank_account_id', filters.bankAccountId)
      const [cand, done] = await Promise.all([
        fetch(`/api/transactions/match-transfers?${params}`).then(r => r.json()),
        fetch('/api/transactions/matched-pairs').then(r => r.json()),
      ])
      const pairs = (cand.pairs ?? []) as PreviewPair[]
      setPreviewPairs(pairs)
      setPairSel(new Set(pairs.map((_, i) => i)))
      setTransferCandCount(pairs.length)
      setMatchedPairs(done.pairs ?? [])
      setMatchedTruncated(done.truncated ?? false)
      setTransferTab(pairs.length ? 'cand' : 'done')
    } catch {
      showToast('이체 내역 조회 실패', 'err')
    } finally {
      setPreviewing(false)
    }
  }, [filters.bankAccountId, showToast])
  const closeTransfers = useCallback(() => { setTransferTab(null); setPreviewPairs(null); setMatchedPairs(null) }, [])

  // 특정 쌍 매칭 해제
  const handleUnlink = useCallback(async (pairId: string) => {
    setUnlinking(pairId)
    try {
      const res = await fetch('/api/transactions/match-transfers', {
        method: 'DELETE',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ pair_id: pairId }),
      })
      if (res.ok) {
        setMatchedPairs(prev => prev?.filter(p => p.pair_id !== pairId) ?? null)
        fetchTransactions()
      } else {
        showToast('매칭 해제 실패', 'err')
      }
    } finally {
      setUnlinking(null)
    }
  }, [fetchTransactions, showToast])

  // 통계 계산
  // 이체쌍 조회용 Map: transfer_pair_id → 해당 쌍의 모든 거래 목록
  const pairMap = useMemo(() => {
    const m = new Map<string, Transaction[]>()
    for (const tx of rowData) {
      if (!tx.transfer_pair_id) continue
      if (!m.has(tx.transfer_pair_id)) m.set(tx.transfer_pair_id, [])
      m.get(tx.transfer_pair_id)!.push(tx)
    }
    return m
  }, [rowData])

  // 요약은 "화면에 실제로 보이는(그리드 필터 적용 후) 행" 기준으로 계산한다.
  // rowData만 보면 컬럼 헤더 필터로 걸러도 전체 합계가 그대로 표시된다.
  // 주의: 결과가 같으면 상태를 갱신하지 않는다 — 매번 새 배열로 setState하면
  // 재렌더 → 그리드 모델 갱신 이벤트 → 재계산의 무한 루프가 된다.
  const [visibleRows, setVisibleRows] = useState<Transaction[] | null>(null)
  const recomputeVisible = useCallback(() => {
    const api = gridRef.current?.api
    if (!api) return
    const rows: Transaction[] = []
    api.forEachNodeAfterFilter(n => { if (n.data) rows.push(n.data) })
    setVisibleRows(prev =>
      prev && prev.length === rows.length && prev.every((r, i) => r.id === rows[i].id) ? prev : rows,
    )
  }, [])

  const stats = useMemo(() => {
    const rows = visibleRows ?? rowData
    const totalIn     = rows.reduce((s, r) => s + (r.amount_in ?? 0), 0)
    const totalOut    = rows.reduce((s, r) => s + (r.amount_out ?? 0), 0)
    const pending     = rows.filter(r => r.status === 'pending').length
    const unclassified = rows.filter(r => !r.confirmed_account_id && !r.suggested_account_id).length
    return { totalIn, totalOut, pending, unclassified, total: rows.length }
  }, [visibleRows, rowData])

  // 거래처 칩 건수 — 불러온 기간의 거래처 없는 거래 기준
  const vendorCounts = useMemo(() => {
    const c = { todo: 0, skip: 0, expense: 0, finance: 0, self: 0 }
    for (const r of rowData) {
      if (r.vendor_id) continue
      const g = sugByTx.get(r.id); if (!g) continue
      if (g.status === 'skip') { c.skip++; if (g.skip) c[g.skip]++ } else c.todo++
    }
    return c
  }, [rowData, sugByTx])

  // 상태 칩 (2026-11-16): 전체 · 미검토 · 검토완료 · 확정 — 건수는 상태 조건만 뺀 나머지 통합 필터 기준
  const statusCounts = useMemo(() => {
    const rest = txFilters.filter(f => f.kind !== 'status')
    const c = { all: 0, pending: 0, reviewed: 0, confirmed: 0 }
    for (const r of rowData) {
      if (!matchAll(r, rest, filterCtx)) continue
      c.all++
      if (r.status === 'pending' || r.status === 'reviewed' || r.status === 'confirmed') c[r.status]++
    }
    return c
  }, [rowData, txFilters, filterCtx])
  const statusFilter = txFilters.find(f => f.kind === 'status')
  const activeStatus: TxStatus | 'all' | 'multi' = !statusFilter || statusFilter.kind !== 'status' ? 'all'
    : statusFilter.values.length === 1 ? statusFilter.values[0] : 'multi'
  const pickStatus = (st: TxStatus | 'all') => setTxFilters(fs => {
    const rest = fs.filter(f => f.kind !== 'status')
    return st === 'all' || activeStatus === st ? rest : [...rest, { kind: 'status', values: [st] }]
  })

  // AG Grid 컬럼 정의 (accounts 로드 후 memo 필드 처리 포함)
  const colDefs = useMemo<ColDef<Transaction>[]>(() => [
    {
      headerCheckboxSelection: true,
      // 헤더 전체선택은 현재 필터에 걸린 행만 대상으로 한다
      // (기본값은 필터 무시 전체선택이라 필터 밖 행까지 일괄 확정될 위험)
      headerCheckboxSelectionFilteredOnly: true,
      // 머리의 전체 선택은 지금 페이지만 (2026-11-16) — 50건만 고른 줄 알고 다른 페이지까지 확정하는 일 방지.
      // 걸러진 전체는 선택 작업 줄의 "걸러진 N건 모두 선택"으로
      headerCheckboxSelectionCurrentPageOnly: true,
      checkboxSelection: true,
      width: 48,
      pinned: 'left',
      resizable: false,
      sortable: false,
      filter: false,
    },
    {
      field: 'tx_date',
      headerName: '거래일자',
      width: 145,
      pinned: 'left',
      sort: 'desc',
      valueFormatter: txDateFmt,
      comparator: txDateComparator,
    },
    {
      field: 'description',
      headerName: '내용/적요',
      flex: 1,
      minWidth: 180,
      cellRenderer: DescriptionCell,
      cellRendererParams: { terms },
    },
    {
      field: 'counterparty_name',
      headerName: '보낸분/받는분',
      width: 140,
      valueFormatter: (p) => p.value ?? '',
    },
    {
      field: 'amount_in',
      headerName: '입금액',
      width: 130,
      type: 'numericColumn',
      filter: 'agNumberColumnFilter',   // 금액 열은 글자 필터가 아니라 숫자 필터(같음·이상·이하·범위)
      valueFormatter: amountFmt,
      cellStyle: { color: '#2563eb', fontWeight: 500 },
    },
    {
      field: 'amount_out',
      headerName: '출금액',
      width: 130,
      type: 'numericColumn',
      filter: 'agNumberColumnFilter',
      valueFormatter: amountFmt,
      cellStyle: { color: '#dc2626', fontWeight: 500 },
    },
    {
      field: 'balance',
      headerName: '잔액',
      width: 130,
      type: 'numericColumn',
      filter: 'agNumberColumnFilter',
      valueFormatter: (p) => p.value != null ? p.value.toLocaleString('ko-KR') + '원' : '',
      cellStyle: (p) => ({ color: (p.value ?? 0) < 0 ? '#dc2626' : '#6b7280' }),
    },
    {
      // 계정과목 인라인 편집 컬럼
      colId: 'account',
      headerName: '계정과목',
      width: 155,
      editable: true,
      cellEditor: SearchableCellEditor,
      cellEditorPopup: true,
      cellEditorParams: () => ({
        values: ['(미분류)', ...accounts.map(a => a.name)],
      }),
      // 값은 **확정 계정만** 본다. 추천 계정을 값으로 돌려주면 사용자가 같은 계정을 골랐을 때
      // 그리드가 "변경 없음"으로 보고 저장 이벤트를 띄우지 않아 미검토에 머문다 (2026-10-22 수정).
      valueGetter: (p: ValueGetterParams<Transaction>) => {
        const id = p.data?.confirmed_account_id
        if (!id) return '(미분류)'
        return accountMap[id]?.name ?? '(미분류)'
      },
      // 표시: confirmed → 볼드, suggested → 이탤릭 회색(추천), 없음 → 연회색
      cellRenderer: (p: { data?: Transaction; value?: string }) => {
        if (!p.data) return ''
        if (p.data.confirmed_account_id) return p.value ?? '(미분류)'
        if (p.data.transfer_pair_id) return '계좌 간 이체'
        if (p.data.suggested_account_id) return accountMap[p.data.suggested_account_id]?.name ?? '(미분류)'
        return '(미분류)'
      },
      // 편집 완료 시 이름 → ID 역변환하여 confirmed_account_id에 저장
      valueSetter: (p: ValueSetterParams<Transaction>) => {
        if (!p.data) return false
        const acct = accounts.find(a => a.name === p.newValue)
        p.data.confirmed_account_id = acct?.id ?? null
        return true
      },
      cellClass: (p) => {
        if (!p.data) return ''
        if (p.data.confirmed_account_id) return 'font-semibold text-slate-900'
        if (p.data.suggested_account_id) return 'italic text-slate-600'
        return 'text-slate-400'
      },
    },
    {
      // 거래처 인라인 편집 컬럼
      colId: 'vendor',
      headerName: '거래처',
      width: 150,
      editable: true,
      cellEditor: SearchableCellEditor,
      cellEditorPopup: true,
      cellEditorParams: () => ({
        values: ['(미지정)', NEW_VENDOR_OPTION, ...vendorChoices.labels],
      }),
      valueGetter: (p: ValueGetterParams<Transaction>) => {
        const id = p.data?.vendor_id
        if (!id) return '(미지정)'
        const v = vendorMap[id]
        return v ? vendorChoices.labelOf(v) : '(미지정)'
      },
      valueSetter: (p: ValueSetterParams<Transaction>) => {
        if (!p.data) return false
        // 새 거래처 등록 선택 — 값을 바꾸지 않고 등록 모달을 연다 (계산서·ERP 없는 실거래처용)
        if (p.newValue === NEW_VENDOR_OPTION) {
          setNewVendorFor({ ...p.data })
          return false
        }
        const vendor = vendorChoices.byLabel.get(String(p.newValue))
        p.data.vendor_id = vendor?.id ?? null
        return true
      },
      cellClass: (p) => p.data?.vendor_id ? 'text-slate-900' : 'text-slate-400',
      // 거래처가 비어 있으면 추천을 보여 준다 (2026-12-21) — 확실: 추천 + [연결] / 후보 여럿: [고르기] / 연결 불필요: 구분. 누르면 작은 창
      cellRenderer: (p: ICellRendererParams<Transaction>) => {
        if (!p.data) return null
        if (p.data.vendor_id) return <span>{p.value}</span>
        const g = sugRef.current.get(p.data.id)
        if (!g) return <span>{p.value}</span>
        const open = (e: React.MouseEvent) => { e.stopPropagation(); setPickOne({ group: g, txId: p.data!.id }) }
        if (g.status === 'skip') return <span className="text-xs text-slate-500" title="계정과목으로 판단 — 거래처가 필요 없는 거래입니다. 필요하면 칸을 두 번 눌러 직접 지정하세요.">연결 불필요 · {g.skip ? SKIP_LABEL[g.skip] : ''}</span>
        if (g.status === 'sure') return (
          <button onClick={open} className="text-xs text-left text-emerald-800 hover:underline" title={`추천: ${g.candidates[0].name} — 눌러서 연결`}>
            <span className="px-1 rounded bg-emerald-100 font-semibold mr-1">추천</span>{g.candidates[0].name}
          </button>
        )
        if (g.status === 'pick') return (
          <button onClick={open} className="text-xs text-amber-800 hover:underline" title="후보가 여럿입니다 — 눌러서 고르기">
            <span className="px-1 rounded bg-amber-100 font-semibold mr-1">후보 {g.candidates.length}곳</span>고르기
          </button>
        )
        return <button onClick={open} className="text-xs text-slate-500 hover:underline" title="단서를 찾지 못했습니다 — 눌러서 거래처를 검색해 연결">(미지정) 찾기</button>
      },
    },
    {
      field: 'memo',
      headerName: '메모',
      width: 150,
      editable: true,
      cellEditorParams: { maxLength: 200 },
    },
    {
      field: 'status',
      headerName: '상태',
      width: 100,
      cellRenderer: StatusBadge,
    },
    {
      // 계산서 결제연결 (계산서 쪽에서 매칭해도 여기 표시 — 양방향)
      colId: 'invoice_links',
      headerName: '계산서',
      width: 160,
      sortable: false,
      filter: false,
      cellRenderer: (p: ICellRendererParams<Transaction>) => {
        const links = p.data?.invoice_links
        if (!links?.length) return <span className="text-slate-400 text-xs">—</span>
        const first = links[0].invoice
        const label = links.length === 1
          ? `${(first.counterparty_name ?? '계산서').slice(0, 8)} ${links[0].amount.toLocaleString('ko-KR')}`
          : `계산서 ${links.length}건 연결`
        const tip = links.map(l =>
          `${l.invoice.issue_date?.slice(0, 10) ?? ''} · ${l.invoice.counterparty_name ?? '-'} · 연결 ${l.amount.toLocaleString('ko-KR')}원 (총액 ${l.invoice.total_amount.toLocaleString('ko-KR')}원)`,
        ).join('\n')
        return (
          <a
            href={`/source/tax_invoice/${first.id}`}
            className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-xs font-medium bg-sky-100 text-sky-700 hover:bg-sky-200 max-w-full overflow-hidden"
            title={tip}
            onClick={e => e.stopPropagation()}
          >
            {label}
          </a>
        )
      },
    },
    {
      // 현금영수증 연결 (425) — 연결만, 분개 영향 없음. 클릭 = 현금영수증 화면
      colId: 'cash_receipt_links',
      headerName: '현금영수증',
      width: 150,
      sortable: false,
      filter: false,
      cellRenderer: (p: ICellRendererParams<Transaction>) => {
        const links = p.data?.cash_receipt_links
        if (!links?.length) return <span className="text-slate-400 text-xs">—</span>
        const first = links[0].receipt
        const label = links.length === 1
          ? `${first.tx_date.slice(5)} ${(first.issue_type ?? '').slice(0, 3)} ${links[0].amount.toLocaleString('ko-KR')}`
          : `영수증 ${links.length}건 연결`
        const tip = links.map(l => `${l.receipt.tx_date} · ${l.receipt.issue_type ?? ''} ${l.receipt.purpose_type ?? ''} · 연결 ${l.amount.toLocaleString('ko-KR')}원 (영수증 ${Math.abs(l.receipt.amount).toLocaleString('ko-KR')}원, ${l.matched_by === 'auto' ? '자동' : '수동'})`).join('\n')
        return (
          <a href={`/cash-receipts?receiptId=${first.id}`}
            className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-xs font-medium bg-emerald-100 text-emerald-700 hover:bg-emerald-200 max-w-full overflow-hidden"
            title={tip} onClick={e => e.stopPropagation()}>
            {label}
          </a>
        )
      },
    },
    {
      field: 'transfer_pair_id',
      headerName: '이체쌍',
      width: 130,
      sortable: false,
      cellRenderer: (p: ICellRendererParams<Transaction>) => {
        if (!p.value) return <span className="text-slate-400 text-xs">—</span>
        const pair  = pairMap.get(p.value as string)
        const other = pair?.find(t => t.id !== p.data?.id)
        const alias = other?.account_alias ?? null
        const amt   = other
          ? ((other.amount_in ?? 0) > 0 ? other.amount_in : other.amount_out)
          : null
        return (
          <span
            className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-xs font-medium bg-purple-100 text-purple-700 cursor-default max-w-full"
            title={`이체쌍 ID: ${p.value}`}
          >
            {alias ?? '이체쌍'}{amt ? ` ${(amt as number).toLocaleString('ko-KR')}` : ''}
          </span>
        )
      },
    },
    {
      field: 'source',
      headerName: '출처',
      width: 70,
      valueFormatter: (p) => p.value === 'bank' ? '은행' : p.value === 'card' ? '카드' : p.value,
    },
    {
      field: 'account_alias',
      headerName: '계좌',
      width: 140,
    },
  ], [accounts, accountMap, vendors, vendorMap, pairMap, terms])

  // 현재 선택된 은행 정보 (이름 + 잔액)
  const activeBank = useMemo(() => {
    if (!filters.bankAccountId) return null
    return banks.find(b => b.id === filters.bankAccountId) ?? null
  }, [filters.bankAccountId, banks])

  // 거래처 필터 배지 표시용
  const activeVendor = useMemo(() => {
    if (!filters.vendorId) return null
    return vendorMap[filters.vendorId] ?? null
  }, [filters.vendorId, vendorMap])

  return (
    <div className="flex flex-col flex-1 min-h-0">
      <div className="flex items-center gap-3 mb-1 flex-wrap">
        {activeBank && (
          <span className="flex items-center gap-2 px-3 py-1.5 bg-slate-100 text-slate-800 rounded-full text-sm font-medium">
            {activeBank.bank_name}
            {activeBank.current_balance !== null && (
              <span className="text-slate-600 font-normal">
                잔액 <strong className={activeBank.current_balance < 0 ? 'text-red-600' : 'text-slate-900'}>
                  {activeBank.current_balance.toLocaleString('ko-KR')}원
                </strong>
              </span>
            )}
            <a
              href="/transactions"
              className="ml-1 text-slate-500 hover:text-slate-700 leading-none"
              title="필터 해제"
            >
              ✕
            </a>
          </span>
        )}
        {activeVendor && (
          <span className="flex items-center gap-2 px-3 py-1.5 bg-indigo-50 text-indigo-700 rounded-full text-sm font-medium">
            {activeVendor.name}
            <a
              href="/transactions"
              className="ml-1 text-indigo-400 hover:text-indigo-600 leading-none"
              title="필터 해제"
            >
              ✕
            </a>
          </span>
        )}
      </div>

      {/* 기간 줄: 프리셋 칩 + 날짜 from~to + 조회 (같은 줄 — 승인 시안 2026-11-10 수정 2). 서버 조회 조건. */}
      <div className="flex flex-wrap items-center gap-2 mb-2">
        {/* 기간 칩은 누르는 즉시 다시 불러온다 — 날짜 칸은 입력 중 값이 바뀌므로 조회 버튼으로 */}
        <PeriodPresets from={filters.from ?? ''} to={filters.to ?? ''} onChange={(from, to) => { setFilters(f => ({ ...f, from, to })); setAutoFetchFlag(n => n + 1) }} />
        <span className="text-slate-400 text-sm">|</span>
        <input
          type="date" value={filters.from}
          onChange={e => setFilters(f => ({ ...f, from: e.target.value }))}
          className="border border-slate-400 rounded-lg px-2 py-1 text-xs focus:outline-none focus:ring-2 focus:ring-slate-900"
        />
        <span className="text-slate-500 text-xs">~</span>
        <input
          type="date" value={filters.to}
          onChange={e => setFilters(f => ({ ...f, to: e.target.value }))}
          className="border border-slate-400 rounded-lg px-2 py-1 text-xs focus:outline-none focus:ring-2 focus:ring-slate-900"
        />
        <button
          onClick={fetchTransactions}
          disabled={loading}
          className={`px-3 py-1 rounded-lg text-xs font-medium disabled:opacity-50 ${stale && !loading ? 'bg-amber-500 text-white hover:bg-amber-600 ring-2 ring-amber-200' : 'bg-slate-900 text-white hover:bg-slate-700'}`}
          title={stale ? '기간이 바뀌었습니다. 눌러서 다시 불러오세요' : undefined}
        >
          {loading ? '조회 중...' : stale ? '조회 (기간 변경됨)' : '조회'}
        </button>
        {stale && !loading && (
          <span className="text-xs text-amber-700">기간을 바꿨습니다. 조회를 눌러야 아래 목록·검색에 반영됩니다.</span>
        )}
      </div>

      {/* 검색 줄: [+ 필터 ▾][검색창] + 적용 중 칩 + 빠른 조건 — 불러온 행에 즉시 적용 */}
      <TxFilterBar
        filters={txFilters}
        onChange={setTxFilters}
        accounts={accounts}
        vendors={vendors}
        banks={banks}
        matched={stats.total}
        total={rowData.length}
      />

      {/* 상태 칩 + 요약 + 버튼 줄 (2026-11-16 버튼 정리 — 시안 docs/mockups/통장내역_버튼정리_시안.html) */}
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2 mb-2">
        <div className="flex items-center gap-1 flex-wrap">
          {([['all', '전체'], ['pending', '미검토'], ['reviewed', '검토완료'], ['confirmed', '확정']] as const).map(([k, label]) => (
            <button key={k} onClick={() => pickStatus(k)}
              title={k === 'all' ? '상태 조건 해제' : `${label}만 보기 (다시 누르면 해제)`}
              className={chipCls(activeStatus === k)}>
              {label} <span className="tabular-nums">{statusCounts[k].toLocaleString('ko-KR')}</span>
            </button>
          ))}
          {/* 거래처 칩 (2026-12-21) — 거래처 없는 거래를 연결 대상 / 연결 불필요(경비 · 금융 · 자사)로 나눠 본다. 숫자는 불러온 기간 안 */}
          {sug && (<>
            <button onClick={() => setVendorChip(v => v === 'todo' ? '' : 'todo')}
              title="거래처가 비어 있고 연결해야 하는 거래 — 추천이 있으면 거래처 칸에 보입니다 (다시 누르면 해제)"
              className={chipCls(vendorChip === 'todo')}>
              거래처 연결 대상 <span className="tabular-nums">{vendorCounts.todo.toLocaleString('ko-KR')}</span>
            </button>
            <button onClick={() => setVendorChip(v => v === 'skip' ? '' : 'skip')}
              title={`거래처가 필요 없는 거래 — 계정과목으로 판단 (경비 ${vendorCounts.expense} · 금융 ${vendorCounts.finance} · 자사 ${vendorCounts.self})`}
              className={chipCls(vendorChip === 'skip')}>
              연결 불필요 <span className="tabular-nums">{vendorCounts.skip.toLocaleString('ko-KR')}</span>
            </button>
          </>)}
        </div>
        <div className="flex flex-wrap gap-3 text-sm">
          <span className="text-slate-600">보이는 <strong className="text-slate-900">{stats.total.toLocaleString()}건</strong></span>
          <span className="text-blue-600">입금 <strong>{stats.totalIn.toLocaleString()}원</strong></span>
          <span className="text-red-600">출금 <strong>{stats.totalOut.toLocaleString()}원</strong></span>
          {stats.unclassified > 0 && (
            <span className="text-slate-500">미분류 <strong>{stats.unclassified}건</strong></span>
          )}
        </div>

        <div className="flex gap-2 flex-wrap ml-auto">
          <input ref={uploadRef} type="file" accept=".xlsx,.xls" className="hidden" onChange={handleImport} />
          <button onClick={handleClassify} disabled={classifying}
            title="계정과목이 없는 거래에 추천을 붙입니다(키워드 · 카드 정산). 추천만 붙고 확정은 따로 합니다. 화면의 기간과 무관하게 전부 대상입니다."
            className={btnCls('secondary', 'md')}>
            {classifying ? '추천 중...' : '계정과목 자동 추천'}
          </button>
          <button onClick={handleMatchVendors} disabled={matchingVendors}
            title="거래처가 없는 거래 중 적요 · 입금자명이 한 거래처에만 일치하는 것을 찾아 보여 줍니다. 목록을 확인한 뒤 저장됩니다. 화면의 기간과 무관하게 전부 대상입니다."
            className={btnCls('secondary', 'md')}>
            {matchingVendors ? '찾는 중...' : '거래처 자동 연결'}
          </button>
          <button onClick={openTransfers} disabled={previewing}
            title="우리 계좌끼리 옮긴 돈(출금 1건 + 입금 1건)을 한 쌍으로 묶습니다. 묶을 후보를 확인해 묶거나, 이미 묶인 쌍을 해제합니다."
            className={btnCls('secondary', 'md')}>
            {previewing ? '조회 중...' : '계좌 간 이체 묶기'}
            {transferCandCount ? <span className="ml-1 text-xs text-slate-500 tabular-nums">{transferCandCount}</span> : null}
          </button>
          <div className="relative">
            <button onClick={() => setExcelOpen(v => !v)}
              className={btnCls('primary', 'md')}>
              {importing ? '올리는 중...' : '엑셀 ▾'}
            </button>
            {excelOpen && (
              <>
                <div className="fixed inset-0 z-20" onClick={() => setExcelOpen(false)} />
                <div className="absolute right-0 mt-1 w-80 max-w-[90vw] bg-white border border-slate-400 rounded-xl shadow-xl z-30 overflow-hidden text-left">
                  <button onClick={() => { setExcelOpen(false); handleExportVisible() }} className="block w-full text-left px-3 py-2.5 hover:bg-slate-50 border-b border-slate-200">
                    <span className="block text-sm font-semibold text-slate-900">지금 보이는 {stats.total.toLocaleString()}건 내려받기</span>
                    <span className="block text-xs text-slate-600">기간 · + 필터 · 검색어 · 머리글 필터 · 정렬을 화면 그대로</span>
                  </button>
                  <button onClick={() => { setExcelOpen(false); handleExportAll() }} className="block w-full text-left px-3 py-2.5 hover:bg-slate-50 border-b border-slate-200">
                    <span className="block text-sm font-semibold text-slate-900">기간 전체 {rowData.length.toLocaleString()}건 내려받기</span>
                    <span className="block text-xs text-slate-600">필터 무시 — 불러온 기간 · 계좌 전부</span>
                  </button>
                  <div className="px-3 pt-2 pb-1 text-xs text-slate-500 bg-slate-50">계정과목 일괄 입력</div>
                  <button onClick={() => { setExcelOpen(false); handleExport() }} className="block w-full text-left px-3 py-2.5 hover:bg-slate-50 border-b border-slate-200">
                    <span className="block text-sm font-semibold text-slate-900">분류용 양식 내려받기</span>
                    <span className="block text-xs text-slate-600">계정과목 없는 거래 + 추천 + 계정과목 목록</span>
                  </button>
                  <button onClick={() => { setExcelOpen(false); uploadRef.current?.click() }} disabled={importing} className="block w-full text-left px-3 py-2.5 hover:bg-slate-50 disabled:opacity-50">
                    <span className="block text-sm font-semibold text-slate-900">분류용 양식 올리기</span>
                    <span className="block text-xs text-slate-600">양식에 계정과목을 적어 올리면 검토완료로 반영</span>
                  </button>
                </div>
              </>
            )}
          </div>
        </div>
      </div>

      {/* 선택 작업 줄 — 행을 체크했을 때만. 버튼의 숫자 = 체크한 행 중 실제로 처리될 건수 */}
      {selectedCount > 0 && (
        <div className="flex flex-wrap items-center gap-2 mb-2 px-3 py-2 bg-slate-50 border border-slate-300 rounded-xl">
          <span className="text-sm font-semibold text-slate-900">{selectedCount.toLocaleString()}건 선택</span>
          <span className="text-xs text-slate-600">
            {[selInfo.pending && `미검토 ${selInfo.pending}`, selInfo.reviewed && `검토완료 ${selInfo.reviewed}`, selInfo.confirmed && `확정 ${selInfo.confirmed}`].filter(Boolean).join(' · ')}
          </span>
          {selectedCount < stats.total && (
            <button onClick={() => gridRef.current?.api.selectAll('filtered')}
              className="text-xs text-slate-700 underline hover:text-slate-900">걸러진 {stats.total.toLocaleString()}건 모두 선택</button>
          )}
          <button onClick={() => gridRef.current?.api.deselectAll()} className="text-xs text-slate-500 underline hover:text-slate-700">선택 해제</button>
          <span className="flex-1" />
          <button onClick={handleAcceptSuggestions} disabled={!!confirmProgress || acceptableCount === 0}
            title={acceptableCount > 0
              ? '체크한 행의 추천 계정과목(회색 기울임)을 받아들여 미검토 → 검토완료로 바꿉니다. 분개는 과목 확정에서 만듭니다.'
              : '체크한 행 중 추천만 있는 미검토 행이 없습니다'}
            className="px-3 py-1.5 bg-amber-500 text-white rounded-lg text-sm font-medium hover:bg-amber-600 disabled:opacity-40">
            검토 확정 {acceptableCount}건
          </button>
          <button onClick={handleBulkConfirm} disabled={!!confirmProgress || selInfo.confirmable === 0}
            title={selInfo.confirmable > 0
              ? '체크한 행 중 계정과목이 정해진 행을 확정하고 분개를 만듭니다.'
              : '체크한 행 중 계정과목이 정해진 미확정 행이 없습니다'}
            className="px-3 py-1.5 bg-green-600 text-white rounded-lg text-sm font-medium hover:bg-green-700 disabled:opacity-40">
            {confirmProgress ?? `과목 확정 ${selInfo.confirmable}건`}
          </button>
          <button onClick={handleBulkUnconfirm} disabled={!!confirmProgress || selInfo.confirmed === 0}
            title="체크한 행 중 확정된 행을 검토완료로 되돌리고 분개를 취소합니다."
            className="px-3 py-1.5 border border-green-300 rounded-lg text-sm font-medium text-green-700 bg-white hover:bg-green-50 disabled:opacity-40">
            확정 해제{selInfo.confirmed ? ` ${selInfo.confirmed}건` : ''}
          </button>
          <button onClick={() => {
              const rows = (gridRef.current?.api.getSelectedRows() ?? []) as Transaction[]
              const ins = rows.filter(r => (r.amount_in ?? 0) > 0), outs = rows.filter(r => (r.amount_out ?? 0) > 0)
              if (!ins.length && !outs.length) return
              // 입금 · 출금이 섞이면 많은 쪽 기준(매출 계산서 ↔ 입금 · 매입 계산서 ↔ 출금)
              const sales = ins.length >= outs.length
              setInvMatch({ direction: sales ? 'sales' : 'purchase', ids: (sales ? ins : outs).map(r => r.id) })
            }}
            title="체크한 입금(매출 계산서) · 출금(매입 계산서)과 짝이 맞는 계산서를 미리 보고, 체크한 것만 연결합니다"
            className={btnCls('secondary', 'md')}>
            계산서 매칭
          </button>
          <div className="relative">
            <button onClick={() => setMoreOpen(v => !v)} className={btnCls('secondary', 'md')}>더보기 ▾</button>
            {moreOpen && (
              <>
                <div className="fixed inset-0 z-20" onClick={() => setMoreOpen(false)} />
                <div className="absolute right-0 mt-1 w-56 bg-white border border-slate-400 rounded-xl shadow-xl z-30 overflow-hidden">
                  <button onClick={() => { setMoreOpen(false); handlePreviewJournal() }} disabled={selectedCount !== 1}
                    title={selectedCount !== 1 ? '1건만 체크했을 때 볼 수 있습니다' : undefined}
                    className="block w-full text-left px-3 py-2 text-sm text-slate-800 hover:bg-slate-50 disabled:opacity-40 border-b border-slate-200">분개 미리보기 (1건)</button>
                  <button onClick={() => { setMoreOpen(false); handleBulkDelete() }}
                    className="block w-full text-left px-3 py-2 text-sm text-red-600 hover:bg-red-50">체크한 {selectedCount}건 삭제</button>
                </div>
              </>
            )}
          </div>
        </div>
      )}

      {/* AG Grid */}
      <div className="ag-theme-quartz flex-1 rounded-lg overflow-hidden border border-slate-300" style={{ minHeight: 400 }}>
        <AgGridReact<Transaction>
          ref={gridRef}
          rowData={rowData}
          columnDefs={colDefs}
          defaultColDef={DEFAULT_COL_DEF}
          rowSelection="multiple"
          suppressRowClickSelection
          onSelectionChanged={(e) => {
            const rows = e.api.getSelectedRows() as Transaction[]
            setSelectedCount(rows.length)
            setAcceptableCount(rows.filter(r => r.status === 'pending' && !r.confirmed_account_id && (r.suggested_account_id || r.transfer_pair_id)).length)
            setSelInfo({
              pending: rows.filter(r => r.status === 'pending').length,
              reviewed: rows.filter(r => r.status === 'reviewed').length,
              confirmed: rows.filter(r => r.status === 'confirmed').length,
              confirmable: rows.filter(r => !!r.confirmed_account_id && !r.transfer_pair_id && r.status !== 'confirmed').length,
            })
            if (!rows.length) setMoreOpen(false)
          }}
          onCellValueChanged={onCellValueChanged}
          onFilterChanged={recomputeVisible}
          onModelUpdated={recomputeVisible}
          isExternalFilterPresent={isExternalFilterPresent}
          doesExternalFilterPass={doesExternalFilterPass}
          getRowStyle={(p): RowStyle | undefined => {
            if (focusTxId && p.data?.id === focusTxId) return { background: '#e0f2fe', boxShadow: 'inset 3px 0 0 #0284c7' }
            if (p.data?.status === 'confirmed') return { background: '#f0fdf4' }
            if (p.data?.status === 'reviewed')  return { background: '#fefce8' }
            return undefined
          }}
          pagination
          paginationPageSize={50}
          suppressMovableColumns
          overlayNoRowsTemplate={
            loading
              ? '<span class="text-slate-500">조회 중...</span>'
              : '<span class="text-slate-500">조회된 거래가 없습니다. 필터를 확인하거나 파일을 업로드하세요.</span>'
          }
          // 불러온 행은 있는데 통합 필터·머리글 필터에 걸리는 행이 없을 때 — AG Grid v35는 이 경우
          // noRowsToShow가 아니라 별도 키 noMatchingRows("No Matching Rows")를 쓴다 (2026-11-11 수정)
          localeText={{
            noMatchingRows: `불러온 ${rowData.length.toLocaleString('ko-KR')}건(${fetched?.from ?? ''} ~ ${fetched?.to ?? ''}) 안에 조건에 맞는 거래가 없습니다. 다른 기간이면 위 기간을 바꾸고 조회하세요.`,
            noRowsToShow: '조회된 거래가 없습니다. 필터를 확인하거나 파일을 업로드하세요.',
            page: '페이지', of: '/', to: '~', pageSizeSelectorLabel: '페이지 크기:',
            firstPage: '첫 페이지', previousPage: '이전', nextPage: '다음', lastPage: '마지막',
            filterOoo: '필터...', equals: '같음', notEqual: '같지 않음', lessThan: '미만', greaterThan: '초과',
            lessThanOrEqual: '이하', greaterThanOrEqual: '이상', inRange: '범위', blank: '비어 있음', notBlank: '비어 있지 않음',
            contains: '포함', notContains: '포함 안 함', startsWith: '시작', endsWith: '끝', andCondition: '그리고', orCondition: '또는',
          }}
        />
      </div>

      {/* 안내 문구 */}
      <p className="text-xs text-slate-500 mt-2">
        계정과목 셀 클릭 → 드롭다운으로 분류 &nbsp;·&nbsp; 메모 셀 클릭 → 직접 입력 &nbsp;·&nbsp; 행 체크 후 검토 확정(검토완료) → 과목 확정(분개 자동 생성)
      </p>

      {/* 분개 미리보기 모달 */}
      {journalPreview && (
        <div className="fixed inset-0 bg-slate-900/40 flex items-center justify-center z-50 p-4" onClick={() => setJournalPreview(null)}>
          <div className="bg-white rounded-xl shadow-2xl p-5 w-[440px] max-w-full" onClick={e => e.stopPropagation()}>
            <h3 className="text-base font-bold text-slate-900">분개 미리보기</h3>
            <p className="text-xs text-slate-500 mb-3 mt-0.5 truncate">{journalPreview.tx.tx_date} · {journalPreview.tx.description ?? ''}</p>
            {journalPreview.data.preview ? (
              <>
                <table className="w-full text-sm">
                  <thead>
                    <tr className="text-xs text-slate-500 border-b border-slate-300">
                      <th className="text-left py-1.5 font-medium">구분</th>
                      <th className="text-left py-1.5 font-medium">계정과목</th>
                      <th className="text-right py-1.5 font-medium">금액</th>
                    </tr>
                  </thead>
                  <tbody>
                    {journalPreview.data.preview.lines.map((l, i) => (
                      <tr key={i} className="border-b border-slate-200">
                        <td className="py-1.5">
                          {l.side === 'debit'
                            ? <span className="text-blue-600 font-medium">차변</span>
                            : <span className="text-red-600 font-medium">대변</span>}
                        </td>
                        <td className="py-1.5">{l.account_name}{l.vendor_name ? <span className="text-slate-500"> · {l.vendor_name}</span> : null}</td>
                        <td className="py-1.5 text-right font-medium">{l.amount.toLocaleString()}원</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
                <p className={`text-xs mt-2 ${journalPreview.data.balanced ? 'text-slate-500' : 'text-red-600'}`}>
                  차변 {(journalPreview.data.debit ?? 0).toLocaleString()} / 대변 {(journalPreview.data.credit ?? 0).toLocaleString()} {journalPreview.data.balanced ? '✓ 균형' : '불균형'}
                </p>
                <div className="flex gap-2 mt-4 justify-end">
                  <button onClick={() => setJournalPreview(null)} className={btnCls('secondary', 'md')}>닫기</button>
                  <button
                    onClick={async () => {
                      const id = journalPreview.tx.id
                      const res = await fetch('/api/transactions/confirm', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ids: [id], confirm: true }) })
                      const j = await res.json()
                      setJournalPreview(null)
                      if (!res.ok || j.errors?.length) { showToast(j.error ?? '확정 실패', 'err'); return }
                      showToast('확정·전기 완료', 'ok')
                      fetchTransactions()
                    }}
                    className="flex-1 px-4 py-2 bg-green-600 text-white rounded-lg text-sm font-medium hover:bg-green-700"
                  >
                    이대로 확정
                  </button>
                </div>
              </>
            ) : (
              <>
                <p className="text-sm text-amber-600 py-2">{journalPreview.data.reason ?? '분개를 만들 수 없습니다.'}</p>
                <button onClick={() => setJournalPreview(null)} className={btnCls('secondary', 'md', 'w-full mt-2')}>닫기</button>
              </>
            )}
          </div>
        </div>
      )}

      {/* 이체 매칭 검토 모달 (기존 매칭 쌍 — 개별 해제 가능) */}
      {transferTab === 'done' && matchedPairs !== null && (
        <div className="fixed inset-0 bg-slate-900/40 flex items-center justify-center z-50 p-4">
          <div className="bg-white rounded-2xl shadow-2xl w-full max-w-5xl max-h-[85vh] flex flex-col">
            <div className="flex items-start justify-between px-6 py-4 border-b">
              <div>
                <h2 className="text-lg font-semibold text-slate-900">계좌 간 이체 묶기</h2>
                <p className="text-xs text-slate-600 mt-0.5">이미 묶인 이체입니다. 잘못 묶인 쌍만 &quot;해제&quot;로 풉니다.</p>
              <div className="flex gap-1 mt-3 -mb-4">
                <button onClick={() => setTransferTab('cand')} className={`px-3 py-2 text-sm border-b-2 ${false ? 'border-slate-900 text-slate-900 font-semibold' : 'border-transparent text-slate-600 hover:text-slate-900'}`}>묶을 후보 {previewPairs?.length ?? 0}쌍</button>
                <button onClick={() => setTransferTab('done')} className={`px-3 py-2 text-sm border-b-2 ${true ? 'border-slate-900 text-slate-900 font-semibold' : 'border-transparent text-slate-600 hover:text-slate-900'}`}>묶인 이체 {matchedPairs?.length ?? 0}쌍</button>
              </div>
              </div>
              <div className="flex items-center gap-2">
                <span className="text-sm font-medium text-purple-700 bg-purple-50 px-3 py-1 rounded-full">
                  {matchedPairs.length}쌍
                </span>
                {matchedTruncated && (
                  <span className="text-xs text-amber-600 bg-amber-50 px-2 py-1 rounded-full">
                    5,000쌍 초과 — 일부만 표시됨
                  </span>
                )}
              </div>
            </div>

            <div className="overflow-auto flex-1 px-6 py-4">
              {matchedPairs.length === 0 ? (
                <p className="text-slate-500 text-sm py-8 text-center">묶인 이체가 없습니다.</p>
              ) : (
                <table className="w-full text-sm border-collapse">
                  <thead>
                    <tr className="text-left text-xs text-slate-600 border-b sticky top-0 bg-white">
                      <th className="pb-2 pr-2 font-medium w-5 text-center">#</th>
                      <th className="pb-2 pr-3 font-medium">출금 계좌</th>
                      <th className="pb-2 pr-3 font-medium">날짜</th>
                      <th className="pb-2 pr-3 font-medium">내용</th>
                      <th className="pb-2 pr-4 font-medium text-right">출금액</th>
                      <th className="pb-2 px-2 font-medium text-center text-purple-400">↔</th>
                      <th className="pb-2 pr-3 font-medium">입금 계좌</th>
                      <th className="pb-2 pr-3 font-medium">날짜</th>
                      <th className="pb-2 pr-3 font-medium">내용</th>
                      <th className="pb-2 pr-3 font-medium text-right">입금액</th>
                      <th className="pb-2 font-medium text-center">해제</th>
                    </tr>
                  </thead>
                  <tbody>
                    {matchedPairs.map((pair, i) => (
                      <tr key={pair.pair_id} className="border-b border-slate-200 hover:bg-slate-50 text-xs">
                        <td className="py-2 pr-2 text-slate-500 text-center">{i + 1}</td>
                        <td className="py-2 pr-3 text-slate-800 font-medium">{pair.out?.account_alias ?? '—'}</td>
                        <td className="py-2 pr-3 text-slate-600 whitespace-nowrap">{dateTimeStr(pair.out)}</td>
                        <td className="py-2 pr-3 text-slate-700 max-w-[150px] truncate" title={pair.out?.description ?? ''}>{pair.out?.description ?? '—'}</td>
                        <td className="py-2 pr-4 text-red-600 font-medium text-right whitespace-nowrap">
                          {/* 마이너스 통장은 amount_out=0이므로 amount_in으로 폴백 */}
                          {(() => { const a = (pair.out?.amount_out as number) || (pair.out?.amount_in as number); return a ? a.toLocaleString('ko-KR') + '원' : '—' })()}
                        </td>
                        <td className="py-2 px-2 text-purple-400 text-center font-bold">↔</td>
                        <td className="py-2 pr-3 text-slate-800 font-medium">{pair.in?.account_alias ?? '—'}</td>
                        <td className="py-2 pr-3 text-slate-600 whitespace-nowrap">{dateTimeStr(pair.in)}</td>
                        <td className="py-2 pr-3 text-slate-700 max-w-[150px] truncate" title={pair.in?.description ?? ''}>{pair.in?.description ?? '—'}</td>
                        <td className="py-2 pr-3 text-blue-600 font-medium text-right whitespace-nowrap">
                          {(() => { const a = (pair.in?.amount_in as number) || (pair.in?.amount_out as number); return a ? a.toLocaleString('ko-KR') + '원' : '—' })()}
                        </td>
                        <td className="py-2 text-center">
                          <button
                            onClick={() => handleUnlink(pair.pair_id)}
                            disabled={unlinking === pair.pair_id}
                            className="px-2 py-1 text-xs rounded border border-red-200 text-red-500 hover:bg-red-50 disabled:opacity-40 transition-colors"
                          >
                            {unlinking === pair.pair_id ? '...' : '해제'}
                          </button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
            </div>

            <div className="px-6 py-4 border-t flex items-center justify-end">
              <button
                onClick={() => { closeTransfers(); fetchTransactions() }}
                className={btnCls('secondary', 'md')}
              >
                닫기
              </button>
            </div>
          </div>
        </div>
      )}

      {/* 이체 매칭 미리보기 모달 */}
      {transferTab === 'cand' && previewPairs !== null && (
        <div className="fixed inset-0 bg-slate-900/40 flex items-center justify-center z-50 p-4">
          <div className="bg-white rounded-2xl shadow-2xl w-full max-w-5xl max-h-[85vh] flex flex-col">
            <div className="flex items-start justify-between px-6 py-4 border-b">
              <div>
                <h2 className="text-lg font-semibold text-slate-900">계좌 간 이체 묶기</h2>
                <p className="text-xs text-slate-600 mt-0.5">
                  같은 금액 · 하루 이내 · 서로 다른 우리 계좌 · 짝이 하나뿐인 것만 후보입니다. 체크한 쌍만 묶습니다(아직 저장 전).
                </p>
              <div className="flex gap-1 mt-3 -mb-4">
                <button onClick={() => setTransferTab('cand')} className={`px-3 py-2 text-sm border-b-2 ${true ? 'border-slate-900 text-slate-900 font-semibold' : 'border-transparent text-slate-600 hover:text-slate-900'}`}>묶을 후보 {previewPairs?.length ?? 0}쌍</button>
                <button onClick={() => setTransferTab('done')} className={`px-3 py-2 text-sm border-b-2 ${false ? 'border-slate-900 text-slate-900 font-semibold' : 'border-transparent text-slate-600 hover:text-slate-900'}`}>묶인 이체 {matchedPairs?.length ?? 0}쌍</button>
              </div>
              </div>
              <span className="text-sm font-medium text-purple-700 bg-purple-50 px-3 py-1 rounded-full">
                {previewPairs.length}쌍
              </span>
            </div>

            <div className="overflow-auto flex-1 px-6 py-4">
              {previewPairs.length === 0 ? (
                <p className="text-slate-500 text-sm py-8 text-center">묶을 후보가 없습니다.</p>
              ) : (
                <table className="w-full text-sm border-collapse">
                  <thead>
                    <tr className="text-left text-xs text-slate-600 border-b">
                      <th className="pb-2 pr-3 font-medium w-5 text-center">#</th>
                      <th className="pb-2 pr-3 font-medium">출금 계좌</th>
                      <th className="pb-2 pr-3 font-medium">날짜</th>
                      <th className="pb-2 pr-3 font-medium">내용</th>
                      <th className="pb-2 pr-4 font-medium text-right">금액</th>
                      <th className="pb-2 px-2 font-medium text-center text-purple-400">↔</th>
                      <th className="pb-2 pr-3 font-medium">입금 계좌</th>
                      <th className="pb-2 pr-3 font-medium">날짜</th>
                      <th className="pb-2 pr-3 font-medium">내용</th>
                      <th className="pb-2 font-medium text-right">금액</th>
                    </tr>
                  </thead>
                  <tbody>
                    {previewPairs.map((pair, i) => {
                      const isMinus = pair.pairType === 'minus-account'
                      const outAmt  = isMinus ? (pair.out.amount_in as number) : (pair.out.amount_out as number)
                      const inAmt   = pair.in.amount_in as number
                      return (
                      <tr key={i} className="border-b border-slate-200 hover:bg-slate-50 text-xs">
                        <td className="py-2 pr-3 text-center">
                          <input type="checkbox" checked={pairSel.has(i)}
                            onChange={e => setPairSel(prev => { const n = new Set(prev); if (e.target.checked) n.add(i); else n.delete(i); return n })} />
                        </td>
                        <td className="py-2 pr-3 text-slate-800 font-medium">
                          {pair.out.account_alias ?? '—'}
                          {isMinus && <span className="ml-1 text-orange-500 text-xs">마이너스</span>}
                        </td>
                        <td className="py-2 pr-3 text-slate-600 whitespace-nowrap">{dateTimeStr(pair.out)}</td>
                        <td className="py-2 pr-3 text-slate-700 max-w-[160px] truncate" title={pair.out.description ?? ''}>{pair.out.description ?? '—'}</td>
                        <td className="py-2 pr-4 text-red-600 font-medium text-right whitespace-nowrap">
                          {outAmt?.toLocaleString('ko-KR')}원
                        </td>
                        <td className="py-2 px-2 text-purple-400 text-center font-bold">↔</td>
                        <td className="py-2 pr-3 text-slate-800 font-medium">{pair.in.account_alias ?? '—'}</td>
                        <td className="py-2 pr-3 text-slate-600 whitespace-nowrap">{dateTimeStr(pair.in)}</td>
                        <td className="py-2 pr-3 text-slate-700 max-w-[160px] truncate" title={pair.in.description ?? ''}>{pair.in.description ?? '—'}</td>
                        <td className="py-2 text-blue-600 font-medium text-right whitespace-nowrap">
                          {inAmt?.toLocaleString('ko-KR')}원
                        </td>
                      </tr>
                      )
                    })}
                  </tbody>
                </table>
              )}
            </div>

            <div className="px-6 py-4 border-t flex items-center justify-between gap-3">
              <p className="text-xs text-slate-500">
                묶으면 두 거래가 검토완료가 되고 계정과목 추천은 지워집니다(계좌 간 이동이라 분개 없음). 화면의 기간과 무관합니다.
              </p>
              <div className="flex gap-2">
                <button onClick={closeTransfers}
                  className={btnCls('secondary', 'md')}>닫기</button>
                {previewPairs.length > 0 && (
                  <button
                    onClick={() => {
                      const pairs = previewPairs.filter((_, i) => pairSel.has(i)).map(p => [p.out.id, p.in.id] as [string, string])
                      closeTransfers()
                      handleMatchTransfers(pairs)
                    }}
                    disabled={matching || pairSel.size === 0}
                    className={btnCls('primary', 'md')}>
                    {matching ? '묶는 중...' : `체크한 ${pairSel.size}쌍 묶기`}
                  </button>
                )}
              </div>
            </div>
          </div>
        </div>
      )}

      {/* 거래처 연결 창 (2026-12-21 — 방식 A): 확실한 것은 목록 창에서 한 번에, 고르기는 작은 창에서 하나씩 */}
      {bulkOpen && sug && (
        <VendorBulkDialog
          groups={sug.groups.filter(g => g.status === 'sure')}
          pickCount={sug.counts.pick} noneCount={sug.counts.none} skipCount={sug.counts.skip}
          busy={linkBusy} onLink={linkVendors}
          onClose={() => setBulkOpen(false)}
          onPick={() => { setBulkOpen(false); const list = sug.groups.filter(g => g.status === 'pick'); if (list.length) setPickQueue({ list, index: 0 }) }}
        />
      )}
      {pickQueue && pickQueue.list[pickQueue.index] && (() => {
        const next = () => setPickQueue(q => q && q.index + 1 < q.list.length ? { ...q, index: q.index + 1 } : null)
        return (
          <VendorPickDialog key={pickQueue.list[pickQueue.index].key}
            group={pickQueue.list[pickQueue.index]} vendors={vendors} busy={linkBusy}
            step={{ index: pickQueue.index + 1, total: pickQueue.list.length }}
            onLink={async l => { const ok = await linkVendors([l]); if (ok) next(); return ok }}
            onSkip={next} onClose={() => setPickQueue(null)} />
        )
      })()}
      {pickOne && (
        <VendorPickDialog key={`${pickOne.group.key}:${pickOne.txId ?? ''}`}
          group={pickOne.group} onlyTxId={pickOne.txId} vendors={vendors} busy={linkBusy}
          onLink={async l => { const ok = await linkVendors([l]); if (ok) setPickOne(null); return ok }}
          onClose={() => setPickOne(null)} />
      )}

      {/* 키워드 학습 제안 */}
      {keywordPrompt && (
        <div className="fixed bottom-6 left-6 max-w-md px-4 py-3 bg-amber-50 border border-amber-200 rounded-lg shadow-lg z-50 flex flex-wrap items-center gap-2">
          <span className="text-sm text-amber-800">
            <strong>{keywordPrompt.accountName}</strong>에 키워드를 추가해 다음에도 자동 분류되게 할까요?
          </span>
          <input
            value={keywordPrompt.keyword}
            onChange={e => setKeywordPrompt(p => p && { ...p, keyword: e.target.value })}
            className="border border-amber-300 rounded px-2 py-1 text-sm flex-1 min-w-[140px] focus:outline-none focus:ring-1 focus:ring-amber-500"
          />
          <button onClick={handleAddKeyword} className="px-3 py-1 bg-amber-600 text-white rounded text-xs font-medium hover:bg-amber-700">
            추가
          </button>
          <button onClick={() => setKeywordPrompt(null)} className="px-3 py-1 text-xs text-amber-700 hover:underline">
            건너뛰기
          </button>
        </div>
      )}

      {/* 통장 키워드 학습 제안 (거래처 직접 지정 뒤) */}
      {vendorKwPrompt && !keywordPrompt && (
        <div className="fixed bottom-6 left-6 max-w-md px-4 py-3 bg-emerald-50 border border-emerald-200 rounded-lg shadow-lg z-50 flex flex-wrap items-center gap-2">
          <span className="text-sm text-emerald-800">
            <strong>{vendorKwPrompt.vendorName}</strong>의 통장 키워드로 추가해 다음에도 자동 연결되게 할까요?
          </span>
          <input
            value={vendorKwPrompt.keyword}
            onChange={e => setVendorKwPrompt(p => p && { ...p, keyword: e.target.value })}
            className="border border-emerald-300 rounded px-2 py-1 text-sm flex-1 min-w-[140px] focus:outline-none focus:ring-1 focus:ring-emerald-500"
          />
          <button onClick={handleAddVendorKeyword} className="px-3 py-1 bg-emerald-600 text-white rounded text-xs font-medium hover:bg-emerald-700">추가</button>
          <button onClick={() => setVendorKwPrompt(null)} className="px-3 py-1 text-xs text-emerald-700 hover:underline">건너뛰기</button>
        </div>
      )}

      {/* 새 거래처 등록 (거래처 셀에서 진입) */}
      {newVendorFor && (
        <NewVendorModal
          tx={newVendorFor}
          vendors={vendors}
          onClose={() => setNewVendorFor(null)}
          onCreated={(vendor, txId) => {
            setVendors(prev => [...prev, vendor].sort((a, b) => a.name.localeCompare(b.name)))
            setRowData(prev => prev.map(r => r.id === txId ? { ...r, vendor_id: vendor.id } : r))
            showToast(`'${vendor.name}' 등록 후 거래에 연결했습니다.`)
          }}
        />
      )}

      {/* 토스트 */}
      {invMatch && (
        <BankMatchPreview direction={invMatch.direction} txIds={invMatch.ids}
          onClose={() => setInvMatch(null)}
          onApplied={() => fetchTransactions()} />
      )}

      {toast && (
        <div className={`fixed bottom-6 right-6 px-4 py-3 rounded-lg shadow-lg text-sm text-white z-50 transition-all ${
          toast.type === 'ok' ? 'bg-green-600' : 'bg-red-600'
        }`}>
          {toast.msg}
        </div>
      )}
    </div>
  )
}

// 통장 내역 화면의 '거래 내역' 탭 (옛 /transactions 화면 본문). useSearchParams는 Suspense 경계가 필요.
export default function TransactionsTab() {
  return (
    <Suspense fallback={<div className="p-6 text-slate-500 text-sm">로딩 중...</div>}>
      <TransactionsContent />
    </Suspense>
  )
}
