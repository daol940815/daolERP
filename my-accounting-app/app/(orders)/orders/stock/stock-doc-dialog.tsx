'use client'

// 선매입 발주 창 (재고 관리 트랙, 2026-12-07 시안 ② — docs/mockups/재고관리_선매입발주_시안.html)
// 미리 사 두는 상품을 발주한다. 매출처 · 담당자 · 판매가 칸이 없다. 저장 = 선매입 문서(S…) → 문서 상세의 발주 칸에서 발주서 작성 · 발송.
// 새 문서 · 수정(발주서 만들기 전) 공용.
// 매입처(2026-12-08 사용자 결정): 매입처 관리 목록에서만 검색 · 선택(손 입력 없음). 품목 관리 매입처와 달라도 된다(B 재고 부족 → C에서 매입).
//   매입가 기본값 = 그 매입처에서 그 품목을 마지막으로 산 단가 → 없으면 품목 관리 매입가 + "매입가 확인" 안내. 매입처를 바꾸면 기본값을 다시 넣는다.

import { useEffect, useMemo, useRef, useState } from 'react'
import { Modal } from '@/components/ui/modal'
import { Button, Field, Input, fieldCls } from '@/components/ui/kit'
import ProductRegisterDialog from '../product-register-dialog'
import { Combo, ComboFree, NumInput, cartonShipping, fmtPurchasePrice, purchaseAmount, toInt, toPurchasePrice, won, type Product } from '../form-shared'
import type { ShipInput } from '@/lib/ship-address'

export interface StockDocRow {
  key: number
  product_id: string | null; item_code: string; item_name: string; purchase_vendor_name: string
  quantity: number; purchase_price: number; purchase_discount: number; purchase_shipping: number; memo: string
  carton_unit: number; carton_shipping_fee: number; loose_shipping_fee: number
  master_vendor?: string; master_price?: number   // 품목 관리 매입처 · 매입가 (매입가 기본값 · 안내용, 화면 전용)
  price_note?: string | null; price_warn?: boolean
}
interface VendorOpt { vendor_id: string; name: string; alias_name: string; alias_names: string[] }
type LastPrices = Record<string, { price: number; date: string }>
export interface StockDocDraft { order_date: string; memo: string; ship: ShipInput; items: StockDocRow[] }

// 상세 조회(/api/stock/docs/[id])의 order · items → 수정 창 초기값 (문서 상세 · 문서 목록 [수정] 공용, 2026-12-09)
type DocRow = Record<string, unknown>
export function draftFromDoc(o: DocRow, items: DocRow[]): StockDocDraft {
  const str = (v: unknown) => (v == null ? null : String(v))
  return {
    order_date: String(o.order_date), memo: String(o.memo ?? ''),
    ship: { ship_name: str(o.ship_name), ship_phone: str(o.ship_phone), ship_zip: str(o.ship_zip), ship_addr1: str(o.ship_addr1), ship_addr2: str(o.ship_addr2) },
    items: items.filter(it => !it.is_canceled).map((it, i) => ({
      key: 10000 + i, product_id: str(it.product_id), item_code: String(it.item_code ?? ''), item_name: String(it.item_name ?? ''),
      purchase_vendor_name: String(it.purchase_vendor_name ?? ''), quantity: Number(it.quantity) || 0, purchase_price: Number(it.purchase_price) || 0,
      purchase_discount: Number(it.purchase_discount) || 0, purchase_shipping: Number(it.purchase_shipping) || 0, memo: String(it.memo ?? ''),
      carton_unit: 0, carton_shipping_fee: 0, loose_shipping_fee: 0,
    })),
  }
}

const EMPTY_SHIP: ShipInput = { ship_name: null, ship_phone: null, ship_zip: null, ship_addr1: null, ship_addr2: null }
let seq = 1
const emptyRow = (): StockDocRow => ({
  key: seq++, product_id: null, item_code: '', item_name: '', purchase_vendor_name: '', quantity: 1,
  purchase_price: 0, purchase_discount: 0, purchase_shipping: 0, memo: '', carton_unit: 0, carton_shipping_fee: 0, loose_shipping_fee: 0,
})
const rowTotal = (r: StockDocRow) => purchaseAmount(r.purchase_price, r.quantity) + r.purchase_shipping - r.purchase_discount

