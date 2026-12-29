'use client'

import { useCanEdit } from '@/components/permissions/perm-context'
import { useCallback, useEffect, useMemo, useState } from 'react'
import { useRouter } from 'next/navigation'
import PageTabs from '@/components/ui/PageTabs'
import { KpiCard, KpiGrid, PageHeader, TableCard, btnCls, fieldBox, tbl } from '@/components/ui/kit'
import { OrderNoLink } from '@/components/payments/OrderPreview'
import { honorify } from '@/lib/contact-label'
import { useNotifRefresh } from '@/lib/use-notif-refresh'
import type { ReqListRow, ReqListGroup, ReqTab } from '@/lib/order-request-list'

// 주문 진행 요청 목록 — 한 요청 = 한 줄(상담 단위). 요약 카드 클릭 = 필터. 줄 클릭 = 상담일지 상세
// (전달 · 재요청 · 요청 취소는 상세에서 사유와 함께 — 711. 처리 불가 회신은 2026-12-08 폐지, 이전에 되돌아온 요청은 보낸 탭 '처리 불가' 카드에 남는다).

type Card = 'requested' | 'unable' | 'waiting' | 'done_month' | 'all'
const CARDS: Record<ReqTab, { key: Card; label: string; tone?: 'amber' | 'red' | 'green' }[]> = {
  inbox: [
    { key: 'requested', label: '진행 대기 (주문 입력 전)', tone: 'amber' },
    { key: 'waiting', label: '완료 회신 대기 (주문 입력함)' },
    { key: 'done_month', label: '완료 (이번 달)', tone: 'green' },
    { key: 'all', label: '전체' },
  ],
  outbox: [
    { key: 'requested', label: '진행 대기' },
    { key: 'unable', label: '처리 불가 (다시 요청 필요)', tone: 'red' },
    { key: 'waiting', label: '완료 회신 대기' },
    { key: 'done_month', label: '완료 (이번 달)', tone: 'green' },
    { key: 'all', label: '전체' },
  ],
}
// 처음 고르는 카드 — 내가 할 일이 있는 카드부터
const DEFAULT_ORDER: Record<ReqTab, Card[]> = { inbox: ['requested', 'waiting'], outbox: ['unable', 'requested', 'waiting'] }

const GROUP_CLS: Record<ReqListGroup, string> = {
  requested: 'bg-blue-50 text-blue-700 border border-blue-200',
  unable: 'bg-red-50 text-red-700 border border-red-200',
  waiting: 'bg-orange-50 text-orange-700 border border-orange-200',
  done: 'bg-emerald-50 text-emerald-700 border border-emerald-200',
  closed: 'bg-slate-100 text-slate-700 border border-slate-300',
}
const won = (n: number) => (n ?? 0).toLocaleString('ko-KR')
const kstDay = (iso: string | null) => iso ? new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Seoul' }).format(new Date(iso)) : null
const today = () => new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Seoul' }).format(new Date())
const daysSince = (iso: string | null) => {
  const d = kstDay(iso); if (!d) return null
  return Math.round((Date.parse(today()) - Date.parse(d)) / 86400000)
}
const inCard = (r: ReqListRow, c: Card, monthStart: string) => {
  if (c === 'all') return true
  if (c === 'done_month') return r.group === 'done' && (kstDay(r.last_at ?? r.requested_at) ?? '') >= monthStart
  return r.group === c
}

