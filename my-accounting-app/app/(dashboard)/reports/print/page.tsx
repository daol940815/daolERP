'use client'

// 보고자료 출력 (docs/report-print-track.md — 2026-12-09 개설). 1차 보고서 = 일일 매출정산.
// 보고서 카드 → 조건 → A3 가로 미리보기(주문번호 = 주문 상세 새 창) → 인쇄 · PDF(브라우저 인쇄) / 엑셀. 출력물은 저장하지 않는다.

import { useCallback, useEffect, useState } from 'react'
import { Button, Card, Input, KpiCard, KpiGrid, Page, PageHeader, Select, btnCls } from '@/components/ui/kit'
import type { DailyLine, DailySalesReport, GroupBlock, Sum } from '@/lib/report-daily-sales'

type Resp = DailySalesReport & { presets: { yesterday: string; prevBiz: { from: string; to: string } }; today: string; writer: string }
type Layout = 'full' | 'summary'
const cx = (...a: (string | false | null | undefined)[]) => a.filter(Boolean).join(' ')

const won = (v: number | null | undefined) => (v == null ? '' : Math.round(v).toLocaleString('ko-KR'))
const unit = (v: number) => (Number.isInteger(v) ? v.toLocaleString('ko-KR') : v.toLocaleString('ko-KR', { maximumFractionDigits: 2 }))
const pctText = (v: number | null) => (v == null ? '-' : `${(v * 100).toFixed(1)}%`)
const marginOf = (s: { sales: number; cost: number }) => (s.sales ? (s.sales - s.cost) / Math.abs(s.sales) : null)
const DOW = ['일', '월', '화', '수', '목', '금', '토']
const dayLabel = (d: string) => { const [y, m, dd] = d.split('-').map(Number); return `${y}년 ${m}월 ${dd}일 (${DOW[new Date(y, m - 1, dd).getDay()]})` }
const shortDay = (d: string) => `${d.slice(5, 7)}-${d.slice(8)}`
const nowText = () => new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Seoul', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' }).format(new Date())

// 인쇄: A3 가로, 보고서 영역만, 머리줄은 테마 색 대신 옅은 회색(종이에 어두운 바탕이 찍히지 않게)
const PRINT_CSS = `
@media print {
  @page { size: A3 landscape; margin: 10mm; }
  html, body { background: #fff !important; height: auto !important; overflow: visible !important; }
  body * { visibility: hidden; }
  #report-print, #report-print * { visibility: visible; }
  #report-print { position: absolute; left: 0; top: 0; width: 100%; }
  #report-print .rp-paper { border: 0 !important; box-shadow: none !important; padding: 0 !important; margin: 0 !important; }
  #report-print .rp-break { break-before: page; }
  #report-print table { font-size: 9pt; }
  #report-print thead th, #report-print th { background: #eef2f6 !important; color: #0f172a !important; border-color: #64748b !important; }
  #report-print thead { display: table-header-group; }
  #report-print tr { break-inside: avoid; }
  #report-print a { color: inherit !important; text-decoration: none !important; }
  #report-print .rp-noprint { display: none !important; }
  * { -webkit-print-color-adjust: exact; print-color-adjust: exact; }
}`

const th = 'px-1.5 py-1 border border-slate-400 text-xs whitespace-nowrap'
const thN = cx(th, 'text-right')
const td = 'px-1.5 py-1 border border-slate-300 text-xs align-top'
const tdN = cx(td, 'text-right tabular-nums whitespace-nowrap')

