'use client'

// 결제 진행 요청 입력 (906, 2026-12-07 사용자 확정 — 시안 docs/mockups/업무요청_유형_결제요청_시안.html 2번)
//  주문은 손으로 번호를 치지 않고 검색해서 고른다(오타로 연결이 끊기지 않게). 여러 건을 고르면 합산 결제 요청.
//  요청 금액은 주문마다 미결제 금액(미수 잔액 − 확인 대기 결제 기록)까지 — 넘으면 서버도 막는다.
//  결제 카드는 고객 카드 목록에서 고르거나 새로 등록한다(번호는 요청에 남지 않는다). 수기 결제는 필수, 단말기는 선택, 이체 · 계산서는 없음.
//  칸 바탕: 흰색 = 직접 입력 · 옅은 파랑 = 목록에서 선택 · 회색 = 자동.

import { useEffect, useRef, useState } from 'react'
import Link from 'next/link'
import { Select, badgeCls, fieldBox, labelCls, tbl } from '@/components/ui/kit'
import CardPicker from '@/components/customer-cards/card-picker'
import { OrderNoLink } from '@/components/payments/OrderPreview'
import { PAY_STAGE_CLS, PAY_STAGE_LABEL, type PayStage } from '@/lib/pay-state'
import {
  PAY_REQ_METHODS, PAY_REQ_METHOD_LABEL, PAY_REQ_VAT_LABEL, WR_STATUS_LABEL, payReqIsCard, payReqNeedsCard, payReqNeedsVat,
  type PayReqMethod, type PayReqVat, type WrOrderBrief, type WrStatus,
} from '@/lib/work-requests'

export interface PayReqDraft {
  orders: { brief: WrOrderBrief; amount: string }[]
  method: PayReqMethod
  vat: PayReqVat | ''
  cardId: string | null
}
export const emptyPayReq = (): PayReqDraft => ({ orders: [], method: PAY_REQ_METHODS[0], vat: '', cardId: null })
const num = (s: string) => Number(String(s).replace(/[^\d]/g, '')) || 0
const won = (n: number) => n.toLocaleString('ko-KR')
export const payReqTotal = (d: PayReqDraft) => d.orders.reduce((s, o) => s + num(o.amount), 0)

// 저장 전 화면 검사 — 문제가 있으면 문구, 없으면 null (같은 검사를 서버가 다시 한다)
export function payReqProblem(d: PayReqDraft): string | null {
  if (!d.orders.length) return '결제할 주문을 고르세요.'
  for (const o of d.orders) {
    const a = num(o.amount)
    if (a <= 0) return `주문 ${o.brief.order_no ?? ''}의 요청 금액을 입력하세요.`
    if (a > o.brief.unpaid) return `주문 ${o.brief.order_no ?? ''}의 미결제 금액은 ${won(o.brief.unpaid)}원입니다. 그보다 크게 요청할 수 없습니다.`
  }
  if (payReqNeedsVat(d.method) && !d.vat) return '과세 구분(과세 · 면세)을 고르세요.'
  if (payReqNeedsCard(d.method) && !d.cardId) return '수기 결제는 결제 카드를 골라야 합니다. 목록에서 고르거나 "새 카드 입력"으로 등록하세요.'
  return null
}
// 서버로 보낼 모양
export const payReqBody = (d: PayReqDraft) => ({
  method: d.method, vat_kind: payReqNeedsVat(d.method) ? d.vat || null : null,
  orders: d.orders.map(o => ({ id: o.brief.id, amount: num(o.amount) })), card_id: payReqIsCard(d.method) ? d.cardId : null,
})
// 자동 제목 — "결제 진행 — 하나은행 서초지점 2612-0031 · 1,320,000원"
export function payReqTitle(d: PayReqDraft): string {
  if (!d.orders.length) return ''
  const first = d.orders[0].brief
  return `결제 진행 — ${first.where} ${first.order_no ?? ''}${d.orders.length > 1 ? ` 외 ${d.orders.length - 1}건` : ''} · ${won(payReqTotal(d))}원`
}

