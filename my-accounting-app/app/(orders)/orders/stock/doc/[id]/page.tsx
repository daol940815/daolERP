'use client'

// 선매입 문서 상세 (재고 관리 트랙, 2026-12-07 — docs/inventory-track.md "선매입 입력 방식 변경")
// 품목 · 남은 재고 · 발주(주문 상세와 같은 발주 칸) · 이 문서 재고를 쓴 고객 주문. 수정은 발주서 만들기 전에만, 취소는 사유 필수.

import { useCallback, useEffect, useState } from 'react'
import Link from 'next/link'
import { useParams, useRouter } from 'next/navigation'
import { Badge, Button, Card, Input, Page, PageHeader, SectionTitle, TableCard, tbl } from '@/components/ui/kit'
import { Modal } from '@/components/ui/modal'
import PurchaseSection from '../../../[id]/purchase-section'
import StockDocDialog, { type StockDocDraft } from '../../stock-doc-dialog'
import { shipText, type ShipInput } from '@/lib/ship-address'
import { orderHref } from '@/lib/stock-doc-no'

const won = (n: number | null | undefined) => Math.round(Number(n) || 0).toLocaleString('ko-KR')
type Row = Record<string, unknown>

export default function StockDocPage() {
  const { id } = useParams<{ id: string }>()
  const router = useRouter()
  const [d, setD] = useState<{ order: Row; items: Row[]; remaining: Record<string, { remaining: number; used: number; unit_cost: number }>;
    uses: { order_id: string | null; order_no: string | null; customer: string; date: string; item_name: string; quantity: number; amount: number }[];
    po_active: string | null; today: string; can_edit: boolean
    cancel_check: { pos: { id: string; po_no: string; sent: boolean }[]; users: { order_id: string; order_no: string; customer: string; quantity: number }[] } } | null>(null)
  const [canceling, setCanceling] = useState(false)   // 취소 창
  const [cReason, setCReason] = useState('')
  const [cPos, setCPos] = useState(false)
  const [err, setErr] = useState<string | null>(null)
  const [editing, setEditing] = useState(false)
  const [notice, setNotice] = useState<string | null>(null)   // [선매입으로 발주]에서 넘어왔을 때 안내
  useEffect(() => {
    try { const m = sessionStorage.getItem('daol:stock-use-notice'); if (m) { setNotice(m); sessionStorage.removeItem('daol:stock-use-notice') } } catch { /* 생략 */ }
  }, [])

  const load = useCallback(async () => {
    setErr(null)
    const r = await fetch(`/api/stock/docs/${id}`)
    const j = await r.json()
    if (!r.ok) { setErr(j.error ?? '조회 실패'); return }
    setD(j)
  }, [id])
  useEffect(() => { load() }, [load])

  if (err && !d) return <Page><div className="px-4 py-3 bg-red-50 text-red-700 text-sm rounded-lg">{err}</div></Page>
  if (!d) return <Page><div className="py-16 text-center text-slate-600">불러오는 중...</div></Page>

  const o = d.order
  const canceled = !!o.canceled_at
  const active = d.items.filter(it => !it.is_canceled)
  const vendor = String(active[0]?.purchase_vendor_name ?? '-')
  const total = active.reduce((s, it) => s + (Number(it.purchase_total) || 0), 0)
  const remainAll = active.reduce((s, it) => s + (d.remaining[it.id as string]?.remaining ?? 0), 0)

  // 문서 취소 (2026-12-08): 고객 주문이 쓴 재고가 있으면 막고, 살아 있는 발주서는 체크하면 함께 취소
  const cancel = async () => {
    const r = await fetch(`/api/stock/docs/${id}?reason=${encodeURIComponent(cReason.trim())}${cPos ? '&cancel_pos=1' : ''}`, { method: 'DELETE' })
    const j = await r.json()
    if (!r.ok) { setErr(j.error ?? '취소 실패'); setCanceling(false); return }
    setCanceling(false); setErr(null); load()
  }
  const draft: StockDocDraft = {
    order_date: String(o.order_date), memo: String(o.memo ?? ''),
    ship: { ship_name: (o.ship_name as string) ?? null, ship_phone: (o.ship_phone as string) ?? null, ship_zip: (o.ship_zip as string) ?? null, ship_addr1: (o.ship_addr1 as string) ?? null, ship_addr2: (o.ship_addr2 as string) ?? null },
    items: active.map((it, i) => ({
      key: 10000 + i, product_id: (it.product_id as string) ?? null, item_code: String(it.item_code ?? ''), item_name: String(it.item_name ?? ''),
      purchase_vendor_name: String(it.purchase_vendor_name ?? ''), quantity: Number(it.quantity) || 0, purchase_price: Number(it.purchase_price) || 0,
      purchase_discount: Number(it.purchase_discount) || 0, purchase_shipping: Number(it.purchase_shipping) || 0, memo: String(it.memo ?? ''),
      carton_unit: 0, carton_shipping_fee: 0, loose_shipping_fee: 0,
    })),
  }

  return (
    <Page>
      <PageHeader
        title={<span className="flex items-center gap-2 flex-wrap">선매입 문서 <span className="text-base font-normal text-slate-600 tabular-nums">{String(o.order_no)}</span>
          {canceled ? <Badge tone="red">취소됨</Badge> : <Badge tone="blue">선매입</Badge>}</span>}
        desc={<Link href="/orders/stock" className="text-blue-700 hover:underline">← 재고 관리 › 선매입 재고</Link>}
        actions={d.can_edit && !canceled ? <>
          <Button onClick={() => setEditing(true)} title={d.po_active ? `발주서 ${d.po_active}가 있습니다 — 고치면 발주서에 '주문 수정됨'이 떠서 수정본을 보내야 합니다(일부 취소 = 수량 줄이기)` : '수량 · 매입가 · 품목 고치기(일부 취소 = 수량 줄이기)'}>수정</Button>
          <Button variant="danger" onClick={() => { setCReason(''); setCPos(false); setCanceling(true) }}>문서 취소</Button>
        </> : undefined} />

      {notice && <div className="mb-3 px-4 py-2.5 bg-emerald-50 border border-emerald-200 text-emerald-800 text-sm rounded-lg">{notice}</div>}
      {err && <div className="mb-3 px-4 py-2.5 bg-red-50 border border-red-200 text-red-700 text-sm rounded-lg">{err}</div>}
      {canceled && <div className="mb-3 px-4 py-2.5 bg-red-50 border border-red-200 text-red-700 text-sm rounded-lg">취소된 선매입 문서입니다{o.cancel_reason ? ` (사유: ${String(o.cancel_reason)})` : ''} — 재고 · 매입 집계에서 빠집니다.</div>}

      <Card>
        <div className="grid grid-cols-2 md:grid-cols-4 gap-x-6 gap-y-2 text-sm">
          {[
            ['발주일', String(o.order_date)], ['매입처', vendor], ['입력', String(o.staff_name ?? '-')],
            ['매입합계 (매입처에 줄 돈)', `${won(total)}원`], ['남은 재고', `${won(remainAll)}개`],
            ['배송지', shipText(o as Partial<ShipInput>) || '-'], ['메모', String(o.memo ?? '-')],
          ].map(([k, v]) => (
            <div key={k}><div className="text-xs text-slate-600">{k}</div><div className="text-slate-900">{v}</div></div>
          ))}
        </div>
      </Card>

      <SectionTitle className="mt-4">품목</SectionTitle>
      <TableCard>
        <table className={tbl.table}>
          <thead><tr>
            <th className={tbl.th}>#</th><th className={tbl.th}>품번 · 품명</th><th className={tbl.thNum}>수량</th><th className={tbl.thNum}>매입가</th>
            <th className={tbl.thNum}>매입할인</th><th className={tbl.thNum}>매입배송비</th><th className={tbl.thNum}>매입합계</th>
            <th className={tbl.thNum}>재고 단가</th><th className={tbl.thNum}>쓴 수량</th><th className={tbl.thNum}>남은 수량</th>
          </tr></thead>
          <tbody>
            {d.items.map(it => {
              const rm = d.remaining[it.id as string]
              return (
                <tr key={it.id as string} className={`${tbl.tr} ${it.is_canceled ? 'text-slate-500 line-through' : ''}`}>
                  <td className={tbl.td}>{String(it.line_no)}</td>
                  <td className={tbl.td}><span className={tbl.name}>{String(it.item_name ?? '')}</span><span className={tbl.sub}>{String(it.item_code ?? '')}{it.memo ? ` · ${String(it.memo)}` : ''}</span></td>
                  <td className={tbl.tdNum}>{won(it.quantity as number)}</td>
                  <td className={tbl.tdNum}>{won(it.purchase_price as number)}</td>
                  <td className={tbl.tdNum}>{won(it.purchase_discount as number)}</td>
                  <td className={tbl.tdNum}>{won(it.purchase_shipping as number)}</td>
                  <td className={tbl.tdNum}>{won(it.purchase_total as number)}</td>
                  <td className={tbl.tdNum}>{rm ? won(rm.unit_cost) : '-'}</td>
                  <td className={tbl.tdNum}>{rm ? won(rm.used) : '-'}</td>
                  <td className={`${tbl.tdNum} font-semibold`}>{rm ? won(rm.remaining) : '-'}</td>
                </tr>
              )
            })}
          </tbody>
        </table>
      </TableCard>

      {/* 발주 — 주문 상세와 같은 발주 칸(발주서 작성 · 발송 · 수정본). 매입처에 줄 돈은 이 문서의 매입합계로 한 번만 잡힌다 */}
      {!canceled && <PurchaseSection orderId={String(id)} />}

      <SectionTitle className="mt-4" hint="이 문서의 재고를 꺼내 쓴 고객 주문 — 재고 원가는 그 주문의 원가로 잡힌다">재고 사용 내역</SectionTitle>
      <TableCard>
        <table className={tbl.table}>
          <thead><tr><th className={tbl.th}>날짜</th><th className={tbl.th}>주문</th><th className={tbl.th}>매출처</th><th className={tbl.th}>품명</th><th className={tbl.thNum}>수량</th><th className={tbl.thNum}>재고 원가</th></tr></thead>
          <tbody>
            {!d.uses.length && <tr><td colSpan={6} className={tbl.empty}>아직 이 문서의 재고를 쓴 주문이 없습니다.</td></tr>}
            {d.uses.map((u, i) => (
              <tr key={i} className={tbl.tr}>
                <td className={tbl.td}>{u.date}</td>
                <td className={tbl.td}>{u.order_id ? <Link href={orderHref(u.order_id, u.order_no)} className="text-blue-700 hover:underline tabular-nums">{u.order_no}</Link> : '-'}</td>
                <td className={tbl.td}>{u.customer}</td>
                <td className={tbl.td}>{u.item_name}</td>
                <td className={tbl.tdNum}>{won(u.quantity)}</td>
                <td className={tbl.tdNum}>{won(u.amount)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </TableCard>

      {canceling && (() => {
        const ck = d.cancel_check
        const blocked = ck.users.length > 0
        const needPo = ck.pos.length > 0
        return (
          <Modal title={`선매입 문서 ${String(o.order_no)} 취소`} onClose={() => setCanceling(false)} size="lg"
            desc="매입처 사정으로 못 받게 됐거나 잘못 넣은 문서를 취소합니다. 취소하면 이 문서의 재고가 사라지고 매입처에 줄 돈에서도 빠집니다(문서는 지우지 않고 취소 이력으로 남음)."
            footer={<>
              <Button onClick={() => setCanceling(false)}>닫기</Button>
              <Button variant="danger" disabled={blocked || !cReason.trim() || (needPo && !cPos)} onClick={cancel}>문서 취소</Button>
            </>}>
            <div className="space-y-3 text-sm">
              <div>
                <div className="font-bold text-slate-900">1. 이 문서의 재고를 쓴 곳</div>
                {blocked ? (
                  <div className="mt-1 px-3 py-2 bg-red-50 border border-red-200 rounded-lg text-red-800">
                    이미 쓴 곳이 있어 취소할 수 없습니다 — 아래 주문 상세 발주 칸에서 [재고 사용 취소]를 먼저 해 주세요(그 주문은 다시 매입처에 발주할 줄이 됩니다).
                    <ul className="mt-1 list-disc pl-5">
                      {ck.users.map((u, i) => <li key={i}>{u.order_id
                        ? <Link href={orderHref(u.order_id, u.order_no)} className="text-blue-700 underline">{u.order_no}</Link> : u.order_no} {u.customer} · {u.quantity}개</li>)}
                    </ul>
                    <div className="mt-1 text-xs">일부만 취소하려면 취소 대신 [수정]에서 수량을 줄이세요(이미 쓴 수량보다 적게는 못 줄임).</div>
                  </div>
                ) : <div className="mt-1 text-slate-700">없음 — 취소할 수 있습니다.</div>}
              </div>
              <div>
                <div className="font-bold text-slate-900">2. 발주서</div>
                {needPo ? (
                  <label className="mt-1 flex items-start gap-2 px-3 py-2 bg-amber-50 border border-amber-200 rounded-lg text-amber-900">
                    <input type="checkbox" checked={cPos} onChange={e => setCPos(e.target.checked)} className="mt-1" />
                    <span>발주서 {ck.pos.map(p => `${p.po_no}${p.sent ? '(발송됨)' : '(발송 전)'}`).join(', ')}도 함께 취소합니다.
                      {ck.pos.some(p => p.sent) && <b className="block">발송한 발주서는 ERP에서 취소해도 매입처에 알려지지 않습니다 — 매입처에 취소 연락을 직접 해 주세요.</b>}</span>
                  </label>
                ) : <div className="mt-1 text-slate-700">없음</div>}
              </div>
              <div>
                <div className="font-bold text-slate-900">3. 취소 사유 <span className="text-red-600">*</span></div>
                <Input className="mt-1" value={cReason} onChange={e => setCReason(e.target.value)} placeholder="예: 매입처 품절로 공급 불가" />
              </div>
            </div>
          </Modal>
        )
      })()}
      {editing && (
        <StockDocDialog docId={String(id)} initial={draft} today={d.today}
          onClose={() => setEditing(false)}
          onSaved={() => { setEditing(false); load(); router.refresh() }} />
      )}
    </Page>
  )
}
