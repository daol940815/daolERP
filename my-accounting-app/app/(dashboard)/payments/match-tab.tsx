'use client'

import { Fragment, useCallback, useEffect, useMemo, useState } from 'react'
import { useInvoiceRestDialog } from '@/components/payments/invoice-rest-dialog'
import Link from 'next/link'
import { useNotifRefresh, requestNotifRefresh } from '@/lib/use-notif-refresh'
import ReasonPicker, { reasonReady, type ReasonValue } from '@/components/payments/ReasonPicker'
import PayFilterBar, { passPayFilter, usePayFilter, type StaffScope } from '@/components/payments/PayFilterBar'
import { OrderNoLink } from '@/components/payments/OrderPreview'
import { kindLabel, type CardEntry, type RecVat } from '@/lib/payment-kind'
import InvoiceLinkModal from '../sales-cycle/invoice-link-modal'
import { saveInvoiceLinks } from '../sales-cycle/billing-ask'
import { btnCls, chipCls, fieldBox } from '@/components/ui/kit'
import { Modal } from '@/components/ui/modal'

import { confirmDialog } from '@/components/ui/confirm-dialog'
// 결제 확인 (1300, 2026-11-13 사용자 확정 — 시안 docs/mockups/결제처리_시안.html)
// 영업지원이 주문 상세에 남긴 결제 기록(1차)을 카드 매출 · 통장 입금 원본과 대조해 확정한다(2차).
// 방식 · 과세 구분(1304, 2026-11-18): 기록한 구분과 원본의 구분이 다르면 '구분 다름'으로 보여 주고 확정을 막는다(서버도 거부).
// 시스템은 후보만 붙이고, 확정은 사람이 누른다. 확정하면 기록의 주문별 금액대로 수금 매칭이 만들어져 미수가 줄어든다.

type Method = 'card' | 'transfer' | 'invoice'
interface Cand {
  source_type: 'bank' | 'card'; source_id: string; tx_date: string; label: string
  amount: number; remaining: number; strength: 'strong' | 'weak' | 'mismatch' | 'over'; reason: string
  excess?: number; hint?: string | null   // over = 카드 금액이 기록보다 큼(1313, 2026-12-04)
  fix?: string | null                       // 확정이 막힌 이유와 푸는 방법(2026-12-08)
  // 여러 주문 합계 입금 — 같은 매출처 대기 통장 기록 여러 건의 합계와 같은 입금. 함께 확정한다(2026-12-08, 시안 docs/mockups/통장_여러주문합계입금_시안.html)
  rest?: number   // 일부 입금이 붙은 기록의 남은 금액과 같은 입금 — '붙이기'로 처리
  multi?: { record_ids: string[]; sum: number; items: { record_id: string; order_nos: string; amount: number; by: string | null; method: Method }[]; note: string }
  via_invoice?: { id: string; issue_date: string; total: number; unpaid: number; link: number }   // 연결된 계산서 합계와 같은 입금 — 확정 = 계산서에 입금 연결(1316)
  // 같은 승인번호 결제 기록 묶음 — 개별 확정 대신 함께 확정한다(2026-12-08, 시안 docs/mockups/카드_같은승인번호_함께확정_시안.html)
  group?: { record_ids: string[]; sum: number; items: { record_id: string; order_nos: string; amount: number; by: string | null }[]; note: string; problem: string | null }
  kind?: string | null; kind_diff?: boolean
  learn?: string | null   // 통장: 확정할 때 매출처 통장 키워드로 기록할 입금자 표기 (2026-11-25)
  bundle?: { source_id: string; tx_date: string; approval_number: string; amount: number; void_paid?: boolean }[]   // 카드 분할 결제 묶음
}
interface Row {
  id: string; method: Method; pay_date: string; amount: number
  approval_number: string | null; card_last4: string | null; depositor_name: string | null; due_date: string | null
  card_name?: string | null   // 등록 카드 이름(122)
  partial_paid?: number   // 이미 직접 붙어 있는 통장 수금(일부 입금)
  // 카드 일괄 확정 — 대상이면 bulk(같은 카드 매출에 붙는 기록 묶음), 아니면 bulk_skip(이유)
  bulk?: { source_id: string; record_ids: string[]; card_amount: number; tx_date: string } | null
  bulk_skip?: string | null
  memo: string | null; vendor_id?: string | null; vendor_name: string | null; created_by_name: string | null; created_at: string
  confirmed_by_name: string | null; confirmed_at: string | null
  orders: { order_id: string; order_no: string | null; amount: number }[]
  candidates: Cand[]; flag: 'ready' | 'mismatch' | 'overdue' | 'waiting' | null; wait_days: number
  weak_more?: number; excluded_other?: { n: number; names: string[] }   // 금액만 같은 입금 중 싣지 않은 건수 · 다른 거래처 입금으로 보여 뺀 것(2026-12-08)
  invoice_linked: number | null
  matched: { source_type: string; label: string; paid_date: string; amount: number }[]
  mine: boolean
  card_entry?: CardEntry | null; vat_kind?: RecVat | null
  invoice_kind?: string | null; invoice_kind_diff?: boolean
  last_release?: { text: string; by: string | null; at: string } | null
  staff_ids?: string[]; staff_names?: string[]
  // over = 계산서에 남은 금액이 기록보다 큼(1316, 2026-12-08 — 이전 주문과 합쳐 발행한 계산서): [연결…] 창에서 남는 금액이 무엇인지 고른다
  invoice_by_approval?: { found: boolean; id?: string; issue_date?: string; total?: number; remaining?: number; tax_type?: string | null; counterparty?: string | null; linked_here?: number; problem?: string | null
    over?: boolean; need?: number; excess?: number; siblings?: number; sibling_need?: number; hint?: string | null } | null
}
// 취소 대기 (1305): 1차에서 남긴 취소 줄 — 카드 매출의 취소 행 · 홈택스 취소 계산서와 매칭해 확정한다
interface CancelCand { kind: 'card' | 'invoice' | 'bank'; label: string; date: string; amount: number; note: string; neg_invoice_id?: string; pos_invoice_id?: string; tx_id?: string }
interface CancelRow {
  id: string; method: Method; cancel_date: string; amount: number; reason_text: string | null; created_by_name: string | null; vendor_name: string | null
  orig: { id: string; pay_date: string; amount: number; approval_number: string | null; confirmed: boolean }
  orders: { order_id: string; order_no: string | null; amount: number }[]
  candidates: CancelCand[]; note: string | null
}
interface Found {
  source_type: 'bank' | 'card'; id: string; tx_date: string; label: string; vendor_name: string | null
  amount: number; remaining: number
  kind?: string | null; kind_diff?: boolean
}

const won = (n: number) => n.toLocaleString('ko-KR')
const SHORT: Record<Method, string> = { card: '카드', transfer: '계좌이체', invoice: '계산서 발행' }
const BADGE: Record<Method, string> = {
  card: 'bg-violet-50 text-violet-700', transfer: 'bg-blue-50 text-blue-700', invoice: 'bg-indigo-50 text-indigo-700',
}
const clue = (r: Row) => r.method === 'card'
  ? [r.approval_number && `승인 ${r.approval_number}`, r.card_last4 && `카드 뒤 ${r.card_last4}${r.card_name ? `(${r.card_name})` : ''}`].filter(Boolean).join(' · ')
  : r.method === 'transfer' ? (r.depositor_name ? `입금자 ${r.depositor_name}` : '입금자 미기재')
    : [r.approval_number && `계산서 승인 ${r.approval_number}`, r.due_date ? `입금 예정 ${r.due_date}` : '입금 예정일 미기재'].filter(Boolean).join(' · ')

type Kpi = 'all' | 'ready' | 'mismatch' | 'overdue'

