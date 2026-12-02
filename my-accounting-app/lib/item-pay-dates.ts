// 품목별 결제일자 (주문내역 '상세' 펼침, 2026-11-30 — 옛 회계 · 재무 'ERP 주문내역'의 계산을 옮김)
// 주문에 매칭된 입금 · 카드 · 선결제 사용을 날짜순으로 위 품목부터 채워, 품목마다 '언제 다 채워졌는지'를 보여 준다.
// 회계상 충당 표시일 뿐 실제로 품목 단위로 입금된 것은 아니다.
//  - 수금 매칭 금액은 음수일 수 있다(계좌이체 환불, 1306) — 환불은 그보다 앞선 입금에서 최근 것부터 깎는다
//  - 채우는 대상: 취소 아님, 금액 > 0. 선결제(1308) · VIP(1312) 품목도 청구 금액이라 채운다
//  - 결과: 'YYYY-MM-DD'(다 채움) · 'YYYY-MM-DD 부분'(일부만) · null(못 채움 · 대상 아님)

export interface PayDateItem {
  is_canceled?: boolean | null
  is_vip?: boolean | null
  line_total?: number | null
}
export interface PayDateMatch { amount: number | null; paid_date: string | null }

export function itemPayDates(items: PayDateItem[], matches: PayDateMatch[]): (string | null)[] {
  // 날짜순 입금 묶음 — 환불(음수)은 앞선 입금에서 최근 것부터 뺀다
  const pool: { date: string; left: number }[] = []
  const sorted = matches
    .filter(m => m.paid_date && Number(m.amount))
    .sort((a, b) => (a.paid_date ?? '').localeCompare(b.paid_date ?? '') || Number(b.amount) - Number(a.amount))
  for (const m of sorted) {
    const amt = Number(m.amount)
    if (amt > 0) { pool.push({ date: m.paid_date as string, left: amt }); continue }
    let refund = -amt
    for (let i = pool.length - 1; i >= 0 && refund > 0; i--) {
      const take = Math.min(pool[i].left, refund)
      pool[i].left -= take
      refund -= take
    }
  }

  let pi = 0
  return items.map(it => {
    const need0 = Number(it.line_total) || 0
    if (it.is_canceled || need0 <= 0) return null   // VIP도 받을 돈(1312) — 결제일을 채운다
    let need = need0
    let last: string | null = null
    while (need > 0 && pi < pool.length) {
      const p = pool[pi]
      if (p.left <= 0) { pi++; continue }
      const take = Math.min(p.left, need)
      p.left -= take
      need -= take
      last = p.date
    }
    if (!last) return null
    return need > 0 ? `${last} 부분` : last
  })
}
