'use client'

import { useCallback, useEffect, useRef, useState } from 'react'
import { cardKeepText, type CardKeep } from '@/lib/card-keep'
import { Badge, Button, Field, Input, Select, btnCls, cardCls, tbl } from '@/components/ui/kit'
import { Modal } from '@/components/ui/modal'
import CardRegisterDialog, { fmtCardExpiry as fmtExpiry, registerDoneText } from './card-register-dialog'

import { confirmDialog } from '@/components/ui/confirm-dialog'
// 결제 · 계산서 정보 — 고객 카드 목록 + 계산서 이메일 (122, 2026-12-04 사용자 결정 · 시안 docs/mockups/카드_이메일_재정립_시안.html)
//  - 매출처 상세: 지점 카드 + 이 지점 고객의 개인 카드 + 지금까지 쌓인 가려진 번호(전체 번호 없음) · 계산서 이메일
//  - 고객(담당자) 상세: 그 고객의 개인 카드
//  - 번호는 기본 가림. 보기 단계가 '전체'인 계정만 "전체 보기"(30초 뒤 다시 가림, 열람 기록). '비공개' 계정은 이름만 본다.
//  - 등록 · 수정 · 사용 중지는 거래처 관리 수정 권한. 보안코드(CVC)는 입력 칸이 없다(저장하지 않음).

type View = 'none' | 'masked' | 'full'
interface CardRow {
  id: string | null; vkey: string | null; owner: 'vendor' | 'contact'; owner_id: string; owner_name: string
  label: string | null; masked: string | null; has_number: boolean; has_expiry: boolean; is_active: boolean; keep?: CardKeep | null; temp_until?: string | null; purged_at?: string | null; purge_reason?: string | null
  sales_count: number | null; last_sale: string | null; created_by_name: string | null; created_at: string | null
}
interface Data {
  ready: boolean; hint: string | null; view: View; can_edit: boolean; cards: CardRow[]
  invoice_email?: string | null; billing?: { id: string; name: string; invoice_email: string | null } | null
  contacts?: { id: string; label: string }[]; individual?: boolean; contact_label?: string
}
// compactEmpty: 카드가 없으면 제목 줄만 그린다(담당자 상세 — 카드 없는 고객이 대부분이라 자리를 줄임, 2026-12-29)
type Props = { mode: 'vendor'; vendorId: string; vendorName: string } | { mode: 'contact'; contactId: string; compactEmpty?: boolean }

const REVEAL_MS = 30_000

