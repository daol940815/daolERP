'use client'
// 표 머리줄 눌러 정렬 (2026-12-16 — 연차 내역 › 연차 관리 표에 처음 적용, 공용 부품)
// useSort(rows, getters, 기본 정렬) → { sorted, sort, toggle }. 같은 칸을 다시 누르면 오름 ↔ 내림.
// 빈 값(null · '')은 방향과 상관없이 맨 아래. 숫자는 숫자로, 글자는 가나다순(ko).
// 기본 정렬 key 를 null 로 주면 '화면 기본 순서'(rows 그대로)로 시작하고, 같은 칸 세 번째 클릭 · reset() 으로 돌아온다
// (휴가 목록 — 내 차례 → 진행 중 → 최신순을 지키려고, 2026-12-16).
import { useMemo, useState, type ReactNode } from 'react'

export type SortDir = 'asc' | 'desc'
export type SortVal = string | number | null | undefined

export function useSort<T, G extends Record<string, (r: T) => SortVal>>(rows: T[], getters: G, initial: { key: (keyof G & string) | null; dir: SortDir }) {
  type K = keyof G & string
  const [sort, setSort] = useState<{ key: K | null; dir: SortDir }>(initial)
  const sorted = useMemo(() => {
    if (!sort.key) return rows
    const get = getters[sort.key]
    const sign = sort.dir === 'asc' ? 1 : -1
    return [...rows].sort((a, b) => {
      const va = get(a), vb = get(b)
      const ea = va === null || va === undefined || va === '', eb = vb === null || vb === undefined || vb === ''
      if (ea || eb) return ea === eb ? 0 : ea ? 1 : -1
      if (typeof va === 'number' && typeof vb === 'number') return (va - vb) * sign
      return String(va).localeCompare(String(vb), 'ko') * sign
    })
    // getters 는 화면마다 고정된 객체라 정렬 기준 · 행만 본다
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rows, sort])
  const toggle = (key: K) => setSort(s => (s.key !== key ? { key, dir: 'asc' }
    : s.dir === 'asc' ? { key, dir: 'desc' }
    : initial.key === null ? { key: null, dir: 'asc' } : { key, dir: 'asc' }))
  const reset = () => setSort(initial)
  return { sorted, sort, toggle, reset }
}

/** 정렬 가능한 머리 칸. 머리줄 색은 globals.css thead th 공통 규칙 — 여기서는 글자색을 주지 않는다 */
export function SortTh<K extends string>({ k, sort, onSort, children, className = '', align = 'left', px = 'px-2' }: {
  k: K; sort: { key: K | null; dir: SortDir }; onSort: (k: K) => void; children: ReactNode; className?: string; align?: 'left' | 'right' | 'center'
  /** 칸 좌우 여백 — 표마다 다르면 바꾼다 (className 에 px 를 또 주면 어느 쪽이 이길지 정해지지 않음) */
  px?: string
}) {
  const on = sort.key === k
  return (
    <th className={`py-2 ${px} ${align === 'right' ? 'text-right' : align === 'center' ? 'text-center' : 'text-left'} ${className}`}
      aria-sort={on ? (sort.dir === 'asc' ? 'ascending' : 'descending') : 'none'}>
      <button type="button" onClick={() => onSort(k)} title="눌러서 정렬"
        className={`inline-flex items-center gap-1 font-bold hover:underline ${align === 'right' ? 'flex-row-reverse' : ''}`}>
        {children}
        <span className={on ? '' : 'opacity-40'}>{on ? (sort.dir === 'asc' ? '▲' : '▼') : '⇅'}</span>
      </button>
    </th>
  )
}
