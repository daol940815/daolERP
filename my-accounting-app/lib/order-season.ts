// 주문시기 (708, 사용자 확정 2026-11-09) — 상담 품목 · 주문 품목 공용
// 값은 글자: '상시' 또는 'YY설' · 'YY추석' (예: 26설, 26추석). 가나다순 정렬 = 시간순.
// 입력은 글자 + 드롭다운 제안 — 목록에 없는 값도 쓸 수 있다(예: 26연말).

export const SEASON_ALWAYS = '상시'

// 설날 · 추석 당일 (음력 → 양력). 목록 · 기본값 제안에만 쓰며, 표에 없는 해는 제안만 빠진다.
const HOLIDAYS: { date: string; name: '설' | '추석' }[] = [
  { date: '2026-02-17', name: '설' }, { date: '2026-09-25', name: '추석' },
  { date: '2027-02-07', name: '설' }, { date: '2027-09-15', name: '추석' },
  { date: '2028-01-27', name: '설' }, { date: '2028-10-03', name: '추석' },
  { date: '2029-02-13', name: '설' }, { date: '2029-09-22', name: '추석' },
  { date: '2030-02-03', name: '설' }, { date: '2030-09-12', name: '추석' },
]
const seasonOf = (h: { date: string; name: string }) => `${h.date.slice(2, 4)}${h.name}`

// 표기 통일: 공백 제거 · '2026추석' → '26추석' · '설날' → '설'
export function normalizeSeason(raw: string | null | undefined): string {
  let s = String(raw ?? '').replace(/\s+/g, '')
  if (!s) return ''
  s = s.replace(/^20(\d{2})(?=\D)/, '$1').replace(/^(\d{2})년/, '$1').replace(/설날/, '설')
  return s
}

// 기본값 — 항상 '상시' (2026-12-10 사용자 결정). 이전엔 다가오는 명절이 60일 안이면 그 시즌(예: 12-09부터 27설)을 제안했는데,
// 명절 주문이 아닌 건까지 시즌으로 잡혀 바꿨다. 명절 주문은 작성자가 목록에서 고른다(윗 행에서 고른 값은 다음 행이 이어받음).
export const defaultSeason = (): string => SEASON_ALWAYS

// 드롭다운 목록: 상시 + 다가오는 설 · 추석 3번(기준일 30일 전에 지난 명절까지 포함) + 이미 쓴 값 (중복 제거, 상시 먼저 · 나머지 가나다순)
// 2026-12-01 수정: 예전엔 '기준일 해 + 다음 해'라 12월에 지난 26설 · 26추석이 앞에 섰다
export function seasonOptions(baseDate: string | null | undefined, used: (string | null | undefined)[] = []): string[] {
  const d = String(baseDate ?? '').slice(0, 10)
  const base = /^\d{4}-\d{2}-\d{2}$/.test(d) ? Date.parse(`${d}T00:00:00Z`) : Date.now()
  const gen = HOLIDAYS.filter(h => Date.parse(`${h.date}T00:00:00Z`) >= base - 30 * 86400000).slice(0, 3).map(seasonOf)
  const rest = Array.from(new Set([...gen, ...used.map(normalizeSeason)].filter(s => s && s !== SEASON_ALWAYS))).sort()
  return [SEASON_ALWAYS, ...rest]
}
