// 거래명세서 발행 — 줄 편집 · 단가 조정 (2026-12-07 사용자 결정, 시안 docs/mockups/거래명세서_발행_시안.html)
//  - 조정은 거래명세서 발행본에만 저장한다(원본 주문 · 매출 · 미수 · 발주서는 그대로).
//  - 줄 추가 · 삭제 · 합치기 · 품명 변경 자유. 합계가 주문 거래명세서 금액과 같을 때(차이 0원)만 내려받기 · 발송.
//  - 단가 조정: 금액은 그대로, 단가 상한을 주면 100원 단위 단가로 수량을 맞춘다.
//      q = 올림(금액 ÷ 상한) 개, 단가 u·100 / (u+1)·100 두 묶음(모두 상한 이하) — 금액이 100원 단위가 아니면 끝전(100원 미만)은 낮은 단가 1개에 얹는다.
//      딱 나누어떨어지는 100원 단위 단가가 상한의 90% 이상이면 한 줄 결과도 함께 낸다.
//  - 과세 · 면세(2026-12-07 사용자 결정): 줄마다 고른다, 기본 과세. 면세 줄은 공급가액 = 합계 · 부가세 0. 합치기는 같은 구분끼리만.
// 화면 · 서버 공용(순수 함수만). 금액은 VAT 포함(명세서 합계 = 단가 × 수량).

export interface StatementLine {
  item_name: string
  orig_name: string | null     // 화면 표시용 원래 품명(파일에는 들어가지 않음)
  quantity: number
  unit_price: number           // VAT 포함 단가 — 주문 그대로인 줄은 할인으로 소수일 수 있다
  amount: number               // 금액 — 단가 × 수량(소수 단가 줄은 원래 금액 유지)
  memo: string | null
  tax?: StatementTax           // 과세 구분 — 없으면 과세(520 이전 작업본 · 이력 포함)
}

export type StatementTax = 'taxable' | 'exempt'
export const TAX_LABEL: Record<StatementTax, string> = { taxable: '과세', exempt: '면세' }
export const isExempt = (l: { tax?: StatementTax | null }) => l.tax === 'exempt'

export const MAX_LINES = 200

// 면세 품명 기본 추천 (2026-12-07 사용자 요청 — 품목 관리에 과세 · 면세 구분이 없어 대중적인 면세 품목을 코드에 둔다).
// 부가가치세 면세 = 가공하지 않은 농 · 축 · 수 · 임산물(단순 건조 · 냉장 · 냉동 · 포장 포함) · 천일염 등. 조미 · 가공하면 과세.
// 추천일 뿐 — 실제 면세 여부는 품목 내용으로 판단(애매하면 세무사 확인). 고치려면 이 목록만 바꾸면 된다.
export const EXEMPT_SUGGESTIONS: { name: string; note?: string }[] = [
  { name: '과일선물세트' },
  { name: '사과선물세트' },
  { name: '배선물세트' },
  { name: '한라봉선물세트' },
  { name: '천일염선물세트', note: '맛소금 · 구운소금 등 가공 소금은 과세' },
  { name: '쌀선물세트' },
  { name: '잡곡선물세트' },
  { name: '한우정육선물세트', note: '양념육 · 가공육은 과세' },
  { name: '굴비선물세트' },
  { name: '수산물선물세트', note: '생선 · 냉동 수산물 — 조미 · 훈제는 과세' },
  { name: '건멸치선물세트' },
  { name: '마른김선물세트', note: '조미김은 과세' },
  { name: '건표고버섯선물세트' },
  { name: '채소꾸러미' },
]

export const lineTotal = (lines: StatementLine[]) => lines.reduce((s, l) => s + (Number(l.amount) || 0), 0)

/** 수량 · 단가를 고친 뒤 금액 다시 계산 (원 단위 반올림) */
export const recalc = (l: StatementLine): StatementLine => ({ ...l, amount: Math.round((Number(l.quantity) || 0) * (Number(l.unit_price) || 0)) })

export interface CapPart { unit_price: number; quantity: number }
export interface CapPlan { one: CapPart | null; split: CapPart[] }