export default function ReportPrintPage() {
  const [from, setFrom] = useState('')
  const [to, setTo] = useState('')
  const [layout, setLayout] = useState<Layout>('full')
  const [only, setOnly] = useState<string>('all')
  const [data, setData] = useState<Resp | null>(null)
  const [loading, setLoading] = useState(true)
  const [err, setErr] = useState<string | null>(null)
  const [printedAt, setPrintedAt] = useState(nowText)

  const load = useCallback(async (f: string, t: string) => {
    setLoading(true); setErr(null)
    try {
      const q = f && t ? `?from=${f}&to=${t}` : ''
      const r = await fetch(`/api/reports/print/daily-sales${q}`, { cache: 'no-store' })
      const j = await r.json()
      if (!r.ok) { setErr(j.error ?? '조회 실패'); setData(null); return }
      setData(j as Resp); setFrom(j.from); setTo(j.to); setPrintedAt(nowText())
    } catch { setErr('네트워크 오류') } finally { setLoading(false) }
  }, [])
  useEffect(() => { load('', '') }, [load])

  const pick = (f: string, t: string) => { setFrom(f); setTo(t); load(f, t) }
  const groups = (data?.groups ?? []).filter(g => only === 'all' || g.key === only)
  const period = data ? (data.from === data.to ? dayLabel(data.to) : `${dayLabel(data.from)} ~ ${dayLabel(data.to)}`) : ''
  const dayHead = data ? (data.from === data.to ? `당일 (${shortDay(data.to)})` : `기간 (${shortDay(data.from)} ~ ${shortDay(data.to)})`) : ''

  return (
    <Page>
      <style>{PRINT_CSS}</style>
      <PageHeader title="보고자료 출력" desc="보고서를 고르고 조건을 정한 뒤 미리보기에서 인쇄(PDF)하거나 엑셀로 받습니다. 출력물은 저장하지 않고 주문 원본에서 그때마다 계산합니다."
        actions={data && <>
          <a className={btnCls('secondary')} href={`/api/reports/print/daily-sales?from=${data.from}&to=${data.to}&format=xlsx`}>엑셀</a>
          <Button variant="primary" onClick={() => { setPrintedAt(nowText()); setTimeout(() => window.print(), 50) }}>인쇄 · PDF</Button>
        </>} />

      <div className="grid grid-cols-1 md:grid-cols-3 gap-2.5 mb-3">
        <div className="rounded-xl border-2 border-slate-900 bg-white px-3.5 py-2.5">
          <div className="font-bold text-slate-900">일일 매출정산</div>
          <div className="text-xs text-slate-600">상담자 묶음별 당일 · 월 누적 · 품목 명세 (A3 가로)</div>
        </div>
        <div className="rounded-xl border border-slate-300 bg-white px-3.5 py-2.5 opacity-60">
          <div className="font-bold text-slate-900">매입처 정산</div>
          <div className="text-xs text-slate-600">월 정산 · 선입금 일 정산 — 준비 중</div>
        </div>
      </div>

      <Card className="mb-3">
        <div className="flex items-end gap-2 flex-wrap">
          <label className="text-xs font-bold text-slate-700">시작일<Input type="date" value={from} onChange={e => setFrom(e.target.value)} className="mt-1 w-40" /></label>
          <label className="text-xs font-bold text-slate-700">종료일(기준일)<Input type="date" value={to} onChange={e => setTo(e.target.value)} className="mt-1 w-40" /></label>
          <Button onClick={() => load(from, to)} disabled={!from || !to || loading}>조회</Button>
          {data && <>
            <Button onClick={() => pick(data.presets.yesterday, data.presets.yesterday)}>어제</Button>
            <Button onClick={() => pick(data.presets.prevBiz.from, data.presets.prevBiz.to)} title="어제가 주말 · 공휴일이면 그 앞 근무일부터 어제까지 묶습니다(월요일 = 금 ~ 일)">전 영업일</Button>
          </>}
          <span className="flex-1" />
          <label className="text-xs font-bold text-slate-700">출력 구성
            <Select value={layout} onChange={e => setLayout(e.target.value as Layout)} className="mt-1 w-56">
              <option value="full">총괄 + 묶음 요약 + 품목 명세</option>
              <option value="summary">총괄 + 묶음 요약만</option>
            </Select>
          </label>
          <label className="text-xs font-bold text-slate-700">묶음 (명세)
            <Select value={only} onChange={e => setOnly(e.target.value)} className="mt-1 w-36">
              <option value="all">전체</option>
              {(data?.groups ?? []).map(g => <option key={g.key} value={g.key}>{g.label}</option>)}
            </Select>
          </label>
        </div>
      </Card>

      {err && <div className="mb-3 rounded-lg border border-red-300 bg-red-50 px-3 py-2 text-sm text-red-800">{err}</div>}
      {loading && <div className="py-10 text-center text-sm text-slate-600">불러오는 중…</div>}

      {data && !loading && <>
        <KpiGrid cols={5}>
          <KpiCard label={data.from === data.to ? '당일 매출' : '기간 매출'} value={won(data.day.sales)} sub={`${data.day.count}줄`} />
          <KpiCard label="이익 · 마진" value={won(data.day.sales - data.day.cost)} sub={pctText(marginOf(data.day))} />
          <KpiCard label="월 누적 매출" value={won(data.mtd.sales)} sub={`${shortDay(data.monthStart)} ~ ${shortDay(data.to)}`} />
          <KpiCard label="월 누적 이익 · 마진" value={won(data.mtd.sales - data.mtd.cost)} sub={pctText(marginOf(data.mtd))} />
          <KpiCard label="집계 제외 (상품권)" value={`${data.gift.count}줄`} sub={won(data.gift.sales)} />
        </KpiGrid>

        <div id="report-print" className="mt-3 space-y-4">
          {/* 1쪽 — 총괄 + 묶음 요약 */}
          <section className="rp-paper bg-white border border-slate-300 rounded-xl p-6">
            <div className="flex items-start justify-between gap-4">
              <div>
                <h2 className="text-xl font-bold text-slate-900">일일 매출정산 (매입매출현황표)</h2>
                <div className="text-sm text-slate-700 mt-1">기준일 <b>{period}</b> · 묶음: {data.groups.map(g => g.label).join(' / ')}</div>
              </div>
              <SignBox />
            </div>
            <div className="flex justify-between text-xs text-slate-700 my-3">
              <span>작성자 : {data.writer} · 출력 {printedAt}</span>
              <span>단위: 원 · 상품권 · 샘플 · 선매입 입고 제외 · 취소 · VIP · 선결제 품목 제외</span>
            </div>
            <MonthlyTable data={data} />
            <SummaryTable data={data} dayHead={dayHead} />
          </section>

          {layout === 'full' && (
            <section className="rp-paper rp-break bg-white border border-slate-300 rounded-xl p-6">
              <div className="flex justify-between text-sm mb-2">
                <b className="text-slate-900">3. 묶음별 품목 명세 · {period}</b>
                <span className="text-xs text-slate-600 rp-noprint">주문번호를 누르면 주문 상세가 새 창으로 열립니다(인쇄본엔 링크 없음).</span>
              </div>
              <DetailTable groups={groups} samples={only === 'all' ? data.samples : []} stockIn={only === 'all' ? data.stockIn : []} />
            </section>
          )}
        </div>
      </>}
    </Page>
  )
}

