'use client'

// 거래처 담당자 상세 — 인물 한 명의 전체 그림
// 소속 이력(이동·진급) · 상담 직원 커넥션(자동 집계) · 영업일지 · 주문 이력

import { useCallback, useEffect, useState } from 'react'
import Link from 'next/link'
import { useParams, useRouter } from 'next/navigation'

import { btnCls, fieldBox } from '@/components/ui/kit'
import CardPanel from '@/components/customer-cards/card-panel'
import { useAskDialog } from '@/components/ui/ask-dialog'
import { confirmDialog } from '@/components/ui/confirm-dialog'
const won = (n: number) => `${(n ?? 0).toLocaleString('ko-KR')}원`

interface Detail {
  contact: { id: string; name: string; code?: string | null; phone: string | null; tel?: string | null; email: string | null; note: string | null }
  assignments: {
    id: string; vendor_id: string; vendor_name: string; title: string | null
    is_representative: boolean; started_at: string | null; ended_at: string | null; vendor_gap: boolean
    changes?: { field: string; old_value: string | null; new_value: string | null; changed_at: string; changed_by_name: string | null }[]
  }[]
  connections: { name: string; count: number; sales: number }[]
  orders: { id: string; order_no: string; order_date: string; vendor_name: string; total_amount: number; outstanding: number }[]
  stats: { total_sales: number; outstanding: number; last_order_date: string | null; order_count: number }
  activities: { id: string; activity_date: string; activity_type: string; content: string; next_action: string | null; employee_name: string | null; vendor_name: string | null }[]
  same_name: { contact_id: string; name: string; vendor_name: string | null }[]
  employees: { id: string; name: string }[]
  migration105: boolean
  // 고객 개인 선결제 원장(1320)
  prepay?: { ready: boolean; deposit: number; deduction: number; balance: number; rows: { id: string; entry_date: string; entry_type: 'deposit' | 'deduction'; amount: number; memo: string | null; order_id: string | null; order_no: string | null; vendor_id: string | null; vendor_name: string | null; balance: number }[] }
}

const ACT_TYPES = ['방문', '전화', '미팅', '식사', '제안', '기타']

