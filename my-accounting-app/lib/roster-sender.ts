// 발송인 기본값 (2026-12-11 사용자 결정) — 화면(클라이언트)과 서버가 같이 쓴다. xlsx 등 무거운 모듈을 불러오지 않게 따로 둔다.
//   배송명단 줄 발송인 → 보내는분 명의 → (둘 다 없을 때) 품목 주문시기: 상시(또는 비어 있음) = 다올커머스 · 그 밖(27설 · 27추석 등 명절) = 빈칸.
//   발송인 연락처는 발송인이 있을 때만 회사 대표번호(rosterSenderTel, lib/delivery-roster.ts).
import { SEASON_ALWAYS, normalizeSeason } from './order-season'

export const ROSTER_COMPANY_SENDER = '다올커머스'
export const ROSTER_COMPANY_TEL = '031-922-4582'   // 회사 대표번호 — 발주서 양식 고정값(lib/po-form.ts COMPANY_TEL 이 이 값을 쓴다)
const digits = (v: string | null | undefined) => String(v ?? '').replace(/\D/g, '')
/** 명단 줄에 적힌 발송인 연락처를 저장할 값으로 — 회사 대표번호와 같으면 저장하지 않는다(기본 규칙을 따르게) (714) */
export const keepSenderPhone = (v: unknown): string | null => {
  const s = String(v ?? '').trim()
  if (!s || !digits(s) || digits(s) === digits(ROSTER_COMPANY_TEL)) return null
  return s.slice(0, 40)
}
export const isAlwaysSeason = (season: string | null | undefined) => { const v = normalizeSeason(season); return !v || v === SEASON_ALWAYS }
export const rosterFallbackSender = (season: string | null | undefined) => (isAlwaysSeason(season) ? ROSTER_COMPANY_SENDER : '')