function SignBox() {
  return (
    <table className="border-collapse shrink-0">
      <tbody>
        <tr>
          <th rowSpan={2} className="border border-slate-500 px-1 text-xs w-7">결<br />재</th>
          {['부 장', '대 표', '대 표'].map((l, i) => <th key={i} className="border border-slate-500 px-2 py-0.5 text-xs w-20">{l}</th>)}
        </tr>
        <tr>{[0, 1, 2].map(i => <td key={i} className="border border-slate-500 h-14" />)}</tr>
      </tbody>
    </table>
  )
}

function MonthlyTable({ data }: { data: Resp }) {
  const { months, cur, prev, year } = data.monthly
  const val = (s: Sum | null, f: (s: Sum) => string) => (s ? f(s) : '')
  const rows: { label: string; f: (s: Sum) => string; src: 'cur' | 'prev' }[] = [
    { label: '매출', f: s => won(s.sales), src: 'cur' },
    { label: '매입', f: s => won(s.cost), src: 'cur' },
    { label: '이익', f: s => won(s.sales - s.cost), src: 'cur' },
    { label: '마진율', f: s => pctText(marginOf(s)), src: 'cur' },
  ]
  const prevRows: typeof rows = [
    { label: '매출', f: s => won(s.sales), src: 'prev' },
    { label: '이익', f: s => won(s.sales - s.cost), src: 'prev' },
  ]
  const mLabel = (m: number, partial: boolean) => `${m}월${partial ? ` (~${Number(data.to.slice(8))}일)` : ''}`
  const diff = (m: (typeof months)[number]) => (m.cur && m.prev ? won((m.cur.sales - m.cur.cost) - (m.prev.sales - m.prev.cost)) : '')
  return (
    <div className="mb-4">
      <div className="font-bold text-sm text-slate-900 mb-1">1. 월별 총괄</div>
      <table className="w-full border-collapse">
        <thead><tr><th className={th}>{year}년</th>{months.map(m => <th key={m.month} className={thN}>{mLabel(m.month, m.partial)}</th>)}<th className={thN}>합계</th></tr></thead>
        <tbody>
          {rows.map(r => (
            <tr key={r.label}><td className={cx(td, 'font-semibold')}>{r.label}</td>{months.map(m => <td key={m.month} className={tdN}>{val(m.cur, r.f)}</td>)}<td className={cx(tdN, 'font-bold')}>{cur.count ? r.f(cur) : ''}</td></tr>
          ))}
          <tr><th className={th}>작년 같은 기간</th>{months.map(m => <th key={m.month} className={thN}>{mLabel(m.month, m.partial)}</th>)}<th className={thN}>합계</th></tr>
          {prevRows.map(r => (
            <tr key={`p${r.label}`}><td className={cx(td, 'font-semibold')}>{r.label}</td>{months.map(m => <td key={m.month} className={tdN}>{val(m.prev, r.f)}</td>)}<td className={cx(tdN, 'font-bold')}>{prev.count ? r.f(prev) : ''}</td></tr>
          ))}
          <tr><td className={cx(td, 'font-semibold')}>이익 증감</td>{months.map(m => <td key={m.month} className={tdN}>{diff(m)}</td>)}<td className={cx(tdN, 'font-bold')}>{cur.count && prev.count ? won((cur.sales - cur.cost) - (prev.sales - prev.cost)) : ''}</td></tr>
        </tbody>
      </table>
      <p className="text-xs text-slate-600 mt-1">빈칸 = ERP 기록이 없는 달. 작년은 같은 기간({data.monthly.prevFrom} ~ {data.monthly.prevTo})의 ERP 기록입니다.</p>
    </div>
  )
}

