'use client'

// 결제 진행 요청 — 받은 사람 화면의 주문 요약 카드 (906, 2026-12-07 — 시안 docs/mockups/업무요청_유형_결제요청_시안.html 4 · 5번)
//  주문으로 바로 들어가고("주문 열기"), "결제 기록 입력"은 요청 내용이 미리 채워진 결제 기록 입력 칸을 연다(주문 상세 ?payreq=).
//  금액 · 결제 상태는 지금 기준. 결제 카드는 어느 카드인지만 — 번호는 카드 정보 전체 보기 계정만, 열람 기록을 남기고 30초 동안 보인다.
//  연결된 결제 기록 = 담당자가 요청을 받은 뒤 이 주문에 저장한 기록. 요청 금액만큼 기록되면 서버가 자동으로 처리 보고한다.

import { useEffect, useRef, useState } from 'react'
import Link from 'next/link'
import { btnCls, tbl } from '@/components/ui/kit'
import { OrderNoLink } from '@/components/payments/OrderPreview'
import { PAY_STAGE_CLS, PAY_STAGE_HINT, PAY_STAGE_LABEL, type PayStage } from '@/lib/pay-state'
import { OPEN_STATUSES, fmtDT, payReqLine, type WrOrderBrief, type WrPayLink, type WrRow } from '@/lib/work-requests'

export interface PaymentPanelData {
  orders: WrOrderBrief[]
  card: { id: string; line: string; has_number: boolean; can_reveal: boolean } | null
  card_view: 'none' | 'masked' | 'full'
  links: WrPayLink[]
  linked_total: number
}
const won = (n: number) => n.toLocaleString('ko-KR')
const METHOD: Record<string, string> = { card: '카드결제', transfer: '계좌이체', invoice: '계산서 발행' }

