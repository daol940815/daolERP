'use client'

import { useCanEdit } from '@/components/permissions/perm-context'
import { useCallback, useEffect, useState } from 'react'
import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { honorify } from '@/lib/contact-label'
import ReasonBadge from '@/components/ui/ReasonBadge'

import { PageHeader, FilterRow, btnCls, fieldBox } from '@/components/ui/kit'
import PeriodPresets from '@/components/ui/PeriodPresets'
import { getPeriodRange } from '@/lib/period-presets'
import {
  CONSULT_FIELD_SHORT, CONSULT_SEARCH_FIELDS, encodeConsultCond, parseConsultFreeText,
  type ConsultSearchCond, type ConsultSearchField,
} from '@/lib/consult-search-fields'
import { StaffPickList, useWorkload } from './request-flow'
import { PAY_STAGE_CLS, PAY_STAGE_HINT, PAY_STAGE_LABEL, type PayStage } from '@/lib/pay-state'
import { alertDialog } from '@/components/ui/confirm-dialog'
// 상담일지 목록 — 기본 본인 작성분, manager/admin은 전체 보기 전환 가능.
// 품목 행 단위 표시 (실무자 피드백 7, 2안): 상품 1개 = 1줄, 부자재·배송비 행 제외.
// 같은 상담의 줄들은 하나의 상담일지로 인식 — 행 클릭 = 상세, 전환도 상담 단위.
// 체크박스 "선택 복사": 같은 상담의 선택 품목으로 새 상담 프리필 (재주문 상담).

interface Row {
  id: string
  consult_date: string
  consult_type: string               // 상담 종류 (수동 입력 — 목록에서는 내림, 2026-11-30)
  bank_name: string | null
  branch_name: string | null
  manager_name: string | null
  phone?: string | null
  tel?: string | null
  sender_name: string | null
  status: string
  writer: string | null
  consult_total: number
  line_no: number | null
  item_name: string | null
  quantity: number
  line_total: number
  has_discount: boolean
  item_status: string | null
  line_count: number
  master_linked: boolean
  // 주문 진행 요청 (705)
  order_assignee_id?: string | null
  order_requested_at?: string | null
  order_request_memo?: string | null
  assignee_name?: string | null
  requester_name?: string | null
  assigned_to_me?: boolean
  // 완료 회신 (515) — requested 요청됨 / returned 처리 불가 / waiting 회신 대기 / converted 주문 입력됨 / done · changed · unable
  req_state?: string | null
  req_label?: string | null
  req_reply_by?: string | null
  is_owner?: boolean
  // 종결 · 삭제 기록 (709) — 배지를 누르면 사유 창
  closed_at?: string | null
  close_reason?: string | null
  closed_by_name?: string | null
  deleted_at?: string | null
  delete_reason?: string | null
  deleted_by_name?: string | null
  // 보이는 상태 · 상태 갱신일 · 주문일 (2026-11-26 — lib/consult-status.ts)
  pay_stage?: PayStage | null         // 연결 주문의 결제 단계 (2026-11-30)
  status_info?: { status: string; kind: string; label: string; date: string | null; order_date: string | null; order_count: number; order_nos: string[] } | null
}
interface Emp { id: string; name: string; team: string | null; position: string | null; employment_type?: string | null }

