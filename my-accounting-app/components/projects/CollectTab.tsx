'use client'

// 프로젝트 상세 › 수금 현황 (시안 docs/mockups/프로젝트_유형_명단_시안.html 5절, 2026-12-10 사용자 "제안대로 진행" — 마이그레이션 없음)
// 연결 주문을 매출처(지점)별로 묶는다. 숫자는 기존 미수 · 결제 상태 계산 그대로(여기서 입력하지 않음).
// 보이는 사람: 고객 의뢰 프로젝트 + 주문 · 발주 조회 권한자(탭 자체를 숨김 — ProjectDetail).

import { Fragment, useCallback, useEffect, useMemo, useState } from 'react'
import { Chip, KpiCard, KpiGrid, TableCard, tbl } from '@/components/ui/kit'
import { OrderNoLink } from '@/components/payments/OrderPreview'
import { useNotifRefresh } from '@/lib/use-notif-refresh'
import { PAY_STAGE_CLS, PAY_STAGE_LABEL, combinePayStages, type PayStage } from '@/lib/pay-state'

interface O { id: string; order_no: string; order_date: string | null; vendor_id: string | null; vendor_name: string; billable: number; received: number; outstanding: number; pending: number; stage: PayStage | null; last_contact: string | null }
interface Res { orders: O[]; staff: Record<string, string[]>; myVendorIds: string[]; canceled?: number }
type F = 'due' | 'all' | 'mine'
const won = (n: number) => n.toLocaleString('ko-KR')

