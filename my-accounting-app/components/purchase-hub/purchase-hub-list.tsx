'use client'

import { useCallback, useEffect, useMemo, useState } from 'react'
import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { getPeriodRange } from '@/lib/period-presets'
import PeriodPresets from '@/components/ui/PeriodPresets'
import type { PurchaseHubPerms } from '@/components/purchase-hub/perms'

import { btnCls, fieldBox, kpiCls, kpiLabelCls, labelCls } from '@/components/ui/kit'
// 매입처 관리 — 목록(A) 공용 컴포넌트
// 회계·경영 모드(/purchase-hub)와 주문 관리 모드(/orders/purchase-hub) 양쪽에서 쓴다.
//   basePath  상세 화면 링크의 기준 경로 (영역마다 다르다)
//   perms     다른 영역 화면으로 나가는 링크의 노출 여부. 권한 없는 화면으로 보내면
//             AreaShell이 되돌려보내므로, 그룹 조회 권한이 있을 때만 링크를 건다.
//             판정은 lib/permissions.ts can() — 레거시 role로 판정하지 않는다.

interface Row {
  vendor_id: string
  vendor_name: string
  biz_number: string | null
  email: string | null
  purchase_kind: 'partner' | 'retail' | 'expense'
  settlement_type: 'monthly' | 'advance'   // 608 정산유형: 월정산 / 일정산(선입금 후출고)
  alias_names: string[]
  alias_count: number
  staff_primary: string | null
  staff_extra: number
  contact_rep: string | null
  contact_extra: number
  invoice_count: number
  invoice_total: number
  erp_amount: number
  paid_amount: number
  outstanding: number
  over90: number
  opening_remain: number
  period_outstanding: number   // 605: 기간 발행분 미지급
  period_over90: number
  period_inv_unpaid: number    // 지급율용 — 기간 발행 계산서의 미지급(기초 잔여 제외)
  last_purchase_date: string | null
  status: string
}
interface Summary {
  active_vendors: number
  invoice_total: number
  paid_total: number
  outstanding_total: number
  over90_total: number
  period_basis: boolean
  pay_ratio: number
  unlinked_items: number
  unlinked_aliases: number
}

const won = (n: number) => n.toLocaleString('ko-KR')

// 일정산(선입금 후출고) 매입처는 계산서가 남아 있으면 '입금해야 출고되는' 상태라 미지급 대신 '입금 필요'로 부른다 (608)
const statusMetaOf = (r: { status: string; settlement_type: string }) => {
  const m = STATUS_META[r.status] ?? STATUS_META.normal
  if (r.settlement_type !== 'advance') return m
  if (r.status === 'unpaid') return { ...m, label: '입금 필요' }
  if (r.status === 'over90') return { ...m, label: '입금 필요 90일 초과' }
  return m
}
// 카드 금액은 1,000,000원 형식 그대로 — '2.78억' 축약은 정확한 금액 확인이 어려워 폐기 (2026-11-11 사용자 요청)
const eok = (n: number) => `${won(n)}원`

const STATUS_META: Record<string, { label: string; cls: string }> = {
  normal:   { label: '정상',            cls: 'bg-green-100 text-green-700' },
  unpaid:   { label: '미지급',          cls: 'bg-amber-100 text-amber-700' },
  over90:   { label: '미지급 90일 초과', cls: 'bg-red-100 text-red-700' },
  prepaid:  { label: '선입금 잔액',      cls: 'bg-sky-100 text-sky-700' },
  overpaid: { label: '과다지급',        cls: 'bg-violet-100 text-violet-700' },
  dormant:  { label: '휴면 전환',       cls: 'bg-slate-100 text-slate-600' },
  retail:   { label: '별도 구매처',      cls: 'bg-sky-100 text-sky-700' },
}

