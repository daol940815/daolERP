'use client'

// 보고자료 › 매출정산 (docs/report-print-track.md — 2026-12-09 개설). 일일 매출정산.
// 조건 → A3 가로 미리보기(주문번호 = 주문 상세 새 창) → 인쇄 · PDF(브라우저 인쇄) / 엑셀. 출력물은 저장하지 않는다.
// 표 칸 넓이는 고정(2026-12-10 사용자 요청) — 글자는 잘리면 '…' + 마우스를 올리면 전체(title), 금액 칸은 10억 단위(-1,000,000,000)까지 안 잘리는 넓이.

import { Fragment, useCallback, useEffect, useState, type CSSProperties, type ReactNode } from 'react'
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

// 인쇄: A3 가로, 보고서 영역만, 머리줄은 테마 색 대신 옅은 회색(종이에 어두운 바탕이 찍히지 않게), 합계 칸은 하늘색.
// 칸 넓이가 글자 크기(em) 기준이라 인쇄 글자를 7pt로 줄이면 가장 넓은 표(품목 명세 22칸)도 A3 가로 한 장 너비에 들어간다.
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
  #report-print .rp-scroll { overflow: visible !important; }
  #report-print table { font-size: 7pt; }
  #report-print th { background: #eef2f6 !important; color: #0f172a !important; border-color: #64748b !important; }
  #report-print th.rp-total { background: #bae6fd !important; }
  #report-print td.rp-total, #report-print tr.rp-total td { background: #e0f2fe !important; }
  #report-print thead { display: table-header-group; }
  #report-print tr { break-inside: avoid; }
  #report-print a { color: inherit !important; text-decoration: none !important; }
  #report-print .rp-noprint { display: none !important; }
  * { -webkit-print-color-adjust: exact; print-color-adjust: exact; }
}`

// ── 칸 넓이 (em = 표 글자 크기 기준) ──
const W_MONEY = 8.25  // -1,000,000,000 (14자, 굵게 약 6.7em) + 안쪽 여백 · 테두리 — 2026-12-10 실제 글꼴로 재어 정함
const W_PCT = 5.5     // -100.0%
const W_LABEL = 9

// 칸 스타일 — th 는 가운데, 글 칸은 잘리면 … , 금액 칸은 줄바꿈 · 자름 없음
const thBase = 'px-1.5 py-1 border border-slate-400 font-bold text-center whitespace-nowrap overflow-hidden text-ellipsis'
const tdText = 'px-1.5 py-1 border border-slate-300 whitespace-nowrap overflow-hidden text-ellipsis'
const tdNum = 'px-1.5 py-1 border border-slate-300 whitespace-nowrap tabular-nums text-right'
const tdMid = 'px-1.5 py-1 border border-slate-300 whitespace-nowrap tabular-nums text-center'
const TOTAL_TH = 'rp-total bg-sky-200 text-slate-900'
const TOTAL_TD = 'rp-total bg-sky-50 font-bold'

/** 넓이 고정 표 — 칸 넓이 합이 표 넓이(내용이 길어도 칸이 늘지 않는다) */
function FixedTable({ widths, children, className }: { widths: number[]; children: ReactNode; className?: string }) {
  const total = widths.reduce((a, b) => a + b, 0)
  return (
    <div className="rp-scroll overflow-x-auto">
      <table className={cx('table-fixed border-collapse text-xs', className)} style={{ width: `${total}em` }}>
        <colgroup>{widths.map((w, i) => <col key={i} style={{ width: `${w}em` }} />)}</colgroup>
        {children}
      </table>
    </div>
  )
}
/** 글 칸 — 잘리면 마우스를 올려 전체를 본다 */
function T({ v, className, style }: { v: string | null | undefined; className?: string; style?: CSSProperties }) {
  const s = v ?? ''
  return <td className={cx(tdText, className)} style={style} title={s || undefined}>{s}</td>
}
function TH({ children, className, colSpan, rowSpan, title, style }: { children: ReactNode; className?: string; colSpan?: number; rowSpan?: number; title?: string; style?: CSSProperties }) {
  return <th colSpan={colSpan} rowSpan={rowSpan} style={style} className={cx(thBase, className)} title={title ?? (typeof children === 'string' ? children : undefined)}>{children}</th>
}

export default function ReportPrintPage() {
  const [from, setFrom] = useState('')
  const [to, setTo] = useState('')
  const [layout, setLayout] = useState<Layout>('full')
  const [only, setOnly] = useState<string>('all')
  const [showPeople, setShowPeople] = useState(false)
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
  // 요약 카드 · 집계 제외 내역은 묶음 필터를 따른다(2026-12-24 사용자 요청 — 조회한 필터 내용으로만 집계)
  const sel = only === 'all' ? null : (data?.groups ?? []).find(g => g.key === only) ?? null
  const kDay = sel ? sel.day : data?.day
  const kMtd = sel ? sel.mtd : data?.mtd
  const kGift = sel ? sel.lines.filter(l => l.flag === 'gift').length : data?.gift.count ?? 0
  const kExcluded = (data?.excluded ?? []).filter(l => !sel || l.group === sel.key)
  const kTag = sel ? ` · ${sel.label}` : ''
  const period = data ? (data.from === data.to ? dayLabel(data.to) : `${dayLabel(data.from)} ~ ${dayLabel(data.to)}`) : ''
  const dayHead = data ? (data.from === data.to ? `당일 (${shortDay(data.to)})` : `기간 (${shortDay(data.from)} ~ ${shortDay(data.to)})`) : ''

  return (
    <Page>
      <style>{PRINT_CSS}</style>
      <PageHeader title="매출정산" desc="일일 매출정산(매입매출현황표) — 상담자 묶음별 년 · 월 · 일정산과 품목 명세를 A3 가로로 인쇄(PDF)하거나 엑셀로 받습니다. 출력물은 저장하지 않고 주문 원본에서 그때마다 계산합니다."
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
          <label className="text-xs font-bold text-slate-700" title="요약 카드 · 내역 · 집계 제외 내역이 이 묶음으로만 나옵니다(년 · 월 · 일정산 표는 전체)">묶음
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
          <KpiCard label={`${data.from === data.to ? '당일 매출' : '기간 매출'}${kTag}`} value={won(kDay!.sales)} sub={`${kDay!.count}줄`} />
          <KpiCard label={`이익 · 마진${kTag}`} value={won(kDay!.sales - kDay!.cost)} sub={pctText(marginOf(kDay!))} />
          <KpiCard label={`월 누적 매출${kTag}`} value={won(kMtd!.sales)} sub={`${shortDay(data.monthStart)} ~ ${shortDay(data.to)}`} />
          <KpiCard label={`월 누적 이익 · 마진${kTag}`} value={won(kMtd!.sales - kMtd!.cost)} sub={pctText(marginOf(kMtd!))} />
          <KpiCard label={`집계 제외${kTag}`} value={`${kGift + kExcluded.length}줄`} sub={`상품권 ${kGift} · 그 외 ${kExcluded.length}`} />
        </KpiGrid>

        <div id="report-print" className="mt-3 space-y-4">
          {/* 1쪽 — 년 · 월 · 일정산 */}
          <section className="rp-paper bg-white border border-slate-300 rounded-xl p-6">
            <div className="flex items-start justify-between gap-4">
              <div>
                <h2 className="text-xl font-bold text-slate-900">일일 매출정산 (매입매출현황표)</h2>
                <div className="text-sm text-slate-700 mt-1">기준일 <b>{period}</b> · 묶음: {data.groups.map(g => g.label).join(' / ')}</div>
              </div>
              <SignBox />
            </div>
            <div className="flex justify-between gap-4 text-xs text-slate-700 my-3">
              <span>출력 {printedAt}</span>
              <span>단위: 원 · 집계 제외: 상품권 · 샘플 · 선매입 입고 · 취소 · VIP · 선결제 (내역 끝에 사유별로 표시)</span>
            </div>
            <div className="space-y-6">
              <MonthlyTable data={data} />
              <AcrossTable data={data} title="2. 월정산" pickSum={x => x.mtd} showPeople={showPeople} onPeople={() => setShowPeople(v => !v)} />
              <AcrossTable data={data} title={`3. 일정산 — ${dayHead}`} pickSum={x => x.day} showPeople={showPeople} onPeople={() => setShowPeople(v => !v)} />
              {showPeople && <PeopleTable data={data} dayHead={dayHead} onClose={() => setShowPeople(false)} />}
            </div>
          </section>

          {layout === 'full' && (
            <section className="rp-paper rp-break bg-white border border-slate-300 rounded-xl p-6">
              <div className="flex justify-between items-baseline gap-4 mb-4">
                <b className="text-base text-slate-900">4. 일정산 내역 · {period}</b>
                <span className="text-xs text-slate-600 rp-noprint">주문번호를 누르면 주문 상세가 새 창으로 열립니다(인쇄본엔 링크 없음). 잘린 글자는 마우스를 올리면 전체가 보입니다.</span>
              </div>
              <DetailBlocks groups={groups} excluded={kExcluded} />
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
  const W_SUM = W_MONEY + 1
  const widths = [W_LABEL, ...months.map(() => W_MONEY), W_SUM, W_SUM]
  // 좁은 화면: 항목 칸은 왼쪽, 합계 두 칸은 오른쪽에 붙여 둔다
  const left: CSSProperties = { position: 'sticky', left: 0, zIndex: 1 }
  const sameAt: CSSProperties = { position: 'sticky', right: `${W_SUM}em`, zIndex: 1 }
  const allAt: CSSProperties = { position: 'sticky', right: 0, zIndex: 1 }
  const head = (isCur: boolean) => (
    <tr>
      <TH style={left}>{`${isCur ? year : year - 1}년`}</TH>
      {months.map(m => (
        <TH key={m.month} title={`${m.month}월`}>
          {m.month}월
          {isCur && m.partial && <div className="text-xs font-normal text-amber-700">~{lastDay}일 · 진행 중</div>}
          {isCur && m.cur && !m.partial && <div className="text-xs font-normal">{srcText(m.curSrc)}</div>}
        </TH>
      ))}
      <TH className={TOTAL_TH} style={sameAt} title={isCur ? `1월 ~ ${sameTo}월 ${lastDay}일 (이번 달 진행 중)` : `1월 ~ ${sameTo}월 전체`}>
        {`1~${sameTo}월`}<div className="text-xs font-normal">{isCur ? `~${sameTo}/${lastDay}` : '합계'}</div>
      </TH>
      <TH className={TOTAL_TH} style={allAt} title="연 합계">
        연 합계{isCur && <div className="text-xs font-normal">~{data.to.slice(5, 7)}/{data.to.slice(8)}</div>}
      </TH>
    </tr>
  )
  const body = (isCur: boolean) => lines.map(r => (
    <tr key={`${isCur}-${r.label(isCur)}`}>
      <T v={r.label(isCur)} className="font-semibold text-center bg-white" style={left} />
      {months.map(m => { const s = isCur ? m.cur : m.prev; return <td key={m.month} className={tdMid}>{s ? r.f(s) : ''}</td> })}
      <td className={cx(tdMid, TOTAL_TD)} style={sameAt}>{sameTo && (isCur ? curSame : prevSame).count ? r.f(isCur ? curSame : prevSame) : ''}</td>
      <td className={cx(tdMid, TOTAL_TD)} style={allAt}>{(isCur ? cur : prev).count ? r.f(isCur ? cur : prev) : ''}</td>
    </tr>
  ))
  const diff = (a: number | null, b: number | null) => (a == null || b == null ? null : a - b)
  const rate = (a: number | null, b: number | null) => (a == null || b == null || !b ? null : (a - b) / Math.abs(b))
  const sameOk = sameTo > 0 && curSame.count > 0 && prevSame.count > 0
  return (
    <div className="rp-block">
      <div className="font-bold text-sm text-slate-900 mb-1">1. 년정산</div>
      <FixedTable widths={widths}>
        <thead>{head(true)}</thead>
        <tbody>
          {body(true)}
          {head(false)}
          {body(false)}
          <tr>
            <T v="직전 대비 (①-②)" className="font-semibold text-center bg-white" style={left} />
            {months.map(m => <td key={m.month} className={tdMid}>{won(diff(profit(m.cur), profit(m.prev)))}</td>)}
            <td className={cx(tdMid, TOTAL_TD)} style={sameAt}>{sameOk ? won(diff(profit(curSame), profit(prevSame))) : ''}</td>
            <td className={cx(tdMid, TOTAL_TD)} style={allAt}>-</td>
          </tr>
          <tr>
            <T v="증감율" className="font-semibold text-center bg-white" style={left} />
            {months.map(m => <td key={m.month} className={tdMid}>{pctText(rate(profit(m.cur), profit(m.prev)))}</td>)}
            <td className={cx(tdMid, TOTAL_TD)} style={sameAt}>{sameOk ? pctText(rate(profit(curSame), profit(prevSame))) : ''}</td>
            <td className={cx(tdMid, TOTAL_TD)} style={allAt}>-</td>
          </tr>
        </tbody>
      </FixedTable>
      <p className="text-xs text-slate-600 mt-1">
        월 머리의 &apos;고정&apos; = ERP 이전 엑셀 실적(고정값), &apos;ERP&apos; = 주문 원본 계산. 이번 달은 진행 중 — 작년 같은 달 전체와 비교합니다.
        1~{sameTo}월 합계는 올해는 {sameTo}월 {lastDay}일까지, 작년은 {sameTo}월 전체입니다 — 이번 달이 끝나기 전에는 직전 대비가 작게 나옵니다.
      </p>
    </div>
  )
}

const SUM_HEAD = ['매출', '매입', '이익금', '마진율']
const SUM_W = [W_MONEY, W_MONEY, W_MONEY, W_PCT]

// 합계 4칸은 가로 스크롤해도 오른쪽에 붙어 보이게(화면이 좁으면 표가 넘친다 — 금액 칸을 줄이지 않기 위해)
const STICKY_RIGHT = [W_MONEY * 2 + W_PCT, W_MONEY + W_PCT, W_PCT, 0]
const stickyAt = (i: number): CSSProperties => ({ position: 'sticky', right: `${STICKY_RIGHT[i]}em`, zIndex: 1 })

function SumCells({ s, total, sticky }: { s: Sum; total?: boolean; sticky?: boolean }) {
  const c = cx(tdMid, total && TOTAL_TD)
  const st = (i: number) => (sticky ? stickyAt(i) : undefined)
  return <>
    <td className={c} style={st(0)}>{won(s.sales)}</td><td className={c} style={st(1)}>{won(s.cost)}</td>
    <td className={c} style={st(2)}>{won(s.sales - s.cost)}</td><td className={c} style={st(3)}>{pctText(marginOf(s))}</td>
  </>
}

// 월정산 · 일정산 — 옛 엑셀 <월 누적>처럼 묶음을 가로로. 상시 머리의 [상세보기] = 사람별 표 열기(화면 전용)
function AcrossTable({ data, title, pickSum, showPeople, onPeople }: {
  data: Resp; title: string; pickSum: (x: { day: Sum; mtd: Sum }) => Sum; showPeople: boolean; onPeople: () => void
}) {
  const widths = [...data.groups.flatMap(() => SUM_W), ...SUM_W]
  return (
    <div className="rp-block">
      <div className="font-bold text-sm text-slate-900 mb-1">{title}</div>
      <FixedTable widths={widths}>
        <thead>
          <tr>
            {data.groups.map(g => (
              <TH key={g.key} colSpan={4} title={g.label}>
                {g.label}
                {g.key === 'support' && g.people.length > 0 && (
                  <button type="button" onClick={onPeople} className="rp-noprint ml-1.5 font-normal text-blue-700 underline decoration-dotted underline-offset-2">
                    {showPeople ? '(상세 닫기)' : '(상세보기)'}
                  </button>
                )}
              </TH>
            ))}
            <TH colSpan={4} className={TOTAL_TH} style={stickyAt(3)}>합계</TH>
          </tr>
          <tr>
            {data.groups.flatMap(g => SUM_HEAD.map(l => <TH key={`${g.key}-${l}`}>{l}</TH>))}
            {SUM_HEAD.map((l, i) => <TH key={`total-${l}`} className={TOTAL_TH} style={stickyAt(i)}>{l}</TH>)}
          </tr>
        </thead>
        <tbody>
          <tr>{data.groups.map(g => <Fragment key={g.key}><SumCells s={pickSum(g)} /></Fragment>)}<SumCells s={pickSum(data)} total sticky /></tr>
        </tbody>
      </FixedTable>
      {data.gift.count > 0 && <p className="text-xs text-slate-600 mt-1">상품권은 집계에서 뺐습니다(내역에는 표시).</p>}
    </div>
  )
}

// 상시 사람별 — 화면에서 [상세보기]로만 연다(인쇄 · 엑셀에는 싣지 않음, 2026-12-10 사용자 요청)
function PeopleTable({ data, dayHead, onClose }: { data: Resp; dayHead: string; onClose: () => void }) {
  const g = data.groups.find(x => x.key === 'support')
  if (!g || !g.people.length) return null
  return (
    <div className="rp-noprint rounded-lg border border-blue-200 bg-blue-50 p-3">
      <div className="flex items-center justify-between mb-1">
        <div className="font-bold text-sm text-slate-900">상시 — 상담자별 (화면 전용, 인쇄 · 엑셀에는 나오지 않음)</div>
        <Button onClick={onClose}>닫기</Button>
      </div>
      <FixedTable widths={[7, ...SUM_W, ...SUM_W]} className="bg-white">
        <thead>
          <tr>
            <TH rowSpan={2}>상담자</TH>
            <TH colSpan={4}>{dayHead}</TH>
            <TH colSpan={4}>{`월 누적 (${shortDay(data.monthStart)} ~ ${shortDay(data.to)})`}</TH>
          </tr>
          <tr>{[...SUM_HEAD, ...SUM_HEAD].map((l, i) => <TH key={i}>{l}</TH>)}</tr>
        </thead>
        <tbody>
          {g.people.map(p => (
            <tr key={p.name}><T v={p.name} className="text-center" /><SumCells s={p.day} /><SumCells s={p.mtd} /></tr>
          ))}
          <tr><T v="상시 합계" className={cx('text-center', TOTAL_TD)} /><SumCells s={g.day} total /><SumCells s={g.mtd} total /></tr>
        </tbody>
      </FixedTable>
    </div>
  )
}

// ── 품목 명세 ──
const COLS: { label: string; w: number }[] = [
  { label: 'No.', w: 2.75 }, { label: '주문번호', w: 7.5 }, { label: '업체명', w: 6 }, { label: '지점명', w: 8 }, { label: '담당자', w: 8 },
  { label: '신규', w: 3.5 }, { label: '상담자', w: 5 }, { label: '처리자', w: 5 }, { label: '품명', w: 14 }, { label: '배송타입', w: 6 },
  { label: '수량', w: 5 }, { label: '할인금액', w: W_MONEY }, { label: '판매가', w: W_MONEY },
  { label: '배송비', w: W_MONEY }, { label: '매출합계', w: W_MONEY }, { label: '매입처', w: 7 },
  { label: '매입배송비', w: W_MONEY }, { label: '매입단가', w: W_MONEY }, { label: '매입합계', w: W_MONEY },
  { label: '이익금', w: W_MONEY }, { label: '마진율', w: W_PCT }, { label: '비고', w: 10 },
]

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
    <div className="rp-block">
      <div className="text-sm font-bold text-slate-900 mb-1 border-l-4 border-slate-500 pl-2">
        {title}
        <span className="ml-2 font-normal text-slate-600">{lines.length ? `${lines.length}줄` : '이 기간 없음'}</span>
      </div>
      {lines.length > 0 && (
        <FixedTable widths={COLS.map(c => c.w)}>
          <thead><tr>{COLS.map(c => <TH key={c.label}>{c.label}</TH>)}</tr></thead>
          <tbody>
            {lines.map((l, i) => <DetailRow key={i} no={i + 1} l={l} />)}
            {counted && (
              <tr className="rp-total">
                <td colSpan={14} className={cx(tdText, TOTAL_TD)}>소계 {inc.length}줄{inc.length !== lines.length ? ` (집계 제외 ${lines.length - inc.length}줄)` : ''}</td>
                <td className={cx(tdNum, TOTAL_TD)}>{won(s.sales)}</td>
                <td className={cx(tdText, TOTAL_TD)} colSpan={3} />
                <td className={cx(tdNum, TOTAL_TD)}>{won(s.cost)}</td>
                <td className={cx(tdNum, TOTAL_TD)}>{won(s.sales - s.cost)}</td>
                <td className={cx(tdNum, TOTAL_TD)}>{pctText(marginOf(s))}</td>
                <td className={cx(tdText, TOTAL_TD)} />
              </tr>
            )}
          </tbody>
        </FixedTable>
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
  ].filter(Boolean).join(' · ')
  return (
    <tr className={muted ? 'text-slate-500' : 'text-slate-900'}>
      <td className={tdMid}>{no}</td>
      <td className={tdText} title={l.order_no}><a href={`/orders/${l.order_id}`} target="_blank" rel="noreferrer" className="tabular-nums text-blue-700 underline decoration-dotted underline-offset-2">{l.order_no}</a></td>
      <T v={l.bank} />
      <T v={l.branch} />
      <T v={l.manager} />
      <td className={tdMid}>{l.is_new ? '신규' : ''}</td>
      <T v={l.counselor} />
      <T v={l.processor} />
      <T v={l.item_name} />
      <T v={l.kind} />
      <td className={tdNum}>{unit(l.qty)}</td>
      <td className={tdNum}>{won(l.discount)}</td>
      <td className={tdNum}>{won(l.sale_price)}</td>
      <td className={tdNum}>{won(l.shipping)}</td>
      <td className={tdNum}>{money(l.sales)}</td>
      <T v={l.purchase_vendor} />
      <td className={tdNum}>{won(l.purchase_shipping)}</td>
      <td className={tdNum}>{unit(l.purchase_price)}</td>
      <td className={tdNum}>{money(l.cost)}</td>
      <td className={tdNum}>{muted ? '-' : won(l.profit)}</td>
      <td className={tdNum}>{muted ? '-' : pctText(l.margin)}</td>
      <T v={notes} />
    </tr>
  )
}
