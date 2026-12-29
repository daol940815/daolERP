'use client'

// 매입처 칸 = 매입처 목록에서 고르기 + 목록에 없으면 '매입처 등록' 창 (2026-12-28 사용자 결정,
// 시안 docs/mockups/매입처칸_목록선택_등록창_시안.html). 품목관리 트랙 소유 부품 — 주문서 · 상담일지 · 품목 등록 창 · 품목 관리가 함께 쓴다.
// 규칙(목록 대조 · 빈칸 예외)은 lib/purchase-vendor-pick.ts, 서버 검사는 lib/purchase-vendor-check.ts.
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { FloatingList, useComboKeys, useFloatingList, useOutsideClose } from './form-shared'
import { Modal } from '@/components/ui/modal'
import { Button, Field, Input } from '@/components/ui/kit'
import { PICK_KIND_LABEL, findVendorPick, similarVendorPicks, vendorKey, type PurchaseVendorPick } from '@/lib/purchase-vendor-pick'

export interface PurchaseVendors {
  picks: PurchaseVendorPick[] | null    // null = 아직 못 불러옴(이름 검사는 서버가 한다)
  canRegister: boolean
  add: (p: PurchaseVendorPick) => void
}

export function usePurchaseVendors(): PurchaseVendors {
  const [picks, setPicks] = useState<PurchaseVendorPick[] | null>(null)
  const [canRegister, setCanRegister] = useState(false)
  useEffect(() => {
    let alive = true
    fetch('/api/orders-portal/purchase-vendors').then(async r => {
      const j = await r.json()
      if (alive && r.ok) { setPicks(j.vendors ?? []); setCanRegister(j.can_register === true) }
    }).catch(() => { /* 목록 없이도 적을 수 있게 — 저장할 때 서버가 확인 */ })
    return () => { alive = false }
  }, [])
  const add = useCallback((p: PurchaseVendorPick) =>
    setPicks(prev => [...(prev ?? []).filter(x => x.name !== p.name), p].sort((a, b) => a.name.localeCompare(b.name, 'ko'))), [])
  return useMemo(() => ({ picks, canRegister, add }), [picks, canRegister, add])
}

const subLabel = (v: PurchaseVendorPick) =>
  [v.vendor_name !== v.name ? v.vendor_name : '', v.kind ? PICK_KIND_LABEL[v.kind] ?? '' : ''].filter(Boolean).join(' · ')

type Row = { pick: PurchaseVendorPick } | { register: string }

