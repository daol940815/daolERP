import { loadUnsentRevisions } from './po-revise'
import { notStockDoc } from '@/lib/stock-doc-no'
import { loadNewBranchOrderIds } from '@/lib/new-branch'
import { loadOrderProjects, type OrderProjectTag } from '@/lib/projects-server'
import type { SupabaseClient } from '@supabase/supabase-js'
import type { CurrentUser } from './user-role'
import { fetchAllRows } from './fetch-all-rows'
import type { PayState } from './pay-state'
import { loadPayFacts, loadPayStateMap, payStatesFrom } from './pay-state-server'
import { loadReplyMap, REPLY_START, type OrderMeta, type ReplyInfo } from './order-reply'
import { lineStage, needsAction, resolveMethod, type MethodItem } from './order-method'
import { loadMethodContext, METHOD_ITEM_COLS } from './order-method-server'
import { stageTimer, type StageMark } from './stage-timer'
import { decodeCond, parseFreeText, parseMine, type MineFilter, type SearchCond, type SearchField } from './order-search-fields'

// 주문 현황 목록·엑셀 내보내기 공용 필터 로직.
// 목록 API와 엑셀이 반드시 같은 결과 집합을 보도록 한 곳에 둔다.
//
// 검색 조건(lib/order-search-fields.ts)은 전부 만족(AND).
//  - 항목별 검색 c=<항목>:<값> — 화면의 항목 선택 칸 · 조건 칩 (2026-11-09). 값의 띄어쓰기 유지
//  - q(전체 항목 입력, 옛 주소 호환): "김승현 하나은행 요아럽" → 각 단어가 어느 항목이든 걸리는 주문,
//    "업체-하나은행 품목-요아럽" → 항목 지정 (- 또는 : 구분)

export interface OrderListRow {
  id: string
  order_no: string | null
  order_date: string
  bank_name: string | null
  branch_name: string | null
  manager_name: string | null
  phone?: string | null             // 담당자 핸드폰 (목록 표시 · 검색, 2026-11-09)
  contact?: string | null           // 담당자 연락처(유선)
  staff_name: string | null
  total_amount: number | null
  outstanding_amount: number | null
  collect_status: string | null
  pay?: PayState                   // 결제 상태 한 칸 표기 (lib/pay-state.ts, 2026-11-13)
  source: string | null
  memo?: string | null
  created_at: string
  canceled_at?: string | null      // 511 — 취소 주문 (집계 제외·배지)
  canceled_by?: string | null      // 511 — 취소한 직원 id
  cancel_reason?: string | null    // 511 — 취소 사유 (목록 배지를 누르면 보임, 2026-11-10)
  last_edited_at?: string | null   // 511 — 당일 수정됨 표시
  counselor_employee_id?: string | null    // 500 — 상담자 (내 상담건)
  created_by_employee_id?: string | null   // 500 — 입력자 (내 처리건)
  consultation_id?: string | null          // 상담일지에서 전환된 주문 (내 상담건)
  contact_id?: string | null               // 거래처 담당자 인물 (고객코드 표시 · 2026-11-13)
}

const ITEM_COLUMNS: Partial<Record<SearchField, string[]>> = {
  item_name: ['item_name'],
  item_code: ['item_code'],
  channel: ['channel'],
  purchase: ['purchase_vendor_name'],
}

type SearchToken = SearchCond

export interface OrderListFilter {
  q?: string | null          // 전체 항목 자유 입력 (옛 주소 호환)
  conds?: SearchCond[]       // 항목별 조건 (c 파라미터)
  from?: string | null
  to?: string | null
  collect?: string | null    // all|unpaid|partial_pay|match_wait|partial_match|done|outstanding(완료 전 전부)|canceled(취소만) — 옛 값 collected · in_progress 호환
  source?: string | null     // all|direct|upload
  po?: string | null         // all|none|partial|full (direct 주문 전용)
  prepayOnly?: boolean
  vipOnly?: boolean          // 품명 'VIP' 품목이 있는 주문 (2026-11-09)
  invoiceOnly?: boolean
  newBranchOnly?: boolean    // 신규 지점의 첫 주문만 (2026-12-03, lib/new-branch.ts)
  project?: 'exclude' | 'only' | 'all'   // 프로젝트 주문(1600 2단계) — 주문 현황 기본 = 빼기, 칩 = 그것만. 비우면 전부
  mine?: MineFilter          // all|journal(내 상담일지 건)|counselor(내 상담자 건)|handled(내 주문처리 건)
  reply?: string | null      // all|wait|my_wait|my_req_wait|to_me|unable — 완료 회신 (515)
  showAllCanceled?: boolean  // 기본 목록에서 숨긴 다른 직원의 취소 주문까지 보기 (canceled=all, 2026-12-31)
}

