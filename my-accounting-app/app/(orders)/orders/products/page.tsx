'use client'

import { PurchaseVendorCell, usePurchaseVendors } from '../purchase-vendor-cell'
import { vendorSaveProblem } from '@/lib/purchase-vendor-pick'
import { memo, useCallback, useDeferredValue, useEffect, useMemo, useRef, useState } from 'react'
import { useSearchParams } from 'next/navigation'
import { NumInput, toInt } from '../form-shared'
import { fmtPurchasePrice, toPurchasePrice } from '@/lib/purchase-price'
import { listParams, readListParams, type CondField, type ProductCond, type ProductFilter } from '@/lib/product-list-params'
import {
  CHOICES, FILTER_FIELDS, PRICE_BANDS, PRICE_BASES, DEFAULT_BASIS, appendFilterParams, readFilterParams, encodeFilter, filterLabel,
  fieldOf, inBand, isComplete, matchBands, matchFilter, opsOf, priceOf,
  type FilterFieldKey, type FilterOp, type ItemFilter, type PriceBasis,
} from '@/lib/product-filters'
import VendorInfoPanel, { useVendorInfo } from './vendor-info-panel'
import ProductRegisterDialog, { type RegisterSeed } from '../product-register-dialog'
import { ORDER_METHODS, ORDER_METHOD_LABEL, isOrderMethod, type OrderMethod } from '@/lib/order-method'
import { branchMargin, individualMargin, formatProfit, formatRate, roundProfit, type Margin } from '@/lib/product-margin'

import { btnCls, chipCls, fieldBox, kpiCls, kpiLabelCls } from '@/components/ui/kit'
// 품목 마스터 (2단계) — 주문 입력의 품번 검색 원천.
// 목록 화면 관례: KPI 카드(클릭=필터) + 통합 검색 + 표.
// 조회 · 엑셀 다운로드는 전 직원, 등록 · 수정 · 업로드 · 품절 · 중지는 영업·주문 그룹 수정 권한.
// 버튼은 GET 응답의 can_edit으로 수정 권한자에게만 노출(UX용 — 실제 차단은 API·미들웨어).

interface Product {
  id: string; item_code: string | null; item_name: string; option_name: string | null
  purchase_vendor_name: string | null; category: string | null
  sale_price: number; individual_sale_price: number; purchase_price: number
  carton_unit: number | null; carton_shipping_fee: number; loose_shipping_fee: number
  is_addon: boolean; is_active: boolean; is_soldout?: boolean; is_shipping?: boolean
  status_note?: string | null
  order_method?: string | null   // 주문 방법 (1000 — NULL = 매입처 기본값, 1005)
  method_effective?: string | null   // 매입처 기본값까지 따른 실제 주문 방법
  memo: string | null; updated_at: string
}

const won = (n: number) => (n ?? 0).toLocaleString('ko-KR')
// 숫자 칸 (2026-11-16): 이 화면의 toInt가 점(.)을 지워 462.2를 치면 4,622(10배)로 들어가던 문제 — 상담일지 · 주문서와 같은
// form-shared의 NumInput(소수점을 치는 동안 그대로 보여 주고 반올림 안내) · toInt(점을 살려 반올림)로 교체

const emptyDraft = {
  item_code: '', item_name: '', purchase_vendor_name: '', category: '',
  sale_price: 0, individual_sale_price: 0, purchase_price: 0,
  carton_unit: 0, carton_shipping_fee: 0, loose_shipping_fee: 0,
  is_addon: false, is_shipping: false, memo: '', order_method: '' as OrderMethod | ''   /* '' = 매입처 기본값 */,
}

// 검색 구분 (기존 ERP 방식 — 2026-11-03 실무자 요청)
const COND_LABEL: Record<CondField, string> = {
  all: '전체', code: '품번', name: '품명', vendor: '매입처', category: '목차',
}
const condMatch = (p: Product, field: CondField, q: string) => {
  const has = (v?: string | null) => (v ?? '').toLowerCase().includes(q)
  switch (field) {
    case 'code': return has(p.item_code)
    case 'name': return has(p.item_name)
    case 'vendor': return has(p.purchase_vendor_name)
    case 'category': return has(p.category)
    default: return [p.item_code, p.item_name, p.purchase_vendor_name, p.category].some(has)
  }
}

// 정렬 (2026-11-09 사용자 요청 · 시안 확인 후 두 방식 병행 확정):
//  - 검색 줄 오른쪽 "정렬 기준" 선택 상자 + 오름차순/내림차순 버튼
//  - 표 머리글 클릭: 오름차순 → 내림차순 → 기본(품명 오름차순). 두 조작은 같은 상태를 공유
// 빈 값('-')은 방향과 관계없이 항상 맨 아래. 문자는 한글 순 + 숫자 자연 정렬(품번 A-2 < A-10).
type SortKey = 'code' | 'name' | 'category' | 'vendor' | 'sale' | 'individual' | 'purchase'
  | 'b_profit' | 'b_rate' | 'i_profit' | 'i_rate' | 'carton' | 'carton_fee' | 'loose_fee' | 'memo' | 'status'
type SortDir = 'asc' | 'desc'
const DEFAULT_SORT: { key: SortKey; dir: SortDir } = { key: 'name', dir: 'asc' }

// 필터 유지 (2026-11-11 사용자 승인 "제안대로 진행") — 주문 현황 방식을 품목 관리에 맞춰 적용
//  - 조건 칩 · 상태 칩 · 정렬을 주소에 적는다(replaceState — 뒤로가기 기록 안 쌓음, 기본값은 생략)
//  - 열릴 때 주소에서 읽고, 메뉴 클릭 등으로 주소가 바깥에서 바뀌면 다시 읽는다(메뉴 = 기본값)
//  - 스크롤(본문 <main>)은 떠날 때 저장, 뒤로가기 · 새로고침으로 돌아왔을 때만 되살린다(메뉴 클릭은 맨 위)
const SCROLL_KEY = 'daol:products-list-scroll'
const ROW_PAGE = 200                 // 표를 나눠 그리는 단위 (2026-12-01 지연 개선)
const LIST_PATH = '/orders/products'
let lastPopAt = 0                    // 마지막 브라우저 뒤로 · 앞으로 시각 (화면이 붙기 전에 일어나므로 모듈에서 기록)
let initialDocLoad = true            // 문서를 새로 연 뒤 첫 화면인지 (새로고침 판정용)
if (typeof window !== 'undefined') window.addEventListener('popstate', () => { lastPopAt = Date.now() })
function cameBackHere(): boolean {
  if (Date.now() - lastPopAt < 3000) return true
  if (!initialDocLoad) return false
  try {
    const nav = performance.getEntriesByType('navigation')[0] as PerformanceNavigationTiming | undefined
    return nav?.type === 'reload' || nav?.type === 'back_forward'
  } catch { return false }
}
const parseSort = (sp: URLSearchParams): { key: SortKey; dir: SortDir } => {
  const k = sp.get('sort') as SortKey | null
  const key = k && (SORT_OPTIONS as string[]).includes(k) ? k : DEFAULT_SORT.key
  return { key, dir: sp.get('dir') === 'desc' ? 'desc' : sp.get('dir') === 'asc' ? 'asc' : (k ? 'asc' : DEFAULT_SORT.dir) }
}
// 표 칸 순서 = 머리글 순서
// 세 번째 값 = 칸 값의 정렬(금액 · 수량은 오른쪽). 머리글은 모두 왼쪽(2026-11-10 사용자 확정 A안)
const SORT_COLS: [SortKey, string, 'left' | 'right'][] = [
  ['code', '품번', 'left'], ['name', '품명', 'left'], ['category', '분류', 'left'],
  ['vendor', '매입처', 'left'], ['sale', '지점판매가', 'right'], ['individual', '개별판매가', 'right'],
  ['purchase', '매입가', 'right'], ['b_profit', '마진', 'right'], ['carton', '카톤단위', 'right'],
  ['carton_fee', '카톤택배비', 'right'], ['loose_fee', '카톤외택배비', 'right'],
  ['memo', '메모', 'left'], ['status', '상태', 'left'],
]
// 마진 칸(2026-11-10): 머리글 '마진' 클릭 = 지점 이익금 순, 선택 상자는 지점 · 개별 × 이익금 · 마진율 4가지
const SORT_LABEL = {
  ...Object.fromEntries(SORT_COLS.map(([k, l]) => [k, l])),
  b_profit: '지점 이익금', b_rate: '지점 마진율', i_profit: '개별 이익금', i_rate: '개별 마진율',
} as Record<SortKey, string>
// 선택 상자 순서 — 자주 쓰는 품번 · 품명 · 지점판매가를 앞에
const SORT_OPTIONS: SortKey[] = ['code', 'name', 'sale', 'individual', 'purchase',
  'b_profit', 'b_rate', 'i_profit', 'i_rate', 'vendor',
  'category', 'carton', 'carton_fee', 'loose_fee', 'memo', 'status']