const won = (n: number) => (n ?? 0).toLocaleString('ko-KR')
const REQ_BADGE: Record<string, string> = {
  requested: 'bg-blue-50 text-blue-700 border border-blue-200',
  waiting: 'bg-orange-50 text-orange-700 border border-orange-200',
  converted: 'bg-slate-100 text-slate-700 border border-slate-300',
  done: 'bg-emerald-50 text-emerald-700 border border-emerald-200',
  changed: 'bg-amber-50 text-amber-700 border border-amber-200',
  unable: 'bg-red-50 text-red-700 border border-red-200',
  returned: 'bg-red-50 text-red-700 border border-red-200',
}
// 주문 진행 칩 (2026-11-30 — 수동 '구분' 칩 대신, 데이터에서 자동 판정). 서버 REQ_GROUP과 같은 묶음
const REQ_CHIPS: { key: string; label: string }[] = [
  { key: 'all', label: '진행 전체' }, { key: 'none', label: '요청 없음' }, { key: 'requested', label: '요청됨' },
  { key: 'unable', label: '처리 불가' }, { key: 'waiting', label: '회신 대기' }, { key: 'done', label: '완료' },
]
const STATUS_BADGE: Record<string, string> = {
  '진행중': 'bg-amber-100 text-amber-800',
  '주문전환': 'bg-emerald-100 text-emerald-700',
  '종결': 'bg-slate-100 text-slate-600',
}
const KIND_BADGE: Record<string, string> = {
  open: 'bg-amber-100 text-amber-800', converted: 'bg-violet-100 text-violet-700',
  po_done: 'bg-emerald-100 text-emerald-700', closed: 'bg-slate-100 text-slate-700',
}
const chip = (on: boolean) =>
  `px-3 py-1 rounded-full text-xs border whitespace-nowrap ${
    on ? 'bg-slate-900 text-white border-slate-900' : 'bg-white border-slate-400 text-slate-600 hover:border-slate-400'
  }`