interface OpenReq { id: string; title: string; status: string; requester: string | null; assignees: string[]; order_ids: string[] }

export default function PaymentRequestFields({ value, onChange }: { value: PayReqDraft; onChange: (d: PayReqDraft) => void }) {
  const [q, setQ] = useState('')
  const [hits, setHits] = useState<WrOrderBrief[] | null>(null)
  const [searching, setSearching] = useState(false)
  const [err, setErr] = useState<string | null>(null)
  const [openReqs, setOpenReqs] = useState<OpenReq[]>([])
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const valueRef = useRef(value); valueRef.current = value
  const set = (patch: Partial<PayReqDraft>) => onChange({ ...valueRef.current, ...patch })

  // 검색 — 입력이 멈추면 조회
  useEffect(() => {
    if (timer.current) clearTimeout(timer.current)
    const text = q.trim()
    if (text.length < 2) { setHits(null); return }
    timer.current = setTimeout(async () => {
      setSearching(true)
      const res = await fetch(`/api/work-requests/orders?q=${encodeURIComponent(text)}`, { cache: 'no-store' })
      const json = await res.json().catch(() => ({}))
      setSearching(false)
      if (!res.ok) { setErr(json.error ?? '주문 검색 실패'); setHits([]); return }
      setErr(null); setHits(json.orders ?? [])
    }, 300)
    return () => { if (timer.current) clearTimeout(timer.current) }
  }, [q])

  // 고른 주문에 이미 열려 있는 결제 진행 요청 (겹쳐 보내지 않게 안내)
  const pickedIds = value.orders.map(o => o.brief.id).join(',')
  useEffect(() => {
    if (!pickedIds) { setOpenReqs([]); return }
    let alive = true
    fetch(`/api/work-requests/orders?open=${pickedIds}`, { cache: 'no-store' }).then(r => r.ok ? r.json() : null)
      .then(j => { if (alive) setOpenReqs(j?.requests ?? []) }).catch(() => null)
    return () => { alive = false }
  }, [pickedIds])

  const add = (b: WrOrderBrief) => {
    if (value.orders.some(o => o.brief.id === b.id) || b.unpaid <= 0) return
    const first = value.orders.length === 0
    // 첫 주문의 결제 카드(주문서에서 골라 둔 카드)를 미리 채운다
    set({ orders: [...value.orders, { brief: b, amount: String(b.unpaid) }], ...(first && !value.cardId && b.card_id ? { cardId: b.card_id } : {}) })
    setQ(''); setHits(null)
  }
  const remove = (id: string) => set({ orders: value.orders.filter(o => o.brief.id !== id) })
  const setAmount = (id: string, v: string) => set({ orders: value.orders.map(o => o.brief.id === id ? { ...o, amount: v.replace(/[^\d]/g, '') } : o) })

  const first = value.orders[0]?.brief ?? null
  const total = payReqTotal(value)
  const stage = (s: string | null) => s ? <span className={`inline-block px-2 py-px rounded text-xs font-bold whitespace-nowrap ${PAY_STAGE_CLS[s as PayStage] ?? ''}`}>{PAY_STAGE_LABEL[s as PayStage] ?? s}</span> : null
  const mixedVendor = value.orders.some(o => o.brief.vendor_id !== first?.vendor_id)

  return (
    <div className="space-y-4">
      <div>
        <span className={labelCls}>주문 <span className="text-red-500">*</span> <span className="font-normal text-slate-500">— 주문번호 · 은행 · 지점 · 고객명으로 검색, 여러 건 합산 가능</span></span>
        <div className="relative">
          <input value={q} onChange={e => setQ(e.target.value)} placeholder="예: 하나은행 서초, 2612-0031"
            onKeyDown={e => { if (e.key === 'Enter') { e.preventDefault(); const c = hits?.find(h => h.unpaid > 0 && !value.orders.some(o => o.brief.id === h.id)); if (c) add(c) } if (e.key === 'Escape') { setQ(''); setHits(null) } }}
            className={fieldBox({ kind: 'pick' })} />
          {hits !== null && (
            <ul className="absolute z-10 left-0 right-0 mt-1 bg-white border border-slate-300 rounded-lg shadow-lg max-h-72 overflow-auto text-sm">
              {hits.length === 0 && <li className="px-3 py-2 text-slate-500">{searching ? '찾는 중…' : '맞는 주문이 없습니다 (취소된 주문은 나오지 않습니다).'}</li>}
              {hits.map(h => {
                const taken = value.orders.some(o => o.brief.id === h.id), blocked = h.unpaid <= 0
                return (
                  <li key={h.id}>
                    <button type="button" disabled={taken || blocked} onClick={() => add(h)}
                      title={blocked ? '미결제 금액이 없는 주문은 고를 수 없습니다 (수금 완료이거나 이미 전액 기록됨)' : taken ? '이미 골랐습니다' : undefined}
                      className="w-full text-left px-3 py-1.5 hover:bg-blue-50 flex items-center gap-2 disabled:opacity-50 disabled:hover:bg-white">
                      <span className="font-semibold tabular-nums text-slate-900">{h.order_no ?? '-'}</span>
                      <span className="truncate text-slate-800">{h.where}{h.contact ? ` · ${h.contact}` : ''}</span>
                      <span className="text-xs text-slate-500 tabular-nums">{(h.order_date ?? '').slice(5)}</span>
                      <span className="ml-auto flex items-center gap-2">{stage(h.stage)}<b className="tabular-nums">{won(h.unpaid)}</b></span>
                    </button>
                  </li>
                )
              })}
            </ul>
          )}
        </div>
        {err && <p className="mt-1 text-xs text-red-700">{err}</p>}

        {value.orders.length > 0 && (
          <div className="mt-2 border border-slate-300 rounded-lg overflow-x-auto">
            <table className={tbl.table}>
              <thead><tr>
                <th className={tbl.th}>주문번호</th><th className={tbl.th}>주문처 · 고객</th><th className={tbl.thNum}>청구 금액</th>
                <th className={tbl.thNum}>미결제</th><th className={tbl.th}>결제 상태</th><th className={tbl.thNum}>요청 금액</th><th className={tbl.th}></th>
              </tr></thead>
              <tbody>
                {value.orders.map(o => {
                  const over = num(o.amount) > o.brief.unpaid
                  return (
                    <tr key={o.brief.id} className="border-t border-slate-200">
                      <td className="px-3 py-2 whitespace-nowrap"><OrderNoLink id={o.brief.id} no={o.brief.order_no} /></td>
                      <td className="px-3 py-2">{o.brief.where}{o.brief.contact ? <span className="text-slate-600"> · {o.brief.contact}</span> : null}</td>
                      <td className={tbl.tdNum}>{won(o.brief.billable)}</td>
                      <td className={tbl.tdNum} title={o.brief.pending > 0 ? `미수 잔액 ${won(o.brief.outstanding)}원 중 ${won(o.brief.pending)}원은 이미 결제 기록이 있습니다` : undefined}>
                        <b>{won(o.brief.unpaid)}</b>{o.brief.pending > 0 && <span className="block text-xs text-slate-500">기록됨 {won(o.brief.pending)}</span>}
                      </td>
                      <td className="px-3 py-2">{stage(o.brief.stage)}</td>
                      <td className="px-3 py-1.5 text-right">
                        <input value={num(o.amount) ? won(num(o.amount)) : ''} onChange={e => setAmount(o.brief.id, e.target.value)} inputMode="numeric"
                          className={fieldBox({ size: 'sm', noWidth: true, invalid: over || num(o.amount) <= 0, extra: 'w-28 text-right tabular-nums' })} />
                      </td>
                      <td className="px-2 py-2 text-right whitespace-nowrap"><button type="button" onClick={() => remove(o.brief.id)} className="text-xs text-slate-600 underline hover:text-slate-900">빼기</button></td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
            <div className="flex flex-wrap gap-x-5 gap-y-1 px-3 py-2 bg-slate-100 text-sm border-t border-slate-200">
              <span>선택 <b>{value.orders.length}</b>건</span>
              <span>미결제 합계 <b className="tabular-nums">{won(value.orders.reduce((s, o) => s + o.brief.unpaid, 0))}</b>원</span>
              <span>요청 금액 <b className="tabular-nums">{won(total)}</b>원</span>
            </div>
          </div>
        )}
        {value.orders.some(o => num(o.amount) > o.brief.unpaid) && <p className="mt-1 text-xs text-red-700">요청 금액은 미결제 금액보다 크게 넣을 수 없습니다.</p>}
        {mixedVendor && <p className="mt-1 text-xs text-amber-700">주문처가 다른 주문이 섞여 있습니다. 결제 기록은 같은 매출처 · 청구처의 주문끼리만 한 번에 묶을 수 있어, 받은 사람이 나눠 기록해야 할 수 있습니다.</p>}
        {openReqs.length > 0 && (
          <div className="mt-2 px-3 py-2 rounded-lg bg-amber-50 border border-amber-200 text-xs text-amber-800">
            <b>이미 열려 있는 결제 진행 요청이 있습니다.</b> 겹치지 않는지 확인하세요.
            <ul className="mt-1 space-y-0.5">
              {openReqs.map(r => <li key={r.id}><Link href={`/me/requests/${r.id}`} target="_blank" className="underline">{r.title}</Link> — {r.requester ?? ''} → {r.assignees.join(' · ') || '담당자'} ({WR_STATUS_LABEL[r.status as WrStatus] ?? r.status})</li>)}
            </ul>
          </div>
        )}
      </div>

      <div className="grid gap-4 sm:grid-cols-2">
        <div>
          <span className={labelCls}>결제 방식 <span className="text-red-500">*</span></span>
          <Select kind="pick" value={value.method} onChange={e => { const m = e.target.value as PayReqMethod; set({ method: m, ...(payReqNeedsVat(m) ? {} : { vat: '' }), ...(payReqIsCard(m) ? {} : { cardId: null }) }) }}>
            {PAY_REQ_METHODS.map(m => <option key={m} value={m}>{PAY_REQ_METHOD_LABEL[m]}</option>)}
          </Select>
        </div>
        {payReqNeedsVat(value.method) && (
          <div>
            <span className={labelCls}>과세 구분 <span className="text-red-500">*</span></span>
            <Select kind="pick" value={value.vat} onChange={e => set({ vat: e.target.value as PayReqVat | '' })}>
              <option value="">고르세요</option>
              {(Object.keys(PAY_REQ_VAT_LABEL) as PayReqVat[]).map(v => <option key={v} value={v}>{PAY_REQ_VAT_LABEL[v]}</option>)}
            </Select>
          </div>
        )}
      </div>

      {payReqIsCard(value.method) && (
        <div>
          <span className={labelCls}>결제 카드 {payReqNeedsCard(value.method) ? <span className="text-red-500">*</span> : <span className="font-normal text-slate-500">(선택)</span>}
            <span className="font-normal text-slate-500"> — 고객 카드 목록에서 고르거나 새 카드 입력. 번호는 요청에 남지 않습니다</span></span>
          {first ? (
            <CardPicker vendorId={first.vendor_id} contactId={first.contact_id} value={value.cardId} onChange={id => set({ cardId: id })} from="order" />
          ) : (
            <Select kind="pick" disabled><option>주문을 먼저 고르세요</option></Select>
          )}
          {!payReqNeedsCard(value.method) && <p className="mt-1 text-xs text-slate-500">단말기 결제는 고객 실물 카드로 하므로 비워 둘 수 있습니다.</p>}
        </div>
      )}
      <p className={badgeCls('gray', 'font-normal whitespace-normal')}>받은 사람은 이 요청에서 주문으로 바로 들어가 결제 기록을 남깁니다. 요청 금액만큼 기록되면 자동으로 처리 보고가 되고, 완료 확정은 요청자가 합니다.</p>
    </div>
  )
}