export default function StockDocDialog({ docId, initial, lastShip, today, onClose, onSaved }: {
  docId?: string                     // 있으면 수정
  initial?: StockDocDraft
  lastShip?: ShipInput | null        // 새 문서 배송지 기본값 = 가장 최근 선매입 문서 배송지(사무실)
  today: string
  onClose: () => void
  onSaved: (id: string, orderNo?: string) => void
}) {
  const [products, setProducts] = useState<Product[]>([])
  const [canRegister, setCanRegister] = useState(false)          // 품목 등록 권한(영업 · 주문 수정)
  const [registerKey, setRegisterKey] = useState<number | null>(null)   // 품목 등록 창을 연 줄
  const [date, setDate] = useState(initial?.order_date ?? today)
  const [memo, setMemo] = useState(initial?.memo ?? '')
  const [ship, setShip] = useState<ShipInput>(initial?.ship ?? lastShip ?? EMPTY_SHIP)
  const [rows, setRows] = useState<StockDocRow[]>(initial?.items?.length ? initial.items : [emptyRow()])
  const [saving, setSaving] = useState(false)
  const [err, setErr] = useState<string | null>(null)
  const [vendors, setVendors] = useState<VendorOpt[]>([])
  const [vendorId, setVendorIdState] = useState<string | null>(null)
  const vendorRef = useRef<string | null>(null)
  const setVendorId = (v: string | null) => { vendorRef.current = v; setVendorIdState(v) }
  const lastRef = useRef<Record<string, LastPrices>>({})   // 품목 id → 매입처별 마지막 매입가

  useEffect(() => {
    fetch('/api/stock/purchase-vendors').then(r => r.ok ? r.json() : null)
      .then(j => {
        const list = (j?.vendors ?? []) as VendorOpt[]
        setVendors(list)
        // 수정: 저장된 줄의 매입처 이름(별칭)으로 매입처를 찾는다
        const nm = initial?.items?.[0]?.purchase_vendor_name
        if (nm && !vendorRef.current) setVendorId(list.find(v => v.alias_names.includes(nm))?.vendor_id ?? null)
      })
      .catch(() => setErr('매입처 목록을 불러오지 못했습니다.'))
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])
  const vendor = vendors.find(v => v.vendor_id === vendorId) ?? null
  const vendorOfName = (name: string | null | undefined) => vendors.find(v => !!name && v.alias_names.includes(name)) ?? null

  // 매입가 기본값 — 그 매입처의 마지막 매입가 → 없으면 품목 관리 매입가(다른 매입처면 확인 안내)
  const priceFor = (r: StockDocRow, vid: string | null): Partial<StockDocRow> => {
    const v = vendors.find(x => x.vendor_id === vid)
    const last = r.product_id && vid ? lastRef.current[r.product_id]?.[vid] : undefined
    if (last) return { purchase_price: last.price, price_note: `${v?.name ?? ''} 마지막 매입가 (${last.date})`, price_warn: false }
    const other = !!v && !!r.master_vendor && !v.alias_names.includes(r.master_vendor)
    return {
      purchase_price: r.master_price ?? r.purchase_price,
      price_note: other ? `품목 관리 매입가(${r.master_vendor} 기준) — ${v!.name} 매입가를 확인하세요` : null,
      price_warn: other,
    }
  }

  // 새 문서 배송지 기본값 — 가장 최근 선매입 문서의 배송지(사무실)
  useEffect(() => {
    if (initial || lastShip !== undefined) return
    fetch('/api/stock/docs').then(r => r.ok ? r.json() : null)
      .then(j => { if (j?.last_ship) setShip(j.last_ship) }).catch(() => {})
  }, [initial, lastShip])
  useEffect(() => {
    fetch('/api/orders-portal/products').then(r => r.ok ? r.json() : null)
      .then(j => { setProducts(((j?.products ?? []) as Product[]).filter(p => p.is_active)); setCanRegister(j?.can_edit === true) })
      .catch(() => setErr('품목 목록을 불러오지 못했습니다.'))
  }, [])

  // 품목은 매입처로 좁히지 않는다 — 품목 관리 매입처가 아닌 곳에서도 산다(보조 줄 = 품목 관리 매입처)
  // 품번 칸 · 품명 칸 따로 검색 (2026-12-08). 품명 칸은 타이핑도 된다 — 품목 관리에 없으면 [품목 등록]
  const codeOptions = useMemo(() => products.filter(p => p.item_code)
    .map(p => ({ id: p.id, label: p.item_code as string, sub: `${p.item_name} · ${p.purchase_vendor_name ?? '-'}`, soldout: !!p.is_soldout })), [products])
  const nameOptions = useMemo(() => products
    .map(p => ({ id: p.id, label: p.item_name, sub: [p.item_code, `품목 관리 매입처: ${p.purchase_vendor_name ?? '-'}`].filter(Boolean).join(' · ') })), [products])
  const vendorOptions = useMemo(() => vendors.map(v => ({
    id: v.vendor_id, label: v.name,
    sub: v.alias_names.filter(n => n !== v.name).join(' · ') || undefined,
    keywords: v.alias_names.join(' '),
  })), [vendors])
  // 매입처 변경 → 품목 줄의 매입가 기본값을 새 매입처 기준으로 다시 넣는다
  const changeVendor = (vid: string | null) => {
    setVendorId(vid)
    setRows(prev => prev.map(r => r.product_id ? { ...r, ...priceFor(r, vid) } : r))
  }

  const setRow = (key: number, patch: Partial<StockDocRow>) => setRows(prev => prev.map(r => r.key === key ? { ...r, ...patch } : r))
  const pick = (key: number, pid: string | null, given?: Product) => {
    const p = given ?? products.find(x => x.id === pid)
    if (!p) return
    const cur = rows.find(r => r.key === key)!
    const unit = p.carton_unit ?? 0
    // 첫 품목이면 매입처 기본값 = 그 품목의 품목 관리 매입처
    let vid = vendorRef.current
    if (!vid) { vid = vendorOfName(p.purchase_vendor_name)?.vendor_id ?? null; if (vid) setVendorId(vid) }
    const base: StockDocRow = {
      ...cur, product_id: p.id, item_code: p.item_code ?? '', item_name: p.item_name, purchase_vendor_name: p.purchase_vendor_name ?? '',
      master_vendor: p.purchase_vendor_name ?? '', master_price: p.purchase_price,
      purchase_price: p.purchase_price, carton_unit: unit, carton_shipping_fee: p.carton_shipping_fee ?? 0, loose_shipping_fee: p.loose_shipping_fee ?? 0,
      purchase_shipping: unit > 0 ? cartonShipping(unit, p.carton_shipping_fee ?? 0, p.loose_shipping_fee ?? 0, cur.quantity || 1) : 0,
    }
    setRow(key, { ...base, ...priceFor(base, vid) })
    // 매입처별 마지막 매입가를 받아 기본값을 다시 맞춘다(사람이 그사이 고쳤으면 덮어쓰지 않는다)
    if (!lastRef.current[p.id]) {
      fetch(`/api/stock/purchase-vendors?product_id=${p.id}`).then(r => r.ok ? r.json() : null).then(j => {
        lastRef.current[p.id] = (j?.last ?? {}) as LastPrices
        setRows(prev => prev.map(r => r.key === key && r.product_id === p.id && r.purchase_price === base.purchase_price
          ? { ...r, ...priceFor(r, vendorRef.current) } : r))
      }).catch(() => {})
    }
  }
  const setQty = (r: StockDocRow, qty: number) => setRow(r.key, {
    quantity: qty, ...(r.carton_unit > 0 ? { purchase_shipping: cartonShipping(r.carton_unit, r.carton_shipping_fee, r.loose_shipping_fee, qty) } : {}),
  })
  const total = rows.filter(r => r.product_id).reduce((s, r) => s + rowTotal(r), 0)

  const save = async () => {
    setErr(null)
    const unregistered = rows.filter(r => !r.product_id && r.item_name.trim())
    if (unregistered.length) {
      setErr(`품목 관리에 없는 품목이 ${unregistered.length}개 있습니다(${unregistered.map(r => r.item_name).join(', ')}) — 재고는 품목 단위로 세므로 줄 아래 [품목 등록]으로 먼저 등록해 주세요.`)
      return
    }
    const items = rows.filter(r => r.product_id).map(r => ({
      product_id: r.product_id, item_code: r.item_code, item_name: r.item_name, purchase_vendor_name: r.purchase_vendor_name,
      quantity: r.quantity, purchase_price: r.purchase_price, purchase_shipping: r.purchase_shipping,
      purchase_discount: r.purchase_discount, purchase_discount_mode: '정액', memo: r.memo,
    }))
    if (!items.length) { setErr('품목을 넣어 주세요.'); return }
    if (!vendorId) { setErr('매입처를 골라 주세요(매입처 관리 목록).'); return }
    setSaving(true)
    try {
      const res = await fetch(docId ? `/api/stock/docs/${docId}` : '/api/stock/docs', {
        method: docId ? 'PATCH' : 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ order_date: date, memo, ship, items, purchase_vendor_id: vendorId }),
      })
      const j = await res.json()
      if (!res.ok) throw new Error(j.error ?? '저장 실패')
      onSaved(docId ?? j.id, j.order_no)
    } catch (e) { setErr(e instanceof Error ? e.message : '저장 실패') }
    setSaving(false)
  }

  const num = fieldCls('free', 'sm', 'text-right tabular-nums')
  return (
    <Modal size="xl" onClose={onClose} title={docId ? '선매입 문서 수정' : '선매입 발주'}
      desc={docId ? '발주서를 만들기 전에만 고칠 수 있습니다. 이미 고객 주문에서 쓴 수량보다 적게 줄일 수 없습니다.'
        : '미리 사 두는 상품을 발주합니다. 저장하면 재고로 잡히고, 이어지는 문서 화면의 발주 칸에서 지금처럼 발주서를 작성 · 발송합니다.'}
      footer={<>
        <Button onClick={onClose}>닫기</Button>
        <Button variant="primary" disabled={saving} onClick={save}>{saving ? '저장 중...' : docId ? '수정 저장' : '저장하고 발주서 작성으로'}</Button>
      </>}>
      <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
        <Field label="발주일" required><Input type="date" value={date} onChange={e => setDate(e.target.value)} /></Field>
        <Field label="매입처" required hint="매입처 관리 목록에서 검색 · 한 문서에 한 곳">
          <Combo strict required value={vendorId} display={vendor?.name ?? ''} options={vendorOptions} onSelect={changeVendor} placeholder="매입처 검색 후 목록에서 선택" />
          {!vendorId && <div className="mt-0.5 text-xs text-red-600">목록에서 골라야 합니다(직접 입력 불가)</div>}
        </Field>
        <Field label="메모"><Input value={memo} onChange={e => setMemo(e.target.value)} placeholder="예: 설 대비" /></Field>
      </div>

      <div className="mt-3 overflow-x-auto">
        <table className="w-full text-sm min-w-[52rem]">
          <thead>
            <tr>
              <th className="px-2 py-1.5 text-left w-36">품번</th>
              <th className="px-2 py-1.5 text-left">품명</th>
              <th className="px-2 py-1.5 text-right w-20">수량</th>
              <th className="px-2 py-1.5 text-right w-28">매입가</th>
              <th className="px-2 py-1.5 text-right w-24">매입할인</th>
              <th className="px-2 py-1.5 text-right w-24">매입배송비</th>
              <th className="px-2 py-1.5 text-right w-28">매입합계</th>
              <th className="px-2 py-1.5 text-left w-32">메모</th>
              <th className="w-8" />
            </tr>
          </thead>
          <tbody>
            {rows.map(r => (
              <tr key={r.key} className="border-b border-slate-200 align-middle">
                <td className="px-2 py-1">
                  <Combo value={r.product_id} display={r.item_code} options={codeOptions} onSelect={id => { if (id) pick(r.key, id) }} placeholder="품번 검색" />
                </td>
                <td className="px-2 py-1">
                  <ComboFree text={r.item_name} selectedId={r.product_id} options={nameOptions} placeholder="품명 검색 · 직접 입력"
                    onChange={({ id, text }) => id ? pick(r.key, id)
                      : setRow(r.key, { item_name: text, product_id: null, item_code: '', master_vendor: '', master_price: undefined, price_note: null, price_warn: false })} />
                  {!r.product_id && r.item_name.trim() && (
                    <div className="mt-0.5 text-xs text-amber-700 flex items-center gap-1.5">품목 관리에 없는 품목
                      {canRegister
                        ? <button type="button" onClick={() => setRegisterKey(r.key)} className="underline font-semibold">품목 등록</button>
                        : <span className="text-slate-600">— 품목 등록은 영업 · 주문 수정 권한자에게 요청</span>}
                    </div>
                  )}
                </td>
                <td className="px-2 py-1"><NumInput value={r.quantity || ''} onChange={e => setQty(r, toInt(e.target.value))} className={num} /></td>
                <td className="px-2 py-1"><NumInput decimals={2} value={r.purchase_price ? fmtPurchasePrice(r.purchase_price) : ''}
                  onChange={e => setRow(r.key, { purchase_price: toPurchasePrice(e.target.value), price_note: null, price_warn: false })} className={num} placeholder="0" />
                  {r.price_note && <div className={`text-xs mt-0.5 leading-snug ${r.price_warn ? 'text-amber-700' : 'text-slate-600'}`}>{r.price_note}</div>}</td>
                <td className="px-2 py-1"><NumInput value={r.purchase_discount ? won(r.purchase_discount) : ''}
                  onChange={e => setRow(r.key, { purchase_discount: toInt(e.target.value) })} className={num} placeholder="0" /></td>
                <td className="px-2 py-1"><NumInput value={r.purchase_shipping ? won(r.purchase_shipping) : ''}
                  onChange={e => setRow(r.key, { purchase_shipping: toInt(e.target.value) })} className={num} placeholder="0" /></td>
                <td className="px-2 py-1 text-right tabular-nums font-semibold pt-2">{r.product_id ? won(rowTotal(r)) : '-'}</td>
                <td className="px-2 py-1"><Input fieldSize="sm" value={r.memo} onChange={e => setRow(r.key, { memo: e.target.value })} /></td>
                <td className="px-1 py-1 text-center pt-2">
                  {rows.length > 1 && <button type="button" onClick={() => setRows(prev => prev.filter(x => x.key !== r.key))} className="text-red-600 text-sm" title="행 삭제">✕</button>}
                </td>
              </tr>
            ))}
          </tbody>
          <tfoot>
            <tr className="bg-slate-100 font-bold">
              <td className="px-2 py-1.5" colSpan={6}>매입합계 (매입처에 줄 돈)</td>
              <td className="px-2 py-1.5 text-right tabular-nums">{won(total)}</td>
              <td colSpan={2} />
            </tr>
          </tfoot>
        </table>
        <Button size="sm" className="mt-2" onClick={() => setRows(prev => [...prev, emptyRow()])}>+ 품목 추가</Button>
        <p className="text-xs text-slate-600 mt-1">매입가는 이 매입처에서 마지막으로 산 단가(없으면 품목 관리 매입가)가 들어오고 고칠 수 있습니다. 매입처를 바꾸면 기본값을 다시 넣습니다. 재고 단가 = 매입합계 ÷ 수량(부가세 포함).</p>
      </div>

      <div className="mt-3">
        <div className="text-xs font-bold text-slate-700 mb-1">배송지 (사무실) <span className="font-normal text-slate-600">— 발주서 배송명단에 들어갑니다. 다음 선매입부터 자동으로 채워집니다.</span></div>
        <div className="grid grid-cols-2 md:grid-cols-5 gap-2">
          <Input fieldSize="sm" placeholder="받는 분" value={ship.ship_name ?? ''} onChange={e => setShip({ ...ship, ship_name: e.target.value || null })} />
          <Input fieldSize="sm" placeholder="연락처" value={ship.ship_phone ?? ''} onChange={e => setShip({ ...ship, ship_phone: e.target.value || null })} />
          <Input fieldSize="sm" placeholder="우편번호" value={ship.ship_zip ?? ''} onChange={e => setShip({ ...ship, ship_zip: e.target.value || null })} />
          <Input fieldSize="sm" placeholder="주소" className="md:col-span-1" value={ship.ship_addr1 ?? ''} onChange={e => setShip({ ...ship, ship_addr1: e.target.value || null })} />
          <Input fieldSize="sm" placeholder="상세 주소" value={ship.ship_addr2 ?? ''} onChange={e => setShip({ ...ship, ship_addr2: e.target.value || null })} />
        </div>
      </div>
      {err && <div className="mt-3 px-3 py-2 bg-red-50 border border-red-200 text-red-700 text-sm rounded-lg">{err}</div>}
      {registerKey != null && (() => {
        const r = rows.find(x => x.key === registerKey)
        if (!r) return null
        return (
          <ProductRegisterDialog
            seed={{ item_name: r.item_name, purchase_vendor_name: vendor?.alias_name ?? '', order_kind: '지점', sale_price: 0, purchase_price: r.purchase_price }}
            products={products}
            onClose={() => setRegisterKey(null)}
            onDone={(prod, created) => {
              if (created) setProducts(prev => [...prev, prod])
              setRegisterKey(null)
              const typedPrice = r.purchase_price
              pick(r.key, prod.id, prod)
              if (typedPrice > 0) setRow(r.key, { purchase_price: typedPrice, price_note: null, price_warn: false })
            }} />
        )
      })()}
    </Modal>
  )
}
