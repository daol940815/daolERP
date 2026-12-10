'use client'

// 보고자료 › 매출정산 (docs/report-print-track.md — 2026-12-09 개설). 일일 매출정산.
// 조건 → A3 가로 미리보기(주문번호 = 주문 상세 새 창) → 인쇄 · PDF(브라우저 인쇄) / 엑셀. 출력물은 저장하지 않는다.

import { Fragment, useCallback, useEffect, useState } from 'react'
import { Button, Card, Chip, Input, KpiCard, KpiGrid, Page, PageHeader, Select, btnCls } from '@/components/ui/kit'
import { EXCLUDED_ORDER, FLAG_LABEL, type DailyLine, type DailySalesReport, type GroupBlock, type Sum } from '@/lib/report-daily-sales'

type Resp = DailySalesReport & { presets: { yesterday: string; prevBiz: { from: string; to: string } }; today: string }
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
  #report-print .rp-block { break-inside: avoid-page; }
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
      <PageHeader title="매출정산" desc="일일 매출정산(매입매출현황표) — 상담자 묶음별 당일 · 월 누적 · 품목 명세를 A3 가로로 인쇄(PDF)하거나 엑셀로 받습니다. 출력물은 저장하지 않고 주문 원본에서 그때마다 계산합니다."
        actions={data && <>
          <a className={btnCls('secondary')} href={`/api/reports/print/daily-sales?from=${data.from}&to=${data.to}&format=xlsx`}>엑셀</a>
          <Button variant="primary" onClick={() => { setPrintedAt(nowText()); setTimeout(() => window.print(), 50) }}>인쇄 · PDF</Button>
        </>} />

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
              <option value="full">년 · 월 · 일정산 + 내역</option>
              <option value="summary">년 · 월 · 일정산만</option>
            </Select>
          </label>
          <label className="text-xs font-bold text-slate-700">묶음 (내역)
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
          <KpiCard label="집계 제외" value={`${data.gift.count + data.excluded.length}줄`} sub={`상품권 ${data.gift.count} · 그 외 ${data.excluded.length}`} />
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
              <span>출력 {printedAt}</span>
              <span>단위: 원 · 집계 제외: 상품권 · 샘플 · 선매입 입고 · 취소 · VIP · 선결제 (내역 끝에 따로 표시)</span>
            </div>
            <div className="space-y-6">
              <MonthlyTable data={data} />
              <AcrossTable data={data} title={`2. 월정산 — 월 누적 (${shortDay(data.monthStart)} ~ ${shortDay(data.to)})`} pickSum={x => x.mtd} />
              <AcrossTable data={data} title={`3. 일정산 — ${dayHead}`} pickSum={x => x.day} />
              <PeopleTable data={data} dayHead={dayHead} />
            </div>
          </section>

          {layout === 'full' && (
            <section className="rp-paper rp-break bg-white border border-slate-300 rounded-xl p-6">
              <div className="flex justify-between items-baseline mb-4">
                <b className="text-base text-slate-900">4. 일정산 내역 · {period}</b>
                <span className="text-xs text-slate-600 rp-noprint">주문번호를 누르면 주문 상세가 새 창으로 열립니다(인쇄본엔 링크 없음).</span>
              </div>
              <DetailBlocks groups={groups} excluded={only === 'all' ? data.excluded : []} />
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
  const { months, cur, prev, curSame, prevSame, sameTo, year } = data.monthly
  const lastDay = Number(data.to.slice(8))
  const profit = (s: Sum | null) => (s ? s.sales - s.cost : null)
  const lines: { label: (cur: boolean) => string; f: (s: Sum) => string }[] = [
    { label: () => '매출', f: s => won(s.sales) },
    { label: () => '매입', f: s => won(s.cost) },
    { label: c => (c ? '이익금 ①' : '이익금 ②'), f: s => won(s.sales - s.cost) },
    { label: () => '마진율', f: s => pctText(marginOf(s)) },
  ]
  const srcText = (src: string | null) => (src === 'fixed' ? '고정' : src === 'erp' ? 'ERP' : '')
  const head = (isCur: boolean) => (
    <tr>
      <th className={th}>{isCur ? year : year - 1}년</th>
      {months.map(m => (
        <th key={m.month} className={thN}>
          {m.month}월
          {isCur && m.partial && <div className="text-xs text-amber-700">~{lastDay}일 · 진행 중</div>}
          {isCur && m.cur && <div className="text-xs font-normal">{srcText(m.curSrc)}</div>}
        </th>
      ))}
      <th className={thN}>{sameTo ? `1~${sameTo}월 (같은 범위)` : '같은 범위'}</th>
      <th className={thN}>연 합계{isCur ? ` (~${data.to.slice(5, 7)}/${data.to.slice(8)})` : ''}</th>
    </tr>
  )
  const body = (isCur: boolean) => lines.map(r => (
    <tr key={`${isCur}-${r.label(isCur)}`}>
      <td className={cx(td, 'font-semibold whitespace-nowrap')}>{r.label(isCur)}</td>
      {months.map(m => { const s = isCur ? m.cur : m.prev; return <td key={m.month} className={tdN}>{s ? r.f(s) : ''}</td> })}
      <td className={cx(tdN, 'font-bold')}>{sameTo && (isCur ? curSame : prevSame).count ? r.f(isCur ? curSame : prevSame) : ''}</td>
      <td className={tdN}>{(isCur ? cur : prev).count ? r.f(isCur ? cur : prev) : ''}</td>
    </tr>
  ))
  const diff = (a: number | null, b: number | null) => (a == null || b == null ? null : a - b)
  const rate = (a: number | null, b: number | null) => (a == null || b == null || !b ? null : (a - b) / Math.abs(b))
  const sameOk = sameTo > 0 && curSame.count > 0 && prevSame.count > 0
  return (
    <div className="rp-block">
      <div className="font-bold text-sm text-slate-900 mb-1">1. 년정산</div>
      <table className="w-full border-collapse">
        <thead>{head(true)}</thead>
        <tbody>
          {body(true)}
          {head(false)}
          {body(false)}
          <tr>
            <td className={cx(td, 'font-semibold whitespace-nowrap')}>직전 대비 (①-②)</td>
            {months.map(m => <td key={m.month} className={tdN}>{won(diff(profit(m.cur), profit(m.prev)))}</td>)}
            <td className={cx(tdN, 'font-bold')}>{sameOk ? won(diff(profit(curSame), profit(prevSame))) : ''}</td>
            <td className={tdN}>-</td>
          </tr>
          <tr>
            <td className={cx(td, 'font-semibold whitespace-nowrap')}>증감율</td>
            {months.map(m => <td key={m.month} className={tdN}>{pctText(rate(profit(m.cur), profit(m.prev)))}</td>)}
            <td className={cx(tdN, 'font-bold')}>{sameOk ? pctText(rate(profit(curSame), profit(prevSame))) : ''}</td>
            <td className={tdN}>-</td>
          </tr>
        </tbody>
      </table>
      <p className="text-xs text-slate-600 mt-1">
        월 머리의 &apos;고정&apos; = ERP 이전 엑셀 실적(고정값), &apos;ERP&apos; = 주문 원본 계산. 이번 달은 진행 중 — 작년 같은 달 전체와 비교합니다.
        직전 대비 · 증감율의 합계는 &apos;같은 범위&apos;(두 해 모두 1월 ~ 지난달)로 봅니다.
      </p>
    </div>
  )
}

const ACROSS_HEAD = ['매출', '매입', '이익금', '마진율']

function AcrossTable({ data, title, pickSum }: { data: Resp; title: string; pickSum: (x: { day: Sum; mtd: Sum }) => Sum }) {
  const cells = (s: Sum, bold = false) => <>
    <td className={cx(tdN, bold && 'font-bold')}>{won(s.sales)}</td><td className={tdN}>{won(s.cost)}</td>
    <td className={tdN}>{won(s.sales - s.cost)}</td><td className={tdN}>{pctText(marginOf(s))}</td>
  </>
  return (
    <div className="rp-block">
      <div className="font-bold text-sm text-slate-900 mb-1">{title}</div>
      <table className="w-full border-collapse">
        <thead>
          <tr>
            {data.groups.map(g => <th key={g.key} colSpan={4} className={cx(th, 'text-center')}>{g.label}</th>)}
            <th colSpan={4} className={cx(th, 'text-center')}>합계</th>
          </tr>
          <tr>{[...data.groups.map(g => g.key), 'total'].flatMap(k => ACROSS_HEAD.map(l => <th key={`${k}-${l}`} className={thN}>{l}</th>))}</tr>
        </thead>
        <tbody>
          <tr>{data.groups.map(g => <Fragment key={g.key}>{cells(pickSum(g))}</Fragment>)}{cells(pickSum(data), true)}</tr>
        </tbody>
      </table>
      {data.gift.count > 0 && <p className="text-xs text-slate-600 mt-1">상품권은 집계에서 뺐습니다(내역에는 표시).</p>}
    </div>
  )
}

function PeopleTable({ data, dayHead }: { data: Resp; dayHead: string }) {
  const rows = data.groups.filter(g => g.key === 'support' || g.key === 'etc').flatMap(g => g.people.map(p => ({ g: g.label, p })))
  if (!rows.length) return null
  const cells = (s: Sum) => <>
    <td className={tdN}>{won(s.sales)}</td><td className={tdN}>{won(s.cost)}</td><td className={tdN}>{won(s.sales - s.cost)}</td><td className={tdN}>{pctText(marginOf(s))}</td>
  </>
  return (
    <div className="rp-block">
      <div className="font-bold text-sm text-slate-900 mb-1">영업지원팀 · 기타 사람별</div>
      <table className="border-collapse">
        <thead>
          <tr>
            <th rowSpan={2} className={th}>묶음</th><th rowSpan={2} className={th}>이름</th>
            <th colSpan={4} className={cx(th, 'text-center')}>{dayHead}</th>
            <th colSpan={4} className={cx(th, 'text-center')}>월 누적 ({shortDay(data.monthStart)} ~ {shortDay(data.to)})</th>
          </tr>
          <tr>{[...ACROSS_HEAD, ...ACROSS_HEAD].map((l, i) => <th key={i} className={thN}>{l}</th>)}</tr>
        </thead>
        <tbody>
          {rows.map(({ g, p }) => (
            <tr key={`${g}-${p.name}`}><td className={td}>{g}</td><td className={cx(td, 'whitespace-nowrap')}>{p.name}</td>{cells(p.day)}{cells(p.mtd)}</tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}

const COLS = ['No.', '주문번호', '업체명', '지점명', '담당자', '신규', '상담자', '처리자', '품명', '배송타입', '수량', '할인금액', '판매가', '배송비', '매출합계', '매입처', '매입배송비', '매입단가', '매입합계', '이익금', '마진율', '비고']
const NUM_COLS = new Set([10, 11, 12, 13, 14, 16, 17, 18, 19, 20])

function DetailBlocks({ groups, excluded }: { groups: GroupBlock[]; excluded: DailyLine[] }) {
  return (
    <div className="space-y-8">
      {groups.map(g => <DetailBlock key={g.key} title={g.label} lines={g.lines} counted />)}
      {excluded.length > 0 && <ExcludedTabs excluded={excluded} />}
    </div>
  )
}

// 집계 제외 내역 — 화면은 사유별 탭(2026-12-10 사용자 요청: 길게 늘어지지 않게), 인쇄는 사유별 블록을 모두 싣는다
function ExcludedTabs({ excluded }: { excluded: DailyLine[] }) {
  const reasons = EXCLUDED_ORDER.filter(f => excluded.some(l => l.flag === f))
  const [tab, setTab] = useState(reasons[0])
  const cur = reasons.includes(tab) ? tab : reasons[0]
  return (
    <div>
      <div className="text-base font-bold text-slate-900 mb-2">집계 제외 내역</div>
      <div className="rp-noprint flex flex-wrap gap-1.5 mb-3">
        {reasons.map(f => <Chip key={f} on={f === cur} count={`${excluded.filter(l => l.flag === f).length}줄`} onClick={() => setTab(f)}>{FLAG_LABEL[f]}</Chip>)}
      </div>
      <div className="space-y-6">
        {reasons.map(f => (
          <div key={f} className={f === cur ? '' : 'hidden print:block'}>
            <DetailBlock title={`제외 사유: ${FLAG_LABEL[f]}`} lines={excluded.filter(l => l.flag === f)} counted={false} />
          </div>
        ))}
      </div>
    </div>
  )
}

function DetailBlock({ title, lines, counted }: { title: string; lines: DailyLine[]; counted: boolean }) {
  const inc = lines.filter(l => !l.flag)
  const s = inc.reduce((a, l) => ({ sales: a.sales + l.sales, cost: a.cost + l.cost }), { sales: 0, cost: 0 })
  return (
    <div className="rp-block overflow-x-auto">
      <div className="text-sm font-bold text-slate-900 mb-1 border-l-4 border-slate-500 pl-2">
        {title}
        <span className="ml-2 font-normal text-slate-600">{lines.length ? `${lines.length}줄` : '이 기간 없음'}</span>
      </div>
      {lines.length > 0 && (
        <table className="w-full border-collapse">
          <thead><tr>{COLS.map((c, i) => <th key={c} className={NUM_COLS.has(i) ? thN : th}>{c}</th>)}</tr></thead>
          <tbody>
            {lines.map((l, i) => <DetailRow key={i} no={i + 1} l={l} />)}
            {counted && (
              <tr className="bg-slate-100 font-bold">
                <td colSpan={14} className={td}>소계 {inc.length}줄{inc.length !== lines.length ? ` (집계 제외 ${lines.length - inc.length}줄)` : ''}</td>
                <td className={tdN}>{won(s.sales)}</td><td className={td} colSpan={3} /><td className={tdN}>{won(s.cost)}</td>
                <td className={tdN}>{won(s.sales - s.cost)}</td><td className={tdN}>{pctText(marginOf(s))}</td><td className={td} />
              </tr>
            )}
          </tbody>
        </table>
      )}
    </div>
  )
}

function DetailRow({ no, l }: { no: number; l: DailyLine }) {
  const muted = l.flag != null
  const money = (v: number) => (muted ? `(${won(v)})` : won(v))
  const notes = [
    l.flag === 'gift' ? '상품권 · 집계 제외' : l.flag_note || (l.flag ? FLAG_LABEL[l.flag] : ''),
    l.qty < 0 ? '반품' : '',
    l.cost_pending ? '재고 원가 미정' : '',
    l.memo,
  ].filter(Boolean)
  return (
    <tr className={muted ? 'text-slate-500' : 'text-slate-900'}>
      <td className={td}>{no}</td>
      <td className={cx(td, 'whitespace-nowrap')}><a href={`/orders/${l.order_id}`} target="_blank" rel="noreferrer" className="tabular-nums text-blue-700 underline decoration-dotted underline-offset-2">{l.order_no}</a></td>
      <td className={cx(td, 'whitespace-nowrap')}>{l.bank}</td>
      <td className={td}>{l.branch}</td>
      <td className={cx(td, 'whitespace-nowrap')}>{l.manager}</td>
      <td className={td}>{l.is_new ? '신규' : ''}</td>
      <td className={cx(td, 'whitespace-nowrap')}>{l.counselor}</td>
      <td className={cx(td, 'whitespace-nowrap')}>{l.processor}</td>
      <td className={td}>{l.item_name}</td>
      <td className={cx(td, 'whitespace-nowrap')}>{l.kind}</td>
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
