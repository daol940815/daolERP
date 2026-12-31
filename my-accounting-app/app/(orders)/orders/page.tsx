'use client'

import { useCanEdit } from '@/components/permissions/perm-context'
import PeriodPresets from '@/components/ui/PeriodPresets'
import { getPeriodRange } from '@/lib/period-presets'
import { Fragment, useCallback, useEffect, useRef, useState } from 'react'
import Link from 'next/link'
import { useRouter, useSearchParams } from 'next/navigation'
import CollectMatchModal from '@/components/erp/CollectMatchModal'
import ReasonBadge from '@/components/ui/ReasonBadge'
import { Button, FilterRow, KpiCard, KpiGrid, PageHeader, btnCls, fieldBox } from '@/components/ui/kit'
import { FIELD_SHORT, MINE_FILTERS, ORDERS_LIST_URL_KEY, SEARCH_FIELDS, decodeCond, encodeCond, parseFreeText, parseMine, type MineFilter, type SearchCond, type SearchField } from '@/lib/order-search-fields'
import { INVOICE_FLAG_LABEL, PAY_METHOD_TAG_CLS, PAY_METHOD_TAG_LABEL, PAY_STAGE_CHIPS, PAY_STAGE_CLS, PAY_STAGE_HINT, PAY_STAGE_LABEL, showMethodTag, type PayState } from '@/lib/pay-state'
import { STOCK_ROLE_LABEL, marginCostOf } from '@/lib/stock-cost'
import { itemPayDates } from '@/lib/item-pay-dates'

// 주문내역(2026-11-12 '주문 현황'에서 이름 변경) (시안 v2) — KPI(클릭=필터) + 통합 검색 + 칩 필터 + 행내 '상세' 품목 표 펼치기.
// '상세' 표(2026-11-30, 시안 docs/mockups/주문내역_상세펼침_시안.html): 옛 회계 · 재무 'ERP 주문내역'의 주문번호 펼침을 옮김.
// 검사 상태(정의 미확정)·배송 컬럼(3단계)은 제외 상태 — 트랙 문서 참고.
// 마진·매입 정보는 전 직원 공개 (2026-08-13 사용자 결정).

interface Row {
  id: string
  order_no: string | null
  order_date: string
  bank_name: string | null
  branch_name: string | null
  manager_name: string | null
  contact_code?: string | null   // 담당자 고객코드 (같은 사람 · 동명이인 구분, 2026-11-13)
  phone?: string | null
  contact?: string | null
  staff_name: string | null
  total_amount: number
  outstanding_amount: number
  collect_status: string | null
  pay?: PayState   // 결제 상태 한 칸 표기 (lib/pay-state.ts)
  source: string
  item_count: number
  channel: string | null
  requester_name?: string | null   // 주문내역 '요청' (2026-12-02, lib/order-people.ts)
  is_prepay: boolean
  is_vip?: boolean
  has_invoice: boolean
  is_new_branch?: boolean   // 신규 지점의 첫 주문 (2026-12-03)
  project?: { id: string; name: string; round: number } | null   // 프로젝트 주문 (1600 2단계)
  po_status: 'none' | 'partial' | 'unsent' | 'full' | null
  reply_state: 'waiting' | 'done' | 'changed' | 'unable' | null   // 완료 회신 (515) — 대상 아니면 null
  canceled_at?: string | null
  cancel_reason?: string | null
  canceled_by_name?: string | null
  last_edited_at?: string | null
}
interface Kpi {
  count: number; total: number; outstanding: number   // count = 취소 제외 (2026-12-23)
  rows_cnt?: number                             // 목록 줄 수 (전체 목록은 취소 주문 포함)
  canceled_cnt?: number                         // 기간의 취소 주문 수 (숨긴 것 포함)
  canceled_others?: { count: number; hidden: boolean } | null   // 다른 직원의 취소 주문 — 기본 목록에서 숨김 (2026-12-31)
  open_cnt: number; match_wait_cnt: number; direct_cnt: number
  po_none_cnt: number; po_partial_cnt: number; po_unsent_cnt?: number; po_full_cnt: number
  reply?: { wait: number; my_wait: number; my_req_wait: number; to_me: number; unable: number }
  mine?: { journal: number; counselor: number; handled: number }   // 내 상담일지 · 상담자 · 주문처리 건 (2026-11-10)
  canceled_all_cnt?: number                     // 취소만 칩 숫자 (2026-11-10)
  project_cnt?: number                          // 프로젝트 주문 칩 숫자 (1600 2단계)
}
interface Item {
  id: string; line_no: number; parent_line_no: number | null
  is_canceled: boolean; is_prepayment: boolean
  item_name: string | null; order_kind: string | null
  purchase_vendor_name: string | null; quantity: number
  shipping_fee: number; line_total: number; purchase_total: number
  stock_role?: 'in' | 'out' | null; stock_cost?: number | null   // 재고 칸 · 재고 원가 (1400)
  purchase_shipping: number | null
  // '상세' 표 (2026-11-30) — 주문 상세 API가 품목 전체 칸을 내려준다
  is_vip?: boolean | null
  sale_price?: number | null; purchase_price?: number | null
  discount_amount?: number | null; purchase_discount?: number | null
  memo?: string | null
}
interface ItemMatch { amount: number | null; paid_date: string | null }
interface Detail { items: Item[]; matches: ItemMatch[] }

const won = (n: number) => (n ?? 0).toLocaleString('ko-KR')
const unit = (n: number | null | undefined) => (Number(n) || 0).toLocaleString('ko-KR', { maximumFractionDigits: 2 })   // 매입가는 소수 둘째 자리까지(518)

