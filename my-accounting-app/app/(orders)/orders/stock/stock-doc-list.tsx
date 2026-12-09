'use client'

// 재고 관리 › 선매입 발주 탭 = 선매입 문서 목록 (2026-12-07 보기 칩 → 2026-12-09 별도 탭 · 첫 탭)
// 고치고 취소하는 대상은 "문서"다. 선매입 재고 탭은 이 문서들에서 계산된 결과라 거기서는 고치지 않는다.
// 선매입 문서는 주문내역 · 결제 확인 · 매출처 분석에 나오지 않는다 — 여기서 본다.

import { useCallback, useEffect, useMemo, useState } from 'react'
import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { Badge, TableCard, btnCls, chipCls, tbl } from '@/components/ui/kit'
import type { ShipInput } from '@/lib/ship-address'
import StockDocDialog, { draftFromDoc, type StockDocDraft } from './stock-doc-dialog'
import StockDocCancelDialog, { type StockDocCancelCheck } from './stock-doc-cancel'

const won = (n: number | null | undefined) => Math.round(Number(n) || 0).toLocaleString('ko-KR')
interface Row { id: string; order_no: string; order_date: string; vendor: string; item_summary: string; quantity: number; purchase_total: number; remaining: number; used: number; po: 'none' | 'partial' | 'full'; staff_name: string | null; canceled: boolean }
type Filter = 'all' | 'nopo' | 'left' | 'canceled'

