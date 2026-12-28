// 취소쌍 짝짓기 규칙 한 곳 (2026-12-16 · 12-21 사용자 보고 — 취소쌍이 1:1이 아니라 겹쳐 잡힘)
//  취소(−A) 계산서 하나에 원(+A) 계산서 하나. 같은 거래처 · 반대 금액 · 90일 이내 중에서
//   ⓪ 품목명이 같은 것을 먼저 고른다(취소 계산서는 원 계산서 내역을 그대로 음수로 발행하므로 품목이 같다 — 2026-12-21 사용자 지적). 품목이 다르다고 빼지는 않는다(표기 차이 대비)
//   ① 입금이 붙지 않은 + 계산서를 먼저 고른다(돈을 받은 계산서는 재발행분일 가능성이 크다). 입금 없는 후보가 없을 때만 입금 붙은 계산서를 원 계산서로 본다
//      (2026-12-21 — 하나 부산연산: 취소 전에 발행된 + 가 입금 붙은 한 장뿐이면 그것이 원 계산서. 화면은 '원 계산서에 입금 있음'으로 알린다)
//   ② 취소 계산서보다 **뒤에** 발행된 + 는 원 계산서가 될 수 없다(수정 · 취소 계산서의 작성일은 원 계산서 작성일과 같거나 뒤 — 2026-12-21 추가)
//   ③ 취소 계산서보다 **먼저** 발행된 것을 우선한다(같은 날 발행된 +는 재발행분일 때가 많다)
//   ④ 그다음 날짜가 가까운 것, 같으면 먼저 발행된 것
//  예) 11-26 +6,545,000 발행 → 11-27 −6,545,000 취소 + 11-27 +6,545,000 재발행(입금) — 짝은 11-26 + 와 11-27 −.
export const CANCEL_PAIR_WINDOW_DAYS = 90
export interface PairInv { id: string; issue_date: string; total_amount: number; group: string; paid?: boolean; item?: string | null }
// 품목명 비교 키 — 공백 · 대소문자 무시
const itemKey = (s: string | null | undefined) => (s ?? '').replace(/\s+/g, '').toLowerCase()
const days = (a: string, b: string) => Math.round((new Date(a.slice(0, 10)).getTime() - new Date(b.slice(0, 10)).getTime()) / 86_400_000)

// 결과: 취소 계산서 id → 원 계산서 id (1:1)
export function pairCancelInvoices(rows: PairInv[], window = CANCEL_PAIR_WINDOW_DAYS): Map<string, string> {
  const out = new Map<string, string>()
  const byGroup = new Map<string, PairInv[]>()
  for (const r of rows) byGroup.set(r.group, [...(byGroup.get(r.group) ?? []), r])
  for (const group of Array.from(byGroup.values())) {
    const used = new Set<string>()
    const negs = group.filter(r => r.total_amount < 0).sort((a, b) => a.issue_date.localeCompare(b.issue_date))
    for (const neg of negs) {
      const cands = group.filter(p => p.total_amount > 0 && !used.has(p.id) && p.total_amount === -neg.total_amount
        && p.issue_date.slice(0, 10) <= neg.issue_date.slice(0, 10) && days(neg.issue_date, p.issue_date) <= window)
      if (!cands.length) continue
      const negItem = itemKey(neg.item)
      const rank = (p: PairInv) => [negItem && itemKey(p.item) === negItem ? 0 : 1, p.paid ? 1 : 0, p.issue_date.slice(0, 10) < neg.issue_date.slice(0, 10) ? 0 : 1, Math.abs(days(p.issue_date, neg.issue_date)), p.issue_date] as const
      const pos = cands.sort((a, b) => { const x = rank(a), y = rank(b); return x[0] - y[0] || x[1] - y[1] || x[2] - y[2] || x[3] - y[3] || x[4].localeCompare(y[4]) })[0]
      used.add(pos.id)
      out.set(neg.id, pos.id)
    }
  }
  return out
}