export default function CollectTab({ d }: { d: { project: { id: string } } }) {
  const [r, setR] = useState<Res | null>(null)
  const [err, setErr] = useState<string | null>(null)
  const [f, setF] = useState<F>('due')
  const [open, setOpen] = useState<Set<string>>(new Set())
  const load = useCallback(async () => {
    const res = await fetch(`/api/me/projects/${d.project.id}/collect`)
    const j = await res.json().catch(() => ({}))
    if (!res.ok) { setErr(j.error ?? '조회 실패'); return }
    setErr(null); setR(j)
  }, [d.project.id])
  useEffect(() => { load() }, [load])
  useNotifRefresh(load)

  const groups = useMemo(() => {
    const m = new Map<string, { key: string; vendor_id: string | null; name: string; orders: O[] }>()
    for (const o of r?.orders ?? []) {
      const k = o.vendor_id ?? `n:${o.vendor_name}`
      const g = m.get(k) ?? { key: k, vendor_id: o.vendor_id, name: o.vendor_name, orders: [] }
      g.orders.push(o); m.set(k, g)
    }
    return Array.from(m.values()).map(g => ({
      ...g,
      billable: g.orders.reduce((s, o) => s + o.billable, 0),
      received: g.orders.reduce((s, o) => s + o.received, 0),
      outstanding: g.orders.reduce((s, o) => s + o.outstanding, 0),
      pending: g.orders.reduce((s, o) => s + o.pending, 0),
      stage: combinePayStages(g.orders.map(o => o.stage).filter((x): x is PayStage => !!x)),
      last: g.orders.map(o => o.last_contact).filter(Boolean).sort().reverse()[0] ?? null,
      staff: g.vendor_id ? r?.staff[g.vendor_id] ?? [] : [],
      mine: !!g.vendor_id && (r?.myVendorIds ?? []).includes(g.vendor_id),
    })).sort((a, b) => b.outstanding - a.outstanding || a.name.localeCompare(b.name, 'ko'))
  }, [r])

  if (err) return <div className="px-3 py-2 bg-red-50 text-red-700 text-sm rounded-lg">{err}</div>
  if (!r) return <div className={tbl.empty}>불러오는 중...</div>
  if (!r.orders.length) return <div className={tbl.empty}>연결된 주문이 없습니다. 금액 탭에서 주문을 연결하거나, 주문 화면의 “프로젝트” 칸에서 이 프로젝트를 고르면 지점별 수금 현황이 여기에 모입니다.</div>

  const sum = (k: 'billable' | 'received' | 'outstanding' | 'pending') => groups.reduce((s, g) => s + g[k], 0)
  const dueCount = groups.filter(g => g.outstanding > 0).length
  const shown = groups.filter(g => f === 'all' || (f === 'due' ? g.outstanding > 0 : g.mine))
  const toggle = (k: string) => setOpen(s => { const n = new Set(s); if (n.has(k)) n.delete(k); else n.add(k); return n })

  return (
    <div>
      <KpiGrid cols={4}>
        <KpiCard label="청구 금액" value={won(sum('billable'))} sub={`연결 주문 ${r.orders.length}건 · 지점 ${groups.length}곳${r.canceled ? ` (취소 ${r.canceled}건 제외)` : ''}`} />
        <KpiCard label="받은 돈" value={won(sum('received'))} tone="green" sub="결제 확인에서 확정된 것" />
        <KpiCard label="미수" value={won(sum('outstanding'))} tone={sum('outstanding') ? 'red' : 'default'} sub={`지점 ${dueCount}곳`} active={f === 'due'} onClick={() => setF('due')} />
        <KpiCard label="기록만 있고 확인 전" value={won(sum('pending'))} tone={sum('pending') ? 'amber' : 'default'} sub="결제 기록 → 결제 확인 대기" />
      </KpiGrid>
      <div className="flex flex-wrap items-center gap-1.5 mb-2">
        <Chip on={f === 'due'} count={dueCount} onClick={() => setF('due')}>미수 있는 지점</Chip>
        <Chip on={f === 'all'} count={groups.length} onClick={() => setF('all')}>전체</Chip>
        <Chip on={f === 'mine'} count={groups.filter(g => g.mine).length} onClick={() => setF('mine')}>내 담당 지점</Chip>
        <a href="/payments?tab=guide" className="ml-auto text-sm text-slate-700 underline">결제 안내 대상(연락 기록)으로</a>
      </div>
      <TableCard>
        <table className={`${tbl.table} min-w-[960px]`}>
          <thead><tr>
            <th className={tbl.th}>매출처(지점)</th><th className={tbl.th}>지점 담당</th><th className={tbl.thNum}>주문</th>
            <th className={tbl.thNum}>청구 금액</th><th className={tbl.thNum}>받은 돈</th><th className={tbl.thNum}>미수</th>
            <th className={tbl.th}>결제 상태</th><th className={tbl.th}>최근 결제 안내</th>
          </tr></thead>
          <tbody>
            {shown.map(g => (
              <Fragment key={g.key}>
                <tr className={`${tbl.tr} cursor-pointer`} onClick={() => toggle(g.key)}>
                  <td className={tbl.td}><span className={tbl.name}>{g.name}</span><span className={tbl.sub}>{open.has(g.key) ? '주문 접기' : '눌러서 주문 보기'}</span></td>
                  <td className={`${tbl.td} whitespace-nowrap`}>{g.staff.join(' · ') || <span className="text-slate-400">-</span>}</td>
                  <td className={tbl.tdNum}>{g.orders.length}</td>
                  <td className={tbl.tdNum}>{won(g.billable)}</td>
                  <td className={tbl.tdNum}>{won(g.received)}</td>
                  <td className={`${tbl.tdNum} ${g.outstanding ? tbl.neg : ''}`}>{won(g.outstanding)}</td>
                  <td className={tbl.td}>{g.stage && <span className={`inline-block px-2 py-px rounded text-xs font-bold ${PAY_STAGE_CLS[g.stage]}`}>{PAY_STAGE_LABEL[g.stage]}</span>}</td>
                  <td className={`${tbl.td} whitespace-nowrap`}>{g.last ?? <span className="text-slate-400">-</span>}</td>
                </tr>
                {open.has(g.key) && g.orders.map(o => (
                  <tr key={o.id} className="border-b border-slate-200 bg-slate-50 text-sm">
                    <td className={`${tbl.td} pl-8`} colSpan={2}><OrderNoLink id={o.id} no={o.order_no} /> <span className="text-xs text-slate-600">{o.order_date ?? ''}</span></td>
                    <td className={tbl.tdNum}></td>
                    <td className={tbl.tdNum}>{won(o.billable)}</td>
                    <td className={tbl.tdNum}>{won(o.received)}</td>
                    <td className={`${tbl.tdNum} ${o.outstanding ? tbl.neg : ''}`}>{won(o.outstanding)}</td>
                    <td className={tbl.td}>{o.stage && <span className={`inline-block px-2 py-px rounded text-xs font-bold ${PAY_STAGE_CLS[o.stage]}`}>{PAY_STAGE_LABEL[o.stage]}</span>}</td>
                    <td className={`${tbl.td} whitespace-nowrap`}>{o.last_contact ?? ''}</td>
                  </tr>
                ))}
              </Fragment>
            ))}
            {!shown.length && <tr><td colSpan={8} className={tbl.empty}>{f === 'due' ? '미수 있는 지점이 없습니다.' : '조건에 맞는 지점이 없습니다.'}</td></tr>}
          </tbody>
        </table>
      </TableCard>
      <p className="mt-2 text-xs text-slate-600">숫자는 주문의 미수 계산(청구 금액 · 결제 확인 확정분)을 그대로 씁니다 — 여기서 입력하지 않습니다. 결제 기록은 주문 상세, 확정은 결제 확인, 연락 기록은 결제 확인 › 결제 안내 대상에서 합니다.</p>
    </div>
  )
}
