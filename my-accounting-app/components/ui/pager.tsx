'use client'

// 목록 쪽 넘김(공용, 2026-12-08) — 처음 · 이전 · 쪽 번호 · 다음 · 끝 + "1–100 / 1,234곳" + (선택) 한 쪽 줄 수.
// 데이터는 화면이 이미 다 갖고 있고 여기서는 어느 쪽을 보일지만 정한다. 쪽 계산은 pageSlice 한 곳.
import type { ReactNode } from 'react'
import { btnCls, fieldBox } from './kit'

const cx = (...a: (string | false | null | undefined)[]) => a.filter(Boolean).join(' ')

export function pageCount(total: number, size: number) {
  return Math.max(Math.ceil(total / Math.max(size, 1)), 1)
}

// 지금 쪽(범위를 벗어나면 마지막 쪽으로 당김)과 그 쪽의 시작 · 끝 줄
export function pageSlice(total: number, size: number, page: number) {
  const pages = pageCount(total, size)
  const cur = Math.min(Math.max(page, 1), pages)
  const start = (cur - 1) * size
  return { pages, cur, start, end: Math.min(start + size, total) }
}

// 쪽 번호 줄: 1 … 4 5 [6] 7 8 … 20 (0 = 줄임표)
function numbers(cur: number, pages: number): number[] {
  if (pages <= 9) return Array.from({ length: pages }, (_, i) => i + 1)
  const out: number[] = [1]
  const lo = Math.max(2, Math.min(cur - 2, pages - 5))
  const hi = Math.min(pages - 1, Math.max(cur + 2, 6))
  if (lo > 2) out.push(0)
  for (let p = lo; p <= hi; p++) out.push(p)
  if (hi < pages - 1) out.push(0)
  out.push(pages)
  return out
}

export default function Pager({ page, total, pageSize, unit = '건', onPage, sizes, onSize, note, className }: {
  page: number
  total: number
  pageSize: number
  unit?: string                       // 곳 · 명 · 건
  onPage: (page: number) => void
  sizes?: number[]                    // 한 쪽 줄 수 고르기(주면 보인다)
  onSize?: (size: number) => void
  note?: ReactNode                    // 건수 옆 덧붙임
  className?: string
}) {
  const { pages, cur, start, end } = pageSlice(total, pageSize, page)
  const numBtn = (on: boolean) => cx(
    'min-w-[2rem] px-2 py-1 rounded-lg text-xs tabular-nums border',
    on ? 'bg-slate-900 border-slate-900 text-white font-bold' : 'bg-white border-slate-400 text-slate-800 hover:bg-slate-50',
  )
  const nav = btnCls('secondary', 'sm', 'disabled:opacity-40')
  return (
    <div className={cx('flex flex-wrap items-center justify-between gap-x-4 gap-y-2 text-xs', className)}>
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-slate-600">
        <span className="tabular-nums">
          <b className="text-slate-900">{total ? `${(start + 1).toLocaleString()}–${end.toLocaleString()}` : 0}</b> / {total.toLocaleString()}{unit}
        </span>
        {note}
        {sizes && onSize && (
          <label className="flex items-center gap-1">
            한 페이지에
            <select value={pageSize} onChange={e => onSize(Number(e.target.value))} className={fieldBox({ size: 'sm', noWidth: true })}>
              {sizes.map(s => <option key={s} value={s}>{s}{unit}</option>)}
            </select>
          </label>
        )}
      </div>
      {pages > 1 && (
        <div className="flex flex-wrap items-center gap-1">
          <button type="button" className={nav} disabled={cur <= 1} onClick={() => onPage(1)}>처음</button>
          <button type="button" className={nav} disabled={cur <= 1} onClick={() => onPage(cur - 1)}>이전</button>
          {numbers(cur, pages).map((p, i) => p === 0
            ? <span key={`gap${i}`} className="px-1 text-slate-500">…</span>
            : <button key={p} type="button" className={numBtn(p === cur)} aria-current={p === cur ? 'page' : undefined} onClick={() => onPage(p)}>{p}</button>)}
          <button type="button" className={nav} disabled={cur >= pages} onClick={() => onPage(cur + 1)}>다음</button>
          <button type="button" className={nav} disabled={cur >= pages} onClick={() => onPage(pages)}>끝</button>
        </div>
      )}
    </div>
  )
}
