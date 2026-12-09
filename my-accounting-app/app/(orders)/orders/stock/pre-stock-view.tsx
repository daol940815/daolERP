'use client'

// 재고 관리 › 선매입 재고 탭 (1400 — 시안 ③ · ④)
// 입고분(선매입 입고 행)마다 남은 수량 · 단가가 쌓이고, 재고 출고 행이 먼저 들어온 입고분부터 가져간다(선입선출).
// 재고 = 입고 − 출고 ± 조정 (저장하지 않고 계산). 품명을 누르면 품목 원장, 주문번호를 누르면 주문 상세.

import { Fragment, useCallback, useEffect, useMemo, useState } from 'react'
import Link from 'next/link'
import { STOCK_VAT_NOTE } from '@/lib/stock-cost'
import { useRouter } from 'next/navigation'
import StockDocDialog from './stock-doc-dialog'
import StockDocList from './stock-doc-list'
import { orderHref } from '@/lib/stock-doc-no'

import { btnCls, chipCls, fieldBox, kpiLabelCls } from '@/components/ui/kit'
const won = (n: number | null | undefined) => Math.round(n ?? 0).toLocaleString('ko-KR')
const mmdd = (d: string | null) => (d ? d.slice(5).replace('-', '/') : '-')

interface LotRow { key: string; order_id: string | null; order_no: string | null; line_no: number | null; date: string; quantity: number; unit_cost: number; remaining: number; adjust: boolean; vendor?: string | null }
interface Row {
  product_id: string; item_code: string | null; item_name: string; purchase_vendor_name: string | null; vendors?: string[]
  in_qty: number; out_qty: number; adj_qty: number; stock: number; value: number; avg_cost: number
  oldest_date: string | null; oldest_days: number | null
  last_take: { take_date: string; counted_qty: number; computed_qty: number } | null
  lots: LotRow[]
}
interface Overview {
  asof: string; today: string; old_days: number; rows: Row[]; can_edit?: boolean
  kpi: { products_with_stock: number; products_total: number; value: number; month_in: number; month_in_count: number; month_out_cost: number; month_out_count: number; old: number; pending_out: number }
  migration1400?: boolean; error?: string
}
interface LedgerLine {
  date: string; kind: 'in' | 'out' | 'adjust'; order_id: string | null; order_no: string | null; line_no: number | null
  party: string; purpose: string; quantity: number; unit_cost: number; amount: number; lot: string; staff: string | null; balance: number
}

type Chip = 'stock' | 'zero' | 'old' | 'all'
const CHIPS: { key: Chip; label: string }[] = [
  { key: 'stock', label: '재고 있음' }, { key: 'zero', label: '재고 0' }, { key: 'old', label: '오래된 재고' }, { key: 'all', label: '전체' },
]