export function filterFromSearchParams(sp: URLSearchParams): OrderListFilter {
  return {
    q: (sp.get('q') ?? '').trim(),
    conds: sp.getAll('c').map(decodeCond).filter((c): c is SearchCond => !!c),
    from: sp.get('from'),
    to: sp.get('to'),
    collect: sp.get('collect') ?? 'all',
    source: sp.get('source') ?? 'all',
    po: sp.get('po') ?? 'all',
    prepayOnly: sp.get('prepay') === '1',
    vipOnly: sp.get('vip') === '1',
    invoiceOnly: sp.get('invoice') === '1',
    newBranchOnly: sp.get('new_branch') === '1',
    project: sp.get('project') === 'only' ? 'only' : sp.get('project') === 'all' ? 'all' : 'exclude',
    mine: parseMine(sp.get('mine')),
    reply: sp.get('reply') ?? 'all',
    showAllCanceled: sp.get('canceled') === 'all',
  }
}

// ── 발주 상태 (3단계) ──────────────────────────────────
// direct 주문만 대상 — 업로드 주문은 기존 ERP에서 이미 발주 처리된 건.
// 유효(active) 발주서에 연결된 품목 수 vs 취소 제외 품목 수로 판정한다.
export type PoStatus = 'none' | 'partial' | 'unsent' | 'full'   // unsent = 발주서는 다 만들었지만 아직 안 보냄 (2026-12-03)

const chunk = <T,>(arr: T[], n: number): T[][] => {
  const out: T[][] = []
  for (let i = 0; i < arr.length; i += n) out.push(arr.slice(i, i + n))
  return out
}

