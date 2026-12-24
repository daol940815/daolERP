// 상담일지 목록 항목별 검색 — 화면(항목 선택 칸 · 조건 칩)과 서버 필터가 함께 쓰는 정의 (2026-12-02, 주문내역 방식과 같게).
// 서버 전용 코드를 넣지 말 것(클라이언트에서도 import).

export type ConsultSearchField =
  | 'bank' | 'branch' | 'manager' | 'writer' | 'assignee'
  | 'item' | 'sender' | 'memo' | 'order_no'

// 항목 선택 칸에 보이는 순서 · 이름
export const CONSULT_SEARCH_FIELDS: { key: ConsultSearchField; label: string }[] = [
  { key: 'bank', label: '업체(은행)' },
  { key: 'branch', label: '부서(지점)' },
  { key: 'manager', label: '담당자(이름 · 연락처)' },
  { key: 'writer', label: '작성자' },
  { key: 'assignee', label: '주문진행' },
  { key: 'item', label: '품목' },
  { key: 'sender', label: '보내는분' },
  { key: 'memo', label: '메모' },
  { key: 'order_no', label: '주문번호' },
]

export const CONSULT_FIELD_SHORT: Record<ConsultSearchField, string> = {
  bank: '업체', branch: '지점', manager: '담당자', writer: '작성자', assignee: '주문진행',
  item: '품목', sender: '보내는분', memo: '메모', order_no: '주문번호',
}

// 입력 지정어 ("작성자-김승현" / "업체:하나은행") — 주문내역과 같은 말은 같은 뜻
const FIELD_ALIAS: Record<string, ConsultSearchField> = {
  '업체': 'bank', '은행': 'bank',
  '지점': 'branch', '부서': 'branch',
  '담당자': 'manager',
  '작성자': 'writer', '상담자': 'writer', '직원': 'writer',
  '주문진행': 'assignee', '진행': 'assignee',
  '품목': 'item', '상품': 'item', '품명': 'item', '상품명': 'item',
  '보내는분': 'sender',
  '메모': 'memo',
  '주문번호': 'order_no', '번호': 'order_no',
}
const FIELD_KEYS = new Set<string>(Object.keys(CONSULT_FIELD_SHORT))

// 검색 조건 1개. field null = 모든 항목에서 찾기
export interface ConsultSearchCond { field: ConsultSearchField | null; value: string }

// '전체 항목' 입력: 띄어쓰기 · 쉼표로 나눠 각각 조건(AND). 지정어가 붙은 단어는 그 항목 조건.
export function parseConsultFreeText(q: string): ConsultSearchCond[] {
  return q.split(/[\s,]+/).filter(Boolean).map(raw => {
    const m = raw.match(/^(.+?)[-:](.+)$/)
    if (m && FIELD_ALIAS[m[1]]) return { field: FIELD_ALIAS[m[1]], value: m[2] }
    return { field: null, value: raw }
  })
}

// URL 파라미터 c=<field>:<value> (field 'all' = 모든 항목). 항목을 고른 값은 띄어쓰기를 포함해 한 조건.
export const encodeConsultCond = (c: ConsultSearchCond) => `${c.field ?? 'all'}:${c.value}`
export function decodeConsultCond(s: string): ConsultSearchCond | null {
  const i = s.indexOf(':')
  if (i < 0) return null
  const f = s.slice(0, i)
  const value = s.slice(i + 1).trim()
  if (!value) return null
  if (f === 'all') return { field: null, value }
  if (!FIELD_KEYS.has(f)) return null
  return { field: f as ConsultSearchField, value }
}

// 목록 한 줄(품목 행)에서 항목별 값. 품목은 그 줄의 상품명만(줄 단위), 나머지는 상담 단위.
export interface ConsultSearchRow {
  bank_name?: string | null; branch_name?: string | null
  old_bank_name?: string | null; old_branch_name?: string | null   // 매출처 합치기로 바뀌기 전 표기 (124) — 옛 표기로도 찾는다
  manager_name?: string | null; phone?: string | null; tel?: string | null
  writer?: string | null; assignee_name?: string | null
  item_name?: string | null; sender_name?: string | null; memo?: string | null
  order_nos?: string[] | null
}
const FIELD_VALUES: Record<ConsultSearchField, (r: ConsultSearchRow) => (string | null | undefined)[]> = {
  bank: r => [r.bank_name, r.old_bank_name],
  branch: r => [r.branch_name, r.old_branch_name],
  manager: r => [r.manager_name, r.phone, r.tel],
  writer: r => [r.writer],
  assignee: r => [r.assignee_name],
  item: r => [r.item_name],
  sender: r => [r.sender_name],
  memo: r => [r.memo],
  order_no: r => r.order_nos ?? [],
}
const ALL_FIELDS = Object.keys(FIELD_VALUES) as ConsultSearchField[]

// 조건을 모두 만족하면 true. 연락처는 숫자만으로도 맞춘다(010-1234 ↔ 0101234).
export function matchConsultConds(r: ConsultSearchRow, conds: ConsultSearchCond[]): boolean {
  return conds.every(c => {
    const t = c.value.toLowerCase()
    const digits = t.replace(/\D/g, '')
    const phoneLike = /^[\d\s-]+$/.test(t) && digits.length >= 4
    const vals = (c.field ? [c.field] : ALL_FIELDS).flatMap(f => FIELD_VALUES[f](r))
    return vals.some(v => {
      if (!v) return false
      const s = String(v).toLowerCase()
      return s.includes(t) || (phoneLike && s.replace(/\D/g, '').includes(digits))
    })
  })
}
