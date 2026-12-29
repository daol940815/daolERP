// 프로젝트 내역 (1600, docs/project-track.md) — 화면 · 서버 공용 규칙(라벨 · 상태 판정 · 권한)
// 돈은 원본(주문 · 계산서 · 통장 · 카드)에 연결만 붙여 합산한다. 금액은 전부 부가세 포함(주문 매입가 · 판매가와 같은 기준).

export type ProjectKind = 'client' | 'internal' | 'promo'
export const PROJECT_KINDS: ProjectKind[] = ['client', 'internal', 'promo']
// 성격 = 돈 흐름(2026-12-29 사용자 결정 — 이름 매출 · 행사 · 홍보, DB 값 client · internal · promo 는 그대로)
// 무슨 일인지(명절 · 바자회 · 송년회 …)는 유형(lib/project-templates.ts)이 나타내고, 유형을 고르면 성격이 정해진다.
export const PROJECT_KIND_LABEL: Record<ProjectKind, string> = { client: '매출', internal: '행사', promo: '홍보' }
export const PROJECT_KIND_HINT: Record<ProjectKind, string> = {
  client: '고객 주문 · 수금이 있는 일. 카탈로그 같은 비용도 함께 잡힙니다(명절 운영 · 바자회 · 특판).',
  internal: '우리 돈만 나가는 사내 · 거래처 행사(송년회 · 워크숍 · 거래처 선물).',
  promo: '우리 돈만 나가는 홍보(박람회 · 부스 · 인쇄물).',
}
export const KIND_ACCOUNT_CODE: Record<ProjectKind, string> = { client: '5106', internal: '5102', promo: '5106' }

export type RepeatKind = 'none' | 'yearly' | 'quarterly' | 'irregular'
export const REPEAT_KINDS: RepeatKind[] = ['none', 'yearly', 'quarterly', 'irregular']
export const REPEAT_LABEL: Record<RepeatKind, string> = { none: '반복 아님', yearly: '매년', quarterly: '매 분기', irregular: '비정기 반복' }

export type ProjectStatus = 'prep' | 'run' | 'settle' | 'done'
export const PROJECT_STATUSES: ProjectStatus[] = ['prep', 'run', 'settle', 'done']
export const PROJECT_STATUS_LABEL: Record<ProjectStatus, string> = { prep: '준비 중', run: '진행 중', settle: '정산 남음', done: '완료' }

export type SourceType = 'order' | 'tax_invoice' | 'bank' | 'card'
export const SOURCE_TYPES: SourceType[] = ['order', 'tax_invoice', 'bank', 'card']
export const SOURCE_LABEL: Record<SourceType, string> = { order: '주문', tax_invoice: '계산서', bank: '통장', card: '법인카드' }

/** 원본 화면 주소 — 모든 숫자는 원본으로 드릴다운 */
export const sourceHref = (t: SourceType, id: string) =>
  t === 'order' ? `/orders/${id}` : t === 'tax_invoice' ? `/source/tax_invoice/${id}` : t === 'bank' ? `/source/bank/${id}` : `/source/card/${id}`

export interface ProjectRow {
  id: string
  name: string
  kind: ProjectKind
  customer_vendor_id: string | null
  customer_label: string | null
  expense_account_id: string | null
  start_date: string
  end_date: string | null
  owner_id: string | null
  repeat_kind: RepeatKind
  series_id: string | null
  round: number
  prev_project_id: string | null
  memo: string | null
  closed_at: string | null
  closed_by: string | null
  created_by: string | null
  created_at: string
  updated_at: string
  deleted_at: string | null
}
export const PROJECT_COLS = 'id, name, kind, customer_vendor_id, customer_label, expense_account_id, start_date, end_date, owner_id, repeat_kind, series_id, round, prev_project_id, memo, closed_at, closed_by, created_by, created_at, updated_at, deleted_at'

/** 한 줄 돈 — 구분: sale 매출 / cost 매입 · 비용 / pay 지급 · 입금(합계에 안 들어감, 줄 돈 · 받을 돈만 줄임) / proof 증빙(주문 매입 · 매출의 계산서) */
export type MoneyRole = 'sale' | 'cost' | 'pay_out' | 'pay_in' | 'proof_cost' | 'proof_sale'
export const MONEY_ROLE_LABEL: Record<MoneyRole, string> = {
  sale: '매출', cost: '매입 · 비용', pay_out: '지급', pay_in: '입금', proof_cost: '증빙(매입)', proof_sale: '증빙(매출)',
}

