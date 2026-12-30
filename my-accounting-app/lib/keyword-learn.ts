// ── 통장 키워드 — 짧은 말 비교 규칙 · 사람 이름 판정 (2026-12-30 사용자 결정, 429 — docs/accounting-track.md '계산서 · 통장 매칭 점검') ──
// 화면 · 서버 공용(DB 없음). 학습 거르기(서버)는 lib/keyword-learn.server.ts.
//
// 1) 2글자 이하 키워드는 입금자명 · 적요에 "따로 떨어진 낱말"로 있을 때만 맞는다 — 앞뒤에 한글 · 영문 글자가 붙으면 안 맞음.
//    '강남' → '강남' · '강남 ' 맞음 / '신한강남' · '강남구청' · 'KB강남역' 안 맞음. 'KT' → 'KT70074' 맞음(뒤가 숫자), 'SKT' 안 맞음.
//    (사용자 결정은 "입금자명과 똑같을 때만" — 'KT70074'처럼 뒤에 번호가 붙는 표기까지 잃지 않게 숫자 · 기호는 경계로 본다)
//    은행 지점 입금자 표기(은행 약칭 + 점포명, 예 '하나강남')는 은행 점포 목록 규칙(lib/bank-branch-resolve.ts)이 따로 찾는다.
// 2) 3글자 이상은 지금처럼 들어 있기만 하면 맞는다(공백 · 대소문자 무시).

export const normKw = (s: string | null | undefined) => (s ?? '').replace(/\s+/g, '').toLowerCase()
const LETTER = /[가-힣a-z]/

export const isShortKw = (kw: string | null | undefined) => normKw(kw).length <= 2

// 짧은 키워드가 낱말로 들어 있는가 — 앞뒤가 글자(한글 · 영문)가 아니어야 한다. 공백은 경계
function standaloneHit(hay: string, n: string): boolean {
  const h = hay.toLowerCase()
  let from = 0
  for (;;) {
    const i = h.indexOf(n, from)
    if (i < 0) return false
    const pre = i > 0 ? h[i - 1] : '', post = i + n.length < h.length ? h[i + n.length] : ''
    if (!LETTER.test(pre) && !LETTER.test(post)) return true
    from = i + 1
  }
}

// 키워드가 입금 텍스트(입금자명 · 적요)에 걸리는가 — 모든 통장 키워드 비교가 이 함수를 쓴다
export function bankKwHit(text: string | null | undefined, kw: string | null | undefined): boolean {
  const n = normKw(kw)
  if (!n || !text) return false
  if (n.length <= 2) return standaloneHit(text, n)
  return normKw(text).includes(n)
}

// ── 사람 이름으로 보이는 말 (학습 후보로 보낼지 판정) ──
// 한글 2~3글자이고 조직을 뜻하는 말이 없으면 사람 이름으로 본다(사용자 결정 — 써 보고 평가).
// 4글자는 상호가 많아 넣지 않는다. 끝 글자 '원'은 사람 이름에 흔해 조직 끝말에서 뺐다(이정원 · 지원 …).
const ORG_PARTS = ['은행', '지점', '센터', '공사', '학교', '금고', '조합', '협회', '재단', '병원', '의원', '약국', '카드', '보험', '증권', '생명', '화재',
  '상사', '산업', '기업', '본부', '사령', '군단', '법인', '회사', '마트', '식당', '커피', '카페', '농협', '수협', '신협', '우체', '시청', '구청', '군청']
const ORG_TAIL = /[부실팀과청국처점사회소단대역관동구시군읍면리로길]$/
export function looksLikePerson(kw: string | null | undefined): boolean {
  const n = normKw(kw)
  if (!/^[가-힣]{2,3}$/.test(n)) return false
  if (ORG_PARTS.some(p => n.includes(p))) return false
  return !ORG_TAIL.test(n)
}

// 보류 이유
export type HoldCode = 'person' | 'dup' | 'branch' | 'short'
export interface HoldReason { code: HoldCode; text: string }
export const HOLD_LABEL: Record<HoldCode, string> = {
  person: '사람 이름으로 보임', dup: '다른 매출처에 있음', branch: '다른 지점 이름', short: '2글자 이하',
}