const COLLECT_BADGE: Record<string, { label: string; cls: string }> = {
  collected:   { label: '수금완료', cls: 'bg-emerald-100 text-emerald-700' },
  in_progress: { label: '진행중',   cls: 'bg-amber-100 text-amber-800' },
  outstanding: { label: '미수금',   cls: 'bg-red-100 text-red-700' },
}
// 발주 상태 (direct 주문만 — 업로드 주문은 기존 ERP에서 발주 완료된 건이라 '-')
const PO_BADGE: Record<string, { label: string; cls: string }> = {
  none:    { label: '미발주',   cls: 'bg-orange-100 text-orange-700' },
  partial: { label: '부분발주', cls: 'bg-amber-100 text-amber-800' },
  unsent:  { label: '발송 전',  cls: 'bg-yellow-100 text-yellow-800' },   // 발주서는 다 만들었지만 아직 안 보냄 — 발송까지 해야 발주완료 (2026-12-03)
  full:    { label: '발주완료', cls: 'bg-emerald-100 text-emerald-700' },
}
// 완료 회신 (515) — 요청 건 · 상담자 ≠ 입력자 주문만
const REPLY_BADGE: Record<string, { label: string; cls: string }> = {
  waiting: { label: '회신 대기', cls: 'bg-orange-100 text-orange-700' },
  done:    { label: '완료',     cls: 'bg-emerald-100 text-emerald-700' },
  changed: { label: '변경 있음', cls: 'bg-amber-100 text-amber-800' },
  unable:  { label: '처리 불가', cls: 'bg-red-100 text-red-700' },
}
const REPLY_FILTERS = ['my_wait', 'my_req_wait', 'wait', 'to_me', 'unable'] as const
// 필터 유지 (2026-11-11): 마지막 목록 주소 · 상세로 갈 때의 스크롤 위치 (이 탭에서만)
const SCROLL_KEY = 'daol:orders-list-scroll'

// 신규 지점 배지 (2026-12-03) — 그 지점의 첫 주문 + 고객관리문서 과거 매출 없음 (lib/new-branch.ts)
const NEW_BRANCH_HINT = '신규 지점 — 이 지점의 첫 주문(고객관리문서 과거 매출 없음)'
function NewBranchBadge() {
  return (
    <span className="mr-1 inline-block whitespace-nowrap px-1.5 py-0.5 rounded text-xs font-semibold bg-emerald-50 text-emerald-700 border border-emerald-300 align-middle"
      title={NEW_BRANCH_HINT}>신규</span>
  )
}

const chip = (on: boolean) =>
  `px-3 py-1 rounded-full text-xs border whitespace-nowrap ${
    on ? 'bg-slate-900 text-white border-slate-900' : 'bg-white border-slate-400 text-slate-600 hover:border-slate-400'
  }`