/** 주문시기(1604)로 잡힌 주문의 가짜 연결 id — 'season:<주문 id>'. 풀 수 없다(프로젝트의 주문시기를 빼야 빠짐) */
export const SEASON_LINK_PREFIX = 'season:'
export const isSeasonLinkId = (id: string | null | undefined) => String(id ?? '').startsWith(SEASON_LINK_PREFIX)

export interface MoneyLine {
  link_id: string | null        // 주문 매입 줄처럼 연결 하나에서 나온 보조 줄이면 같은 link_id
  source_type: SourceType
  source_id: string
  date: string | null
  ref: string                   // 주문번호 · 승인번호 끝자리 · 적요 등 짧은 표기
  counterparty: string | null   // 거래처 · 가맹점
  vendor_key: string | null     // 관련 업체 묶음 키
  vendor_id: string | null
  content: string | null
  role: MoneyRole
  account: string | null
  amount: number                // 부가세 포함
  rest: number                  // 남은 돈 — 매입 계산서 미지급 · 매출 계산서 미입금 · 주문 미수 (그 밖은 0)
  state: string | null          // 확정 · 미확정 · 지급 전 · 미수 …
  warn: boolean
  linked_by_name: string | null
  linked_at: string | null
}

export interface MoneySummary {
  sales: number
  cost: number
  profit: number
  receivable: number   // 받을 돈(연결 주문 미수 + 매출 계산서 미입금)
  payable: number      // 아직 줄 돈(연결 매입 계산서 미지급)
  payableVendors: number
  counts: Record<SourceType, number>
  unconfirmed: number  // 계정 미확정 통장 · 카드
}
export const emptySummary = (): MoneySummary => ({
  sales: 0, cost: 0, profit: 0, receivable: 0, payable: 0, payableVendors: 0,
  counts: { order: 0, tax_invoice: 0, bank: 0, card: 0 }, unconfirmed: 0,
})

/** 상태 자동 판정 — 마감했거나(기간 끝 + 정산 끝) 완료, 기간 전 준비 중, 기간 중 진행 중, 기간 끝 + 남은 돈 정산 남음 */
export function projectStatus(p: Pick<ProjectRow, 'start_date' | 'end_date' | 'closed_at'>, s: Pick<MoneySummary, 'receivable' | 'payable'>, today: string): ProjectStatus {
  if (p.closed_at) return 'done'
  if (today < p.start_date) return 'prep'
  const end = p.end_date ?? p.start_date
  if (today <= end) return 'run'
  return s.receivable > 0 || s.payable > 0 ? 'settle' : 'done'
}

// ── 권한 ──
// 보기 = 전 직원. 프로젝트 만들기 = 아르바이트 제외 전 직원.
// 정보 수정 · 마감 · 삭제 = 담당자 · 만든 사람 · 마스터.
// 진행 기록 · 할 일 · 업체 평 = 참여자(담당 · 참여 인원 · 만든 사람) · 마스터.
// 원본 연결 · 해제 = 참여자 · 회계 · 재무 수정 권한 · 마스터. 종류별 후보 찾기는 linkableTypes(주문 = 주문 조회, 통장 · 카드 · 계산서 = 회계 조회).
export interface ProjectViewer { employeeId: string | null; isMaster: boolean; parttime: boolean; accountingEdit: boolean; accountingView: boolean; ordersView: boolean }
export const isParticipant = (v: ProjectViewer, p: Pick<ProjectRow, 'owner_id' | 'created_by'>, memberIds: string[]) =>
  !!v.employeeId && (p.owner_id === v.employeeId || p.created_by === v.employeeId || memberIds.includes(v.employeeId))
export const canManageProject = (v: ProjectViewer, p: Pick<ProjectRow, 'owner_id' | 'created_by'>) =>
  v.isMaster || (!!v.employeeId && (p.owner_id === v.employeeId || p.created_by === v.employeeId))
export const canWriteProject = (v: ProjectViewer, p: Pick<ProjectRow, 'owner_id' | 'created_by'>, memberIds: string[]) =>
  v.isMaster || isParticipant(v, p, memberIds)
