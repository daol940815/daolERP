// 통장 내역 거래처 추천 — 화면과 서버가 함께 쓰는 형 · 표기 (2026-12-21). 계산은 lib/tx-vendor-suggest.ts(서버)
export type Reason = 'biz' | 'history' | 'keyword' | 'name' | 'branch'
export const REASON_LABEL: Record<Reason, string> = { biz: '사업자번호', history: '이력', keyword: '통장 키워드', name: '상호', branch: '점포 목록' }
export type SkipKind = 'expense' | 'finance' | 'self'
export const SKIP_LABEL: Record<SkipKind, string> = { expense: '경비', finance: '금융', self: '자사' }

export interface Candidate {
  vendor_id: string; name: string
  reasons: Reason[]
  history_n: number; history_last: string | null   // 같은 표기가 이 거래처에 연결된 건수 · 마지막 거래일
  branch_why?: string | null
  expense?: boolean                                 // 경비성 매입처
}
export interface SuggestGroup {
  key: string                // 표기 키
  who: string                // 화면에 보일 표기(첫 거래의 것)
  status: 'sure' | 'pick' | 'none' | 'skip'
  skip?: SkipKind
  candidates: Candidate[]
  tx_ids: string[]
  count: number; amount: number
  first_date: string; last_date: string
  side: 'in' | 'out' | 'both'
}
export interface SuggestResult {
  groups: SuggestGroup[]
  counts: { sure: number; pick: number; none: number; skip: number; skip_expense: number; skip_finance: number; skip_self: number; checked: number }
}

