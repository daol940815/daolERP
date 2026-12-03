// 기간 빠른 선택 프리셋 — 거래내역/카드결제내역 등 날짜 범위 필터에서 공용으로 사용
// 분기/반기는 상대(당·전)가 아니라 절대(1~4분기, 상·하반기)로 제공한다.
// 연도 규칙: 기본은 올해. 아직 시작하지 않은 분기/반기를 누르면 작년 것으로 해석한다.
//   (예: 2026년 7월에 '4분기' 클릭 → 2025-10-01 ~ 12-31)
export const PERIOD_PRESETS = ['당월', '전월', '1분기', '2분기', '3분기', '4분기', '상반기', '하반기', '당년', '전년'] as const

// ── 표준 기간 필터 (2026-09-30 사용자 확정, docs/ui-reorg-track.md) ──
// 모든 목록·분석 화면은 components/ui/PeriodPresets.tsx 로 같은 버튼 세트를 쓴다:
//   최근 7일 · 최근 30일 · 당월 · 전월 · 1~4분기 · 상반기 · 하반기 · 당년 · 전년 · 전체 기간
// "전체 기간" = 데이터가 있는 가장 이른 날짜(DATA_START)부터 오늘까지 — 화면마다 하드코딩하지 않는다.
export const STANDARD_PRESETS = ['최근 7일', '최근 30일', ...PERIOD_PRESETS, '전체 기간'] as const
export type StandardPreset = typeof STANDARD_PRESETS[number]
// 하루 단위 버튼(2026-12-03, 주문내역 요청) — 표준 세트 앞에 붙이는 선택 옵션. 화면에서 <PeriodPresets withDays /> 로 켠다.
// 어제 = 달력 기준 전날(월요일에 누르면 일요일)
export const DAY_PRESETS = ['오늘', '어제'] as const
// 실측(2026-09-30): ERP 주문 2025-01-01 · 통장 2025-01-07 · 세금계산서 2025-01-02 가 가장 이르다
export const DATA_START = '2025-01-01'

// 화면 성격별 기본 기간 (사용자 확정): 원본 목록·원장·자금·분개 = 당월 / 관리·분석 = 당년
export type PeriodKind = 'source' | 'analysis'
export const defaultRange = (kind: PeriodKind) => getPeriodRange(kind === 'analysis' ? '당년' : '당월')

// 화면 기본 조회 시작일 — 2025년 데이터(전체의 61%)는 기본 조회·자동매칭에서 제외한다.
// 삭제가 아니라 기본값이므로, 기간을 넓히면 언제든 과거를 조회·매칭할 수 있다.
// 연도가 바뀌면 이 두 값만 갱신하면 된다.
export const DEFAULT_VIEW_FROM = '2026-01-01'
export const DEFAULT_VIEW_FROM_MONTH = '2026-01'

// ── 월 단위 화면용 프리셋 (2026-11-11 사용자 승인 — 월별 손익현황, 이후 근태·업무일지 등 월 단위 화면 공용) ──
// 값은 'YYYY-MM' 범위. 분기·반기 연도 규칙은 일 단위와 같다(안 시작한 분기는 작년).
//   당년 = 1월 ~ 당월 (아직 안 온 달은 빈 열이라 제외) / 전년 = 1~12월 / 전체 기간 = DATA_START 월 ~ 당월
export const MONTH_PRESETS = ['당월', '전월', '최근 3개월', '최근 6개월', '최근 12개월',
  '1분기', '2분기', '3분기', '4분기', '상반기', '하반기', '당년', '전년', '전체 기간'] as const
export type MonthPreset = typeof MONTH_PRESETS[number]