export default function ConsultationsPage() {
  const router = useRouter()
  const canWrite = useCanEdit('orders')   // 조회 계정에는 작성 · 요청 · 전환을 숨긴다 (2026-12-29)
  const [rows, setRows] = useState<Row[]>([])
  const [manager, setManager] = useState(false)      // 관리자급(isManagerLike) — 전체 보기 토글
  const [isParttime, setIsParttime] = useState(false)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  // 새 상담 저장 직후 상세 화면이 남긴 안내 (2026-12-24 — 전에는 띄우자마자 목록으로 넘어가 보이지 않았다)
  const [savedNotice, setSavedNotice] = useState<string | null>(null)
  useEffect(() => {
    try {
      const m = sessionStorage.getItem('daol:consult-saved-notice')
      if (m) { setSavedNotice(m); sessionStorage.removeItem('daol:consult-saved-notice') }
    } catch { /* 안내만 생략 */ }
  }, [])
  // 검색 (2026-12-02 — 주문내역과 같은 방식): 항목 선택 + Enter → 조건 칩(모두 만족). 기간 = 상담일, 기본 당년
  const [qInput, setQInput] = useState('')
  const [field, setField] = useState<ConsultSearchField | 'all'>('all')
  const [conds, setConds] = useState<ConsultSearchCond[]>([])
  const [from, setFrom] = useState(() => getPeriodRange('당년').from)
  const [to, setTo] = useState(() => getPeriodRange('당년').to)
  const addCond = () => {
    const v = qInput.trim()
    if (!v) return
    const add: ConsultSearchCond[] = field === 'all' ? parseConsultFreeText(v) : [{ field, value: v }]
    setConds(prev => {
      const next = [...prev]
      for (const c of add) if (!next.some(x => x.field === c.field && x.value === c.value)) next.push(c)
      return next
    })
    setQInput('')
  }
  const [status, setStatus] = useState('all')
  const [req, setReq] = useState('all')       // 주문 진행 칩 (2026-11-30)
  const [all, setAll] = useState(false)
  const [showDeleted, setShowDeleted] = useState(false)   // 삭제된 것 보기 (관리자급, 709)
  const [deletedCount, setDeletedCount] = useState(0)
  const [page, setPage] = useState(1)
  const [totalPages, setTotalPages] = useState(1)
  const [total, setTotal] = useState(0)
  // 주문 진행 요청 (705) — 받은 · 보낸 요청 카드는 별도 메뉴 '주문 진행 요청'(/orders/requests)으로 옮김 (2026-12-02 실무자 요청).
  // 이 목록은 '내 상담'(내가 쓴 것 + 나에게 요청된 것). 행 '요청' 버튼(새 요청 보내기)은 그대로.
  const [reqFor, setReqFor] = useState<Row | null>(null)      // 행 "요청" 버튼 대상
  const [emps, setEmps] = useState<Emp[]>([])
  const [reqAssignee, setReqAssignee] = useState('')
  const [reqMemo, setReqMemo] = useState('')
  const [reqBusy, setReqBusy] = useState(false)
  const [reqErr, setReqErr] = useState<string | null>(null)
  const workload = useWorkload(!!reqFor)
  useEffect(() => {   // 옛 주소(?scope=assigned · requested · done — 알림 · 즐겨찾기)는 주문 진행 요청 화면으로 (2026-12-02)
    try {
      const sc = new URLSearchParams(window.location.search).get('scope')
      const to = sc === 'assigned' ? '/orders/requests'
        : sc === 'requested' ? '/orders/requests?tab=outbox'
        : sc === 'done' ? '/orders/requests?card=done_month' : null
      if (to) router.replace(to)
    } catch { /* noop */ }
  }, [router])
  const openRequest = async (r: Row) => {
    setReqFor(r); setReqErr(null)
    setReqAssignee(r.order_assignee_id ?? ''); setReqMemo(r.order_request_memo ?? '')
    if (!emps.length) {
      const res = await fetch('/api/orders-portal/masters')
      const j = await res.json().catch(() => ({}))
      if (res.ok) setEmps(j.employees ?? [])
    }
  }
  const submitRequest = async () => {
    if (!reqFor) return
    setReqBusy(true); setReqErr(null)
    const res = await fetch(`/api/orders-portal/consultations/${reqFor.id}`, {
      method: 'PATCH', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'request', order_request: { assignee_id: reqAssignee || null, memo: reqMemo.trim() || null } }),
    })
    const j = await res.json().catch(() => ({}))
    setReqBusy(false)
    if (!res.ok) { setReqErr(j.error ?? '요청 실패'); return }
    setReqFor(null)
    load()
  }

  // 선택 복사 — 키는 "상담id:line_no" (같은 상담의 줄만 함께 복제 가능)
  const [checked, setChecked] = useState<Set<string>>(new Set())
  const toggleCheck = (key: string) =>
    setChecked(prev => {
      const next = new Set(prev)
      if (next.has(key)) next.delete(key)
      else next.add(key)
      return next
    })
  const copySelected = () => {
    if (!checked.size) return
    const parsed = Array.from(checked).map(k => {
      const [id, line] = k.split(':')
      return { id, line: parseInt(line, 10) }
    })
    const ids = new Set(parsed.map(p => p.id))
    if (ids.size > 1) {
      alertDialog('같은 상담일지의 품목만 함께 복사할 수 있습니다. 한 상담의 줄만 선택해주세요.')
      return
    }
    const id = parsed[0].id
    const lines = parsed.map(p => p.line).filter(n => Number.isFinite(n) && n > 0)
    router.push(`/orders/consultations/new?copy=${id}${lines.length ? `&lines=${lines.join(',')}` : ''}`)
  }

  const load = useCallback(async () => {
    setLoading(true); setError(null)
    const p = new URLSearchParams()
    for (const c of conds) p.append('c', encodeConsultCond(c))
    if (from) p.set('from', from)
    if (to) p.set('to', to)
    if (status !== 'all') p.set('status', status)
    if (req !== 'all') p.set('req', req)
    if (all) p.set('all', '1')
    if (showDeleted) p.set('deleted', '1')
    p.set('page', String(page))
    const res = await fetch(`/api/orders-portal/consultations?${p}`)
    const json = await res.json()
    if (!res.ok) setError(json.error ?? '조회 실패')
    else {
      setRows(json.rows); setManager(json.manager === true); setIsParttime(json.is_parttime === true)
      setTotalPages(json.total_pages ?? 1); setTotal(json.total ?? 0)
      setDeletedCount(json.deleted_count ?? 0)
    }
    setLoading(false)
  }, [conds, from, to, status, req, all, page, showDeleted])
  useEffect(() => { load() }, [load])
  useEffect(() => { setPage(1) }, [conds, from, to, status, req, all, showDeleted])

  return (
    <div>
      <PageHeader title="상담일지" desc="상담을 기록하고, 주문이 확정되면 주문서로 전환합니다. 품목마다 한 줄로 보입니다(같은 상담은 하나의 일지)."
        actions={<>
          {canWrite && checked.size > 0 && (
            <button onClick={copySelected}
              className="h-9 px-3.5 border border-blue-300 text-blue-700 bg-blue-50 rounded-lg text-sm font-semibold hover:bg-blue-100">
              선택 {checked.size}건 복사해 새 상담
            </button>
          )}
          {canWrite && <Link href="/orders/consultations/new" className={btnCls('primary', 'md')}>+ 상담 기록</Link>}
        </>} />

      {/* 기간 (상담일, 기본 당년 — 오래 진행 중인 상담도 첫 화면에 남도록, 2026-12-02 사용자 결정) */}
      <FilterRow>
        <span className="text-xs font-bold text-slate-700">상담일</span>
        <input type="date" value={from} onChange={e => setFrom(e.target.value)} className={fieldBox({ size: 'sm', noWidth: true, extra: 'tabular-nums' })} />
        <span className="text-xs text-slate-600">~</span>
        <input type="date" value={to} onChange={e => setTo(e.target.value)} className={fieldBox({ size: 'sm', noWidth: true, extra: 'tabular-nums' })} />
        <span className="w-1.5" />
        <PeriodPresets from={from} to={to} onChange={(f, t) => { setFrom(f); setTo(t) }} />
      </FilterRow>

      <div className="bg-white border border-slate-300 rounded-xl p-3">
        <div className="flex items-center gap-2 flex-wrap">
          <select value={field} onChange={e => setField(e.target.value as ConsultSearchField | 'all')}
            className={fieldBox({ noWidth: true })} title="찾을 항목">
            <option value="all">전체 항목</option>
            {CONSULT_SEARCH_FIELDS.map(sf => <option key={sf.key} value={sf.key}>{sf.label}</option>)}
          </select>
          <input value={qInput} onChange={e => setQInput(e.target.value)}
            onKeyDown={e => { if (e.key === 'Enter') addCond() }}
            placeholder={field === 'all'
              ? '전체 항목에서 검색 — 여러 단어는 띄어쓰기 (예: 김승현 하나은행) Enter'
              : `${CONSULT_SEARCH_FIELDS.find(sf => sf.key === field)?.label ?? ''}에서 검색 — 띄어쓰기 포함 그대로 Enter`}
            className={fieldBox({ noWidth: true, extra: 'flex-1 min-w-[260px]' })} />
          <button onClick={addCond} disabled={!qInput.trim()} className={btnCls('secondary', 'md')}>조건 추가</button>
        </div>
        {conds.length > 0 && (
          <div className="flex items-center gap-1.5 flex-wrap mt-2 text-xs text-slate-500">
            <span>검색 조건 (모두 만족):</span>
            {conds.map((c, i) => (
              <span key={`${c.field}:${c.value}`} className="inline-flex items-center gap-1 pl-2 pr-1 py-0.5 rounded-full bg-slate-100 text-slate-800">
                {c.field ? `${CONSULT_FIELD_SHORT[c.field]}: ${c.value}` : `전체: ${c.value}`}
                <button onClick={() => setConds(prev => prev.filter((_, j) => j !== i))}
                  className="px-1 text-slate-500 hover:text-slate-800" title="이 조건 지우기">✕</button>
              </span>
            ))}
            <button onClick={() => setConds([])} className="ml-1 text-slate-500 hover:text-slate-700">모두 지우기</button>
          </div>
        )}
        <div className="flex items-center gap-1.5 flex-wrap mt-2">
          {(['all', '진행중', '주문전환', '종결'] as const).map(s => (
            <button key={s} onClick={() => setStatus(s)} className={chip(status === s)}>{s === 'all' ? '전체' : s}</button>
          ))}
          <span className="w-2" />
          {REQ_CHIPS.map(c => (
            <button key={c.key} onClick={() => setReq(c.key)} className={chip(req === c.key)}>{c.label}</button>
          ))}
          <span className="flex-1" />
          {manager && deletedCount > 0 && (
            <button onClick={() => setShowDeleted(v => !v)} className={chip(showDeleted)}
              title="숨김 삭제된 상담일지를 사유와 함께 흐리게 보여 줍니다 (관리자만)">삭제된 것 보기 {deletedCount}</button>
          )}
          {manager && (
            // 두 칸 묶음 버튼 (2026-11-26 사용자 피드백 — 한 버튼 토글은 어디 있는지 직관적이지 않음)
            <span className="inline-flex items-center gap-1.5">
              <span className="text-xs text-slate-600">보기</span>
              <span className="inline-flex border border-slate-400 rounded-lg overflow-hidden bg-white" role="group" aria-label="보기 범위">
                <button type="button" onClick={() => setAll(false)} aria-pressed={!all}
                  className={`px-3 py-1 text-xs font-bold ${!all ? 'bg-slate-900 text-white' : 'text-slate-700 hover:bg-slate-50'}`}>내 것만</button>
                <button type="button" onClick={() => setAll(true)} aria-pressed={all}
                  className={`px-3 py-1 text-xs font-bold border-l border-slate-400 ${all ? 'bg-slate-900 text-white' : 'text-slate-700 hover:bg-slate-50'}`}>전체 직원</button>
              </span>
            </span>
          )}
        </div>
      </div>

      {savedNotice && (
        <div className="mt-3 px-4 py-2.5 bg-emerald-50 border border-emerald-200 text-emerald-800 text-sm rounded-lg flex items-center gap-3">
          <span>{savedNotice}</span>
          <button type="button" onClick={() => setSavedNotice(null)} className="ml-auto text-xs text-emerald-800 hover:underline">닫기</button>
        </div>
      )}
      {error && <div className="mt-3 px-4 py-2.5 bg-red-50 text-red-700 text-sm rounded-lg whitespace-pre-line">{error}</div>}

      <div className="bg-white border border-slate-300 rounded-xl mt-3 overflow-x-auto">
        {loading ? <div className="text-center py-16 text-slate-500">로딩 중...</div> : (
          <table className="w-full text-sm min-w-[1020px]">
            <thead>
              <tr className="bg-slate-50 text-slate-600 text-xs border-b border-slate-300">
                <th className="py-2 pl-3 pr-1 w-8" title="선택 복사 — 같은 상담의 품목만 함께" />
                <th className="py-2 px-3 text-left font-medium">상담일</th>
                <th className="py-2 px-3 text-left font-medium" title="이 상담으로 만든 주문서의 주문일 (취소 제외)">주문일</th>
                <th className="py-2 px-3 text-left font-medium">업체(은행)</th>
                <th className="py-2 px-3 text-left font-medium">부서(지점)</th>
                <th className="py-2 px-3 text-left font-medium">담당자</th>
                {all && <th className="py-2 px-3 text-left font-medium">작성자</th>}
                <th className="py-2 px-3 text-left font-medium">상품명</th>
                <th className="py-2 px-3 text-right font-medium">수량</th>
                <th className="py-2 px-3 text-right font-medium" title="이 품목의 판매합계 — 상담 전체 합계는 마우스 오버">판매합계</th>
                <th className="py-2 px-3 text-left font-medium">보내는분</th>
                <th className="py-2 px-3 text-left font-medium">주문 진행</th>
                <th className="py-2 px-3 text-left font-medium">상태</th>
                <th className="py-2 px-3 text-left font-medium" title="연결 주문의 결제 단계 — 결제 확인 화면과 같은 기준">결제</th>
                <th className="py-2 px-3" />
              </tr>
            </thead>
            <tbody>
              {rows.map(r => {
                const key = `${r.id}:${r.line_no ?? 0}`
                return (
                <tr key={key}
                  onClick={() => {
                    // 아르바이트는 마스터 미연결 상담 접근 불가 ((b) 정책 — API도 403)
                    if (isParttime && !r.master_linked) {
                      alertDialog('아르바이트 계정은 마스터 미연결 상담을 열 수 없습니다. 담당 직원에게 요청해주세요.')
                      return
                    }
                    router.push(`/orders/consultations/${r.id}`)
                  }}
                  // 삭제된 상담 — 흐림은 줄(tr)이 아니라 칸마다 준다(2026-12-31 사용자 결정, 주문내역과 같은 방식). 줄 전체를 흐리게 하면 사유 창까지 흐려지고 아래 삭제 줄에 가려진다.
                  // 상태 칸(data-keep)만 그대로 두고 그 안의 꼬리표는 따로 흐리게. 새 칸을 추가하면 흐림은 자동으로 따라온다.
                  className={`border-b border-slate-200 cursor-pointer hover:bg-blue-50/40 ${r.deleted_at ? '[&>td:not([data-keep])]:opacity-60' : ''}`}>
                  <td className="py-2 pl-3 pr-1" onClick={e => e.stopPropagation()}>
                    {r.line_no != null && (
                      <input type="checkbox" disabled={!canWrite} checked={checked.has(key)} onChange={() => toggleCheck(key)} />
                    )}
                  </td>
                  <td className="py-2 px-3 tabular-nums text-xs font-semibold">{r.consult_date}</td>
                  <td className="py-2 px-3 tabular-nums text-xs font-semibold whitespace-nowrap" title={r.status_info?.order_nos.join(', ') || undefined}>
                    {r.status_info?.order_date
                      ? <>{r.status_info.order_date}{r.status_info.order_count > 1 && <span className="block text-xs font-normal text-slate-600">외 {r.status_info.order_count - 1}</span>}</>
                      : <span className="text-slate-400">-</span>}
                  </td>
                  <td className="py-2 px-3 font-semibold">{r.bank_name ?? '-'}</td>
                  <td className="py-2 px-3">{r.branch_name ?? <span className="text-slate-400">-</span>}</td>
                  <td className="py-2 px-3">
                    {honorify(r.manager_name) || '-'}
                    {/* 담당자 연락처 (2026-11-09 문의) — 핸드폰 · 유선 */}
                    {(r.phone || r.tel) && (
                      <div className="text-xs text-slate-500 tabular-nums whitespace-nowrap">{[r.phone, r.tel].filter(Boolean).join(' · ')}</div>
                    )}
                  </td>
                  {all && <td className="py-2 px-3 text-xs">{r.writer ?? '-'}</td>}
                  <td className="py-2 px-3 text-xs">
                    {r.item_name ?? <span className="text-slate-500">품목 없음</span>}
                    {/* 할인·단가변경은 품목 줄에서 바로 보이게 (실무자 피드백 2) */}
                    {r.has_discount && (
                      <span className="ml-1.5 inline-block whitespace-nowrap px-1.5 py-0.5 rounded text-xs font-medium bg-red-50 text-red-600">할인</span>
                    )}
                    {r.item_status && (
                      <span className="ml-1.5 inline-block whitespace-nowrap px-1.5 py-0.5 rounded text-xs font-medium bg-amber-100 text-amber-800">{r.item_status}</span>
                    )}
                  </td>
                  <td className="py-2 px-3 text-right tabular-nums text-xs">{r.quantity || <span className="text-slate-400">-</span>}</td>
                  <td className="py-2 px-3 text-right tabular-nums"
                    title={r.line_count > 1 ? `상담 전체 ${won(r.consult_total)}원 (품목 ${r.line_count}개)` : undefined}>
                    {r.line_total ? won(r.line_total) : <span className="text-slate-400">-</span>}
                  </td>
                  <td className="py-2 px-3 text-xs">{r.sender_name ?? <span className="text-slate-400">-</span>}</td>
                  <td className="py-2 px-3 text-xs whitespace-nowrap" title={r.order_request_memo ?? undefined}>
                    {/* 상태 배지 (515 완료 회신) + 담당 · 요청자 */}
                    {r.req_state && r.req_label && (
                      <span className={`inline-block px-1.5 py-0.5 rounded text-xs font-semibold mr-1 ${REQ_BADGE[r.req_state] ?? REQ_BADGE.converted}`}>
                        {r.assigned_to_me && r.req_state === 'requested' ? '나에게 요청' : r.req_label}
                      </span>
                    )}
                    {r.assigned_to_me ? (
                      <span className="text-slate-600">{r.requester_name ?? ''} 요청</span>
                    ) : r.assignee_name ? (
                      <span className="text-slate-700">{r.assignee_name}</span>
                    ) : r.req_state === 'returned' ? (
                      <span className="text-red-600">{r.req_reply_by ?? ''} — 재요청 필요</span>
                    ) : !r.req_state ? <span className="text-slate-400">-</span> : null}
                  </td>
                  <td className="py-2 px-3" data-keep="">
                    {r.deleted_at ? (
                      <ReasonBadge floating label="삭제됨" cls="bg-red-100 text-red-700" title="삭제 사유"
                        reason={r.delete_reason} by={r.deleted_by_name} at={r.deleted_at} />
                    ) : r.status === '종결' ? (
                      <ReasonBadge floating label={r.status_info?.label ?? '종결'} cls={KIND_BADGE.closed} title="종결 사유"
                        reason={r.close_reason} by={r.closed_by_name} at={r.closed_at} />
                    ) : (
                      <span className={`inline-block whitespace-nowrap px-1.5 py-0.5 rounded text-xs font-medium ${r.status_info ? KIND_BADGE[r.status_info.kind] : STATUS_BADGE[r.status] ?? 'bg-slate-100 text-slate-600'}`}>
                        {r.status_info?.label ?? r.status}
                      </span>
                    )}
                    {/* 상태 갱신일 (2026-11-26) — 주문전환 = 전환한 날, 종결 · 발주 완료 = 마지막 발주서 작성일, 종결 = 종결한 날 */}
                    {!r.deleted_at && r.status_info?.date && (
                      <span className="block mt-0.5 text-xs text-slate-600 tabular-nums">{r.status_info.date.slice(5)}</span>
                    )}
                    {/* (b) 정책: 지점·담당자 마스터 연결이 끝나야 주문 전환 가능 */}
                    {!r.master_linked && (
                      <span className={`ml-1 inline-block whitespace-nowrap px-1.5 py-0.5 rounded text-xs font-medium bg-orange-50 text-orange-600 border border-orange-200${r.deleted_at ? ' opacity-60' : ''}`}
                        title="자유 입력된 업체·지점·담당자가 매출처 마스터에 연결되지 않았습니다 — 상담일지를 열어 마스터 등록/선택 후 전환할 수 있습니다">
                        마스터 미연결
                      </span>
                    )}
                  </td>
                  <td className="py-2 px-3">
                    {r.pay_stage ? (
                      <span title={PAY_STAGE_HINT[r.pay_stage]}
                        className={`inline-block whitespace-nowrap px-1.5 py-0.5 rounded text-xs font-medium ${PAY_STAGE_CLS[r.pay_stage]}`}>
                        {PAY_STAGE_LABEL[r.pay_stage]}
                      </span>
                    ) : <span className="text-slate-400">-</span>}
                  </td>
                  <td className="py-2 px-3 whitespace-nowrap">
                    {/* 행 "요청" — 작성자 · 관리자급 (요청받은 직원에게는 안 보임) */}
                    {/* 새 요청만 — 이미 요청한 상담의 재요청 · 취소는 상세에서 사유와 함께 (711) */}
                    {canWrite && r.status === '진행중' && !r.deleted_at && (r.is_owner || manager) && !r.assigned_to_me && !r.assignee_name && r.req_state !== 'returned' && (
                      <button onClick={e => { e.stopPropagation(); openRequest(r) }}
                        className="text-xs text-slate-700 hover:underline mr-2" title="다른 직원에게 주문 진행을 요청">요청</button>
                    )}
                    {canWrite && r.status === '진행중' && !r.deleted_at && (
                      r.master_linked ? (
                        <button onClick={e => { e.stopPropagation(); router.push(`/orders/new?consult=${r.id}`) }}
                          className="text-xs text-blue-700 hover:underline"
                          title="상담 단위 전환 — 이 상담의 전체 품목이 주문서로 넘어갑니다">주문서로 전환</button>
                      ) : (
                        <span className="text-xs text-slate-400 cursor-not-allowed"
                          title="마스터 미연결 상담은 전환할 수 없습니다 — 상담일지에서 매출처 마스터 등록/선택 후 전환해주세요">주문서로 전환</span>
                      )
                    )}
                  </td>
                </tr>
                )
              })}
              {!rows.length && (
                <tr><td colSpan={all ? 15 : 14} className="text-center py-12 text-slate-500 text-sm">
                  {canWrite ? '상담 기록이 없습니다. 상단의 상담 기록 버튼으로 시작하세요.' : '상담 기록이 없습니다.'}
                </td></tr>
              )}
            </tbody>
          </table>
        )}
        <div className="flex items-center px-4 py-2.5 text-xs text-slate-500 border-t border-slate-200">
          <span>{won(total)}줄 (품목 단위)</span>
          <span className="ml-auto flex items-center gap-1.5">
            <button disabled={page <= 1} onClick={() => setPage(p => p - 1)}
              className="px-2.5 py-1 border border-slate-300 rounded disabled:opacity-40">이전</button>
            <span className="tabular-nums">{page} / {totalPages}</span>
            <button disabled={page >= totalPages} onClick={() => setPage(p => p + 1)}
              className="px-2.5 py-1 border border-slate-300 rounded disabled:opacity-40">다음</button>
          </span>
        </div>
      </div>
      {/* 행 "요청" 창 (705) */}
      {reqFor && (
        <div className="fixed inset-0 z-40 bg-slate-900/40 flex items-center justify-center p-4" onClick={() => setReqFor(null)}>
          <div className="bg-white rounded-xl shadow-xl w-full max-w-xl p-4" onClick={e => e.stopPropagation()}>
            <div className="text-sm font-bold text-slate-900">주문 진행 요청 — {[reqFor.bank_name, reqFor.branch_name].filter(Boolean).join(' ') || '상담일지'}</div>
            <div className="text-xs text-slate-600 mt-0.5">요청받은 직원은 이 상담을 열람 · 주문 전환만 할 수 있습니다. 숫자 = 요청 대기 · 진행 중 주문(발주 미완료).</div>
            <label className="block text-xs text-slate-600 mt-3 mb-0.5">주문 진행 담당</label>
<StaffPickList employees={emps} value={reqAssignee} onChange={setReqAssignee} workload={workload} />
            <label className="block text-xs text-slate-600 mt-2 mb-0.5">요청 메모 (선택)</label>
            <input value={reqMemo} onChange={e => setReqMemo(e.target.value)} disabled={!reqAssignee}
              placeholder="예: 11/10 출고 맞춰서 발주까지 부탁해요"
              className={fieldBox()} />
            {!!reqAssignee && !reqFor.master_linked && (
              <div className="mt-2 text-xs px-3 py-1.5 rounded-lg bg-amber-50 border border-amber-200 text-amber-800">
                마스터 미연결 상담은 요청할 수 없습니다 — 요청받은 직원은 상담을 고칠 수 없어 주문서로 전환하지 못합니다.
                상담일지를 열어 지점 · 담당자를 마스터에서 고르거나 등록한 뒤 요청하세요.
              </div>
            )}
            {reqErr && <div className="mt-2 text-xs text-red-600">{reqErr}</div>}
            <div className="flex justify-end gap-2 mt-4">
              <button onClick={() => setReqFor(null)} className="px-3 py-1.5 border border-slate-400 rounded-lg text-sm">닫기</button>
              <button onClick={submitRequest} disabled={reqBusy || !reqAssignee || !reqFor.master_linked}
                className={btnCls('primary', 'md')}>
                {reqBusy ? '저장 중...' : '요청 보내기'}
              </button>
            </div>
          </div>
        </div>
      )}

      <p className="text-xs text-slate-500 mt-2">
        저장 시 업무일지에 자동 기재됩니다 · 주문 전환된 상담은 수정 잠금(이력 보존) ·
        체크박스로 품목을 선택해 이전 상담을 복사할 수 있습니다 (같은 상담의 품목만 함께)
      </p>
    </div>
  )
}