export const canLinkProject = (v: ProjectViewer, p: Pick<ProjectRow, 'owner_id' | 'created_by'>, memberIds: string[]) =>
  v.isMaster || v.accountingEdit || isParticipant(v, p, memberIds)
/** 고를 수 있는 원본 종류 — 통장 · 카드 · 계산서 목록을 뒤지는 것은 회계 · 재무 조회 권한자만(전 직원에게 통장 내역을 열지 않는다).
 *  주문은 주문 · 발주 조회 권한. 연결된 줄은 프로젝트 화면에서 전 직원이 본다(사용자 결정 — 열람 전 직원). */
export const linkableTypes = (v: ProjectViewer): SourceType[] =>
  v.isMaster ? SOURCE_TYPES : [...(v.ordersView ? ['order' as const] : []), ...(v.accountingView ? (['tax_invoice', 'bank', 'card'] as const) : [])]

export const kstToday = () => new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Seoul' }).format(new Date())
export const won = (n: number) => n.toLocaleString('ko-KR')
export const periodText = (p: Pick<ProjectRow, 'start_date' | 'end_date'>) =>
  !p.end_date || p.end_date === p.start_date ? p.start_date : `${p.start_date} ~ ${p.end_date}`
/** 관련 업체 묶음 키 */
export const vendorKeyOf = (vendorId: string | null | undefined, name: string | null | undefined) =>
  vendorId ? `v:${vendorId}` : name ? `n:${name.replace(/\s+|\(주\)|㈜|주식회사/g, '')}` : null

// ── 진행 현황(첫 화면, 2026-12-08 사용자 요청 — 시안 docs/mockups/프로젝트내역_첫화면_일정진행_시안.html) ──
// 금액이 아니라 일정 · 진행률로 본다. 저장하지 않고 할 일 · 기간에서 계산한다.
//  진행률 = 완료한 할 일 ÷ 전체 할 일(지운 할 일 제외, 할 일이 없으면 null)
//  기간 경과 = (오늘 − 시작) ÷ (종료 − 시작), 0~1. 종료일이 없으면 하루짜리
//  판정: 마감 → 완료 / 시작 전 → 준비 중(기한 지난 · 임박 할 일이 있으면 늦어짐 · 마감 임박) / 기간 끝 + 마감 안 함 → 마감 대기 /
//        기한 지난 할 일이 있거나 기간 경과가 진행률보다 30%p 넘게 앞서면 → 늦어짐 /
//        오늘 · 내일 마감인 할 일이 아직 안 끝났으면 → 마감 임박(하루 전 경고, 2026-12-08 사용자 요청) / 그 밖 → 순조
export type ProgressVerdict = 'ok' | 'soon' | 'late' | 'prep' | 'wait' | 'done'
export const PROGRESS_VERDICT_LABEL: Record<ProgressVerdict, string> = { ok: '순조', soon: '마감 임박', late: '늦어짐', prep: '준비 중', wait: '마감 대기', done: '완료' }
export const LATE_GAP = 0.3

const dayNo = (d: string) => Date.parse(`${d}T00:00:00Z`) / 86400000
export const daysBetween = (a: string, b: string) => Math.round(dayNo(b) - dayNo(a))
export const addDays = (d: string, n: number) => new Date((dayNo(d) + n) * 86400000).toISOString().slice(0, 10)

export function elapsedRatio(p: Pick<ProjectRow, 'start_date' | 'end_date'>, today: string): number {
  const end = p.end_date ?? p.start_date
  if (today < p.start_date) return 0
  if (today >= end) return 1
  const span = daysBetween(p.start_date, end)
  return span <= 0 ? 1 : Math.min(1, Math.max(0, daysBetween(p.start_date, today) / span))
}

export function progressVerdict(
  p: Pick<ProjectRow, 'start_date' | 'end_date' | 'closed_at'>,
  t: { total: number; done: number; overdue: number; soon?: number }, today: string,
): ProgressVerdict {
  if (p.closed_at) return 'done'
  if (today < p.start_date) return t.overdue > 0 ? 'late' : t.soon ? 'soon' : 'prep'   // 시작 전이라도 할 일 기한은 경고
  if (today > (p.end_date ?? p.start_date)) return 'wait'
  if (t.overdue > 0) return 'late'
  if (t.total > 0 && elapsedRatio(p, today) - t.done / t.total > LATE_GAP) return 'late'
  if (t.soon) return 'soon'
  return 'ok'
}