// 결제 확인 › 매칭 대기 탭 (2026-11-16 탭 통합 — 제목 · 탭 줄은 page.tsx)
export default function MatchTab() {
  const [tab, setTab] = useState<'pending' | 'confirmed'>('pending')
  const [rows, setRows] = useState<Row[]>([])
  const [cancels, setCancels] = useState<CancelRow[]>([])
  const [latest, setLatest] = useState<{ card: string | null; bank: string | null }>({ card: null, bank: null })
  const [canEdit, setCanEdit] = useState(false)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [msg, setMsg] = useState<string | null>(null)
  const [kpi, setKpi] = useState<Kpi>('all')
  const [method, setMethod] = useState<Method | 'all'>('all')
  const [mineOnly, setMineOnly] = useState(false)
  // 공통 필터 줄 (2026-11-18) — 지점 담당(기본 내 담당) · 기간(결제일 기준) · 검색. 전체 현황 · 결제 안내 대상과 조건을 함께 쓴다
  const { filter, update, applyScope } = usePayFilter()
  const [scope, setScope] = useState<StaffScope | null>(null)
  const [busyId, setBusyId] = useState<string | null>(null)
  // 다른 입금 찾기
  const [findId, setFindId] = useState<string | null>(null)
  const [findQ, setFindQ] = useState('')
  const [findAmount, setFindAmount] = useState(true)
  const [found, setFound] = useState<Found[]>([])
  const [finding, setFinding] = useState(false)
  const [relId, setRelId] = useState<string | null>(null)            // 매칭 해제 사유 창이 열린 기록
  const [relReason, setRelReason] = useState<ReasonValue | null>(null)
  const [showOtherKind, setShowOtherKind] = useState(false)   // 다른 입금 찾기 — 구분이 다른 카드 매출도 보기
  // 통장 키워드 기록 체크 칸 — 기본 체크(2026-11-25 사용자 결정). 체크를 푼 후보(기록id:원본id)만 모은다
  const [noLearn, setNoLearn] = useState<Set<string>>(new Set())
  // 금액만 같은 입금(근거 없음)은 접어 두고, 키워드 기록도 기본 해제 — 엉뚱한 입금자가 매출처 키워드로 쌓이지 않게 (2026-12-08 사용자 결정)
  const amountOnly = (c: Cand) => c.source_type === 'bank' && c.strength === 'weak'
  const [yesLearn, setYesLearn] = useState<Set<string>>(new Set())
  const [openWeak, setOpenWeak] = useState<Set<string>>(new Set())
  const learnOn = (r: Row, c: Cand) => !!c.learn && (amountOnly(c) ? yesLearn.has(`${r.id}:${c.source_id}`) : !noLearn.has(`${r.id}:${c.source_id}`))
  // 다른 입금 찾기 — 카드 승인 여러 건을 골라 함께 확정(분할 결제, 2026-11-25)
  const [multi, setMulti] = useState<Set<string>>(new Set())
  // 다른 입금 찾기(통장) — 같은 매출처의 다른 대기 기록을 함께 확정 · 통장 입금 여러 건 묶기 (2026-12-08 — 기록 여러 건 ↔ 입금 여러 건)
  const [withRecs, setWithRecs] = useState<Set<string>>(new Set())
  // ① 계산서 연결 창 (계산서 발행 기록, 2026-11-25)
  const [linkFor, setLinkFor] = useState<Row | null>(null)
  // 카드 일괄 확정 (2026-12-10) — 체크한 묶음(카드 매출 id)들
  const [bulkSel, setBulkSel] = useState<Set<string>>(new Set())
  const [bulkBusy, setBulkBusy] = useState<string | null>(null)
  const [bulkResult, setBulkResult] = useState<{ ok: number; fail: { label: string; error: string }[]; amount: number } | null>(null)
  // 계산서 일괄 연결 (2026-12-10) — 체크한 계산서 발행 기록 id들
  const [linkSel, setLinkSel] = useState<Set<string>>(new Set())
  const [linkBusy, setLinkBusy] = useState<string | null>(null)
  const [linkResult, setLinkResult] = useState<{ ok: number; fail: { label: string; error: string }[]; amount: number; note: string | null } | null>(null)
  // 계산서 대금이 입금의 일부일 때 나머지 금액의 계정을 묻는 창 (1319)
  const restDlg = useInvoiceRestDialog()

  const load = useCallback(async () => {
    setLoading(true); setError(null)
    const res = await fetch(`/api/payment-records?state=${tab}`)
    const json = await res.json().catch(() => ({}))
    if (!res.ok) { setError(json.error ?? '조회 실패'); setRows([]); setCancels([]) }
    else { setRows(json.rows ?? []); setCancels(json.cancels ?? []); setLatest(json.latest ?? { card: null, bank: null }); setCanEdit(!!json.can_edit); setScope(json.scope ?? null); applyScope(json.scope) }
    setLoading(false)
  }, [tab, applyScope])
  useEffect(() => { load() }, [load])
  useNotifRefresh(load)

  const counts = useMemo(() => ({
    all: rows.length,
    amount: rows.reduce((s, r) => s + r.amount, 0),
    ready: rows.filter(r => r.flag === 'ready').length,
    mismatch: rows.filter(r => r.flag === 'mismatch').length,
    overdue: rows.filter(r => r.flag === 'overdue').length,
  }), [rows])

  const filtered = useMemo(() => rows.filter(r => {
    if (tab === 'pending' && kpi !== 'all' && r.flag !== kpi) return false
    if (method !== 'all' && r.method !== method) return false
    if (mineOnly && !r.mine) return false
    return passPayFilter(filter, {
      staff_ids: r.staff_ids, date: r.pay_date,
      fields: {
        vendor: r.vendor_name, order: r.orders.map(o => o.order_no ?? '').join(' '), approval: r.approval_number, depositor: r.depositor_name,
        amount: [r.amount, ...r.orders.map(o => o.amount)].join(' '), manager: [r.created_by_name, r.memo].filter(Boolean).join(' '),
      },
    })
  }), [rows, tab, kpi, method, mineOnly, filter])
  const noneCount = useMemo(() => rows.filter(r => !(r.staff_ids ?? []).length).length, [rows])
  // 화면에는 100건씩 그린다(검색 · 필터 · 건수는 전체 기준) — 기록이 수천 건이 돼도 화면이 버벅이지 않게 (2026-11-18)
  const [shown, setShown] = useState(100)
  // 일괄 확정 묶음 — 화면에 보이는(필터를 거친) 대기 기록 기준. 묶음의 기록이 모두 대기 목록에 있어야 한다
  const bulkUnits = useMemo(() => {
    const byId = new Map(rows.map(r => [r.id, r]))
    const m = new Map<string, { key: string; record_ids: string[]; rows: Row[]; card_amount: number; tx_date: string; sum: number }>()
    if (tab !== 'pending') return m
    for (const r of filtered.slice(0, shown)) {   // 화면에 보이는 줄만
      const b = r.bulk; if (!b || m.has(b.source_id)) continue
      const rs = b.record_ids.map(id => byId.get(id)).filter((x): x is Row => !!x)
      if (rs.length !== b.record_ids.length) continue
      m.set(b.source_id, { key: b.source_id, record_ids: b.record_ids, rows: rs, card_amount: b.card_amount, tx_date: b.tx_date, sum: rs.reduce((x, y) => x + y.amount, 0) })
    }
    return m
  }, [rows, filtered, tab, shown])
  const bulkPicked = useMemo(() => Array.from(bulkUnits.values()).filter(u => bulkSel.has(u.key)), [bulkUnits, bulkSel])
  const bulkCount = (us: { record_ids: string[] }[]) => us.reduce((x, u) => x + u.record_ids.length, 0)
  const toggleBulk = (key: string) => setBulkSel(prev => { const n = new Set(prev); if (n.has(key)) n.delete(key); else n.add(key); return n })
  // 승인번호 일치 계산서에 붙일 연결(기록의 주문별 금액대로 · 기록 남은 몫 · 계산서 남은 금액까지)
  const approvalLinks = (r: Row) => {
    const v = r.invoice_by_approval
    const links = [] as { orderId: string; taxInvoiceId: string; amount: number; issueDate: string }[]
    if (!v?.found || !v.id) return links
    let room = Math.min(r.amount - (r.invoice_linked ?? 0), v.remaining ?? 0)
    for (const o of r.orders) {
      if (room <= 0) break
      const a = Math.min(o.amount, room)
      if (a > 0) links.push({ orderId: o.order_id, taxInvoiceId: v.id, amount: a, issueDate: v.issue_date ?? '' })
      room -= a
    }
    return links
  }
  // 계산서 일괄 연결 판정 (2026-12-10) — 지금 [연결]을 한 번 누르면 바로 연결되는 기록만. 돌려주는 값: 대상이면 null, 아니면 제외 이유
  //   한 계산서를 주문 여러 건의 기록으로 나눠 적은 경우(계산서가 이 기록보다 크지만 남는 금액이 같은 승인번호의 다른 대기 기록 몫과 딱 맞음)는 대상.
  const linkSkip = (r: Row): string | null => {
    if (r.method !== 'invoice') return '계산서 발행 기록이 아닙니다'
    const v = r.invoice_by_approval
    if (!r.approval_number) return '승인번호 미기재 — 연결 창에서 직접 연결하세요'
    if (!v?.found) return '같은 승인번호의 홈택스 계산서가 아직 없습니다'
    if (r.amount - (r.invoice_linked ?? 0) <= 0) return '이미 모두 연결됨'
    if (v.problem) return v.problem
    if ((v.remaining ?? 0) <= 0) return '계산서에 남은 금액이 없습니다(다른 주문에 연결됨)'
    if (v.over && (v.excess ?? 0) > 0) return `계산서가 기록보다 ${won(v.excess ?? 0)}원 큽니다 — 남는 금액이 무엇인지 골라야 합니다([연결…])`
    if (r.invoice_kind_diff) return '기록한 과세 구분이 연결된 계산서와 다릅니다'
    return approvalLinks(r).length ? null : '연결할 금액이 없습니다'
  }
  // 계산서 일괄 연결 대상 — 화면에 보이는 줄 중 [연결]이 바로 되는 계산서 발행 기록
  const linkable = tab === 'pending' ? filtered.slice(0, shown).filter(r => r.method === 'invoice' && linkSkip(r) === null) : []
  const linkPicked = linkable.filter(r => linkSel.has(r.id))
  const linkAmt = (r: Row) => approvalLinks(r).reduce((x, l) => x + l.amount, 0)
  const runLinkBulk = async () => {
    const list = linkPicked
    if (!list.length) return
    const total = list.reduce((x, r) => x + linkAmt(r), 0)
    const lines = list.slice(0, 15).map(r => `${r.orders.map(o => o.order_no ?? '').join(', ')} · ${r.vendor_name ?? ''} · 계산서 ${r.invoice_by_approval?.issue_date ?? ''} ${won(r.invoice_by_approval?.total ?? 0)}원 → ${won(linkAmt(r))}원 연결`)
    if (!(await confirmDialog(`계산서 ${list.length}건을 주문에 연결할까요?\n연결 합계 ${won(total)}원 — 결제 기록에 적은 승인번호와 같은 홈택스 계산서만 모았습니다.\n\n${lines.join('\n')}${list.length > 15 ? `\n… 외 ${list.length - 15}건` : ''}\n\n연결은 확정이 아닙니다 — 기록은 입금이 붙을 때까지 매칭 대기에 남습니다.\n계산서나 주문에 이미 입금이 붙어 있으면 연결하면서 수금 · 통장 계정(외상매출금)이 함께 맞춰집니다.`))) return
    setMsg(null); setLinkResult(null)
    let ok = 0, amount = 0
    const fail: { label: string; error: string }[] = []
    const notes: string[] = []
    for (let i = 0; i < list.length; i++) {   // 건마다 따로 — 서버가 연결 직전에 계산서 · 주문 남은 금액을 다시 검사한다
      const r = list[i]
      setLinkBusy(`연결 중… ${i + 1} / ${list.length}`)
      const res = await saveInvoiceLinks(approvalLinks(r))
      if (res.ok) { ok++; amount += linkAmt(r); if (/이월/.test(res.message)) notes.push(res.message) }
      else fail.push({ label: r.orders.map(o => o.order_no ?? '').join(', '), error: res.message })
    }
    setLinkBusy(null); setLinkSel(new Set())
    setLinkResult({ ok, fail, amount, note: notes.length ? `계산서에 이미 붙어 있던 입금이 주문 수금으로 넘어간 건 ${notes.length}건` : null })
    requestNotifRefresh(); load()
  }
  const runBulk = async () => {
    const units = bulkPicked
    if (!units.length) return
    const total = units.reduce((x, u) => x + u.sum, 0)
    const lines = units.slice(0, 15).map(u => `${u.rows.map(r => r.orders.map(o => o.order_no ?? '').join(', ')).join(' + ')} · ${u.rows[0].vendor_name ?? ''} · 카드 ${u.tx_date.slice(5)} ${won(u.card_amount)}원${u.rows.length > 1 ? ` = ${u.rows.map(r => won(r.amount)).join(' + ')}` : ''}`)
    if (!(await confirmDialog(`카드 결제 ${bulkCount(units)}건(카드 매출 ${units.length}건)을 확정할까요?\n합계 ${won(total)}원 — 승인번호가 일치하고 금액이 카드와 같은 건만 모았습니다.\n\n${lines.join('\n')}${units.length > 15 ? `\n… 외 ${units.length - 15}건` : ''}\n\n같은 승인번호 묶음은 전부 되거나 전부 안 됩니다. 묶음끼리는 따로 처리되어 하나가 실패해도 나머지는 확정됩니다.`))) return
    setMsg(null); setBulkResult(null)
    let ok = 0, amount = 0
    const fail: { label: string; error: string }[] = []
    const byKey = new Map(units.map(u => [u.record_ids.join(','), u]))
    for (let i = 0; i < units.length; i += 10) {   // 10묶음씩 — 건마다 확정 · 동기화라 나눠 보낸다
      setBulkBusy(`확정 중… ${Math.min(i + 10, units.length)} / ${units.length}`)
      const part = units.slice(i, i + 10)
      const res = await fetch('/api/payment-records/confirm-bulk', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ units: part.map(u => ({ record_ids: u.record_ids, source_id: u.key })) }) })
      const json = await res.json().catch(() => ({}))
      if (!res.ok) { for (const u of part) fail.push({ label: u.rows.map(r => r.orders.map(o => o.order_no ?? '').join(', ')).join(' · '), error: json.error ?? '확정 실패' }); continue }
      for (const x of (json.results ?? []) as { record_ids: string[]; ok: boolean; error?: string }[]) {
        const u = byKey.get(x.record_ids.join(','))
        if (x.ok) { ok += x.record_ids.length; amount += u?.sum ?? 0 }
        else fail.push({ label: u ? u.rows.map(r => r.orders.map(o => o.order_no ?? '').join(', ')).join(' · ') : '기록', error: x.error ?? '확정 실패' })
      }
    }
    setBulkBusy(null); setBulkSel(new Set()); setBulkResult({ ok, fail, amount })
    requestNotifRefresh(); load()
  }
  useEffect(() => { setShown(100) }, [filter, tab, kpi, method, mineOnly])

  type Src = { source_type: 'bank' | 'card'; source_id: string; tx_date: string; label: string; learn?: string | null
    parts?: { source_id: string; amount: number; tx_date: string; approval_number?: string }[] }
  // 카드 금액이 기록보다 큼 (2026-12-04 — 시안 docs/mockups/카드금액큼_확정_시안.html): 남는 금액이 무엇인지 반드시 고른다(기본 선택 없음)
  type OverKind = 'prior' | 'other' | 'wrong' | 'record'
  const [over, setOver] = useState<{ r: Row; src: Src; card: number; excess: number; hint?: string | null; group?: Cand['group'] } | null>(null)
  const [overKind, setOverKind] = useState<OverKind | null>(null)
  const [overReason, setOverReason] = useState<ReasonValue | null>(null)
  const [overMemo, setOverMemo] = useState('')
  const openOver = (r: Row, src: Src, card: number, excess: number, hint?: string | null, group?: Cand['group']) => {
    setOver({ r, src, card, excess, hint, group }); setOverKind(null); setOverReason(null); setOverMemo('')
  }
  // 같은 승인번호 기록 함께 확정 — 전부 되거나 전부 안 된다(서버). 남는 금액이 없으면 excess 없이 부른다
  const confirmGroup = async (r: Row, c: Cand, excess?: Record<string, unknown>) => {
    const g = c.group; if (!g) return false
    if (!excess && !(await confirmDialog(`같은 승인번호 결제 기록 ${g.items.length}건을 함께 확정할까요?\n\n원본: ${c.label} ${c.tx_date} ${won(c.amount)}원\n\n${g.items.map(i => `${i.order_nos} ${won(i.amount)}원`).join('\n')}\n합계 ${won(g.sum)}원`))) return false
    setBusyId(r.id); setMsg(null)
    const res = await fetch('/api/payment-records/confirm-group', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ record_ids: g.record_ids, source_id: c.source_id, excess: excess ?? null }),
    })
    const json = await res.json().catch(() => ({}))
    setBusyId(null)
    if (!res.ok) { setMsg(json.error ?? '함께 확정 실패'); return false }
    setMsg(`${g.items.length}건을 함께 확정했습니다 — 합계 ${won(g.sum)}원, 각 주문의 미수가 줄었습니다.${excess?.kind === 'prior' && !json.warning ? ' 남는 금액은 이전 처리분(일부)으로 표시했습니다.' : excess?.kind === 'other' ? ' 남는 금액은 카드 잔액으로 남겼습니다.' : ''}${json.warning ? ` ${json.warning}` : ''}`)
    restDlg.ask(json.need_rest); setFindId(null); requestNotifRefresh(); load()
    return true
  }
  const overReady = overKind === 'other' || (overKind === 'prior' && reasonReady(overReason) && overMemo.trim().length >= 2)
  const submitOver = async () => {
    if (!over || !overReady) return
    const excess = overKind === 'prior' ? { kind: 'prior', reason: overReason, memo: overMemo } : { kind: 'other' }
    const gc = over.group ? over.r.candidates.find(c => c.group && c.source_id === over.src.source_id) : null
    const ok = gc ? await confirmGroup(over.r, gc, excess) : await confirmWith(over.r, over.src, excess)
    if (ok) setOver(null)
  }
  const confirmWith = async (r: Row, src: Src, excess?: Record<string, unknown>) => {
    const orders = r.orders.map(o => `${o.order_no ?? ''} ${won(o.amount)}원`).join('\n')
    const learn = src.source_type === 'bank' && src.learn ? src.learn : null   // 체크 여부는 candSrc 가 이미 반영했다
    const what = src.parts?.length
      ? `${src.label}\n${src.parts.map(p => `  ${p.tx_date}${p.approval_number ? ` 승인 ${p.approval_number}` : ''} ${won(p.amount)}원`).join('\n')}`
      : `${src.label} ${src.tx_date}`
    if (!excess && !(await confirmDialog(`이 결제를 확정할까요?\n\n기록: ${SHORT[r.method]} ${r.pay_date} ${won(r.amount)}원\n원본: ${what}\n\n주문별 수금 처리\n${orders}${learn ? `\n\n입금자 "${learn}"를 ${r.vendor_name ?? '매출처'} 통장 키워드로 기록합니다.` : ''}`))) return false
    setBusyId(r.id); setMsg(null)
    const sources = src.parts?.length
      ? src.parts.map(p => ({ source_type: src.source_type, source_id: p.source_id, amount: p.amount }))
      : [{ source_type: src.source_type, source_id: src.source_id, amount: r.amount }]
    const res = await fetch(`/api/payment-records/${r.id}/confirm`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ sources, learn_keyword: learn, excess: excess ?? null }),
    })
    const json = await res.json().catch(() => ({}))
    setBusyId(null)
    if (!res.ok) { setMsg(json.error ?? '확정 실패'); return false }
    setMsg(`확정했습니다 — ${r.vendor_name ?? ''} ${won(r.amount)}원, 주문 ${r.orders.length}건의 미수가 줄었습니다.${excess?.kind === 'prior' && !json.warning ? ' 남는 금액은 이전 처리분(일부)으로 표시했습니다.' : excess?.kind === 'other' ? ' 남는 금액은 카드 잔액으로 남겼습니다.' : ''}${json.keyword ? ` 통장 키워드 "${json.keyword}"를 기록했습니다.` : ''}${json.warning ? ` ${json.warning}` : ''}`)
    restDlg.ask(json.need_rest); setFindId(null); setMulti(new Set()); requestNotifRefresh(); load()
    return true
  }
  // 승인번호 일치 계산서 바로 연결 (2026-12-03) — 기록의 주문별 금액대로, 계산서 남은 금액 · 기록 남은 몫까지만
  // 계산서가 기록보다 큼 (1316) — 남는 금액이 무엇인지 고른 뒤 연결한다. 이전 주문분이면 계산서의 남는 금액을 이전 처리분으로 표시
  type InvOverKind = 'prior' | 'other' | 'unknown' | 'record'
  const [invOver, setInvOver] = useState<Row | null>(null)
  const [invOverKind, setInvOverKind] = useState<InvOverKind | null>(null)
  const [invOverReason, setInvOverReason] = useState<ReasonValue | null>(null)
  const [invOverMemo, setInvOverMemo] = useState('')
  const openInvOver = (r: Row) => { setInvOver(r); setInvOverKind(null); setInvOverReason(null); setInvOverMemo('') }
  const invOverReady = invOverKind === 'other' || (invOverKind === 'prior' && ((invOver?.invoice_by_approval?.excess ?? 0) <= 0 || (reasonReady(invOverReason) && invOverMemo.trim().length >= 2)))
  const submitInvOver = async () => {
    const r = invOver, v = r?.invoice_by_approval
    if (!r || !v?.id || !invOverReady) return
    const linked = await linkByApproval(r, true)
    if (!linked) return
    if (invOverKind === 'prior' && (v.excess ?? 0) > 0) {
      const res = await fetch(`/api/payment-records/${r.id}/invoice-excess`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ invoice_id: v.id, reason: invOverReason, memo: invOverMemo }),
      })
      const json = await res.json().catch(() => ({}))
      setMsg(res.ok ? `계산서를 연결하고, 남는 ${won(json.amount ?? 0)}원을 이전 처리분으로 표시했습니다.` : `계산서는 연결했지만 남는 금액을 이전 처리분으로 표시하지 못했습니다: ${json.error ?? ''}`)
      load()
    }
    setInvOver(null)
  }
  // 여러 주문 합계 입금 함께 확정 — 입금을 기록마다 자기 금액만큼 나눠 쓴다. 전부 되거나 전부 안 된다(서버)
  const confirmMulti = async (r: Row, c: Cand) => {
    const g = c.multi; if (!g) return
    if (!(await confirmDialog(`여러 주문 합계 입금 — ${g.items.length}건을 함께 확정할까요?\n\n입금: ${c.label} ${c.tx_date} ${won(c.amount)}원\n\n${g.items.map(i => `${i.order_nos} · ${SHORT[i.method]} ${won(i.amount)}원`).join('\n')}\n합계 ${won(g.sum)}원\n\n이 입금을 주문 ${g.items.length}건에 각 기록 금액만큼 나눠 수금으로 잡습니다. 남는 금액은 없습니다.`))) return
    setBusyId(r.id); setMsg(null)
    const res = await fetch('/api/payment-records/confirm-multi', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ record_ids: g.record_ids, source_id: c.source_id }),
    })
    const json = await res.json().catch(() => ({}))
    setBusyId(null)
    if (!res.ok) { setMsg(json.error ?? '함께 확정 실패'); return }
    setMsg(`${g.items.length}건을 함께 확정했습니다 — 입금 ${won(g.sum)}원을 주문 ${g.items.length}건에 나눠 수금으로 잡았습니다.`)
    restDlg.ask(json.need_rest); setFindId(null); requestNotifRefresh(); load()
  }
  // 일부 입금으로 붙이기 — 입금에 남은 금액만큼(기록의 남은 금액까지) 기록의 주문에 직접 수금으로 붙인다. 다 차면 기록이 자동 확정된다
  const attachPart = async (r: Row, src: { id: string; tx_date: string; label: string; remaining: number }) => {
    const rest = r.amount - (r.partial_paid ?? 0), use = Math.min(rest, src.remaining)
    if (!(await confirmDialog(`이 입금을 기록에 붙일까요?\n\n기록: ${SHORT[r.method]} ${r.pay_date} ${won(r.amount)}원${r.partial_paid ? ` (이미 ${won(r.partial_paid)}원 붙음)` : ''}\n입금: ${src.label} ${src.tx_date} ${won(src.remaining)}원\n\n붙이는 금액 ${won(use)}원 — 주문 미수가 그만큼 줄어듭니다.\n${use >= rest ? '남은 금액이 모두 채워져 기록이 확정됩니다.' : `남은 ${won(rest - use)}원이 들어올 때까지 기록은 매칭 대기에 남습니다.`}`))) return
    setBusyId(r.id); setMsg(null)
    const res = await fetch(`/api/payment-records/${r.id}/attach`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ source_id: src.id }) })
    const json = await res.json().catch(() => ({}))
    setBusyId(null)
    if (!res.ok) { setMsg(json.error ?? '붙이기 실패'); return }
    setMsg(json.confirmed ? `입금 ${won(json.attached ?? 0)}원을 붙였고 기록 금액이 모두 채워져 확정했습니다.` : `일부 입금 ${won(json.attached ?? 0)}원을 붙였습니다 — 남은 ${won(json.rest ?? 0)}원. 기록은 매칭 대기에 남습니다.`)
    restDlg.ask(json.need_rest); setFindId(null); setMulti(new Set()); setWithRecs(new Set()); requestNotifRefresh(); load()
  }
  // 기록 여러 건 ↔ 통장 입금 여러 건 함께 확정 — 기록은 결제일순, 입금은 입금일순으로 앞에서부터 채운다(서버). 전부 되거나 전부 안 된다
  const confirmBundle = async (r: Row, recs: Row[], pick: Found[], left: number) => {
    const recSum = recs.reduce((x, y) => x + y.amount, 0)
    if (!(await confirmDialog(`함께 확정할까요?\n\n기록 ${recs.length}건 · 합계 ${won(recSum)}원\n${recs.map(x => `  ${x.orders.map(o => o.order_no ?? '').join(', ')} · ${SHORT[x.method]} ${won(x.amount)}원`).join('\n')}\n\n통장 입금 ${pick.length}건 · 남은 금액 합계 ${won(recSum + left)}원\n${pick.map(c => `  ${c.tx_date} ${c.label} ${won(c.remaining)}원`).join('\n')}\n\n기록은 결제일순, 입금은 입금일순으로 앞에서부터 채웁니다.${left > 0 ? `\n입금에 남는 ${won(left)}원은 마지막 입금에 그대로 남아 입금대장에 보입니다.` : ''}`))) return
    setBusyId(r.id); setMsg(null)
    const res = await fetch('/api/payment-records/confirm-multi', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ record_ids: recs.map(x => x.id), source_ids: pick.map(c => c.id), allow_left: left > 0 }),
    })
    const json = await res.json().catch(() => ({}))
    setBusyId(null)
    if (!res.ok) { setMsg(json.error ?? '함께 확정 실패'); return }
    setMsg(`기록 ${recs.length}건을 통장 입금 ${pick.length}건으로 함께 확정했습니다 — ${won(recSum)}원.${left > 0 ? ` 입금에 남은 ${won(left)}원은 입금대장에 남습니다.` : ''}`)
    restDlg.ask(json.need_rest); setFindId(null); setMulti(new Set()); setWithRecs(new Set()); requestNotifRefresh(); load()
  }
  // 연결된 계산서 합계와 같은 입금으로 확정 (1316) — 그 입금을 계산서에 붙인다
  const confirmVia = async (r: Row, c: Cand) => {
    const vi = c.via_invoice; if (!vi) return
    if (!(await confirmDialog(`이 입금을 계산서에 붙여 확정할까요?\n\n입금: ${c.label} ${c.tx_date} ${won(c.amount)}원\n계산서: ${vi.issue_date} ${won(vi.total)}원\n\n이 주문(${r.orders.map(o => o.order_no ?? '').join(', ')})에는 ${won(vi.link)}원만 수금으로 잡히고, 계산서는 입금 확인 상태가 됩니다.`))) return
    setBusyId(r.id); setMsg(null)
    const res = await fetch(`/api/payment-records/${r.id}/confirm-via-invoice`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ transaction_id: c.source_id, invoice_id: vi.id }),
    })
    const json = await res.json().catch(() => ({}))
    setBusyId(null)
    if (!res.ok) { setMsg(json.error ?? '확정 실패'); return }
    setMsg(`확정했습니다 — 입금 ${won(c.amount)}원을 계산서에 붙였고, 주문에는 ${won(vi.link)}원이 수금으로 잡혔습니다.${json.warning ? ` ${json.warning}` : ''}`)
    requestNotifRefresh(); load()
  }
  const linkByApproval = async (r: Row, skipAsk = false): Promise<boolean> => {
    const v = r.invoice_by_approval
    if (!v?.found || !v.id) return false
    const links = approvalLinks(r)
    if (!links.length) return false
    if (!skipAsk && !(await confirmDialog(`승인번호가 같은 계산서(${v.issue_date} ${won(v.total ?? 0)}원)를 주문 ${r.orders.map(o => o.order_no ?? '').join(', ')}에 ${won(links.reduce((x, l) => x + l.amount, 0))}원 연결할까요?`))) return false
    setBusyId(r.id); setMsg(null)
    const res = await saveInvoiceLinks(links)
    setBusyId(null)
    setMsg(res.message)
    if (res.ok) { requestNotifRefresh(); load() }
    return !!res.ok
  }
  const candSrc = (r: Row, c: Cand): Src => ({
    source_type: c.source_type, source_id: c.source_id, tx_date: c.tx_date, label: c.label, learn: learnOn(r, c) ? c.learn : null,
    parts: c.bundle?.map(b => ({ source_id: b.source_id, amount: b.amount, tx_date: b.tx_date, approval_number: b.approval_number })),
  })

  const confirmCancel = async (c: CancelRow, cand: CancelCand) => {
    const effect = c.method === 'card'
      ? (c.orig.confirmed ? `원 결제의 수금 매칭이 ${won(c.amount)}원 줄고 주문 미수가 그만큼 늘어납니다.` : '원 결제가 아직 매칭 전이라 미수는 그대로입니다.')
      : c.method === 'invoice' ? '취소 계산서가 주문에 연결되고, 원 계산서에 붙어 있던 입금이 풀려 주문 미수가 다시 생깁니다.'
        : `입금 매칭은 그대로 두고 환불 출금 ${won(c.amount)}원을 주문에 붙입니다. 주문 미수가 그만큼 늘어납니다.`
    if (!(await confirmDialog(`이 취소를 확정할까요?\n\n취소 기록: ${SHORT[c.method]} ${c.cancel_date} −${won(c.amount)}원\n원본: ${cand.label} ${cand.date}\n\n${effect}\n확정한 취소는 되돌릴 수 없습니다.`))) return
    setBusyId(c.id); setMsg(null)
    const res = await fetch(`/api/payment-records/${c.id}/cancel-confirm`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(cand.kind === 'invoice' ? { neg_invoice_id: cand.neg_invoice_id, pos_invoice_id: cand.pos_invoice_id } : cand.kind === 'bank' ? { tx_id: cand.tx_id } : {}),
    })
    const json = await res.json().catch(() => ({}))
    setBusyId(null)
    if (!res.ok) { setMsg(json.error ?? '취소 확정 실패'); return }
    setMsg(json.message ?? '취소를 확정했습니다.')
    requestNotifRefresh(); load()
  }

  // 매칭 해제 — 사유를 항목에서 골라야 한다(1307). 사유 · 사람 · 시각이 이력에 남는다
  const release = async (r: Row) => {
    if (!reasonReady(relReason)) return
    setBusyId(r.id); setMsg(null)
    const res = await fetch(`/api/payment-records/${r.id}/confirm`, {
      method: 'DELETE', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ reason: relReason }),
    })
    const json = await res.json().catch(() => ({}))
    setBusyId(null)
    if (!res.ok) { setMsg(json.error ?? '매칭 해제 실패'); return }
    setMsg('매칭을 해제했습니다 — 기록이 매칭 대기로 돌아갔습니다.')
    setRelId(null); requestNotifRefresh(); load()
  }
  const when = (iso: string) => { const d = new Date(new Date(iso).getTime() + 9 * 3600000).toISOString(); return `${d.slice(5, 10)} ${d.slice(11, 16)}` }

  const runFind = async (r: Row, q = findQ, useAmount = findAmount) => {
    setFinding(true)
    const p = new URLSearchParams()
    if (q.trim()) p.set('q', q.trim())
    if (!useAmount) p.set('amount', '')
    else if (r.partial_paid) p.set('amount', String(r.amount - r.partial_paid))   // 일부 입금이 붙은 기록은 남은 금액으로 찾는다
    const res = await fetch(`/api/payment-records/${r.id}/sources?${p}`)
    const json = await res.json().catch(() => ({}))
    setFinding(false)
    if (!res.ok) { setMsg(json.error ?? '검색 실패'); setFound([]); return }
    const want = r.method === 'card' ? 'card' : 'bank'
    setFound(((json.candidates ?? []) as Found[]).filter(c => c.source_type === want))
  }
  const openFind = (r: Row) => {
    if (findId === r.id) { setFindId(null); return }
    setFindId(r.id); setFindQ(''); setFindAmount(r.method !== 'card'); setFound([]); setShowOtherKind(false); setMulti(new Set()); setWithRecs(new Set()); runFind(r, '', r.method !== 'card')
  }

  const kpiCard = (key: Kpi, label: string, value: string, sub: string, tone = 'text-slate-900') => (
    <button onClick={() => { setTab('pending'); setKpi(key) }}
      className={`text-left bg-white border rounded-xl px-3.5 py-2.5 ${tab === 'pending' && kpi === key ? 'border-slate-900 ring-1 ring-slate-900' : 'border-slate-300 hover:border-slate-400'}`}>
      <p className="text-xs font-bold text-slate-700">{label}</p>
      <p className={`text-xl font-extrabold tabular-nums ${tone}`}>{value}</p>
      <p className="text-xs text-slate-600">{sub}</p>
    </button>
  )
  const chip = (on: boolean, label: string, onClick: () => void) => (
    <button onClick={onClick}
      className={chipCls(on)}>
      {label}
    </button>
  )

  return (
    <div className="w-full">
      {invOver && (() => {
        const r = invOver, v = r.invoice_by_approval!
        const need = v.need ?? 0, sib = v.sibling_need ?? 0, excess = v.excess ?? 0
        const OPTS: { k: InvOverKind; t: string; d: string }[] = [
          { k: 'prior', t: '신규 ERP 이전 주문분', d: excess > 0 ? `${won(need)}원을 이 주문에 연결하고, 계산서의 남는 ${won(excess)}원은 이전 처리분으로 표시합니다(사유 · 메모 필수). 이 금액은 다른 주문의 연결 후보에서 빠집니다.` : `${won(need)}원을 이 주문에 연결합니다. 남는 금액은 같은 승인번호의 다른 기록 몫이라 이전 처리분으로 표시할 금액이 없습니다.` },
          { k: 'other', t: 'ERP에 있는 다른 주문분', d: `${won(need)}원만 연결합니다. 남는 금액은 계산서에 남아 그 주문의 연결 후보로 뜹니다.` },
          { k: 'unknown', t: '승인번호를 잘못 적었거나 아직 모름', d: '연결하지 않습니다. 기록은 매칭 대기에 남습니다.' },
          { k: 'record', t: '결제 기록 금액을 잘못 적음', d: '연결하지 않습니다. 주문 상세에서 기록을 고치면(사유 필수) 다시 판정합니다.' },
        ]
        return (
          <Modal title="계산서 연결 — 남는 금액 확인" size="lg" onClose={() => setInvOver(null)}
            desc={`계산서 ${v.issue_date} 승인 ${r.approval_number ?? ''} · ${v.counterparty ?? ''}${v.tax_type === 'exempt' ? ' · 면세' : v.tax_type === 'taxable' ? ' · 과세' : ''}`}
            footer={<>
              <button onClick={() => setInvOver(null)} className={btnCls('secondary')}>닫기</button>
              {invOverKind === 'record' ? (
                <a href={`/orders/${r.orders[0]?.order_id ?? ''}`} className={btnCls('primary')}>주문 상세로</a>
              ) : invOverKind === 'unknown' ? (
                <button onClick={() => setInvOver(null)} className={btnCls('primary')}>연결 안 함</button>
              ) : (
                <button onClick={submitInvOver} disabled={!invOverReady || busyId === r.id} className={btnCls('primary')}>연결</button>
              )}
            </>}>
            <div className="grid grid-cols-3 gap-2 text-sm">
              <div className="border border-slate-200 rounded-lg px-2.5 py-1.5"><div className="text-xs text-slate-600">{(v.remaining ?? 0) === (v.total ?? 0) ? '계산서 합계' : '계산서에 남은 금액'}</div><b className="tabular-nums">{won(v.remaining ?? 0)}</b></div>
              <div className="border border-slate-200 rounded-lg px-2.5 py-1.5"><div className="text-xs text-slate-600">이 기록({r.orders.map(o => o.order_no ?? '').join(', ')})</div><b className="tabular-nums">{won(need)}</b></div>
              <div className="border border-slate-200 rounded-lg px-2.5 py-1.5"><div className="text-xs text-slate-600">남는 금액</div><b className="tabular-nums text-amber-700">{won(excess)}</b></div>
            </div>
            {(v.siblings ?? 0) > 0 && <div className="mt-2 text-xs text-blue-900 bg-blue-50 border border-blue-200 rounded-lg px-2.5 py-1.5">같은 승인번호 기록 {v.siblings}건이 더 있습니다 — 그 몫 {won(sib)}원을 뺀 남는 금액은 {won(excess)}원입니다. 그 기록들은 각 줄에서 따로 연결합니다.</div>}
            {v.hint && <div className="mt-2 text-xs text-blue-900 bg-blue-50 border border-blue-200 rounded-lg px-2.5 py-1.5">단서(추천만): {v.hint}</div>}
            <div className="mt-3 text-xs font-semibold text-slate-700">남는 금액은 무엇인가요? <span className="text-red-600">*</span></div>
            <div className="mt-1 space-y-1.5">
              {OPTS.map(o => (
                <label key={o.k} className={`flex gap-2 rounded-lg border px-2.5 py-2 cursor-pointer ${invOverKind === o.k ? 'border-slate-900 bg-slate-50' : 'border-slate-300'}`}>
                  <input type="radio" name="inv-over-kind" checked={invOverKind === o.k} onChange={() => setInvOverKind(o.k)} className="mt-0.5" />
                  <span><b className="text-sm text-slate-900">{o.t}</b><span className="block text-xs text-slate-600">{o.d}</span></span>
                </label>
              ))}
            </div>
            {invOverKind === 'prior' && excess > 0 && (
              <div className="mt-3 space-y-2">
                <ReasonPicker kind="settle" value={invOverReason} onChange={setInvOverReason} label="이전 처리분 사유" />
                <div>
                  <label className="block text-xs text-slate-600 mb-1">메모 — 어느 주문분인지 <span className="text-red-600">*</span></label>
                  <input value={invOverMemo} onChange={e => setInvOverMemo(e.target.value)} placeholder="예: 기존 ERP 10-20 주문 합산 발행" className={fieldBox()} />
                </div>
              </div>
            )}
            <p className="mt-3 text-xs text-slate-500">계산서 원본 · 분개 · 부가세 집계는 바뀌지 않습니다. 이전 처리분 표시는 &quot;신규 ERP 주문에 붙일 금액이 아니다&quot;라는 뜻이며, 입금 여부는 계산서의 입금 상태로 봅니다.</p>
          </Modal>
        )
      })()}
      {over && (() => {
        const { r, src, card, excess, group } = over
        const OPTS: { k: OverKind; t: string; d: string }[] = group ? [
          { k: 'prior', t: '신규 ERP 이전 주문분', d: `${group.items.length}건을 확정하고, 남는 ${won(excess)}원은 이전 처리분으로 표시합니다(카드 한 건 중 일부만). 메모에 어느 주문분인지 적어 주세요.` },
          { k: 'other', t: 'ERP에 있는 다른 주문분', d: `${group.items.length}건만 확정합니다. 남는 ${won(excess)}원은 카드 잔액으로 남아 그 주문의 결제 기록에서 후보로 뜹니다(그 주문에 결제 기록을 따로 입력해야 합니다).` },
          { k: 'wrong', t: '잘못 결제했거나 아직 모름', d: `확정하지 않습니다(${group.items.length}건 모두 매칭 대기에 남습니다).` },
          { k: 'record', t: '결제 기록 금액을 잘못 적음', d: '확정하지 않습니다. 주문 상세에서 기록을 고치면(사유 필수) 다시 판정합니다.' },
        ] : [
          { k: 'prior', t: '신규 ERP 이전 주문분', d: `${won(r.amount)}원을 이 주문에 확정하고, 남는 ${won(excess)}원은 이전 처리분으로 표시합니다(카드 한 건 중 일부만). 메모에 어느 주문분인지 적어 주세요.` },
          { k: 'other', t: 'ERP에 있는 다른 주문분', d: `${won(r.amount)}원만 확정합니다. 남는 ${won(excess)}원은 카드 잔액으로 남아 그 주문의 결제 기록에서 후보로 뜹니다(그 주문에 결제 기록을 따로 입력해야 합니다).` },
          { k: 'wrong', t: '잘못 결제했거나 아직 모름', d: '확정하지 않습니다. 취소 · 재결제되면 맞는 승인이 후보로 뜹니다. 그동안 주문은 미수로 남습니다.' },
          { k: 'record', t: '결제 기록 금액을 잘못 적음', d: '확정하지 않습니다. 주문 상세에서 기록을 고치면(사유 필수) 다시 판정합니다.' },
        ]
        return (
          <Modal title={group ? `카드 결제 함께 확정 — 같은 승인번호 ${group.items.length}건` : '카드 결제 확정 — 남는 금액 확인'} size="lg" onClose={() => setOver(null)}
            desc={`${src.label} ${src.tx_date} · 기록 ${SHORT[r.method]} ${r.pay_date}`}
            footer={<>
              <button onClick={() => setOver(null)} className={btnCls('secondary')}>닫기</button>
              {overKind === 'record' ? (
                <a href={`/orders/${r.orders[0]?.order_id ?? ''}`} className={btnCls('primary')}>주문 상세로</a>
              ) : overKind === 'wrong' ? (
                <button onClick={() => setOver(null)} className={btnCls('primary')}>확정 안 함</button>
              ) : (
                <button onClick={submitOver} disabled={!overReady || busyId === r.id} className={btnCls('primary')}>{group ? `${group.items.length}건 확정` : '확정'}</button>
              )}
            </>}>
            {group && (
              <table className="w-full text-sm mb-2">
                <thead><tr className="text-left"><th className="py-1 pr-3">주문</th><th className="py-1 pr-3">기재</th><th className="py-1 text-right">기록 금액</th></tr></thead>
                <tbody>
                  {group.items.map(i => (
                    <tr key={i.record_id} className="border-b border-slate-200">
                      <td className="py-1 pr-3">{i.order_nos}</td><td className="py-1 pr-3 text-xs text-slate-600">{i.by ?? '-'}</td><td className="py-1 text-right tabular-nums">{won(i.amount)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
            <div className="grid grid-cols-3 gap-2 text-sm">
              <div className="border border-slate-200 rounded-lg px-2.5 py-1.5"><div className="text-xs text-slate-600">{group && excess + group.sum !== card ? '카드에 남은 금액' : '카드 금액'}</div><b className="tabular-nums">{won(group ? excess + group.sum : card)}</b></div>
              <div className="border border-slate-200 rounded-lg px-2.5 py-1.5"><div className="text-xs text-slate-600">{group ? `기록 ${group.items.length}건 합계` : `이 기록(${r.orders.map(o => o.order_no ?? '').join(', ')})`}</div><b className="tabular-nums">{won(group ? group.sum : r.amount)}</b></div>
              <div className="border border-slate-200 rounded-lg px-2.5 py-1.5"><div className="text-xs text-slate-600">남는 금액</div><b className="tabular-nums text-amber-700">{won(excess)}</b></div>
            </div>
            {over.hint && <div className="mt-2 text-xs text-blue-900 bg-blue-50 border border-blue-200 rounded-lg px-2.5 py-1.5">단서(추천만): {over.hint}</div>}
            <div className="mt-3 text-xs font-semibold text-slate-700">남는 {won(excess)}원은 무엇인가요? <span className="text-red-600">*</span></div>
            <div className="mt-1 space-y-1.5">
              {OPTS.map(o => (
                <label key={o.k} className={`flex gap-2 rounded-lg border px-2.5 py-2 cursor-pointer ${overKind === o.k ? 'border-slate-900 bg-slate-50' : 'border-slate-300'}`}>
                  <input type="radio" name="over-kind" checked={overKind === o.k} onChange={() => setOverKind(o.k)} className="mt-0.5" />
                  <span><b className="text-sm text-slate-900">{o.t}</b><span className="block text-xs text-slate-600">{o.d}</span></span>
                </label>
              ))}
            </div>
            {overKind === 'prior' && (
              <div className="mt-3 space-y-2">
                <ReasonPicker kind="settle" value={overReason} onChange={setOverReason} label="이전 처리분 사유" />
                <div>
                  <label className="block text-xs text-slate-600 mb-1">메모 — 어느 주문분인지 <span className="text-red-600">*</span></label>
                  <input value={overMemo} onChange={e => setOverMemo(e.target.value)} placeholder="예: 기존 ERP 9월 주문 합산 결제" className={fieldBox()} />
                </div>
              </div>
            )}
            {overKind === 'other' && <div className="mt-2 text-xs text-amber-900 bg-amber-50 border border-amber-300 rounded-lg px-2.5 py-1.5">남는 {won(excess)}원이 들어갈 주문에 결제 기록이 없으면 이 카드 잔액은 계속 남습니다.</div>}
            <p className="mt-3 text-xs text-slate-500">확정은 주문 수금만 처리합니다 — 분개는 만들지 않습니다(카드 매출 분개는 업로드 때 카드 금액 그대로).</p>
          </Modal>
        )
      })()}
      <p className="text-sm text-slate-600 mb-3">
        주문에 남긴 결제 기록을 카드 매출 · 통장 입금 원본과 대조해 확정합니다. 확정해야 주문 미수가 줄어듭니다.
        <span className="text-slate-500"> 원본 최신일 — 카드 매출 {latest.card ?? '없음'} · 통장 {latest.bank ?? '없음'}</span>
      </p>

      {msg && <div className="mb-3 px-4 py-2.5 bg-slate-900 text-white text-sm rounded-lg">{msg}</div>}
      {error && <div className="mb-3 px-4 py-2.5 bg-red-50 border border-red-200 text-red-700 text-sm rounded-lg">{error}</div>}

      {tab === 'pending' && (
        <div className="grid grid-cols-2 lg:grid-cols-5 gap-3 mb-4">
          {kpiCard('all', '확인 대기', `${counts.all}건`, `${won(counts.amount)}원`)}
          {kpiCard('ready', '후보 있음', `${counts.ready}건`, '원본에서 찾음 — 확인 후 확정', 'text-emerald-700')}
          {kpiCard('mismatch', '불일치', `${counts.mismatch}건`, '금액 · 원본 잔액 · 구분이 기록과 다름', 'text-red-600')}
          {kpiCard('overdue', '대기 경과', `${counts.overdue}건`, '원본이 올라왔는데 후보 없음', 'text-amber-700')}
          <Link href="/payments?tab=deposits" className="text-left bg-white border border-slate-300 hover:border-slate-400 rounded-xl px-4 py-3">
            <p className="text-xs text-slate-600">입금대장</p>
            <p className="text-sm font-semibold mt-1 text-slate-900">입금대장 탭으로</p>
            <p className="text-xs text-slate-500">안내 없이 들어온 입금을 주문에 붙임</p>
          </Link>
        </div>
      )}

      <div className="flex gap-1 border-b border-slate-300 mb-3">
        {([['pending', '매칭 대기'], ['confirmed', '매칭 완료']] as const).map(([k, label]) => (
          <button key={k} onClick={() => { setTab(k); setKpi('all'); setFindId(null) }}
            className={`px-4 py-2 -mb-px text-sm font-medium border-b-2 whitespace-nowrap ${tab === k ? 'border-slate-900 text-slate-900' : 'border-transparent text-slate-600 hover:text-slate-900'}`}>
            {label}
          </button>
        ))}
      </div>

      <PayFilterBar filter={filter} update={update} scope={scope} noneCount={noneCount} />
      <div className="flex items-center gap-1.5 flex-wrap mb-3">
        {chip(method === 'all', '전체 수단', () => setMethod('all'))}
        {(['card', 'transfer', 'invoice'] as Method[]).map(m => <Fragment key={m}>{chip(method === m, SHORT[m], () => setMethod(m))}</Fragment>)}
        <span className="w-px h-5 bg-slate-200 mx-1" />
        {chip(mineOnly, '내가 입력한 것', () => setMineOnly(v => !v))}
      </div>

      {tab === 'pending' && !loading && cancels.length > 0 && (
        <div className="mb-4 bg-white border border-orange-200 rounded-xl overflow-x-auto">
          <div className="px-3 py-2 border-b border-orange-100 bg-orange-50 text-sm">
            <b className="text-orange-900">취소 대기 {cancels.length}건</b>
            <span className="text-xs text-orange-800"> — 주문에 남긴 결제 취소를 카드 매출의 취소 내역 · 홈택스 취소 계산서 · 통장의 환불 출금과 매칭합니다. 확정해야 미수에 반영됩니다.</span>
          </div>
          <table className="w-full text-sm min-w-[60rem]">
            <thead>
              <tr className="text-left text-xs text-slate-600 border-b border-slate-300">
                <th className="py-2 px-3 font-medium">취소일</th>
                <th className="py-2 px-3 font-medium">수단</th>
                <th className="py-2 px-3 font-medium">매출처 · 주문</th>
                <th className="py-2 px-3 font-medium text-right">취소 금액</th>
                <th className="py-2 px-3 font-medium">원 결제 · 사유</th>
                <th className="py-2 px-3 font-medium">원본 후보</th>
              </tr>
            </thead>
            <tbody>
              {cancels.map(c => (
                <tr key={c.id} className="border-b border-slate-200 align-middle">
                  <td className="py-2.5 px-3 tabular-nums whitespace-nowrap">{c.cancel_date}</td>
                  <td className="py-2.5 px-3"><span className="inline-block whitespace-nowrap px-1.5 py-0.5 rounded text-xs font-semibold bg-orange-100 text-orange-800">{c.method === 'transfer' ? '이체 환불' : `${SHORT[c.method]} 취소`}</span></td>
                  <td className="py-2.5 px-3">
                    <div className="text-slate-900">{c.vendor_name ?? '(매출처 미연결)'}</div>
                    <div className="text-xs text-slate-600">
                      {c.orders.map((o, i) => (
                        <Fragment key={o.order_id}>{i > 0 && ', '}<OrderNoLink id={o.order_id} no={o.order_no} />{c.orders.length > 1 && <span className="text-slate-500"> {won(o.amount)}</span>}</Fragment>
                      ))}
                    </div>
                  </td>
                  <td className="py-2.5 px-3 text-right font-semibold tabular-nums whitespace-nowrap text-red-700">−{won(c.amount)}</td>
                  <td className="py-2.5 px-3 text-xs text-slate-800">
                    {c.orig.pay_date} {won(c.orig.amount)}원{c.orig.approval_number && ` · 승인 ${c.orig.approval_number}`}
                    <span className={`ml-1 px-1.5 py-px rounded text-xs ${c.orig.confirmed ? 'bg-green-100 text-green-800' : 'bg-slate-100 text-slate-600'}`}>{c.orig.confirmed ? '매칭 완료' : '매칭 전'}</span>
                    <div className="text-xs text-slate-600">{c.reason_text ?? ''}{c.created_by_name && ` · ${c.created_by_name}`}</div>
                  </td>
                  <td className="py-2.5 px-3 text-xs">
                    {c.candidates.length === 0 ? <span className="text-slate-500">{c.note}</span> : (
                      <div className="space-y-1">
                        {c.candidates.map((cand, i) => (
                          <div key={i} className="rounded-lg border border-green-200 bg-green-50 px-2 py-1.5">
                            <div className="flex items-center gap-2">
                              <span className="text-slate-900">{cand.label} <span className="tabular-nums">{cand.date}</span></span>
                              {canEdit && (
                                <button onClick={() => confirmCancel(c, cand)} disabled={busyId === c.id}
                                  className={btnCls('primary', 'sm', 'ml-auto whitespace-nowrap')}>취소 확정</button>
                              )}
                            </div>
                            <div className="text-xs text-slate-600">{cand.note}</div>
                          </div>
                        ))}
                      </div>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {loading ? (
        <div className="text-center py-20 text-slate-500">불러오는 중...</div>
      ) : filtered.length === 0 ? (
        <div className="text-center py-20 text-slate-500 text-sm">
          {rows.length === 0 ? (tab === 'pending' ? '확인을 기다리는 결제 기록이 없습니다. 결제 기록은 주문 상세 › 결제 내역에서 남깁니다.' : '확인된 결제 기록이 아직 없습니다.') : '조건에 맞는 기록이 없습니다.'}
        </div>
      ) : (
        <>
        {tab === 'pending' && canEdit && (linkable.length > 0 || linkResult || linkBusy) && (
          <div className="mb-2 rounded-xl border border-indigo-400 bg-indigo-50 px-3 py-2">
            <div className="flex items-center gap-2 flex-wrap text-xs text-slate-800">
              <b className="text-sm text-slate-900">계산서 일괄 연결</b>
              <span>연결 가능 <b>{linkable.length}건</b>{linkPicked.length > 0 && <> 중 <b>{linkPicked.length}건 선택</b> · 연결 합계 <b className="tabular-nums">{won(linkPicked.reduce((x, r) => x + linkAmt(r), 0))}원</b></>}</span>
              <button onClick={() => setLinkSel(new Set(linkable.map(r => r.id)))} disabled={!!linkBusy || linkable.length === 0} className={btnCls('secondary', 'sm')}>연결 가능한 것 전체 선택</button>
              {linkPicked.length > 0 && <button onClick={() => setLinkSel(new Set())} disabled={!!linkBusy} className={btnCls('secondary', 'sm')}>선택 해제</button>}
              <span className="text-slate-600">기록에 적은 승인번호와 같은 홈택스 계산서만 · 연결은 확정이 아닙니다(입금이 붙어야 확정)</span>
              <button onClick={runLinkBulk} disabled={!!linkBusy || linkPicked.length === 0} className={btnCls('primary', 'sm', 'ml-auto')}>{linkBusy ?? `선택 ${linkPicked.length}건 계산서 연결`}</button>
            </div>
            {linkResult && (
              <div className={`mt-2 rounded-lg border px-2.5 py-1.5 text-xs ${linkResult.fail.length ? 'border-amber-300 bg-amber-50 text-amber-900' : 'border-green-300 bg-green-50 text-green-900'}`}>
                <b>연결 {linkResult.ok}건{linkResult.ok > 0 && ` · ${won(linkResult.amount)}원`}{linkResult.fail.length > 0 && ` · 실패 ${linkResult.fail.length}건`}</b>
                {linkResult.note && <div>{linkResult.note}</div>}
                {linkResult.fail.map((f, i) => <div key={i}>실패: {f.label} — {f.error}</div>)}
                {linkResult.fail.length > 0 && <div>실패한 건은 그대로 남습니다. 사유를 보고 건별로 처리하세요.</div>}
              </div>
            )}
          </div>
        )}
        {tab === 'pending' && canEdit && (bulkUnits.size > 0 || bulkResult || bulkBusy) && (
          <div className="mb-2 rounded-xl border border-slate-900 bg-slate-50 px-3 py-2">
            <div className="flex items-center gap-2 flex-wrap text-xs text-slate-800">
              <b className="text-sm text-slate-900">카드 일괄 확정</b>
              <span>확정 가능 <b>{bulkCount(Array.from(bulkUnits.values()))}건</b>(카드 매출 {bulkUnits.size}건){bulkPicked.length > 0 && <> 중 <b>{bulkCount(bulkPicked)}건 선택</b> · 합계 <b className="tabular-nums">{won(bulkPicked.reduce((x, u) => x + u.sum, 0))}원</b></>}</span>
              <button onClick={() => setBulkSel(new Set(bulkUnits.keys()))} disabled={!!bulkBusy || bulkUnits.size === 0} className={btnCls('secondary', 'sm')}>확정 가능한 것 전체 선택</button>
              {bulkPicked.length > 0 && <button onClick={() => setBulkSel(new Set())} disabled={!!bulkBusy} className={btnCls('secondary', 'sm')}>선택 해제</button>}
              <span className="text-slate-500">승인번호가 일치하고 금액이 카드와 같은 카드 결제만 · 화면에 보이는 것만</span>
              <button onClick={runBulk} disabled={!!bulkBusy || bulkPicked.length === 0} className={btnCls('primary', 'sm', 'ml-auto')}>{bulkBusy ?? `선택 ${bulkCount(bulkPicked)}건 확정`}</button>
            </div>
            {bulkResult && (
              <div className={`mt-2 rounded-lg border px-2.5 py-1.5 text-xs ${bulkResult.fail.length ? 'border-amber-300 bg-amber-50 text-amber-900' : 'border-green-300 bg-green-50 text-green-900'}`}>
                <b>확정 {bulkResult.ok}건{bulkResult.ok > 0 && ` · ${won(bulkResult.amount)}원`}{bulkResult.fail.length > 0 && ` · 실패 ${bulkResult.fail.length}묶음`}</b>
                {bulkResult.fail.map((f, i) => <div key={i}>실패: {f.label} — {f.error}</div>)}
                {bulkResult.fail.length > 0 && <div>실패한 건은 목록에 그대로 남습니다. 사유를 보고 건별로 처리하세요.</div>}
              </div>
            )}
          </div>
        )}
        <div className="bg-white border border-slate-300 rounded-xl overflow-x-auto">
          <table className="w-full text-sm min-w-[64rem]">
            <thead>
              <tr className="text-left text-xs text-slate-600 border-b border-slate-300 bg-slate-50">
                {tab === 'pending' && canEdit && (
                  <th className="py-2.5 pl-3 pr-1 w-8">
                    <input type="checkbox" title="일괄 처리할 수 있는 카드 결제 · 계산서 전체 선택" disabled={(bulkUnits.size === 0 && linkable.length === 0) || !!bulkBusy || !!linkBusy}
                      checked={bulkUnits.size + linkable.length > 0 && bulkPicked.length === bulkUnits.size && linkPicked.length === linkable.length}
                      onChange={e => { setBulkSel(e.target.checked ? new Set(bulkUnits.keys()) : new Set()); setLinkSel(e.target.checked ? new Set(linkable.map(r => r.id)) : new Set()) }} />
                  </th>
                )}
                <th className="py-2.5 px-3 font-medium">결제일</th>
                <th className="py-2.5 px-3 font-medium">수단</th>
                <th className="py-2.5 px-3 font-medium">매출처 · 주문</th>
                <th className="py-2.5 px-3 font-medium">지점 담당</th>
                <th className="py-2.5 px-3 font-medium text-right">기록 금액</th>
                <th className="py-2.5 px-3 font-medium">대조 단서</th>
                <th className="py-2.5 px-3 font-medium">{tab === 'pending' ? '원본 후보' : '대조한 원본'}</th>
                <th className="py-2.5 px-3 font-medium text-right"></th>
              </tr>
            </thead>
            <tbody>
              {filtered.slice(0, shown).map(r => (
                <Fragment key={r.id}>
                  <tr className={`border-b border-slate-200 align-middle ${(r.bulk && bulkSel.has(r.bulk.source_id)) || linkSel.has(r.id) ? 'bg-indigo-50' : r.bulk && r.bulk.record_ids.length > 1 ? 'bg-violet-50' : ''}`}>
                    {tab === 'pending' && canEdit && (
                      <td className="py-2.5 pl-3 pr-1">
                        {r.method === 'invoice' && (() => {
                          const why = linkSkip(r)
                          return <input type="checkbox" disabled={why !== null || !!linkBusy} title={why === null ? '계산서 일괄 연결 대상(승인번호 일치)' : `일괄 연결 제외 — ${why}`}
                            checked={why === null && linkSel.has(r.id)} onChange={() => setLinkSel(prev => { const n = new Set(prev); if (n.has(r.id)) n.delete(r.id); else n.add(r.id); return n })} />
                        })()}
                        {r.method === 'card' && (
                          <input type="checkbox" disabled={!r.bulk || !bulkUnits.has(r.bulk.source_id) || !!bulkBusy}
                            title={r.bulk ? (r.bulk.record_ids.length > 1 ? `같은 승인번호 ${r.bulk.record_ids.length}건이 함께 선택됩니다` : '일괄 확정 대상') : `일괄 확정 제외 — ${r.bulk_skip ?? '조건이 맞지 않습니다'}`}
                            checked={!!r.bulk && bulkSel.has(r.bulk.source_id)} onChange={() => r.bulk && toggleBulk(r.bulk.source_id)} />
                        )}
                      </td>
                    )}
                    <td className="py-2.5 px-3 tabular-nums whitespace-nowrap">{r.pay_date}</td>
                    <td className="py-2.5 px-3">
                      <span className={`inline-block whitespace-nowrap px-1.5 py-0.5 rounded text-xs font-medium ${BADGE[r.method]}`}>{SHORT[r.method]}</span>
                      {r.method !== 'transfer' && (
                        <div className="text-xs text-slate-600 mt-0.5 whitespace-nowrap">{kindLabel(r) ?? <span className="text-slate-500">구분 미기재</span>}</div>
                      )}
                    </td>
                    <td className="py-2.5 px-3">
                      <div className="text-slate-900">{r.vendor_name ?? '(매출처 미연결)'}</div>
                      <div className="text-xs text-slate-600">
                        {r.orders.map((o, i) => (
                          <Fragment key={o.order_id}>
                            {i > 0 && ', '}
                            <OrderNoLink id={o.order_id} no={o.order_no} />
                            {r.orders.length > 1 && <span className="text-slate-500"> {won(o.amount)}</span>}
                          </Fragment>
                        ))}
                      </div>
                    </td>
                    <td className="py-2.5 px-3 text-xs whitespace-nowrap">{r.staff_names?.length ? r.staff_names.join(', ') : <span className="text-slate-500">담당 미지정</span>}</td>
                    <td className="py-2.5 px-3 text-right font-semibold tabular-nums whitespace-nowrap">
                      {won(r.amount)}
                      {!!r.partial_paid && <div className="text-xs font-normal text-amber-700">일부 입금 {won(r.partial_paid)} · 남은 {won(r.amount - r.partial_paid)}</div>}
                    </td>
                    <td className="py-2.5 px-3 text-xs text-slate-800">
                      {clue(r)}
                      {tab === 'pending' && r.bulk && r.bulk.record_ids.length > 1 && <div><span className="inline-block px-1.5 py-px rounded bg-violet-100 text-violet-800 text-xs font-semibold whitespace-nowrap">같은 승인 {r.bulk.record_ids.length}건 묶음</span></div>}
                      {tab === 'pending' && canEdit && r.method === 'card' && !r.bulk && r.bulk_skip && <div className="text-xs text-amber-700">일괄 확정 제외 — {r.bulk_skip}</div>}
                      {tab === 'pending' && canEdit && r.method === 'invoice' && r.amount - (r.invoice_linked ?? 0) > 0 && linkSkip(r) && <div className="text-xs text-amber-700">일괄 연결 제외 — {linkSkip(r)}</div>}
                      {r.method === 'invoice' && r.invoice_linked != null && (
                        <div className={`text-xs ${r.invoice_linked === 0 ? 'text-slate-500' : r.invoice_linked === r.amount ? 'text-emerald-700' : 'text-red-600'}`}>
                          {r.invoice_linked === 0 ? '홈택스 계산서 미연결' : r.invoice_linked === r.amount ? '홈택스 계산서 연결됨' : `홈택스 계산서 ${won(r.invoice_linked)}원 — 기록과 다름`}
                        </div>
                      )}
                      {r.method === 'invoice' && r.invoice_kind && (
                        <div className={`text-xs ${r.invoice_kind_diff ? 'text-red-600 font-semibold' : 'text-slate-600'}`}>
                          연결된 계산서 {r.invoice_kind}{r.invoice_kind_diff && ' — 기록한 구분과 다름(매칭 불가)'}
                        </div>
                      )}
                      {r.memo && <div className="text-xs text-slate-500">{r.memo}</div>}
                      <div className="text-xs text-slate-600 whitespace-nowrap">기재 {r.created_by_name ?? '-'}{r.mine && ' (나)'} · {when(r.created_at)}</div>
                      {tab === 'confirmed' && <div className="text-xs text-slate-600 whitespace-nowrap">매칭 {r.confirmed_by_name ?? '-'} · {r.confirmed_at ? when(r.confirmed_at) : ''}</div>}
                      {tab === 'pending' && r.last_release && (
                        <div><span title={`매칭 해제 사유: ${r.last_release.text}\n${r.last_release.by ?? ''} · ${when(r.last_release.at)}`}
                          className="inline-block mt-0.5 px-1.5 py-0.5 rounded border border-slate-300 text-xs text-slate-600 cursor-help">매칭 해제됨</span></div>
                      )}
                    </td>
                    <td className="py-2.5 px-3 text-xs">
                      {tab === 'pending' && r.method === 'invoice' && (() => {
                        // 계산서 발행 기록 = ① 홈택스 계산서 연결 → ② 입금 확인 (2026-11-25)
                        const linked = r.invoice_linked ?? 0
                        const done = linked >= r.amount
                        return (
                          <div className="mb-1.5">
                            <div className="flex items-center gap-1 flex-wrap">
                              <span className={`px-1.5 py-0.5 rounded text-xs font-semibold ${done ? 'bg-green-100 text-green-800' : 'bg-blue-100 text-blue-800'}`}>{done ? '① 계산서 연결됨' : '① 계산서 연결'}</span>
                              <span className={`px-1.5 py-0.5 rounded text-xs font-semibold ${done ? 'bg-blue-100 text-blue-800' : 'bg-slate-100 text-slate-600'}`}>② 입금 확인</span>
                              {canEdit && r.vendor_id && (
                                <button onClick={() => setLinkFor(r)} className={`ml-auto whitespace-nowrap px-2 py-0.5 rounded text-xs font-semibold ${done ? 'border border-slate-400 bg-white text-slate-800 hover:bg-slate-100' : 'bg-slate-900 text-white hover:bg-slate-700'}`}>
                                  {done ? '연결 보기' : '계산서 연결'}
                                </button>
                              )}
                            </div>
                            {!done && r.invoice_by_approval && (() => {
                              const v = r.invoice_by_approval
                              if (!v.found) return <div className="text-xs text-amber-800 mt-0.5">승인번호 {r.approval_number} — 홈택스 자료 대기(계산서 내역에 올라오면 여기 표시)</div>
                              return (
                                <div className={`mt-1 rounded-lg border px-2 py-1.5 ${v.problem ? 'bg-red-50 border-red-200' : v.over ? 'bg-amber-50 border-amber-300' : 'bg-green-50 border-green-200'}`}>
                                  <div className="flex items-center gap-2">
                                    <span className="text-slate-900"><b>승인번호 일치</b> 계산서 {v.issue_date} <b className="tabular-nums">{won(v.total ?? 0)}</b>{v.tax_type === 'exempt' ? ' 면세' : v.tax_type === 'taxable' ? ' 과세' : ''}</span>
                                    {v.over && <span className="whitespace-nowrap px-1.5 py-0.5 rounded text-xs font-semibold bg-amber-100 text-amber-800">계산서 큼 +{won((v.remaining ?? 0) - (v.need ?? 0))}</span>}
                                    {canEdit && v.over && (
                                      <button onClick={() => openInvOver(r)} disabled={busyId === r.id} className="ml-auto whitespace-nowrap px-2 py-0.5 rounded text-xs font-semibold bg-slate-900 text-white hover:bg-slate-700 disabled:opacity-40">연결…</button>
                                    )}
                                    {canEdit && !v.problem && !v.over && (v.remaining ?? 0) > 0 && (
                                      <button onClick={() => linkByApproval(r)} disabled={busyId === r.id} className="ml-auto whitespace-nowrap px-2 py-0.5 rounded text-xs font-semibold bg-slate-900 text-white hover:bg-slate-700 disabled:opacity-40">연결</button>
                                    )}
                                  </div>
                                  <div className="text-xs text-slate-600">{v.counterparty ?? ''}{(v.remaining ?? 0) <= 0 && ((v.linked_here ?? 0) >= (v.total ?? 0) ? ' · 이 기록의 주문에 모두 연결됨' : (v.linked_here ?? 0) > 0 ? ` · 이 기록의 주문에 ${won(v.linked_here ?? 0)}원, 나머지는 다른 주문에 연결됨` : ' · 이미 다른 주문에 모두 연결됨')}</div>
                                  {v.problem && <div className="text-xs text-red-700 font-semibold">{v.problem} — 연결하지 않습니다</div>}
                                  {v.over && <div className="text-xs text-slate-600">발행일 같음 · 계산서에 남은 금액이 이 기록보다 {won((v.remaining ?? 0) - (v.need ?? 0))}원 많음 — 연결하려면 남는 금액이 무엇인지 고릅니다{(v.siblings ?? 0) > 0 ? ` (같은 승인번호 기록 ${v.siblings}건 몫 ${won(v.sibling_need ?? 0)}원 포함)` : ''}</div>}
                                  {v.over && v.hint && <div className="mt-1 text-xs text-blue-900 bg-blue-50 border border-blue-200 rounded px-1.5 py-0.5">단서(추천만): {v.hint}</div>}
                                </div>
                              )
                            })()}
                            {!done && <div className="text-xs text-slate-600 mt-0.5">{linked > 0 ? `연결 ${won(linked)}원 · 남은 ${won(r.amount - linked)}원` : '홈택스 계산서를 주문에 먼저 연결합니다 — 후보 · 직접 연결은 연결 창에서'}{!r.vendor_id && ' (매출처 미연결 — 주문 상세에서 연결)'}</div>}
                          </div>
                        )
                      })()}
                      {tab === 'confirmed' ? (
                        r.matched.map((m, i) => (
                          <div key={i} className="text-slate-800">{m.label} <span className="tabular-nums text-slate-600">{m.paid_date} · {won(m.amount)}원</span></div>
                        ))
                      ) : r.candidates.length === 0 ? (
                        <span className={r.flag === 'overdue' ? 'text-red-600' : 'text-slate-500'}>
                          {r.method === 'invoice'
                            ? (r.flag === 'overdue' ? `입금 예정일 지남 · 입금 없음` : '입금 전')
                            : r.flag === 'overdue' ? `후보 없음 · ${r.wait_days}일째` : `원본 대기 (${r.method === 'card' ? '카드 매출' : '통장'} 최신 ${(r.method === 'card' ? latest.card : latest.bank) ?? '없음'})`}
                        </span>
                      ) : (
                        <div className="space-y-1">
                          {(() => {
                            const weak = r.candidates.filter(amountOnly)
                            if (!weak.length) return null
                            const open = openWeak.has(r.id), strongN = r.candidates.length - weak.length
                            return (
                              <div className="flex items-center gap-2 flex-wrap text-xs text-slate-600">
                                {strongN === 0 && <span>근거 있는 입금 없음(거래처 · 키워드 · 입금자 이름이 맞는 입금) —</span>}
                                <button type="button" onClick={() => setOpenWeak(prev => { const n = new Set(prev); if (open) n.delete(r.id); else n.add(r.id); return n })}
                                  className="px-2 py-0.5 rounded border border-slate-400 bg-white text-slate-800 hover:bg-slate-100">
                                  {open ? '금액만 같은 입금 접기' : `금액만 같은 입금 ${weak.length + (r.weak_more ?? 0)}건 보기`}
                                </button>
                                {open && (r.weak_more ?? 0) > 0 && <span>가까운 날짜 {weak.length}건만 표시 — 나머지 {r.weak_more}건은 &quot;다른 입금 찾기&quot;에서</span>}
                              </div>
                            )
                          })()}
                          {r.candidates.filter(c => !amountOnly(c) || openWeak.has(r.id)).map(c => (
                            <div key={c.source_id} className={`rounded-lg border px-2 py-1.5 ${c.kind_diff || c.strength === 'mismatch' ? 'bg-red-50 border-red-200' : c.strength === 'over' ? 'bg-amber-50 border-amber-300' : c.strength === 'strong' ? 'bg-green-50 border-green-200' : 'bg-slate-50 border-slate-300'}`}>
                              <div className="flex items-center gap-2">
                                <span className="text-slate-900">{c.label} <span className="tabular-nums">{c.tx_date}</span> <b className={`tabular-nums ${c.strength === 'mismatch' ? 'text-red-600' : ''}`}>{won(c.amount)}</b></span>
                                {c.strength === 'over' && <span className="whitespace-nowrap px-1.5 py-0.5 rounded text-xs font-semibold bg-amber-100 text-amber-800">{c.group ? `남는 금액 ${won(c.excess ?? 0)}` : `금액 큼 +${won(c.excess ?? 0)}`}</span>}
                                {c.via_invoice && <span className="whitespace-nowrap px-1.5 py-0.5 rounded text-xs font-semibold bg-green-100 text-green-800">계산서 {c.via_invoice.unpaid === c.via_invoice.total ? '합계' : '남은 금액'}와 같음</span>}
                                {c.multi && <span className="whitespace-nowrap px-1.5 py-0.5 rounded text-xs font-semibold bg-green-100 text-green-800">{c.multi.items.length}건 합계와 같음</span>}
                                {c.group && c.strength === 'strong' && <span className="whitespace-nowrap px-1.5 py-0.5 rounded text-xs font-semibold bg-green-100 text-green-800">{c.group.items.length}건 합계 일치</span>}
                                {c.kind && <span className={`whitespace-nowrap text-xs ${c.kind_diff ? 'text-red-700 font-semibold' : 'text-slate-600'}`}>{c.kind}</span>}
                                {c.kind_diff && <span className="ml-auto whitespace-nowrap px-1.5 py-0.5 rounded text-xs font-semibold bg-red-100 text-red-700">구분 다름 · 매칭 불가</span>}
                                {canEdit && c.strength === 'over' && !c.kind_diff && (
                                  <button onClick={() => openOver(r, candSrc(r, c), c.amount, c.excess ?? 0, c.hint, c.group)} disabled={busyId === r.id}
                                    className="ml-auto whitespace-nowrap px-2 py-0.5 rounded text-xs font-semibold bg-slate-900 text-white hover:bg-slate-700 disabled:opacity-40">{c.group ? `${c.group.items.length}건 함께 확정…` : '확정…'}</button>
                                )}
                                {canEdit && c.group && c.strength === 'strong' && !c.kind_diff && (
                                  <button onClick={() => confirmGroup(r, c)} disabled={busyId === r.id}
                                    className="ml-auto whitespace-nowrap px-2 py-0.5 rounded text-xs font-semibold bg-slate-900 text-white hover:bg-slate-700 disabled:opacity-40">{c.group.items.length}건 함께 확정</button>
                                )}
                                {canEdit && c.via_invoice && !c.kind_diff && (
                                  <button onClick={() => confirmVia(r, c)} disabled={busyId === r.id}
                                    className={`ml-auto whitespace-nowrap px-2 py-0.5 rounded text-xs font-semibold disabled:opacity-40 ${c.strength === 'strong' ? 'bg-slate-900 text-white hover:bg-slate-700' : 'border border-slate-400 bg-white text-slate-800 hover:bg-slate-100'}`}>확정</button>
                                )}
                                {canEdit && c.multi && !c.kind_diff && (
                                  <button onClick={() => confirmMulti(r, c)} disabled={busyId === r.id}
                                    className="ml-auto whitespace-nowrap px-2 py-0.5 rounded text-xs font-semibold bg-slate-900 text-white hover:bg-slate-700 disabled:opacity-40">{c.multi.items.length}건 함께 확정</button>
                                )}
                                {canEdit && c.rest && !c.kind_diff && (
                                  <button onClick={() => attachPart(r, { id: c.source_id, tx_date: c.tx_date, label: c.label, remaining: c.remaining })} disabled={busyId === r.id}
                                    className="ml-auto whitespace-nowrap px-2 py-0.5 rounded text-xs font-semibold bg-slate-900 text-white hover:bg-slate-700 disabled:opacity-40">남은 금액 붙이기</button>
                                )}
                                {canEdit && !c.rest && !c.group && !c.via_invoice && !c.multi && c.strength !== 'mismatch' && c.strength !== 'over' && !c.kind_diff && (
                                  <button onClick={() => confirmWith(r, candSrc(r, c))} disabled={busyId === r.id}
                                    className={`ml-auto whitespace-nowrap px-2 py-0.5 rounded text-xs font-semibold disabled:opacity-40 ${c.strength === 'strong' ? 'bg-slate-900 text-white hover:bg-slate-700' : 'border border-slate-400 bg-white text-slate-800 hover:bg-slate-100'}`}>
                                    {c.bundle ? `${c.bundle.length}건 함께 확정` : '확정'}
                                  </button>
                                )}
                              </div>
                              {c.bundle && (
                                <div className="text-xs text-slate-700 mt-0.5">
                                  {c.bundle.map(b => (
                                    <div key={b.source_id} className="tabular-nums">{b.tx_date} 승인 {b.approval_number} {won(b.amount)}원{b.void_paid && <span className="text-slate-500"> (중복해제 · 입금완료)</span>}</div>
                                  ))}
                                </div>
                              )}
                              <div className="text-xs text-slate-600">{c.reason}</div>
                              {c.group && (
                                <div className={`mt-1 text-xs rounded px-1.5 py-0.5 border ${c.group.problem ? 'text-orange-900 bg-orange-50 border-orange-300' : 'text-blue-900 bg-blue-50 border-blue-200'}`}>
                                  {c.group.problem ?? c.group.note}
                                </div>
                              )}
                              {c.multi && <div className="mt-1 text-xs text-blue-900 bg-blue-50 border border-blue-200 rounded px-1.5 py-0.5">{c.multi.note}</div>}
                              {c.fix && <div className="mt-1 text-xs text-orange-900 bg-orange-50 border border-orange-300 rounded px-1.5 py-0.5">{c.fix}</div>}
                              {c.hint && <div className="mt-1 text-xs text-blue-900 bg-blue-50 border border-blue-200 rounded px-1.5 py-0.5">단서(추천만): {c.hint}</div>}
                              {canEdit && c.learn && (
                                <label className="mt-1 flex items-center gap-1.5 text-xs text-slate-800 bg-amber-50 border border-amber-200 rounded px-1.5 py-0.5">
                                  <input type="checkbox" checked={learnOn(r, c)}
                                    onChange={e => { const k = `${r.id}:${c.source_id}`, on = e.target.checked
                                      if (amountOnly(c)) setYesLearn(prev => { const n = new Set(prev); if (on) n.add(k); else n.delete(k); return n })
                                      else setNoLearn(prev => { const n = new Set(prev); if (on) n.delete(k); else n.add(k); return n }) }} />
                                  <span>입금자 &quot;{c.learn}&quot;를 {r.vendor_name ?? '매출처'} 통장 키워드로 기록 — 다음 입금부터 &quot;키워드 일치&quot;로 추천</span>
                                </label>
                              )}
                            </div>
                          ))}
                        </div>
                      )}
                      {tab === 'pending' && r.excluded_other && (
                        <div className="mt-1 text-xs text-slate-500" title="통장 내역에서 다른 거래처로 연결됐거나, 입금자 표기에 다른 거래처의 이름 · 통장 키워드가 들어 있는 입금입니다. 이 기록의 입금이 맞다면 &quot;다른 입금 찾기&quot;에서 골라 확정하세요.">
                          금액은 같지만 다른 거래처 입금으로 보여 뺀 것 {r.excluded_other.n}건 ({r.excluded_other.names.join(', ')}{r.excluded_other.n > r.excluded_other.names.length ? ' 등' : ''})
                        </div>
                      )}
                    </td>
                    <td className="py-2.5 px-3 text-right whitespace-nowrap">
                      {tab === 'pending' ? (<>
                        {r.flag === 'mismatch' && <div className="mb-1"><span className="inline-block px-1.5 py-0.5 rounded text-xs font-semibold bg-red-100 text-red-700">불일치</span></div>}
                        {canEdit && (
                          <button onClick={() => openFind(r)}
                            className={btnCls('secondary', 'sm')}>
                            {findId === r.id ? '찾기 닫기' : '다른 입금 찾기'}
                          </button>
                        )}
                        {(r.flag === 'mismatch' || r.flag === 'overdue') && (
                          <div className="mt-1">
                            <Link href="/me/requests/new" className="text-xs text-slate-600 underline">입력자에게 업무 요청</Link>
                          </div>
                        )}
                      </>) : canEdit && (
                        <button onClick={() => { setRelId(relId === r.id ? null : r.id); setRelReason(null) }} disabled={busyId === r.id}
                          className={btnCls('secondary', 'sm')}>{relId === r.id ? '닫기' : '매칭 해제'}</button>
                      )}
                    </td>
                  </tr>
                  {relId === r.id && tab === 'confirmed' && (
                    <tr className="border-b border-slate-200 bg-orange-50">
                      <td colSpan={9} className="px-3 py-3">
                        <div className="text-xs text-slate-800 mb-2">
                          <b>매칭 해제</b> — 이 결제의 수금 처리를 되돌립니다. 기록은 매칭 대기로 돌아가고 주문 미수가 {won(r.amount)}원 다시 늘어납니다. 사유 · 해제한 사람 · 시각이 남습니다.
                        </div>
                        <ReasonPicker kind="release" value={relReason} onChange={setRelReason} label="매칭 해제 사유" />
                        <div className="flex justify-end gap-2 mt-2">
                          <button onClick={() => setRelId(null)} className="px-3 py-1.5 border border-slate-400 rounded-lg text-xs bg-white">닫기</button>
                          <button onClick={() => release(r)} disabled={busyId === r.id || !reasonReady(relReason)}
                            className={btnCls('primary', 'sm')}>매칭 해제</button>
                        </div>
                      </td>
                    </tr>
                  )}
                  {findId === r.id && (
                    <tr className="border-b border-slate-200 bg-slate-50">
                      <td colSpan={9} className="px-3 py-3">
                        <div className="flex items-center gap-2 flex-wrap mb-2">
                          <span className="text-xs font-semibold text-slate-800">{r.method === 'card' ? '카드 매출' : '통장 입금'}에서 직접 찾기</span>
                          <input value={findQ} onChange={e => setFindQ(e.target.value)} onKeyDown={e => { if (e.key === 'Enter') runFind(r) }}
                            placeholder={r.method === 'card' ? '카드번호 일부 · 매입사' : '입금자 · 적요'}
                            className={fieldBox({ size: 'sm', noWidth: true, extra: 'w-52' })} />
                          <label className="text-xs text-slate-700 flex items-center gap-1">
                            <input type="checkbox" checked={findAmount} onChange={e => { setFindAmount(e.target.checked); runFind(r, findQ, e.target.checked) }} />
                            금액 {won(r.amount - (r.partial_paid ?? 0))}원만{!!r.partial_paid && ' (남은 금액)'}
                          </label>
                          <button onClick={() => runFind(r)} className={btnCls('primary', 'sm')}>찾기</button>
                          <span className="text-xs text-slate-500">결제일 7일 전부터 · 아직 주문에 배분되지 않은 것만{r.method === 'card' ? ' · 분할 결제는 승인 여러 건을 "묶기"로 골라 함께 확정' : ' · 나눠 들어온 입금 · 여러 주문을 합친 입금은 "묶기"로 골라 함께 확정(금액 칸의 체크를 풀면 다른 금액 입금도 보입니다)'}</span>
                        </div>
                        {r.method !== 'card' && (() => {
                          const sibs = rows.filter(x => x.id !== r.id && x.method !== 'card' && !!r.vendor_id && x.vendor_id === r.vendor_id)
                          if (!sibs.length) return null
                          return (
                            <div className="mb-2 rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs">
                              <div className="font-semibold text-slate-800 mb-1">함께 확정할 다른 기록 <span className="font-normal text-slate-600">— 같은 매출처의 매칭 대기 기록 {sibs.length}건</span></div>
                              <div className="flex flex-col gap-0.5 max-h-32 overflow-y-auto">
                                {sibs.map(x => (
                                  <label key={x.id} className="flex items-center gap-2 cursor-pointer text-slate-800">
                                    <input type="checkbox" checked={withRecs.has(x.id)} onChange={e => setWithRecs(prev => { const n = new Set(prev); if (e.target.checked) n.add(x.id); else n.delete(x.id); return n })} />
                                    <span className="tabular-nums text-slate-600">{x.pay_date}</span>
                                    <span>{SHORT[x.method]}</span>
                                    <span className="text-slate-700">{x.orders.map(o => o.order_no ?? '').join(', ')}</span>
                                    <span className="ml-auto tabular-nums font-medium">{won(x.amount)}</span>
                                  </label>
                                ))}
                              </div>
                            </div>
                          )
                        })()}
                        {finding ? <div className="text-xs text-slate-500 py-2">찾는 중...</div>
                          : found.length === 0 ? <div className="text-xs text-slate-500 py-2">조건에 맞는 원본이 없습니다. 원본 파일이 아직 올라오지 않았을 수 있습니다.</div>
                            : (
                              <>
                              <div className="bg-white border border-slate-300 rounded-lg divide-y divide-slate-200 max-h-64 overflow-y-auto">
                                {found.filter(c => showOtherKind || !c.kind_diff).map(c => (
                                  <div key={c.id} className={`flex items-center gap-3 px-2.5 py-1.5 text-xs flex-wrap ${c.kind_diff ? 'bg-slate-50 text-slate-500' : ''}`}>
                                    <span className="tabular-nums text-slate-600">{c.tx_date}</span>
                                    <span className={c.kind_diff ? '' : 'text-slate-900'}>{c.label}</span>
                                    {c.source_type === 'card' && <span className="px-1.5 py-px rounded-full border border-slate-300 bg-white text-xs text-slate-600 whitespace-nowrap">{c.kind ?? '구분 모름'}</span>}
                                    {c.vendor_name && <span className="text-slate-500">{c.vendor_name}</span>}
                                    <span className="ml-auto tabular-nums">잔액 <b>{won(c.remaining)}</b>{c.remaining !== c.amount && <span className="text-slate-500"> / {won(c.amount)}</span>}</span>
                                    {r.method !== 'card' && c.source_type === 'bank' && c.remaining > 0 && (
                                      <label className="flex items-center gap-1 text-slate-700"><input type="checkbox" checked={multi.has(c.id)}
                                        onChange={e => setMulti(prev => { const n = new Set(prev); if (e.target.checked) n.add(c.id); else n.delete(c.id); return n })} />묶기</label>
                                    )}
                                    {r.method === 'card' && !c.kind_diff && c.remaining > 0 && c.remaining < r.amount && (
                                      <label className="flex items-center gap-1 text-slate-700"><input type="checkbox" checked={multi.has(c.id)}
                                        onChange={e => setMulti(prev => { const n = new Set(prev); if (e.target.checked) n.add(c.id); else n.delete(c.id); return n })} />묶기</label>
                                    )}
                                    {c.kind_diff ? <span className="px-1.5 py-0.5 rounded text-xs font-semibold bg-red-100 text-red-700">구분 다름 · 매칭 불가</span>
                                    : c.source_type === 'card' && c.remaining > r.amount ? (
                                      <button onClick={() => openOver(r, { source_type: 'card', source_id: c.id, tx_date: c.tx_date, label: c.label }, c.amount, c.remaining - r.amount)} disabled={busyId === r.id}
                                        className={btnCls('primary', 'sm')}>확정… (금액 큼 +{won(c.remaining - r.amount)})</button>
                                    ) : c.source_type === 'bank' && r.method !== 'card' && (!!r.partial_paid || c.remaining < r.amount) ? (
                                      // 일부 입금 — 기록 금액보다 작은 입금, 또는 이미 일부가 붙은 기록의 다음 입금
                                      c.remaining > 0
                                        ? <button onClick={() => attachPart(r, c)} disabled={busyId === r.id} className={btnCls('secondary', 'sm')}>{c.remaining >= r.amount - (r.partial_paid ?? 0) ? '남은 금액 붙이기' : `일부 입금으로 붙이기 (${won(c.remaining)})`}</button>
                                        : <span className="text-slate-500">잔액 없음</span>
                                    ) : c.remaining >= r.amount ? (
                                      <button onClick={() => confirmWith(r, { source_type: c.source_type, source_id: c.id, tx_date: c.tx_date, label: c.label })} disabled={busyId === r.id}
                                        className={btnCls('primary', 'sm')}>이 원본으로 확정</button>
                                    ) : <span className="text-slate-500">잔액 부족</span>}
                                  </div>
                                ))}
                                {found.every(c => c.kind_diff) && !showOtherKind && <div className="px-2.5 py-2 text-xs text-slate-500">같은 구분의 원본이 없습니다.</div>}
                              </div>
                              {r.method === 'card' && multi.size > 0 && (() => {
                                const pick = found.filter(c => multi.has(c.id))
                                const sum = pick.reduce((x, c) => x + c.remaining, 0)
                                const ok = pick.length >= 2 && sum === r.amount
                                return (
                                  <div className={`mt-2 flex items-center gap-2 flex-wrap rounded-lg border px-2.5 py-1.5 text-xs ${ok ? 'border-green-300 bg-green-50 text-green-900' : 'border-amber-300 bg-amber-50 text-amber-900'}`}>
                                    <b>분할 결제 {pick.length}건 · 합계 {won(sum)}원</b>
                                    <span>{ok ? '기록 금액과 같습니다.' : `기록 금액 ${won(r.amount)}원과 ${sum < r.amount ? `${won(r.amount - sum)}원 모자랍니다` : `${won(sum - r.amount)}원 넘칩니다`}${pick.length < 2 ? ' · 2건 이상 고르세요' : ''}`}</span>
                                    <button disabled={!ok || busyId === r.id}
                                      onClick={() => confirmWith(r, { source_type: 'card', source_id: pick[0].id, tx_date: pick[0].tx_date, label: `분할 결제 ${pick.length}건`, parts: pick.map(c => ({ source_id: c.id, amount: c.remaining, tx_date: c.tx_date })) })}
                                      className={btnCls('primary', 'sm', 'ml-auto')}>{pick.length}건 함께 확정</button>
                                  </div>
                                )
                              })()}
                              {r.method !== 'card' && (multi.size > 0 || withRecs.size > 0) && (() => {
                                const recs = [r, ...rows.filter(x => withRecs.has(x.id) && x.id !== r.id && x.method !== 'card')]
                                const pick = found.filter(c => multi.has(c.id) && c.source_type === 'bank').sort((a, b) => a.tx_date.localeCompare(b.tx_date))
                                const recSum = recs.reduce((x, y) => x + y.amount, 0), txSum = pick.reduce((x, c) => x + c.remaining, 0)
                                const left = txSum - recSum
                                // 마지막 입금을 빼도 기록 합계가 채워지면 그 입금은 쓰이지 않는다
                                const idle = pick.length > 0 && left >= pick[pick.length - 1].remaining
                                const enough = pick.length > 0 && recs.length + pick.length >= 3
                                const ok = enough && left >= 0 && !idle
                                return (
                                  <div className={`mt-2 flex items-center gap-2 flex-wrap rounded-lg border px-2.5 py-1.5 text-xs ${ok && left === 0 ? 'border-green-300 bg-green-50 text-green-900' : 'border-amber-300 bg-amber-50 text-amber-900'}`}>
                                    <b>기록 {recs.length}건 {won(recSum)}원 ↔ 통장 입금 {pick.length}건 {won(txSum)}원</b>
                                    <span>{!pick.length ? '함께 쓸 입금을 "묶기"로 고르세요.'
                                      : left < 0 ? `입금이 ${won(-left)}원 모자랍니다 — 입금을 더 고르거나 기록을 빼세요.`
                                      : idle ? '기록 합계를 앞의 입금으로 다 채웁니다 — 쓰이지 않는 입금을 빼세요.'
                                      : !enough ? '기록이나 입금 중 한쪽은 2건 이상이어야 합니다(1건씩이면 "이 원본으로 확정").'
                                      : left === 0 ? '합계가 같습니다.'
                                      : `입금이 ${won(left)}원 많습니다 — 남는 금액은 마지막 입금에 남아 입금대장에 보입니다.`}</span>
                                    <button disabled={!ok || busyId === r.id} onClick={() => confirmBundle(r, recs, pick, left)}
                                      className={btnCls('primary', 'sm', 'ml-auto')}>함께 확정</button>
                                  </div>
                                )
                              })()}
                              {found.some(c => c.kind_diff) && (
                                <div className="mt-2 flex items-center gap-2 flex-wrap rounded-lg border border-dashed border-slate-400 bg-white px-2.5 py-1.5 text-xs text-slate-700">
                                  <b>구분이 다른 카드 매출 {found.filter(c => c.kind_diff).length}건은 숨김</b>
                                  <span className="text-slate-500">기록은 {kindLabel(r) ?? ''}</span>
                                  <button onClick={() => setShowOtherKind(v => !v)} className={btnCls('secondary', 'sm', 'ml-auto')}>{showOtherKind ? '숨기기' : '보기'}</button>
                                </div>
                              )}
                              </>
                            )}
                      </td>
                    </tr>
                  )}
                </Fragment>
              ))}
            </tbody>
          </table>
          {filtered.length > shown && (
            <div className="p-3 text-center border-t border-slate-200">
              <button onClick={() => setShown(n => n + 100)} className={btnCls('secondary', 'md')}>더 보기 ({shown} / {filtered.length})</button>
            </div>
          )}
        </div>
        </>
      )}

      {restDlg.node}
      {linkFor && linkFor.vendor_id && (
        <InvoiceLinkModal vendorId={linkFor.vendor_id} vendorName={linkFor.vendor_name ?? ''}
          focusOrderIds={linkFor.orders.map(o => o.order_id)}
          recordAmount={Math.max(0, linkFor.amount - (linkFor.invoice_linked ?? 0))} recordVat={linkFor.vat_kind ?? null}
          onClose={() => setLinkFor(null)} onApplied={() => { requestNotifRefresh(); load() }} />
      )}

      <p className="text-xs text-slate-500 mt-3 leading-relaxed">
        확정은 사람이 누릅니다 — 시스템은 후보만 붙입니다. 금액이나 구분(단말기 · 수기, 과세 · 면세)이 기록과 다르면 확정할 수 없으니 입력자가 기록을 고친 뒤 확정하세요.
        확정된 기록은 잠기며, 잘못 확정했으면 매칭 완료 탭에서 매칭 해제(사유 필수)로 되돌립니다. 누가 언제 매칭 · 해제했는지 남습니다.
      </p>
    </div>
  )
}