export function getMonthPresetRange(preset: string): { from: string; to: string } {
  const now = new Date()
  const y = now.getFullYear()
  const m = now.getMonth()
  const ym = (yy: number, mm: number) => {   // mm는 0-based, 넘침·음수는 Date가 정규화
    const d = new Date(yy, mm, 1)
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`
  }
  switch (preset) {
    case '당월':       return { from: ym(y, m), to: ym(y, m) }
    case '전월':       return { from: ym(y, m - 1), to: ym(y, m - 1) }
    case '최근 3개월':  return { from: ym(y, m - 2), to: ym(y, m) }
    case '최근 6개월':  return { from: ym(y, m - 5), to: ym(y, m) }
    case '최근 12개월': return { from: ym(y, m - 11), to: ym(y, m) }
    case '1분기': case '2분기': case '3분기': case '4분기': {
      const q = Number(preset[0]) - 1
      const qy = new Date(y, q * 3, 1) > now ? y - 1 : y
      return { from: ym(qy, q * 3), to: ym(qy, q * 3 + 2) }
    }
    case '상반기': case '하반기': {
      const h = preset === '상반기' ? 0 : 1
      const hy = new Date(y, h * 6, 1) > now ? y - 1 : y
      return { from: ym(hy, h * 6), to: ym(hy, h * 6 + 5) }
    }
    case '당년':       return { from: ym(y, 0), to: ym(y, m) }
    case '전년':       return { from: ym(y - 1, 0), to: ym(y - 1, 11) }
    case '전체 기간':   return { from: DATA_START.slice(0, 7), to: ym(y, m) }
    default:          return { from: ym(y, m - 5), to: ym(y, m) }
  }
}

export function getPeriodRange(period: string): { from: string; to: string } {
  const now = new Date()
  const y = now.getFullYear()
  const m = now.getMonth()  // 0-based

  // toISOString()은 UTC 변환으로 KST(+9) 환경에서 날짜가 하루 밀리므로 로컬 기준으로 포맷
  const fmt = (d: Date) =>
    `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`

  switch (period) {
    case '오늘':
      return { from: fmt(now), to: fmt(now) }
    case '어제': {
      const d = fmt(new Date(y, m, now.getDate() - 1))
      return { from: d, to: d }
    }
    case '최근 7일':
      return { from: fmt(new Date(y, m, now.getDate() - 6)), to: fmt(now) }
    case '최근 30일':
      return { from: fmt(new Date(y, m, now.getDate() - 29)), to: fmt(now) }
    case '전체 기간':
      return { from: DATA_START, to: fmt(now) }
    case '당월':
      return { from: fmt(new Date(y, m, 1)),     to: fmt(new Date(y, m + 1, 0)) }
    case '전월':
      return { from: fmt(new Date(y, m - 1, 1)), to: fmt(new Date(y, m, 0)) }
    case '1분기': case '2분기': case '3분기': case '4분기': {
      const q = Number(period[0]) - 1                    // 0-based 분기
      const qy = new Date(y, q * 3, 1) > now ? y - 1 : y // 미래 분기면 작년으로
      return { from: fmt(new Date(qy, q * 3, 1)), to: fmt(new Date(qy, q * 3 + 3, 0)) }
    }
    case '상반기': case '하반기': {
      const h = period === '상반기' ? 0 : 1
      const hy = new Date(y, h * 6, 1) > now ? y - 1 : y
      return { from: fmt(new Date(hy, h * 6, 1)), to: fmt(new Date(hy, h * 6 + 6, 0)) }
    }
    // ── 아래 상대 프리셋은 화면 버튼에서 빠졌지만, 코드에서 직접 쓰는 곳이 있어 유지 ──
    case '당분기': {
      const q = Math.floor(m / 3)
      return { from: fmt(new Date(y, q * 3, 1)), to: fmt(new Date(y, q * 3 + 3, 0)) }
    }
    case '전분기': {
      const q = Math.floor(m / 3) - 1
      const aq = q < 0 ? 3 : q
      const ay = q < 0 ? y - 1 : y
      return { from: fmt(new Date(ay, aq * 3, 1)), to: fmt(new Date(ay, aq * 3 + 3, 0)) }
    }
    case '당반기': {
      const h = m < 6 ? 0 : 1
      return { from: fmt(new Date(y, h * 6, 1)), to: fmt(new Date(y, h * 6 + 6, 0)) }
    }
    case '전반기': {
      const h = m < 6 ? 1 : 0
      const ay = m < 6 ? y - 1 : y
      return { from: fmt(new Date(ay, h * 6, 1)), to: fmt(new Date(ay, h * 6 + 6, 0)) }
    }
    case '당년':
      return { from: fmt(new Date(y, 0, 1)),     to: fmt(new Date(y, 11, 31)) }
    case '전년':
      return { from: fmt(new Date(y - 1, 0, 1)), to: fmt(new Date(y - 1, 11, 31)) }
    default:
      return { from: fmt(new Date(y, m, 1)), to: fmt(now) }
  }
}