export default function CardPanel(props: Props) {
  const [data, setData] = useState<Data | null>(null)
  const [err, setErr] = useState<string | null>(null)
  const [msg, setMsg] = useState<string | null>(null)
  const [email, setEmail] = useState('')
  const [busy, setBusy] = useState(false)
  const [shown, setShown] = useState<Record<string, { number: string | null; expiry: string | null }>>({})
  const timers = useRef<Record<string, ReturnType<typeof setTimeout>>>({})
  const [reg, setReg] = useState<{ preset: 'vendor' | null } | null>(null)
  const [edit, setEdit] = useState<{ card: CardRow; label: string; expiry: string; owner: 'vendor' | 'contact'; contactId: string } | null>(null)
  const [dlgErr, setDlgErr] = useState<string | null>(null)

  const query = props.mode === 'vendor' ? `vendor_id=${props.vendorId}` : `contact_id=${props.contactId}`
  const load = useCallback(async () => {
    const res = await fetch(`/api/vendor-hub/cards?${query}`, { cache: 'no-store' })
    const json = await res.json().catch(() => ({}))
    if (!res.ok) { setErr(json.error ?? '불러오지 못했습니다.'); return }
    setErr(null); setData(json); setEmail(json.invoice_email ?? '')
  }, [query])
  useEffect(() => { load() }, [load])
  useEffect(() => () => { Object.values(timers.current).forEach(clearTimeout) }, [])

  const post = async (body: Record<string, unknown>) => {
    const res = await fetch('/api/vendor-hub/cards', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
    const json = await res.json().catch(() => ({}))
    return { ok: res.ok, status: res.status, json: json as Record<string, unknown> }
  }
  const flash = (t: string) => { setMsg(t); setTimeout(() => setMsg(m => (m === t ? null : m)), 4000) }

  const reveal = async (c: CardRow) => {
    if (!c.id) return
    if (shown[c.id]) { clearTimeout(timers.current[c.id]); setShown(s => { const n = { ...s }; delete n[c.id!]; return n }); return }
    const res = await fetch(`/api/vendor-hub/cards?reveal=${c.id}&screen=${props.mode}`, { cache: 'no-store' })
    const json = await res.json().catch(() => ({}))
    if (!res.ok) { setErr(json.error ?? '전체 보기 실패'); return }
    setErr(null); setShown(s => ({ ...s, [c.id!]: { number: json.number ?? null, expiry: json.expiry ?? null } }))
    timers.current[c.id] = setTimeout(() => setShown(s => { const n = { ...s }; delete n[c.id!]; return n }), REVEAL_MS)
  }

  const saveEmail = async () => {
    if (props.mode !== 'vendor') return
    setBusy(true)
    const r = await post({ action: 'set_invoice_email', vendor_id: props.vendorId, email })
    setBusy(false)
    if (!r.ok) { setErr(String(r.json.error ?? '저장 실패')); return }
    setErr(null); flash('계산서 이메일을 저장했습니다.'); load()
  }

  const openRegister = (preset?: { lockVendor?: boolean }) => { setDlgErr(null); setReg({ preset: preset?.lockVendor ? 'vendor' : null }) }
  const submitEdit = async () => {
    if (!edit?.card.id) return
    const ownerId = edit.owner === 'vendor' ? (props.mode === 'vendor' ? props.vendorId : edit.card.owner_id) : edit.contactId
    setBusy(true)
    const r = await post({ action: 'update', id: edit.card.id, label: edit.label, expiry: edit.expiry, ...(props.mode === 'vendor' ? { owner: edit.owner, owner_id: ownerId } : {}) })
    setBusy(false)
    if (!r.ok) { setDlgErr(String(r.json.error ?? '저장 실패')); return }
    setEdit(null); flash('저장했습니다.'); load()
  }
  const toggleActive = async (c: CardRow) => {
    if (!c.id) return
    if (c.is_active && !(await confirmDialog('이 카드를 사용 중지할까요?\n드롭다운 목록에서 빠지고 카드매출 자동 연결도 멈춥니다. 기록은 남고, 언제든 다시 사용으로 돌릴 수 있습니다.'))) return
    const r = await post({ action: 'set_active', id: c.id, active: !c.is_active })
    if (!r.ok) { setErr(String(r.json.error ?? '실패')); return }
    load()
  }
  const removeVirtual = async (c: CardRow) => {
    if (props.mode !== 'vendor' || !c.vkey) return
    if (!(await confirmDialog('이 번호를 카드매출 자동 연결 목록에서 뺄까요?\n이미 이 매출처에 연결된 카드매출은 그대로 두고, 앞으로 올라오는 카드매출만 자동으로 연결하지 않습니다.'))) return
    const r = await post({ action: 'remove_virtual', vendor_id: props.vendorId, vkey: c.vkey })
    if (!r.ok) { setErr(String(r.json.error ?? '실패')); return }
    load()
  }

  if (!data) return <div id="pay-info" className={`${cardCls} p-4 mt-4 text-sm text-slate-500`}>{err ?? '결제 · 계산서 정보를 불러오는 중…'}</div>
  const { view, can_edit: canEdit } = data
  const active = data.cards.filter(c => c.is_active), stopped = data.cards.length - active.length
  const compact = props.mode === 'contact' && !!props.compactEmpty && data.cards.length === 0
  const ownerChoice = (cur: 'vendor' | 'contact' | null, set: (o: 'vendor' | 'contact') => void, contactId: string, setContact: (id: string) => void) => (
    <div className="space-y-1.5">
      {props.mode === 'vendor' && !data.individual && (
        <label className="flex items-center gap-2 text-sm text-slate-900">
          <input type="radio" checked={cur === 'vendor'} onChange={() => set('vendor')} />
          <span><b>지점 카드</b> <span className="text-slate-600">(법인 · 지점 공용) — {props.vendorName}에 저장</span></span>
        </label>
      )}
      <label className="flex items-center gap-2 text-sm text-slate-900 flex-wrap">
        <input type="radio" checked={cur === 'contact'} onChange={() => set('contact')} disabled={props.mode === 'vendor' && !(data.contacts?.length)} />
        <span><b>고객 개인 카드</b></span>
        {props.mode === 'vendor'
          ? (data.contacts?.length
            ? <Select kind="pick" fieldSize="sm" className="!w-48" value={contactId} onChange={e => { setContact(e.target.value); set('contact') }}>
                {data.contacts.map(c => <option key={c.id} value={c.id}>{c.label}</option>)}
              </Select>
            : <span className="text-xs text-slate-500">이 지점에 등록된 담당자가 없습니다 — 담당자를 먼저 추가하세요</span>)
          : <span className="text-slate-600">— {data.contact_label}에게 저장</span>}
      </label>
    </div>
  )

  return (
    <div id="pay-info" className={`${cardCls} p-4 mt-4`}>
      <div className="flex items-center justify-between gap-2 flex-wrap">
        <div className="text-sm font-bold text-slate-900">
          {props.mode === 'vendor' ? '결제 · 계산서 정보' : '이 고객의 카드'}
          <span className="ml-2 font-normal text-slate-500">카드 {active.length}개{stopped ? ` · 사용 중지 ${stopped}개` : ''}</span>
        </div>
        {canEdit && data.ready && <Button size="sm" onClick={() => openRegister()}>카드 등록</Button>}
      </div>
      {!data.ready && <div className="mt-2 px-3 py-2 rounded-lg bg-amber-50 border border-amber-200 text-xs text-amber-800">{data.hint}</div>}
      {err && <div className="mt-2 px-3 py-2 rounded-lg bg-red-50 border border-red-200 text-xs text-red-700">{err}</div>}
      {msg && <div className="mt-2 px-3 py-2 rounded-lg bg-slate-900 text-white text-xs">{msg}</div>}

      {props.mode === 'vendor' && (
        <div className="mt-3 grid md:grid-cols-3 gap-3">
          <Field label="계산서 이메일" hint="상담일지 · 주문에 자동으로 들어갑니다">
            <div className="flex gap-1.5">
              <Input value={email} disabled={!canEdit || !data.ready} onChange={e => setEmail(e.target.value)} placeholder="tax@example.co.kr" />
              {canEdit && data.ready && email.trim() !== (data.invoice_email ?? '') && (
                <button type="button" disabled={busy} onClick={saveEmail} className={btnCls('primary', 'md', 'shrink-0')}>저장</button>
              )}
            </div>
          </Field>
          <Field label="청구처(계산서 법인)"><Input kind="auto" readOnly value={data.billing?.name ?? '(지정 안 함 — 이 매출처로 발행)'} /></Field>
          <Field label="청구처의 계산서 이메일" hint="이 지점이 비어 있으면 이 주소를 씁니다"><Input kind="auto" readOnly value={data.billing ? (data.billing.invoice_email ?? '(미입력)') : '-'} /></Field>
        </div>
      )}

      {data.cards.length > 0 ? (
        <div className="mt-3 overflow-x-auto">
          <table className={tbl.table}>
            <thead><tr>
              <th className={tbl.th}>붙은 곳</th><th className={tbl.th}>별명</th><th className={tbl.th}>카드번호</th><th className={tbl.th}>유효기간</th>
              {props.mode === 'vendor' && <th className={tbl.th}>카드매출 연결</th>}<th className={tbl.th}></th>
            </tr></thead>
            <tbody>
              {data.cards.map(c => {
                const s = c.id ? shown[c.id] : undefined
                return (
                  <tr key={c.id ?? c.vkey} className={`${tbl.tr} ${c.is_active ? '' : 'opacity-60'}`}>
                    <td className={tbl.td}>
                      {c.owner === 'vendor'
                        ? <Badge tone="blue">지점</Badge>
                        : <><span className="inline-block px-2 py-px rounded text-xs font-bold bg-violet-100 text-violet-700">고객</span> <span className="text-slate-900">{c.owner_name}</span></>}
                      {!c.is_active && <Badge tone="gray" className="ml-1">사용 중지</Badge>}
                    </td>
                    <td className={tbl.td}>{c.label ?? <span className="text-slate-500">{c.owner === 'vendor' ? '지점 카드' : '개인 카드'}</span>}</td>
                    <td className={`${tbl.td} font-mono whitespace-nowrap`}>
                      {view === 'none' ? <span className="font-sans text-slate-500">번호 비공개</span> : (s?.number ?? c.masked)}
                      {c.keep === 'temp' ? <Badge tone="amber" className="ml-1.5 font-sans">{cardKeepText(c)}</Badge>
                        : c.keep === 'purged' ? <Badge tone="gray" className="ml-1.5 font-sans">{cardKeepText(c)}</Badge>
                        : !c.has_number && <Badge tone="amber" className="ml-1.5 font-sans">전체 번호 없음</Badge>}
                      {c.keep === 'temp' && <span className="ml-1.5 font-sans text-xs text-slate-600">결제 기록에서만 볼 수 있음</span>}
                    </td>
                    <td className={`${tbl.td} font-mono`}>{!c.has_expiry ? <span className="text-slate-400">-</span> : view === 'none' ? <span className="font-sans text-slate-500">비공개</span> : (s?.expiry ?? '**/**')}</td>
                    {props.mode === 'vendor' && <td className={`${tbl.td} whitespace-nowrap text-slate-700`}>{c.sales_count ? `${c.sales_count}건 · 최근 ${c.last_sale ?? '-'}` : <span className="text-slate-400">-</span>}</td>}
                    <td className={`${tbl.td} whitespace-nowrap`}>
                      <div className="flex gap-1 justify-end">
                        {c.id && c.has_number && c.keep !== 'temp' && view === 'full' && <button type="button" onClick={() => reveal(c)} className={btnCls('secondary', 'sm')}>{s ? '가리기' : '전체 보기'}</button>}
                        {canEdit && c.id && <button type="button" onClick={() => { setDlgErr(null); setEdit({ card: c, label: c.label ?? '', expiry: '', owner: c.owner, contactId: c.owner === 'contact' ? c.owner_id : data.contacts?.[0]?.id ?? '' }) }} className={btnCls('secondary', 'sm')}>수정</button>}
                        {canEdit && !c.has_number && props.mode === 'vendor' && <button type="button" onClick={() => openRegister({ lockVendor: c.owner === 'vendor' })} className={btnCls('secondary', 'sm')}>전체 번호 입력</button>}
                        {canEdit && c.id && <button type="button" onClick={() => toggleActive(c)} className={btnCls('secondary', 'sm')}>{c.is_active ? '사용 중지' : '다시 사용'}</button>}
                        {canEdit && !c.id && <button type="button" onClick={() => removeVirtual(c)} className={btnCls('secondary', 'sm')}>자동 연결 해제</button>}
                      </div>
                    </td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        </div>
      ) : data.ready && !compact && <div className="mt-3 text-sm text-slate-500">등록된 카드가 없습니다.</div>}

      <div className={`mt-2 text-xs text-slate-500 leading-relaxed ${compact ? 'hidden' : ''}`}>
        {view === 'full' ? '기본은 가려서 보입니다. "전체 보기"를 누르면 30초 동안 전체 번호 · 유효기간이 보이고, 누가 언제 봤는지 기록이 남습니다.'
          : view === 'masked' ? '앞 6 · 뒤 4자리만 보입니다. 전체 번호는 "카드 정보 보기"가 전체인 계정만 볼 수 있습니다.'
          : '이 계정은 카드번호가 보이지 않습니다(이름만 표시).'}
        {props.mode === 'vendor' && ' "전체 번호 없음"은 카드매출 자동 연결용으로 쌓인 가려진 번호입니다 — 같은 카드의 전체 번호를 등록하면 그 줄에 채워집니다.'}
      </div>

      {reg && (
        <CardRegisterDialog endpoint="/api/vendor-hub/cards" from={props.mode} preset={reg.preset}
          vendor={props.mode === 'vendor' && !data.individual ? { id: props.vendorId, name: props.vendorName } : null}
          contacts={props.mode === 'contact' ? [{ id: props.contactId, label: data.contact_label ?? '이 고객' }] : data.contacts ?? []}
          onClose={() => setReg(null)}
          onDone={r => { setReg(null); flash(registerDoneText(r)); load() }} />
      )}

      {edit && (
        <Modal title="카드 수정" desc={`${edit.card.owner === 'vendor' ? '지점 카드' : `${edit.card.owner_name} 개인 카드`}${view !== 'none' && edit.card.masked ? ` · ${edit.card.masked}` : ''}`}
          onClose={() => setEdit(null)} size="md"
          footer={<><Button onClick={() => setEdit(null)}>취소</Button><Button variant="primary" disabled={busy} onClick={submitEdit}>저장</Button></>}>
          <div className="space-y-3">
            {props.mode === 'vendor' && (
              <Field label="붙은 곳" hint="잘못 골랐을 때 여기서 바꿉니다 — 이 카드를 쓴 상담 · 주문 · 결제 기록은 그대로 따라옵니다">
                {ownerChoice(edit.owner, o => setEdit(x => x && { ...x, owner: o }), edit.contactId, id => setEdit(x => x && { ...x, contactId: id }))}
              </Field>
            )}
            <div className="grid grid-cols-3 gap-3">
              <Field label="별명" className="col-span-2"><Input value={edit.label} onChange={e => setEdit(x => x && { ...x, label: e.target.value })} /></Field>
              <Field label="유효기간" hint="새 값을 넣을 때만 바뀝니다">
                <Input className="font-mono" inputMode="numeric" autoComplete="off" value={edit.expiry} placeholder="MM/YY" onChange={e => setEdit(x => x && { ...x, expiry: fmtExpiry(e.target.value) })} />
              </Field>
            </div>
            {dlgErr && <div className="px-3 py-2 rounded-lg bg-red-50 border border-red-200 text-xs text-red-700">{dlgErr}</div>}
            <div className="text-xs text-slate-500">카드번호 자체는 고칠 수 없습니다 — 번호가 바뀌었으면 이 카드를 사용 중지하고 새로 등록하세요.</div>
          </div>
        </Modal>
      )}
    </div>
  )
}
