'use client'

import { useEffect, useRef, useState } from 'react'
import { Select } from '@/components/ui/kit'
import CardRegisterDialog, { registerDoneText } from './card-register-dialog'
import { cardKeepText, type CardKeep } from '@/lib/card-keep'

// 결제 카드 칸 — 상담일지 · 주문서 공용 (122 2단계, 시안 3 · 3-1 탭)
//  - 고른 지점의 카드 + 고른 고객의 개인 카드를 드롭다운으로 보여 준다. 번호를 옮겨 적지 않고 "어느 카드"인지만 연결한다.
//  - 선택 사항 — 비워 두고 결제 뒤 결제 기록에서 골라도 된다.
//  - "새 카드 입력 …"을 고르면 창이 뜨고, 등록하면 그 카드가 선택된다.
//  - 지점 · 고객이 바뀌면 다시 불러오고, 그 지점 · 고객의 카드가 아니게 된 선택은 지운다.
//  - 계산서 이메일 · 사업자등록번호 기본값도 같은 응답에 실려 온다(onDefaults).

export interface FormCard { id: string; owner: 'vendor' | 'contact'; owner_name: string; name: string; masked: string | null; has_number: boolean; is_active: boolean; in_scope: boolean; keep?: CardKeep | null; temp_until?: string | null; purged_at?: string | null; purge_reason?: string | null }
export interface CardDefaults {
  invoice_email: { value: string; source: 'vendor' | 'billing' | 'contact'; source_name: string } | null
  biz_number: { value: string; source_name: string } | null
  view?: 'none' | 'masked' | 'full'      // 이 계정의 카드 정보 보기 단계
}
interface Data extends CardDefaults {
  ready: boolean; hint: string | null; cards: FormCard[]
  vendor: { id: string; name: string; individual: boolean } | null
  contact: { id: string; label: string } | null
}
const NEW = '__new'

