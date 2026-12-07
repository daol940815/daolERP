'use client'

// 선매입 문서 목록 (재고 관리 › 선매입 재고 › "선매입 문서" 보기, 2026-12-07)
// 선매입 문서는 주문내역 · 결제 확인 · 매출처 분석에 나오지 않는다 — 여기서 본다.

import { useEffect, useMemo, useState } from 'react'
import Link from 'next/link'
import { Badge, TableCard, chipCls, tbl } from '@/components/ui/kit'

const won = (n: number | null | undefined) => Math.round(Number(n) || 0).toLocaleString('ko-KR')
interface Row { id: string; order_no: string; order_date: string; vendor: string; item_summary: string; quantity: number; purchase_total: number; remaining: number; used: number; po: 'none' | 'partial' | 'full'; staff_name: string | null; canceled: boolean }
type Filter = 'all' | 'nopo' | 'left' | 'canceled'

export default function StockDocList() {
  const [rows, setRows] = useState<Row[] | null>(null)
  const [err, setErr] = useState<string | null>(null)
  const [f, setF] = useState<Filter>('all')
  useEffect(() => {
    fetch('/api/stock/docs?canceled=1').then(async r => {
      const j = await r.json()
      if (!r.ok) setErr(j.error ?? '조회 실패'); else setRows(j.rows ?? [])
    }).catch(() => setErr('조회 실패'))
  }, [])
  const live = useMemo(() => (rows ?? []).filter(r => !r.canceled), [rows])
  const shown = useMemo(() => (rows ?? []).filter(r =>
    f === 'canceled' ? r.canceled : r.canceled ? false : f === 'nopo' ? r.po !== 'full' : f === 'left' ? r.remaining > 0 : true), [rows, f])
  const PO: Record<Row['po'], { t: string; tone: 'green' | 'amber' | 'gray' }> = {
    full: { t: '발주 완료', tone: 'green' }, partial: { t: '일부 발주', tone: 'amber' }, none: { t: '발주 전', tone: 'amber' },
  }
  if (err) return <div className="px-4 py-3 bg-red-50 border border-red-200 text-red-700 text-sm rounded-lg">{err}</div>
  if (!rows) return <div className="py-8 text-center text-slate-600 text-sm">불러오는 중...</div>
  return (
    <div>
      <div className="flex items-center gap-1.5 flex-wrap mb-2">
        {([['all', '전체', live.length], ['nopo', '발주서 안 나감', live.filter(r => r.po !== 'full').length],
          ['left', '재고 남음', live.filter(r => r.remaining > 0).length], ['canceled', '취소', rows.length - live.length]] as [Filter, string, number][]).map(([k, l, n]) => (
          <button key={k} type="button" onClick={() => setF(k)} className={chipCls(f === k)}>{l} <span className="tabular-nums opacity-70">{n}</span></button>
        ))}
      </div>
      <TableCard>
        <table className={tbl.table}>
          <thead><tr>
            <th className={tbl.th}>선매입 문서</th><th className={tbl.th}>발주일</th><th className={tbl.th}>매입처</th><th className={tbl.th}>품목</th>
            <th className={tbl.thNum}>수량</th><th className={tbl.thNum}>매입합계</th><th className={tbl.thNum}>쓴 수량</th><th className={tbl.thNum}>남은 재고</th>
            <th className={tbl.th}>발주서</th><th className={tbl.th}>입력</th>
          </tr></thead>
          <tbody>
            {!shown.length && <tr><td colSpan={10} className={tbl.empty}>선매입 문서가 없습니다. 위쪽 [+ 선매입 발주]로 만듭니다.</td></tr>}
            {shown.map(r => (
              <tr key={r.id} className={`${tbl.tr} ${r.canceled ? 'text-slate-500' : ''}`}>
                <td className={tbl.td}><Link href={`/orders/stock/doc/${r.id}`} className="text-blue-700 hover:underline tabular-nums">{r.order_no}</Link></td>
                <td className={tbl.td}>{r.order_date}</td>
                <td className={tbl.td}>{r.vendor}</td>
                <td className={tbl.td}>{r.item_summary}</td>
                <td className={tbl.tdNum}>{won(r.quantity)}</td>
                <td className={tbl.tdNum}>{won(r.purchase_total)}</td>
                <td className={tbl.tdNum}>{won(r.used)}</td>
                <td className={`${tbl.tdNum} font-semibold`}>{won(r.remaining)}</td>
                <td className={tbl.td}>{r.canceled ? <Badge tone="red">취소</Badge> : <Badge tone={PO[r.po].tone}>{PO[r.po].t}</Badge>}</td>
                <td className={tbl.td}>{r.staff_name ?? '-'}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </TableCard>
      <p className="mt-2 text-xs text-slate-600">발주서 안 나감 = 문서는 만들었지만 발주서를 아직 발송하지 않은 것. 문서를 눌러 발주 칸에서 발주서를 작성 · 발송합니다.</p>
    </div>
  )
}
