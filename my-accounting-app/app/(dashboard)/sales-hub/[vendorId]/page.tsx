'use client'

import PeriodPresets from '@/components/ui/PeriodPresets'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import Link from 'next/link'
import { useParams, useRouter, useSearchParams } from 'next/navigation'
import { getPeriodRange } from '@/lib/period-presets'
import { ORDER_DELIVERY_STATUS_LABEL } from '@/lib/erp-delivery-status'
import type { HubDetail } from '@/lib/vendor-hub'
import { contactLabel, honorify } from '@/lib/contact-label'
import type { BillingDetail, BillingRef } from '@/lib/billing'
import InvoiceLinkModal from '../../sales-cycle/invoice-link-modal'
import MergeDialog from './merge-dialog'
import BillingMemberDialog from './billing-member-dialog'
import MergeHistoryDialog from './merge-history'
import { OrgDialog, OrgHeader, OrgTab, useOrg, type OrgMode } from './org-panel'
import GroupChangeDialog from './group-change-dialog'
import { BankBranchCard } from './bank-branch-card'
import NamesPanel from './names-panel'

import { btnCls, fieldBox } from '@/components/ui/kit'
import CardPanel from '@/components/customer-cards/card-panel'
import { usePrepayLegacy } from './prepay-legacy'
import { confirmDialog } from '@/components/ui/confirm-dialog'
import { useAskDialog } from '@/components/ui/ask-dialog'
import { deleteVendorFlow } from '../vendor-delete-flow'
import { vendorBranchOf } from '@/lib/vendor-group-names'
import ReasonBadge from '@/components/ui/ReasonBadge'
// 매출처 허브 — 거래처 360° 상세(B)
// 목록(A)의 기간이 URL로 넘어와 기본값이 되고, 여기서 바꿔도 목록에는 영향이 없다.

const won = (n: number) => n.toLocaleString('ko-KR')

// 매출처 이름에서 지점(부서)명 — 주문에 찍히는 규칙과 같다(lib/orders-portal.ts resolveVendorNames · DB vendor_branch_of, 126)
const branchOf = (name: string, groupName: string | null): string => vendorBranchOf(name, groupName) ?? ''
// 정보 수정의 이름 칸 기본값 — 업체 없는 매출처 · 개인 고객 · 업체 본체는 지금 이름, 지점이 있는 매출처는 업체명(지점명을 비웠을 때 본체 이름으로 쓰인다)
const infoNameOf = (name: string, groupName: string | null, individual: boolean): string =>
  !groupName || individual || !branchOf(name, groupName) ? name : groupName
// 이름을 바꾸며 함께 바꾼 주문 · 상담일지 글자 안내 (126)
type RelabelOut = { orders: number; consultations: number; to_label: string; skipped: string | null } | null | undefined
function relabelText(r: RelabelOut): string {
  if (!r || r.skipped || !(r.orders + r.consultations)) return ''
  return ` — ${[r.orders ? `주문 ${r.orders}건` : '', r.consultations ? `상담일지 ${r.consultations}건` : ''].filter(Boolean).join(' · ')}의 업체 · 지점 글자도 '${r.to_label}'(으)로 바꿨습니다`
}
// 카드 금액은 1,000,000원 형식 그대로 — 억·만 축약은 정확한 금액 확인이 어려워 폐기 (2026-11-11 사용자 요청, 매입처와 동일)
const eok = (n: number) => `${won(n)}원`

const STATUS_META: Record<string, { label: string; cls: string }> = {
  normal:      { label: '정상',      cls: 'bg-green-100 text-green-700' },
  outstanding: { label: '미수',      cls: 'bg-amber-100 text-amber-700' },
  late:        { label: '수금지연',  cls: 'bg-orange-100 text-orange-700' },
  over90:      { label: '미수 90일 초과', cls: 'bg-red-100 text-red-700' },
  dormant:     { label: '휴면 전환', cls: 'bg-slate-100 text-slate-600' },
  no_orders:   { label: '주문 없음', cls: 'bg-slate-100 text-slate-600' },
}
const TL_META: Record<string, { label: string; cls: string }> = {
  invoice: { label: '계산서', cls: 'bg-blue-100 text-blue-700' },
  bank:    { label: '통장',   cls: 'bg-emerald-100 text-emerald-700' },
  card:    { label: '카드',   cls: 'bg-orange-100 text-orange-700' },
  alloc:   { label: '배분',   cls: 'bg-slate-200 text-slate-700' },
}
const TABS = ['개요', '주문 내역', '수금 내역', '계산서', '소속 부서', '하위 조직', 'VIP 내역', '선결제 내역', '활동 메모'] as const

interface Candidate { id: string; name: string; phone: string | null; history?: { vendor_name: string; title: string | null; started_at: string | null; ended_at: string | null }[] }