export default function ContactDetailPage() {
  const askDlg = useAskDialog()   // 브라우저 기본 입력 창 대신 화면 안의 창 (2026-12-07)
  const { contactId } = useParams<{ contactId: string }>()
  const router = useRouter()
  const [d, setD] = useState<Detail | null>(null)
  // 과거 매출 스냅샷 (고객관리문서 기준, 111) — 참고 지표 (주문 원본 삭제로 드릴다운 불가)
  interface DocSalesRow {
    bank_name: string | null; branch_name: string | null; total_sales: number
    season: Record<string, number>; monthly: Record<string, number>
    first_order_date: string | null; last_order_date: string | null
    order_type: string | null; source: string
  }
  const [docSales, setDocSales] = useState<DocSalesRow[]>([])
  const [loading, setLoading] = useState(true)
  // 상세 내역 탭(2026-12-29 사용자 제안) — 아래로 길게 이어지던 묶음을 탭으로. 기본 = 주문 이력
  const [tab, setTab] = useState<'orders' | 'prepay' | 'acts' | 'conn' | 'past'>('orders')
  const [msg, setMsg] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const canEdit = !!(d as (Detail & { can_edit?: boolean }) | null)?.can_edit   // 거래처 관리 수정 권한 (2026-10-01)

  // 정보 수정 폼
  const [editing, setEditing] = useState(false)
  const [form, setForm] = useState({ name: '', phone: '', tel: '', email: '', note: '' })

  // 소속 이력 직함 수정 (2026-11-13 — 승진 등, 이력을 새로 만들지 않고 현재 배정의 직함만 고친다)
  const [titleEdit, setTitleEdit] = useState<{ id: string; title: string } | null>(null)

  // 이동 처리 폼
  const [moving, setMoving] = useState(false)
  const [moveQ, setMoveQ] = useState('')
  const [moveTitle, setMoveTitle] = useState('')
  const [moveStaff, setMoveStaff] = useState('')   // 새 지점의 다올 담당 (112 — 매출처 필수)
  const [moveOptions, setMoveOptions] = useState<{ id: string; name: string }[]>([])

  // 영업일지 폼
  const [act, setAct] = useState({ content: '', activity_type: '방문', activity_date: new Date().toISOString().slice(0, 10), next_action: '', employee_id: '' })

  const showMsg = (m: string) => { setMsg(m); setTimeout(() => setMsg(null), 6000) }

  const load = useCallback(async () => {
    setLoading(true)
    const res = await fetch(`/api/contact-manager/${contactId}`)
    const json = await res.json()
    if (res.ok) {
      setD(json)
      setDocSales(Array.isArray(json.doc_sales) ? json.doc_sales : [])
      setForm({ name: json.contact.name ?? '', phone: json.contact.phone ?? '', tel: json.contact.tel ?? '', email: json.contact.email ?? '', note: json.contact.note ?? '' })
    } else showMsg(`조회 실패: ${json.error ?? '알 수 없는 오류'}`)
    setLoading(false)
  }, [contactId])
  useEffect(() => { load() }, [load])

  // 이동 처리 — 거래처 검색 (디바운스)
  useEffect(() => {
    if (!moving || !moveQ.trim()) { setMoveOptions([]); return }
    const t = setTimeout(async () => {
      const res = await fetch(`/api/contact-manager?search_vendor=${encodeURIComponent(moveQ.trim())}`)
      const json = await res.json()
      if (res.ok) setMoveOptions(json.vendors ?? [])
    }, 250)
    return () => clearTimeout(t)
  }, [moving, moveQ])

  const post = async (body: Record<string, unknown>, successMsg: string) => {
    setBusy(true)
    const res = await fetch('/api/contact-manager', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
    const json = await res.json()
    setBusy(false)
    if (!res.ok) { showMsg(`실패: ${json.error ?? '알 수 없는 오류'}`); return false }
    showMsg(successMsg)
    load()
    return true
  }

  if (loading) return <div className="text-center py-20 text-slate-500">로딩 중...</div>
  if (!d) return <div className="text-center py-20 text-slate-500 text-sm">담당자를 찾을 수 없습니다.</div>
  // 개인 선결제가 한 번이라도 있던 고객에게만 카드 · 탭을 보인다
  const hasPrepay = !!d.prepay?.ready && d.prepay.rows.length > 0
  const tabList: { key: typeof tab; label: string; count?: number }[] = [
    { key: 'orders', label: '주문 이력', count: d.orders.length },
    ...(hasPrepay ? [{ key: 'prepay' as const, label: '개인 선결제', count: d.prepay!.rows.length }] : []),
    { key: 'acts', label: '영업 이력', count: d.activities.length },
    { key: 'conn', label: '상담 직원 커넥션' },
    ...(docSales.length > 0 ? [{ key: 'past' as const, label: '과거 매출' }] : []),
  ]
  const curTab = tabList.some(t => t.key === tab) ? tab : 'orders'

  const active = d.assignments.filter(a => !a.ended_at)
  const connTotal = d.connections.reduce((s, c) => s + c.sales, 0)

  return (
    <div className="max-w-7xl mx-auto">
      <div className="flex items-center gap-3 mb-4 flex-wrap">
        <Link href="/sales-hub/contacts" className="text-sm text-slate-500 hover:text-slate-700">← 담당자 목록</Link>
        <h1 className="text-2xl font-bold text-slate-900">{d.contact.name}</h1>
        {d.contact.code && (
          <span className="px-2 py-0.5 rounded-full bg-slate-100 text-slate-700 text-xs font-semibold tabular-nums" title="고객코드 (자동 부여)">
            {d.contact.code}
          </span>
        )}
        {active[0] && (
          <span className="text-sm text-slate-600">
            {active[0].vendor_name}{active[0].title ? ` · ${active[0].title}` : ''}
            {active.length > 1 && ` 외 ${active.length - 1}곳`}
          </span>
        )}
        {!active.length && <span className="px-2 py-0.5 rounded text-xs bg-red-50 text-red-600">소속 없음</span>}
      </div>

      {msg && <div className="mb-3 px-4 py-2.5 bg-slate-900 text-white text-sm rounded-lg">{msg}</div>}

      {/* 이 고객의 카드 (122) — 고객 개인 카드는 지점을 옮겨도 따라간다 */}
      <div className="mb-4 -mt-1"><CardPanel mode="contact" contactId={contactId} /></div>

      <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
        {/* ── 좌측: 프로필 + 소속 이력 ── */}
        <div className="space-y-4">
          <div className="bg-white border border-slate-300 rounded-xl p-4">
            <div className="flex items-center justify-between mb-2">
              <h2 className="text-sm font-bold text-slate-900">담당자 정보</h2>
              {canEdit && <button onClick={() => setEditing(e => !e)} className="text-xs text-slate-700 hover:underline">
                {editing ? '닫기' : '정보 수정'}
              </button>}
            </div>
            {editing ? (
              <div className="space-y-2">
                {([['name', '이름'], ['phone', '핸드폰'], ['tel', '유선'], ['email', '이메일'], ['note', '메모']] as const).map(([k, label]) => (
                  <div key={k}>
                    <label className="block text-xs text-slate-500 mb-0.5">{label}</label>
                    <input value={form[k]} onChange={e => setForm(f => ({ ...f, [k]: e.target.value }))}
                      className={fieldBox()} />
                  </div>
                ))}
                <button disabled={busy}
                  onClick={() => post({ action: 'update_contact', contact_id: d.contact.id, ...form }, '저장되었습니다.')
                    .then(okd => okd && setEditing(false))}
                  className="w-full py-1.5 bg-slate-900 text-white rounded-lg text-sm hover:bg-slate-700 disabled:opacity-40">
                  저장
                </button>
              </div>
            ) : (
              <div className="text-sm space-y-1.5">
                <div className="flex justify-between"><span className="text-slate-500 text-xs">핸드폰</span><span>{d.contact.phone ?? '-'}</span></div>
                <div className="flex justify-between"><span className="text-slate-500 text-xs">유선</span><span>{d.contact.tel ?? '-'}</span></div>
                <div className="flex justify-between"><span className="text-slate-500 text-xs">이메일</span><span>{d.contact.email ?? '-'}</span></div>
                <div className="flex justify-between gap-3"><span className="text-slate-500 text-xs shrink-0">메모</span><span className="text-right">{d.contact.note ?? '-'}</span></div>
                <div className="flex justify-between"><span className="text-slate-500 text-xs">마지막 주문</span>
                  <span>{d.stats.last_order_date ?? '주문 이력 없음'}</span></div>
              </div>
            )}
            {canEdit && <div className="flex gap-1.5 mt-3 flex-wrap">
              <button onClick={() => { setMoving(m => !m); setMoveQ(''); setMoveTitle('') }}
                className={btnCls('secondary', 'sm')}>이동 처리</button>
              {d.same_name.length > 0 && (
                <button disabled={busy}
                  onClick={async () => {
                    // 번호를 타이핑하던 것을 목록에서 고르는 창으로 (2026-12-07)
                    const pick = await askDlg.ask({
                      title: '동명이인 병합', label: '합칠 인물', required: true, danger: true, confirmLabel: '병합',
                      desc: `고른 인물의 이력이 현재 인물(${d.contact.name})로 합쳐집니다. 되돌리기 어려우니 같은 사람인지 확인하세요.`,
                      choices: d.same_name.map(sn => ({ value: sn.contact_id, label: `${sn.name}${sn.vendor_name ? ` (${sn.vendor_name})` : ' (소속 없음)'}` })),
                    })
                    if (!pick) return
                    post({ action: 'merge', source_id: pick, target_id: d.contact.id },
                      '병합 완료 — 이력이 이 인물로 합쳐졌습니다.')
                  }}
                  className="px-2.5 py-1 text-xs border border-violet-300 text-violet-700 rounded hover:bg-violet-50">
                  동명이인 병합 ({d.same_name.length})
                </button>
              )}
            </div>}
            {moving && (
              <div className="mt-3 border-t border-slate-200 pt-3 space-y-2">
                <p className="text-xs text-slate-600">현재 배정을 모두 종료하고 새 거래처로 이동합니다. 이전 거래처는 담당 공백으로 표시됩니다.</p>
                <input autoFocus value={moveQ} onChange={e => setMoveQ(e.target.value)} placeholder="이동할 거래처 검색"
                  className={fieldBox()} />
                <input value={moveTitle} onChange={e => setMoveTitle(e.target.value)} placeholder="새 직함 (예: 지점장 — 선택)"
                  className={fieldBox()} />
                <select value={moveStaff} onChange={e => setMoveStaff(e.target.value)}
                  className={fieldBox()}>
                  <option value="">새 지점의 다올 담당 (매출처는 필수)</option>
                  {d.employees.map(e => <option key={e.id} value={e.id}>{e.name}</option>)}
                </select>
                {moveOptions.map(v => (
                  <button key={v.id} disabled={busy}
                    onClick={() => post({ action: 'move', contact_id: d.contact.id, to_vendor_id: v.id, title: moveTitle || undefined, staff_employee_id: moveStaff || undefined },
                      `${v.name}(으)로 이동 처리 완료`).then(okd => okd && setMoving(false))}
                    className="block w-full text-left px-2.5 py-1.5 text-sm border border-slate-300 rounded-lg hover:bg-slate-50">
                    → {v.name}
                  </button>
                ))}
              </div>
            )}
          </div>

          <div className="bg-white border border-slate-300 rounded-xl p-4">
            <h2 className="text-sm font-bold text-slate-900 mb-3">소속 이력</h2>
            <div className="space-y-3">
              {d.assignments.map(a => (
                <div key={a.id} className={`border-l-2 pl-3 ${a.ended_at ? 'border-slate-300' : 'border-blue-500'}`}>
                  <p className="text-sm font-medium text-slate-900">
                    {a.vendor_name}{a.title ? ` · ${a.title}` : ''}
                    {a.is_representative && !a.ended_at && (
                      <span className="ml-1 px-1.5 py-0.5 rounded text-xs bg-blue-50 text-blue-700">대표</span>
                    )}
                  </p>
                  <p className="text-xs text-slate-500">
                    {a.started_at ?? '기존'} ~ {a.ended_at ?? '현재'}
                  </p>
                  {(a.changes ?? []).map((c, i) => (
                    <p key={i} className="text-xs text-slate-600">
                      {c.field === 'title' ? '직함' : '역할'} {c.old_value || '(없음)'} → <b className="text-slate-800">{c.new_value || '(없음)'}</b>
                      <span className="text-slate-500"> · {c.changed_at.slice(0, 10)}{c.changed_by_name ? ` · ${c.changed_by_name}` : ''}</span>
                    </p>
                  ))}
                  {a.ended_at && a.vendor_gap && (
                    <p className="text-xs text-red-500">→ 이 거래처는 담당 공백 (후임 미지정)</p>
                  )}
                  {titleEdit?.id === a.id && (
                    <div className="flex items-center gap-1.5 mt-1">
                      <input autoFocus value={titleEdit.title} onChange={e => setTitleEdit(t => t && ({ ...t, title: e.target.value }))}
                        placeholder="직함 (예: 부장 — 님 제외)" className="border border-slate-400 rounded px-2 py-1 text-xs w-36" />
                      <button disabled={busy} onClick={async () => {
                        setBusy(true)
                        const res = await fetch('/api/vendor-hub/contacts', {
                          method: 'POST', headers: { 'Content-Type': 'application/json' },
                          body: JSON.stringify({ action: 'update_assignment', assignment_id: a.id, title: titleEdit.title }),
                        })
                        const json = await res.json().catch(() => ({}))
                        setBusy(false)
                        if (!res.ok) { showMsg(`실패: ${json.error ?? '알 수 없는 오류'}`); return }
                        showMsg('직함을 수정했습니다.'); setTitleEdit(null); load()
                      }} className={btnCls('primary', 'sm')}>저장</button>
                      <button onClick={() => setTitleEdit(null)} className={btnCls('secondary', 'sm')}>취소</button>
                    </div>
                  )}
                  {!a.ended_at && canEdit && (
                    <div className="flex gap-1.5 mt-1">
                      <button onClick={() => setTitleEdit(titleEdit?.id === a.id ? null : { id: a.id, title: a.title ?? '' })}
                        className="text-xs text-slate-700 hover:underline">직함 수정</button>
                      {!a.is_representative && (
                        <button disabled={busy}
                          onClick={() => post({ action: 'set_representative', assignment_id: a.id, vendor_id: a.vendor_id }, '대표 담당자로 지정했습니다.')}
                          className="text-xs text-blue-600 hover:underline">대표 지정</button>
                      )}
                      <button disabled={busy}
                        onClick={async () => (await confirmDialog(`${a.vendor_name} 배정을 종료할까요? (퇴직·담당 해제)`)) &&
                          post({ action: 'end_assignment', assignment_id: a.id }, '배정을 종료했습니다.')}
                        className="text-xs text-slate-500 hover:text-red-500">배정 종료</button>
                      <Link href={`/sales-hub/${a.vendor_id}`} className="text-xs text-slate-600 hover:underline ml-auto">허브 상세 →</Link>
                    </div>
                  )}
                </div>
              ))}
              {!d.assignments.length && <p className="text-xs text-slate-500">배정 이력이 없습니다.</p>}
            </div>
          </div>
        </div>

        {/* ── 우측 2칸: KPI + 커넥션 + 영업일지 + 주문 ── */}
        <div className="lg:col-span-2 space-y-4">
          <div className={`grid grid-cols-2 gap-3 ${hasPrepay ? 'md:grid-cols-5' : 'md:grid-cols-4'}`}>
            <div className="border border-slate-300 rounded-lg px-4 py-3 bg-white">
              <p className="text-xs text-slate-500 mb-1">누적 매출 (귀속 주문)</p>
              <p className="text-base font-bold text-slate-900">{won(d.stats.total_sales)}</p>
            </div>
            <div className="border border-slate-300 rounded-lg px-4 py-3 bg-white">
              <p className="text-xs text-slate-500 mb-1">미수</p>
              <p className={`text-base font-bold ${d.stats.outstanding > 0 ? 'text-red-600' : 'text-slate-500'}`}>{won(d.stats.outstanding)}</p>
            </div>
            <div className="border border-slate-300 rounded-lg px-4 py-3 bg-white">
              <p className="text-xs text-slate-500 mb-1">귀속 주문 수</p>
              <p className="text-base font-bold text-slate-900">{d.stats.order_count.toLocaleString()}건</p>
            </div>
            <div className="border border-slate-300 rounded-lg px-4 py-3 bg-white">
              <p className="text-xs text-slate-500 mb-1">마지막 주문</p>
              <p className="text-base font-bold text-slate-900">{d.stats.last_order_date ?? '-'}</p>
            </div>
            {/* 개인 선결제 잔액(1320) — 현재 잔액만(2026-12-29 사용자 지시). 누르면 개인 선결제 탭 */}
            {hasPrepay && (
              <button type="button" onClick={() => setTab('prepay')} title="개인 선결제 원장 보기"
                className={`text-left border rounded-lg px-4 py-3 bg-fuchsia-50 hover:bg-fuchsia-100 ${tab === 'prepay' ? 'border-slate-900' : 'border-fuchsia-200'}`}>
                <p className="text-xs text-slate-600 mb-1">개인 선결제 잔액</p>
                <p className="text-base font-bold text-slate-900">{won(d.prepay!.balance)}</p>
              </button>
            )}
          </div>

          <div className="flex flex-wrap gap-1 border-b border-slate-300">
            {tabList.map(t => (
              <button key={t.key} type="button" onClick={() => setTab(t.key)}
                className={`px-3 py-1.5 text-sm -mb-px border-b-2 ${curTab === t.key ? 'border-slate-900 font-bold text-slate-900' : 'border-transparent text-slate-700 hover:text-slate-900'}`}>
                {t.label}{t.count != null && <span className="ml-1 text-xs text-slate-500">{t.count}</span>}
              </button>
            ))}
          </div>

          {curTab === 'prepay' && hasPrepay && (
            <div className="bg-white border border-slate-300 rounded-xl p-4">
              <h2 className="text-sm font-bold text-slate-900 mb-1">개인 선결제 원장</h2>
              <p className="text-xs text-slate-500 mb-3">이 고객 개인이 낸 선결제 — 이 고객의 주문에서만 쓸 수 있고, 지점을 옮겨도 따라갑니다. 받기는 주문서의 &lsquo;선결제&rsquo; 줄에서 &lsquo;고객 개인&rsquo;을 고르고, 쓰기는 주문 상세 › 선결제 사용에서 합니다.</p>
              <div className="overflow-x-auto">
                <table className="w-full text-sm min-w-[44rem]">
                  <thead>
                    <tr className="text-left">
                      <th className="py-1.5 pr-3 whitespace-nowrap">일자</th>
                      <th className="py-1.5 pr-3 whitespace-nowrap">구분</th>
                      <th className="py-1.5 pr-3">내용</th>
                      <th className="py-1.5 pr-3 whitespace-nowrap">주문</th>
                      <th className="py-1.5 pr-3">지점</th>
                      <th className="py-1.5 pr-3 text-right whitespace-nowrap">입금액</th>
                      <th className="py-1.5 pr-3 text-right whitespace-nowrap">사용액</th>
                      <th className="py-1.5 text-right whitespace-nowrap">잔액</th>
                    </tr>
                  </thead>
                  <tbody>
                    {d.prepay!.rows.map(e => (
                      <tr key={e.id} className="border-b border-slate-200 align-top">
                        <td className="py-1.5 pr-3 text-xs text-slate-600 tabular-nums whitespace-nowrap">{e.entry_date}</td>
                        <td className="py-1.5 pr-3"><span className={`px-1.5 py-0.5 rounded text-xs font-bold whitespace-nowrap ${e.entry_type === 'deposit' ? 'bg-blue-100 text-blue-700' : 'bg-orange-100 text-orange-700'}`}>{e.entry_type === 'deposit' ? '입금' : '사용'}</span></td>
                        <td className="py-1.5 pr-3 text-xs text-slate-700">{e.memo ?? ''}</td>
                        <td className="py-1.5 pr-3 whitespace-nowrap font-mono text-xs">{e.order_id ? <a href={`/orders/${e.order_id}`} className="text-blue-700 hover:underline">{e.order_no ?? '주문'}</a> : '-'}</td>
                        <td className="py-1.5 pr-3 text-xs text-slate-800">{e.vendor_id ? <a href={`/sales-hub/${e.vendor_id}`} className="hover:underline">{e.vendor_name ?? '-'}</a> : (e.vendor_name ?? '-')}</td>
                        <td className="py-1.5 pr-3 text-right tabular-nums whitespace-nowrap text-blue-700">{e.entry_type === 'deposit' ? won(e.amount) : ''}</td>
                        <td className="py-1.5 pr-3 text-right tabular-nums whitespace-nowrap text-orange-700">{e.entry_type === 'deduction' ? won(e.amount) : ''}</td>
                        <td className={`py-1.5 text-right tabular-nums whitespace-nowrap font-semibold ${e.balance < 0 ? 'text-red-700' : 'text-slate-900'}`}>{won(e.balance)}</td>
                      </tr>
                    ))}
                  </tbody>
                  <tfoot>
                    <tr className="bg-slate-100 font-bold border-t-2 border-slate-400">
                      <td className="py-1.5 pr-3" colSpan={5}>합계</td>
                      <td className="py-1.5 pr-3 text-right tabular-nums text-blue-700">{won(d.prepay!.deposit)}</td>
                      <td className="py-1.5 pr-3 text-right tabular-nums text-orange-700">{won(d.prepay!.deduction)}</td>
                      <td className="py-1.5 text-right tabular-nums">{won(d.prepay!.balance)}</td>
                    </tr>
                  </tfoot>
                </table>
              </div>
            </div>
          )}

          {curTab === 'past' && docSales.length > 0 && (() => {
            const ysum = (m: Record<string, number>, y: string) =>
              Object.entries(m).reduce((s, [k, v]) => s + (k.startsWith(y) ? v : 0), 0)
            const ssum = (s: Record<string, number>) => Object.values(s).reduce((a, b) => a + b, 0)
            return (
              <div className="bg-white border border-slate-300 rounded-xl p-4 overflow-x-auto">
                <h2 className="text-sm font-bold text-slate-900">과거 매출
                  <span className="ml-2 text-xs font-normal text-slate-500">{docSales[0].source} 기준 스냅샷 — 참고 지표 (주문 원본 삭제로 드릴다운 불가) · 합계 = 상시 + 명절</span>
                </h2>
                <table className="w-full text-sm mt-2 min-w-[560px]">
                  <thead>
                    <tr className="text-left text-xs text-slate-500 border-b border-slate-300">
                      <th className="py-1.5 pr-3 font-medium">소속 (문서 표기)</th>
                      <th className="py-1.5 px-3 font-medium text-right">상시 2025</th>
                      <th className="py-1.5 px-3 font-medium text-right">상시 2026</th>
                      <th className="py-1.5 px-3 font-medium text-right">명절</th>
                      <th className="py-1.5 px-3 font-medium text-right">합계</th>
                      <th className="py-1.5 px-3 font-medium">거래 기간</th>
                    </tr>
                  </thead>
                  <tbody>
                    {docSales.map((r, i) => (
                      <tr key={i} className="border-b border-slate-200 last:border-0">
                        <td className="py-1.5 pr-3">{[r.bank_name, r.branch_name].filter(Boolean).join(' ') || '-'}</td>
                        <td className="py-1.5 px-3 text-right tabular-nums">{won(ysum(r.monthly, '2025'))}</td>
                        <td className="py-1.5 px-3 text-right tabular-nums">{won(ysum(r.monthly, '2026'))}</td>
                        <td className="py-1.5 px-3 text-right tabular-nums">{won(ssum(r.season))}</td>
                        <td className="py-1.5 px-3 text-right tabular-nums font-semibold">{won(r.total_sales)}</td>
                        <td className="py-1.5 px-3 text-xs text-slate-600 tabular-nums whitespace-nowrap">{(r.first_order_date ?? '?')} ~ {(r.last_order_date ?? '?')}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )
          })()}

          {curTab === 'conn' && (
          <div className="bg-white border border-slate-300 rounded-xl p-4">
            <h2 className="text-sm font-bold text-slate-900 mb-1">상담 직원 커넥션</h2>
            <p className="text-xs text-slate-500 mb-3">이 담당자에게 귀속된 주문의 상담자(채널) 자동 집계 — 수동 입력 없음</p>
            {d.connections.length ? (
              <div className="space-y-1.5">
                {d.connections.map(c => (
                  <div key={c.name} className="flex items-center gap-2 text-sm">
                    <span className="w-20 shrink-0 text-slate-800">{c.name}</span>
                    <div className="flex-1 bg-slate-100 rounded-full h-2.5 overflow-hidden">
                      <div className="bg-blue-600 h-full rounded-full"
                        style={{ width: `${connTotal ? Math.max((c.sales / connTotal) * 100, 2) : 0}%` }} />
                    </div>
                    <span className="text-xs text-slate-600 shrink-0 w-44 text-right">
                      주문 {c.count}건 · {won(c.sales)}
                    </span>
                  </div>
                ))}
              </div>
            ) : <p className="text-xs text-slate-500">귀속된 주문이 없어 커넥션을 계산할 수 없습니다.</p>}
          </div>
          )}

          {curTab === 'acts' && (
          <div className="bg-white border border-slate-300 rounded-xl p-4">
            <h2 className="text-sm font-bold text-slate-900 mb-1">영업 이력 (영업일지)</h2>
            {!d.migration105 ? (
              <p className="text-xs text-amber-700 bg-amber-50 border border-amber-200 rounded-lg px-3 py-2 mt-2">
                마이그레이션 105 실행 후 사용할 수 있습니다.
              </p>
            ) : (
              <>
                {canEdit && <div className="flex gap-1.5 mt-2 mb-3 flex-wrap items-center">
                  <input value={act.content} onChange={e => setAct(a => ({ ...a, content: e.target.value }))}
                    onKeyDown={e => { if (e.key === 'Enter' && act.content.trim()) {
                      post({ action: 'add_activity', contact_id: d.contact.id, vendor_id: active[0]?.vendor_id,
                        ...act, employee_id: act.employee_id || undefined, next_action: act.next_action || undefined },
                        '영업일지를 기록했습니다.').then(okd => okd && setAct(a => ({ ...a, content: '', next_action: '' })))
                    } }}
                    placeholder="활동 내용 (예: 화곡역지점 방문, 추석 물량 협의)"
                    className={fieldBox({ noWidth: true, extra: 'flex-1 min-w-[220px]' })} />
                  <select value={act.activity_type} onChange={e => setAct(a => ({ ...a, activity_type: e.target.value }))}
                    className={fieldBox({ noWidth: true })}>
                    {ACT_TYPES.map(t => <option key={t} value={t}>{t}</option>)}
                  </select>
                  <input type="date" value={act.activity_date} onChange={e => setAct(a => ({ ...a, activity_date: e.target.value }))}
                    className={fieldBox({ noWidth: true })} />
                  <select value={act.employee_id} onChange={e => setAct(a => ({ ...a, employee_id: e.target.value }))}
                    className={fieldBox({ noWidth: true })}>
                    <option value="">직원 선택</option>
                    {d.employees.map(e => <option key={e.id} value={e.id}>{e.name}</option>)}
                  </select>
                  <input value={act.next_action} onChange={e => setAct(a => ({ ...a, next_action: e.target.value }))}
                    placeholder="다음 액션 (선택)"
                    className={fieldBox({ noWidth: true, extra: 'w-40' })} />
                  <button disabled={busy || !act.content.trim()}
                    onClick={() => post({ action: 'add_activity', contact_id: d.contact.id, vendor_id: active[0]?.vendor_id,
                      ...act, employee_id: act.employee_id || undefined, next_action: act.next_action || undefined },
                      '영업일지를 기록했습니다.').then(okd => okd && setAct(a => ({ ...a, content: '', next_action: '' })))}
                    className={btnCls('primary', 'md')}>
                    기록
                  </button>
                </div>}
                {d.activities.length ? (
                  <table className="w-full text-sm">
                    <thead>
                      <tr className="text-left text-xs text-slate-500 border-b border-slate-200">
                        <th className="py-1.5 pr-3 font-medium">일자</th>
                        <th className="py-1.5 pr-3 font-medium">직원</th>
                        <th className="py-1.5 pr-3 font-medium">유형</th>
                        <th className="py-1.5 pr-3 font-medium">내용</th>
                        <th className="py-1.5 font-medium">다음 액션</th>
                      </tr>
                    </thead>
                    <tbody>
                      {d.activities.map(a => (
                        <tr key={a.id} className="border-b border-slate-200">
                          <td className="py-1.5 pr-3 whitespace-nowrap text-xs text-slate-600">{a.activity_date}</td>
                          <td className="py-1.5 pr-3 whitespace-nowrap text-xs">{a.employee_name ?? '-'}</td>
                          <td className="py-1.5 pr-3 whitespace-nowrap">
                            <span className="px-1.5 py-0.5 rounded text-xs bg-slate-100 text-slate-700">{a.activity_type}</span>
                          </td>
                          <td className="py-1.5 pr-3 text-slate-800">{a.content}</td>
                          <td className="py-1.5 text-xs text-slate-600">{a.next_action ?? '-'}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                ) : <p className="text-xs text-slate-500">기록된 영업 이력이 없습니다. 첫 기록을 남겨보세요.</p>}
              </>
            )}
          </div>
          )}

          {curTab === 'orders' && (
          <div className="bg-white border border-slate-300 rounded-xl p-4">
            <h2 className="text-sm font-bold text-slate-900 mb-3">
              주문 이력 <span className="text-xs text-slate-500 font-normal">담당자 표기 기준 귀속 · 최근 100건 · 클릭 시 ERP 주문내역</span>
            </h2>
            {d.orders.length ? (
              <div className="overflow-x-auto">
                <table className="w-full text-sm">
                  <thead>
                    <tr className="text-left text-xs text-slate-500 border-b border-slate-200">
                      <th className="py-1.5 pr-3 font-medium">주문일</th>
                      <th className="py-1.5 pr-3 font-medium">주문번호</th>
                      <th className="py-1.5 pr-3 font-medium">거래처</th>
                      <th className="py-1.5 pr-3 font-medium text-right">금액</th>
                      <th className="py-1.5 font-medium text-right">미수</th>
                    </tr>
                  </thead>
                  <tbody>
                    {d.orders.map(o => (
                      <tr key={o.id} className="border-b border-slate-200 hover:bg-slate-50 cursor-pointer"
                        onClick={() => router.push(`/orders/${o.id}`)} title="주문 상세 열기">
                        <td className="py-1.5 pr-3 whitespace-nowrap text-xs text-slate-600">{o.order_date}</td>
                        <td className="py-1.5 pr-3 whitespace-nowrap font-mono text-xs text-slate-800">{o.order_no}</td>
                        <td className="py-1.5 pr-3 max-w-[220px] truncate text-slate-800">{o.vendor_name}</td>
                        <td className="py-1.5 pr-3 text-right whitespace-nowrap">{won(o.total_amount)}</td>
                        <td className={`py-1.5 text-right whitespace-nowrap ${o.outstanding > 0 ? 'text-red-600' : 'text-slate-500'}`}>
                          {won(o.outstanding)}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : <p className="text-xs text-slate-500">이 담당자에게 귀속된 주문이 없습니다.</p>}
          </div>
          )}
        </div>
      </div>
      {askDlg.node}
    </div>
  )
}