export function PurchaseVendorCell({ value, onChange, vendors, inputCls, disabled, exempt, placeholder, pickOnly }: {
  value: string
  onChange: (name: string) => void
  vendors: PurchaseVendors
  inputCls: (bad: boolean) => string     // 화면마다 칸 모양이 달라 클래스는 화면이 준다(bad = 목록에 없는 이름)
  disabled?: boolean
  exempt?: boolean                       // 매입처를 보지 않는 줄(재고 출고 · 선결제 · VIP) — 목록에 없어도 표시하지 않음
  placeholder?: string
  pickOnly?: boolean                     // 목록에서 고르기만(등록 안내 없음) — 원가표 업로드 확인 창
}) {
  const { picks, canRegister } = vendors
  const [open, setOpen] = useState(false)
  const [focused, setFocused] = useState(false)
  const [regName, setRegName] = useState<string | null>(null)
  const boxRef = useRef<HTMLDivElement>(null)
  const listRef = useRef<HTMLDivElement>(null)
  const inputRef = useRef<HTMLInputElement>(null)
  useOutsideClose(open, [boxRef, listRef], () => setOpen(false))

  const text = value.trim()
  const hit = useMemo(() => findVendorPick(picks ?? [], text), [picks, text])
  const rows = useMemo<Row[]>(() => {
    if (!open || !picks) return []
    const k = vendorKey(text)
    const list: Row[] = picks
      .filter(v => !v.hidden && (!k || vendorKey(v.name).includes(k) || vendorKey(v.vendor_name).includes(k)))
      .slice(0, 50).map(pick => ({ pick }))
    if (text && !hit && canRegister) list.push({ register: text })
    return list
  }, [open, picks, text, hit, canRegister])
  const found = rows.some(r => 'pick' in r)

  const pos = useFloatingList(open && !!picks, boxRef, { maxRem: 18, wide: true })
  const choose = (r: Row) => {
    setOpen(false)
    if ('pick' in r) onChange(r.pick.name)
    else setRegName(r.register)
  }
  const keys = useComboKeys(open, rows, listRef, { pick: choose, openList: () => setOpen(true), close: () => setOpen(false) })

  const bad = !!picks && !!text && !hit && !disabled && !exempt && !focused
  return (
    <>
      <div ref={boxRef} className="relative">
        <input ref={inputRef} value={value} disabled={disabled} placeholder={placeholder} title={value} aria-label="매입처" aria-invalid={bad}
          onFocus={() => { setFocused(true); setOpen(true) }}
          onBlur={() => {
            setFocused(false)
            // 법인 표기 · 띄어쓰기만 다르면 목록의 글자로 맞춘다(같은 매입처 부가상품 추천 · 집계가 글자로 묶인다)
            if (hit && hit.name !== value) onChange(hit.name)
          }}
          onChange={e => { onChange(e.target.value); setOpen(true); keys.resetActive() }}
          onKeyDown={keys.onKeyDown}
          className={inputCls(bad)} />
        {open && picks && (
          <FloatingList pos={pos} listRef={listRef}>
            {!found && <div className="px-3 py-2 text-xs text-slate-600">목록에 같은 이름이 없습니다</div>}
            {rows.map((r, idx) => (
              <button type="button" key={'pick' in r ? r.pick.name : '__register'} data-idx={idx} tabIndex={-1}
                role="option" aria-selected={idx === keys.active}
                onMouseDown={e => e.preventDefault()}
                onMouseMove={() => { if (keys.active !== idx) keys.setActive(idx) }}
                onClick={() => choose(r)}
                className={`w-full text-left px-3 py-1.5 border-b border-slate-200 ${idx === keys.active ? 'bg-blue-100' : 'hover:bg-blue-50'}`}>
                {'pick' in r
                  ? <>{r.pick.name}<span className="text-xs text-slate-500 ml-1.5">{subLabel(r.pick)}</span></>
                  : <span className="font-semibold text-blue-700">&lsquo;{r.register}&rsquo; 매입처 등록</span>}
              </button>
            ))}
            {!!text && !hit && !canRegister && !pickOnly && (
              <div className="px-3 py-2 text-xs text-slate-600">목록에 없는 곳은 담당 직원에게 매입처 등록을 요청하세요</div>
            )}
          </FloatingList>
        )}
      </div>
      {bad && (
        <div className="mt-0.5 flex items-center gap-1.5 flex-wrap text-xs">
          <span className="text-red-700">목록에 없는 매입처</span>
          {pickOnly ? null : canRegister
            ? <button type="button" onClick={() => setRegName(text)} className="text-blue-700 underline whitespace-nowrap">매입처 등록</button>
            : <span className="text-slate-600">담당 직원에게 등록 요청</span>}
        </div>
      )}
      {regName !== null && (
        <PurchaseVendorDialog name={regName} picks={picks ?? []}
          onClose={() => setRegName(null)}
          onDone={p => { vendors.add(p); onChange(p.name); setRegName(null) }} />
      )}
    </>
  )
}

type Candidate = { id: string; name: string; type?: string | null }