/** 금액을 단가 상한 이하 100원 단위 단가로 나눈다 */
export function planUnitCap(amount: number, cap: number): CapPlan | null {
  const amt = Math.round(amount), C = Math.floor(cap / 100)
  if (amt <= 0 || C <= 0) return null
  const rem = amt % 100, A = (amt - rem) / 100
  if (A <= 0) return rem <= cap ? { one: null, split: [{ unit_price: rem, quantity: 1 }] } : null
  const q0 = Math.ceil(A / C)
  let one: CapPart | null = null
  if (!rem) {
    for (let q = q0; q < q0 + 5000 && q <= A; q++) {
      if (A % q === 0) { const u = (A / q) * 100; if (u >= cap * 0.9) one = { unit_price: u, quantity: q }; break }
    }
  }
  // 끝전을 얹은 1개가 상한을 넘으면(모든 단가가 상한과 같을 때) 수량을 하나 늘려 다시 나눈다
  for (let q = q0; q <= A + 1; q++) {
    const parts = splitBy(A, rem, q)
    if (parts && parts.every(x => x.unit_price <= cap)) return { one, split: parts }
  }
  return null
}

function splitBy(A: number, rem: number, q: number): CapPart[] | null {
  if (q <= 0 || q > A + (rem ? 1 : 0)) return null
  const u = Math.floor(A / q), r = A - u * q
  const parts: CapPart[] = []
  if (q - r > 0) parts.push({ unit_price: u * 100, quantity: q - r })
  if (r > 0) parts.push({ unit_price: (u + 1) * 100, quantity: r })
  if (rem) {
    const low = parts[0]
    low.quantity -= 1
    const extra = { unit_price: low.unit_price + rem, quantity: 1 }
    if (low.quantity === 0) parts.splice(0, 1, extra)
    else parts.splice(1, 0, extra)
  }
  return parts.filter(x => x.quantity > 0 && x.unit_price > 0)
}

/** 서버 검사 — 통과하면 null, 아니면 오류 문구 */
export function validateLines(lines: unknown, expectedTotal: number): string | null {
  if (!Array.isArray(lines) || lines.length === 0) return '거래명세서 줄이 없습니다.'
  if (lines.length > MAX_LINES) return `줄은 ${MAX_LINES}개까지입니다.`
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i] as Partial<StatementLine>
    const no = `${i + 1}번 줄`
    if (!String(l.item_name ?? '').trim()) return `${no}: 품명을 입력해주세요.`
    const q = Number(l.quantity), p = Number(l.unit_price), a = Number(l.amount)
    if (!Number.isInteger(q) || q <= 0) return `${no}: 수량은 1 이상 정수여야 합니다.`
    if (!Number.isFinite(p) || p < 0 || !Number.isFinite(a)) return `${no}: 단가 · 금액이 올바르지 않습니다.`
    if (Math.abs(q * p - a) > 1) return `${no}: 금액이 단가 × 수량과 다릅니다.`
    if (l.tax != null && l.tax !== 'taxable' && l.tax !== 'exempt') return `${no}: 과세 구분이 올바르지 않습니다.`
  }
  const total = lineTotal(lines as StatementLine[])
  if (Math.round(total) !== Math.round(expectedTotal)) {
    return `거래명세서 합계(${Math.round(total).toLocaleString('ko-KR')}원)가 주문 금액(${Math.round(expectedTotal).toLocaleString('ko-KR')}원)과 다릅니다 — 차이가 0원일 때만 내려받기 · 발송할 수 있습니다.`
  }
  return null
}

/** 저장 · 파일용으로 정리 */
export const cleanLines = (lines: StatementLine[]): StatementLine[] => lines.map(l => ({
  item_name: String(l.item_name ?? '').trim(),
  orig_name: l.orig_name ? String(l.orig_name) : null,
  quantity: Number(l.quantity),
  unit_price: Number(l.unit_price),
  amount: Number(l.amount),
  memo: l.memo ? String(l.memo).trim() || null : null,
  tax: l.tax === 'exempt' ? 'exempt' : 'taxable',
}))