function SummaryTable({ data, dayHead }: { data: Resp; dayHead: string }) {
  const cells = (s: Sum) => <>
    <td className={tdN}>{won(s.sales)}</td><td className={tdN}>{won(s.cost)}</td><td className={tdN}>{won(s.sales - s.cost)}</td><td className={tdN}>{pctText(marginOf(s))}</td>
  </>
  return (
    <div>
      <div className="font-bold text-sm text-slate-900 mb-1">2. 묶음별 {data.from === data.to ? '당일' : '기간'} · 월 누적</div>
      <table className="w-full border-collapse">
        <thead>
          <tr><th rowSpan={2} className={th}>묶음</th><th colSpan={4} className={cx(th, 'text-center')}>{dayHead}</th><th colSpan={4} className={cx(th, 'text-center')}>월 누적 ({shortDay(data.monthStart)} ~ {shortDay(data.to)})</th></tr>
          <tr>{['매출', '매입', '이익', '마진', '매출', '매입', '이익', '마진'].map((l, i) => <th key={i} className={thN}>{l}</th>)}</tr>
        </thead>
        <tbody>
          {data.groups.map(g => [
            <tr key={g.key}><td className={cx(td, 'font-bold')}>{g.label}</td>{cells(g.day)}{cells(g.mtd)}</tr>,
            ...((g.key === 'support' || g.key === 'etc') ? g.people.map(p => (
              <tr key={`${g.key}-${p.name}`}><td className={cx(td, 'pl-5 text-slate-700')}>{p.name}</td>{cells(p.day)}{cells(p.mtd)}</tr>
            )) : []),
          ])}
          <tr className="bg-slate-100 font-bold"><td className={td}>합계</td>{cells(data.day)}{cells(data.mtd)}</tr>
        </tbody>
      </table>
      {data.gift.count > 0 && <p className="text-xs text-slate-600 mt-1">상품권 {data.gift.count}줄 {won(data.gift.sales)}원은 집계에서 뺐습니다(명세에는 표시).</p>}
    </div>
  )
}

const COLS = ['No.', '주문번호', '매출처', '담당자', '신규', '상담자', '처리자', '품명', '수량', '할인', '판매가', '배송비', '매출합계', '매입처', '매입배송비', '매입단가', '매입합계', '이익', '마진', '비고']
const NUM_COLS = new Set([8, 9, 10, 11, 12, 14, 15, 16, 17, 18])