function PurchaseVendorDialog({ name, picks, onClose, onDone }: {
  name: string
  picks: PurchaseVendorPick[]
  onClose: () => void
  onDone: (p: PurchaseVendorPick) => void
}) {
  const [f, setF] = useState({ name, purchase_kind: '', contact_name: '', contact_phone: '', email: '', biz_number: '' })
  const [extra, setExtra] = useState<Candidate[]>([])     // 서버가 찾은 비슷한 거래처(매출처 포함)
  const [asked, setAsked] = useState('')                  // 그 후보를 보여 준 이름 — 이름이 그대로면 한 번 더 누를 때 등록
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const set = (patch: Partial<typeof f>) => { setF(prev => ({ ...prev, ...patch })); setError(null) }

  const exact = useMemo(() => findVendorPick(picks, f.name), [picks, f.name])
  const similar = useMemo(() => {
    const s = similarVendorPicks(picks, f.name)
    return exact && !s.some(v => v.name === exact.name) ? [exact, ...s] : s
  }, [picks, f.name, exact])
  const others = extra.filter(c => !similar.some(v => v.vendor_id === c.id))

  const post = async (body: Record<string, unknown>) => {
    const res = await fetch('/api/orders-portal/purchase-vendors', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
    })
    return { ok: res.ok, json: await res.json().catch(() => ({})) as { error?: string; pick?: PurchaseVendorPick; needs_confirm?: boolean; candidates?: Candidate[]; existing_id?: string } }
  }

  const save = async () => {
    const nm = f.name.trim()
    if (!nm) { setError('매입처 이름을 적어 주세요.'); return }
    if (exact) { setError(`'${exact.name}'은(는) 이미 목록에 있습니다. 위의 [이 매입처 쓰기]를 눌러 주세요.`); return }
    if (!f.purchase_kind) { setError('구분을 골라 주세요(상품 매입처 · 별도 구매처).'); return }
    setSaving(true); setError(null)
    try {
      let r = await post({ ...f, name: nm, force: asked === nm })
      if (r.ok && r.json.needs_confirm) {
        const cands = r.json.candidates ?? []
        // 이미 위에 보여 준 후보뿐이면 보고 누른 것이라 바로 등록한다
        if (cands.every(c => similar.some(v => v.vendor_id === c.id))) r = await post({ ...f, name: nm, force: true })
        else { setExtra(cands); setAsked(nm); setError('이름이 비슷한 거래처가 있습니다. 다른 곳이 맞으면 한 번 더 눌러 주세요.'); return }
      }
      if (!r.ok || !r.json.pick) {
        if (r.json.existing_id) setExtra([{ id: r.json.existing_id, name: (r.json.error ?? '').split(': ').pop() ?? '' }])
        setError(r.json.error ?? '등록하지 못했습니다.')
        return
      }
      onDone(r.json.pick)
    } catch { setError('등록하지 못했습니다. 연결을 확인해 주세요.') } finally { setSaving(false) }
  }

  const linkExisting = async (c: Candidate) => {
    setSaving(true); setError(null)
    try {
      const r = await post({ use_vendor_id: c.id, purchase_kind: f.purchase_kind || undefined })
      if (!r.ok || !r.json.pick) { setError(r.json.error ?? '연결하지 못했습니다.'); return }
      onDone(r.json.pick)
    } catch { setError('연결하지 못했습니다. 연결을 확인해 주세요.') } finally { setSaving(false) }
  }

  return createPortal(
    // 품목 등록 창 안에서도 뜬다 — 바깥 창의 닫기(클릭)로 새지 않게 막는다
    <div onClick={e => e.stopPropagation()} onMouseDown={e => e.stopPropagation()}>
      <Modal size="lg" title="매입처 등록" onClose={saving ? undefined : onClose}
        desc="등록하면 작성 중인 품목에 바로 들어갑니다. 적던 내용은 그대로 있습니다."
        footer={<>
          <Button type="button" onClick={onClose} disabled={saving}>취소</Button>
          <Button type="button" variant="primary" onClick={save} disabled={saving}>{saving ? '등록 중...' : '등록하고 넣기'}</Button>
        </>}>
        {(similar.length > 0 || others.length > 0) && (
          <div className="mb-3 rounded-lg border border-amber-300 bg-amber-50 px-3 py-2 text-sm text-amber-900">
            <div className="font-semibold">이름이 비슷한 매입처가 있습니다. 같은 곳이면 이것을 쓰세요.</div>
            <ul className="mt-1.5 space-y-1.5">
              {similar.map(v => (
                <li key={v.name} className="flex items-center justify-between gap-2">
                  <span>{v.name}<span className="ml-1.5 text-xs text-slate-600">{subLabel(v)}</span></span>
                  <Button type="button" size="sm" onClick={() => onDone(v)} disabled={saving}>이 매입처 쓰기</Button>
                </li>
              ))}
              {others.map(c => (
                <li key={c.id} className="flex items-center justify-between gap-2">
                  <span>{c.name}{c.type === 'customer' && <span className="ml-1.5 text-xs text-slate-600">매출처로 등록된 곳</span>}</span>
                  <Button type="button" size="sm" onClick={() => linkExisting(c)} disabled={saving}>이 매입처 쓰기</Button>
                </li>
              ))}
            </ul>
          </div>
        )}
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <Field label="매입처 이름" required className="sm:col-span-2">
            <Input value={f.name} onChange={e => set({ name: e.target.value })} autoFocus />
          </Field>
          <fieldset className="sm:col-span-2">
            <legend className="block mb-1 text-xs font-bold text-slate-700">구분<span className="text-red-600"> *</span></legend>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
              {([['partner', '상품 매입처', '발주서를 보내고 계산서를 받는 곳'], ['retail', '별도 구매처', '스마트스토어 · 쿠팡 · 매장 등에서 사는 곳']] as const).map(([v, t, d]) => (
                <label key={v} className={`flex items-start gap-2 rounded-lg border px-3 py-2 cursor-pointer ${f.purchase_kind === v ? 'border-slate-900 ring-1 ring-slate-900' : 'border-slate-400'}`}>
                  <input type="radio" name="purchase-vendor-kind" value={v} checked={f.purchase_kind === v} onChange={() => set({ purchase_kind: v })} className="mt-1" />
                  <span><span className="block text-sm font-semibold text-slate-900">{t}</span><span className="block text-xs text-slate-600">{d}</span></span>
                </label>
              ))}
            </div>
          </fieldset>
          <Field label="담당자"><Input value={f.contact_name} onChange={e => set({ contact_name: e.target.value })} /></Field>
          <Field label="연락처"><Input value={f.contact_phone} onChange={e => set({ contact_phone: e.target.value })} /></Field>
          <Field label="발주 이메일"><Input value={f.email} placeholder="여러 개는 쉼표로 구분" onChange={e => set({ email: e.target.value })} /></Field>
          <Field label="사업자번호"><Input value={f.biz_number} onChange={e => set({ biz_number: e.target.value })} placeholder="숫자 10자리" /></Field>
        </div>
        {error && <div role="alert" className="mt-3 px-3 py-2 bg-red-50 text-red-700 text-sm rounded-lg">{error}</div>}
      </Modal>
    </div>,
    document.body,
  )
}
