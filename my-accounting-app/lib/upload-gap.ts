// 통합계좌 업로드 — "기존 기간에서 빠진 행" 찾기 (2026-12-09 사용자 승인, docs/accounting-track.md)
// 화면(올릴 행 고르기)과 서버(DB 대조)가 같은 키를 쓴다. 서버 전용 코드를 넣지 말 것.
//
// 배경: "이미 올라온 마지막 거래일 이후만 올리기"는 DB 기록이 끊김 없이 이어져 있다고 가정한다.
//   과거 업로드에서 한 번 빠진 행(기간이 건너뛴 파일 · 같은 날 오전에 올리고 오후 거래가 생긴 경우)은 이후 어떤 파일을 올려도 계속 제외됐다.
// 대조 키 = 일자 · 시각 · 입금 · 출금 · 잔액. 적요는 넣지 않는다 — 다른 양식으로 올린 같은 거래를 "빠졌다"고 보고 두 번 넣지 않게.
export interface GapRow { i: number; digits: string; d: string; t: string | null; in: number; out: number; bal: number | null }
const hms = (t: string | null | undefined) => { const m = String(t ?? '').match(/(\d{1,2}):(\d{2})(?::(\d{2}))?/); return m ? `${m[1].padStart(2, '0')}:${m[2]}:${m[3] ?? '00'}` : '' }
export const gapKey = (d: string, t: string | null | undefined, amountIn: number | null | undefined, amountOut: number | null | undefined, balance: number | null | undefined) =>
  `${String(d).slice(0, 10)}|${hms(t)}|${Math.round(Number(amountIn ?? 0))}|${Math.round(Number(amountOut ?? 0))}|${balance == null ? '' : Math.round(Number(balance))}`