export default function OrdersHomePage() {
  const canWrite = useCanEdit('orders')          // 주문 추가 (2026-12-29 — 조회 계정에는 숨김)
  const canCollect = useCanEdit('collections')   // 수금 매칭 — 저장이 수금 · 정산 작업 수정 권한이라 버튼도 같은 기준
  const router = useRouter()
  const [rows, setRows] = useState<Row[]>([])
  const [collectFor, setCollectFor] = useState<string | null>(null)   // 수금 매칭 모달 대상 주문 (2026-11-04)
  const [kpi, setKpi] = useState<Kpi | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)

  // 필터 — 기간은 날짜 칸(from/to)이 단일 기준, 프리셋 칩은 채우기 도우미
  // 항목별 검색 (2026-11-09): 항목 선택 + 입력 → Enter로 조건 칩 추가, 칩은 모두 만족(AND)
  const [field, setField] = useState<SearchField | 'all'>('all')
  const [qInput, setQInput] = useState('')
  const [conds, setConds] = useState<SearchCond[]>([])
  const [from, setFrom] = useState(() => getPeriodRange('최근 30일').from)   // 작업 화면: 최근 30일
  const [to, setTo] = useState(() => getPeriodRange('최근 30일').to)
  const [collect, setCollect] = useState('all')
  const [po, setPo] = useState('all')
  const [prepay, setPrepay] = useState(false)
  const [vip, setVip] = useState(false)   // 품명 'VIP' 품목 주문만 (2026-11-09)
  const [invoice, setInvoice] = useState(false)
  const [newBranch, setNewBranch] = useState(false)   // 신규 지점만 (2026-12-03)
  const [projectOnly, setProjectOnly] = useState(false)   // 프로젝트 주문만 — 기본 목록은 프로젝트 주문을 뺀다 (1600 2단계)
  const [mine, setMine] = useState<MineFilter>('all')   // 내 상담일지 · 상담자 · 주문처리 건 (2026-11-10)
  const [reply, setReply] = useState('all')   // 완료 회신 필터 (515): all|my_wait|my_req_wait|wait|to_me|unable
  const [allCanceled, setAllCanceled] = useState(false)   // 숨긴 다른 직원의 취소 주문까지 보기 (2026-12-31)
  const [page, setPage] = useState(1)
  const [totalPages, setTotalPages] = useState(1)

  // 행내 펼치기
  const [expanded, setExpanded] = useState<string | null>(null)
  const [itemsCache, setItemsCache] = useState<Record<string, Detail>>({})
  const [exporting, setExporting] = useState(false)

  // 필터 유지 (2026-11-11 실사용자 요청 · 사용자 승인): 필터 · 페이지를 주소(URL)에 적어 두고, 화면이 열릴 때 주소에서 다시 읽는다.
  //  - 주문 상세 → 뒤로가기 · '← 주문 현황' · 새로고침 = 필터 그대로 / 사이드바 메뉴(/orders) = 기본값으로 새로 시작
  //  - 알림 링크(/orders?reply=my_wait 등)도 같은 규칙으로 읽힌다
  //  - 주소 갱신은 replaceState(뒤로가기 기록을 쌓지 않음). 기간이 기본값(최근 30일)이면 주소에서 뺀다
  const [ready, setReady] = useState(false)
  const restoredPage = useRef<number | null>(null)
  const lastWritten = useRef<string | null>(null)        // 이 화면이 마지막으로 주소에 적은 조건
  // 주소 → 필터 (없는 항목은 기본값). 처음 열릴 때 + 메뉴 · 알림 링크로 주소가 바깥에서 바뀌었을 때
  const applyFromUrl = useCallback((sp: URLSearchParams) => {
    const def = getPeriodRange('최근 30일')
    const r = sp.get('reply')
    setReply(r && (REPLY_FILTERS as readonly string[]).includes(r) ? r : 'all')
    setMine(parseMine(sp.get('mine')))                 // 옛 주소(mine=1 · consult) 호환은 parseMine
    setConds(sp.getAll('c').map(decodeCond).filter((c): c is SearchCond => !!c))
    setFrom(sp.has('from') ? sp.get('from') ?? '' : def.from)
    setTo(sp.has('to') ? sp.get('to') ?? '' : def.to)
    const pick = (k: string) => { const v = sp.get(k); return v && v !== 'all' ? v : 'all' }
    setCollect(pick('collect')); setPo(pick('po'))
    setPrepay(sp.get('prepay') === '1'); setVip(sp.get('vip') === '1'); setInvoice(sp.get('invoice') === '1'); setNewBranch(sp.get('new_branch') === '1')
    setProjectOnly(sp.get('project') === 'only')
    setAllCanceled(sp.get('canceled') === 'all')
    const pg = Number(sp.get('page'))
    const pageNo = Number.isInteger(pg) && pg > 1 ? pg : 1
    restoredPage.current = pageNo
    setPage(pageNo)
  }, [])
  useEffect(() => {
    applyFromUrl(new URLSearchParams(window.location.search))
    setReady(true)
  }, [applyFromUrl])
  const searchParams = useSearchParams()
  const spKey = searchParams.toString()
  useEffect(() => {
    if (!ready || lastWritten.current === null || spKey === lastWritten.current) return
    applyFromUrl(new URLSearchParams(spKey))           // 사이드바 메뉴(/orders) = 기본값으로, 알림 링크 = 그 필터로
  }, [spKey, ready, applyFromUrl])

  // 목록 · 엑셀 공용 조회 조건
  const filterParams = useCallback(() => {
    const p = new URLSearchParams()
    for (const c of conds) p.append('c', encodeCond(c))
    if (from) p.set('from', from)
    if (to) p.set('to', to)
    if (collect !== 'all') p.set('collect', collect)
    if (po !== 'all') p.set('po', po)
    if (prepay) p.set('prepay', '1')
    if (vip) p.set('vip', '1')
    if (invoice) p.set('invoice', '1')
    if (newBranch) p.set('new_branch', '1')
    if (projectOnly) p.set('project', 'only')
    if (mine !== 'all') p.set('mine', mine)
    if (reply !== 'all') p.set('reply', reply)
    if (allCanceled) p.set('canceled', 'all')
    return p
  }, [conds, from, to, collect, po, prepay, vip, invoice, newBranch, projectOnly, mine, reply, allCanceled])

  // 입력값을 조건 칩으로 — 전체 항목은 띄어쓰기로 나눠 단어마다(지정어 "업체-하나은행"도 인식), 항목을 고르면 입력 그대로 한 조건
  const addCond = () => {
    const v = qInput.trim()
    if (!v) return
    const add: SearchCond[] = field === 'all' ? parseFreeText(v) : [{ field, value: v }]
    setConds(prev => {
      const next = [...prev]
      for (const c of add) if (!next.some(x => x.field === c.field && x.value === c.value)) next.push(c)
      return next
    })
    setQInput('')
  }

  const load = useCallback(async () => {
    if (!ready) return                         // 주소에서 필터를 읽기 전에는 조회하지 않는다(기본값으로 한 번 더 조회 방지)
    setLoading(true); setError(null)
    const p = filterParams()
    p.set('page', String(page))
    const res = await fetch(`/api/orders-portal?${p}`)
    const json = await res.json()
    // 조회 구간별 시간(ms) — 속도 점검용, 화면에는 안 나온다 (2026-12-29, lib/stage-timer.ts). sum = 차례로 돌았다면 걸렸을 시간
    const st = res.headers.get('Server-Timing')
    if (st) console.info('[주문내역 조회 시간 ms]', st.replace(/;dur=/g, ' ').replace(/, /g, ' | '))
    if (!res.ok) setError(json.error ?? '조회 실패')
    else {
      setRows(json.rows); setKpi(json.kpi)
      setTotalPages(json.total_pages ?? 1)
      setExpanded(null)
    }
    setLoading(false)
  }, [filterParams, page, ready])
  useEffect(() => { load() }, [load])

  // 필터 변경 시 1페이지로 — 단, 주소에서 페이지를 되살린 직후 한 번은 건너뛴다
  useEffect(() => {
    if (!ready) return
    if (restoredPage.current !== null) { restoredPage.current = null; return }
    setPage(1)
  }, [filterParams, ready])

  // 현재 필터 · 페이지를 주소에 적기 (+ 상세 화면의 '← 주문 현황'이 돌아올 주소로 기억)
  useEffect(() => {
    if (!ready) return
    const p = filterParams()
    const def = getPeriodRange('최근 30일')
    if (from === def.from && to === def.to) { p.delete('from'); p.delete('to') }
    else { p.set('from', from); p.set('to', to) }      // 비운 날짜도 그대로 기억
    if (page > 1) p.set('page', String(page))
    const qs = p.toString()
    lastWritten.current = qs
    const url = qs ? `/orders?${qs}` : '/orders'
    if (window.location.pathname + window.location.search !== url) window.history.replaceState(window.history.state, '', url)
    try { sessionStorage.setItem(ORDERS_LIST_URL_KEY, url) } catch { /* 저장 불가 브라우저 — 돌아가기는 /orders */ }
    restoredPage.current = null   // 되살린 페이지는 이번 한 번만 — 다음 필터 변경부터는 1페이지로
  }, [ready, filterParams, from, to, page])

  // 상세에서 돌아왔을 때 보던 위치로 (스크롤은 본문 <main>) — 상세로 갈 때 저장한 값을 목록이 다 그려진 뒤 한 번 적용
  const scrollRestored = useRef(false)
  useEffect(() => {
    if (loading || scrollRestored.current) return
    scrollRestored.current = true
    try {
      const raw = sessionStorage.getItem(SCROLL_KEY)
      if (!raw) return
      sessionStorage.removeItem(SCROLL_KEY)
      const { url, top } = JSON.parse(raw) as { url: string; top: number }
      if (url === window.location.pathname + window.location.search && top > 0) {
        requestAnimationFrame(() => { const main = document.querySelector('main'); if (main) main.scrollTop = top })
      }
    } catch { /* 무시 */ }
  }, [loading])
  const openOrder = (id: string) => {
    try {
      const main = document.querySelector('main')
      sessionStorage.setItem(SCROLL_KEY, JSON.stringify({ url: window.location.pathname + window.location.search, top: main?.scrollTop ?? 0 }))
    } catch { /* 무시 */ }
    router.push(`/orders/${id}`)
  }

  // 현재 필터 그대로 품목 행 단위 엑셀 다운로드
  const exportExcel = async () => {
    setExporting(true); setError(null)
    const p = filterParams()
    try {
      const res = await fetch(`/api/orders-portal/export?${p}`)
      if (!res.ok) {
        const json = await res.json().catch(() => ({}))
        throw new Error(json.error ?? '내보내기 실패')
      }
      const blob = await res.blob()
      const cd = res.headers.get('Content-Disposition') ?? ''
      const m = cd.match(/filename\*=UTF-8''([^;]+)/)
      const a = document.createElement('a')
      a.href = URL.createObjectURL(blob)
      a.download = m ? decodeURIComponent(m[1]) : '주문내역.xlsx'
      a.click()
      URL.revokeObjectURL(a.href)
    } catch (e) {
      setError(e instanceof Error ? e.message : '내보내기 실패')
    }
    setExporting(false)
  }

  const toggleExpand = async (id: string) => {
    if (expanded === id) { setExpanded(null); return }
    setExpanded(id)
    if (!itemsCache[id]) {
      const res = await fetch(`/api/orders-portal/orders/${id}`)
      const json = await res.json()
      if (res.ok) setItemsCache(prev => ({ ...prev, [id]: { items: json.items ?? [], matches: json.payments?.matches ?? [] } }))
    }
  }

  const showCost = true   // 매입가·마진 전 직원 공개 (2026-08-13 사용자 결정)

  return (
    <div>
      <PageHeader title="주문내역" actions={<>
        <Button onClick={exportExcel} disabled={exporting}>{exporting ? '내보내는 중...' : '엑셀 다운로드'}</Button>
        {canWrite && <Link href="/orders/new" className={btnCls('primary')}>+ 주문 추가</Link>}
      </>} />

      {/* 화면 순서(UI 통일 기준): 제목 줄 → 기간 → 요약 카드 → 검색 · 칩 → 표 */}
      <FilterRow>
        <span className="text-xs font-bold text-slate-700">주문일</span>
        <input type="date" value={from} onChange={e => setFrom(e.target.value)} className={fieldBox({ size: 'sm', noWidth: true, extra: 'tabular-nums' })} />
        <span className="text-xs text-slate-600">~</span>
        <input type="date" value={to} onChange={e => setTo(e.target.value)} className={fieldBox({ size: 'sm', noWidth: true, extra: 'tabular-nums' })} />
        <span className="w-1.5" />
        <PeriodPresets withDays from={from} to={to} onChange={(f, t) => { setFrom(f); setTo(t) }} />
      </FilterRow>

      {/* KPI — 클릭=필터 */}
      {/* 직접입력 카드 · 출처 칩 · 출처 칸 제거 (2026-11-25 사용자 결정 — 업로드 주문 삭제 뒤 전 주문이 직접입력이라 정보가 없음) */}
      <KpiGrid cols={4}>
        <KpiCard label="기간 주문" value={kpi ? `${won(kpi.count)}건` : '-'}
          sub={kpi?.canceled_cnt ? `취소 ${won(kpi.canceled_cnt)}건 별도` : undefined}
          active={collect === 'all'} onClick={() => setCollect('all')} />
        <KpiCard label="총 금액" value={kpi ? `${won(kpi.total)}원` : '-'} />
        <KpiCard label="미수금 (클릭=미수만)" tone="red" value={kpi ? `${won(kpi.outstanding)}원` : '-'}
          sub={kpi ? `완료 전 ${kpi.open_cnt}건 · 그중 매칭 대기 ${kpi.match_wait_cnt}건` : undefined}
          active={collect === 'outstanding'} onClick={() => setCollect(collect === 'outstanding' ? 'all' : 'outstanding')} />
        {/* 완료 회신 (515) — 내가 입력했고 아직 회신 안 한 주문 */}
        <KpiCard label="내가 회신할 것 (클릭=필터)" tone={kpi?.reply?.my_wait ? 'amber' : 'gray'} value={kpi?.reply ? `${won(kpi.reply.my_wait)}건` : '-'}
          sub={kpi?.reply ? `내 상담 회신 대기 ${kpi.reply.my_req_wait}건 · 나에게 온 회신 ${kpi.reply.to_me}건` : undefined}
          active={reply === 'my_wait'} onClick={() => setReply(reply === 'my_wait' ? 'all' : 'my_wait')} />
      </KpiGrid>

      {/* 필터 바 — 1줄: 통합 검색 / 2줄: 상태 칩 */}
      <div className="bg-white border border-slate-300 rounded-xl p-3">
        <div className="flex items-center gap-2 flex-wrap">
          <select value={field} onChange={e => setField(e.target.value as SearchField | 'all')}
            className={fieldBox({ noWidth: true })} title="찾을 항목">
            <option value="all">전체 항목</option>
            {SEARCH_FIELDS.map(sf => <option key={sf.key} value={sf.key}>{sf.label}</option>)}
          </select>
          <input value={qInput} onChange={e => setQInput(e.target.value)}
            onKeyDown={e => { if (e.key === 'Enter') addCond() }}
            placeholder={field === 'all'
              ? '전체 항목에서 검색 — 여러 단어는 띄어쓰기 (예: 하나은행 요아럽) Enter'
              : `${SEARCH_FIELDS.find(sf => sf.key === field)?.label ?? ''}에서 검색 — 띄어쓰기 포함 그대로 Enter`}
            className={fieldBox({ noWidth: true, extra: 'flex-1 min-w-[280px]' })} />
          <button onClick={addCond} disabled={!qInput.trim()}
            className={btnCls('secondary', 'md')}>조건 추가</button>
        </div>
        {conds.length > 0 && (
          <div className="flex items-center gap-1.5 flex-wrap mt-2 text-xs text-slate-500">
            <span>검색 조건 (모두 만족):</span>
            {conds.map((c, i) => (
              <span key={`${c.field}:${c.value}`} className="inline-flex items-center gap-1 pl-2 pr-1 py-0.5 rounded-full bg-slate-100 text-slate-800">
                {c.field ? `${FIELD_SHORT[c.field]}: ${c.value}` : `전체: ${c.value}`}
                <button onClick={() => setConds(prev => prev.filter((_, j) => j !== i))}
                  className="px-1 text-slate-500 hover:text-slate-800" title="이 조건 지우기">✕</button>
              </span>
            ))}
            <button onClick={() => setConds([])} className="ml-1 text-slate-500 hover:text-slate-700">모두 지우기</button>
          </div>
        )}
        <div className="flex items-center gap-1.5 flex-wrap mt-2">
          <span className="text-xs text-slate-500 mr-0.5">결제</span>
          <button onClick={() => setCollect('all')} className={chip(collect === 'all')}>전체</button>
          {PAY_STAGE_CHIPS.map(k => (
            <button key={k} onClick={() => setCollect(k)} className={chip(collect === k)} title={PAY_STAGE_HINT[k]}>{PAY_STAGE_LABEL[k]}</button>
          ))}
          <button onClick={() => setCollect(collect === 'canceled' ? 'all' : 'canceled')} className={chip(collect === 'canceled')}
            title="취소된 주문만 보기 — 취소 표시를 누르면 사유가 보입니다">
            취소만{kpi?.canceled_all_cnt ? ` ${kpi.canceled_all_cnt}` : ''}
          </button>
          <span className="w-2" />
          <span className="text-xs text-slate-500 mr-0.5">발주</span>
          {([['all', '전체'], ['none', '미발주'], ['partial', '부분발주'], ['unsent', '발송 전'], ['full', '발주완료']] as const).map(([k, l]) => (
            <button key={k} onClick={() => setPo(k)} className={chip(po === k)}>
              {l}{k !== 'all' && kpi ? ` ${kpi[`po_${k}_cnt` as keyof Kpi] ?? 0}` : ''}
            </button>
          ))}
          <span className="w-2" />
          <span className="text-xs text-slate-500 mr-0.5">회신</span>
          {([['all', '전체'], ['my_wait', '내가 회신할 것'], ['my_req_wait', '내 상담 회신 대기'], ['wait', '회신 대기'], ['to_me', '나에게 온 회신'], ['unable', '처리 불가']] as const).map(([k, l]) => (
            <button key={k} onClick={() => setReply(k)} className={chip(reply === k)}>
              {l}{k !== 'all' && kpi?.reply ? ` ${kpi.reply[k]}` : ''}
            </button>
          ))}
          <span className="w-2" />
          <button onClick={() => setPrepay(v => !v)} className={chip(prepay)}>선결제만</button>
          <button onClick={() => setVip(v => !v)} className={chip(vip)} title="품명 'VIP' 품목이 있는 주문 — VIP 금액은 매출 · 미수에서 빠짐">VIP만</button>
          <button onClick={() => setInvoice(v => !v)} className={chip(invoice)}>계산서 발행건만</button>
          <button onClick={() => setNewBranch(v => !v)} className={chip(newBranch)} title={NEW_BRANCH_HINT}>신규 지점만</button>
          <button onClick={() => setProjectOnly(v => !v)} className={chip(projectOnly)}
            title={'프로젝트(행사 등)에 연결된 주문 — 기본 목록과 위 요약 숫자에서는 빠지고, 이 칩을 켜면 그것만 봅니다.\n프로젝트별 돈은 내 업무 › 프로젝트 내역에서 봅니다.'}>
            프로젝트 주문{kpi?.project_cnt ? ` ${kpi.project_cnt}` : ''}
          </button>
          <span className="flex-1" />
          {/* 내 주문 (2026-11-10): 상담일지 작성자 / 주문 상담자(고객 다올 담당) / 입력자 — 기준은 마우스 올리면 보임 */}
          <span className="text-xs text-slate-500 mr-0.5">내 주문</span>
          <button onClick={() => setMine('all')} className={chip(mine === 'all')}>전체</button>
          {MINE_FILTERS.map(mf => (
            <button key={mf.key} onClick={() => setMine(mf.key)} className={chip(mine === mf.key)} title={mf.hint}>
              {mf.label}{kpi?.mine ? ` ${kpi.mine[mf.key] ?? 0}` : ''}
            </button>
          ))}
        </div>
      </div>

      {error && <div className="mt-3 px-4 py-2.5 bg-red-50 text-red-700 text-sm rounded-lg">{error}</div>}

      {/* 다른 직원의 취소 주문 숨김 안내 (2026-12-31 사용자 결정) — 기본 목록에서만. 엑셀도 이 상태를 그대로 따른다 */}
      {!!kpi?.canceled_others?.count && (
        <div className="flex items-center justify-end gap-2 mt-3 text-xs text-slate-600">
          <span title="내가 상담일지 작성 · 주문 요청 · 상담 · 주문 입력 · 취소한 건이 아닌 취소 주문입니다. 검색하거나 '취소만' 칩을 켜면 모두 보입니다. 엑셀 다운로드도 화면과 같습니다.">
            다른 직원 취소 {won(kpi.canceled_others.count)}건 {kpi.canceled_others.hidden ? '숨김' : '함께 표시 중'}
          </span>
          <Button size="sm" onClick={() => setAllCanceled(v => !v)}>{kpi.canceled_others.hidden ? '모두 보기' : '다시 숨기기'}</Button>
        </div>
      )}

      {/* 목록 */}
      <div className="bg-white border border-slate-300 rounded-xl mt-3 overflow-x-auto">
        {loading ? <div className="text-center py-16 text-slate-500">로딩 중...</div> : (
          <table className="w-full text-sm min-w-[900px]">
            <thead>
              <tr className="bg-slate-50 text-slate-600 text-xs border-b border-slate-300">
                <th className="py-2 px-3 text-left font-medium">주문일 / 번호</th>
                <th className="py-2 px-3 text-left font-medium">업체(은행)</th>
                <th className="py-2 px-3 text-left font-medium">부서(지점)</th>
                <th className="py-2 px-3 text-left font-medium">담당자 (주문처)</th>
                <th className="py-2 px-3 text-left font-medium"
                  title={'진행: 주문을 진행(저장)한 직원\n요청: 주문 진행을 요청한 직원 — 요청 없이 전환한 주문은 상담일지 작성자, 상담일지 없이 입력한 주문은 진행한 직원\n담당: 다올담당 — 주문서에서 고른 고객의 다올 담당 직원(주문 당시)'}>진행 / 요청 / 담당</th>
                <th className="py-2 px-3 text-left font-medium" title="취소 · 수정됨 · 선결제 · VIP · 계산서 — 항상 이 순서">구분</th>
                <th className="py-2 px-3 text-right font-medium">총금액</th>
                <th className="py-2 px-3 text-right font-medium">미수금</th>
                <th className="py-2 px-3 text-left font-medium">결제</th>
                <th className="py-2 px-3 text-left font-medium">발주</th>
                <th className="py-2 px-3 text-left font-medium">회신</th>
                <th className="py-2 px-3" />
              </tr>
            </thead>
            <tbody>
              {rows.map(r => {
                // 결제 상태: 수단 꼬리표 + 단계. pay가 없으면(옛 응답) 기존 수금 상태로 폴백
                const pay = r.pay
                const badge = pay ? { label: PAY_STAGE_LABEL[pay.stage], cls: PAY_STAGE_CLS[pay.stage] }
                  : COLLECT_BADGE[r.collect_status ?? ''] ?? { label: r.collect_status ?? '-', cls: 'bg-slate-100 text-slate-600' }
                const payTitle = pay && pay.stage !== 'canceled'
                  ? `${PAY_STAGE_HINT[pay.stage]}\n기록 ${won(pay.recorded)} · 매칭 ${won(pay.matched)} / 미수 ${won(r.outstanding_amount)}` : undefined
                const detail = itemsCache[r.id]
                return (
                  <Fragment key={r.id}>
                    <tr onClick={() => openOrder(r.id)}
                      className={`border-b border-slate-200 cursor-pointer hover:bg-blue-50/40 ${r.canceled_at ? 'relative [&>td:not([data-keep])]:opacity-60' : ''}`}>
                      <td className="py-2 px-3">
                        {/* 취소 주문 — 줄 전체를 가로지르는 빨간 직선 하나 (2026-11-25 사용자 요청). 줄(tr)이 기준이라 칸마다 끊기지 않고, 눌러지지 않게 pointer-events-none.
                            흐림은 줄(tr)이 아니라 칸마다 준다(2026-12-31 사용자 결정) — 줄 전체를 흐리게 하면 사유 창까지 흐려지고 아래 취소 줄에 가려진다. 구분 칸(data-keep)만 그대로 두고 그 안의 꼬리표를 따로 흐리게 */}
                        {r.canceled_at && <span aria-hidden className="pointer-events-none absolute left-2 right-2 top-1/2 h-0.5 -translate-y-1/2 bg-red-600" />}
                        <div className="tabular-nums text-xs font-semibold whitespace-nowrap">{r.order_date}</div>
                        <div className="tabular-nums text-xs text-slate-500 whitespace-nowrap">{r.order_no ?? '-'}</div>
                        {r.project && (
                          <div className="mt-0.5 text-xs font-semibold text-violet-700 truncate max-w-[10rem]" title={`프로젝트: ${r.project.name}${r.project.round > 1 ? ` ${r.project.round}회차` : ''}`}>
                            {r.project.name}{r.project.round > 1 ? ` ${r.project.round}회차` : ''}
                          </div>
                        )}
                      </td>
                      {/* 신규 지점 배지 (2026-12-03 사용자 결정): 지점명이 있으면 지점명 앞, 비어 있으면 업체명 앞 */}
                      <td className="py-2 px-3 font-semibold">{r.is_new_branch && !r.branch_name?.trim() && <NewBranchBadge />}{r.bank_name ?? '(주문처 미상)'}</td>
                      <td className="py-2 px-3">
                        {r.is_new_branch && !!r.branch_name?.trim() && <NewBranchBadge />}
                        {r.branch_name ?? <span className="text-slate-400">-</span>}
                      </td>
                      <td className="py-2 px-3">
                        {r.manager_name ?? '-'}
                        {r.contact_code && (
                          <span className="ml-1 inline-block whitespace-nowrap px-1.5 py-0.5 rounded-full bg-slate-100 text-slate-700 text-xs font-mono align-middle" title="고객코드 — 같으면 같은 사람">{r.contact_code}</span>
                        )}
                        {/* 담당자 연락처 (2026-11-09 문의) — 핸드폰 · 유선 */}
                        {(r.phone || r.contact) && (
                          <div className="text-xs text-slate-500 tabular-nums whitespace-nowrap">{[r.phone, r.contact].filter(Boolean).join(' · ')}</div>
                        )}
                      </td>
                      <td className="py-2 px-3 whitespace-nowrap">
                        {/* 진행 / 요청 / 담당 (2026-12-02 사용자 결정) — 같은 사람이어도 모두 표기 (예: 김승현 / 김승현 / 김승현) */}
                        {r.staff_name ?? '-'}
                        <span className="text-slate-500"> / {r.requester_name ?? r.staff_name ?? '-'} / {r.channel ?? '-'}</span>
                      </td>
                      {/* 구분 칸 (2026-11-25 사용자 결정) — 지점 칸에 붙던 꼬리표를 따로 모음. 순서 고정: 취소 → 수정됨 → 선결제 → VIP → 계산서 */}
                      <td className="py-2 px-3" data-keep="">
                        <div className="flex flex-wrap gap-1">
                          {/* 취소·재등록(511): 취소 주문은 집계 제외 상계, 당일 수정건은 '수정됨' 표시 */}
                          {r.canceled_at && (
                            <span>
                              <ReasonBadge floating label="취소" cls="bg-red-50 text-red-600" title="취소 사유"
                                reason={r.cancel_reason} by={r.canceled_by_name} at={r.canceled_at} />
                            </span>
                          )}
                          {!r.canceled_at && r.last_edited_at && (
                            <span className="inline-block whitespace-nowrap px-1.5 py-0.5 rounded text-xs font-medium bg-amber-50 text-amber-600">수정됨</span>
                          )}
                          {r.is_prepay && (
                            <span className={`inline-block whitespace-nowrap px-1.5 py-0.5 rounded text-xs font-medium bg-violet-50 text-violet-600${r.canceled_at ? ' opacity-60' : ''}`}>선결제</span>
                          )}
                          {r.is_vip && (
                            <span className={`inline-block whitespace-nowrap px-1.5 py-0.5 rounded text-xs font-medium bg-rose-50 text-rose-600${r.canceled_at ? ' opacity-60' : ''}`} title="품명 'VIP' 품목 — 매출 · 미수 집계에서 빠짐">VIP</span>
                          )}
                          {r.has_invoice && (
                            <span className={`inline-block whitespace-nowrap px-1.5 py-0.5 rounded text-xs font-medium bg-blue-50 text-blue-600${r.canceled_at ? ' opacity-60' : ''}`}>계산서</span>
                          )}
                          {!r.canceled_at && !r.last_edited_at && !r.is_prepay && !r.is_vip && !r.has_invoice && <span className="text-slate-400 text-xs">-</span>}
                        </div>
                      </td>
                      <td className="py-2 px-3 text-right tabular-nums">{won(r.total_amount)}</td>
                      <td className={`py-2 px-3 text-right tabular-nums ${r.outstanding_amount > 0 ? 'text-red-600 font-semibold' : 'text-slate-500'}`}>
                        {won(r.outstanding_amount)}
                        {/* 미수는 매칭 기준 — 결제 기록(매칭 대기 + 매칭된 금액)은 아래에 작게 */}
                        {pay && pay.recorded > 0 && pay.stage !== 'done' && pay.stage !== 'canceled' && (
                          <div className="text-xs font-normal text-slate-500">기록 {won(pay.recorded)}</div>
                        )}
                      </td>
                      <td className="py-2 px-3" title={payTitle}>
                        <span className="inline-flex items-center gap-1 whitespace-nowrap">
                          {pay?.method && showMethodTag(pay.stage) && (
                            <span className={`px-1.5 py-px rounded border bg-white text-xs font-semibold ${PAY_METHOD_TAG_CLS[pay.method]}`}>{PAY_METHOD_TAG_LABEL[pay.method]}</span>
                          )}
                          <span className={`inline-block px-1.5 py-0.5 rounded text-xs font-medium ${badge.cls}`}>{badge.label}</span>
                        </span>
                        {/* 계산서 표시 — 발행 기록은 있는데 홈택스 계산서 미연결 · 금액 다름. 꼬리표만(연결은 주문 상세 · 결제 확인 › 계산서 확인) */}
                        {pay?.invoice_flag && (
                          <div className="mt-0.5 text-xs text-amber-700 whitespace-nowrap"
                            title="계산서를 발행했다고 기록했는데 홈택스 계산서가 이 주문에 연결되지 않았거나 금액이 다릅니다. 주문 상세 › 결제 내역의 '계산서 연결' 또는 결제 확인 › 계산서 확인에서 연결합니다.">
                            {INVOICE_FLAG_LABEL[pay.invoice_flag]}
                          </div>
                        )}
                      </td>
                      <td className="py-2 px-3">
                        {r.po_status && PO_BADGE[r.po_status] ? (
                          <span className={`inline-block whitespace-nowrap px-1.5 py-0.5 rounded text-xs font-medium ${PO_BADGE[r.po_status].cls}`}>
                            {PO_BADGE[r.po_status].label}
                          </span>
                        ) : <span className="text-slate-400 text-xs">-</span>}
                      </td>
                      <td className="py-2 px-3">
                        {r.reply_state && REPLY_BADGE[r.reply_state] ? (
                          <span className={`inline-block whitespace-nowrap px-1.5 py-0.5 rounded text-xs font-medium ${REPLY_BADGE[r.reply_state].cls}`}>
                            {REPLY_BADGE[r.reply_state].label}
                          </span>
                        ) : <span className="text-slate-400 text-xs">-</span>}
                      </td>
                      <td className="py-2 px-3 whitespace-nowrap">
                        {canCollect && !r.canceled_at && (
                          <button onClick={e => { e.stopPropagation(); setCollectFor(r.id) }}
                            className={`mr-1 px-2 py-0.5 text-xs rounded ${r.outstanding_amount > 0 ? 'bg-slate-900 text-white hover:bg-slate-700' : 'border border-slate-400 text-slate-600 hover:bg-slate-50'}`}
                            title="이 주문에 입금·카드결제를 매칭">
                            수금 매칭
                          </button>
                        )}
                        {r.item_count > 0 && (
                          <button onClick={e => { e.stopPropagation(); toggleExpand(r.id) }}
                            className="text-xs text-blue-700 hover:underline">
                            상세 {r.item_count} {expanded === r.id ? '▾' : '▸'}
                          </button>
                        )}
                      </td>
                    </tr>
                    {expanded === r.id && (
                      <tr className="border-b border-slate-200">
                        <td colSpan={12} className="bg-blue-50/30 px-6 py-2.5">
                          {!detail ? <div className="text-xs text-slate-500 py-1">불러오는 중...</div> : <ItemDetailTable d={detail} outstanding={r.outstanding_amount} showCost={showCost} />}
                        </td>
                      </tr>
                    )}
                  </Fragment>
                )
              })}
              {!rows.length && (
                <tr><td colSpan={12} className="text-center py-12 text-slate-500 text-sm">조건에 맞는 주문이 없습니다.</td></tr>
              )}
            </tbody>
          </table>
        )}
        <div className="flex items-center px-4 py-2.5 text-xs text-slate-500 border-t border-slate-200">
          <span>{kpi ? `${won(kpi.rows_cnt ?? kpi.count)}건 중 ${rows.length ? (page - 1) * 50 + 1 : 0}-${(page - 1) * 50 + rows.length} 표시` : ''}</span>
          <span className="ml-auto flex items-center gap-1.5">
            <button disabled={page <= 1} onClick={() => setPage(p => p - 1)}
              className="px-2.5 py-1 border border-slate-300 rounded disabled:opacity-40">이전</button>
            <span className="tabular-nums">{page} / {totalPages}</span>
            <button disabled={page >= totalPages} onClick={() => setPage(p => p + 1)}
              className="px-2.5 py-1 border border-slate-300 rounded disabled:opacity-40">다음</button>
          </span>
        </div>
      </div>
      <p className="text-xs text-slate-500 mt-2">
        행 클릭 = 주문 상세 · 상세 N = 행에서 품목 표 펼치기
      </p>
      {collectFor && (
        <CollectMatchModal orderId={collectFor} onClose={() => setCollectFor(null)} onSaved={() => load()} hideAccountingLinks />
      )}
    </div>
  )
}

