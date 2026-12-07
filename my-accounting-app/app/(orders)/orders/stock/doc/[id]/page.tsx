'use client'

// 선매입 문서 상세 (재고 관리 트랙, 2026-12-07 — docs/inventory-track.md "선매입 입력 방식 변경")
// 품목 · 남은 재고 · 발주(주문 상세와 같은 발주 칸) · 이 문서 재고를 쓴 고객 주문. 수정은 발주서 만들기 전에만, 취소는 사유 필수.

import { useCallback, useEffect, useState } from 'react'
import Link from 'next/link'
import { useParams, useRouter } from 'next/navigation'
import { Badge, Button, Card, Page, PageHeader, SectionTitle, TableCard, tbl } from '@/components/ui/kit'
import { useAskDialog } from '@/components/ui/ask-dialog'
import PurchaseSection from '../../../[id]/purchase-section'
import StockDocDialog, { type StockDocDraft } from '../../stock-doc-dialog'
import { shipText, type ShipInput } from '@/lib/ship-address'
import { orderHref } from '@/lib/stock-doc-no'

const won = (n: number | null | undefined) => Math.round(Number(n) || 0).toLocaleString('ko-KR')
type Row = Record<string, unknown>

export default function StockDocPage() {
  const { id } = useParams<{ id: string }>()
  const router = useRouter()
  const askDlg = useAskDialog()
  const [d, setD] = useState<{ order: Row; items: Row[]; remaining: Record<string, { remaining: number; used: number; unit_cost: number }>;
    uses: { order_id: string | null; order_no: string | null; customer: string; date: string; item_name: string; quantity: number; amount: number }[];
    po_active: string | null; today: string; can_edit: boolean } | null>(null)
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

  const cancel = async () => {
    const reason = await askDlg.ask({ title: '선매입 문서 취소', desc: '취소하면 이 문서의 재고가 사라집니다. 발주서를 먼저 취소해야 하고, 고객 주문에서 이미 쓴 재고가 있으면 취소할 수 없습니다.', label: '취소 사유', required: true, multiline: true, danger: true })
    if (!reason) return
    const r = await fetch(`/api/stock/docs/${id}?reason=${encodeURIComponent(String(reason))}`, { method: 'DELETE' })
    const j = await r.json()
    if (!r.ok) { setErr(j.error ?? '취소 실패'); return }
    load()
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
      {askDlg.node}
      <PageHeader
        title={<span className="flex items-center gap-2 flex-wrap">선매입 문서 <span className="text-base font-normal text-slate-600 tabular-nums">{String(o.order_no)}</span>
          {canceled ? <Badge tone="red">취소됨</Badge> : <Badge tone="blue">선매입</Badge>}</span>}
        desc={<Link href="/orders/stock" className="text-blue-700 hover:underline">← 재고 관리 › 선매입 재고</Link>}
        actions={d.can_edit && !canceled ? <>
          <Button disabled={!!d.po_active} onClick={() => setEditing(true)} title={d.po_active ? `발주서 ${d.po_active}가 있어 고칠 수 없습니다 — 발주서를 먼저 취소` : undefined}>수정</Button>
          <Button variant="danger" onClick={cancel}>문서 취소</Button>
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

      {editing && (
        <StockDocDialog docId={String(id)} initial={draft} today={d.today}
          onClose={() => setEditing(false)}
          onSaved={() => { setEditing(false); load(); router.refresh() }} />
      )}
    </Page>
  )
}