export default function SalesHubDetailPage() {
  const params = useParams<{ vendorId: string }>()
  const sp = useSearchParams()
  const vendorId = params.vendorId

  const [from, setFrom] = useState(sp.get('from') ?? getPeriodRange('당년').from)   // 관리·분석 기본 = 당년
  const [to, setTo] = useState(sp.get('to') ?? getPeriodRange('당년').to)
  const [data, setData] = useState<HubDetail | null>(null)
  // 과거 매출 스냅샷 (고객관리문서 기준, 111) — ERP 주문 삭제 전 매출의 참고 지표 (드릴다운 불가)
  interface DocSalesRow {
    manager_name: string | null; daol_staff: string | null; total_sales: number
    season: Record<string, number>; monthly: Record<string, number>
    first_order_date: string | null; last_order_date: string | null
    order_type: string | null; source: string
  }
  const [docSales, setDocSales] = useState<DocSalesRow[]>([])
  // 청구처(계산서 발행처, 114) — 부서면 가리키는 법인, 법인이면 소속 부서 · 계산서별 연결 부서
  const [billing, setBilling] = useState<BillingDetail | null>(null)
  const [mergeOpen, setMergeOpen] = useState(false)   // 다른 매출처와 합치기 (2026-11-16)
  const [mergeHist, setMergeHist] = useState<{ open: boolean; count: number }>({ open: false, count: 0 })   // 병합 이력 · 취소 (119, 2026-11-18)
  // 하위 조직 · 위치 (120, 2026-11-20) — 경로 · 집계 범위 · 하위 조직 탭
  const { org, reload: reloadOrg } = useOrg(vendorId, from, to)
  const [orgMode, setOrgMode] = useState<OrgMode>(null)
  const [orgScope, setOrgScope] = useState<'self' | 'subtree'>('subtree')   // 하위가 있으면 기본 = 하위 포함(사용자 결정)
  // 개인 고객 전용 매출처(115) — 고객 정보 + 같은 인물의 다른 거래처
  const [individual, setIndividual] = useState<{
    contact_id: string; name: string; code: string | null; phone: string | null
    others: { vendor_id: string; vendor_name: string; title: string | null }[]
  } | null>(null)
  // 같은 이름(법인격 · 공백 무시) 매출처 — 중복이면 주문이 한쪽 상세에만 보인다 (2026-11-12)
  const [sameName, setSameName] = useState<{ id: string; name: string; is_active: boolean; order_count: number }[]>([])
  const [linkOpen, setLinkOpen] = useState(false)
  const [billingForm, setBillingForm] = useState<{ open: boolean; q: string; options: BillingRef[]; busy: boolean }>({ open: false, q: '', options: [], busy: false })
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [tab, setTab] = useState<(typeof TABS)[number]>('개요')
  const [msg, setMsg] = useState<string | null>(null)
  const flash = (m: string) => { setMsg(m); setTimeout(() => setMsg(null), 4000) }

  // 담당 입력 상태
  const [staffForm, setStaffForm] = useState<{ open: boolean; name: string; team: string; primary: boolean }>({ open: false, name: '', team: '', primary: false })
  const [employees, setEmployees] = useState<{ id: string; name: string; team: string | null; vendor_count: number }[]>([])
  // 거래처 담당자 줄 수정 — 직함 · 역할 메모(배정) + 핸드폰 · 유선 · 이메일(인물) (2026-11-13)
  const [rowEdit, setRowEdit] = useState<{ id: string; title: string; role_memo: string; phone: string; tel: string; email: string; busy: boolean } | null>(null)
  const [contactForm, setContactForm] = useState<{ open: boolean; name: string; title: string; phone: string; role: string; rep: boolean; staff: string }>({ open: false, name: '', title: '', phone: '', role: '', rep: false, staff: '' })
  const [candidates, setCandidates] = useState<Candidate[] | null>(null)
  const [note, setNote] = useState('')

  // 기본정보 편집 (고객·영업 수정 권한자만 — 노출은 can_edit, 차단은 미들웨어)
  const router = useRouter()
  const [canEdit, setCanEdit] = useState(false)
  const [infoForm, setInfoForm] = useState<{ open: boolean; name: string; branch: string; biz: string; busy: boolean }>({ open: false, name: '', branch: '', biz: '', busy: false })
  const [namesKey, setNamesKey] = useState(0)   // 이름 · 연결 칸 다시 불러오기(이름 수정 · 소속 업체 변경 뒤)

  // 병합 이력 건수 — 수정 권한자에게만 버튼을 보인다 (이 매출처로 합쳐진 기록이 있을 때)
  const loadMergeCount = useCallback(() => {
    fetch(`/api/vendor-hub/merge?history=${vendorId}`).then(r => r.json())
      .then(j => setMergeHist(h => ({ ...h, count: Array.isArray(j.history) ? j.history.length : 0 }))).catch(() => {})
  }, [vendorId])
  useEffect(() => { if (canEdit) loadMergeCount() }, [canEdit, loadMergeCount])

  // 소속 업체 · 이름과의 어긋남(2026-12-17) — 머리 표시와 소속 업체 변경 창. ?group_change=1 로 들어오면 창을 바로 연다
  const [groupInfo, setGroupInfo] = useState<{ group: { id: string; name: string } | null; mismatch: { own: { id: string; name: string }; foreign: { id: string; name: string } } | null }>({ group: null, mismatch: null })
  const [groupDlg, setGroupDlg] = useState<{ to?: string | null; name?: string | null } | null>(null)
  const autoGroupDlg = useRef(sp.get('group_change') === '1')
  const reAsk = useAskDialog()   // 이전 담당자 [다시 배정] — 다올 담당을 고르는 창
  const [memberOpen, setMemberOpen] = useState(false)   // 소속 부서 추가 창 (청구처 법인 화면, 2026-12-29)
  const tabsRef = useRef<HTMLDivElement>(null)   // 탭 줄 — 위쪽 안내 띠에서 탭으로 내려갈 때
  const load = useCallback(async () => {
    setLoading(true); setError(null)
    try {
      const res = await fetch(`/api/vendor-hub/${vendorId}?from=${from}&to=${to}`)
      const json = await res.json()
      if (!res.ok) throw new Error(json.error ?? '조회 실패')
      setData(json); setNote(json.vendor.note ?? ''); setCanEdit(!!json.can_edit)
      setDocSales(Array.isArray(json.doc_sales) ? json.doc_sales : [])
      setBilling(json.billing_detail ?? null)
      setIndividual(json.individual ?? null)
      setSameName(Array.isArray(json.same_name) ? json.same_name : [])
      setGroupInfo({ group: json.group ?? null, mismatch: json.group_mismatch ?? null })
    } catch (e) {
      setError(e instanceof Error ? e.message : '조회 실패')
    } finally { setLoading(false) }
  }, [vendorId, from, to])
  useEffect(() => {
    if (autoGroupDlg.current && data && canEdit && !individual) { autoGroupDlg.current = false; setGroupDlg({}) }
  }, [data, canEdit, individual])
  // 선결제 — 기존 ERP 주문 미수 차감(1314)
  const legacy = usePrepayLegacy(vendorId, data?.vendor.name ?? '', load)

  useEffect(() => { load() }, [load])
  useEffect(() => {
    fetch('/api/vendor-hub/staff').then(r => r.json()).then(j => setEmployees(j.employees ?? [])).catch(() => {})
  }, [])


  const post = async (url: string, body: Record<string, unknown>) => {
    const res = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
    const json = await res.json().catch(() => ({}))
    return { ok: res.ok, json }
  }

  const assignStaff = async (employeeId?: string) => {
    const body = employeeId
      ? { action: 'assign', vendor_id: vendorId, employee_id: employeeId, is_primary: staffForm.primary }
      : { action: 'assign_new', vendor_id: vendorId, name: staffForm.name, team: staffForm.team, is_primary: staffForm.primary }
    const { ok, json } = await post('/api/vendor-hub/staff', body)
    if (!ok) { flash(json.error ?? '배정 실패'); return }
    flash('담당직원 배정 완료')
    setStaffForm({ open: false, name: '', team: '', primary: false })
    load()
  }

  const submitContact = async (force = false, existingId?: string, endPrevious = false) => {
    const body = existingId
      ? { action: 'assign', vendor_id: vendorId, contact_id: existingId, title: contactForm.title, role_memo: contactForm.role, is_representative: contactForm.rep, end_previous: endPrevious, staff_employee_id: contactForm.staff || undefined }
      : { action: 'assign_new', vendor_id: vendorId, name: contactForm.name, phone: contactForm.phone, title: contactForm.title, role_memo: contactForm.role, is_representative: contactForm.rep, force, staff_employee_id: contactForm.staff || undefined }
    const { ok, json } = await post('/api/vendor-hub/contacts', body)
    if (!ok) { flash(json.error ?? '등록 실패'); return }
    if (json.needs_confirm) { setCandidates(json.candidates); return }
    flash('거래처 담당자 등록 완료')
    setContactForm({ open: false, name: '', title: '', phone: '', role: '', rep: false, staff: '' })
    setCandidates(null)
    load()
  }

  const saveNote = async () => {
    const res = await fetch(`/api/vendor-hub/${vendorId}`, {
      method: 'PATCH', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ note }),
    })
    flash(res.ok ? '메모 저장됨' : '저장 실패')
    if (res.ok) load()
  }

  const agingTotal = useMemo(() => data ? data.aging.b30 + data.aging.b60 + data.aging.b90 + data.aging.over90 : 0, [data])

  // 개인주문 거래처('개인') — 고객명(담당자 칸)이 곧 지점명 역할이므로 고객별로 분해해 보여준다
  const isPersonal = useMemo(() => (data?.vendor.name ?? '').replace(/\s+/g, '') === '개인', [data])
  const [custFilter, setCustFilter] = useState<string | null>(null)
  const custGroups = useMemo(() => {
    if (!data || !isPersonal) return []
    // 취소 주문은 주문수 · 최근 주문일에 넣지 않고 따로 센다(2026-12-31)
    const m = new Map<string, { count: number; canceled: number; net: number; outstanding: number; last: string | null }>()
    for (const o of data.orders) {
      const key = (o.manager_name ?? '').trim()
      let g = m.get(key)
      if (!g) { g = { count: 0, canceled: 0, net: 0, outstanding: 0, last: null }; m.set(key, g) }
      if (o.canceled_at) { g.canceled++; continue }
      g.count++; g.net += o.net; g.outstanding += o.outstanding
      if (!g.last || o.order_date > g.last) g.last = o.order_date
    }
    return Array.from(m.entries())
      .map(([name, g]) => ({ name, ...g }))
      .sort((a, b) => b.net - a.net || b.count - a.count)
  }, [data, isPersonal])
  const shownOrders = useMemo(() => {
    if (!data) return []
    if (custFilter == null) return data.orders
    return data.orders.filter(o => (o.manager_name ?? '').trim() === custFilter)
  }, [data, custFilter])
  useEffect(() => { if (tab !== '주문 내역') setCustFilter(null) }, [tab])  // 필터는 주문 내역 탭에서만
  // 주문 수 = 취소 안 된 주문. 취소 주문은 줄은 보이되 숫자에서 빠진다(2026-12-31)
  const canceledCount = useMemo(() => (data?.orders ?? []).filter(o => o.canceled_at).length, [data])
  const liveCount = (data?.orders.length ?? 0) - canceledCount

  // 계산서 딥링크용 tax_type 맵 + 타임라인 이벤트별 원본 화면 링크
  const invTaxType = useMemo(() => new Map((data?.invoices ?? []).map(i => [i.id, i.tax_type ?? 'taxable'])), [data])
  const tlHref = useCallback((e: { kind: string; ref_id: string | null }): string | null => {
    if (e.kind === 'invoice' && e.ref_id) return `/tax-invoices?dir=sales&tax=${invTaxType.get(e.ref_id) ?? 'taxable'}&invoiceId=${e.ref_id}`
    if (e.kind === 'bank') return `/transactions?vendorId=${vendorId}`
    if (e.kind === 'card') return e.ref_id ? `/cards?q=${encodeURIComponent(e.ref_id)}` : '/cards'
    if (e.kind === 'alloc' && e.ref_id) return null
    return null
  }, [invTaxType, vendorId])

  if (loading && !data) return <div className="text-center py-24 text-slate-500">거래처 데이터를 모으는 중...</div>
  if (error) return <div className="mt-8 px-4 py-3 bg-red-50 text-red-700 rounded-lg text-sm">{error}</div>
  if (!data) return null
  const meta = STATUS_META[data.status] ?? STATUS_META.normal
  // 거래처 담당자 줄 — 같은 사람이 지금 소속으로 있으면 그 사람의 끝난 줄은 보이지 않는다(2026-12-29 사용자: "동일인이라 이렇게 남으면 깔끔하지 않아").
  // 끝난 줄이 여럿인 사람은 가장 최근 것 한 줄만. 지워지는 것은 아니고 그 사람의 소속 이력(담당자 상세)에는 그대로 있다.
  const shownContacts = (() => {
    const active = new Set(data.contacts.filter(c => !c.ended_at).map(c => c.contact_id))
    const lastEnded = new Map<string, { id: string; at: string }>()
    for (const c of data.contacts) {
      if (!c.ended_at) continue
      const cur = lastEnded.get(c.contact_id)
      if (!cur || c.ended_at > cur.at) lastEnded.set(c.contact_id, { id: c.assignment_id, at: c.ended_at })
    }
    return data.contacts.filter(c => !c.ended_at || (!active.has(c.contact_id) && lastEnded.get(c.contact_id)?.id === c.assignment_id))
  })()

  return (
    <div>
      {msg && <div className="fixed top-4 right-4 z-50 px-4 py-2.5 bg-slate-900 text-white text-sm rounded-lg shadow">{msg}</div>}

      <div className="text-xs text-slate-500">
        <Link href={`/sales-hub?from=${sp.get('from') ?? from}&to=${sp.get('to') ?? to}${sp.get('staff') ? `&staff=${encodeURIComponent(sp.get('staff')!)}` : ''}`} className="hover:underline">매출처 관리</Link>
        {' > '}<b className="text-slate-800">{data.vendor.name}</b>
      </div>

      {/* 상세 기간 (목록 기간이 기본값, 독립 변경) */}
      <PeriodPresets from={from} to={to} onChange={(f, t) => { setFrom(f); setTo(t) }} className="mb-2" />
      <div className="flex items-center gap-1.5 flex-wrap">
        <input type="date" value={from} onChange={e => setFrom(e.target.value)} className="border border-slate-400 rounded px-2 py-1 text-xs" />
        <span className="text-slate-500 text-xs">~</span>
        <input type="date" value={to} onChange={e => setTo(e.target.value)} className="border border-slate-400 rounded px-2 py-1 text-xs" />
        <span className="text-xs text-slate-500 ml-2">여기서 바꿔도 목록의 기간은 유지됩니다</span>
      </div>

      {/* 헤더 */}
      <div className="flex items-start justify-between gap-4 flex-wrap mt-3">
        <div>
          {org && <OrgHeader part="crumb" org={org} vendorName={data.vendor.name} onEdit={setOrgMode} scope={orgScope} setScope={setOrgScope} />}
          <div className="flex items-center gap-2">
            <h1 className="text-2xl font-bold text-slate-900">{data.vendor.name}</h1>
            {individual && <span className="px-2 py-0.5 rounded text-xs font-semibold bg-violet-100 text-violet-700">개인 고객</span>}
            <span className={`px-2 py-0.5 rounded text-xs font-semibold ${meta.cls}`}>{meta.label}</span>
            {!data.vendor.is_active && (
              <span className="px-2 py-0.5 rounded text-xs font-semibold bg-slate-200 text-slate-700">비활성</span>
            )}
            {groupInfo.mismatch && (
              <span className="px-2 py-0.5 rounded text-xs font-semibold bg-red-100 text-red-700"
                title={`소속 업체는 ${groupInfo.mismatch.own.name}인데 이름이 ${groupInfo.mismatch.foreign.name}(으)로 시작합니다 — 이 매출처로는 주문 · 상담을 저장할 수 없습니다`}>업체 불일치</span>
            )}
            {canEdit && (
              <span className="flex items-center gap-1 ml-1">
                <button onClick={() => setInfoForm({ open: !infoForm.open, name: infoNameOf(data.vendor.name, groupInfo.group?.name ?? null, !!individual), branch: branchOf(data.vendor.name, groupInfo.group?.name ?? null), biz: data.vendor.biz_number ?? '', busy: false })}
                  className={btnCls('secondary', 'sm')}>정보 수정</button>
                {!individual && (
                  <button onClick={() => setGroupDlg({})} title="처음에 업체를 잘못 골라 등록한 매출처를 고칩니다"
                    className={btnCls(groupInfo.mismatch ? 'primary' : 'secondary', 'sm')}>소속 업체 변경</button>
                )}
                <button onClick={() => setMergeOpen(true)}
                  className={btnCls('secondary', 'sm')}>다른 매출처와 합치기</button>
                {mergeHist.count > 0 && (
                  <button onClick={() => setMergeHist(h => ({ ...h, open: true }))}
                    className={btnCls('secondary', 'sm')}>병합 이력 {mergeHist.count}</button>
                )}
                {data.vendor.is_active ? (
                  <button onClick={async () => {
                    // 먼저 지울 수 있는지 확인하고, '매출처 삭제' 창에서 한 번 더 받는다(vendor-delete-flow.ts)
                    const out = await deleteVendorFlow(vendorId, data.vendor.name)
                    if (out === 'deleted') { flash('삭제되었습니다.'); router.push('/sales-hub') }
                    else if (out === 'deactivated') { flash('비활성 처리되었습니다.'); load() }
                  }}
                    className={btnCls('danger', 'sm')}>삭제</button>
                ) : (
                  <button onClick={async () => {
                    const r = await fetch(`/api/vendor-hub/${vendorId}`, {
                      method: 'PATCH', headers: { 'Content-Type': 'application/json' },
                      body: JSON.stringify({ is_active: true }),
                    })
                    flash(r.ok ? '재활성되었습니다.' : '실패'); if (r.ok) load()
                  }}
                    className="px-2 py-0.5 border border-emerald-200 text-emerald-700 rounded text-xs hover:bg-emerald-50">재활성</button>
                )}
              </span>
            )}
          </div>
          {org && <OrgHeader part="rest" org={org} vendorName={data.vendor.name} onEdit={setOrgMode} scope={orgScope} setScope={setOrgScope} />}
          <BankBranchCard vendorId={vendorId} />
          {individual && (
            <div className="mt-1 text-xs text-slate-600">
              고객 <Link href={`/sales-hub/contacts/${individual.contact_id}`} className="font-semibold text-slate-900 hover:underline">{individual.name}</Link>
              {individual.code && <span className="ml-1 font-mono text-xs text-slate-500">{individual.code}</span>}
              {individual.phone && <span className="ml-2">{individual.phone}</span>}
              <span className="ml-2 text-slate-500">· 업체 &lsquo;개인&rsquo; 주문이 고객별로 자동으로 모이는 매출처입니다(지점 없음)</span>
            </div>
          )}
          {individual && individual.others.length > 0 && (
            <div className="mt-2 inline-flex items-center gap-2 flex-wrap bg-violet-50 border border-violet-200 rounded-lg px-3 py-1.5">
              <span className="text-xs font-bold text-violet-700">같은 고객의 다른 거래</span>
              {individual.others.map(o => (
                <Link key={o.vendor_id} href={`/sales-hub/${o.vendor_id}`} className="text-sm font-semibold text-slate-900 hover:underline">
                  {o.vendor_name}{o.title && <span className="ml-1 text-xs font-normal text-slate-600">{o.title}</span>}
                </Link>
              ))}
              <span className="text-xs text-slate-600">그쪽 주문은 그 매출처에 집계됩니다</span>
            </div>
          )}
          {sameName.length > 0 && (
            <div className="mt-2 inline-flex items-center gap-2 flex-wrap bg-amber-50 border border-amber-200 rounded-lg px-3 py-1.5">
              <span className="text-xs font-bold text-amber-700">같은 이름 매출처</span>
              {sameName.map(o => (
                <Link key={o.id} href={`/sales-hub/${o.id}`} className="text-sm font-semibold text-slate-900 hover:underline">
                  {o.name}
                  <span className="ml-1 text-xs font-normal text-slate-600">{o.is_active ? '' : '비활성 · '}주문 {o.order_count}건</span>
                </Link>
              ))}
              <span className="text-xs text-slate-600">그쪽 주문은 그 매출처에만 보입니다 — 같은 곳이면</span>
              <Link href="/vendor-dedup" className="text-xs text-amber-700 underline">거래처 중복 정리에서 병합</Link>
            </div>
          )}
          {billing?.available && billing.billing && (
            <div className="mt-2 inline-flex items-center gap-2 flex-wrap bg-blue-50 border border-blue-200 rounded-lg px-3 py-1.5">
              <span className="text-xs font-bold text-blue-700">청구처</span>
              <Link href={`/sales-hub/${billing.billing.id}`} className="text-sm font-bold text-slate-900 hover:underline">{billing.billing.name}</Link>
              <span className="text-xs text-slate-600">{billing.billing.biz_number ?? ''} · 이 매출처 주문의 계산서는 청구처 법인으로 발행됩니다</span>
              {canEdit && <button onClick={() => setBillingForm(f => ({ ...f, open: !f.open }))}
                className={btnCls('secondary', 'sm')}>변경</button>}
            </div>
          )}
          {billing?.available && !billing.billing && billing.children.length > 0 && (
            <div className="mt-2 inline-flex items-center gap-2 bg-blue-50 border border-blue-200 rounded-lg px-3 py-1.5">
              <span className="text-xs font-bold text-blue-700">청구처 · 소속 {billing.children.length}곳</span>
              <span className="text-xs text-slate-600">주문은 소속 부서가 하고, 계산서 · 입금은 여기로 들어옵니다</span>
              {/* 탭 줄은 화면 아래쪽에 있다 — 탭만 바꾸면 눌러도 아무 일도 없는 것처럼 보여서 그 자리로 내려간다(2026-12-29) */}
              <button onClick={() => { setTab('소속 부서'); requestAnimationFrame(() => tabsRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' })) }}
                className="text-xs text-blue-700 underline">소속 부서 보기</button>
              {canEdit && <button onClick={() => setMemberOpen(true)} className={btnCls('secondary', 'sm')}>소속 부서 추가</button>}
            </div>
          )}
          {billing?.available && !billing.billing && !billing.children.length && canEdit && !billingForm.open && (
            <button onClick={() => setBillingForm(f => ({ ...f, open: true }))}
              className="mt-1 text-xs text-slate-500 hover:text-slate-700 underline">계산서가 다른 법인(본점 등)으로 발행되나요? 청구처 지정</button>
          )}
          {/* 반대 방향 — 이 매출처가 법인(사업자번호 있음)이고 다른 부서의 계산서를 대신 받는 경우. 소속이 생기면 위의 청구처 띠로 바뀐다 */}
          {billing?.available && !billing.billing && !billing.children.length && canEdit && !billingForm.open && !!data.vendor.biz_number && (
            <button onClick={() => setMemberOpen(true)}
              className="mt-1 ml-3 text-xs text-slate-500 hover:text-slate-700 underline">이 법인 이름으로 계산서를 받는 부서가 있나요? 소속 부서 추가</button>
          )}
          {billingForm.open && (
            <div className="mt-2 border border-blue-200 bg-blue-50/40 rounded-lg px-3 py-2 max-w-xl">
              <div className="flex items-center gap-2">
                <input autoFocus value={billingForm.q} placeholder="청구처 법인 검색 (예: 주식회사 하나은행)"
                  onChange={async e => {
                    const q = e.target.value
                    setBillingForm(f => ({ ...f, q }))
                    if (q.trim().length < 2) { setBillingForm(f => ({ ...f, options: [] })); return }
                    const r = await fetch(`/api/vendor-hub/billing?entities=1&q=${encodeURIComponent(q.trim())}`).then(x => x.json()).catch(() => null)
                    setBillingForm(f => (f.q === q ? { ...f, options: ((r?.entities ?? []) as BillingRef[]).filter(o => o.id !== vendorId) } : f))
                  }}
                  className="border border-slate-400 rounded px-2 py-1 text-sm flex-1" />
                {billing?.billing && (
                  <button disabled={billingForm.busy} onClick={async () => {
                    setBillingForm(f => ({ ...f, busy: true }))
                    const res = await fetch('/api/vendor-hub/billing', { method: 'POST', headers: { 'Content-Type': 'application/json' },
                      body: JSON.stringify({ action: 'clear', vendor_ids: [vendorId] }) })
                    const j = await res.json().catch(() => ({}))
                    setBillingForm({ open: false, q: '', options: [], busy: false })
                    flash(res.ok ? '청구처를 해제했습니다 — 이 매출처가 직접 계산서를 받습니다.' : (j.error ?? '해제 실패')); if (res.ok) load()
                  }} className={btnCls('secondary', 'sm')}>해제(자체 발행)</button>
                )}
                <button onClick={() => setBillingForm({ open: false, q: '', options: [], busy: false })} className="text-xs text-slate-600">닫기</button>
              </div>
              {billingForm.options.length > 0 && (
                <ul className="mt-1.5 bg-white border border-slate-300 rounded max-h-48 overflow-y-auto">
                  {billingForm.options.map(o => (
                    <li key={o.id}>
                      <button disabled={billingForm.busy} onClick={async () => {
                        setBillingForm(f => ({ ...f, busy: true }))
                        const res = await fetch('/api/vendor-hub/billing', { method: 'POST', headers: { 'Content-Type': 'application/json' },
                          body: JSON.stringify({ action: 'set', vendor_ids: [vendorId], billing_vendor_id: o.id }) })
                        const j = await res.json().catch(() => ({}))
                        setBillingForm({ open: false, q: '', options: [], busy: false })
                        flash(res.ok ? `청구처를 ${o.name}(으)로 지정했습니다.` : (j.error ?? '지정 실패')); if (res.ok) load()
                      }} className="w-full text-left px-3 py-1.5 text-sm hover:bg-blue-50">
                        {o.name} <span className="text-xs text-slate-500">{o.biz_number ?? ''}</span>
                      </button>
                    </li>
                  ))}
                </ul>
              )}
              <p className="text-xs text-slate-500 mt-1">사업자번호가 있는 거래처만 청구처가 될 수 있습니다. 부서는 매출처로 그대로 남고, 계산서 연결 · 미수금 대사만 청구처 기준으로 묶입니다.</p>
            </div>
          )}
          {infoForm.open && (() => {
            // 2026-12-29 (126): 업체에 속한 매출처는 업체 / 지점명 두 칸으로 고친다 — 전체 이름은 '업체명 + 지점명'으로 서버가 만든다.
            //   지점명을 비우면 업체 본체(지점 없음) — 그때는 이름 칸이 하나 더 나와 업체명에 법인 표기(주식회사 등)를 붙일 수 있다.
            // 업체가 없는 매출처(단일 업체) · 개인 고객 매출처는 전과 같이 이름 한 칸.
            const gName = groupInfo.group?.name ?? null
            const split = !!gName && !individual
            const curBranch = branchOf(data.vendor.name, gName)
            const typedBranch = infoForm.branch.replace(/\s+/g, ' ').trim()
            const isBody = split && !typedBranch                 // 지점명을 비움 = 업체 본체
            const bodyName = infoForm.name.replace(/\s+/g, ' ').trim()
            // 저장하면 될 전체 이름 — 지점명을 그대로 둔 매출처는 지금 이름 그대로(이름이 업체명으로 시작하지 않아도 손대지 않는다)
            const nextName = !split ? infoForm.name.trim()
              : isBody ? bodyName
              : typedBranch === curBranch ? data.vendor.name
              : [gName, typedBranch].filter(Boolean).join(' ')
            const nameChanged = nextName !== data.vendor.name
            const save = async () => {
              if (!nextName) { flash(isBody ? '업체 본체의 이름을 입력하세요.' : split ? '지점명을 입력하세요.' : '매출처명을 입력하세요.'); return }
              setInfoForm(f => ({ ...f, busy: true }))
              const done = () => setInfoForm(f => ({ ...f, busy: false }))
              // 이름이 바뀌면 먼저 확인 — 새 이름과, 함께 바뀔 주문 · 상담일지 글자
              if (nameChanged) {
                const qs = split && !isBody ? `branch=${encodeURIComponent(typedBranch)}` : `name=${encodeURIComponent(nextName)}${isBody ? '&body=1' : ''}`
                const pr = await fetch(`/api/vendor-hub/${vendorId}?rename_preview=1&${qs}`)
                const pv = await pr.json().catch(() => ({})) as { new_name?: string; blockers?: string[]; relabel?: { available: boolean; to_label: string; orders: number; consultations: number } | null; error?: string }
                if (!pr.ok) { done(); flash(pv.error ?? '확인하지 못했습니다.'); return }
                if (pv.blockers?.length) { done(); flash(pv.blockers[0]); return }
                const n = (pv.relabel?.orders ?? 0) + (pv.relabel?.consultations ?? 0)
                const follow = !pv.relabel ? ''
                  : !pv.relabel.available ? '\n\n저장된 주문 · 상담일지의 글자는 바뀌지 않습니다(126 마이그레이션 적용 전).'
                  : n ? `\n\n이 매출처의 ${[pv.relabel.orders ? `주문 ${pv.relabel.orders}건` : '', pv.relabel.consultations ? `상담일지 ${pv.relabel.consultations}건` : ''].filter(Boolean).join(' · ')}에 적힌 업체 · 지점 글자도 '${pv.relabel.to_label}'(으)로 함께 바뀝니다.\n취소한 주문 · 지운 상담일지는 그대로 두고, 옛 글자는 기록에 남아 그 글자로도 검색됩니다.\n지난 기간 보고서를 다시 뽑으면 새 이름으로 나옵니다.`
                  : '\n\n함께 바뀔 주문 · 상담일지는 없습니다.'
                if (!(await confirmDialog(`매출처 이름을 바꿉니다.\n\n${data.vendor.name}  →  ${pv.new_name ?? nextName}${isBody ? '\n(업체 본체 — 지점명 없음)' : ''}${follow}\n\n옛 이름은 아래 '이름 · 연결'에 남습니다.`))) { done(); return }
              }
              const biz_number = infoForm.biz.trim() || null
              const res = await fetch(`/api/vendor-hub/${vendorId}`, {
                method: 'PATCH', headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify(!split ? { name: nextName, biz_number }
                  : isBody ? { branch_name: '', name: nextName, biz_number }
                  : { branch_name: typedBranch, biz_number }),
              })
              const json = await res.json().catch(() => ({}))
              done()
              if (res.ok) {
                setInfoForm(f => ({ ...f, open: false }))
                const rl = json.relabel as RelabelOut
                flash(`저장되었습니다${nameChanged ? (relabelText(rl) || (rl?.skipped ? ` — ${rl.skipped.replace(/[.\s]+$/, '')}` : '')) + '. 옛 이름은 아래 이름 · 연결에 남습니다' : ''}.`)
                setNamesKey(k => k + 1); load()
              }
              else if (res.status === 409 && json.group_mismatch) {
                // 새 이름이 다른 업체명으로 시작 — 이름만 바꾸지 않고 소속 업체를 함께 바꾸는 창을 연다(2026-12-17)
                const gm = json.group_mismatch as { own: { name: string }; foreign: { id: string; name: string } }
                if (await confirmDialog(`새 이름이 다른 업체 '${gm.foreign.name}'(으)로 시작합니다(지금 소속 업체: ${gm.own.name}).\n이름만 바꾸면 주문에 "${gm.own.name} / ${nextName}"으로 찍힙니다.\n\n소속 업체를 ${gm.foreign.name}(으)로 함께 바꾸는 창을 열까요?`)) {
                  setInfoForm(f => ({ ...f, open: false }))
                  setGroupDlg({ to: gm.foreign.id, name: nextName })
                }
              }
              else flash(json.error ?? '저장 실패')
            }
            const onEnter = (e: React.KeyboardEvent) => { if (e.key === 'Enter') save() }
            return (
              <div className="mt-2 border border-blue-200 bg-blue-50/40 rounded-lg px-3 py-2.5">
                <div className="flex items-end gap-2 flex-wrap">
                  {split ? (
                    <>
                      <label className="text-xs text-slate-700">업체(은행)
                        <span className="mt-0.5 flex items-center gap-1.5">
                          <input value={gName ?? ''} readOnly tabIndex={-1} title="업체는 '소속 업체 변경'으로 바꿉니다"
                            className="border border-slate-300 bg-slate-100 text-slate-700 rounded px-2 py-1 text-sm w-44" />
                          <button type="button" disabled={infoForm.busy}
                            onClick={() => { setInfoForm(f => ({ ...f, open: false })); setGroupDlg({}) }}
                            className={btnCls('secondary', 'sm')}>업체 변경</button>
                        </span>
                      </label>
                      <label className="text-xs text-slate-700">부서(지점)명
                        <input id="info-branch" value={infoForm.branch} onChange={e => setInfoForm(f => ({ ...f, branch: e.target.value }))} onKeyDown={onEnter}
                          placeholder="비우면 지점 없음(업체 본체)" className="mt-0.5 block border border-slate-400 rounded px-2 py-1 text-sm w-56 bg-white" />
                      </label>
                      {isBody && (
                        <label className="text-xs text-slate-700">매출처 이름(업체 본체)
                          <input id="info-body" value={infoForm.name} onChange={e => setInfoForm(f => ({ ...f, name: e.target.value }))} onKeyDown={onEnter}
                            placeholder={gName ?? ''} title="업체명에 법인 표기(주식회사 · (주))만 붙일 수 있습니다"
                            className="mt-0.5 block border border-slate-400 rounded px-2 py-1 text-sm w-64 bg-white" />
                        </label>
                      )}
                    </>
                  ) : (
                    <label className="text-xs text-slate-700">매출처명
                      <input id="info-name" value={infoForm.name} onChange={e => setInfoForm(f => ({ ...f, name: e.target.value }))} onKeyDown={onEnter}
                        placeholder="매출처명" className="mt-0.5 block border border-slate-400 rounded px-2 py-1 text-sm w-64 bg-white" />
                    </label>
                  )}
                  <label className="text-xs text-slate-700">사업자번호
                    <input value={infoForm.biz} onChange={e => setInfoForm(f => ({ ...f, biz: e.target.value }))}
                      placeholder="선택" className="mt-0.5 block border border-slate-400 rounded px-2 py-1 text-sm w-40 bg-white" />
                  </label>
                  <button disabled={infoForm.busy} onClick={save} className={btnCls('primary', 'sm')}>{infoForm.busy ? '저장 중…' : '저장'}</button>
                  <button onClick={() => setInfoForm(f => ({ ...f, open: false }))} className={btnCls('secondary', 'sm')}>취소</button>
                </div>
                <p className="mt-1.5 text-xs text-slate-600">
                  {split
                    ? <>전체 이름: <b className="text-slate-900">{nextName || '(이름을 입력하세요)'}</b>
                        {nameChanged ? <span className="text-blue-700"> (바뀜)</span> : null}
                        {isBody
                          ? <> · 지점명을 비우면 <b>업체 본체(지점 없음)</b>입니다 — 이름은 업체명 그대로이거나 법인 표기(주식회사 · (주))만 붙일 수 있습니다.</>
                          : <> · 전체 이름은 &lsquo;업체명 + 지점명&rsquo;으로 만들어집니다.</>}
                        {' '}이름을 바꾸면 이 매출처의 주문 · 상담일지에 적힌 업체 · 지점 글자도 함께 바뀝니다.</>
                    : individual ? '개인 고객 매출처 — 주문에는 \'개인\'으로 찍힙니다.'
                    : '업체에 속하지 않은 매출처라 이름 한 칸입니다. 이름을 바꾸면 이 매출처의 주문 · 상담일지에 적힌 글자도 함께 바뀝니다.'}
                </p>
              </div>
            )
          })()}
          <div className="flex gap-1.5 flex-wrap mt-2">
            <a href="#names"
              title="아래 '이름 · 연결'에서 옛 이름 · 주문 표기를 봅니다"
              className={`px-2 py-0.5 rounded-full text-xs border hover:underline ${data.links.alias_count ? 'bg-blue-50 text-blue-700 border-blue-100' : 'bg-orange-50 text-orange-700 border-orange-100'}`}>
              주문 표기 {data.links.alias_count ? `${data.links.alias_count}개` : '없음'}
            </a>
            <a href="#pay-info"
              title="아래 '결제 · 계산서 정보'의 카드 목록으로 이동"
              className={`px-2 py-0.5 rounded-full text-xs border hover:underline ${data.links.card_count ? 'bg-blue-50 text-blue-700 border-blue-100' : 'bg-orange-50 text-orange-700 border-orange-100'}`}>
              카드번호 {data.links.card_count ? `${data.links.card_count}건` : '미연동'}
            </a>
            <Link href={`/opening-balances?tab=vendor&q=${encodeURIComponent(data.vendor.name)}`}
              title="기초잔액 입력 화면으로 이동"
              className={`px-2 py-0.5 rounded-full text-xs border hover:underline ${data.links.has_opening ? 'bg-blue-50 text-blue-700 border-blue-100' : 'bg-orange-50 text-orange-700 border-orange-100'}`}>
              기초잔액 {data.links.has_opening ? '입력됨' : '미입력'}
            </Link>
          </div>
        </div>
        <div className="text-right text-xs text-slate-600">
          {data.vendor.biz_number && <>사업자번호 {data.vendor.biz_number}<br /></>}
          {data.vendor.note && <>최근 메모: &quot;{data.vendor.note.slice(0, 40)}{data.vendor.note.length > 40 ? '…' : ''}&quot;</>}
        </div>
      </div>

      {/* 이름 · 연결 — 옛 이름 · 다른 이름 · 주문 표기 (개편 2단계, 2026-12-17) */}
      <NamesPanel key={namesKey} vendorId={vendorId} flash={flash} onChanged={load}
        onRename={individual ? undefined : () => { setInfoForm({ open: true, name: infoNameOf(data.vendor.name, groupInfo.group?.name ?? null, !!individual), branch: branchOf(data.vendor.name, groupInfo.group?.name ?? null), biz: data.vendor.biz_number ?? '', busy: false }); window.scrollTo({ top: 0, behavior: 'smooth' }) }} />

      {/* 결제 · 계산서 정보 — 고객 카드 목록 · 계산서 이메일 (122) */}
      <CardPanel mode="vendor" vendorId={vendorId} vendorName={data.vendor.name} />

      {/* 담당 패널 */}
      <div className="grid lg:grid-cols-2 gap-3 mt-4">
        {/* 자사 담당직원 */}
        <div className="bg-white border border-slate-300 rounded-xl p-4">
          <div className="flex items-center justify-between">
            <div className="text-sm font-bold text-slate-900">자사 담당직원 <span className="text-slate-500 font-normal">· {data.staff.length}명</span></div>
            {canEdit && <button onClick={() => setStaffForm(f => ({ ...f, open: !f.open }))}
              className="text-xs px-2 py-1 border border-slate-400 rounded hover:bg-slate-50">담당 추가</button>}
          </div>
          {data.staff.map(s => (
            <div key={s.id} className="flex items-center justify-between py-2 border-b border-slate-200 last:border-0">
              <div>
                <span className="font-semibold text-sm">{s.name}</span>
                {s.is_primary && <span className="ml-1.5 px-1.5 py-0.5 bg-blue-100 text-blue-700 rounded-full text-xs font-bold">주담당</span>}
                <div className="text-xs text-slate-500">{s.team ?? '팀 미지정'} · 배정 {s.started_at ?? '-'}</div>
              </div>
              <div className="text-right text-xs text-slate-600">
                담당처 {s.vendor_count}곳
                {canEdit && <div className="mt-0.5 flex gap-1 justify-end">
                  {!s.is_primary && (
                    <button onClick={async () => { await post('/api/vendor-hub/staff', { action: 'set_primary', assignment_id: s.id }); load() }}
                      className="px-1.5 py-0.5 border border-slate-300 rounded text-xs hover:bg-slate-50">주담당으로</button>
                  )}
                  <button onClick={async () => { await post('/api/vendor-hub/staff', { action: 'unassign', assignment_id: s.id }); load() }}
                    className="px-1.5 py-0.5 border border-slate-300 rounded text-xs text-red-500 hover:bg-red-50">해제</button>
                </div>}
              </div>
            </div>
          ))}
          {!data.staff.length && <div className="text-xs text-slate-500 py-3">배정된 담당직원이 없습니다.</div>}
          {data.staff_suggest.length > 0 && (
            <div className="mt-2 px-3 py-2 bg-amber-50 rounded-lg text-xs text-amber-800">
              ERP 주문 담당 추천: {data.staff_suggest.map(s => (
                <button key={s.name}
                  onClick={async () => {
                    const body = s.employee_id
                      ? { action: 'assign', vendor_id: vendorId, employee_id: s.employee_id, is_primary: data.staff.length === 0 }
                      : { action: 'assign_new', vendor_id: vendorId, name: s.name, is_primary: data.staff.length === 0 }
                    const { ok, json } = await post('/api/vendor-hub/staff', body)
                    flash(ok ? `${s.name} 배정 완료` : (json.error ?? '실패')); if (ok) load()
                  }}
                  className="underline font-semibold mr-2">{s.name} (주문 {s.order_count}건)</button>
              ))}
            </div>
          )}
          {staffForm.open && (
            <div className="mt-3 p-3 bg-slate-50 rounded-lg space-y-2">
              <div className="flex gap-2 flex-wrap">
                <select onChange={e => { if (e.target.value) assignStaff(e.target.value) }} defaultValue=""
                  className="border border-slate-400 rounded px-2 py-1 text-xs">
                  <option value="">기존 직원 선택...</option>
                  {employees.map(e => <option key={e.id} value={e.id}>{e.name} ({e.team ?? '-'} · 담당 {e.vendor_count})</option>)}
                </select>
                <span className="text-xs text-slate-500 self-center">또는 신규:</span>
                <input value={staffForm.name} onChange={e => setStaffForm(f => ({ ...f, name: e.target.value }))}
                  placeholder="이름" className="border border-slate-400 rounded px-2 py-1 text-xs w-24" />
                <input value={staffForm.team} onChange={e => setStaffForm(f => ({ ...f, team: e.target.value }))}
                  placeholder="팀 (선택)" className="border border-slate-400 rounded px-2 py-1 text-xs w-24" />
                <label className="text-xs flex items-center gap-1">
                  <input type="checkbox" checked={staffForm.primary} onChange={e => setStaffForm(f => ({ ...f, primary: e.target.checked }))} /> 주담당
                </label>
                <button onClick={() => staffForm.name.trim() && assignStaff()}
                  className={btnCls('primary', 'sm')}>등록·배정</button>
              </div>
            </div>
          )}
        </div>

        {/* 거래처 담당자 */}
        <div className="bg-white border border-slate-300 rounded-xl p-4">
          <div className="flex items-center justify-between">
            <div className="text-sm font-bold text-slate-900">
              거래처 담당자 <span className="text-slate-500 font-normal">
                · 활성 {shownContacts.filter(c => !c.ended_at).length}명 · 이전 {shownContacts.filter(c => c.ended_at).length}명
              </span>
            </div>
            {canEdit && <button onClick={() => setContactForm(f => ({ ...f, open: !f.open }))}
              className="text-xs px-2 py-1 border border-slate-400 rounded hover:bg-slate-50">담당자 추가</button>}
          </div>
          {shownContacts.map(c => (
            <div key={c.assignment_id} className="flex items-start justify-between py-2 border-b border-slate-200 last:border-0">
              {/* 끝난 소속은 흐리게 — [다시 배정] 버튼은 또렷하게 보이도록 글자 쪽에만 건다(2026-12-29) */}
              <div className={c.ended_at ? 'opacity-50' : ''}>
                <Link href={`/sales-hub/contacts/${c.contact_id}`}
                  className="font-semibold text-sm text-blue-700 hover:underline" title="담당자 상세로 이동">
                  {contactLabel(c.name, c.title)}
                </Link>
                {c.is_representative && <span className="ml-1.5 px-1.5 py-0.5 bg-violet-100 text-violet-700 rounded-full text-xs font-bold">대표</span>}
                <div className="text-xs text-slate-500">
                  {[c.role_memo, c.phone, c.tel, c.email].filter(Boolean).join(' · ') || '연락처 미입력'}
                </div>
                {rowEdit?.id === c.assignment_id && (
                  <div className="mt-1.5 p-2 bg-slate-50 border border-slate-300 rounded-lg">
                    <div className="grid grid-cols-2 gap-1.5">
                      {([['title', '직함'], ['role_memo', '역할 메모'], ['phone', '핸드폰'], ['tel', '유선'], ['email', '이메일']] as const).map(([k, l]) => (
                        <label key={k} className={`text-xs text-slate-600 ${k === 'email' ? 'col-span-2' : ''}`}>{l}
                          <input value={rowEdit[k]} onChange={e => setRowEdit(r => r && ({ ...r, [k]: e.target.value }))}
                            placeholder={k === 'title' ? '예: 부장 (님 제외)' : ''}
                            className="mt-0.5 w-full border border-slate-400 rounded px-1.5 py-1 text-xs text-slate-900" />
                        </label>
                      ))}
                    </div>
                    <div className="flex items-center gap-1.5 mt-1.5">
                      <span className="text-xs text-slate-500">이름 수정 · 인물 병합은 담당자 상세에서</span>
                      <button onClick={() => setRowEdit(null)} className={btnCls('secondary', 'sm', 'ml-auto')}>취소</button>
                      <button disabled={rowEdit.busy} onClick={async () => {
                        setRowEdit(r => r && ({ ...r, busy: true }))
                        const { ok, json } = await post('/api/vendor-hub/contacts', {
                          action: 'update_assignment', assignment_id: rowEdit.id,
                          title: rowEdit.title, role_memo: rowEdit.role_memo, phone: rowEdit.phone, tel: rowEdit.tel, email: rowEdit.email,
                        })
                        if (!ok) { flash(json.error ?? '수정 실패'); setRowEdit(r => r && ({ ...r, busy: false })); return }
                        flash('담당자 정보를 수정했습니다.'); setRowEdit(null); load()
                      }} className={btnCls('primary', 'sm')}>저장</button>
                    </div>
                  </div>
                )}
                {/* 다올 담당 (112) — 은행 · 지점 · 고객 단위, 주문 상담자의 원천 */}
                {!c.ended_at && (
                  <div className="text-xs mt-0.5 flex items-center gap-1">
                    <span className="text-slate-500">다올 담당</span>
                    {canEdit ? (
                      <select value={c.staff_employee_id ?? ''}
                        onChange={async e => {
                          if (!e.target.value) return
                          const { ok, json } = await post('/api/vendor-hub/contacts', { action: 'set_staff', assignment_id: c.assignment_id, staff_employee_id: e.target.value })
                          if (!ok) flash(json.error ?? '변경 실패'); else load()
                        }}
                        className={`border rounded px-1 py-0.5 text-xs ${c.staff_employee_id ? 'border-slate-300' : 'border-amber-300 bg-amber-50 text-amber-800'}`}>
                        <option value="">미기입 — 선택</option>
                        {employees.map(e => <option key={e.id} value={e.id}>{e.name}</option>)}
                      </select>
                    ) : (
                      <span className={c.staff_employee_id ? 'text-slate-800' : 'text-amber-700'}>
                        {c.staff_employee_id ? employees.find(e => e.id === c.staff_employee_id)?.name ?? '등록됨' : '미기입'}
                      </span>
                    )}
                  </div>
                )}
              </div>
              <div className="text-right text-xs text-slate-600 whitespace-nowrap">
                <span className={c.ended_at ? 'opacity-60' : ''}>{c.ended_at ? `종료 ${c.ended_at}` : `배정 ${c.started_at ?? '-'}`}</span>
                {/* 끝난 소속 다시 배정 (2026-12-29) — 같은 사람이 지금 소속으로 이미 있으면 버튼을 두지 않는다 */}
                {c.ended_at && canEdit && (
                  <div className="mt-0.5 flex justify-end">
                    <button onClick={async () => {
                      const who = contactLabel(c.name, c.title)
                      const staff = await reAsk.ask({
                        title: '담당자 다시 배정', label: '다올 담당', required: true, confirmLabel: '다시 배정',
                        desc: `${who}의 종료(${c.ended_at})를 취소하고 이 매출처의 담당자로 되살립니다.\n새 줄을 만들지 않고 이 줄을 그대로 되살립니다(시작일 · 직함 · 역할 메모 그대로). 되살린 사실은 매출처 변경 이력에 남습니다.`,
                        choices: employees.map(e => ({ value: e.id, label: e.name })),
                        defaultValue: c.staff_employee_id && employees.some(e => e.id === c.staff_employee_id) ? c.staff_employee_id : '',
                      })
                      if (!staff) return
                      const { ok, json } = await post('/api/vendor-hub/contacts', { action: 'reassign', assignment_id: c.assignment_id, staff_employee_id: staff })
                      if (!ok) { flash(json.error ?? '다시 배정하지 못했습니다.'); return }
                      flash(`${who}을(를) 다시 배정했습니다.`); load()
                    }} className="px-1.5 py-0.5 border border-slate-400 rounded text-xs text-slate-800 hover:bg-slate-50">다시 배정</button>
                  </div>
                )}
                {!c.ended_at && canEdit && (
                  <div className="mt-0.5 flex gap-1 justify-end">
                    <button onClick={() => setRowEdit(rowEdit?.id === c.assignment_id ? null : {
                      id: c.assignment_id, title: c.title ?? '', role_memo: c.role_memo ?? '',
                      phone: c.phone ?? '', tel: c.tel ?? '', email: c.email ?? '', busy: false,
                    })} className="px-1.5 py-0.5 border border-slate-300 rounded text-xs hover:bg-slate-50">수정</button>
                    {!c.is_representative && (
                      <button onClick={async () => { await post('/api/vendor-hub/contacts', { action: 'set_representative', assignment_id: c.assignment_id }); load() }}
                        className="px-1.5 py-0.5 border border-slate-300 rounded text-xs hover:bg-slate-50">대표로</button>
                    )}
                    <button onClick={async () => { await post('/api/vendor-hub/contacts', { action: 'end_assignment', assignment_id: c.assignment_id }); load() }}
                      className="px-1.5 py-0.5 border border-slate-300 rounded text-xs text-red-500 hover:bg-red-50">종료</button>
                  </div>
                )}
              </div>
            </div>
          ))}
          {!data.contacts.length && <div className="text-xs text-slate-500 py-3">등록된 거래처 담당자가 없습니다.</div>}
          {contactForm.open && (
            <div className="mt-3 p-3 bg-slate-50 rounded-lg space-y-2">
              <div className="flex gap-2 flex-wrap">
                <input value={contactForm.name} onChange={e => setContactForm(f => ({ ...f, name: e.target.value }))}
                  placeholder="성함" className="border border-slate-400 rounded px-2 py-1 text-xs w-24" />
                <input value={contactForm.title} onChange={e => setContactForm(f => ({ ...f, title: e.target.value }))}
                  placeholder="직함" className="border border-slate-400 rounded px-2 py-1 text-xs w-20" />
                <input value={contactForm.phone} onChange={e => setContactForm(f => ({ ...f, phone: e.target.value }))}
                  placeholder="휴대폰 (선택)" className="border border-slate-400 rounded px-2 py-1 text-xs w-32" />
                <input value={contactForm.role} onChange={e => setContactForm(f => ({ ...f, role: e.target.value }))}
                  placeholder="역할 메모 (선택)" className="border border-slate-400 rounded px-2 py-1 text-xs w-32" />
                <label className="text-xs flex items-center gap-1">
                  <input type="checkbox" checked={contactForm.rep} onChange={e => setContactForm(f => ({ ...f, rep: e.target.checked }))} /> 대표
                </label>
                <select value={contactForm.staff} onChange={e => setContactForm(f => ({ ...f, staff: e.target.value }))}
                  className="border border-slate-400 rounded px-2 py-1 text-xs bg-white" title="다올 담당(자사 영업) — 필수">
                  <option value="">다올 담당 *</option>
                  {employees.map(e => <option key={e.id} value={e.id}>{e.name}</option>)}
                </select>
                <button onClick={() => contactForm.name.trim() && submitContact()}
                  className={btnCls('primary', 'sm')}>등록·배정</button>
              </div>
              {candidates && (
                <div className="px-3 py-2 bg-white border border-amber-200 rounded-lg text-xs">
                  <div className="font-semibold text-amber-800 mb-1">같은 인물일 수 있는 기존 담당자가 있습니다 — 확인해주세요.</div>
                  {candidates.map(c => (
                    <div key={c.id} className="flex items-center justify-between py-1 border-b border-slate-200 last:border-0">
                      <span>{c.name} {c.phone ?? '(번호 없음)'}
                        {c.history?.length ? <span className="text-slate-500"> — {c.history.map(h => `${h.vendor_name} ${h.title ?? ''}`).join(' → ')}</span> : null}
                      </span>
                      <span className="flex gap-1">
                        <button onClick={() => submitContact(false, c.id, true)}
                          className="px-1.5 py-0.5 border rounded text-xs hover:bg-slate-50">같은 인물 (이동 처리)</button>
                        <button onClick={() => submitContact(false, c.id, false)}
                          className="px-1.5 py-0.5 border rounded text-xs hover:bg-slate-50">같은 인물 (겸직)</button>
                      </span>
                    </div>
                  ))}
                  <button onClick={() => submitContact(true)}
                    className="mt-1.5 px-2 py-0.5 border rounded text-xs hover:bg-slate-50">아니요, 새 인물로 등록</button>
                </div>
              )}
            </div>
          )}
        </div>
      </div>

      {/* KPI 6 — 기간/누적 */}
      <div className="grid grid-cols-2 lg:grid-cols-6 gap-3 mt-4">
        {[
          { tag: '기간', label: '매출', value: eok(data.kpi.net), sub: `주문 ${liveCount}건${canceledCount ? ` · 취소 ${canceledCount}건 별도` : ''}`, cls: '' },
          { tag: '기간', label: '수금액', value: eok(data.kpi.collected), sub: `계산서매칭 ${eok(data.kpi.paid_invoice)} · 카드 ${eok(data.kpi.paid_card)}`, cls: '' },
          { tag: '기간', label: '미수 잔액', value: eok(data.kpi.outstanding), sub: 'ERP 미수금 기준', cls: data.kpi.outstanding > 0 ? 'text-red-600' : '' },
          { tag: '누적', label: '평균 수금일', value: data.kpi.avg_collect_days != null ? `${data.kpi.avg_collect_days}일` : '-', sub: '계산서 발행→입금 (금액 가중)', cls: '' },
          { tag: '누적', label: 'VIP 매출', value: eok(data.kpi.vip_total), sub: "'VIP' 상품 누적 매출", cls: '' },
          { tag: '누적', label: '선결제 잔액', value: eok(data.kpi.prepay_balance), sub: `입금 ${eok(data.kpi.prepay_deposit)} · 사용 ${eok(data.kpi.prepay_deduction)}`, cls: '' },
        ].map((k, i) => (
          <div key={i} className="bg-white border border-slate-300 rounded-xl px-3.5 py-3">
            <div className="text-xs text-slate-600">
              <span className={`px-1.5 py-0.5 rounded-full text-xs font-bold mr-1 ${k.tag === '기간' ? 'bg-blue-100 text-blue-700' : 'bg-violet-100 text-violet-700'}`}>{k.tag}</span>
              {k.label}
            </div>
            <div className={`text-lg font-bold mt-0.5 tabular-nums ${k.cls}`}>{k.value}</div>
            <div className="text-xs text-slate-500 mt-0.5">{k.sub}</div>
          </div>
        ))}
      </div>

      {/* 미수 경과기간 */}
      <div className="bg-white border border-slate-300 rounded-xl p-4 mt-3">
        <div className="flex items-center justify-between">
          <div className="text-sm font-bold text-slate-900">미수 경과기간별 현황 <span className="font-normal text-slate-500 text-xs">(전체 기간, 주문일 기준)</span></div>
          {data.aging.opening > 0 && <div className="text-xs text-slate-600">기초이월 잔여 {eok(data.aging.opening)} 별도</div>}
        </div>
        {agingTotal > 0 ? (
          <>
            <div className="flex h-6 rounded-md overflow-hidden mt-2">
              {[
                { v: data.aging.b30, c: '#9ec5f4', t: '#0d366b' },
                { v: data.aging.b60, c: '#5598e7', t: '#fff' },
                { v: data.aging.b90, c: '#256abf', t: '#fff' },
                { v: data.aging.over90, c: '#104281', t: '#fff' },
              ].map((b, i) => b.v > 0 && (
                <div key={i} style={{ flex: b.v, background: b.c, color: b.t }}
                  className="flex items-center justify-center text-xs font-semibold border-r-2 border-white last:border-0">
                  {['~30일', '31~60일', '61~90일', '90일+'][i]} {eok(b.v)}
                </div>
              ))}
            </div>
          </>
        ) : <div className="text-xs text-slate-500 mt-2">미수 잔액이 없습니다.</div>}
      </div>

      {/* 탭 */}
      <div ref={tabsRef} className="flex gap-0.5 border-b border-slate-300 mt-5 scroll-mt-4">
        {TABS.filter(t => (t !== '소속 부서' || (billing?.children.length ?? 0) > 0)
          && (t !== '하위 조직' || (!!org?.available && (org.child_count > 0 || org.can_edit)))).map(t => {
          const count = t === '주문 내역' ? liveCount
            : t === '소속 부서' ? (billing?.children.length ?? 0)
            : t === '하위 조직' ? (org?.child_count ?? 0)
            : t === '수금 내역' ? data.timeline.filter(e => e.kind !== 'invoice').length
            : t === '계산서' ? data.invoices.length
            : t === 'VIP 내역' ? data.vip_items.length
            : t === '선결제 내역' ? data.prepay_ledger.length + data.prepay_items.length + (data.prepay_personal ?? []).length + (data.prepay_borrowed ?? []).length
            : null
          return (
            <button key={t} onClick={() => setTab(t)}
              className={`px-3.5 py-2 text-sm border-b-2 -mb-px ${tab === t ? 'border-slate-900 text-slate-900 font-bold' : 'border-transparent text-slate-500 hover:text-slate-700'}`}>
              {t}{count != null ? ` ${count}` : ''}
            </button>
          )
        })}
      </div>

      {/* 탭 내용 */}
      <div className="mt-4">
        {tab === '하위 조직' && org && (
          <OrgTab org={org} onEdit={setOrgMode} onChanged={() => { reloadOrg(); load() }} />
        )}
        {(tab === '개요' || tab === '주문 내역') && (
          <div className={tab === '개요' ? 'grid xl:grid-cols-5 gap-3' : ''}>
            {isPersonal && tab === '주문 내역' && (
              <div className="bg-white border border-slate-300 rounded-xl overflow-x-auto mb-3">
                <div className="px-4 pt-3 text-sm font-bold text-slate-900">고객별 소계 {custGroups.length}명</div>
                <div className="px-4 pb-1 text-xs text-slate-500">개인주문은 고객명이 지점명 역할 — 고객을 클릭하면 아래 주문 내역이 그 고객으로 필터됩니다</div>
                <table className="w-full text-sm min-w-[560px]">
                  <thead>
                    <tr className="bg-slate-50 text-slate-600 text-xs border-b border-slate-300">
                      <th className="py-2 px-3 text-left font-medium">고객명</th>
                      <th className="py-2 px-3 text-right font-medium">주문수</th>
                      <th className="py-2 px-3 text-right font-medium">순매출</th>
                      <th className="py-2 px-3 text-right font-medium">미수</th>
                      <th className="py-2 px-3 text-left font-medium">최근 주문일</th>
                    </tr>
                  </thead>
                  <tbody>
                    {custGroups.map(g => (
                      <tr key={g.name || '(없음)'}
                        onClick={() => setCustFilter(custFilter === g.name ? null : g.name)}
                        className={`border-b border-slate-200 cursor-pointer ${custFilter === g.name ? 'bg-slate-100' : 'hover:bg-slate-50'}`}>
                        <td className="py-1.5 px-3 font-medium">{g.name ? honorify(g.name) : '(고객명 없음)'}</td>
                        <td className="py-1.5 px-3 text-right tabular-nums">
                          {g.count}
                          {g.canceled > 0 && <span className="ml-1 text-xs text-slate-500" title="취소된 주문 — 주문수에 넣지 않습니다">취소 {g.canceled}</span>}
                        </td>
                        <td className="py-1.5 px-3 text-right tabular-nums">{won(g.net)}</td>
                        <td className={`py-1.5 px-3 text-right tabular-nums ${g.outstanding > 0 ? 'text-red-600' : 'text-slate-500'}`}>{won(g.outstanding)}</td>
                        <td className="py-1.5 px-3 tabular-nums text-xs">{g.last ?? <span className="text-slate-400">-</span>}</td>
                      </tr>
                    ))}
                    {!custGroups.length && <tr><td colSpan={5} className="text-center py-8 text-slate-500 text-sm">기간 내 주문이 없습니다.</td></tr>}
                  </tbody>
                </table>
              </div>
            )}
            <div className={`bg-white border border-slate-300 rounded-xl overflow-x-auto ${tab === '개요' ? 'xl:col-span-3' : ''}`}>
              <div className="px-4 pt-3 text-sm font-bold text-slate-900 flex items-center gap-2">
                ERP 주문 내역{tab === '개요' ? ' (최근)' : ''}
                {custFilter != null && tab === '주문 내역' && (
                  <button onClick={() => setCustFilter(null)}
                    className="px-2 py-0.5 rounded-full bg-slate-900 text-white text-xs font-medium hover:bg-slate-700">
                    {custFilter ? honorify(custFilter) : '(고객명 없음)'} ×
                  </button>
                )}
                {(billing?.billing || (billing?.children.length ?? 0) > 0) && (
                  <button onClick={() => setLinkOpen(true)}
                    className="ml-auto px-2 py-0.5 border border-blue-200 text-blue-700 bg-blue-50 rounded text-xs font-medium hover:bg-blue-100"
                    title="청구처 법인 계산서와 이 매출처(또는 소속 부서) 주문을 연결합니다">계산서 ↔ 주문 연결</button>
                )}
              </div>
              <div className="px-4 pb-1 text-xs text-slate-500">
                주문번호 → 배송 → 계산서 → 수금 → 미수까지 한 줄
                {canceledCount > 0 && ` · 취소 주문 ${canceledCount}건은 흐리게 줄을 그어 보여 줍니다(주문 수 · 매출에 넣지 않음)`}
              </div>
              <table className="w-full text-sm min-w-[760px]">
                <thead>
                  <tr className="bg-slate-50 text-slate-600 text-xs border-b border-slate-300">
                    <th className="py-2 px-3 text-left font-medium">주문번호</th>
                    <th className="py-2 px-3 text-left font-medium">주문일</th>
                    <th className="py-2 px-3 text-left font-medium">{isPersonal ? '고객명' : '담당자'}</th>
                    <th className="py-2 px-3 text-left font-medium">품목 요약</th>
                    <th className="py-2 px-3 text-right font-medium">순매출</th>
                    <th className="py-2 px-3 text-left font-medium">배송현황</th>
                    <th className="py-2 px-3 text-left font-medium">계산서</th>
                    <th className="py-2 px-3 text-left font-medium">수금</th>
                    <th className="py-2 px-3 text-right font-medium">미수</th>
                  </tr>
                </thead>
                <tbody>
                  {(tab === '개요' ? shownOrders.slice(0, 8) : shownOrders).map(o => {
                    const dv = o.delivery ? ORDER_DELIVERY_STATUS_LABEL[o.delivery] : null
                    const viaBilling = !!billing?.via_order_ids.includes(o.id)
                    const invBadge = o.invoice_linked >= o.net && o.net > 0
                      ? (viaBilling ? { t: '청구처 발행', c: 'bg-blue-100 text-blue-700' } : { t: '연결', c: 'bg-green-100 text-green-700' })
                      : o.invoice_linked > 0 ? { t: '일부', c: 'bg-amber-100 text-amber-700' }
                      : { t: '미발행', c: 'bg-orange-100 text-orange-700' }
                    const payBadge = o.outstanding === 0
                      ? { t: '완료', c: 'bg-green-100 text-green-700' }
                      : o.paid_alloc > 0 || o.outstanding < o.net ? { t: '일부', c: 'bg-amber-100 text-amber-700' }
                      : { t: '미수', c: 'bg-red-100 text-red-700' }
                    // 취소 주문 — 주문내역 화면과 같은 모양(흐리게 + 빨간 줄 + 취소 표시). 계산서 · 수금 · 미수는 비운다(2026-12-31)
                    //  줄(tr) 전체를 흐리게 하면 사유 창까지 흐려지고 아래 줄에 가려진다 — 칸마다 흐리게 하고 취소 표시 칸만 그대로 둔다.
                    if (o.canceled_at) {
                      const dim = 'opacity-60'
                      return (
                        <tr key={o.id} className="border-b border-slate-200 relative">
                          <td className={`py-1.5 px-3 text-xs tabular-nums ${dim}`}>
                            {o.order_no
                              ? <Link href={`/orders/${o.id}`} className="text-blue-600 hover:underline" title="취소된 주문 상세 열기">{o.order_no}</Link>
                              : <span className="text-slate-600">-</span>}
                          </td>
                          <td className={`py-1.5 px-3 tabular-nums text-xs ${dim}`}>{o.order_date}</td>
                          <td className={`py-1.5 px-3 text-xs ${dim}`}>{o.manager_name ? honorify(o.manager_name) : <span className="text-slate-400">-</span>}</td>
                          <td className={`py-1.5 px-3 ${dim}`}>{o.item_summary}</td>
                          <td className={`py-1.5 px-3 text-right tabular-nums text-slate-500 ${dim}`} title="취소 전 금액 — 매출에 들어가지 않습니다">{o.canceled_total ? won(o.canceled_total) : '-'}</td>
                          <td className={`py-1.5 px-3 ${dim}`}><span className="text-slate-400 text-xs">-</span></td>
                          <td className="py-1.5 px-3" colSpan={2}>
                            {/* 줄 전체를 가로지르는 빨간 직선 하나 — 줄(tr)이 기준, 눌러지지 않게 pointer-events-none. 취소 표시 · 재등록 링크는 줄 위에 온다 */}
                            <span aria-hidden className="pointer-events-none absolute left-2 right-2 top-1/2 h-0.5 -translate-y-1/2 bg-red-600 opacity-60" />
                            <span className="inline-flex items-center gap-1.5 whitespace-nowrap">
                              <ReasonBadge floating label="취소" cls="bg-red-50 text-red-600" title="취소 사유"
                                reason={o.cancel_reason} by={o.canceled_by_name} at={o.canceled_at} />
                              {o.reissued_to && (
                                <Link href={`/orders/${o.reissued_to.id}`} title="수정 후 다시 등록한 새 주문 열기"
                                  className="relative px-1 rounded bg-white text-xs text-blue-700 hover:underline tabular-nums">
                                  재등록 {o.reissued_to.order_no ?? '새 주문'}
                                </Link>
                              )}
                            </span>
                          </td>
                          <td className={`py-1.5 px-3 text-right text-slate-400 text-xs ${dim}`}>-</td>
                        </tr>
                      )
                    }
                    return (
                      <tr key={o.id} className="border-b border-slate-200">
                        <td className="py-1.5 px-3 text-xs tabular-nums">
                          {o.order_no
                            ? <Link href={`/orders/${o.id}`} className="text-blue-600 hover:underline" title="주문 상세 열기">{o.order_no}</Link>
                            : <span className="text-slate-600">-</span>}
                        </td>
                        <td className="py-1.5 px-3 tabular-nums text-xs">{o.order_date}</td>
                        <td className="py-1.5 px-3 text-xs">{o.manager_name ? honorify(o.manager_name) : <span className="text-slate-400">-</span>}</td>
                        <td className="py-1.5 px-3">{o.item_summary}</td>
                        <td className="py-1.5 px-3 text-right tabular-nums">{won(o.net)}</td>
                        <td className="py-1.5 px-3">
                          {dv ? <span className={`px-1.5 py-0.5 rounded text-xs font-medium ${dv.cls}`}>{dv.text}</span> : <span className="text-slate-400 text-xs">-</span>}
                        </td>
                        <td className="py-1.5 px-3"><span className={`px-1.5 py-0.5 rounded text-xs font-medium ${invBadge.c}`}>{invBadge.t}</span></td>
                        <td className="py-1.5 px-3"><span className={`px-1.5 py-0.5 rounded text-xs font-medium ${payBadge.c}`}>{payBadge.t}</span></td>
                        <td className={`py-1.5 px-3 text-right tabular-nums ${o.outstanding > 0 ? 'text-red-600' : 'text-slate-500'}`}>{won(o.outstanding)}</td>
                      </tr>
                    )
                  })}
                  {!shownOrders.length && <tr><td colSpan={9} className="text-center py-10 text-slate-500 text-sm">기간 내 주문이 없습니다.</td></tr>}
                </tbody>
              </table>
            </div>
            {tab === '개요' && (
              <div className="bg-white border border-slate-300 rounded-xl xl:col-span-2">
                <div className="px-4 pt-3 text-sm font-bold text-slate-900">수금 타임라인</div>
                <div className="px-4 pb-1 text-xs text-slate-500">계산서·통장·카드 통합 (최근)</div>
                <ul className="px-4 pb-3">
                  {data.timeline.slice(0, 12).map((e, i) => {
                    const href = tlHref(e)
                    return (
                      <li key={i} className={`flex items-baseline gap-2 py-1.5 border-b border-slate-200 last:border-0 text-sm ${e.kind === 'alloc' ? 'opacity-60' : ''}`}>
                        <span className={`px-1.5 py-0.5 rounded text-xs font-bold w-12 text-center ${TL_META[e.kind].cls}`}>{TL_META[e.kind].label}</span>
                        <span className="text-xs text-slate-500 tabular-nums w-20">{e.date}</span>
                        {href
                          ? <Link href={href} className="flex-1 truncate text-blue-700 hover:underline" title="원본 화면에서 열기">{e.label}</Link>
                          : <span className="flex-1 truncate">{e.label}</span>}
                        <span className="font-semibold tabular-nums">{won(e.amount)}</span>
                      </li>
                    )
                  })}
                  {!data.timeline.length && <li className="text-xs text-slate-500 py-4">수금·발행 이력이 없습니다.</li>}
                </ul>
              </div>
            )}
          </div>
        )}

        {tab === '개요' && docSales.length > 0 && (() => {
          const ysum = (m: Record<string, number>, y: string) =>
            Object.entries(m).reduce((s, [k, v]) => s + (k.startsWith(y) ? v : 0), 0)
          const ssum = (s: Record<string, number>) => Object.values(s).reduce((a, b) => a + b, 0)
          const tot = docSales.reduce((s, r) => s + r.total_sales, 0)
          const t25 = docSales.reduce((s, r) => s + ysum(r.monthly, '2025'), 0)
          const t26 = docSales.reduce((s, r) => s + ysum(r.monthly, '2026'), 0)
          const tSeason = docSales.reduce((s, r) => s + ssum(r.season), 0)
          return (
            <div className="bg-white border border-slate-300 rounded-xl overflow-x-auto mt-3">
              <div className="px-4 pt-3 text-sm font-bold text-slate-900 flex items-baseline gap-2 flex-wrap">
                과거 매출 <span className="text-xs font-normal text-slate-500">{docSales[0].source} 기준 스냅샷 — 참고 지표 (주문 원본 삭제로 드릴다운 불가) · 합계 = 상시 + 명절(25설·25추석·26설·26추석)</span>
              </div>
              <div className="px-4 py-1.5 flex gap-4 text-xs text-slate-700 flex-wrap">
                <span>합계 <b className="tabular-nums">{won(tot)}</b></span>
                <span>상시 2025 <b className="tabular-nums">{won(t25)}</b></span>
                <span>상시 2026 <b className="tabular-nums">{won(t26)}</b></span>
                <span>명절 4회 <b className="tabular-nums">{won(tSeason)}</b></span>
              </div>
              <table className="w-full text-sm min-w-[720px]">
                <thead>
                  <tr className="bg-slate-50 text-slate-600 text-xs border-b border-slate-300">
                    <th className="py-2 px-3 text-left font-medium">담당자 (문서 표기)</th>
                    <th className="py-2 px-3 text-left font-medium">다올 담당</th>
                    <th className="py-2 px-3 text-right font-medium">상시 2025</th>
                    <th className="py-2 px-3 text-right font-medium">상시 2026</th>
                    <th className="py-2 px-3 text-right font-medium">명절</th>
                    <th className="py-2 px-3 text-right font-medium">합계</th>
                    <th className="py-2 px-3 text-left font-medium">거래 기간</th>
                    <th className="py-2 px-3 text-left font-medium">유형</th>
                  </tr>
                </thead>
                <tbody>
                  {docSales.slice(0, 30).map((r, i) => (
                    <tr key={i} className="border-b border-slate-200">
                      <td className="py-1.5 px-3">{r.manager_name ?? '-'}</td>
                      <td className="py-1.5 px-3 text-xs text-slate-600">{r.daol_staff ?? '-'}</td>
                      <td className="py-1.5 px-3 text-right tabular-nums">{won(ysum(r.monthly, '2025'))}</td>
                      <td className="py-1.5 px-3 text-right tabular-nums">{won(ysum(r.monthly, '2026'))}</td>
                      <td className="py-1.5 px-3 text-right tabular-nums">{won(ssum(r.season))}</td>
                      <td className="py-1.5 px-3 text-right tabular-nums font-semibold">{won(r.total_sales)}</td>
                      <td className="py-1.5 px-3 text-xs text-slate-600 tabular-nums whitespace-nowrap">
                        {(r.first_order_date ?? '?')} ~ {(r.last_order_date ?? '?')}
                      </td>
                      <td className="py-1.5 px-3 text-xs text-slate-600">{r.order_type ?? '-'}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
              {docSales.length > 30 && <div className="px-4 py-2 text-xs text-slate-500">상위 30명 표시 (전체 {docSales.length}명)</div>}
            </div>
          )
        })()}

        {tab === '수금 내역' && (
          <div className="bg-white border border-slate-300 rounded-xl">
            <div className="px-4 pt-3 text-xs text-slate-500">
              [배분]은 통장·카드로 들어온 돈을 어느 주문의 수금으로 연결했는지 기록한 항목입니다 —
              같은 돈이 [통장]/[카드] 줄에 이미 표시되므로 금액을 이중으로 세지 않습니다. 괄호 안은 매칭 방식 메모입니다.
            </div>
            <ul className="px-4 py-2">
              {data.timeline.map((e, i) => {
                const href = tlHref(e)
                return (
                  <li key={i} className="flex items-baseline gap-2 py-1.5 border-b border-slate-200 last:border-0 text-sm">
                    <span className={`px-1.5 py-0.5 rounded text-xs font-bold w-12 text-center ${TL_META[e.kind].cls}`}>{TL_META[e.kind].label}</span>
                    <span className="text-xs text-slate-500 tabular-nums w-20">{e.date}</span>
                    {href
                      ? <Link href={href} className="flex-1 truncate text-blue-700 hover:underline" title="원본 화면에서 열기">{e.label}</Link>
                      : <span className="flex-1 truncate">{e.label}</span>}
                    <span className="font-semibold tabular-nums">{won(e.amount)}</span>
                  </li>
                )
              })}
              {!data.timeline.length && <li className="text-xs text-slate-500 py-6">이력이 없습니다.</li>}
            </ul>
          </div>
        )}

        {tab === '계산서' && (() => {
          const isRoot = (billing?.children.length ?? 0) > 0
          const links = billing?.invoice_links ?? {}
          const unlinked = isRoot ? data.invoices.filter(inv => !links[inv.id]?.length).length : 0
          return (
          <div className="space-y-3">
          {billing?.billing && (
            <div className="bg-white border border-blue-200 rounded-xl overflow-x-auto">
              <div className="px-4 pt-3 text-sm font-bold text-slate-900">청구처 발행 계산서 <span className="font-normal text-xs text-slate-500">{billing.billing.name}로 발행되어 이 매출처 주문에 연결된 것</span></div>
              <table className="w-full text-sm mt-1">
                <thead>
                  <tr className="bg-slate-50 text-slate-600 text-xs border-b border-slate-300">
                    <th className="py-2 px-3 text-left font-medium">발행일</th>
                    <th className="py-2 px-3 text-left font-medium">품목</th>
                    <th className="py-2 px-3 text-right font-medium">합계</th>
                    <th className="py-2 px-3 text-left font-medium">연결 주문</th>
                    <th className="py-2 px-3 text-right font-medium">연결 금액</th>
                    <th className="py-2 px-3 text-left font-medium">수금 상태</th>
                  </tr>
                </thead>
                <tbody>
                  {billing.via_invoices.map((v, i) => (
                    <tr key={`${v.id}-${i}`} className="border-b border-slate-200">
                      <td className="py-1.5 px-3 tabular-nums">{v.issue_date}</td>
                      <td className="py-1.5 px-3">{v.item_name ?? '-'}</td>
                      <td className="py-1.5 px-3 text-right tabular-nums">{won(v.total_amount)}</td>
                      <td className="py-1.5 px-3 text-xs tabular-nums">{v.order_no ?? '-'}</td>
                      <td className="py-1.5 px-3 text-right tabular-nums">{won(v.amount)}</td>
                      <td className="py-1.5 px-3">
                        <span className={`px-1.5 py-0.5 rounded text-xs font-medium ${v.payment_status === 'matched' ? 'bg-green-100 text-green-700' : 'bg-amber-100 text-amber-700'}`}>
                          {v.payment_status === 'matched' ? '수금 매칭됨' : '미매칭'}
                        </span>
                      </td>
                    </tr>
                  ))}
                  {!billing.via_invoices.length && <tr><td colSpan={6} className="text-center py-6 text-slate-500 text-sm">아직 연결된 청구처 계산서가 없습니다 — 주문 내역의 &apos;계산서 ↔ 주문 연결&apos;에서 찾으세요.</td></tr>}
                </tbody>
              </table>
            </div>
          )}
          <div className="bg-white border border-slate-300 rounded-xl overflow-x-auto">
            {isRoot && (
              <div className="px-4 pt-3 flex items-center gap-2 flex-wrap">
                <span className="text-sm font-bold text-slate-900">발행 계산서 — 어느 부서 건인가</span>
                {unlinked > 0 && <span className="px-1.5 py-0.5 rounded text-xs font-semibold bg-amber-100 text-amber-700">연결 안 됨 {unlinked}</span>}
                <button onClick={() => setLinkOpen(true)} className="ml-auto px-2 py-0.5 border border-blue-200 text-blue-700 bg-blue-50 rounded text-xs font-medium hover:bg-blue-100">주문 찾기</button>
              </div>
            )}
            <table className="w-full text-sm">
              <thead>
                <tr className="bg-slate-50 text-slate-600 text-xs border-b border-slate-300">
                  <th className="py-2 px-3 text-left font-medium">발행일</th>
                  <th className="py-2 px-3 text-left font-medium">품목</th>
                  <th className="py-2 px-3 text-right font-medium">공급대가</th>
                  {isRoot && <th className="py-2 px-3 text-left font-medium">연결 부서 · 주문</th>}
                  <th className="py-2 px-3 text-left font-medium">수금 상태</th>
                </tr>
              </thead>
              <tbody>
                {data.invoices.map(inv => {
                  const ls = links[inv.id] ?? []
                  return (
                  <tr key={inv.id} className={`border-b border-slate-200 ${isRoot && !ls.length ? 'bg-amber-50/50' : ''}`}>
                    <td className="py-1.5 px-3 tabular-nums">
                      <Link href={`/tax-invoices?dir=sales&tax=${inv.tax_type ?? 'taxable'}&invoiceId=${inv.id}`}
                        className="text-blue-600 hover:underline" title="계산서 화면에서 열기">{inv.issue_date}</Link>
                    </td>
                    <td className="py-1.5 px-3 text-slate-800">{inv.item_name ?? '-'}</td>
                    <td className="py-1.5 px-3 text-right tabular-nums">{won(inv.total_amount)}</td>
                    {isRoot && (
                      <td className="py-1.5 px-3 text-xs">
                        {ls.length ? ls.map((l, i) => (
                          <div key={i}>
                            <Link href={`/sales-hub/${l.vendor_id}`} className="text-blue-700 hover:underline">{l.vendor_name}</Link>
                            <span className="text-slate-500"> · {l.order_no ?? '-'}{ls.length > 1 ? ` · ${won(l.amount)}` : ''}</span>
                          </div>
                        )) : <span className="px-1.5 py-0.5 rounded text-xs font-semibold bg-amber-100 text-amber-700">연결 안 됨</span>}
                      </td>
                    )}
                    <td className="py-1.5 px-3">
                      <span className={`px-1.5 py-0.5 rounded text-xs font-medium ${inv.payment_status === 'matched' ? 'bg-green-100 text-green-700' : 'bg-amber-100 text-amber-700'}`}>
                        {inv.payment_status === 'matched' ? '수금 매칭됨' : '미매칭'}
                      </span>
                    </td>
                  </tr>
                  )
                })}
                {!data.invoices.length && <tr><td colSpan={isRoot ? 5 : 4} className="text-center py-10 text-slate-500 text-sm">{billing?.billing ? '이 매출처 이름으로 직접 발행된 계산서는 없습니다(청구처 발행분은 위 표).' : '발행된 매출 계산서가 없습니다.'}</td></tr>}
              </tbody>
            </table>
          </div>
          </div>
          )
        })()}

        {tab === '소속 부서' && billing && (
          <div className="bg-white border border-slate-300 rounded-xl overflow-x-auto">
            <div className="px-4 pt-3 flex items-center justify-between gap-2">
              <span className="text-sm font-bold text-slate-900">소속 부서 {billing.children.length}곳</span>
              {canEdit && <button onClick={() => setMemberOpen(true)} className={btnCls('secondary', 'sm')}>소속 부서 추가</button>}
            </div>
            <div className="px-4 pb-1 text-xs text-slate-500">이 법인을 청구처로 지정한 매출처 — 기간 기준 주문 · 계산서 연결 · 미발행 · 미수. 부서를 누르면 그 부서 상세로.</div>
            <table className="w-full text-sm min-w-[720px]">
              <thead>
                <tr className="bg-slate-50 text-slate-600 text-xs border-b border-slate-300">
                  <th className="py-2 px-3 text-left font-medium">부서</th>
                  <th className="py-2 px-3 text-left font-medium">다올 담당</th>
                  <th className="py-2 px-3 text-right font-medium">주문(순매출)</th>
                  <th className="py-2 px-3 text-right font-medium">계산서 연결</th>
                  <th className="py-2 px-3 text-right font-medium">미발행</th>
                  <th className="py-2 px-3 text-right font-medium">미수</th>
                </tr>
              </thead>
              <tbody>
                {billing.children.map(c => (
                  <tr key={c.vendor_id} className="border-b border-slate-200">
                    <td className="py-1.5 px-3"><Link href={`/sales-hub/${c.vendor_id}?from=${from}&to=${to}`} className="text-blue-700 hover:underline">{c.vendor_name}</Link></td>
                    <td className="py-1.5 px-3 text-xs text-slate-700">{c.staff ?? '-'}</td>
                    <td className="py-1.5 px-3 text-right tabular-nums">{won(c.net)}</td>
                    <td className="py-1.5 px-3 text-right tabular-nums">{won(c.linked)}</td>
                    <td className={`py-1.5 px-3 text-right tabular-nums ${c.unissued > 0 ? 'text-orange-600' : 'text-slate-500'}`}>{won(c.unissued)}</td>
                    <td className={`py-1.5 px-3 text-right tabular-nums ${c.outstanding > 0 ? 'text-red-600' : 'text-slate-500'}`}>{won(c.outstanding)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}

        {(tab === 'VIP 내역' || tab === '선결제 내역') && (
          <div className="space-y-3">
            {tab === '선결제 내역' && (
              <div className="bg-white border border-slate-300 rounded-xl p-4">
                <div className="flex items-center justify-between gap-2 flex-wrap mb-1">
                  <div className="text-sm font-bold text-slate-900">선결제 원장 <span className="font-normal text-slate-500 text-xs">입금 {eok(data.kpi.prepay_deposit)} · 사용 {eok(data.kpi.prepay_deduction)} · 잔액 {eok(data.kpi.prepay_balance)}</span></div>
                  {legacy.canEdit && <button onClick={legacy.openForm} className={btnCls('secondary', 'sm')} title="신규 ERP에 없는 11월 이전 주문의 미수를 선결제 잔액에서 차감합니다">기존 ERP 미수 차감</button>}
                </div>
                {legacy.node}
                {/* 입금액 · 사용액 · 잔액 칸 (2026-12-01 사용자 요청) — 오래된 것이 위, 줄마다 그 시점 잔액. 같은 날은 입금을 먼저 */}
                {data.prepay_ledger.length ? (() => {
                  const asc = data.prepay_ledger.map((e, i) => ({ e, i }))
                    .sort((x, y) => x.e.entry_date.localeCompare(y.e.entry_date) || (x.e.entry_type === y.e.entry_type ? y.i - x.i : x.e.entry_type === 'deposit' ? -1 : 1))
                  let bal = 0
                  const rows = asc.map(({ e }) => { bal += e.entry_type === 'deposit' ? e.amount : -e.amount; return { e, bal } })
                  return (
                    <div className="overflow-x-auto">
                      <table className="w-full text-sm min-w-[40rem]">
                        <thead>
                          <tr className="text-left">
                            <th className="py-1.5 pr-3 whitespace-nowrap">일자</th>
                            <th className="py-1.5 pr-3 whitespace-nowrap">구분</th>
                            <th className="py-1.5 pr-3">내용</th>
                            <th className="py-1.5 pr-3 text-right whitespace-nowrap">입금액</th>
                            <th className="py-1.5 pr-3 text-right whitespace-nowrap">사용액</th>
                            <th className="py-1.5 text-right whitespace-nowrap">잔액</th>
                          </tr>
                        </thead>
                        <tbody>
                          {rows.map(({ e, bal }, i) => (
                            <tr key={i} className="border-b border-slate-200 align-middle">
                              <td className="py-1.5 pr-3 text-xs text-slate-600 tabular-nums whitespace-nowrap">{e.entry_date}</td>
                              <td className="py-1.5 pr-3">
                                <span className={`px-1.5 py-0.5 rounded text-xs font-bold whitespace-nowrap ${e.entry_type === 'deposit' ? 'bg-blue-100 text-blue-700' : e.legacy ? 'bg-amber-100 text-amber-800' : e.cross ? 'bg-rose-100 text-rose-800' : 'bg-orange-100 text-orange-700'}`}>{e.entry_type === 'deposit' ? '입금' : e.legacy ? '기존 ERP 미수 차감' : e.cross ? '다른 부서 사용' : '사용'}</span>
                              </td>
                              <td className="py-1.5 pr-3 text-xs text-slate-700">
                                {e.legacy ? (e.memo ?? '').replace('[기존 ERP 미수 차감] ', '') : e.cross ? (e.memo ?? '').replace('[다른 부서 사용] ', '') : e.memo ?? ''}
                                {e.cross && <div className="text-xs text-slate-500">{[e.created_by_name, e.created_at ? new Date(new Date(e.created_at).getTime() + 9 * 3600000).toISOString().slice(5, 16).replace('T', ' ') : ''].filter(Boolean).join(' ')} · 해제는 그 주문의 결제 내역에서</div>}
                                {e.legacy && (
                                  <div className="text-xs text-slate-500">
                                    {[e.created_by_name, e.created_at ? `${new Date(new Date(e.created_at).getTime() + 9 * 3600000).toISOString().slice(5, 16).replace('T', ' ')}` : ''].filter(Boolean).join(' ')}
                                    {legacy.canEdit && <button onClick={() => legacy.remove(e)} className="ml-2 text-red-700 underline">삭제</button>}
                                  </div>
                                )}
                              </td>
                              <td className="py-1.5 pr-3 text-right tabular-nums whitespace-nowrap text-blue-700">{e.entry_type === 'deposit' ? won(e.amount) : ''}</td>
                              <td className="py-1.5 pr-3 text-right tabular-nums whitespace-nowrap text-orange-700">{e.entry_type === 'deduction' ? won(e.amount) : ''}</td>
                              <td className={`py-1.5 text-right tabular-nums whitespace-nowrap font-semibold ${bal < 0 ? 'text-red-700' : 'text-slate-900'}`}>{won(bal)}</td>
                            </tr>
                          ))}
                        </tbody>
                        <tfoot>
                          <tr className="bg-slate-100 font-bold border-t-2 border-slate-400">
                            <td className="py-1.5 pr-3" colSpan={3}>합계 {rows.length}건</td>
                            <td className="py-1.5 pr-3 text-right tabular-nums text-blue-700">{won(data.kpi.prepay_deposit)}</td>
                            <td className="py-1.5 pr-3 text-right tabular-nums text-orange-700">{won(data.kpi.prepay_deduction)}</td>
                            <td className="py-1.5 text-right tabular-nums">{won(data.kpi.prepay_balance)}</td>
                          </tr>
                        </tfoot>
                      </table>
                    </div>
                  )
                })() : <div className="text-xs text-slate-500 py-3">선결제 입출 원장이 없습니다.</div>}
              </div>
            )}
            {/* 고객 개인 선결제(1320) — 이 지점 고객이 개인으로 낸 선결제. 지점 잔액에는 들어가지 않는다. 원장은 고객 상세에서 */}
            {/* 다른 부서 선결제 잔액으로 결제한 내역(1317) — 돈을 낸 부서 원장의 '다른 부서 사용' 줄을 쓴 쪽에서도 보여 준다. 이 매출처 잔액에는 들어가지 않는다 */}
            {tab === '선결제 내역' && (data.prepay_borrowed ?? []).length > 0 && (
              <div className="bg-white border border-slate-300 rounded-xl p-4 overflow-x-auto">
                <div className="text-sm font-bold text-slate-900 mb-1">다른 부서 선결제로 결제한 내역 <span className="font-normal text-slate-500 text-xs">같은 업체의 다른 부서가 낸 선결제 잔액을 이 매출처 주문에 쓴 것 — 원장 줄은 돈을 낸 부서에 남고, 이 매출처의 잔액에는 들어가지 않습니다</span></div>
                <table className="w-full text-sm min-w-[40rem] mt-2">
                  <thead>
                    <tr className="text-left">
                      <th className="py-1.5 pr-3 whitespace-nowrap">일자</th>
                      <th className="py-1.5 pr-3">잔액을 낸 부서</th>
                      <th className="py-1.5 pr-3 whitespace-nowrap">주문</th>
                      <th className="py-1.5 pr-3">협의 내용</th>
                      <th className="py-1.5 text-right whitespace-nowrap">사용액</th>
                    </tr>
                  </thead>
                  <tbody>
                    {(data.prepay_borrowed ?? []).map(b => (
                      <tr key={b.id} className="border-b border-slate-200">
                        <td className="py-1.5 pr-3 text-xs text-slate-600 tabular-nums whitespace-nowrap">{b.entry_date}</td>
                        <td className="py-1.5 pr-3">{b.from_vendor_id ? <Link href={`/sales-hub/${b.from_vendor_id}`} className="text-blue-700 hover:underline">{b.from_vendor_name ?? '-'}</Link> : '-'}</td>
                        <td className="py-1.5 pr-3 whitespace-nowrap font-mono text-xs">{b.order_id ? <Link href={`/orders/${b.order_id}`} className="text-blue-700 hover:underline">{b.order_no ?? '주문'}</Link> : (b.order_no ?? '-')}</td>
                        <td className="py-1.5 pr-3 text-xs text-slate-700">{b.agree_note ?? '-'}{b.created_by_name && <span className="text-slate-500"> · {b.created_by_name}</span>}</td>
                        <td className="py-1.5 text-right tabular-nums whitespace-nowrap text-orange-700">{won(b.amount)}</td>
                      </tr>
                    ))}
                  </tbody>
                  <tfoot>
                    <tr className="bg-slate-100 font-bold border-t-2 border-slate-400">
                      <td className="py-1.5 pr-3" colSpan={4}>합계</td>
                      <td className="py-1.5 text-right tabular-nums text-orange-700">{won((data.prepay_borrowed ?? []).reduce((s, b) => s + b.amount, 0))}</td>
                    </tr>
                  </tfoot>
                </table>
              </div>
            )}
            {tab === '선결제 내역' && (data.prepay_personal ?? []).length > 0 && (
              <div className="bg-white border border-slate-300 rounded-xl p-4 overflow-x-auto">
                <div className="text-sm font-bold text-slate-900 mb-1">고객 개인 선결제 <span className="font-normal text-slate-500 text-xs">이 지점에서 받았거나 이 지점 주문에 쓴 개인 선결제 — 지점 잔액에 들어가지 않습니다. 잔액은 그 고객의 전체 개인 잔액</span></div>
                <table className="w-full text-sm min-w-[36rem] mt-2">
                  <thead>
                    <tr className="text-left">
                      <th className="py-1.5 pr-3">고객</th>
                      <th className="py-1.5 pr-3">소속</th>
                      <th className="py-1.5 pr-3 text-right whitespace-nowrap">입금</th>
                      <th className="py-1.5 pr-3 text-right whitespace-nowrap">사용</th>
                      <th className="py-1.5 pr-3 text-right whitespace-nowrap">잔액</th>
                      <th className="py-1.5 whitespace-nowrap">최근</th>
                    </tr>
                  </thead>
                  <tbody>
                    {(data.prepay_personal ?? []).map(c => (
                      <tr key={c.contact_id} className="border-b border-slate-200">
                        <td className="py-1.5 pr-3"><Link href={`/sales-hub/contacts/${c.contact_id}`} className="text-blue-700 hover:underline">{contactLabel(c.name, c.title)}</Link></td>
                        <td className="py-1.5 pr-3 text-xs text-slate-700">{c.here ? '이 지점' : c.home ? <>{c.home} <span className="text-slate-500">(이 지점에서 이동)</span></> : '소속 없음'}</td>
                        <td className="py-1.5 pr-3 text-right tabular-nums whitespace-nowrap text-blue-700">{won(c.deposit)}</td>
                        <td className="py-1.5 pr-3 text-right tabular-nums whitespace-nowrap text-orange-700">{won(c.deduction)}</td>
                        <td className="py-1.5 pr-3 text-right tabular-nums whitespace-nowrap font-semibold text-slate-900">{won(c.balance)}</td>
                        <td className="py-1.5 text-xs text-slate-600 tabular-nums whitespace-nowrap">{c.last ?? '-'}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
            <div className="bg-white border border-slate-300 rounded-xl overflow-x-auto">
              <div className="px-4 pt-3 pb-1 text-sm font-bold text-slate-900">{tab === 'VIP 내역' ? "'VIP' 상품 주문 품목" : '선결제 처리 품목'}</div>
              <table className="w-full text-sm min-w-[560px]">
                <thead>
                  <tr className="bg-slate-50 text-slate-600 text-xs border-b border-slate-300">
                    <th className="py-2 px-3 text-left font-medium">주문번호</th>
                    <th className="py-2 px-3 text-left font-medium">주문일</th>
                    <th className="py-2 px-3 text-left font-medium">품목</th>
                    <th className="py-2 px-3 text-right font-medium">수량</th>
                    <th className="py-2 px-3 text-right font-medium">금액</th>
                  </tr>
                </thead>
                <tbody>
                  {(tab === 'VIP 내역' ? data.vip_items : data.prepay_items).map((it, i) => (
                    <tr key={i} className={`border-b border-slate-200 ${it.is_canceled ? 'opacity-40 line-through' : ''}`}>
                      <td className="py-1.5 px-3 text-xs text-slate-600 tabular-nums">{it.order_no ?? '-'}</td>
                      <td className="py-1.5 px-3 tabular-nums text-xs">{it.order_date ?? '-'}</td>
                      <td className="py-1.5 px-3">{it.item_name ?? '-'}</td>
                      <td className="py-1.5 px-3 text-right tabular-nums">{it.quantity}</td>
                      <td className="py-1.5 px-3 text-right tabular-nums">{won(it.line_total)}</td>
                    </tr>
                  ))}
                  {!(tab === 'VIP 내역' ? data.vip_items : data.prepay_items).length && (
                    <tr><td colSpan={5} className="text-center py-10 text-slate-500 text-sm">해당 품목이 없습니다.</td></tr>
                  )}
                </tbody>
              </table>
            </div>
          </div>
        )}

        {tab === '활동 메모' && (
          <div className="bg-white border border-slate-300 rounded-xl p-4 max-w-2xl">
            <div className="text-sm font-bold text-slate-900 mb-2">활동 메모</div>
            <textarea value={note} onChange={e => setNote(e.target.value)} rows={6}
              placeholder="수금 협의, 방문 기록 등 이 거래처 관련 메모" readOnly={!canEdit}
              className={fieldBox({ area: true })} />
            {canEdit && <div className="flex justify-end mt-2">
              <button onClick={saveNote} className={btnCls('primary', 'md')}>저장</button>
            </div>}
          </div>
        )}
      </div>
      {orgMode && org && (
        <OrgDialog mode={orgMode} org={org} vendorId={vendorId} vendorName={data.vendor.name}
          onClose={() => setOrgMode(null)}
          onDone={(newId) => {
            setOrgMode(null); reloadOrg(); load()
            if (newId) flash('하위 조직을 등록했습니다 — 하위 조직 탭에서 확인하세요.')
            else flash('저장했습니다.')
          }} />
      )}
      {reAsk.node}
      {memberOpen && (
        <BillingMemberDialog entity={{ id: vendorId, name: data.vendor.name, biz_number: data.vendor.biz_number }}
          onClose={() => setMemberOpen(false)} onChanged={() => load()} />
      )}
      {mergeOpen && <MergeDialog vendorId={vendorId} vendorName={data.vendor.name} onClose={() => setMergeOpen(false)} />}
      {groupDlg && (
        <GroupChangeDialog vendorId={vendorId} initialTo={groupDlg.to ?? null} initialName={groupDlg.name ?? null}
          onClose={() => setGroupDlg(null)}
          onDone={r => {
            setGroupDlg(null)
            flash(`소속 업체를 ${r.group.name}(으)로 바꿨습니다${relabelText(r.relabel) || (r.relabel?.skipped && r.live_orders.length ? ` — 진행 중인 주문 ${r.live_orders.join(', ')}의 표기는 그대로입니다(${r.relabel.skipped})` : '')}${r.children_moved?.length ? ` · 하위 조직 ${r.children_moved.length}곳도 함께 옮겼습니다` : ''}${r.children_failed?.length ? ` · 옮기지 못한 하위 조직: ${r.children_failed.join(' / ')}` : ''}${r.logged ? '' : ' (변경 이력은 123 마이그레이션 적용 뒤부터 남습니다)'}`)
            setNamesKey(k => k + 1); load(); reloadOrg()
          }} />
      )}
      {mergeHist.open && <MergeHistoryDialog vendorId={vendorId} vendorName={data.vendor.name}
        onClose={() => setMergeHist(h => ({ ...h, open: false }))} onChanged={() => { load(); loadMergeCount() }} />}
      {linkOpen && (
        <InvoiceLinkModal vendorId={vendorId} vendorName={data.vendor.name} from={from}
          onClose={() => setLinkOpen(false)}
          onApplied={() => { setLinkOpen(false); flash('계산서 ↔ 주문 연결을 저장했습니다.'); load() }} />
      )}
    </div>
  )
}
