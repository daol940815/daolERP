'use client'

import { DAY_PRESETS, getPeriodRange, STANDARD_PRESETS } from '@/lib/period-presets'

// 표준 기간 빠른 선택 행 — 모든 목록·분석 화면이 같은 버튼 세트를 쓴다 (2026-09-30 확정).
// 날짜 from~to 입력은 각 화면의 필터 바에 그대로 두고, 이 행은 그 위에 놓는다.
// 현재 from/to가 어떤 프리셋과 정확히 일치하면 그 버튼이 켜진다.
// withDays: 맨 앞에 '오늘' · '어제'(하루 단위)를 붙인다 — 지금은 주문내역만(2026-12-03 사용자 요청). 다른 화면은 필요할 때 켠다.
// future: 앞날짜가 있는 화면(지금은 휴가 목록, 2026-12-30) — '전체 기간'을 내년 말까지 넓히고 맨 뒤에 '예정'(오늘 ~ 내년 말)을 붙인다.
export default function PeriodPresets({ from, to, onChange, className = '', withDays = false, future = false }: {
  from: string
  to: string
  onChange: (from: string, to: string) => void
  className?: string
  withDays?: boolean
  future?: boolean
}) {
  const today = getPeriodRange('오늘').from
  const nextYearEnd = `${Number(today.slice(0, 4)) + 1}-12-31`
  const rangeOf = (p: string) => !future ? getPeriodRange(p)
    : p === '전체 기간' ? { from: getPeriodRange(p).from, to: nextYearEnd }
    : p === '예정' ? { from: today, to: nextYearEnd }
    : getPeriodRange(p)
  return (
    <div className={`flex flex-wrap items-center gap-1 ${className}`}>
      {[...(withDays ? DAY_PRESETS : []), ...STANDARD_PRESETS, ...(future ? ['예정'] : [])].map(p => {
        const r = rangeOf(p)
        const on = from === r.from && to === r.to
        return (
          <button key={p} type="button" onClick={() => onChange(r.from, r.to)}
            className={`px-2.5 py-1 text-xs rounded-md border transition-colors ${
              on ? 'bg-slate-900 text-white border-slate-900'
                 : 'border-slate-400 text-slate-700 hover:bg-slate-100 hover:border-slate-400'}`}>
            {p}
          </button>
        )
      })}
    </div>
  )
}