export default function RequestsBoard({ tab, initialCard }: { tab: ReqTab; initialCard: string | null }) {
  const canWrite = useCanEdit('orders')   // 조회 계정에는 전환 · 회신 · 재요청을 숨긴다
  const router = useRouter()
  const [rows, setRows] = useState<ReqListRow[] | null>(null)
  const [counts, setCounts] = useState<{ inbox: number; outbox: number }>({ inbox: 0, outbox: 0 })
  const [error, setError] = useState<string | null>(null)
  const [card, setCard] = useState<Card | null>(CARDS[tab].some(c => c.key === initialCard) ? initialCard as Card : null)
  const [q, setQ] = useState('')

  const load = useCallback(async () => {
    const res = await fetch(`/api/orders-portal/order-requests?tab=${tab}`, { cache: 'no-store' })
    const j = await res.json().catch(() => ({}))
    if (!res.ok) { setError(j.error ?? '조회 실패'); setRows([]); return }
    setError(null); setRows(j.rows ?? []); setCounts(j.counts ?? { inbox: 0, outbox: 0 })
  }, [tab])
  useEffect(() => { load() }, [load])
  useNotifRefresh(load)

  const monthStart = today().slice(0, 8) + '01'
  const cardCount = useMemo(() => {
    const m = {} as Record<Card, number>
    for (const c of CARDS[tab]) m[c.key] = (rows ?? []).filter(r => inCard(r, c.key, monthStart)).length
    return m
  }, [rows, tab, monthStart])
  // 카드를 고르지 않았으면 할 일이 있는 첫 카드, 없으면 전체
  const active: Card = card ?? DEFAULT_ORDER[tab].find(c => cardCount[c] > 0) ?? 'all'

  const shown = useMemo(() => {
    const terms = q.trim().toLowerCase().split(/\s+/).filter(Boolean)
    return (rows ?? []).filter(r => inCard(r, active, monthStart)).filter(r => !terms.length || terms.every(t =>
      [r.bank_name, r.branch_name, r.manager_name, r.item_name, r.request_memo, r.last_memo, r.requester_name, r.assignee_name, ...r.orders.map(o => o.order_no)]
        .some(v => String(v ?? '').toLowerCase().includes(t))))
  }, [rows, active, q, monthStart])

  const inbox = tab === 'inbox'
  const tabLabel = (label: string, n: number) => n > 0 ? `${label} (${n})` : label
  return (
    <div>
      <PageHeader title="주문 진행 요청"
        desc="상담일지에서 주고받은 주문 진행 요청입니다. 한 요청이 한 줄입니다. 새 요청은 상담일지 목록의 '요청' 버튼으로 보냅니다."
        actions={<a href="/orders/consultations" className={btnCls('secondary', 'md')}>상담일지로</a>} />
      <PageTabs className="mb-1" active={tab} tabs={[
        { key: 'inbox', label: tabLabel('내가 받은', counts.inbox), href: '/orders/requests' },
        { key: 'outbox', label: tabLabel('내가 보낸', counts.outbox), href: '/orders/requests?tab=outbox' },
      ]} />

      <KpiGrid cols={CARDS[tab].length as 4 | 5}>
        {CARDS[tab].map(c => (
          <KpiCard key={c.key} label={c.label} value={rows ? cardCount[c.key] : '-'}
            tone={c.tone && cardCount[c.key] ? c.tone : 'default'}
            active={active === c.key} onClick={() => setCard(c.key)} />
        ))}
      </KpiGrid>

      <div className="flex items-center gap-2 my-2.5">
        <input value={q} onChange={e => setQ(e.target.value)}
          placeholder="검색 — 업체 · 지점 · 담당자 · 상품명 · 메모 · 직원 · 주문번호 (띄어쓰기로 여러 조건)"
          className={fieldBox({ noWidth: true, extra: 'flex-1 min-w-[260px] max-w-2xl' })} />
        {q && <button onClick={() => setQ('')} className="text-xs text-slate-600">해제</button>}
      </div>

      {error && <div className="mb-2 px-4 py-2.5 bg-red-50 text-red-700 text-sm rounded-lg">{error}</div>}

      <TableCard>
        {rows === null ? <div className="text-center py-16 text-slate-500">로딩 중...</div> : (
          <table className={`${tbl.table} min-w-[1000px]`}>
            <thead>
              <tr className="border-b border-slate-300">
                <th className={tbl.th}>요청일</th>
                <th className={tbl.th}>{inbox ? '요청자' : '진행자'}</th>
                <th className={tbl.th}>업체(은행) · 지점</th>
                <th className={tbl.th}>담당자</th>
                <th className={tbl.th}>상품</th>
                <th className={tbl.thNum}>판매합계</th>
                <th className={tbl.th}>{inbox ? '요청 메모' : '최근 소식'}</th>
                <th className={tbl.th}>단계</th>
                <th className={tbl.th}>주문</th>
                <th className={tbl.th} />
              </tr>
            </thead>
            <tbody>
              {shown.map(r => {
                const days = r.group === 'requested' ? daysSince(r.requested_at) : null
                const news = r.last_memo || r.last_by
                  ? `${(kstDay(r.last_at) ?? '').slice(5)} ${r.last_by ?? ''}${r.last_memo ? `: ${r.last_memo}` : ''}`.trim()
                  : r.orders.length ? '주문 입력됨' : r.request_memo
                return (
                  <tr key={r.id} className={`${tbl.tr} cursor-pointer`} onClick={() => router.push(`/orders/consultations/${r.id}`)}>
                    <td className={`${tbl.td} tabular-nums whitespace-nowrap`}>
                      {(kstDay(r.requested_at) ?? r.consult_date).slice(5)}
                      {days != null && (
                        <span className={`block text-xs ${days >= 1 ? 'text-red-600 font-semibold' : 'text-slate-600'}`}>{days >= 1 ? `${days}일 지남` : '오늘'}</span>
                      )}
                    </td>
                    <td className={`${tbl.td} whitespace-nowrap`}>{(inbox ? r.requester_name : r.assignee_name) ?? <span className="text-slate-500">{inbox ? '-' : '없음'}</span>}</td>
                    <td className={tbl.td}>
                      <span className="font-semibold">{r.bank_name ?? '-'}</span>
                      {r.branch_name && <span className="block text-xs text-slate-600">{r.branch_name}</span>}
                    </td>
                    <td className={`${tbl.td} whitespace-nowrap`}>{honorify(r.manager_name) || '-'}</td>
                    <td className={tbl.td}>
                      {r.item_name ?? <span className="text-slate-500">품목 없음</span>}
                      {r.item_more > 0 && <span className="block text-xs text-slate-600">외 {r.item_more}개</span>}
                    </td>
                    <td className={tbl.tdNum}>{r.consult_total ? won(r.consult_total) : '-'}</td>
                    <td className={`${tbl.td} text-xs max-w-[260px]`}>{(inbox ? r.request_memo : news) ?? <span className="text-slate-400">-</span>}</td>
                    <td className={tbl.td}>
                      <span className={`inline-block whitespace-nowrap px-1.5 py-0.5 rounded text-xs font-semibold ${GROUP_CLS[r.group]}`}>{r.state_label}</span>
                    </td>
                    <td className={`${tbl.td} text-xs whitespace-nowrap`} onClick={e => e.stopPropagation()}>
                      {r.orders.length ? r.orders.map(o => <div key={o.id}><OrderNoLink id={o.id} no={o.order_no} /></div>) : <span className="text-slate-400">-</span>}
                    </td>
                    <td className={`${tbl.td} whitespace-nowrap`} onClick={e => e.stopPropagation()}>
                      {canWrite && inbox && r.group === 'requested' && r.status === '진행중' && (
                        <button onClick={() => router.push(`/orders/new?consult=${r.id}`)} disabled={!r.master_linked}
                          title={r.master_linked ? '이 상담의 전체 품목이 주문서로 넘어갑니다' : '마스터 미연결 상담은 전환할 수 없습니다 — 요청자에게 연결을 부탁하세요'}
                          className={btnCls('secondary', 'sm', 'text-blue-700')}>주문서로 전환</button>
                      )}
                      {canWrite && inbox && r.group === 'waiting' && r.orders[0] && (
                        <a href={`/orders/${r.orders[0].id}`} className={btnCls('secondary', 'sm')} title="주문 상세의 완료 회신 카드에서 회신합니다">완료 회신</a>
                      )}
                      {canWrite && !inbox && r.group === 'unable' && (
                        <a href={`/orders/consultations/${r.id}`} className={btnCls('secondary', 'sm')} title="상담일지 상세에서 다시 요청 · 요청 취소">다시 요청 · 취소</a>
                      )}
                    </td>
                  </tr>
                )
              })}
              {!shown.length && (
                <tr><td colSpan={10} className="text-center py-12 text-slate-500 text-sm">
                  {rows.length ? '조건에 맞는 요청이 없습니다.' : inbox ? '받은 주문 진행 요청이 없습니다.' : '보낸 주문 진행 요청이 없습니다.'}
                </td></tr>
              )}
            </tbody>
          </table>
        )}
      </TableCard>
      <p className="text-xs text-slate-600 mt-2">
        줄을 누르면 상담일지 상세가 열립니다. 다른 직원에게 전달 · 다시 요청 · 요청 취소는 상세에서 사유와 함께 합니다.
        {inbox ? ' 다른 직원에게 전달한 요청은 이 목록에서 빠집니다.' : ' 요청을 취소하면 이 목록에서 빠집니다.'}
      </p>
    </div>
  )
}