// 매입처 구분 (602) — 목록을 구분별로 나눠 본다. 기본은 상품 매입처 (2026-11-05 사용자 지시:
// "실제 상품을 매입하는 업체랑 경비성 업체는 아예 구분해야 한다"). 성격이 섞이면 미지급·발주 지표를 못 믿는다.
const KIND_TABS: { key: '' | 'partner' | 'expense' | 'retail'; label: string; desc: string }[] = [
  { key: 'partner', label: '상품 매입처', desc: '상품을 매입하는 거래처 — 발주·미지급 관리 대상' },
  { key: 'expense', label: '경비성',      desc: '택배·전기·리스·수수료 등 경비로 나가는 곳 — 발주 대상이 아니고 지급 의무는 있다' },
  { key: 'retail',  label: '별도 구매처',  desc: '온·오프라인에서 사 온 곳 — 즉시 결제라 미지급 관리 대상이 아니다' },
  { key: '',        label: '전체',        desc: '구분 상관없이 전부' },
]

// ── 신규 매입처 등록 모달 ───────────────────────────────────────
// 매출처 등록과 같은 모양: 업체명(필수) + 지점명 + 담당자 정보. 나머지는 접어둔다.
// 이름이 완전히 같으면 서버가 조용히 기존 거래처를 재사용하고,
// 비슷하기만 하면 후보를 돌려준다 — 그때만 사용자가 확인한다.
function NewVendorModal({ onClose, onCreated, showKind }: {
  onClose: () => void
  onCreated: (id: string, reused: boolean) => void
  showKind: boolean
}) {
  const [form, setForm] = useState({
    group_name: '', branch_name: '',
    contact_name: '', contact_phone: '', contact_title: '',
    biz_number: '', email: '', purchase_kind: 'partner', settlement_type: 'monthly',
  })
  const [more, setMore] = useState(false)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [dups, setDups] = useState<{ id: string; name: string; biz_number: string | null; type: string }[] | null>(null)

  const set = (k: keyof typeof form) => (e: { target: { value: string } }) =>
    setForm(f => ({ ...f, [k]: e.target.value }))

  const submit = async (force = false) => {
    if (!form.group_name.trim()) { setError('업체명을 입력하세요.'); return }
    setSaving(true); setError(null)
    const res = await fetch('/api/purchase-hub', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ...form, force }),
    })
    const json = await res.json().catch(() => ({}))
    setSaving(false)
    if (!res.ok) { setError(json.error ?? '등록 실패'); return }
    if (json.needs_confirm) { setDups(json.candidates); return }
    onCreated(json.vendor.id, !!json.reused)
  }

  const field = fieldBox()
  const label = labelCls

  return (
    <div className="fixed inset-0 bg-slate-900/40 flex items-center justify-center z-50 p-4" onClick={onClose}>
      <div className="bg-white rounded-xl shadow-2xl p-6 w-[26rem] max-h-full overflow-y-auto" onClick={e => e.stopPropagation()}>
        <h3 className="text-base font-bold text-slate-900 mb-1">신규 매입처 등록</h3>
        <p className="text-xs text-slate-500 mb-4">업체명만 있으면 등록됩니다. 등록 즉시 사용할 수 있습니다.</p>
        {error && <p className="text-red-600 text-xs mb-3">{error}</p>}

        <div className="space-y-3">
          <div>
            <label className={label}>업체명 <span className="text-red-500">*</span></label>
            <input autoFocus value={form.group_name} onChange={set('group_name')}
              placeholder="예: 제주 담은 귤" className={field} />
          </div>
          <div>
            <label className={label}>지점명 <span className="text-slate-500">(선택)</span></label>
            <input value={form.branch_name} onChange={set('branch_name')}
              placeholder="예: 인천점 — 지점이 없으면 비워두세요" className={field} />
            {form.group_name.trim() && form.branch_name.trim() && (
              <p className="text-xs text-slate-500 mt-1">
                거래처명: {form.group_name.trim()} {form.branch_name.trim()}
              </p>
            )}
          </div>
          <div className="grid grid-cols-2 gap-2">
            <div>
              <label className={label}>담당자명 <span className="text-slate-500">(선택)</span></label>
              <input value={form.contact_name} onChange={set('contact_name')} placeholder="예: 김담당" className={field} />
            </div>
            <div>
              <label className={label}>직함 <span className="text-slate-500">(선택)</span></label>
              <input value={form.contact_title} onChange={set('contact_title')} placeholder="예: 과장" className={field} />
            </div>
          </div>
          <div>
            <label className={label}>담당자 연락처 <span className="text-slate-500">(선택)</span></label>
            <input value={form.contact_phone} onChange={set('contact_phone')} placeholder="예: 010-0000-0000" className={field} />
          </div>

          <button onClick={() => setMore(v => !v)} className="text-xs text-slate-600 hover:text-slate-800 underline">
            {more ? '추가 정보 접기' : '사업자번호 · 발주 이메일 입력'}
          </button>
          {more && (
            <div className="space-y-3 pt-1">
              <div>
                <label className={label}>사업자번호</label>
                <input value={form.biz_number} onChange={set('biz_number')} placeholder="숫자 10자리" className={field} />
              </div>
              <div>
                <label className={label}>발주 이메일</label>
                <input value={form.email} onChange={set('email')} placeholder="example@company.com" className={field} />
              </div>
              <div>
                <label className={label}>정산유형</label>
                <select value={form.settlement_type} onChange={set('settlement_type')} className={`${field} bg-white`}>
                  <option value="monthly">월정산 (월말 계산서 → 다음 달 지급)</option>
                  <option value="advance">일정산 (선입금 후출고)</option>
                </select>
              </div>
              {showKind && (
                <div>
                  <label className={label}>구분</label>
                  <select value={form.purchase_kind} onChange={set('purchase_kind')} className={`${field} bg-white`}>
                    <option value="partner">상품 매입처 (발주·미지급 관리)</option>
                    <option value="retail">별도 구매처 (사 온 곳, 즉시 결제)</option>
                    <option value="expense">경비성 (택배·전기·리스 등)</option>
                  </select>
                </div>
              )}
            </div>
          )}
        </div>

        {dups && (
          <div className="mt-3 px-3 py-2 bg-amber-50 border border-amber-200 rounded-lg text-xs">
            <div className="font-semibold text-amber-800 mb-1">이름이 비슷한 거래처가 있습니다 — 확인해주세요.</div>
            {dups.map(d => (
              <div key={d.id} className="py-0.5 text-slate-800">
                {d.name} <span className="text-slate-500">
                  {d.biz_number ?? '사업자번호 없음'} · {d.type === 'customer' ? '매출처' : d.type === 'both' ? '매출·매입' : '매입처'}
                </span>
              </div>
            ))}
            <div className="mt-1.5 text-amber-800">같은 곳이면 창을 닫고 기존 거래처를 쓰세요.</div>
          </div>
        )}

        <div className="flex gap-2 mt-5 justify-end">
          <button onClick={onClose} className={btnCls('secondary', 'md')}>취소</button>
          <button onClick={() => submit(!!dups)} disabled={saving}
            className={btnCls('primary', 'md')}>
            {saving ? '등록 중...' : dups ? '그래도 새로 등록' : '등록'}
          </button>
        </div>
      </div>
    </div>
  )
}