const sortValue = (p: Product, key: SortKey): string | number | null => {
  const txt = (v?: string | null) => (v ?? '').trim() || null
  const num = (v?: number | null) => (v ? v : null)   // 0·빈 값은 화면에서 '-' — 빈 값 취급
  switch (key) {
    case 'code': return txt(p.item_code)
    case 'name': return txt(p.item_name)
    case 'category': return txt(p.category)
    case 'vendor': return txt(p.purchase_vendor_name)
    case 'sale': return p.sale_price ?? 0
    case 'individual': return num(p.individual_sale_price)
    case 'purchase': return p.purchase_price ?? 0
    // 마진율 (-)(판매가 없음) · 개별판매가 없음은 빈 값 = 맨 아래
    case 'b_profit': return branchMargin(p).profit
    case 'b_rate': return branchMargin(p).rate
    case 'i_profit': return individualMargin(p)?.profit ?? null
    case 'i_rate': return individualMargin(p)?.rate ?? null
    case 'carton': return num(p.carton_unit)
    case 'carton_fee': return p.carton_unit ? (p.carton_shipping_fee ?? 0) : null
    case 'loose_fee': return num(p.loose_shipping_fee)
    case 'memo': return txt(p.memo)
    case 'status': return p.is_active ? 0 : 1   // 사용 → 중지
  }
}
const compareBy = (key: SortKey, dir: SortDir) => (a: Product, b: Product) => {
  const va = sortValue(a, key), vb = sortValue(b, key)
  if (va === null || vb === null) return va === vb ? 0 : va === null ? 1 : -1
  const c = typeof va === 'number' && typeof vb === 'number'
    ? va - vb
    : String(va).localeCompare(String(vb), 'ko', { numeric: true })
  return dir === 'asc' ? c : -c
}

// 마진 한 줄: "지점 1,420원 (31.6%)" — 마이너스 빨간색, 개별판매가 없음은 '-'
function MarginLine({ label, m, purchase }: { label: string; m: Margin | null; purchase: number }) {
  const neg = m !== null && roundProfit(m.profit, purchase) < 0
  return (
    <div className="flex justify-start items-baseline gap-1.5">
      <span className="text-xs text-slate-500">{label}</span>
      {m === null ? <span className="text-slate-500">-</span> : (
        <span className={neg ? 'text-red-600 font-medium' : 'text-emerald-700'}>
          {formatProfit(m.profit, purchase)} <span className="text-xs">({formatRate(m.rate)})</span>
        </span>
      )}
    </div>
  )
}

// 품목 표 (2026-12-01 지연 개선 1번): 입력 칸 · 수정 폼 · 필터 만들기와 분리한 memo 컴포넌트 —
// 표에 들어가는 값(행 · 정렬 · 연락처 · 권한)이 바뀔 때만 다시 그린다. 전에는 글자 하나마다 2,300여 행을 다시 그렸다.
type RowAction = (body: Record<string, unknown>, doneMsg?: string) => void
const ProductTable = memo(function ProductTable({ rows, total, sort, phones, canEdit, onSort, onVendor, onEdit, onAct }: {
  rows: Product[]; total: number; sort: { key: SortKey; dir: SortDir }; phones: Record<string, string>; canEdit: boolean
  onSort: (k: SortKey) => void; onVendor: (name: string) => void; onEdit: (p: Product) => void; onAct: RowAction
}) {
  return (
    <table className="w-full text-sm min-w-[760px]">
      <thead>
        <tr className="bg-slate-50 text-slate-600 text-xs border-b border-slate-300">
          {SORT_COLS.map(([key, label]) => {
            const on = sort.key === key
            return (
              <th key={key} className="py-2 px-3 font-medium text-left"
                aria-sort={on ? (sort.dir === 'asc' ? 'ascending' : 'descending') : 'none'}>
                <button onClick={() => onSort(key)}
                  title="클릭: 오름차순 → 내림차순 → 기본 순서(품명)"
                  className={`inline-flex items-center gap-0.5 whitespace-nowrap hover:text-slate-900 ${on ? 'text-slate-900' : ''}`}>
                  {label}
                  <span className={on ? '' : 'text-slate-400'}>{on ? (sort.dir === 'asc' ? '▲' : '▼') : '⇅'}</span>
                </button>
              </th>
            )
          })}
          {canEdit && <th className="py-2 px-3" />}
        </tr>
      </thead>
      <tbody>
        {rows.map(p => (
          <tr key={p.id} className={`border-b border-slate-200 ${p.is_active ? '' : 'text-slate-500'}`}>
            <td className="py-2 px-3 text-xs tabular-nums whitespace-nowrap">{p.item_code ?? '-'}</td>
            <td className="py-2 px-3 font-medium">
              {p.item_name}
              {p.is_addon && (
                <span className="ml-1.5 inline-block whitespace-nowrap px-1.5 py-0.5 rounded text-xs font-medium bg-violet-50 text-violet-600">옵션</span>
              )}
              {p.is_shipping && (
                <span className="ml-1.5 inline-block whitespace-nowrap px-1.5 py-0.5 rounded text-xs font-medium bg-amber-50 text-amber-700">비용</span>
              )}
              {p.is_soldout && (
                <span className="ml-1.5 inline-block whitespace-nowrap px-1.5 py-0.5 rounded text-xs font-medium bg-red-50 text-red-600">품절</span>
              )}
              {/* 주문 방법 (1000 · 1005) — 매입처 기본값까지 따른 결과. 발주서면 표시 안 함(품목에서 직접 고른 발주서만 표시) */}
              {isOrderMethod(p.method_effective) && (p.method_effective !== 'po' || p.order_method === 'po') && (
                <span className="ml-1.5 inline-block whitespace-nowrap px-1.5 py-0.5 rounded text-xs font-medium bg-orange-50 text-orange-700"
                  title={`주문 방법(${p.order_method ? '이 품목에서 직접 고름' : '매입처를 따름'}) — 온라인 · 발주서 없이 = 구매 요청 발주서를 자사 메일로 발송, 발주 없음 = 발주 판정에서 빠짐`}>
                  {ORDER_METHOD_LABEL[p.method_effective]}
                </span>
              )}
              {/* 원가표 상태 메모 (512) — 원문 그대로 표시 */}
              {p.status_note && (
                <span className="ml-1.5 text-xs text-amber-600 whitespace-pre-line align-middle">{p.status_note}</span>
              )}
            </td>
            <td className="py-2 px-3 text-xs whitespace-nowrap">{p.category ?? '-'}</td>
            <td className="py-2 px-3 whitespace-nowrap">
              {p.purchase_vendor_name ? (
                <button onClick={() => onVendor(p.purchase_vendor_name!)}
                  title="클릭하면 이 매입처 조건으로 필터"
                  className="hover:underline hover:text-blue-700">
                  {p.purchase_vendor_name}
                </button>
              ) : '-'}
              {/* 매입처 연락처 (2026-11-10) — 수정 화면 매입처 정보와 같은 값, 출처 구분 없이 검정 */}
              {p.purchase_vendor_name && phones[p.purchase_vendor_name] && (
                <div className="text-xs text-slate-900 tabular-nums">{phones[p.purchase_vendor_name]}</div>
              )}
            </td>
            <td className="py-2 px-3 text-right tabular-nums">{won(p.sale_price)}</td>
            <td className="py-2 px-3 text-right tabular-nums">{p.individual_sale_price ? won(p.individual_sale_price) : '-'}</td>
            <td className="py-2 px-3 text-right tabular-nums">{fmtPurchasePrice(p.purchase_price)}</td>
            <td className="py-2 px-3 text-left tabular-nums whitespace-nowrap">
              <MarginLine label="지점" m={branchMargin(p)} purchase={p.purchase_price} />
              <MarginLine label="개별" m={individualMargin(p)} purchase={p.purchase_price} />
            </td>
            <td className="py-2 px-3 text-right tabular-nums">{p.carton_unit ?? '-'}</td>
            <td className="py-2 px-3 text-right tabular-nums">{p.carton_unit ? won(p.carton_shipping_fee) : '-'}</td>
            <td className="py-2 px-3 text-right tabular-nums">{p.loose_shipping_fee ? won(p.loose_shipping_fee) : '-'}</td>
            <td className="py-2 px-3 text-xs">{p.memo ?? '-'}</td>
            <td className="py-2 px-3">
              <span className={`inline-block whitespace-nowrap px-1.5 py-0.5 rounded text-xs font-medium ${p.is_active ? 'bg-emerald-100 text-emerald-700' : 'bg-slate-100 text-slate-600'}`}>
                {p.is_active ? '사용' : '중지'}
              </span>
            </td>
            {canEdit && <td className="py-2 px-3 text-right whitespace-nowrap">
              <button onClick={() => onEdit(p)} className="text-xs text-blue-700 hover:underline mr-2.5">수정</button>
              <button onClick={() => onAct({ action: p.is_soldout ? 'restock' : 'soldout', id: p.id },
                  p.is_soldout ? '품절이 해제되었습니다.' : '품절 처리되었습니다. 상담·주문 입력 검색에 품절로 표시됩니다.')}
                className={`text-xs mr-2.5 hover:underline ${p.is_soldout ? 'text-red-500' : 'text-slate-500'}`}>
                {p.is_soldout ? '품절해제' : '품절'}
              </button>
              <button onClick={() => onAct({ action: p.is_active ? 'deactivate' : 'reactivate', id: p.id })}
                className="text-xs text-slate-500 hover:underline">
                {p.is_active ? '중지' : '재사용'}
              </button>
            </td>}
          </tr>
        ))}
        {!total && (
          <tr><td colSpan={canEdit ? 14 : 13} className="text-center py-12 text-slate-500 text-sm">
            {canEdit ? '품목이 없습니다. 상품 엑셀 업로드 또는 개별 등록으로 시작하세요.' : '품목이 없습니다.'}
          </td></tr>
        )}
      </tbody>
    </table>
  )
})