// '상세' 품목 표 (2026-11-30) — 칸: 품명 · 매입처 · 수량 · 판매가 · 배송비 · 매출합계 · 매입가 · 매입합계 · 마진 · 마진율 · 결제일자 · 구분 · 비고.
// 송장번호 · 배송상태는 옛 ERP 업로드에서만 채워지던 값이라 뺐다. 합계 · 마진은 순매출 기준(취소 · VIP · 선결제 · 선매입 입고 제외).
function ItemDetailTable({ d, outstanding, showCost }: { d: Detail; outstanding: number; showCost: boolean }) {
  const payDates = itemPayDates(d.items, d.matches)
  const inSales = (it: Item) => !it.is_canceled && !it.is_vip && !it.is_prepayment && it.stock_role !== 'in'
  const sales = d.items.filter(inSales)
  const sumSale = sales.reduce((s, it) => s + (Number(it.line_total) || 0), 0)
  const sumCost = sales.reduce((s, it) => s + marginCostOf(it), 0)
  const sumMargin = sumSale - sumCost
  const matched = d.matches.reduce((s, m) => s + (Number(m.amount) || 0), 0)
  const rate = (sale: number, margin: number) => (sale > 0 ? `${((margin / sale) * 100).toFixed(1)}%` : '-')
  const th = 'px-2 py-1.5 text-left text-xs whitespace-nowrap'
  const thR = 'px-2 py-1.5 text-right text-xs whitespace-nowrap'
  const td = 'px-2 py-1.5 align-middle whitespace-nowrap'
  const tdR = 'px-2 py-1.5 align-middle text-right tabular-nums whitespace-nowrap'
  const dash = <span className="text-slate-400">-</span>
  return (
    <div className="overflow-x-auto rounded-lg border border-slate-300 bg-white">
      <table className="w-full text-xs">
        <thead>
          <tr>
            <th className={th}>품명</th><th className={th}>매입처</th><th className={thR}>수량</th><th className={thR}>판매가</th>
            <th className={thR}>배송비</th><th className={thR}>매출합계</th>
            {showCost && <><th className={thR}>매입가</th><th className={thR}>매입합계</th><th className={thR}>마진</th><th className={thR}>마진율</th></>}
            <th className={th}>결제일자</th><th className={th}>구분</th><th className={th}>비고</th>
          </tr>
        </thead>
        <tbody>
          {d.items.map((it, i) => {
            const cost = marginCostOf(it)
            const margin = (Number(it.line_total) || 0) - cost
            const payDate = payDates[i]
            const strike = it.is_canceled ? 'line-through text-slate-500' : ''
            return (
              <tr key={it.id} className={`border-t border-slate-200 ${strike}`}>
                <td className={`px-2 py-1.5 align-middle min-w-[12rem] ${it.parent_line_no ? 'pl-6 text-slate-700' : 'text-slate-900'}`}>
                  {it.parent_line_no && <span className="text-slate-500 mr-1 no-underline">└</span>}
                  {it.item_name ?? '-'}
                  {it.order_kind && <span className="ml-1.5 inline-block px-1 rounded bg-slate-100 text-slate-600 no-underline">{it.order_kind}</span>}
                  {it.stock_role && (
                    <span className={`ml-1.5 no-underline ${it.stock_role === 'in' ? 'text-violet-600' : 'text-teal-700'}`}>{STOCK_ROLE_LABEL[it.stock_role]}</span>
                  )}
                </td>
                <td className={`${td} max-w-[10rem] truncate`} title={it.purchase_vendor_name ?? ''}>{it.purchase_vendor_name ?? dash}</td>
                <td className={tdR}>{won(it.quantity)}</td>
                <td className={tdR}>{won(Number(it.sale_price) || 0)}</td>
                <td className={tdR}>{it.shipping_fee ? won(it.shipping_fee) : <span className="text-slate-500">0</span>}</td>
                <td className={tdR}>
                  {won(it.line_total)}
                  {(Number(it.discount_amount) || 0) > 0 && <span className="block text-slate-500">할인 -{won(Number(it.discount_amount))}</span>}
                </td>
                {showCost && <>
                  <td className={tdR}>{it.stock_role === 'out' ? dash : unit(it.purchase_price)}</td>
                  <td className={tdR}>
                    {it.stock_role === 'out'
                      ? <>{won(cost)}<span className="block text-teal-700">재고 원가</span></>
                      : won(it.purchase_total)}
                    {it.stock_role !== 'out' && (it.purchase_shipping ?? 0) > 0 && <span className="block text-slate-500">배송비 {won(it.purchase_shipping ?? 0)}</span>}
                    {(Number(it.purchase_discount) || 0) > 0 && <span className="block text-slate-500">할인 -{won(Number(it.purchase_discount))}</span>}
                  </td>
                  {it.stock_role === 'in'
                    ? <td colSpan={2} className={`${tdR} text-violet-600`} title="선매입 입고 — 재고로 보관, 마진 집계 제외">재고로 보관</td>
                    : it.is_vip || it.is_prepayment
                      ? <><td className={tdR}>{dash}</td><td className={tdR}>{dash}</td></>
                      : <>
                        <td className={`${tdR} ${it.is_canceled ? '' : margin >= 0 ? 'text-emerald-700' : 'text-red-600'}`}>{won(margin)}</td>
                        <td className={`${tdR} ${it.is_canceled ? '' : margin < 0 ? 'text-red-600' : ''}`}>{rate(Number(it.line_total) || 0, margin)}</td>
                      </>}
                </>}
                <td className={td}>
                  {payDate ? <span className={payDate.endsWith('부분') ? 'text-amber-600' : 'text-emerald-700'}>{payDate}</span> : dash}
                </td>
                <td className={`${td} no-underline`}>
                  <span className="inline-flex gap-1">
                    {it.is_canceled && <span className="px-1 rounded bg-slate-200 text-slate-600">취소</span>}
                    {it.is_vip && <span className="px-1 rounded bg-rose-50 text-rose-600">VIP</span>}
                    {it.is_prepayment && <span className="px-1 rounded bg-violet-50 text-violet-600">선결제</span>}
                    {!it.is_canceled && !it.is_vip && !it.is_prepayment && dash}
                  </span>
                </td>
                <td className={`${td} max-w-[12rem] truncate text-slate-700`} title={it.memo ?? ''}>{it.memo || dash}</td>
              </tr>
            )
          })}
        </tbody>
        <tfoot>
          <tr className="border-t-2 border-slate-300 bg-slate-50 font-bold">
            <td colSpan={5} className="px-2 py-1.5">합계 <span className="font-normal text-slate-600">(취소 · VIP · 선결제 · 선매입 입고 제외)</span></td>
            <td className={tdR}>{won(sumSale)}</td>
            {showCost && <>
              <td />
              <td className={tdR}>{won(sumCost)}</td>
              <td className={`${tdR} ${sumMargin >= 0 ? 'text-emerald-700' : 'text-red-600'}`}>{won(sumMargin)}</td>
              <td className={tdR}>{rate(sumSale, sumMargin)}</td>
            </>}
            <td colSpan={3} className="px-2 py-1.5 font-normal whitespace-nowrap">
              입금 매칭 {won(matched)} · <span className={outstanding > 0 ? 'text-red-600 font-bold' : 'text-slate-600'}>미수 {won(outstanding)}</span>
            </td>
          </tr>
        </tfoot>
      </table>
    </div>
  )
}