export default function CardPicker({ vendorId, contactId, value, onChange, from, disabled, onDefaults, onPicked, allowReveal, autoReveal, className }: {
  vendorId: string | null
  contactId: string | null
  value: string | null
  onChange: (id: string | null) => void
  from: 'consult' | 'order' | 'payrecord'
  disabled?: boolean
  onPicked?: (card: FormCard | null) => void      // 지금 선택된 카드(목록을 불러온 뒤 · 선택이 바뀔 때) — 뒤 4자리 자동 입력 등에 쓴다
  allowReveal?: boolean                           // "결제진행용 번호 보기" 버튼 — 결제 기록 카드 칸에서 켠다(단말기 · 수기 모두 — 단말기도 번호를 입력해 결제하는 경우가 많다, 2026-12-07) (보기 단계가 전체인 계정에만 보인다, 30초 · 열람 기록)
  autoReveal?: boolean                            // 결제 기록 카드 칸(2026-12-07 사용자 결정): 보기 단계가 전체인 계정은 카드를 고르면 버튼 없이 전체 번호 · 유효기간이 바로 보인다(고를 때마다 열람 기록 1건)
  onDefaults?: (d: CardDefaults & { vendorId: string | null; contactId: string | null }) => void
  className?: string
}) {
  const [data, setData] = useState<Data | null>(null)
  const [err, setErr] = useState<string | null>(null)
  const [adding, setAdding] = useState(false)
  const [note, setNote] = useState<string | null>(null)
  const [tick, setTick] = useState(0)
  const first = useRef(true)
  const valueRef = useRef(value); valueRef.current = value
  const cbRef = useRef({ onChange, onDefaults, onPicked }); cbRef.current = { onChange, onDefaults, onPicked }
  const [shown, setShown] = useState<{ id: string; number: string | null; expiry: string | null } | null>(null)
  const hideTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  useEffect(() => () => { if (hideTimer.current) clearTimeout(hideTimer.current) }, [])
  // 선택된 카드를 알려 준다(목록이 오거나 선택이 바뀔 때)
  useEffect(() => {
    if (!data) return
    cbRef.current.onPicked?.(value ? data.cards.find(c => c.id === value) ?? null : null)
    setShown(s => (s && s.id !== value ? null : s))
  }, [data, value])
  const reveal = async () => {
    if (!value) return
    if (shown) { setShown(null); return }
    const res = await fetch(`/api/orders-portal/cards?reveal=${value}&screen=${from}`, { cache: 'no-store' })
    const json = await res.json().catch(() => ({}))
    if (!res.ok) { setErr(json.error ?? '번호 보기 실패'); return }
    setErr(null); setShown({ id: value, number: json.number ?? null, expiry: json.expiry ?? null })
    if (hideTimer.current) clearTimeout(hideTimer.current)
    hideTimer.current = setTimeout(() => setShown(null), 30_000)
  }

  // 결제 진행용 — 전체 보기 계정은 고른 카드의 번호를 바로 보여 준다(서버가 보기 단계를 다시 검사하고 열람 기록을 남긴다)
  const autoOn = !!autoReveal && data?.view === 'full' && !!value && !!data?.cards.find(c => c.id === value)?.has_number
  useEffect(() => {
    if (!autoOn || !value) return
    let alive = true
    if (hideTimer.current) clearTimeout(hideTimer.current)
    fetch(`/api/orders-portal/cards?reveal=${value}&screen=${from}`, { cache: 'no-store' })
      .then(async r => ({ ok: r.ok, json: await r.json().catch(() => ({})) }))
      .then(({ ok, json }) => {
        if (!alive) return
        if (!ok) { setErr(json.error ?? '번호 보기 실패'); return }
        setErr(null); setShown({ id: value, number: json.number ?? null, expiry: json.expiry ?? null })
      })
      .catch(() => { if (alive) setErr('번호 보기 실패') })
    return () => { alive = false }
  }, [autoOn, value, from])

  useEffect(() => {
    if (!vendorId && !contactId) { setData(null); return }
    let alive = true
    const qs = new URLSearchParams()
    if (vendorId) qs.set('vendor_id', vendorId)
    if (contactId) qs.set('contact_id', contactId)
    if (valueRef.current) qs.set('include', valueRef.current)
    fetch(`/api/orders-portal/cards?${qs}`, { cache: 'no-store' })
      .then(async r => ({ ok: r.ok, json: await r.json().catch(() => ({})) }))
      .then(({ ok, json }) => {
        if (!alive) return
        if (!ok) { setErr(json.error ?? '카드 목록을 불러오지 못했습니다.'); return }
        setErr(null); setData(json as Data)
        cbRef.current.onDefaults?.({ invoice_email: json.invoice_email ?? null, biz_number: json.biz_number ?? null, view: json.view, vendorId, contactId })
        // 지점 · 고객을 바꾼 뒤에는 그쪽 카드가 아닌 선택을 지운다(처음 불러올 때는 저장돼 있던 연결을 그대로 둔다)
        const cur = valueRef.current
        if (!first.current && cur && !(json.cards as FormCard[]).some(c => c.id === cur && c.in_scope)) cbRef.current.onChange(null)
        first.current = false
      })
      .catch(() => { if (alive) setErr('카드 목록을 불러오지 못했습니다.') })
    return () => { alive = false }
  }, [vendorId, contactId, tick])

  if (!vendorId && !contactId) {
    return <Select kind="pick" disabled className={className}><option>지점 · 고객을 먼저 고르세요</option></Select>
  }
  const cards = data?.cards ?? []
  const text = (c: FormCard) => [c.name, c.masked ?? '', cardKeepText(c) ? `[${cardKeepText(c)}]` : '', c.is_active ? '' : '(사용 중지)'].filter(Boolean).join('  ')
  const picked = cards.find(c => c.id === value)
  const vendorCards = cards.filter(c => c.in_scope && c.owner === 'vendor'), contactCards = cards.filter(c => c.in_scope && c.owner === 'contact')
  const others = cards.filter(c => !c.in_scope)
  const canAdd = !!data?.ready && !disabled && ((!!data.vendor && !data.vendor.individual) || !!data.contact)

  return (
    <>
      <Select kind="pick" className={className} disabled={disabled || !data} value={value ?? ''}
        onChange={e => { const v = e.target.value; if (v === NEW) { setNote(null); setAdding(true) } else onChange(v || null) }}>
        <option value="">{data ? '선택 안 함 (계좌이체 · 미정 · 나중에 결제 기록에서)' : '불러오는 중…'}</option>
        {vendorCards.length > 0 && <optgroup label="이 지점의 카드">{vendorCards.map(c => <option key={c.id} value={c.id}>{text(c)}</option>)}</optgroup>}
        {contactCards.length > 0 && <optgroup label={`이 고객의 카드${data?.contact ? ` — ${data.contact.label}` : ''}`}>{contactCards.map(c => <option key={c.id} value={c.id}>{text(c)}</option>)}</optgroup>}
        {others.length > 0 && <optgroup label="연결돼 있던 카드">{others.map(c => <option key={c.id} value={c.id}>{[c.owner_name, text(c)].filter(Boolean).join(' · ')}</option>)}</optgroup>}
        {canAdd && <option value={NEW}>새 카드 입력 …</option>}
      </Select>
      {data && !data.ready && <div className="mt-1 text-xs text-amber-700">{data.hint}</div>}
      {err && <div className="mt-1 text-xs text-red-700">{err}</div>}
      {note && <div className="mt-1 text-xs text-slate-600">{note}</div>}
      {data?.view === 'none' && cards.length > 0 && <div className="mt-1 text-xs text-slate-500">이 계정은 카드번호가 보이지 않습니다 — 이름으로 고릅니다.</div>}
      {autoOn && (
        <div className="mt-1.5 flex items-center gap-3 flex-wrap rounded-lg border border-slate-300 bg-slate-50 px-2.5 py-1.5">
          {shown && shown.id === value
            ? <><span className="text-xs text-slate-600">카드번호</span><b className="font-mono text-base text-slate-900 tracking-wide">{shown.number ?? '-'}</b>
                <span className="text-xs text-slate-600">유효기간</span><b className="font-mono text-base text-slate-900">{shown.expiry ?? '-'}</b>
                <span className="text-xs text-slate-500">결제 진행용 · 열람 기록이 남았습니다</span></>
            : <span className="text-xs text-slate-500">카드번호 불러오는 중…</span>}
        </div>
      )}
      {picked?.keep === 'temp' && (
        <div className="mt-1 text-xs text-amber-800">이번 결제에만 쓰는 임시 카드입니다 — {from === 'payrecord' ? '결제 기록을 저장하면' : '결제 기록을 남기면'} 전체 번호 · 유효기간이 지워집니다.</div>
      )}
      {picked?.keep === 'purged' && from === 'payrecord' && (
        <div className="mt-1 text-xs text-slate-600">전체 번호가 지워진 카드입니다 — 다시 결제하려면 &quot;새 카드 입력&quot;으로 번호를 다시 받으세요.</div>
      )}
      {allowReveal && !autoOn && data?.view === 'full' && value && picked?.has_number && !(picked.keep === 'temp' && from !== 'payrecord') && (
        <div className="mt-1 flex items-center gap-2 flex-wrap text-xs">
          <button type="button" onClick={reveal} className="px-2 py-0.5 border border-slate-400 rounded hover:bg-slate-50 text-slate-800">{shown ? '번호 가리기' : '결제진행용 번호 보기'}</button>
          {shown ? <span className="font-mono text-slate-900">{shown.number}{shown.expiry ? ` · ${shown.expiry}` : ''}</span> : <span className="text-slate-500">열람 기록이 남습니다 · 30초 뒤 다시 가려집니다</span>}
        </div>
      )}
      {adding && data && (
        <CardRegisterDialog endpoint="/api/orders-portal/cards" from={from}
          vendor={data.vendor && !data.vendor.individual ? { id: data.vendor.id, name: data.vendor.name } : null}
          contacts={data.contact ? [data.contact] : []}
          onClose={() => setAdding(false)}
          onDone={r => { setAdding(false); setNote(registerDoneText(r)); onChange(r.id); valueRef.current = r.id; setTick(t => t + 1) }} />
      )}
    </>
  )
}