export default function PreStockView({ asof: asofParam, productId }: { asof: string | null; productId: string | null }) {
  const [asof, setAsof] = useState<string>(asofParam ?? '')
  const [data, setData] = useState<Overview | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [q, setQ] = useState('')
  const [chip, setChip] = useState<Chip>('stock')
  const [open, setOpen] = useState<Set<string>>(new Set())
  const [ledgerOf, setLedgerOf] = useState<string | null>(productId)
  const [taking, setTaking] = useState(false)   // 실사 입력 창
  const [takeMsg, setTakeMsg] = useState<string | null>(null)
  const [view, setView] = useState<'items' | 'docs'>('items')   // 품목별 재고 | 선매입 문서 (2026-12-07)
  const [buying, setBuying] = useState(false)                   // 선매입 발주 창
  const router = useRouter()

  const load = useCallback(async () => {
    setLoading(true); setError(null)
    try {
      const res = await fetch(`/api/stock${asof ? `?asof=${asof}` : ''}`)
      const j = await res.json()
      if (!res.ok) throw new Error(j.error ?? '조회 실패')
      setData(j)
      if (j.migration1400 === false) setError(j.error)
    } catch (e) { setError(e instanceof Error ? e.message : '조회 실패') }
    setLoading(false)
  }, [asof])
  useEffect(() => { load() }, [load])

  const rows = useMemo(() => {
    const all = data?.rows ?? []
    const t = q.trim().toLowerCase()
    return all.filter(r => {
      if (chip === 'stock' && r.stock <= 0) return false
      if (chip === 'zero' && r.stock !== 0) return false
      if (chip === 'old' && !(r.stock > 0 && (r.oldest_days ?? 0) > (data?.old_days ?? 90))) return false
      if (!t) return true
      return [r.item_code, r.item_name, r.purchase_vendor_name, ...(r.vendors ?? [])].some(v => (v ?? '').toLowerCase().includes(t))
    })
  }, [data, q, chip])
  const chipCount = (c: Chip) => (data?.rows ?? []).filter(r =>
    c === 'stock' ? r.stock > 0 : c === 'zero' ? r.stock === 0 : c === 'old' ? r.stock > 0 && (r.oldest_days ?? 0) > (data?.old_days ?? 90) : true).length

  const k = data?.kpi
  const isPast = !!data && data.asof !== data.today
  const yearEnd = !!data && data.asof.endsWith('-12-31')
  const toggle = (id: string) => setOpen(prev => { const n = new Set(prev); if (n.has(id)) n.delete(id); else n.add(id); return n })

  const card = 'text-left bg-white rounded-xl px-3.5 py-2.5 border'   // 요약 카드 바탕(테두리 색은 아래에서 선택 여부로 붙임) — kit kpiCls 와 같은 모양
  return (
    <div>
      <div className="flex items-center gap-2 flex-wrap mb-3 text-[0.8125rem]">
        <label className="text-slate-600">기준일</label>
        <input type="date" value={asof || data?.today || ''} onChange={e => setAsof(e.target.value)}
          className="border border-slate-300 rounded-lg px-2 py-1 text-[0.8125rem]" />
        {asof && <button type="button" onClick={() => setAsof('')} className="text-slate-600 underline">오늘로</button>}
        {isPast && <span className="text-amber-700">{data!.asof} 말 기준 재고입니다{yearEnd ? ' — 연말 재고(세무사에게 넘길 기말 재고자산)' : ''}.</span>}
        <span className="ml-auto text-slate-500 text-xs">선매입은 [+ 선매입 발주]로, 고객 주문에서 꺼내 쓸 때는 주문 품목 행 &quot;재고&quot; 칸 · 발주 칸에서</span>
        {data?.can_edit && (data?.rows.length ?? 0) > 0 && (
          <button type="button" onClick={() => { setTaking(true); setTakeMsg(null) }}
            className="px-3 py-1.5 border border-slate-400 bg-white rounded-lg text-[0.8125rem] font-semibold text-slate-800 hover:bg-slate-50">실사 입력</button>
        )}
        {data?.can_edit && <button type="button" onClick={() => setBuying(true)} className={btnCls('primary', 'md')}>+ 선매입 발주</button>}
      </div>

      {buying && data && (
        <StockDocDialog today={data.today} onClose={() => setBuying(false)}
          onSaved={id => { setBuying(false); router.push(`/orders/stock/doc/${id}`) }} />
      )}
      {takeMsg && <div className="mb-3 px-4 py-2.5 bg-emerald-50 border border-emerald-200 text-emerald-800 text-sm rounded-lg">{takeMsg}</div>}
      {taking && data && (
        <StocktakeDialog rows={data.rows} today={data.today} onClose={() => setTaking(false)}
          onDone={msg => { setTaking(false); setTakeMsg(msg); load() }} />
      )}
      {error && <div className="mb-3 px-4 py-2.5 bg-amber-50 border border-amber-200 text-amber-800 text-sm rounded-lg">{error}</div>}

      {k && (
        <div className="grid grid-cols-2 md:grid-cols-5 gap-2.5 mb-3">
          <button type="button" onClick={() => setChip('stock')} className={`${card} ${chip === 'stock' ? 'border-slate-900' : 'border-slate-300'}`}>
            <div className={kpiLabelCls}>재고 있는 품목</div>
            <div className="text-xl font-extrabold tabular-nums">{won(k.products_with_stock)}<span className="text-xs font-normal text-slate-500 ml-1">/ 전체 {won(k.products_total)}</span></div>
          </button>
          <div className={`${card} border-slate-300`} title={`남은 입고분 × 입고 단가(부가세 포함). 월별 손익에서는 공급가액 — ${STOCK_VAT_NOTE}`}>
            <div className={kpiLabelCls}>재고 금액{yearEnd ? ' (연말 재고)' : ''}</div>
            <div className="text-xl font-extrabold tabular-nums">{won(k.value)}</div>
          </div>
          <div className={`${card} border-slate-300`}>
            <div className={kpiLabelCls}>{data!.asof.slice(5, 7)}월 입고</div>
            <div className="text-xl font-extrabold tabular-nums">{won(k.month_in)}<span className="text-xs font-normal text-slate-500 ml-1">{k.month_in_count}건</span></div>
          </div>
          <div className={`${card} border-slate-300`}>
            <div className={kpiLabelCls}>{data!.asof.slice(5, 7)}월 출고 원가</div>
            <div className="text-xl font-extrabold tabular-nums">{won(k.month_out_cost)}<span className="text-xs font-normal text-slate-500 ml-1">{k.month_out_count}건</span></div>
          </div>
          <button type="button" onClick={() => setChip('old')} className={`${card} ${chip === 'old' ? 'border-slate-900' : 'border-slate-300'}`}>
            <div className={kpiLabelCls}>오래된 재고</div>
            <div className={`text-xl font-extrabold tabular-nums ${k.old > 0 ? 'text-amber-700' : ''}`}>{won(k.old)}<span className="text-xs font-normal text-slate-500 ml-1">입고 후 {data!.old_days}일 넘게</span></div>
          </button>
        </div>
      )}
      {k && k.pending_out > 0 && (
        <div className="mb-3 px-4 py-2 bg-red-50 border border-red-200 text-red-700 text-[0.8125rem] rounded-lg">
          재고 원가가 배정되지 않은 재고 출고 행이 {k.pending_out}건 있습니다(저장 때 재고가 모자랐음). 주문 상세의 재고 원가 칸에 &quot;미배정&quot;으로 보입니다 — 입고를 먼저 넣었는지 확인해 주세요.
        </div>
      )}

      <div className="flex items-center gap-1.5 mb-2">
        <button type="button" onClick={() => setView('items')} className={chipCls(view === 'items')}>품목별 재고</button>
        <button type="button" onClick={() => setView('docs')} className={chipCls(view === 'docs')}>선매입 문서</button>
      </div>
      {view === 'docs' && <StockDocList />}
      <div className={view === 'docs' ? 'hidden' : ''}>
      <div className="flex items-center gap-2 flex-wrap mb-2">
        <input value={q} onChange={e => setQ(e.target.value)} placeholder="품번 · 품명 · 매입처 검색"
          className="border border-slate-300 rounded-lg px-3 py-1.5 text-[0.8125rem] w-64" />
        {CHIPS.map(c => (
          <button key={c.key} type="button" onClick={() => setChip(c.key)}
            className={chipCls(chip === c.key)}>
            {c.label} <span className="tabular-nums opacity-70">{chipCount(c.key)}</span>
          </button>
        ))}
      </div>

      <div className="bg-white border border-slate-300 rounded-xl overflow-x-auto">
        <table className="w-full text-[0.8125rem] min-w-[60rem]">
          <thead>
            <tr className="bg-slate-50 text-slate-600 border-b border-slate-300">
              <th className="py-2 px-2.5 text-left font-medium">품번</th>
              <th className="py-2 px-2.5 text-left font-medium">품명</th>
              <th className="py-2 px-2.5 text-left font-medium">매입처</th>
              <th className="py-2 px-2.5 text-right font-medium">입고 누계</th>
              <th className="py-2 px-2.5 text-right font-medium">출고 누계</th>
              <th className="py-2 px-2.5 text-right font-medium">조정</th>
              <th className="py-2 px-2.5 text-right font-medium">재고</th>
              <th className="py-2 px-2.5 text-right font-medium">평균 단가</th>
              <th className="py-2 px-2.5 text-right font-medium">재고 금액</th>
              <th className="py-2 px-2.5 text-left font-medium">가장 오래된 입고</th>
              <th className="py-2 px-2.5 text-left font-medium">최근 실사</th>
            </tr>
          </thead>
          <tbody>
            {loading && <tr><td colSpan={11} className="py-8 text-center text-slate-500">불러오는 중...</td></tr>}
            {!loading && !rows.length && (
              <tr><td colSpan={11} className="py-8 text-center text-slate-500">
                {(data?.rows.length ?? 0) === 0 ? '선매입 입고 행이 아직 없습니다 — 주문 입력에서 품목 행의 재고 칸을 &quot;선매입 입고&quot;로 저장하면 여기에 쌓입니다.' : '조건에 맞는 품목이 없습니다.'}
              </td></tr>
            )}
            {!loading && rows.map(r => {
              const old = r.stock > 0 && (r.oldest_days ?? 0) > (data?.old_days ?? 90)
              const live = r.lots.filter(l => l.remaining > 0)
              const take = r.last_take
              return (
                <Fragment key={r.product_id}>
                  <tr className="border-b border-slate-200 hover:bg-slate-50/60">
                    <td className="py-2 px-2.5 tabular-nums text-slate-600">{r.item_code ?? '-'}</td>
                    <td className="py-2 px-2.5">
                      <button type="button" onClick={() => setLedgerOf(r.product_id)} className="font-medium text-slate-900 hover:underline text-left">{r.item_name}</button>
                      {r.lots.length > 0 && (
                        <button type="button" onClick={() => toggle(r.product_id)} className="ml-2 text-xs text-slate-500 hover:text-slate-800">
                          입고분 {r.lots.length} {open.has(r.product_id) ? '접기' : '보기'}
                        </button>
                      )}
                    </td>
                    <td className="py-2 px-2.5 text-slate-700" title="입고분을 실제로 산 매입처 — 품목 관리 매입처와 다를 수 있습니다">{r.vendors?.length ? r.vendors.join(' · ') : (r.purchase_vendor_name ?? '-')}</td>
                    <td className="py-2 px-2.5 text-right tabular-nums">{won(r.in_qty)}</td>
                    <td className="py-2 px-2.5 text-right tabular-nums">{won(r.out_qty)}</td>
                    <td className={`py-2 px-2.5 text-right tabular-nums ${r.adj_qty < 0 ? 'text-red-600' : ''}`}>{r.adj_qty ? (r.adj_qty > 0 ? `+${won(r.adj_qty)}` : won(r.adj_qty)) : '0'}</td>
                    <td className="py-2 px-2.5 text-right tabular-nums font-bold">{won(r.stock)}</td>
                    <td className="py-2 px-2.5 text-right tabular-nums">{r.stock > 0 ? won(r.avg_cost) : '-'}</td>
                    <td className="py-2 px-2.5 text-right tabular-nums font-semibold">{won(r.value)}</td>
                    <td className={`py-2 px-2.5 tabular-nums ${old ? 'text-amber-700 font-semibold' : 'text-slate-700'}`}>
                      {r.oldest_date ? `${mmdd(r.oldest_date)} (${r.oldest_days}일)` : '-'}
                    </td>
                    <td className="py-2 px-2.5 text-slate-700">
                      {take ? `${mmdd(take.take_date)} · ${take.counted_qty === take.computed_qty ? '일치' : `${take.counted_qty - take.computed_qty > 0 ? '+' : ''}${take.counted_qty - take.computed_qty}`}` : '없음'}
                    </td>
                  </tr>
                  {open.has(r.product_id) && (
                    <tr className="border-b border-slate-200 bg-slate-50/60">
                      <td />
                      <td colSpan={10} className="py-1.5 px-2.5 text-xs text-slate-700">
                        {r.lots.map((l, i) => (
                          <span key={l.key}>
                            {i > 0 && <span className="text-slate-400 mx-1.5">|</span>}
                            {l.order_id
                              ? <><Link href={orderHref(l.order_id, l.order_no)} className="text-blue-700 hover:underline tabular-nums">{l.order_no}{l.line_no ? ` #${l.line_no}` : ''}</Link>{l.vendor ? <span className="text-slate-600"> {l.vendor}</span> : null}</>
                              : <span>조정</span>}
                            {' '}<span className="tabular-nums">{mmdd(l.date)} · {won(l.quantity)}개 × {won(l.unit_cost)} · 남음 {won(l.remaining)}</span>
                          </span>
                        ))}
                        {live.length > 0 && <span className="ml-2 text-teal-700">· 다음 출고는 {mmdd(live[0].date)}분 {won(live[0].remaining)}개부터</span>}
                      </td>
                    </tr>
                  )}
                </Fragment>
              )
            })}
          </tbody>
          {!loading && rows.length > 0 && (
            <tfoot>
              <tr className="bg-slate-50 font-bold border-t-2 border-slate-300">
                <td className="py-2 px-2.5" colSpan={6}>합계 ({rows.length}품목)</td>
                <td className="py-2 px-2.5 text-right tabular-nums">{won(rows.reduce((s, r) => s + r.stock, 0))}</td>
                <td />
                <td className="py-2 px-2.5 text-right tabular-nums">{won(rows.reduce((s, r) => s + r.value, 0))}</td>
                <td colSpan={2} />
              </tr>
            </tfoot>
          )}
        </table>
      </div>
      <p className="mt-2 text-xs text-slate-500 leading-relaxed">
        · 재고 금액 = 남은 입고분 수량 × 각 입고 단가(입고 행 매입합계 ÷ 수량, 부가세 포함). 세무사 자료가 오기 전 내부 확인용 기말 재고 금액으로도 씁니다.<br />
        · 기존에 배송종류 &quot;샘플&quot;로 넣은 선매입 건은 기초재고를 넣기 전까지 여기에 나오지 않습니다(확인 중).
      </p>
      </div>

      {ledgerOf && <Ledger productId={ledgerOf} asof={data?.asof ?? null} onClose={() => setLedgerOf(null)} />}
    </div>
  )
}