function DetailTable({ groups, samples, stockIn }: { groups: GroupBlock[]; samples: DailyLine[]; stockIn: DailyLine[] }) {
  const block = (title: string, lines: DailyLine[], counted: boolean) => {
    const inc = lines.filter(l => !l.flag)
    const s = inc.reduce((a, l) => ({ sales: a.sales + l.sales, cost: a.cost + l.cost }), { sales: 0, cost: 0 })
    return [
      <tr key={`h-${title}`}><td colSpan={COLS.length} className={cx(td, 'font-bold bg-slate-50')}>&lt;{title}&gt;{lines.length === 0 && <span className="font-normal text-slate-600"> — 이 기간 없음</span>}</td></tr>,
      ...lines.map((l, i) => <DetailRow key={`${title}-${i}`} no={i + 1} l={l} />),
      ...(counted && lines.length ? [
        <tr key={`s-${title}`} className="bg-slate-100 font-bold">
          <td colSpan={12} className={td}>소계 {inc.length}줄{inc.length !== lines.length ? ` (집계 제외 ${lines.length - inc.length}줄)` : ''}</td>
          <td className={tdN}>{won(s.sales)}</td><td className={td} colSpan={3} /><td className={tdN}>{won(s.cost)}</td>
          <td className={tdN}>{won(s.sales - s.cost)}</td><td className={tdN}>{pctText(marginOf(s))}</td><td className={td} />
        </tr>,
      ] : []),
    ]
  }
  return (
    <div className="overflow-x-auto">
      <table className="w-full border-collapse">
        <thead><tr>{COLS.map((c, i) => <th key={c} className={NUM_COLS.has(i) ? thN : th}>{c}</th>)}</tr></thead>
        <tbody>
          {groups.map(g => block(g.label, g.lines, true))}
          {samples.length > 0 && block('샘플 — 집계 제외', samples, false)}
          {stockIn.length > 0 && block('선매입 입고 — 집계 제외', stockIn, false)}
        </tbody>
      </table>
    </div>
  )
}

function DetailRow({ no, l }: { no: number; l: DailyLine }) {
  const muted = l.flag === 'gift'
  const money = (v: number) => (muted ? `(${won(v)})` : won(v))
  const notes = [
    l.flag === 'gift' ? '상품권 · 집계 제외' : '',
    l.qty < 0 ? '반품' : '',
    l.cost_pending ? '재고 원가 미정' : '',
    l.memo,
  ].filter(Boolean)
  return (
    <tr className={muted ? 'text-slate-500' : 'text-slate-900'}>
      <td className={td}>{no}</td>
      <td className={cx(td, 'whitespace-nowrap')}><a href={`/orders/${l.order_id}`} target="_blank" rel="noreferrer" className="tabular-nums text-blue-700 underline decoration-dotted underline-offset-2">{l.order_no}</a></td>
      <td className={td}>{l.customer}</td>
      <td className={cx(td, 'whitespace-nowrap')}>{l.manager}</td>
      <td className={td}>{l.is_new ? '신규' : ''}</td>
      <td className={cx(td, 'whitespace-nowrap')}>{l.counselor}</td>
      <td className={cx(td, 'whitespace-nowrap')}>{l.processor}</td>
      <td className={td}>{l.item_name}</td>
      <td className={tdN}>{unit(l.qty)}</td>
      <td className={tdN}>{won(l.discount)}</td>
      <td className={tdN}>{won(l.sale_price)}</td>
      <td className={tdN}>{won(l.shipping)}</td>
      <td className={tdN}>{money(l.sales)}</td>
      <td className={td}>{l.purchase_vendor}</td>
      <td className={tdN}>{won(l.purchase_shipping)}</td>
      <td className={tdN}>{unit(l.purchase_price)}</td>
      <td className={tdN}>{money(l.cost)}</td>
      <td className={tdN}>{muted ? '-' : won(l.profit)}</td>
      <td className={tdN}>{muted ? '-' : pctText(l.margin)}</td>
      <td className={td}>{notes.join(' · ')}</td>
    </tr>
  )
}
