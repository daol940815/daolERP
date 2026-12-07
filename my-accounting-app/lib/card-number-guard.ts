// 카드번호 차단 (906, 2026-12-07 사용자 확정) — 업무 요청의 제목 · 내용 · 메모에는 카드번호를 적을 수 없다.
//  요청은 공용 목록 · 알림 · PC 알림 · 백업에 남는다. 결제가 필요하면 결제 진행 요청에서 고객 카드 목록의 카드를 고른다(번호는 암호화 저장, 122).
//  판정: 공백 · 하이픈을 뺀 숫자 13~19자리가 룬(Luhn) 검사를 통과할 때만 — 전화번호 · 주문번호 · 사업자번호 · 계좌번호는 거의 걸리지 않는다.
//  가려진 번호(5412-34**-****-1234) · 뒤 4자리는 막지 않는다. 화면과 서버가 같은 규칙을 쓴다(서버 전용 모듈 import 금지).

const luhn = (d: string) => {
  let sum = 0, alt = false
  for (let i = d.length - 1; i >= 0; i--) {
    let n = d.charCodeAt(i) - 48
    if (alt) { n *= 2; if (n > 9) n -= 9 }
    sum += n; alt = !alt
  }
  return sum % 10 === 0
}

/** 글 안에 카드번호로 보이는 숫자가 있는가 */
export function hasCardNumber(text: string | null | undefined): boolean {
  if (!text) return false
  const runs = text.match(/\d(?:[ \-]?\d){12,18}/g)
  if (!runs) return false
  return runs.some(m => { const d = m.replace(/\D/g, ''); return d.length >= 13 && d.length <= 19 && !/^(\d)\1+$/.test(d) && luhn(d) })
}

export const CARD_NUMBER_BLOCK_MSG = '카드번호로 보이는 숫자가 있습니다. 카드번호는 업무 요청에 적을 수 없습니다 — 결제가 필요하면 "결제 진행 요청"으로 보내고 결제 카드에서 등록된 카드를 고르세요.'

/** 여러 칸 중 하나라도 카드번호가 있으면 안내 문구, 없으면 null */
export const cardNumberBlock = (...texts: (string | null | undefined)[]): string | null => texts.some(hasCardNumber) ? CARD_NUMBER_BLOCK_MSG : null