export async function loadPoStatusMap(
  admin: SupabaseClient,
  orderIds: string[],
  timer?: { run<T>(name: string, fn: () => Promise<T> | PromiseLike<T>): Promise<T> },   // 안쪽 조회별 시간 (주문내역 속도 점검용, 없어도 됨)
): Promise<Map<string, PoStatus>> {
  const map = new Map<string, PoStatus>()
  if (!orderIds.length) return map
  const chunks = chunk(orderIds, 150)
  const timed = <T,>(name: string, fn: () => Promise<T>): Promise<T> => timer ? timer.run(name, fn) : fn()

  // 발주서 쪽(발주서 → 수정본 발송 전 · 발주서 줄)과 주문 품목 쪽(품목 → 주문 방법)은 서로 무관 — 함께 읽는다 (2026-12-29 속도 개선 1단계)
  // 유효 발주서 (507 마이그레이션 미적용이면 전부 미발주로 표시 — null)
  const poBranch = (async (): Promise<Map<string, boolean> | null> => {
    const poIds: string[] = []
    const poSent = new Set<string>()             // 보낸 발주서 (메일 발송 · 수동 발송 기록) — '발송까지 해야 완료' (2026-12-03)
    const poResults = await timed('po_list', () => Promise.all(chunks.map(ch =>
      admin.from('erp_purchase_orders').select('id, order_id, sent_at').eq('status', 'active').in('order_id', ch),
    )))
    for (const r of poResults) {
      if (r.error) return null
      for (const p of r.data ?? []) { poIds.push(p.id as string); if (p.sent_at) poSent.add(p.id as string) }
    }
    const [unsent, linkRows] = await Promise.all([
      // 수정 반영 뒤 아직 안 보낸 발주서는 '발송 전' (2026-12-10 — lib/po-revise.ts loadUnsentRevisions)
      poSent.size ? timed('po_unsent', () => loadUnsentRevisions(admin, Array.from(poSent))) : Promise.resolve(new Set<string>()),
      // 발주서에 연결된 주문 품목 id (주문 수정으로 연결이 끊긴 행은 제외 → 미발주로 복귀)
      timed('po_links', () => Promise.all(chunk(poIds, 150).map(async ch => {
        const r = await fetchAllRows<{ po_id: string; order_item_id: string }>((pf, pt) =>
          admin.from('erp_purchase_order_items').select('po_id, order_item_id')
            .in('po_id', ch).not('order_item_id', 'is', null).range(pf, pt),
        )
        return 'error' in r ? [] : r.data
      }))),
    ])
    for (const id of Array.from(unsent)) poSent.delete(id)
    const linked = new Map<string, boolean>()   // 주문 품목 id → 담긴 발주서가 발송됐는지
    for (const row of linkRows.flat()) linked.set(row.order_item_id, (linked.get(row.order_item_id) ?? false) || poSent.has(row.po_id))
    return linked
  })()

  // 주문별 '할 일이 있는 품목' 수 대비 끝난 품목 수 (1000 주문 방법, 2026-12-02 — lib/order-method.ts)
  //  - 발주서 · 온라인 구매 · 발주서 없이 주문: 발주서에 담고 **발송**까지 해야 끝(2026-12-03) — 이전 '완료' 체크(bought_at) 줄은 끝
  //  - 발주 없음(VIP · 선결제 · 재고 출고 · 사무실 재고 · 조정 줄 · 경비성) · 비용 품목: 판정에서 빠짐
  type Row = MethodItem & { id: string; order_id: string; is_canceled: boolean; bought_at?: string | null }
  const itemBranch = (async () => {
    const rows: Row[] = []
    await timed('po_items', () => Promise.all(chunks.map(async ch => {
      for (const cols of METHOD_ITEM_COLS) {
        const r = await fetchAllRows<Row>((pf, pt) =>
          admin.from('erp_order_items').select(cols).in('order_id', ch).range(pf, pt) as unknown as PromiseLike<{ data: Row[] | null; error: { message: string } | null }>,
        )
        if ('error' in r) continue   // 1000 · 1400 미적용이면 그 열 없이 다시
        rows.push(...r.data)
        return
      }
    })))
    const ctx = await timed('po_ctx', () => loadMethodContext(admin, rows.filter(it => !it.is_canceled)))
    return { rows, ctx }
  })()
  const [linked, { rows, ctx }] = await Promise.all([poBranch, itemBranch])
  if (!linked) { for (const id of orderIds) map.set(id, 'none'); return map }

  const counts = new Map<string, { total: number; done: number; unsent: number }>()
  const nothingToOrder = new Set<string>()   // 할 일이 없는 줄만 있는 주문 — 발주할 품목이 하나도 없으면 발주 완료로 본다
  for (const it of rows) {
    if (it.is_canceled) continue
    const { method } = resolveMethod(it, ctx)
    if (!needsAction(method)) { nothingToOrder.add(it.order_id); continue }
    let c = counts.get(it.order_id)
    if (!c) { c = { total: 0, done: 0, unsent: 0 }; counts.set(it.order_id, c) }
    c.total += 1
    const stage = lineStage(method, { inPo: linked.has(it.id), poSent: linked.get(it.id) === true, boughtAt: it.bought_at })
    if (stage === 'done') c.done += 1
    else if (stage === 'unsent') c.unsent += 1
  }

  for (const id of orderIds) {
    const c = counts.get(id)
    if (!c && nothingToOrder.has(id)) { map.set(id, 'full'); continue }
    // 발주완료 = 모두 발송까지 끝 / 발송 전 = 모두 발주서에 담겼지만 안 보낸 것이 있음 / 부분발주 = 발주서 없는 품목이 남음 (2026-12-03)
    if (!c) { map.set(id, 'none'); continue }
    if (c.done >= c.total) map.set(id, 'full')
    else if (c.done + c.unsent >= c.total) map.set(id, 'unsent')
    else map.set(id, c.done + c.unsent === 0 ? 'none' : 'partial')
  }
  return map
}

// ── 표준 미수 (회계 트랙 단일 정의) ──────────────────────
// erp_orders.outstanding_amount는 원본값이라 수금 매칭(erp_payment_matches)을 반영하지 않는다.
// 매칭 차감은 DB 뷰 v_erp_order_receivable(406·416, = lib/receivable.ts)에서만 이뤄지므로
// 주문 화면의 미수·수금 상태는 반드시 이 뷰 값으로 표시한다. (2026-11-04)
// billable = 청구 금액(받을 돈) = 순매출 + 유효 선결제, prepay = 그중 선결제 (1308, 2026-11-19). 1308 미적용이면 billable = net_sales, prepay = 0
export interface ReceivableInfo { outstanding: number; net_sales: number; billable: number; prepay: number }

export async function loadReceivableMap(
  admin: SupabaseClient,
  orderIds: string[],
): Promise<Map<string, ReceivableInfo> | null> {
  const map = new Map<string, ReceivableInfo>()
  if (!orderIds.length) return map
  const read = (cols: string) => Promise.all(chunk(orderIds, 150).map(ch =>
    admin.from('v_erp_order_receivable').select(cols).in('order_id', ch),
  ))
  let results = await read('order_id, outstanding, net_sales, billable, prepay_amount')
  if (results.some(r => r.error)) results = await read('order_id, outstanding, net_sales')   // 1308 미적용
  for (const r of results) {
    if (r.error) return null   // 뷰 미적용 등 — 호출 측이 원본값으로 폴백
    for (const v of (r.data ?? []) as unknown as Record<string, unknown>[]) {
      const net = Number(v.net_sales ?? 0)
      map.set(v.order_id as string, { outstanding: Number(v.outstanding ?? 0), net_sales: net, billable: v.billable != null ? Number(v.billable) : net, prepay: Number(v.prepay_amount ?? 0) })
    }
  }
  return map
}