export default function ProductsPage() {
  const [products, setProducts] = useState<Product[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  // 구분 검색 + 결과 내 재검색 (2026-11-03 실무자 요청·사용자 승인):
  // 구분·검색어 입력은 즉시 필터, Enter로 조건 칩에 쌓여 전부 만족(AND)한 품목만 표시
  const [search, setSearch] = useState('')
  const [condField, setCondField] = useState<CondField>('all')
  const [conds, setConds] = useState<ProductCond[]>([])
  const [filter, setFilter] = useState<ProductFilter>('active')
  const [sort, setSort] = useState(DEFAULT_SORT)
  // 항목 필터 · 금액대 칩 (2026-11-19 실무자 요청 · 사용자 승인) — 규칙은 lib/product-filters.ts (원가표 다운로드와 공용)
  const [itemFilters, setItemFilters] = useState<ItemFilter[]>([])
  const [bands, setBands] = useState<string[]>([])
  const [basis, setBasis] = useState<PriceBasis>(DEFAULT_BASIS)
  const [builderOpen, setBuilderOpen] = useState(false)
  const [bField, setBField] = useState<FilterFieldKey>('sale')
  const [bOp, setBOp] = useState<FilterOp>('gte')
  const [bA, setBA] = useState('')
  const [bB, setBB] = useState('')
  const isDefaultSort = sort.key === DEFAULT_SORT.key && sort.dir === DEFAULT_SORT.dir

  // 주소 ↔ 조건 (필터 유지, 2026-11-11)
  const [ready, setReady] = useState(false)          // 주소를 읽기 전에는 주소에 쓰지 않고 목록도 그리지 않음
  const lastWritten = useRef<string | null>(null)   // 이 화면이 마지막으로 주소에 적은 조건
  const listUrl = useRef(LIST_PATH)                 // 그 주소 전체 — 떠날 때 스크롤과 함께 저장(떠나는 순간 주소는 이미 다음 화면일 수 있음)
  const applyFromUrl = useCallback((sp: URLSearchParams) => {
    const { filter: f, conds: c } = readListParams(sp)
    setFilter(f); setConds(c); setSort(parseSort(sp))
    const x = readFilterParams(sp)
    setItemFilters(x.filters); setBands(x.bands); setBasis(x.basis)
  }, [])
  useEffect(() => {
    applyFromUrl(new URLSearchParams(window.location.search))
    setReady(true)
  }, [applyFromUrl])
  const searchParams = useSearchParams()
  const spKey = searchParams.toString()
  useEffect(() => {
    if (!ready || lastWritten.current === null || spKey === lastWritten.current) return
    applyFromUrl(new URLSearchParams(spKey))           // 사이드바 메뉴(/orders/products) = 기본값으로
    const main = document.querySelector('main'); if (main) main.scrollTop = 0
  }, [spKey, ready, applyFromUrl])
  useEffect(() => {
    if (!ready) return
    const p = listParams(filter, conds)
    appendFilterParams(p, itemFilters, bands, basis)
    if (!isDefaultSort) { p.set('sort', sort.key); p.set('dir', sort.dir) }
    const qs = p.toString()
    lastWritten.current = qs
    const url = qs ? `${LIST_PATH}?${qs}` : LIST_PATH
    listUrl.current = url
    if (window.location.pathname + window.location.search !== url) window.history.replaceState(window.history.state, '', url)
  }, [ready, filter, conds, sort, isDefaultSort, itemFilters, bands, basis])
  // 머리글 클릭: 다른 칸 → 오름차순, 오름차순 → 내림차순, 내림차순 → 기본 순서
  const toggleSort = (key: SortKey) => setSort(prev =>
    prev.key !== key ? { key, dir: 'asc' } : prev.dir === 'asc' ? { key, dir: 'desc' } : DEFAULT_SORT)
  const [editingId, setEditingId] = useState<string | 'new' | null>(null)
  const [draft, setDraft] = useState(emptyDraft)
  // 매입처 담당자 · 연락처 · 이메일 (2026-11-10) — 폼이 열려 있을 때 매입처명 기준으로 조회
  const vinfo = useVendorInfo(draft.purchase_vendor_name, editingId !== null)
  const [uploading, setUploading] = useState(false)
  // 수정 권한 (2026-11-10): 응답 받기 전에는 숨김 — 권한 없는 직원에게 버튼이 잠깐 보였다 사라지지 않게
  const [canEdit, setCanEdit] = useState(false)
  const fileRef = useRef<HTMLInputElement>(null)

  // 매입처명 → 연락처 (이 화면 전용 조회 — 품목 목록과 동시에, 실패해도 목록은 그대로)
  const [vendorPhones, setVendorPhones] = useState<Record<string, string>>({})
  const loadPhones = useCallback(async () => {
    const res = await fetch('/api/orders-portal/products/vendor-contacts').catch(() => null)
    if (!res?.ok) return
    const json = await res.json().catch(() => null)
    if (json?.phones) setVendorPhones(json.phones)
  }, [])

  // 미등록 품목 (2026-11-19) — 주문 · 상담에 직접 입력된 품명. KPI 카드로 목록 보기, 등록은 상담 · 주문과 같은 창
  type Unreg = { item_name: string; purchase_vendor_name: string; last_sale: number; last_purchase: number; last_date: string
    orders: number; consults: number; uses: { kind: 'order' | 'consult'; id: string; label: string; date: string }[] }
  const [unreg, setUnreg] = useState<Unreg[] | null>(null)
  const [showUnreg, setShowUnreg] = useState(false)
  const [unregOpen, setUnregOpen] = useState<string | null>(null)
  const [registerSeed, setRegisterSeed] = useState<RegisterSeed | null>(null)
  const loadUnreg = useCallback(async () => {
    const res = await fetch('/api/orders-portal/products/unregistered').catch(() => null)
    if (!res?.ok) return
    const json = await res.json().catch(() => null)
    if (json?.items) setUnreg(json.items)
  }, [])

  const load = useCallback(async () => {
    loadPhones()
    loadUnreg()
    setLoading(true); setError(null)
    const res = await fetch('/api/orders-portal/products')
    const json = await res.json()
    if (!res.ok) setError(json.error ?? '조회 실패')
    else { setProducts(json.products); setCanEdit(json.can_edit === true) }
    setLoading(false)
  }, [loadPhones, loadUnreg])
  useEffect(() => { load() }, [load])

  // 스크롤 위치 (필터 유지, 2026-11-11): 본문 <main>의 위치를 계속 기억해 두었다가 떠날 때(다른 화면 · 새로고침) 저장
  const lastTop = useRef(0)
  useEffect(() => {
    const main = document.querySelector('main')
    if (!main) return
    const onScroll = () => { lastTop.current = main.scrollTop }
    const save = () => {
      try {
        sessionStorage.setItem(SCROLL_KEY, JSON.stringify({ url: listUrl.current, top: lastTop.current, limit: limitRef.current }))
      } catch { /* 저장 불가 브라우저 — 위치 복원만 안 됨 */ }
    }
    main.addEventListener('scroll', onScroll, { passive: true })
    window.addEventListener('pagehide', save)
    return () => { main.removeEventListener('scroll', onScroll); window.removeEventListener('pagehide', save); save() }
  }, [])
  // 뒤로가기 · 새로고침으로 돌아왔을 때만, 목록이 다 그려진 뒤 한 번 되살린다(메뉴 클릭 · 처음 열기 = 맨 위)
  const scrollRestored = useRef(false)
  useEffect(() => {
    if (!ready || loading || scrollRestored.current) return
    scrollRestored.current = true
    const back = cameBackHere()
    initialDocLoad = false
    try {
      const raw = sessionStorage.getItem(SCROLL_KEY)
      sessionStorage.removeItem(SCROLL_KEY)
      if (!back || !raw) return
      const { url, top, limit: savedLimit } = JSON.parse(raw) as { url: string; top: number; limit?: number }
      if (url === window.location.pathname + window.location.search && top > 0) {
        // 보던 위치까지 행이 그려져 있어야 하므로 그때 그린 행 수만큼 먼저 펼친 뒤 스크롤
        if (savedLimit && savedLimit > ROW_PAGE) setLimit(savedLimit)
        requestAnimationFrame(() => requestAnimationFrame(() => {
          const main = document.querySelector('main'); if (main) { main.scrollTop = top; lastTop.current = top }
        }))
      }
    } catch { /* 무시 */ }
  }, [ready, loading])

  // 금액대 칩을 뺀 결과 — 금액대 칩마다 '켜면 몇 건'을 보여 주는 데 씀
  // 검색어는 입력이 끝난 뒤 반영(useDeferredValue) — 칸에는 바로 찍히고 표는 뒤따라 갱신 (2026-12-01)
  const deferredSearch = useDeferredValue(search)
  const preBand = useMemo(() => {
    const q = deferredSearch.trim().toLowerCase()
    return products.filter(p => {
      if (filter === 'active' && !p.is_active) return false
      if (filter === 'inactive' && p.is_active) return false
      if (filter === 'addon' && !p.is_addon) return false   // 부가상품(옵션)만 — 중지 포함
      if (filter === 'cost' && !p.is_shipping) return false   // 비용 품목만
      // 고정된 조건 전부 만족(AND) = 검색 결과 내 재검색
      if (!conds.every(c => condMatch(p, c.field, c.value.toLowerCase()))) return false
      if (!itemFilters.every(f => matchFilter(p, f, vendorPhones))) return false   // 항목 필터 — 모두 "그리고"
      if (!q) return true
      return condMatch(p, condField, q)   // 입력 중인 검색어는 즉시 필터
    })
  }, [products, deferredSearch, condField, conds, filter, itemFilters, vendorPhones])
  const filtered = useMemo(() => preBand.filter(p => matchBands(p, bands, basis)), [preBand, bands, basis])   // 금액대 — 켠 것 중 하나("또는")
  const bandCounts = useMemo(() => Object.fromEntries(PRICE_BANDS.map(b =>
    [b.key, preBand.filter(p => inBand(priceOf(p, basis), b.key)).length])), [preBand, basis])

  // 항목 필터 추가 — 항목을 바꾸면 그 종류의 첫 조건으로
  const pickField = (k: FilterFieldKey) => { setBField(k); setBOp(opsOf(k)[0].op); setBA(''); setBB('') }
  const draftFilter: ItemFilter = { field: bField, op: bOp, ...(bA.trim() ? { a: bA.trim() } : {}), ...(bB.trim() ? { b: bB.trim() } : {}) }
  const addFilter = () => {
    if (!isComplete(draftFilter)) return
    setItemFilters(prev => prev.some(f => encodeFilter(f) === encodeFilter(draftFilter)) ? prev : [...prev, draftFilter])
    setBA(''); setBB('')
  }
  const priceSortKey: SortKey = basis   // 기준과 같은 이름의 정렬 칸(sale · individual · purchase)

  // 정렬은 필터 결과에만 적용 (같은 값끼리는 원래 순서 = API 품명순 유지)
  const sorted = useMemo(() => [...filtered].sort(compareBy(sort.key, sort.dir)), [filtered, sort])

  // 나눠 그리기 (2026-12-01): 조건 · 정렬이 바뀌면 처음 ROW_PAGE행부터. 품목만 다시 받은 경우(수정 · 품절 등)는 보던 만큼 유지
  const [limit, setLimit] = useState(ROW_PAGE)
  const limitRef = useRef(ROW_PAGE)
  limitRef.current = limit
  const viewKey = JSON.stringify([deferredSearch, condField, conds, itemFilters, bands, basis, filter, sort])
  const prevViewKey = useRef(viewKey)
  useEffect(() => {
    if (prevViewKey.current === viewKey) return
    prevViewKey.current = viewKey
    setLimit(ROW_PAGE)
  }, [viewKey])
  const visibleRows = useMemo(() => sorted.slice(0, limit), [sorted, limit])
  // 목록 끝(더 보기 줄)이 보이면 이어서 그림 — 스크롤 영역은 본문 <main>
  const moreRef = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const el = moreRef.current
    if (!el) return
    const io = new IntersectionObserver(es => { if (es.some(e => e.isIntersecting)) setLimit(l => l + ROW_PAGE) },
      { root: document.querySelector('main'), rootMargin: '800px' })
    io.observe(el)
    return () => io.disconnect()
  }, [visibleRows.length, sorted.length])

  // 조건 칩 추가 (Enter·매입처 클릭) — 같은 조건 중복 방지
  const addCond = (field: CondField, value: string) => {
    const v = value.trim()
    if (!v) return
    setConds(prev => prev.some(c => c.field === field && c.value === v) ? prev : [...prev, { field, value: v }])
  }

  const kpi = useMemo(() => ({
    active: products.filter(p => p.is_active).length,
    inactive: products.filter(p => !p.is_active).length,
    addon: products.filter(p => p.is_addon).length,
    cost: products.filter(p => p.is_shipping).length,
    vendors: new Set(products.filter(p => p.is_active && p.purchase_vendor_name).map(p => p.purchase_vendor_name)).size,
  }), [products])

  const act = async (body: Record<string, unknown>, doneMsg?: string) => {
    setError(null); setNotice(null)
    const res = await fetch('/api/orders-portal/products', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
    })
    const json = await res.json()
    if (!res.ok) { setError(json.error); return false }
    if (doneMsg) setNotice(doneMsg)
    await load()
    return true
  }

  const purchaseVendors = usePurchaseVendors()   // 매입처 = 목록에서 고르거나 등록 (2026-12-28)

  const save = async () => {
    if (!draft.item_name.trim()) { setError('품명을 입력해주세요.'); return }
    const vendorProblem = vendorSaveProblem(purchaseVendors.picks, [draft], () => ({ order_method: draft.order_method }), false)
    if (vendorProblem) { setError(vendorProblem); return }
    const vendorPatch = vinfo.changes(draft.purchase_vendor_name)   // 바뀐 매입처 정보 칸 (권한 · 연결 있을 때만)
    const doneMsg = editingId === 'new' ? '품목이 등록되었습니다.' : '품목이 수정되었습니다.'
    const ok = await act(
      editingId === 'new' ? { action: 'create', ...draft } : { action: 'update', id: editingId, ...draft },
      doneMsg,
    )
    if (!ok) return
    if (vendorPatch) {
      // 매입처 정보 자체 수정 — 품목에는 저장하지 않음, 그 매입처의 모든 품목에 적용
      const res = await fetch('/api/orders-portal/products/vendor-info', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: draft.purchase_vendor_name, ...vendorPatch }),
      })
      const json = await res.json().catch(() => ({}))
      if (!res.ok) {
        setError(`품목은 저장됐지만 매입처 정보는 저장하지 못했습니다 — ${json.error ?? res.status}`)
        return   // 폼을 열어 둬 다시 시도할 수 있게
      }
      setNotice(`${doneMsg} 매입처 정보 ${json.updated}칸도 저장했습니다 — 이 매입처의 모든 품목에 적용됩니다.`)
    }
    setEditingId(null); setDraft(emptyDraft)
  }

  const startEdit = (p: Product) => {
    setEditingId(p.id)
    setDraft({
      item_code: p.item_code ?? '', item_name: p.item_name,
      purchase_vendor_name: p.purchase_vendor_name ?? '', category: p.category ?? '',
      sale_price: p.sale_price, individual_sale_price: p.individual_sale_price ?? 0,
      purchase_price: p.purchase_price,
      carton_unit: p.carton_unit ?? 0, carton_shipping_fee: p.carton_shipping_fee ?? 0,
      loose_shipping_fee: p.loose_shipping_fee ?? 0,
      is_addon: p.is_addon ?? false,
      is_shipping: p.is_shipping ?? false,
      order_method: isOrderMethod(p.order_method) ? p.order_method : '',
      memo: p.memo ?? '',
    })
  }

  // 표에 넘기는 조작 — 매번 새 함수가 되면 memo 표가 다시 그려지므로 ref로 최신 함수를 부르는 고정 함수로 넘김
  const handlers = useRef({ toggleSort, addCond, startEdit, act })
  handlers.current = { toggleSort, addCond, startEdit, act }
  const onSort = useCallback((k: SortKey) => handlers.current.toggleSort(k), [])
  const onVendor = useCallback((name: string) => handlers.current.addCond('vendor', name), [])
  const onEdit = useCallback((p: Product) => handlers.current.startEdit(p), [])
  const onAct = useCallback<RowAction>((body, msg) => { void handlers.current.act(body, msg) }, [])

  // 업로드 확인 팝업 (2026-11-04 실무자 요청·B안): 파일 선택 → 서버 검사(반영 없음)
  // → 건수 확인 팝업 → 확인 시 실제 업로드. 잘못된 파일은 숫자로 바로 드러난다.
  const [pending, setPending] = useState<{ file: File; stats: Record<string, number> } | null>(null)

  const checkFile = async (file: File) => {
    setUploading(true); setError(null); setNotice(null)
    const fd = new FormData()
    fd.append('file', file); fd.append('dry_run', '1')
    const res = await fetch('/api/orders-portal/products/import', { method: 'POST', body: fd })
    const json = await res.json()
    setUploading(false)
    if (fileRef.current) fileRef.current.value = ''
    if (!res.ok) { setError(json.error ?? '파일 검사 실패'); return }
    setPending({ file, stats: json })
  }

  const upload = async (file: File) => {
    setPending(null)
    setUploading(true); setError(null); setNotice(null)
    const fd = new FormData()
    fd.append('file', file)
    const res = await fetch('/api/orders-portal/products/import', { method: 'POST', body: fd })
    const json = await res.json()
    if (!res.ok) setError(json.error ?? '업로드 실패')
    else {
      setNotice(`업로드 완료 — 신규 ${json.created}건 · 갱신 ${json.updated}건 · 변경 없음 ${json.unchanged ?? 0}건 · 건너뜀 ${json.skipped}건`
        + (json.status_marked ? ` · 상태 표기 ${json.status_marked}건` : '')
        + (json.vendor_updated ? ` · 매입처 정보 갱신 ${json.vendor_updated}곳` : '')
        + (json.vendor_unlinked ? ` · 매입처 미연결 ${json.vendor_unlinked}곳(정보 미반영)` : ''))
      await load()
    }
    setUploading(false)
    if (fileRef.current) fileRef.current.value = ''
  }

  const inputCls = fieldBox({ noWidth: true })

  return (
    <div>
      {/* 제목 줄(UI 통일 기준) — 제목 + 설명은 아래 한 줄, 버튼은 오른쪽 위 */}
      <div className="flex items-start justify-between gap-3 flex-wrap">
        <div>
          <h1 className="text-2xl font-bold text-slate-900">품목 관리</h1>
          <p className="mt-0.5 text-sm text-slate-700">주문 입력의 품번 검색 원천입니다. 품번을 고르면 품명 · 매입처 · 가격이 자동으로 들어갑니다.</p>
        </div>
        <span className="flex gap-1.5 flex-wrap">
          <input ref={fileRef} type="file" accept=".xlsx,.xls,.csv" className="hidden"
            onChange={e => { const f = e.target.files?.[0]; if (f) checkFile(f) }} />
          <button onClick={() => {
              // 주소와 같은 원천(listParams) + 입력 중 검색어 — 다운로드도 화면과 같은 결과
              const p = listParams(filter, conds)
              if (search.trim()) p.append('cond', `${condField}:${search.trim()}`)
              appendFilterParams(p, itemFilters, bands, basis)   // 항목 필터 · 금액대도 화면과 같게
              window.location.href = `/api/orders-portal/products/export?${p}`
            }}
            title="현재 필터·검색 조건 그대로 원가표 양식으로 다운로드 — 수정 후 그대로 재업로드 가능"
            className={btnCls('secondary', 'md')}>
            엑셀 다운로드
          </button>
          {canEdit && <>
          <button onClick={() => fileRef.current?.click()} disabled={uploading}
            className={btnCls('secondary', 'md')}>
            {uploading ? '처리 중...' : '상품 엑셀 업로드'}
          </button>
          <button onClick={() => { setEditingId('new'); setDraft(emptyDraft) }}
            className={btnCls('primary', 'md')}>+ 품목 등록</button>
          </>}
        </span>
      </div>

      {/* KPI 카드 (클릭=필터) — 전체 품목 카드가 전체 조회 (2026-11-03 사용자 요청) */}
      <div className="grid grid-cols-2 sm:grid-cols-7 gap-2.5 mt-3">
        {([
          ['all', '전체 품목', products.length, 'text-blue-700'],
          ['active', '사용 중 품목', kpi.active, ''],
          ['inactive', '중지 품목', kpi.inactive, 'text-slate-500'],
          ['addon', '부가상품(옵션)', kpi.addon, 'text-violet-600'],
        ] as const).map(([key, title, val, cls]) => (
          <button key={key} onClick={() => { setFilter(key); setShowUnreg(false) }}
            className={kpiCls(filter === key && !showUnreg, true)}>
            <div className={kpiLabelCls}>{title}</div>
            <div className={`text-xl font-extrabold tabular-nums ${cls}`}>{val}</div>
          </button>
        ))}
        {/* 비용 품목 (배송비 · 퀵비 · 설치비 등) — 발주서 배송명단 제외 대상 (이름 키워드 후보 추천은 오판만 나와 폐지, 2026-11-05) */}
        <button onClick={() => { setFilter('cost'); setShowUnreg(false) }}
          className={kpiCls(filter === 'cost' && !showUnreg, true)}>
          <div className={kpiLabelCls}>비용 품목</div>
          <div className="text-xl font-extrabold tabular-nums text-amber-700">{kpi.cost}</div>
        </button>
        {/* 미등록 품목 (2026-11-19) — 주문 · 상담에 직접 입력된 품명. 누르면 표가 이 목록으로 바뀜 */}
        <button onClick={() => setShowUnreg(v => !v)} aria-pressed={showUnreg}
          className={kpiCls(showUnreg, true)}>
          <div className={kpiLabelCls}>미등록 품목</div>
          <div className="text-xl font-extrabold tabular-nums text-orange-700">{unreg ? unreg.length : '-'}</div>
        </button>
        {/* 매입처 수 — 정보 표시용 (필터 아님) */}
        <div className={kpiCls()}>
          <div className={kpiLabelCls}>매입처 수</div>
          <div className="text-xl font-extrabold tabular-nums text-slate-600">{kpi.vendors}</div>
        </div>
      </div>

      {/* 구분 검색 + 결과 내 재검색: Enter로 조건이 쌓이고 전부 만족한 품목만 표시 */}
      <div className="flex items-center gap-2 mt-3 flex-wrap">
        <select value={condField} onChange={e => setCondField(e.target.value as CondField)}
          className={fieldBox({ noWidth: true })}>
          {(Object.keys(COND_LABEL) as CondField[]).map(f => (
            <option key={f} value={f}>{COND_LABEL[f]}</option>
          ))}
        </select>
        <input value={search} onChange={e => setSearch(e.target.value)}
          onKeyDown={e => {
            if (e.key === 'Enter' && search.trim()) { addCond(condField, search); setSearch('') }
          }}
          placeholder={`${COND_LABEL[condField]} 검색 — Enter로 조건 고정(결과 내 재검색)`}
          className={fieldBox({ noWidth: true, extra: 'w-80' })} />
        <button onClick={() => setBuilderOpen(o => !o)} aria-expanded={builderOpen}
          className={`px-3 py-1.5 rounded-lg text-sm border ${builderOpen ? 'border-slate-800 text-slate-900 font-medium' : 'border-slate-400 text-slate-700'}`}>
          + 필터
        </button>
        {conds.map((c, i) => (
          <span key={`${c.field}:${c.value}`}
            className="inline-flex items-center gap-1 px-2 py-1 rounded-full text-xs bg-blue-50 text-blue-700 border border-blue-200">
            {COND_LABEL[c.field]}: {c.value}
            <button onClick={() => setConds(prev => prev.filter((_, j) => j !== i))}
              className="text-blue-400 hover:text-blue-700" title="조건 제거">×</button>
          </span>
        ))}
        {itemFilters.map((f, i) => (
          <span key={encodeFilter(f)}
            className="inline-flex items-center gap-1 px-2 py-1 rounded-full text-xs bg-slate-50 text-slate-800 border border-slate-400">
            {filterLabel(f)}
            <button onClick={() => setItemFilters(prev => prev.filter((_, j) => j !== i))}
              className="text-slate-500 hover:text-slate-800" title="필터 제거">×</button>
          </span>
        ))}
        {(conds.length > 0 || itemFilters.length > 0) && (
          <button onClick={() => { setConds([]); setItemFilters([]) }} className="text-xs text-slate-500 hover:text-slate-700">
            조건 모두 지우기
          </button>
        )}
        <span className="text-xs text-slate-500">{filtered.length}건</span>
        {/* 정렬 기준 선택 — 머리글 클릭과 같은 상태 */}
        <span className="ml-auto flex items-center gap-1.5 flex-wrap">
          {!isDefaultSort && (
            <button onClick={() => setSort(DEFAULT_SORT)} className="text-xs text-slate-500 hover:text-slate-700 mr-1"
              title="기본 순서(품명 오름차순)로 되돌리기">
              정렬 해제
            </button>
          )}
          <label htmlFor="product-sort-key" className="text-xs text-slate-600">정렬 기준</label>
          <select id="product-sort-key" value={sort.key}
            onChange={e => setSort(prev => ({ key: e.target.value as SortKey, dir: prev.dir }))}
            className={fieldBox({ noWidth: true })}>
            {SORT_OPTIONS.map(k => <option key={k} value={k}>{SORT_LABEL[k]}</option>)}
          </select>
          <span className="inline-flex border border-slate-400 rounded-lg overflow-hidden" role="group" aria-label="정렬 방향">
            {(['asc', 'desc'] as const).map(d => (
              <button key={d} onClick={() => setSort(prev => ({ ...prev, dir: d }))} aria-pressed={sort.dir === d}
                className={`px-2.5 py-1.5 text-sm ${sort.dir === d ? 'bg-slate-900 text-white' : 'bg-white text-slate-600 hover:text-slate-900'}`}>
                {d === 'asc' ? '오름차순' : '내림차순'}
              </button>
            ))}
          </span>
        </span>
      </div>

      {/* 항목 필터 만들기 (2026-11-19) — 항목 · 조건 · 값 → 칩. 칩끼리 · 검색 칩과 모두 "그리고" */}
      {builderOpen && (() => {
        const kind = fieldOf(bField).kind
        const nVals = opsOf(bField).find(o => o.op === bOp)?.values ?? 0
        const valCls = `border border-slate-400 rounded-lg px-2.5 py-1.5 text-sm ${kind === 'text' ? 'w-48' : 'w-28 text-right tabular-nums'}`
        const unit = kind === 'rate' ? '%' : ''
        return (
          <div className="mt-2 p-3 bg-white border border-slate-400 rounded-xl flex items-end gap-2.5 flex-wrap"
            onKeyDown={e => { if (e.key === 'Enter') addFilter() }}>
            <div>
              <label className="block text-xs text-slate-600 mb-0.5">항목</label>
              <select value={bField} onChange={e => pickField(e.target.value as FilterFieldKey)}
                className={fieldBox({ noWidth: true })}>
                {FILTER_FIELDS.map(f => <option key={f.key} value={f.key}>{f.label}</option>)}
              </select>
            </div>
            <div>
              <label className="block text-xs text-slate-600 mb-0.5">조건</label>
              <select value={bOp} onChange={e => setBOp(e.target.value as FilterOp)}
                className={fieldBox({ noWidth: true })}>
                {opsOf(bField).map(o => <option key={o.op} value={o.op}>{o.label}</option>)}
              </select>
            </div>
            {nVals > 0 && (
              <div>
                <label className="block text-xs text-slate-600 mb-0.5">값{unit ? ` (${unit})` : ''}</label>
                <span className="inline-flex items-center gap-1.5">
                  {kind === 'choice' ? (
                    <select value={bA} onChange={e => setBA(e.target.value)} className={`${valCls.replace("w-28 text-right tabular-nums", "")} w-40`}>
                      <option value="">고르세요</option>
                      {(CHOICES[bField] ?? []).map(c => <option key={c.value} value={c.value}>{c.label}</option>)}
                    </select>
                  ) : (
                  <input value={bA} onChange={e => setBA(e.target.value)} className={valCls}
                    inputMode={kind === 'text' ? 'text' : 'decimal'} placeholder={nVals === 2 ? '부터' : ''} />
                  )}
                  {nVals === 2 && <>
                    <span className="text-slate-500">~</span>
                    <input value={bB} onChange={e => setBB(e.target.value)} className={valCls} inputMode="decimal" placeholder="까지" />
                  </>}
                </span>
              </div>
            )}
            <button onClick={addFilter} disabled={!isComplete(draftFilter)}
              className={btnCls('primary', 'md')}>조건 추가</button>
            <span className="text-xs text-slate-500 pb-1.5">
              칩은 몇 개든 쌓을 수 있고 모두 만족하는 품목만 보입니다. Enter로도 추가.
              {kind === 'rate' ? ' 마진율은 %로 입력(예: 20).' : ''}
            </span>
          </div>
        )
      })()}

      {/* 금액대 칩 (2026-11-19) — 기준 선택, 여러 개 켜면 그중 하나에 드는 품목. 높은 · 낮은 가격순 = 기준 금액 정렬 */}
      <div className="flex items-center gap-1.5 mt-2 flex-wrap">
        <span className="text-xs text-slate-600">금액대</span>
        <select value={basis} onChange={e => setBasis(e.target.value as PriceBasis)} aria-label="금액대 기준"
          className="border border-slate-400 rounded-lg px-2 py-1 text-xs">
          {PRICE_BASES.map(b => <option key={b.key} value={b.key}>{b.label}</option>)}
        </select>
        <button onClick={() => setBands([])}
          className={chipCls(!(bands.length))}>
          전체
        </button>
        {PRICE_BANDS.map(b => {
          const on = bands.includes(b.key)
          return (
            <button key={b.key} aria-pressed={on}
              onClick={() => setBands(prev => on ? prev.filter(x => x !== b.key) : [...prev, b.key])}
              className={chipCls(on, 'tabular-nums')}>
              {b.label} <span className={on ? 'text-slate-400' : 'text-slate-500'}>{bandCounts[b.key] ?? 0}</span>
            </button>
          )
        })}
        <span className="ml-2 inline-flex border border-slate-400 rounded-lg overflow-hidden" role="group" aria-label="가격순 정렬">
          {([['desc', '높은 가격순'], ['asc', '낮은 가격순']] as const).map(([d, label]) => {
            const on = sort.key === priceSortKey && sort.dir === d
            return (
              <button key={d} onClick={() => setSort({ key: priceSortKey, dir: d })} aria-pressed={on}
                title={`${PRICE_BASES.find(x => x.key === basis)?.label} 기준 정렬 (금액대 기준을 바꾸면 함께 바뀜)`}
                className={`px-2.5 py-1 text-xs ${on ? 'bg-slate-900 text-white' : 'bg-white text-slate-600 hover:text-slate-900'}`}>
                {label}
              </button>
            )
          })}
        </span>
      </div>

      {error && <div className="mt-3 px-4 py-2.5 bg-red-50 text-red-700 text-sm rounded-lg whitespace-pre-line">{error}</div>}
      {notice && <div className="mt-3 px-4 py-2.5 bg-emerald-50 text-emerald-700 text-sm rounded-lg">{notice}</div>}

      {/* 등록·수정 폼 */}
      {editingId && (
        <div className="mt-3 p-3.5 bg-white border border-slate-400 rounded-xl flex items-end gap-2.5 flex-wrap">
          <div>
            <label className="block text-xs text-slate-600 mb-0.5">품번</label>
            <input value={draft.item_code} onChange={e => setDraft(d => ({ ...d, item_code: e.target.value }))}
              className={`${inputCls} w-28`} placeholder="없으면 빈칸" />
          </div>
          <div>
            <label className="block text-xs text-slate-600 mb-0.5">품명 *</label>
            <input value={draft.item_name} onChange={e => setDraft(d => ({ ...d, item_name: e.target.value }))}
              className={`${inputCls} w-64`} />
          </div>
          <div>
            <label className="block text-xs text-slate-600 mb-0.5">매입처</label>
            <PurchaseVendorCell value={draft.purchase_vendor_name} onChange={v => setDraft(d => ({ ...d, purchase_vendor_name: v }))}
              vendors={purchaseVendors} placeholder="발주서 분리 기준"
              inputCls={bad => bad ? fieldBox({ noWidth: true, invalid: true, extra: 'w-40' }) : `${inputCls} w-40`} />
          </div>
          <div>
            <label className="block text-xs text-slate-600 mb-0.5">지점판매가</label>
            <NumInput value={draft.sale_price ? won(draft.sale_price) : ''} onChange={e => setDraft(d => ({ ...d, sale_price: toInt(e.target.value) }))}
              className={`${inputCls} w-28 text-right tabular-nums`} placeholder="0"
              title="한 곳 묶음 배송 — 배송비는 카톤 기준 별도" />
          </div>
          <div>
            <label className="block text-xs text-slate-600 mb-0.5">개별판매가</label>
            <NumInput value={draft.individual_sale_price ? won(draft.individual_sale_price) : ''} onChange={e => setDraft(d => ({ ...d, individual_sale_price: toInt(e.target.value) }))}
              className={`${inputCls} w-28 text-right tabular-nums`} placeholder="미지정"
              title="여러 곳 개별 배송 — 배송비 포함가. 비우면 지점판매가 사용" />
          </div>
          <div>
            <label className="block text-xs text-slate-600 mb-0.5">매입가</label>
            <NumInput decimals={2} value={draft.purchase_price ? fmtPurchasePrice(draft.purchase_price) : ''} onChange={e => setDraft(d => ({ ...d, purchase_price: toPurchasePrice(e.target.value) }))}
              className={`${inputCls} w-28 text-right tabular-nums`} placeholder="0" />
          </div>
          <div>
            <label className="block text-xs text-slate-600 mb-0.5">카톤단위</label>
            <NumInput value={draft.carton_unit || ''} onChange={e => setDraft(d => ({ ...d, carton_unit: toInt(e.target.value) }))}
              className={`${inputCls} w-20 text-right tabular-nums`} placeholder="개/카톤" title="1카톤에 들어가는 수량 — 비우면 배송비 자동 계산 안 함" />
          </div>
          <div>
            <label className="block text-xs text-slate-600 mb-0.5">카톤택배비</label>
            <NumInput value={draft.carton_shipping_fee ? won(draft.carton_shipping_fee) : ''} onChange={e => setDraft(d => ({ ...d, carton_shipping_fee: toInt(e.target.value) }))}
              className={`${inputCls} w-24 text-right tabular-nums`} placeholder="0" title="카톤당 택배비" />
          </div>
          <div>
            <label className="block text-xs text-slate-600 mb-0.5">카톤외택배비</label>
            <NumInput value={draft.loose_shipping_fee ? won(draft.loose_shipping_fee) : ''} onChange={e => setDraft(d => ({ ...d, loose_shipping_fee: toInt(e.target.value) }))}
              className={`${inputCls} w-24 text-right tabular-nums`} placeholder="0"
              title="낱개 1건 택배비 — 지점 배송 나머지 낱개분·개별 배송 파생가 계산에 사용" />
          </div>
          <div>
            <label className="block text-xs text-slate-600 mb-0.5">분류</label>
            <input value={draft.category} onChange={e => setDraft(d => ({ ...d, category: e.target.value }))}
              className={`${inputCls} w-24`} placeholder="타올 등" />
          </div>
          <div>
            <label className="block text-xs text-slate-600 mb-0.5">메모</label>
            <input value={draft.memo} onChange={e => setDraft(d => ({ ...d, memo: e.target.value }))}
              className={`${inputCls} w-40`} />
          </div>
          <label className="flex items-center gap-1.5 text-xs text-slate-700 pb-2 cursor-pointer"
            title="포장지·쇼핑백 등 — 주문 입력에서 같은 매입처 상품의 옵션 추가 칩으로 노출">
            <input type="checkbox" checked={draft.is_addon}
              onChange={e => setDraft(d => ({ ...d, is_addon: e.target.checked }))} />
            부가상품
          </label>
          <label className="flex items-center gap-1.5 text-xs text-slate-700 pb-2 cursor-pointer"
            title="비용 품목 (배송비 · 퀵비 · 설치비 등, 703) — 옵션 칩으로 노출, 선택 시 판매가 0 기본. 발주서 품목 표에는 나오고 배송명단에서는 빠집니다">
            <input type="checkbox" checked={draft.is_shipping}
              onChange={e => setDraft(d => ({ ...d, is_shipping: e.target.checked }))} />
            비용 품목
          </label>
          {/* 주문 방법 (1000, 2026-12-02) — 발주서 / 온라인 구매 / 발주서 없이 주문 / 발주 없음 */}
          <div>
            <label className="block text-xs text-slate-600 mb-0.5"
              title="주문 상세 발주 칸에서 이 품목이 어떻게 끝나는지: 발주서 = 매입처에 발주서 발송, 온라인 · 발주서 없이 = 구매 요청 발주서를 자사 메일로 발송, 발주 없음 = 자동. '매입처 기본값' = 매입처 관리의 주문 방법을 따름">주문 방법</label>
            <select value={draft.order_method} onChange={e => setDraft(d => ({ ...d, order_method: e.target.value as OrderMethod | '' }))}
              className={`${inputCls} w-60`}>
              <option value="">매입처 기본값{vinfo.info?.default_method ? ` (${ORDER_METHOD_LABEL[vinfo.info.default_method]})` : ''}</option>
              {ORDER_METHODS.map(m => <option key={m} value={m}>{ORDER_METHOD_LABEL[m]}</option>)}
            </select>
          </div>
          <VendorInfoPanel info={vinfo.info} draft={vinfo.draft} setDraft={vinfo.setDraft}
            loading={vinfo.loading} inputCls={inputCls} />
          <button onClick={save} className={btnCls('primary', 'md')}>
            {editingId === 'new' ? '등록' : '저장'}
          </button>
          <button onClick={() => { setEditingId(null); setDraft(emptyDraft) }}
            className={btnCls('secondary', 'md')}>취소</button>
        </div>
      )}

      {showUnreg ? (
        <div className="bg-white border border-slate-300 rounded-xl mt-3 overflow-x-auto">
          <div className="px-3 py-2 text-xs text-slate-600 border-b border-slate-200">
            미등록 품목 — 주문(직접 입력) · 상담에 품번 연결 없이 쓰인 품명을 품명 + 매입처로 묶었습니다. 등록해도 이미 저장된 주문 · 상담은 바뀌지 않고, 같은 품명 + 매입처가 품목에 생기면 이 목록에서 빠집니다.
          </div>
          <table className="w-full text-sm min-w-[760px]">
            <thead>
              <tr className="bg-slate-50 text-slate-600 text-xs border-b border-slate-300">
                <th className="py-2 px-3 font-medium text-left">품명 (직접 입력)</th>
                <th className="py-2 px-3 font-medium text-left">매입처</th>
                <th className="py-2 px-3 font-medium text-left">최근 판매가</th>
                <th className="py-2 px-3 font-medium text-left">최근 매입가</th>
                <th className="py-2 px-3 font-medium text-left">쓰인 곳</th>
                <th className="py-2 px-3 font-medium text-left">최근 사용</th>
                <th className="py-2 px-3" />
              </tr>
            </thead>
            <tbody>
              {(unreg ?? []).map(u => {
                const k = `${u.item_name}|${u.purchase_vendor_name}`
                return (
                  <tr key={k} className="border-b border-slate-200 align-middle">
                    <td className="py-2 px-3 font-medium">
                      {u.item_name}
                      {unregOpen === k && (
                        <div className="mt-1 flex flex-wrap gap-x-3 gap-y-0.5 text-xs font-normal">
                          {u.uses.map(x => (
                            <a key={`${x.kind}:${x.id}`} href={x.kind === 'order' ? `/orders/${x.id}` : `/orders/consultations/${x.id}`}
                              className="text-blue-700 hover:underline">{x.label}</a>
                          ))}
                        </div>
                      )}
                    </td>
                    <td className="py-2 px-3 whitespace-nowrap">{u.purchase_vendor_name || '-'}</td>
                    <td className="py-2 px-3 text-right tabular-nums">{u.last_sale ? won(u.last_sale) : '-'}</td>
                    <td className="py-2 px-3 text-right tabular-nums">{u.last_purchase ? fmtPurchasePrice(u.last_purchase) : '-'}</td>
                    <td className="py-2 px-3 whitespace-nowrap text-xs">
                      {[u.orders ? `주문 ${u.orders}` : '', u.consults ? `상담 ${u.consults}` : ''].filter(Boolean).join(' · ')}
                    </td>
                    <td className="py-2 px-3 whitespace-nowrap text-xs tabular-nums">{u.last_date}</td>
                    <td className="py-2 px-3 text-right whitespace-nowrap">
                      {canEdit && (
                        <button onClick={() => setRegisterSeed({ item_name: u.item_name, purchase_vendor_name: u.purchase_vendor_name,
                            sale_price: u.last_sale, purchase_price: u.last_purchase })}
                          className={btnCls('primary', 'sm', 'mr-1.5')}>등록</button>
                      )}
                      <button onClick={() => setUnregOpen(o => o === k ? null : k)}
                        className={btnCls('secondary', 'sm')}>
                        {unregOpen === k ? '접기' : '쓰인 곳 보기'}
                      </button>
                    </td>
                  </tr>
                )
              })}
              {unreg && !unreg.length && (
                <tr><td colSpan={7} className="text-center py-12 text-slate-500 text-sm">미등록 품목이 없습니다.</td></tr>
              )}
              {!unreg && (
                <tr><td colSpan={7} className="text-center py-12 text-slate-500 text-sm">불러오는 중...</td></tr>
              )}
            </tbody>
          </table>
        </div>
      ) : (
      <div className="bg-white border border-slate-300 rounded-xl mt-3 overflow-x-auto">
        {loading || !ready ? <div className="text-center py-16 text-slate-500">로딩 중...</div> : (
          <>
          <ProductTable rows={visibleRows} total={sorted.length} sort={sort} phones={vendorPhones} canEdit={canEdit}
            onSort={onSort} onVendor={onVendor} onEdit={onEdit} onAct={onAct} />
          {/* 나눠 그리기: 처음 ROW_PAGE행, 끝에 닿으면 이어서 — 정렬 · 필터 · 다운로드 결과는 전체 기준 그대로 */}
          {visibleRows.length < sorted.length && (
            <div ref={moreRef} className="flex items-center justify-center gap-3 py-3 text-xs text-slate-500 border-t border-slate-200">
              <span>{visibleRows.length.toLocaleString('ko-KR')} / {sorted.length.toLocaleString('ko-KR')}행 표시 — 아래로 내리면 이어서 나옵니다</span>
              <button onClick={() => setLimit(l => l + ROW_PAGE)} className="underline">더 보기</button>
              <button onClick={() => setLimit(sorted.length)} className="underline">전체 보기</button>
            </div>
          )}
          </>
        )}
      </div>
      )}
      {canEdit && !showUnreg && <p className="text-xs text-slate-500 mt-2">
        회사 원가표 엑셀을 그대로 업로드하면 됩니다 (원가표 시트의 품번 · 상품명(원가표 등록용) · 옵션명 · 매입처 ·
        지점배송매입가 · 지점/개별배송판매가 · 목차 · 카톤단위 · 택배비(카톤단위/카톤외)를 인식, 카탈로그 제작용 컬럼은 무시).
        품번 기준으로 갱신되며, 주문 입력에서 지점=지점판매가+카톤 공식 배송비 / 개별=개별판매가(배송비 포함)가 자동 적용됩니다.
      </p>}

      {/* 미등록 품목 등록 — 상담 · 주문과 같은 창(product-register-dialog). 비슷한 품목 '연결'은 여기서는 등록하지 않고 닫기만 */}
      {registerSeed && (
        <ProductRegisterDialog seed={registerSeed} products={products}
          onClose={() => setRegisterSeed(null)}
          onDone={(prod, created) => {
            setRegisterSeed(null)
            if (created) { setNotice(`품목을 등록했습니다: ${[prod.item_code, prod.item_name].filter(Boolean).join(' ')}`); load() }
            else setNotice(`이미 있는 품목입니다: ${[prod.item_code, prod.item_name].filter(Boolean).join(' ')} — 새로 등록하지 않았습니다.`)
          }} />
      )}

      {/* 업로드 확인 팝업 — 검사 결과(반영 없음)를 보여주고 확인 후 실제 업로드 */}
      {pending && (
        <div className="fixed inset-0 bg-slate-900/40 z-50 flex items-center justify-center p-4"
          onClick={() => setPending(null)}>
          <div className="bg-white rounded-xl shadow-xl border border-slate-300 p-5 w-full max-w-md"
            onClick={e => e.stopPropagation()}>
            <div className="text-sm font-bold text-slate-900">업로드 하시겠습니까?</div>
            <div className="mt-2 text-sm text-slate-800 break-all">{pending.file.name}</div>
            <div className="mt-3 p-3 bg-slate-50 rounded-lg text-sm text-slate-800 space-y-1">
              <div>인식 <b className="tabular-nums">{pending.stats.parsed ?? 0}</b>건
                {pending.stats.skipped ? <span className="text-slate-500"> (건너뜀 {pending.stats.skipped}건)</span> : null}
              </div>
              <div>
                신규 <b className="tabular-nums">{pending.stats.created ?? 0}</b>건 ·
                갱신 <b className="tabular-nums">{pending.stats.updated ?? 0}</b>건 ·
                변경 없음 <b className="tabular-nums">{pending.stats.unchanged ?? 0}</b>건
              </div>
              {(pending.stats.status_marked ?? 0) > 0 && <div>상태 표기(품절·단종 등) {pending.stats.status_marked}건</div>}
              {(pending.stats.vendor_updated ?? 0) > 0 && <div>매입처 연락 정보 갱신 예정 {pending.stats.vendor_updated}곳</div>}
            </div>
            {(pending.stats.created ?? 0) > (pending.stats.updated ?? 0) + (pending.stats.unchanged ?? 0) && (
              <div className="mt-2 text-xs text-amber-600">
                신규가 기존 갱신보다 많습니다 — 다른 양식이나 옛 파일일 수 있으니 파일을 한 번 더 확인하세요.
              </div>
            )}
            <div className="mt-4 flex justify-end gap-2">
              <button onClick={() => setPending(null)}
                className={btnCls('secondary', 'md')}>취소</button>
              <button onClick={() => upload(pending.file)}
                className={btnCls('primary', 'md')}>업로드</button>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}