export default function PaymentRequestPanel({ row, data, canRecord }: { row: WrRow; data: PaymentPanelData; canRecord: boolean }) {
  const [shown, setShown] = useState<{ number: string | null; expiry: string | null } | null>(null)
  const [revealErr, setRevealErr] = useState<string | null>(null)
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null)
  useEffect(() => () => { if (timer.current) clearTimeout(timer.current) }, [])
  const reveal = async () => {
    if (!data.card) return
    if (shown) { setShown(null); return }
    const res = await fetch(`/api/orders-portal/cards?reveal=${data.card.id}&screen=request`, { cache: 'no-store' })
    const json = await res.json().catch(() => ({}))
    if (!res.ok) { setRevealErr(json.error ?? '번호 보기 실패'); return }
    setRevealErr(null); setShown({ number: json.number ?? null, expiry: json.expiry ?? null })
    if (timer.current) clearTimeout(timer.current)
    timer.current = setTimeout(() => setShown(null), 30_000)
  }

  const p = row.payload
  if (!p) return null
  const open = OPEN_STATUSES.includes(row.status)
  const first = data.orders.find(o => !o.canceled && o.unpaid > 0) ?? data.orders[0] ?? null
  const need = p.amount, got = data.linked_total
  const stage = (s: string | null) => s ? <span title={PAY_STAGE_HINT[s as PayStage]} className={`inline-block px-2 py-px rounded text-xs font-bold whitespace-nowrap ${PAY_STAGE_CLS[s as PayStage] ?? ''}`}>{PAY_STAGE_LABEL[s as PayStage] ?? s}</span> : null

  return (
    <div className="mt-4 bg-white border border-slate-300 rounded-xl overflow-hidden">
      <div className="flex items-center gap-2 flex-wrap px-4 py-2.5 bg-slate-100 border-b border-slate-300">
        <h2 className="text-sm font-bold text-slate-900">연결된 주문</h2>
        <span className="text-xs text-slate-600">{data.orders.length}건 · 금액과 결제 상태는 지금 기준</span>
        <span className="ml-auto flex items-center gap-1.5">
          {first && <Link href={`/orders/${first.id}`} className={btnCls('secondary', 'sm')}>주문 열기 →</Link>}
          {first && open && canRecord && first.unpaid > 0 && <Link href={`/orders/${first.id}?payreq=${row.id}`} className={btnCls('primary', 'sm')} title="주문 상세의 결제 기록 입력 칸을 요청 내용으로 미리 채워 엽니다">결제 기록 입력</Link>}
        </span>
      </div>
      <div className="overflow-x-auto">
        <table className={tbl.table}>
          <thead><tr>
            <th className={tbl.th}>주문번호</th><th className={tbl.th}>주문처 · 고객</th><th className={tbl.th}>주문일</th>
            <th className={tbl.thNum}>청구 금액</th><th className={tbl.thNum}>미결제</th><th className={tbl.th}>결제 상태</th><th className={tbl.thNum}>요청 금액</th><th className={tbl.th}></th>
          </tr></thead>
          <tbody>
            {data.orders.length === 0 && <tr><td colSpan={8} className="px-3 py-4 text-sm text-slate-500">연결된 주문을 찾을 수 없습니다(주문이 삭제됐을 수 있습니다).</td></tr>}
            {data.orders.map(o => (
              <tr key={o.id} className="border-t border-slate-200">
                <td className="px-3 py-2 whitespace-nowrap"><OrderNoLink id={o.id} no={o.order_no} />{o.canceled && <span className="ml-1 text-xs text-red-700">취소됨</span>}</td>
                <td className="px-3 py-2">{o.where}{o.contact ? <span className="text-slate-600"> · {o.contact}</span> : null}</td>
                <td className="px-3 py-2 whitespace-nowrap tabular-nums text-slate-700">{(o.order_date ?? '').slice(5)}</td>
                <td className={tbl.tdNum}>{won(o.billable)}</td>
                <td className={tbl.tdNum} title={o.pending > 0 ? `미수 잔액 ${won(o.outstanding)}원 중 ${won(o.pending)}원은 결제 기록이 있습니다(매칭 대기)` : undefined}><b>{won(o.unpaid)}</b></td>
                <td className="px-3 py-2">{stage(o.stage)}</td>
                <td className={tbl.tdNum}>{o.requested != null ? won(o.requested) : '-'}</td>
                <td className="px-3 py-2 text-right whitespace-nowrap">
                  <Link href={`/orders/${o.id}`} className="text-xs text-blue-700 underline">열기</Link>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1.5 px-4 py-3 text-sm border-t border-slate-200">
        <dt className="text-slate-600">요청 내용</dt>
        <dd className="font-semibold text-slate-900">{payReqLine(p)}</dd>
        {(p.method === 'card_manual' || p.method === 'card_terminal') && (<>
          <dt className="text-slate-600">결제 카드</dt>
          <dd className="text-slate-900">
            {data.card ? (
              <span className="flex items-center gap-2 flex-wrap">
                <span className="font-semibold">{data.card.line}</span>
                {data.card.can_reveal
                  ? <button type="button" onClick={reveal} className={btnCls('secondary', 'sm')} title="열람 기록이 남습니다 · 30초 뒤 다시 가려집니다">{shown ? '번호 가리기' : '번호 보기'}</button>
                  : data.card.has_number && <span className="text-xs text-slate-500">전체 번호는 카드 정보 보기가 전체인 계정만 볼 수 있습니다</span>}
                {shown && <span className="font-mono text-slate-900">{shown.number}{shown.expiry ? ` · ${shown.expiry}` : ''}</span>}
                {revealErr && <span className="text-xs text-red-700">{revealErr}</span>}
              </span>
            ) : <span className="text-slate-600">고르지 않음 — 결제할 때 고객에게 받거나 결제 기록에서 고릅니다</span>}
          </dd>
        </>)}
        <dt className="text-slate-600">결제 기록</dt>
        <dd>
          {data.links.length === 0 ? (
            <span className="text-slate-600">아직 없습니다{open ? ' — 담당자가 이 주문에 결제 기록을 저장하면 여기에 연결됩니다' : ''}</span>
          ) : (
            <div className={`rounded-lg border px-3 py-2 ${got >= need ? 'bg-emerald-50 border-emerald-200' : 'bg-amber-50 border-amber-200'}`}>
              <p className={`text-xs font-bold ${got >= need ? 'text-emerald-800' : 'text-amber-800'}`}>
                {got >= need ? '결제 기록 입력됨' : '일부 결제 기록됨'} — <span className="tabular-nums">{won(got)} / {won(need)}원</span>
              </p>
              <ul className="mt-1 space-y-0.5 text-xs text-slate-800">
                {data.links.map(l => (
                  <li key={`${l.record_id}:${l.order_id}`} className="tabular-nums">
                    {fmtDT(l.at)} {l.by ?? ''} · {METHOD[l.method] ?? l.method}{l.kind ? `(${l.kind})` : ''} · {won(l.amount)}원 · {l.clue} · {l.confirmed ? '매칭 완료' : '매칭 대기'}
                  </li>
                ))}
              </ul>
            </div>
          )}
        </dd>
      </dl>
    </div>
  )
}