// 수금 상태도 데이터에서 판정: 미수 0 = 수금완료 / 일부 수금 = 수금진행중 / 그 외 미수금
export function collectStatusFrom(rawStatus: string | null, r: ReceivableInfo): string {
  if (rawStatus === 'collected' || r.outstanding <= 0) return 'collected'
  if (r.outstanding < (r.billable ?? r.net_sales)) return 'in_progress'
  return 'outstanding'
}

// 발주 · 회신 상태를 결제 상태와 함께 읽는 한도(주문 수). 넘으면 전처럼 차례로 — 동시에 나가는 요청 수가 지금의 최대치를 넘지 않게 (2026-12-29)
const PARALLEL_MAX = 1000
// 결제 상태 조회를 미수 조회와 함께 시작하는 한도 — 결제 조회가 주문 150건마다 3개씩 나가므로 조금 더 낮게 (2단계)
const PAY_EARLY_MAX = 700

// 필터를 적용한 주문 집합 (정렬: 주문일·입력시각 내림차순)
export async function loadFilteredOrders(
  admin: SupabaseClient,
  me: CurrentUser,
  f: OrderListFilter,
): Promise<{ filtered: OrderListRow[]; prepayIds: Set<string>; vipIds: Set<string>; invoiceIds: Set<string>; newBranchIds: Set<string>; projectMap: Map<string, OrderProjectTag>; projectCount: number; poStatus: Map<string, PoStatus>; replyMap: Map<string, ReplyInfo>; replyCounts: ReplyCounts; mineCounts: MineCounts; canceledCount: number; canceledOthers: CanceledOthers | null; timings: StageMark[] } | { error: string }> {
  // 1) 기간 필터로 주문 로드 (나머지 필터는 메모리) — 511 미적용이면 기존 컬럼으로 폴백
  const baseCols = 'id, order_no, order_date, bank_name, branch_name, manager_name, phone, contact, staff_name, total_amount, outstanding_amount, collect_status, source, memo, created_at, counselor_employee_id, created_by_employee_id, consultation_id, contact_id'
  const loadBase = (cols: string) => fetchAllRows<OrderListRow>((pf, pt) => {
    // 선매입 문서(S…)는 주문내역에 나오지 않는다 — 재고 관리 › 선매입 재고 (2026-12-07)
    let query = notStockDoc(admin.from('erp_orders').select(cols))
    if (f.from) query = query.gte('order_date', f.from)
    if (f.to) query = query.lte('order_date', f.to)
    return query.order('order_date', { ascending: false }).range(pf, pt) as unknown as PromiseLike<{ data: OrderListRow[] | null; error: { message: string } | null }>
  })
  // 조회 순서 묶기 (2026-12-29 속도 개선 1단계): 서로 기다릴 필요가 없는 조회는 동시에 보낸다. 필터를 적용하는 순서 · 숫자 기준은 그대로.
  //  1) · 2) · 3)은 서로 무관 → 함께. 구간별 시간은 timer 에 남겨 목록 API가 Server-Timing 헤더로 내보낸다
  const timer = stageTimer()
  const baseP = timer.run('base', async () => {
    const full = await loadBase(`${baseCols}, canceled_at, canceled_by, cancel_reason, last_edited_at`)
    return 'error' in full ? loadBase(baseCols) : full
  })

  // 2) 통합 검색 — 조건별 품목 매칭 주문 id 집합 (필드 지정 시 해당 컬럼만)
  const tokens: SearchToken[] = [...(f.q ? parseFreeText(f.q) : []), ...(f.conds ?? [])]
    .map(c => ({ field: c.field, value: c.value.toLowerCase() }))
  const tokenP: Promise<(Set<string> | null)[]> = !tokens.length ? Promise.resolve([]) : timer.run('search', () => Promise.all(tokens.map(async tk => {
    const cols = tk.field === null
      ? ['item_name', 'item_code', 'channel']
      : (ITEM_COLUMNS[tk.field as SearchField] ?? [])
    if (!cols.length) return null   // 주문 필드 전용 조건
    const results = await Promise.all(cols.map(col =>
      fetchAllRows<{ order_id: string }>((pf, pt) =>
        admin.from('erp_order_items').select('order_id').ilike(col, `%${tk.value}%`).range(pf, pt),
      ),
    ))
    const ids = new Set<string>()
    for (const r of results) {
      if (!('error' in r)) for (const row of r.data) ids.add(row.order_id)
    }
    return ids
  })))

  // 합치기로 표기가 바뀐 주문(124)은 옛 표기로도 찾는다 — 검색어가 있을 때만 읽는다 (lib/vendor-merge-relabel.ts)
  type OldLabel = { bank: string | null; branch: string | null }
  const oldLabelsP: Promise<Map<string, OldLabel>> = tokens.length
    ? timer.run('labels', async () => (await import('./vendor-merge-relabel')).loadOldLabels(admin, 'order')).catch(() => new Map<string, OldLabel>())
    : Promise.resolve(new Map<string, OldLabel>())

  // 상태 칩을 하나라도 켰는지 ('취소만'은 따로) — 켜면 취소 주문을 모두 뺀다 (2026-12-23)
  const statusChipOn = f.collect === 'canceled' ? false
    : (!!f.collect && f.collect !== 'all') || (!!f.po && f.po !== 'all') || (!!f.reply && f.reply !== 'all')
      || !!f.prepayOnly || !!f.vipOnly || !!f.invoiceOnly || !!f.newBranchOnly || f.project === 'only'
      || (!!f.mine && f.mine !== 'all')
  // 기본 목록 = 검색도 칩도 없는 목록. 여기서만 취소 주문을 관련자에게만 보인다 (2026-12-31 사용자 결정)
  const isDefaultList = !tokens.length && !statusChipOn && f.collect !== 'canceled'

  // 3) 선결제·계산서 주문 집합 (배지·필터 공용)
  // 내 상담건 원천: 내가 쓴 상담일지 · 상담자 이름이 나인 품목(상담자 칸이 비어 있는 옛 주문용)
  const empId = me.employeeId
  const badgesP = timer.run('badges', () => Promise.all([
    fetchAllRows<{ order_id: string }>((pf, pt) =>
      admin.from('erp_order_items').select('order_id').eq('is_prepayment', true).range(pf, pt),
    ),
    fetchAllRows<{ order_id: string }>((pf, pt) =>
      admin.from('erp_order_items').select('order_id').eq('is_vip', true).range(pf, pt),
    ),
    fetchAllRows<{ order_id: string }>((pf, pt) =>
      admin.from('erp_order_invoices').select('order_id').range(pf, pt),
    ),
    empId
      ? fetchAllRows<{ id: string }>((pf, pt) =>
          admin.from('erp_consultations').select('id').eq('employee_id', empId).range(pf, pt),
        )
      : Promise.resolve({ data: [] as { id: string }[] }),
    me.employeeName
      ? fetchAllRows<{ order_id: string }>((pf, pt) =>
          admin.from('erp_order_items').select('order_id').eq('channel', me.employeeName as string).range(pf, pt),
        )
      : Promise.resolve({ data: [] as { order_id: string }[] }),
    // 내가 주문 진행을 요청한 상담일지 — 기본 목록의 취소 주문 관련자 판정에만 쓴다 (705 미적용이면 오류 → 빈 목록)
    empId && isDefaultList
      ? fetchAllRows<{ id: string }>((pf, pt) =>
          admin.from('erp_consultations').select('id').eq('order_requested_by', empId).range(pf, pt),
        )
      : Promise.resolve({ data: [] as { id: string }[] }),
    loadNewBranchOrderIds(admin),   // 신규 지점 첫 주문 (2026-12-03)
    loadOrderProjects(admin).catch(() => new Map<string, OrderProjectTag>()),   // 프로젝트 주문 (1600 2단계)
  ]))
  const [base, tokenItemIds, oldLabels, [prepayResult, vipResult, invoiceResult, myConsultResult, myChannelResult, myRequestResult, newBranchIds, projectMap]] =
    await Promise.all([baseP, tokenP, oldLabelsP, badgesP])
  if ('error' in base) return { error: base.error }
  const prepayIds = new Set('error' in prepayResult ? [] : prepayResult.data.map(r => r.order_id))
  const vipIds = new Set('error' in vipResult ? [] : vipResult.data.map(r => r.order_id))
  const invoiceIds = new Set('error' in invoiceResult ? [] : invoiceResult.data.map(r => r.order_id))
  const myConsultIds = new Set('error' in myConsultResult ? [] : myConsultResult.data.map(r => r.id))
  const myChannelOrderIds = new Set('error' in myChannelResult ? [] : myChannelResult.data.map(r => r.order_id))

  const myRequestIds = new Set('error' in myRequestResult ? [] : myRequestResult.data.map(r => r.id))

  // 내 상담일지 · 상담자 · 주문처리 건 판정 (계정 id 우선, 옛 주문은 이름으로). 직원 연결이 없는 계정은 해당 없음
  const isMyJournal = (o: OrderListRow): boolean =>
    !!empId && !!o.consultation_id && myConsultIds.has(o.consultation_id)
  const isMyCounselor = (o: OrderListRow): boolean => {
    if (!empId) return false
    if (o.counselor_employee_id) return o.counselor_employee_id === empId
    return myChannelOrderIds.has(o.id)   // 상담자 칸이 빈 옛 주문: 품목 상담자 이름
  }
  const isMyHandled = (o: OrderListRow): boolean => {
    if (!empId) return false
    if (o.created_by_employee_id) return o.created_by_employee_id === empId
    return !!me.employeeName && o.staff_name === me.employeeName
  }

  // 조건 1개가 주문에 걸리는지: 주문 필드 매칭 또는 품목 매칭
  const tokenMatches = (o: OrderListRow, tk: SearchToken, itemIds: Set<string> | null): boolean => {
    const has = (v: string | null) => (v ?? '').toLowerCase().includes(tk.value)
    const old = oldLabels.get(o.id) ?? null   // 합치기 전 표기 (124)
    const orderMatch = (() => {
      switch (tk.field) {
        case null: return [o.order_no, o.bank_name, o.branch_name, o.manager_name, o.phone ?? null, o.contact ?? null, o.staff_name, old?.bank ?? null, old?.branch ?? null].some(has)
        case 'bank': return has(o.bank_name) || has(old?.bank ?? null)
        case 'branch': return has(o.branch_name) || has(old?.branch ?? null)
        case 'customer': return has([o.bank_name, o.branch_name].filter(Boolean).join(' ')) || (!!old && has([old.bank, old.branch].filter(Boolean).join(' ')))
        case 'manager': return has(o.manager_name) || has(o.phone ?? null) || has(o.contact ?? null)
        case 'staff': return has(o.staff_name)
        case 'order_no': return has(o.order_no)
        default: return false   // 품목 전용 필드
      }
    })()
    return orderMatch || (itemIds?.has(o.id) ?? false)
  }

  let filtered = base.data.filter(o => {
    if (tokens.length && !tokens.every((tk, i) => tokenMatches(o, tk, tokenItemIds[i]))) return false
    if (f.source && f.source !== 'all' && (o.source ?? 'upload') !== f.source) return false
    if (f.prepayOnly && !prepayIds.has(o.id)) return false
    if (f.vipOnly && !vipIds.has(o.id)) return false
    if (f.invoiceOnly && !invoiceIds.has(o.id)) return false
    if (f.newBranchOnly && !newBranchIds.has(o.id)) return false
    return true
  })
  // 취소 주문 (2026-12-23 사용자 결정): '취소만' 칩 말고는 상태 칩 · 칩 숫자에서 뺀다.
  //  칩을 하나도 켜지 않은 '전체' 목록에만 줄 그은 채 남긴다 — 건수 요약은 취소 별도.
  //  '취소만' 칩 숫자는 수금 필터 적용 전 기준, 다른 칩(선결제만 등)과 함께 켜면 그 안의 취소 주문
  const canceledCount = filtered.filter(o => o.canceled_at).length
  if (statusChipOn) filtered = filtered.filter(o => !o.canceled_at)
  // 프로젝트 주문 칩 숫자는 프로젝트 필터 적용 전 기준 (취소 제외)
  const projectCount = filtered.filter(o => projectMap.has(o.id) && !o.canceled_at).length
  // 2026-12-10 사용자 확인: 고객 매출 프로젝트(성격 '고객 의뢰' — 명절 · 바자회 · 특판)의 주문은 실제 고객 매출이라 기본 목록에 남긴다.
  //  기본 목록에서 빼는 것은 내부 행사 · 홍보 · 판촉 프로젝트 주문만. '프로젝트 주문' 칩은 성격과 관계없이 프로젝트 주문 전부.
  if (f.project === 'only') filtered = filtered.filter(o => projectMap.has(o.id))
  else if (f.project === 'exclude') filtered = filtered.filter(o => { const t = projectMap.get(o.id); return !t || t.kind === 'client' })

  // 취소 주문은 관련자에게만 (2026-12-31 사용자 결정 — 실무 건의): 기본 목록에서 다른 직원의 취소 주문을 숨기고 건수만 알린다.
  //  관련자 = 상담일지 작성자 · 주문 진행 요청자 · 상담자 · 입력자 · 취소한 사람. 보기 편의일 뿐 권한 차단이 아니다 —
  //  검색 · '취소만' 칩 · '모두 보기'(canceled=all)에서는 전부 보인다. 마스터 계정도 같은 기준
  let canceledOthers: CanceledOthers | null = null
  if (isDefaultList) {
    const isOthers = (o: OrderListRow): boolean => !!o.canceled_at && !(
      isMyJournal(o) || isMyCounselor(o) || isMyHandled(o)
      || (!!empId && o.canceled_by === empId)
      || (!!o.consultation_id && myRequestIds.has(o.consultation_id)))
    const count = filtered.filter(isOthers).length
    canceledOthers = { count, hidden: count > 0 && !f.showAllCanceled }
    if (canceledOthers.hidden) filtered = filtered.filter(o => !isOthers(o))
  }

  // 3-0) 내 주문 버튼 — 버튼 숫자는 이 필터 적용 전, 아래 수금 · 발주 · 회신 필터 적용 후 기준
  const mineOf = (all: OrderListRow[]): MineCounts => {
    const rows = all.filter(o => !o.canceled_at)   // 칩 숫자는 취소 제외
    return {
      journal: rows.filter(isMyJournal).length,
      counselor: rows.filter(isMyCounselor).length,
      handled: rows.filter(isMyHandled).length,
    }
  }
  const mineTest = f.mine === 'journal' ? isMyJournal : f.mine === 'counselor' ? isMyCounselor : f.mine === 'handled' ? isMyHandled : null

  // 발주 · 회신 상태는 결제 상태와 무관하니 함께 읽는다 (2026-12-29 속도 개선 1단계).
  //  함께 읽으려면 결제 칩으로 걸러지기 전 주문을 대상으로 해야 한다(결과는 주문마다 따로라 같다 — 아래에서 원래 대상만 남긴다).
  //  주문이 많은 조회(PARALLEL_MAX 초과 — 전체 기간 등)는 동시에 나가는 요청이 몰리지 않게 전처럼 차례로 읽는다.
  const REPLY_START_MS = Date.parse(REPLY_START)
  const poTarget = (o: OrderListRow) => (o.source ?? 'upload') === 'direct' && !o.canceled_at
  const replyTarget = (o: OrderListRow) => poTarget(o) && Date.parse(o.created_at) >= REPLY_START_MS
  const loadPo = (rows: OrderListRow[]) => timer.run('po', () => loadPoStatusMap(admin, rows.filter(poTarget).map(o => o.id), timer))
  //  회신: 목록이 이미 읽은 주문 정보를 넘겨 주문을 다시 읽지 않는다 (2단계, 2026-12-29) — 취소 칸까지 읽힌 경우(511 적용)만
  const hasCancelCol = base.data.length > 0 && 'canceled_at' in base.data[0]
  const metaOf = (o: OrderListRow): OrderMeta => ({
    id: o.id, source: o.source, created_at: o.created_at, canceled_at: o.canceled_at ?? null,
    created_by_employee_id: o.created_by_employee_id ?? null, counselor_employee_id: o.counselor_employee_id ?? null, consultation_id: o.consultation_id ?? null,
  })
  const loadReply = (rows: OrderListRow[]) => timer.run('reply', () => {
    const tg = rows.filter(replyTarget)
    return loadReplyMap(admin, tg.map(o => o.id), hasCancelCol ? tg.map(metaOf) : undefined)
  })
  const early = filtered.length <= PARALLEL_MAX && f.collect !== 'canceled'
    ? { po: loadPo(filtered), reply: loadReply(filtered) } : null
  early?.po.catch(() => undefined); early?.reply.catch(() => undefined)   // 결제 쪽이 먼저 실패해도 처리 안 된 거부로 남지 않게

  // 결제 상태에 쓰는 조회(기록 · 매칭 · 계산서)는 미수 금액이 없어도 읽을 수 있다 — 미수 조회와 함께 시작한다 (2단계, 2026-12-29)
  const payOrders = filtered.map(o => ({ id: o.id, canceled: !!o.canceled_at }))
  const earlyPay = filtered.length <= PAY_EARLY_MAX ? timer.run('pay', () => loadPayFacts(admin, payOrders)) : null
  earlyPay?.catch(() => undefined)

  // 3-1) 미수·수금 상태를 표준 미수(매칭 반영)로 교체한 뒤 수금 필터 적용. 취소 주문은 미수 0·상태 유지
  const recv = await timer.run('recv', () => loadReceivableMap(admin, filtered.filter(o => !o.canceled_at).map(o => o.id)))
  if (recv) {
    for (const o of filtered) {
      if (o.canceled_at) { o.outstanding_amount = 0; continue }
      const r = recv.get(o.id)
      if (!r) continue
      o.outstanding_amount = r.outstanding
      o.collect_status = collectStatusFrom(o.collect_status, r)
    }
  }
  // 결제 상태(1차 기록 · 2차 매칭을 한 칸으로) — 미수 숫자는 위의 매칭 기준 그대로
  const payMap = earlyPay ? payStatesFrom(payOrders, recv, await earlyPay) : await timer.run('pay', () => loadPayStateMap(admin, payOrders, recv))
  for (const o of filtered) o.pay = payMap.get(o.id)
  // 취소만 칩 (2026-11-10) — 숫자(canceledCount)는 위에서 수금 필터 적용 전 기준으로 셌다
  if (f.collect === 'canceled') filtered = filtered.filter(o => o.canceled_at)
  else if (f.collect && f.collect !== 'all') {
    // 결제 상태(단계 5개, lib/pay-state.ts). outstanding = 완료 전 전부(요약 카드 '미수만'), 옛 주소 값 collected · in_progress 호환
    const c = f.collect === 'collected' ? 'done' : f.collect
    filtered = filtered.filter(o => {
      const st = o.pay?.stage
      if (!st || st === 'canceled') return false
      if (c === 'outstanding') return st !== 'done'
      if (c === 'in_progress') return st !== 'done' && (o.pay?.matched ?? 0) > 0
      return st === c
    })
  }

  // 4) 발주 상태 (direct 주문 전용 배지·필터). 취소 주문은 품목이 모두 취소돼 '미발주'로 계산되므로 아예 빼서 '-'로 둔다 (2026-12-23)
  //  미리 읽어 둔 것(early)은 결제 칩 적용 전 주문이 대상이라 넓다 — 지금 남은 주문 것만 추린다
  const keep = <V,>(m: Map<string, V>, rows: OrderListRow[], test: (o: OrderListRow) => boolean) => {
    const out = new Map<string, V>()
    for (const o of rows) { if (!test(o)) continue; const v = m.get(o.id); if (v !== undefined) out.set(o.id, v) }
    return out
  }
  const poStatus = early ? keep(await early.po, filtered, poTarget) : await loadPo(filtered)
  if (f.po && f.po !== 'all') {
    filtered = filtered.filter(o => poStatus.get(o.id) === f.po)
  }

  // 5) 완료 회신 (515) — 대상 주문만 맵에 있음. 숫자는 회신 필터 적용 전 기준(= 발주 칩까지 적용한 주문)
  const replyMap = early ? keep(await early.reply, filtered, replyTarget) : await loadReply(filtered)
  const isMe = (id: string | null) => !!me.employeeId && id === me.employeeId
  const replyTest: Record<string, (r: ReplyInfo) => boolean> = {
    wait: r => r.state === 'waiting',
    my_wait: r => r.state === 'waiting' && isMe(r.entrant),
    // 내 상담 회신 대기 (2026-11-06 B안): 내가 요청자 · 상담자인 주문 중 아직 회신 안 온 것
    my_req_wait: r => r.state === 'waiting' && r.recipients.some(isMe),
    to_me: r => r.state !== 'waiting' && r.recipients.some(isMe),
    unable: r => r.state === 'unable',
  }
  const replyCounts: ReplyCounts = { wait: 0, my_wait: 0, my_req_wait: 0, to_me: 0, unable: 0 }
  for (const r of Array.from(replyMap.values())) {
    for (const k of Object.keys(replyCounts) as (keyof ReplyCounts)[]) if (replyTest[k](r)) replyCounts[k] += 1
  }
  if (f.reply && f.reply !== 'all' && replyTest[f.reply]) {
    const test = replyTest[f.reply]
    filtered = filtered.filter(o => { const r = replyMap.get(o.id); return !!r && test(r) })
  }

  const mineCounts = mineOf(filtered)
  if (mineTest) filtered = filtered.filter(mineTest)

  filtered.sort((a, b) =>
    a.order_date !== b.order_date
      ? (a.order_date < b.order_date ? 1 : -1)
      : (a.created_at < b.created_at ? 1 : -1))

  return { filtered, prepayIds, vipIds, invoiceIds, newBranchIds, projectMap, projectCount, poStatus, replyMap, replyCounts, mineCounts, canceledCount, canceledOthers, timings: timer.marks }
}

/** 기본 목록에 걸린 다른 직원의 취소 주문 수와 숨김 여부 (검색 · 칩을 쓴 목록이면 null) */
export interface CanceledOthers { count: number; hidden: boolean }
export interface MineCounts { journal: number; counselor: number; handled: number }

export interface ReplyCounts { wait: number; my_wait: number; my_req_wait: number; to_me: number; unable: number }
