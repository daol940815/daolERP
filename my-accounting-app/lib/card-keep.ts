// 고객 카드 보관 방식 표기 (1318) — 화면(클라이언트)과 서버가 함께 쓴다. 서버 전용 코드를 넣지 말 것.
export type CardKeep = 'temp' | 'kept' | 'purged'
export const CARD_TEMP_DAYS = 3
export const PURGE_REASON_LABEL: Record<string, string> = {
  expired: '유효기간 지남', unused: '1년 미사용', paid: '결제 완료', request_canceled: '결제 요청 취소', temp_expired: `임시 보관 ${CARD_TEMP_DAYS}일 지남`,
}
const md = (iso: string) => { const d = new Date(iso); return `${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}` }
// 카드 줄 옆에 붙이는 한마디 — '임시 · 12-11까지' / '번호 지워짐 · 결제 완료 12-05'
export function cardKeepText(c: { keep?: CardKeep | null; temp_until?: string | null; purged_at?: string | null; purge_reason?: string | null }): string | null {
  if (c.keep === 'temp') return `임시${c.temp_until ? ` · ${md(c.temp_until)}까지` : ''}`
  if (c.keep === 'purged') return `번호 지워짐 · ${PURGE_REASON_LABEL[c.purge_reason ?? ''] ?? '파기'}${c.purged_at ? ` ${md(c.purged_at)}` : ''}`
  return null
}