export default function PurchaseHubList({ basePath, perms }: {
  basePath: string
  perms: PurchaseHubPerms
}) {
  const router = useRouter()
  // 기본 = 당년 (관리·분석 화면 표준). 칩은 PeriodPresets가 from/to 일치로 켜진다.
  const [from, setFrom] = useState(() => getPeriodRange('당년').from)
  const [to, setTo] = useState(() => getPeriodRange('당년').to)
  const [rows, setRows] = useState<Row[]>([])
  const [summary, setSummary] = useState<Summary | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)

  const [search, setSearch] = useState('')
  const [staffFilter, setStaffFilter] = useState('')
  const [statusFilter, setStatusFilter] = useState('')
  const [erpOnly, setErpOnly] = useState(false)
  const [outstandingOnly, setOutstandingOnly] = useState(false)
  // 매입처 구분 분리(602) — 기본은 상품 매입처만. 경비성·별도 구매처는 성격이 달라 같은 표에 섞지 않는다.
  const [kindFilter, setKindFilter] = useState<'' | 'partner' | 'expense' | 'retail'>('partner')
  const [settleFilter, setSettleFilter] = useState<'' | 'monthly' | 'advance'>('')   // 608 정산유형
  const [showNew, setShowNew] = useState(false)
  // 결제 예외 배지 (매입 사이클, 최근 12개월 · 주의 이상) — 수금·정산 조회 권한자만 조회 (2026-09-30 통합 7)
  const [exceptionCount, setExceptionCount] = useState<Map<string, number>>(new Map())
  useEffect(() => {
    if (!perms.collections) return
    fetch('/api/purchase-cycle', { cache: 'no-store' }).then(r => r.ok ? r.json() : null).then(j => {
      if (!j || !Array.isArray(j.exceptions)) return
      const m = new Map<string, number>()
      for (const e of j.exceptions as { vendor_id: string; severity: string }[]) {
        if (e.severity === '정상 대기') continue
        m.set(e.vendor_id, (m.get(e.vendor_id) ?? 0) + 1)
      }
      setExceptionCount(m)
    }).catch(() => null)
  }, [perms.collections])

  const load = useCallback(async (f: string, t: string) => {
    setLoading(true); setError(null)
    try {
      const res = await fetch(`/api/purchase-hub?from=${f}&to=${t}`)
      const json = await res.json()
      if (!res.ok) throw new Error(json.error ?? '조회 실패')
      setRows(json.rows); setSummary(json.summary)
    } catch (e) {
      setError(e instanceof Error ? e.message : '조회 실패')
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => { load(from, to) }, [load, from, to])


  const staffNames = useMemo(() => {
    const s = new Set<string>()
    rows.forEach(r => { if (r.staff_primary) s.add(r.staff_primary) })
    return Array.from(s).sort((a, b) => a.localeCompare(b, 'ko'))
  }, [rows])

  // 검색: 매입처명 + ERP 별칭 표기 + 사업자번호(숫자 3자리 이상), 공백·대소문자 무시
  const norm = (s: string) => s.toLowerCase().replace(/\s+/g, '')
  const visible = useMemo(() => rows.filter(r => {
    if (search) {
      const q = norm(search)
      const digits = search.replace(/\D/g, '')
      const hit = norm(r.vendor_name).includes(q)
        || r.alias_names.some(a => norm(a).includes(q))
        || (digits.length >= 3 && (r.biz_number ?? '').replace(/\D/g, '').includes(digits))
      if (!hit) return false
    }
    if (staffFilter && r.staff_primary !== staffFilter) return false
    if (statusFilter && r.status !== statusFilter) return false
    if (erpOnly && r.erp_amount <= 0) return false
    if (outstandingOnly && r.period_outstanding <= 0) return false
    if (kindFilter && r.purchase_kind !== kindFilter) return false
    if (settleFilter && (r.settlement_type ?? 'monthly') !== settleFilter) return false
    return true
  }), [rows, search, staffFilter, statusFilter, erpOnly, outstandingOnly, kindFilter, settleFilter])

  // 구분 선택은 '필터'가 아니라 화면의 기본 범위다 — KPI의 (필터 적용) 표시는 그 외 조건에만 붙인다
  const filterActive = !!(search || staffFilter || statusFilter || erpOnly || outstandingOnly)

  const kindCount = useMemo(() => {
    const c = { '': rows.length, partner: 0, expense: 0, retail: 0 } as Record<string, number>
    for (const r of rows) c[r.purchase_kind] = (c[r.purchase_kind] ?? 0) + 1
    return c
  }, [rows])

  // KPI는 화면에 보이는(필터 적용된) 매입처 기준으로 집계
  const kpi = useMemo(() => {
    const active = visible.filter(r => r.invoice_count > 0 || r.erp_amount > 0)
    const inv = active.reduce((s, r) => s + r.invoice_total, 0)
    const paid = active.reduce((s, r) => s + r.paid_amount, 0)
    // 지급율 = 기간에 발행된 계산서 중 갚아진 비율 (2026-11-13) — 지급일 기준 '지급액'과 나누면
    // 계산서보다 돈을 먼저 낸 매입처(제주 담은 귤: 2026-03 계산서를 2025년에 지급)가 낮게 나왔다
    const settled = active.reduce((s, r) => s + Math.max(0, r.invoice_total - r.period_inv_unpaid), 0)
    return {
      active_vendors: active.length,
      invoice_total: inv,
      paid_total: paid,
      // 별도 구매처는 즉시 결제라 미지급 지표에서 제외 (경비성은 지급 의무가 있어 포함) — 602
      // 605: 미지급도 기간 기준 — 기간 안에 발행된 계산서 중 아직 지급되지 않은 몫
      outstanding_total: visible.reduce((s, r) => s + (r.purchase_kind === 'retail' ? 0 : r.period_outstanding), 0),
      over90_total: visible.reduce((s, r) => s + (r.purchase_kind === 'retail' ? 0 : r.period_over90), 0),
      pay_ratio: inv > 0 ? Math.min(1, settled / inv) : 1,
    }
  }, [visible])

  return (
    <div>
      <div className="flex items-start justify-between gap-3 flex-wrap">
        <div>
          <p className="text-sm text-slate-600">
            매입 계산서·지급·미지급 잔액과 담당을 매입처 단위로 봅니다. 행 클릭 시 매입처 360° 상세로 이동합니다.
          </p>
        </div>
        {perms.edit && (
          <button onClick={() => setShowNew(true)}
            className={btnCls('primary', 'md', 'shrink-0')}>
            매입처 등록
          </button>
        )}
      </div>
      {showNew && (
        <NewVendorModal
          showKind={perms.accounting}
          onClose={() => setShowNew(false)}
          onCreated={id => { setShowNew(false); router.push(`${basePath}/${id}?from=${from}&to=${to}`) }}
        />
      )}

      {/* 구분 — 상품 매입처 / 경비성 / 별도 구매처를 나눠 본다 (기본: 상품 매입처). KPI도 선택한 구분 기준으로 집계된다. */}
      <div className="flex items-center gap-1 flex-wrap mt-4 border-b border-slate-300">
        {KIND_TABS.map(t => (
          <button key={t.key} onClick={() => setKindFilter(t.key)} title={t.desc}
            className={`px-3 py-2 text-sm border-b-2 -mb-px ${kindFilter === t.key
              ? 'border-slate-900 text-slate-900 font-semibold'
              : 'border-transparent text-slate-600 hover:text-slate-800'}`}>
            {t.label}
            <span className="ml-1 text-xs text-slate-500">{(kindCount[t.key] ?? 0).toLocaleString()}</span>
          </button>
        ))}
      </div>
      <p className="text-xs text-slate-600 mt-2">{KIND_TABS.find(t => t.key === kindFilter)?.desc}</p>

      {/* 기간 빠른 선택 — 다른 목록 화면(거래내역·법인카드·ERP 주문내역)과 동일하게 필터 바 위 별도 행 */}
      {/* 표준 기간 칩 (최근 7일 ~ 전체 기간) — 매출처 허브와 같은 부품 (2026-11-11 사용자 요청) */}
      <PeriodPresets from={from} to={to} onChange={(f, t) => { setFrom(f); setTo(t) }} className="mt-4 mb-2" />

      {/* 필터 — 검색창이 맨 앞 */}
      <div className="flex items-center gap-1.5 flex-wrap">
        <input value={search} onChange={e => setSearch(e.target.value)} placeholder="매입처명 · ERP 별칭 · 사업자번호 검색"
          className="border border-slate-400 rounded-lg px-3 py-1 text-xs w-72" />
        <input type="date" value={from} onChange={e => setFrom(e.target.value)}
          className="border border-slate-400 rounded px-2 py-1 text-xs" />
        <span className="text-slate-500 text-xs">~</span>
        <input type="date" value={to} onChange={e => setTo(e.target.value)}
          className="border border-slate-400 rounded px-2 py-1 text-xs" />
        <select value={staffFilter} onChange={e => setStaffFilter(e.target.value)}
          className="border border-slate-400 rounded px-2 py-1 text-xs">
          <option value="">담당직원: 전체</option>
          {staffNames.map(n => <option key={n} value={n}>{n}</option>)}
        </select>
        <select value={statusFilter} onChange={e => setStatusFilter(e.target.value)}
          className="border border-slate-400 rounded px-2 py-1 text-xs">
          <option value="">상태: 전체</option>
          {Object.entries(STATUS_META).map(([k, v]) => <option key={k} value={k}>{v.label}</option>)}
        </select>
        <select value={settleFilter} onChange={e => setSettleFilter(e.target.value as '' | 'monthly' | 'advance')}
          className="border border-slate-400 rounded px-2 py-1 text-xs" title="월정산 = 월말 계산서 → 다음 달 지급 / 일정산 = 입금해야 출고(선입금 후출고)">
          <option value="">정산유형: 전체</option>
          <option value="monthly">월정산</option>
          <option value="advance">일정산 (선입금)</option>
        </select>
        <label className="text-xs text-slate-700 flex items-center gap-1">
          <input type="checkbox" checked={erpOnly} onChange={e => setErpOnly(e.target.checked)} /> ERP 발주 있는 곳
        </label>
        <label className="text-xs text-slate-700 flex items-center gap-1">
          <input type="checkbox" checked={outstandingOnly} onChange={e => setOutstandingOnly(e.target.checked)} /> 미지급 있는 곳만
        </label>
      </div>

      {/* KPI — 필터 적용된 목록 기준으로 집계 */}
      {summary && (
        <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 mt-4">
          <div className={kpiCls()}>
            <div className={kpiLabelCls}>활성 매입처{filterActive && <span className="ml-1 text-blue-600 font-semibold">(필터 적용)</span>}</div>
            <div className="text-xl font-extrabold tabular-nums">{kpi.active_vendors.toLocaleString()}곳</div>
            <div className="text-xs text-slate-500 mt-0.5">
              {KIND_TABS.find(t => t.key === kindFilter)?.label} · 기간 내 계산서·ERP 발주 발생 기준
              {filterActive && ` · 전체 ${summary.active_vendors.toLocaleString()}곳 중`}
            </div>
          </div>
          <div className={kpiCls()}>
            <div className={kpiLabelCls}>기간 매입 (계산서 총액)</div>
            <div className="text-xl font-extrabold tabular-nums">{eok(kpi.invoice_total)}</div>
            {/* 어느 구분·기간의 합인지 카드에 명시 — "전체로 잡히는 것 같다"는 혼동 방지 (2026-11-11) */}
            <div className="text-xs text-slate-500 mt-0.5">
              {KIND_TABS.find(t => t.key === kindFilter)?.label} · {from} ~ {to} · 부가세 포함
              {filterActive && ` · 전체 ${eok(summary.invoice_total)} 중`}
            </div>
          </div>
          <div className={kpiCls()}>
            <div className={kpiLabelCls} title="기간에 발행된 매입 계산서 중 지급(연결 · 상계)된 비율 — 지급일이 기간 밖이어도 그 계산서를 갚았으면 지급된 것으로 봅니다">지급율 (기간 발행분)</div>
            <div className="text-xl font-extrabold tabular-nums">{(kpi.pay_ratio * 100).toFixed(1)}%</div>
            <div className="text-xs text-slate-500 mt-0.5">기간 출금 {eok(kpi.paid_total)}</div>
          </div>
          <div className={kpiCls()}>
            <div className={kpiLabelCls}>{summary.period_basis ? '미지급 (기간 발행분)' : '미지급 잔액 (누적)'}</div>
            <div className="text-xl font-extrabold tabular-nums text-red-600">{eok(kpi.outstanding_total)}</div>
            <div className="text-xs text-slate-500 mt-0.5"
              title={summary.period_basis ? '기간 안에 발행된 매입 계산서 중 아직 지급되지 않은 금액 — 전체 기간을 고르면 누적 미지급 잔액과 같습니다' : undefined}>
              90일 초과 {eok(kpi.over90_total)} 포함
            </div>
          </div>
        </div>
      )}

      {/* 미연결 큐 알림 — 별칭·거래처 연결이 빠진 원본은 집계에서 빠진다 */}
      {summary && (summary.unlinked_items > 0 || summary.unlinked_aliases > 0) && (
        <div className="mt-3 px-4 py-2.5 bg-amber-50 border border-amber-200 rounded-lg text-xs text-amber-800">
          ERP 품목 중 매입처 표기만 있고 별칭 미연결 {summary.unlinked_items.toLocaleString()}건
          {summary.unlinked_aliases > 0 && <> · 거래처 미연결 매입 별칭 {summary.unlinked_aliases.toLocaleString()}개</>}
          {' — 이 분량은 매입처 집계에서 빠져 있습니다.'}
          {perms.tools && <> <Link href="/erp-aliases?type=purchase" className="underline font-semibold">매입처 연결 키워드에서 연결</Link></>}
        </div>
      )}

      {error && <div className="mt-4 px-4 py-2.5 bg-red-50 text-red-700 text-sm rounded-lg">{error}</div>}

      {/* 목록 */}
      <div className="bg-white border border-slate-300 rounded-xl mt-4 overflow-x-auto">
        {loading ? (
          <div className="text-center py-20 text-slate-500">집계 중...</div>
        ) : (
          <table className="w-full text-sm min-w-[1180px]">
            <thead>
              <tr className="bg-slate-50 text-slate-600 text-xs border-b border-slate-300">
                <th className="py-2 px-3 text-left font-medium">매입처</th>
                <th className="py-2 px-3 text-left font-medium">발주 이메일</th>
                <th className="py-2 px-3 text-left font-medium">담당직원</th>
                <th className="py-2 px-3 text-left font-medium">거래처 담당자</th>
                <th className="py-2 px-3 text-right font-medium">기간 매입</th>
                <th className="py-2 px-3 text-right font-medium" title="기간 안에 이 매입처로 나간 통장 출금 (출금일 기준, 계산서 연결 여부 무관)">지급액</th>
                <th className="py-2 px-3 text-left font-medium w-32" title="기간에 발행된 계산서 중 갚아진 비율 (지급일 무관)">지급율</th>
                <th className="py-2 px-3 text-right font-medium">ERP 발주</th>
                <th className="py-2 px-3 text-right font-medium">{summary?.period_basis ? '기간 미지급' : '미지급 잔액'}</th>
                <th className="py-2 px-3 text-left font-medium">최근 매입</th>
                <th className="py-2 px-3 text-left font-medium">상태</th>
                {perms.collections && <th className="py-2 px-3 text-left font-medium">결제 예외</th>}
              </tr>
            </thead>
            <tbody>
              {visible.slice(0, 300).map(r => {
                // 지급율 = 기간 발행 계산서 중 갚아진 비율 (지급일 무관, 2026-11-13)
                const ratio = r.invoice_total > 0 ? Math.min(1, Math.max(0, r.invoice_total - r.period_inv_unpaid) / r.invoice_total) : 1
                const meta = statusMetaOf(r)
                const advance = r.settlement_type === 'advance'
                return (
                  <tr key={r.vendor_id} className="border-b border-slate-200 hover:bg-blue-50/40">
                    <td className="py-2 px-3">
                      <Link href={`${basePath}/${r.vendor_id}?from=${from}&to=${to}`} className="block">
                        <div className="font-semibold text-slate-900">
                          {r.vendor_name}
                          {advance && <span className="ml-1.5 px-1.5 py-0.5 rounded bg-sky-100 text-sky-700 text-xs font-medium align-middle" title="일정산 — 입금해야 출고(선입금 후출고)">일정산</span>}
                        </div>
                        <div className="text-xs text-slate-500">
                          {r.purchase_kind === 'expense' && <span className="text-amber-700 font-medium">경비성 · </span>}
                          별칭 {r.alias_count || '-'}{r.opening_remain > 0 ? ` · 기초이월 ${eok(r.opening_remain)}` : ''}
                        </div>
                      </Link>
                    </td>
                    <td className="py-2 px-3">
                      {r.email
                        ? <a href={`mailto:${r.email}`} title={r.email}
                            className="text-blue-600 hover:underline text-xs block max-w-[180px] truncate">{r.email}</a>
                        : r.purchase_kind !== 'partner'
                          ? <span className="text-slate-400 text-xs" title="발주 대상이 아닙니다">-</span>
                          : <span className="text-orange-600 text-xs">미입력</span>}
                    </td>
                    <td className="py-2 px-3 whitespace-nowrap">
                      {r.staff_primary ?? <span className="text-slate-400">-</span>}
                      {r.staff_extra > 0 && <span className="ml-1 px-1.5 py-0.5 bg-slate-100 text-slate-600 rounded-full text-xs font-bold">+{r.staff_extra}</span>}
                    </td>
                    <td className="py-2 px-3 whitespace-nowrap">
                      {r.contact_rep ?? <span className="text-slate-400">-</span>}
                      {r.contact_extra > 0 && <span className="ml-1 px-1.5 py-0.5 bg-slate-100 text-slate-600 rounded-full text-xs font-bold">+{r.contact_extra}</span>}
                    </td>
                    <td className="py-2 px-3 text-right tabular-nums">{won(r.invoice_total)}</td>
                    <td className="py-2 px-3 text-right tabular-nums">{won(r.paid_amount)}</td>
                    <td className="py-2 px-3">
                      <div className="flex items-center gap-2">
                        <div className="w-16 h-2 bg-slate-100 rounded-full overflow-hidden">
                          <div className="h-full bg-blue-600 rounded-full" style={{ width: `${Math.min(100, ratio * 100)}%` }} />
                        </div>
                        <span className="tabular-nums text-xs">{(ratio * 100).toFixed(0)}%</span>
                      </div>
                    </td>
                    <td className="py-2 px-3 text-right tabular-nums text-slate-600">{r.erp_amount > 0 ? won(r.erp_amount) : <span className="text-slate-400">-</span>}</td>
                    {/* 기간 미지급. 과다지급(음수 잔액)은 특정 기간 몫이 아니라 기간과 무관하게 현재 잔액으로 보여 준다 */}
                    <td className={`py-2 px-3 text-right tabular-nums ${r.purchase_kind === 'retail' ? 'text-slate-400' : r.outstanding < 0 ? (advance ? 'text-sky-700 font-medium' : 'text-violet-600 font-medium') : r.period_outstanding > 0 ? 'text-red-600 font-medium' : 'text-slate-500'}`}
                      title={r.purchase_kind === 'retail' ? '별도 구매처 — 즉시 결제라 미지급 관리 대상이 아닙니다'
                        : r.outstanding < 0 ? (advance ? '선입금 잔액 — 일정산 매입처라 먼저 입금한 금액입니다(기간과 무관한 현재 잔액)' : '과다지급 — 기간과 무관한 현재 잔액입니다')
                        : advance && r.period_outstanding > 0 ? '일정산 — 계산서는 왔는데 아직 입금하지 않은 금액입니다(입금해야 출고)'
                        : r.outstanding !== r.period_outstanding ? `누적 미지급 잔액 ${won(r.outstanding)}` : undefined}>
                      {won(r.outstanding < 0 ? r.outstanding : r.period_outstanding)}
                    </td>
                    <td className="py-2 px-3 tabular-nums text-slate-600 text-xs">{r.last_purchase_date ?? '-'}</td>
                    <td className="py-2 px-3">
                      <span className={`inline-block px-2 py-0.5 rounded text-xs font-semibold ${meta.cls}`}>{meta.label}</span>
                    </td>
                    {perms.collections && (
                      <td className="py-2 px-3">
                        {exceptionCount.get(r.vendor_id)
                          ? <Link href={`${basePath}?tab=exceptions&vendor=${r.vendor_id}`} title="결제 예외 탭에서 이 매입처만 보기"
                              className="inline-block px-2 py-0.5 rounded text-xs font-semibold bg-rose-100 text-rose-700 hover:bg-rose-200">
                              확인 {exceptionCount.get(r.vendor_id)}건
                            </Link>
                          : <span className="text-slate-400 text-xs">-</span>}
                      </td>
                    )}
                  </tr>
                )
              })}
              {!visible.length && (
                <tr><td colSpan={perms.collections ? 12 : 11} className="text-center py-14 text-slate-500 text-sm">조건에 맞는 매입처가 없습니다.</td></tr>
              )}
            </tbody>
          </table>
        )}
      </div>
      <p className="text-xs text-slate-500 mt-2">
        {visible.length > 300 ? `상위 300곳만 표시 중 (전체 ${visible.length.toLocaleString()}곳 — 검색·필터로 좁혀주세요) · ` : `${visible.length.toLocaleString()}곳 · `}
        매입·미지급은 매입 계산서·출금 매칭 원본 기준 · 지급액 = 기간 안 이 매입처로 나간 통장 출금(출금일 기준, 계산서 연결 무관) · 지급율 = 기간 발행 계산서 중 갚아진 비율 ·
        기간 미지급 = 기간 안에 발행된 계산서 중 미지급(오래된 계산서부터 갚은 것으로 배분) ·
        음수 = 과다지급(기간 무관 현재 잔액) · 휴면 = 최근 6개월 매입 없음
      </p>
    </div>
  )
}