// 품목 원장 (시안 ④) — 입고 · 출고 · 조정이 모두 원본으로 이어진다
function Ledger({ productId, asof, onClose }: { productId: string; asof: string | null; onClose: () => void }) {
  const [d, setD] = useState<{ product: { item_code: string | null; item_name: string } | null; lines: LedgerLine[]; stock: number } | null>(null)
  const [err, setErr] = useState<string | null>(null)
  useEffect(() => {
    setD(null); setErr(null)
    fetch(`/api/stock/ledger?product_id=${productId}`).then(async r => {
      const j = await r.json()
      if (!r.ok) setErr(j.error ?? '조회 실패'); else setD(j)
    }).catch(() => setErr('조회 실패'))
  }, [productId])
  const KIND: Record<string, { label: string; cls: string }> = {
    in: { label: '입고', cls: 'text-violet-700' }, out: { label: '출고', cls: 'text-teal-700' }, adjust: { label: '조정', cls: 'text-amber-700' },
  }
  return (
    <div className="mt-4 bg-white border border-slate-300 rounded-xl">
      <div className="flex items-center gap-3 px-4 py-2.5 border-b border-slate-200">
        <div className="text-sm font-bold text-slate-900">품목 원장</div>
        {d?.product && <span className="text-[0.8125rem] text-slate-700">{d.product.item_name} <span className="text-slate-500 tabular-nums">{d.product.item_code ?? ''}</span> · 재고 <b className="tabular-nums">{won(d.stock)}</b></span>}
        <button type="button" onClick={onClose} className="ml-auto text-xs text-slate-600 hover:text-slate-900">닫기</button>
      </div>
      {err && <div className="px-4 py-3 text-sm text-red-600">{err}</div>}
      {!d && !err && <div className="px-4 py-6 text-center text-slate-500 text-sm">불러오는 중...</div>}
      {d && (
        <div className="overflow-x-auto">
          <table className="w-full text-[0.8125rem] min-w-[56rem]">
            <thead>
              <tr className="bg-slate-50 text-slate-600 border-b border-slate-300">
                <th className="py-1.5 px-2.5 text-left font-medium">날짜</th>
                <th className="py-1.5 px-2.5 text-left font-medium">구분</th>
                <th className="py-1.5 px-2.5 text-left font-medium">원본</th>
                <th className="py-1.5 px-2.5 text-left font-medium">매출처 · 사용처</th>
                <th className="py-1.5 px-2.5 text-left font-medium">용도</th>
                <th className="py-1.5 px-2.5 text-right font-medium">수량</th>
                <th className="py-1.5 px-2.5 text-right font-medium">단가</th>
                <th className="py-1.5 px-2.5 text-right font-medium">금액</th>
                <th className="py-1.5 px-2.5 text-left font-medium">입고분</th>
                <th className="py-1.5 px-2.5 text-right font-medium">재고</th>
                <th className="py-1.5 px-2.5 text-left font-medium">입력</th>
              </tr>
            </thead>
            <tbody>
              {!d.lines.length && <tr><td colSpan={11} className="py-6 text-center text-slate-500">기록이 없습니다.</td></tr>}
              {d.lines.map((l, i) => (
                <tr key={i} className={`border-b border-slate-200 ${asof && l.date > asof ? 'text-slate-500' : ''}`}>
                  <td className="py-1.5 px-2.5 tabular-nums">{mmdd(l.date)}</td>
                  <td className={`py-1.5 px-2.5 font-medium ${KIND[l.kind].cls}`}>{KIND[l.kind].label}</td>
                  <td className="py-1.5 px-2.5 tabular-nums">
                    {l.order_id ? <Link href={orderHref(l.order_id, l.order_no)} className="text-blue-700 hover:underline">{l.order_no}{l.line_no ? ` #${l.line_no}` : ''}</Link> : '조정 기록'}
                  </td>
                  <td className="py-1.5 px-2.5">{l.party || '-'}</td>
                  <td className="py-1.5 px-2.5">{l.purpose || '-'}</td>
                  <td className={`py-1.5 px-2.5 text-right tabular-nums ${l.quantity < 0 ? 'text-red-600' : ''}`}>{l.quantity > 0 ? `+${won(l.quantity)}` : won(l.quantity)}</td>
                  <td className="py-1.5 px-2.5 text-right tabular-nums">{won(l.unit_cost)}</td>
                  <td className="py-1.5 px-2.5 text-right tabular-nums">{won(Math.abs(l.amount))}</td>
                  <td className="py-1.5 px-2.5">{l.lot}</td>
                  <td className="py-1.5 px-2.5 text-right tabular-nums font-semibold">{won(l.balance)}</td>
                  <td className="py-1.5 px-2.5 text-slate-600">{l.staff ?? '-'}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <p className="px-4 py-2 text-xs text-slate-500">용도: 판매(배송종류 지점 · 개별) / 샘플(배송종류 샘플) — 주문 행에서 자동으로 정해집니다. 출고 한 행이 두 입고분에 걸치면 두 줄로 나뉩니다.</p>
        </div>
      )}
    </div>
  )
}

// 실사 입력 (2차) — 실제로 센 수량을 넣으면 그날 말 전산 재고와 비교해 남긴다. 차이는 확인 필요 탭에서 조정 기록.
function StocktakeDialog({ rows, today, onClose, onDone }: { rows: Row[]; today: string; onClose: () => void; onDone: (msg: string) => void }) {
  const [pid, setPid] = useState('')
  const [date, setDate] = useState(today)
  const [qty, setQty] = useState('')
  const [note, setNote] = useState('')
  const [err, setErr] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)
  const save = async () => {
    setErr(null)
    if (!pid) { setErr('품목을 골라 주세요.'); return }
    if (qty.trim() === '' || !/^\d+$/.test(qty.trim())) { setErr('실사 수량은 0 이상의 숫자로 적어 주세요.'); return }
    setSaving(true)
    try {
      const r = await fetch('/api/stock/stocktakes', { method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ product_id: pid, take_date: date, counted_qty: Number(qty), note }) })
      const j = await r.json()
      if (!r.ok) throw new Error(j.error ?? '저장 실패')
      const name = rows.find(x => x.product_id === pid)?.item_name ?? ''
      onDone(j.diff === 0 ? `${name} 실사 저장 — 전산 재고 ${won(j.computed)}개와 일치합니다.`
        : `${name} 실사 저장 — 전산 ${won(j.computed)}개, 차이 ${j.diff > 0 ? '+' : ''}${j.diff}개. 확인 필요 탭에서 조정 기록을 남겨 주세요.`)
    } catch (e) { setErr(e instanceof Error ? e.message : '저장 실패') }
    setSaving(false)
  }
  const field = fieldBox()
  return (
    <div className="fixed inset-0 bg-slate-900/40 flex items-center justify-center z-[70] p-4" onClick={onClose}>
      <div className="bg-white rounded-xl shadow-2xl w-full max-w-md p-5" onClick={e => e.stopPropagation()}>
        <h3 className="text-base font-bold text-slate-900">선매입 재고 실사 입력</h3>
        <p className="text-xs text-slate-600 mt-1 mb-3">실제로 센 수량을 넣습니다. 전산 재고는 그날 말 기준으로 자동 계산해 함께 남깁니다. 차이는 실사 기록을 고치지 않고 확인 필요 탭에서 조정 기록으로 해소합니다.</p>
        <label className="block text-xs text-slate-600 mb-0.5">품목</label>
        <select value={pid} onChange={e => setPid(e.target.value)} className={field}>
          <option value="">품목 선택</option>
          {rows.map(r => <option key={r.product_id} value={r.product_id}>{r.item_name}{r.item_code ? ` (${r.item_code})` : ''} — 전산 {r.stock}</option>)}
        </select>
        <div className="grid grid-cols-2 gap-2 mt-2">
          <div><label className="block text-xs text-slate-600 mb-0.5">실사일</label>
            <input type="date" value={date} onChange={e => setDate(e.target.value)} className={field} /></div>
          <div><label className="block text-xs text-slate-600 mb-0.5">실사 수량</label>
            <input value={qty} onChange={e => setQty(e.target.value)} inputMode="numeric" placeholder="0" className={`${field} text-right tabular-nums`} /></div>
        </div>
        <label className="block text-xs text-slate-600 mb-0.5 mt-2">메모 (선택)</label>
        <input value={note} onChange={e => setNote(e.target.value)} className={field} />
        {err && <div className="mt-2 text-[0.8125rem] text-red-600">{err}</div>}
        <div className="flex justify-end gap-2 mt-4">
          <button type="button" onClick={onClose} className="px-3 py-1.5 border border-slate-400 rounded-lg text-sm bg-white">닫기</button>
          <button type="button" disabled={saving} onClick={save} className={btnCls('primary', 'md')}>{saving ? '저장 중...' : '저장'}</button>
        </div>
      </div>
    </div>
  )
}
