// 이메일 여러 개 — 쉼표 · 세미콜론 · 띄어쓰기 · 줄바꿈으로 구분 (2026-12-29 사용자 요청: 매입처 발주 이메일 여러 개)
// 저장 · 발송은 'a@x.com, b@y.com' 한 줄로 맞춘다(메일 발송 부품이 쉼표 목록을 받는 사람 여럿으로 보낸다).
// 매입처 발주 이메일(vendors.email) · 발주서 받는 이메일에 쓴다. 주소 하나만 받는 칸은 여기를 쓰지 말 것.

const ONE = /^[^\s@,;]+@[^\s@,;]+\.[^\s@,;]+$/

export function parseEmailList(raw: string | null | undefined): { ok: true; value: string | null; list: string[] } | { ok: false; error: string } {
  const parts = (raw ?? '').split(/[\s,;]+/).map(s => s.trim()).filter(Boolean)
  if (!parts.length) return { ok: true, value: null, list: [] }
  const bad = parts.filter(p => !ONE.test(p))
  if (bad.length) return { ok: false, error: `이메일 형식이 올바르지 않습니다: ${bad.join(', ')} — 여러 개는 쉼표로 구분하세요.` }
  const seen = new Set<string>()
  const list = parts.filter(p => { const k = p.toLowerCase(); if (seen.has(k)) return false; seen.add(k); return true })
  return { ok: true, value: list.join(', '), list }
}