export default function StockDocList() {
  const router = useRouter()
  const [rows, setRows] = useState<Row[] | null>(null)
  const [meta, setMeta] = useState<{ today: string; last_ship: ShipInput | null; can_edit: boolean } | null>(null)
  const [err, setErr] = useState<string | null>(null)
  const [msg, setMsg] = useState<string | null>(null)
  const [f, setF] = useState<Filter>('all')
  const [q, setQ] = useState('')
  const [buying, setBuying] = useState(false)                                                    // 새 선매입 발주 창
  const [editing, setEditing] = useState<{ id: string; draft: StockDocDraft; today: string } | null>(null)
  const [canceling, setCanceling] = useState<{ id: string; no: string; check: StockDocCancelCheck } | null>(null)
  const [opening, setOpening] = useState<string | null>(null)                                    // 상세를 불러오는 중인 문서

  const load = useCallback(async () => {
    try {
      const r = await fetch('/api/stock/docs?canceled=1')
      const j = await r.json()
      if (!r.ok) { setErr(j.error ?? '조회 실패'); return }
      setRows(j.rows ?? []); setMeta({ today: j.today, last_ship: j.last_ship ?? null, can_edit: !!j.can_edit })
    } catch { setErr('조회 실패') }
  }, [])
  useEffect(() => { load() }, [load])

  // [수정] · [취소]는 문서 상세를 불러와 같은 창을 연다(문서 상세 화면과 같은 창)
  const openDoc = async (r: Row, what: 'edit' | 'cancel') => {
    setOpening(r.id); setErr(null); setMsg(null)
    try {
      const res = await fetch(`/api/stock/docs/${r.id}`)
      const j = await res.json()
      if (!res.ok) { setErr(j.error ?? '조회 실패'); return }
      if (what === 'edit') setEditing({ id: r.id, draft: draftFromDoc(j.order, j.items), today: j.today })
      else setCanceling({ id: r.id, no: r.order_no, check: j.cancel_check })
    } catch { setErr('조회 실패') } finally { setOpening(null) }
  }

  const live = useMemo(() => (rows ?? []).filter(r => !r.canceled), [rows])
  const shown = useMemo(() => {
    const t = q.trim().toLowerCase()
    return (rows ?? []).filter(r =>
      (f === 'canceled' ? r.canceled : r.canceled ? false : f === 'nopo' ? r.po !== 'full' : f === 'left' ? r.remaining > 0 : true)
      && (!t || [r.order_no, r.vendor, r.item_summary, r.staff_name].some(v => (v ?? '').toLowerCase().includes(t))))
  }, [rows, f, q])
  const PO: Record<Row['po'], { t: string; tone: 'green' | 'amber' | 'gray' }> = {
    full: { t: '발주 완료', tone: 'green' }, partial: { t: '일부 발주', tone: 'amber' }, none: { t: '발주 전', tone: 'amber' },
  }
  const canEdit = !!meta?.can_edit

  return (
    <div>
      <div className="flex items-start gap-3 flex-wrap mb-3">
        <div className="flex-1 min-w-[18rem] px-4 py-2.5 bg-blue-50 border border-blue-200 text-blue-900 text-[0.8125rem] rounded-lg">
          <b>선매입 문서 목록</b> — 미리 사 두려고 매입처에 낸 발주 한 건이 문서 한 장(S…)입니다. 수량 · 매입가를 <b>고치거나 취소하는 곳은 여기</b>입니다(각 줄 [수정] · [취소], 문서번호를 누르면 상세 · 발주서).
          품목별로 몇 개 남았는지는 <Link href="/orders/stock?tab=pre" className="underline font-semibold">선매입 재고</Link> 탭에서 봅니다 — 그 탭은 문서에서 자동으로 계산된 결과라 거기서는 고치지 않습니다.
        </div>
        {canEdit && meta && <button type="button" onClick={() => setBuying(true)} className={btnCls('primary', 'md')}>+ 선매입 발주</button>}
      </div>

      {msg && <div className="mb-3 px-4 py-2.5 bg-emerald-50 border border-emerald-200 text-emerald-800 text-sm rounded-lg">{msg}</div>}
      {err && <div className="mb-3 px-4 py-2.5 bg-red-50 border border-red-200 text-red-700 text-sm rounded-lg">{err}</div>}
      {!rows && !err && <div className="py-8 text-center text-slate-600 text-sm">불러오는 중...</div>}

      {rows && <>
        <div className="flex items-center gap-1.5 flex-wrap mb-2">
          <input value={q} onChange={e => setQ(e.target.value)} placeholder="문서번호 · 매입처 · 품목 · 입력자 검색"
            className="border border-slate-400 rounded-lg px-3 py-1.5 text-[0.8125rem] w-64 mr-1" />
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
              <th className={tbl.th}>발주서</th><th className={tbl.th}>입력</th>{canEdit && <th className={tbl.th}>작업</th>}
            </tr></thead>
            <tbody>
              {!shown.length && <tr><td colSpan={canEdit ? 11 : 10} className={tbl.empty}>{rows.length ? '조건에 맞는 문서가 없습니다.' : '선매입 문서가 없습니다. 오른쪽 위 [+ 선매입 발주]로 만듭니다.'}</td></tr>}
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
                  {canEdit && (
                    <td className={`${tbl.td} whitespace-nowrap`}>
                      {r.canceled ? <span className="text-slate-500">-</span> : <span className="inline-flex gap-1">
                        <button type="button" disabled={opening === r.id} onClick={() => openDoc(r, 'edit')} className={btnCls('secondary', 'sm')}
                          title="수량 · 매입가 · 품목 고치기(일부 취소 = 수량 줄이기). 발주서가 있으면 발주서에 '주문 수정됨'이 떠서 수정본을 보냅니다">수정</button>
                        <button type="button" disabled={opening === r.id} onClick={() => openDoc(r, 'cancel')} className={btnCls('danger', 'sm')}
                          title={r.used > 0 ? '고객 주문이 이 문서의 재고를 쓰고 있어 그 사용을 먼저 취소해야 합니다 — 눌러서 쓴 곳을 확인' : '문서 취소(사유 필수, 이력은 남음)'}>취소</button>
                      </span>}
                    </td>
                  )}
                </tr>
              ))}
            </tbody>
          </table>
        </TableCard>
        <p className="mt-2 text-xs text-slate-600">
          삭제 대신 취소 — 문서는 지우지 않고 취소 이력으로 남습니다(&apos;취소&apos; 칩). 취소하면 그 문서의 재고와 매입처에 줄 돈이 함께 빠집니다.
          발주서 안 나감 = 문서는 만들었지만 발주서를 아직 발송하지 않은 것 — 문서번호를 눌러 발주 칸에서 발주서를 작성 · 발송합니다.
        </p>
      </>}

      {buying && meta && (
        <StockDocDialog today={meta.today} lastShip={meta.last_ship} onClose={() => setBuying(false)}
          onSaved={id => { setBuying(false); router.push(`/orders/stock/doc/${id}`) }} />
      )}
      {editing && (
        <StockDocDialog docId={editing.id} initial={editing.draft} today={editing.today} onClose={() => setEditing(null)}
          onSaved={() => { setEditing(null); setMsg('선매입 문서를 고쳤습니다. 발주서가 있었다면 문서 상세 발주 칸에서 수정본을 보내 주세요.'); load() }} />
      )}
      {canceling && (
        <StockDocCancelDialog docId={canceling.id} orderNo={canceling.no} check={canceling.check} onClose={() => setCanceling(null)}
          onDone={() => { const no = canceling.no; setCanceling(null); setMsg(`선매입 문서 ${no}를 취소했습니다.`); load() }} />
      )}
    </div>
  )
}
