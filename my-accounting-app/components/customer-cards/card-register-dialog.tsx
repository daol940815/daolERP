'use client'

import { useState } from 'react'
import { Button, Field, Input, Select } from '@/components/ui/kit'
import { Modal } from '@/components/ui/modal'

import { confirmDialog } from '@/components/ui/confirm-dialog'
import { CARD_TEMP_DAYS } from '@/lib/card-keep'
// 새 카드 입력 창 — 매출처 상세 · 담당자 상세 · 상담일지 · 주문서 공용 (122, 시안 3-1 탭)
//  - "누구 카드인가요?"는 반드시 사람이 고른다(기본 선택 없음). 지점이 없으면(개인 고객 · 담당자 화면) 고객 개인 카드로 고정.
//  - 서버가 묻는 확인 두 가지(검증 숫자 불일치 · 다른 곳에 같은 번호)는 창으로 한 번 더 받는다.
//  - 보안코드(CVC)는 입력 칸이 없다 — 저장하지 않는다.

export interface RegisterDone { id: string; owner: 'vendor' | 'contact'; reused: boolean; filled: boolean; auto_link: boolean; masked_only?: boolean; temp?: boolean }
export const fmtCardNumber = (v: string) => { const d = v.replace(/\D/g, '').slice(0, 16); return d.length === 15 ? `${d.slice(0, 4)}-${d.slice(4, 10)}-${d.slice(10)}` : (d.match(/.{1,4}/g) ?? []).join('-') }
export const fmtCardExpiry = (v: string) => { const d = v.replace(/\D/g, '').slice(0, 4); return d.length > 2 ? `${d.slice(0, 2)}/${d.slice(2)}` : d }
export const registerDoneText = (r: RegisterDone) =>
  r.masked_only && !r.reused ? '가려진 번호(앞 6 · 뒤 4)만 저장했습니다 — 임시 보관 기능(1318)이 아직 적용되지 않아 전체 번호 · 유효기간은 저장하지 않았습니다.'
  : r.temp ? `이번 결제용으로 등록했습니다 — 결제 기록을 저장하면 전체 번호 · 유효기간을 지웁니다(결제 기록이 없어도 ${CARD_TEMP_DAYS}일 뒤 자동으로 지움).`
  : r.reused ? '이미 등록된 카드입니다 — 유효기간 · 별명을 고쳤습니다.'
  : r.filled ? '가려진 번호만 있던 카드에 전체 번호를 채웠습니다.'
  : r.owner === 'vendor' && !r.auto_link ? '등록했습니다. 같은 번호가 다른 매출처에도 있어 이 카드의 카드매출은 자동으로 연결하지 않습니다(사람이 고릅니다).'
  : '카드를 등록했습니다.'

export default function CardRegisterDialog({ endpoint, from, vendor, contacts, preset = null, onClose, onDone }: {
  endpoint: string                                  // POST { action: 'register', ... } 를 받는 주소
  from: 'vendor' | 'contact' | 'consult' | 'order' | 'payrecord'
  vendor: { id: string; name: string } | null       // 지점 카드로 저장할 수 있는 매출처 (null = 지점 없음 — 고객 카드만)
  contacts: { id: string; label: string }[]         // 고객 개인 카드로 저장할 수 있는 사람(들)
  preset?: 'vendor' | 'contact' | null
  onClose: () => void
  onDone: (r: RegisterDone) => void
}) {
  const [owner, setOwner] = useState<'vendor' | 'contact' | null>(!vendor ? 'contact' : preset)
  const [contactId, setContactId] = useState(contacts[0]?.id ?? '')
  const [number, setNumber] = useState('')
  const [expiry, setExpiry] = useState('')
  const [label, setLabel] = useState('')
  const [consent, setConsent] = useState(false)   // false = 이번 결제에만 사용(임시 보관, 1318 — 기본) · true = 계속 보관(고객 동의, 1315)
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState<string | null>(null)

  const submit = async (flags: { confirm_luhn?: boolean; allow_dup?: boolean } = {}): Promise<void> => {
    if (!owner) { setErr('누구 카드인지 골라 주세요.'); return }
    const ownerId = owner === 'vendor' ? vendor?.id : contactId
    if (!ownerId) { setErr(owner === 'contact' ? '고객을 골라 주세요.' : '지점을 알 수 없습니다.'); return }
    setBusy(true); setErr(null)
    const res = await fetch(endpoint, { method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'register', owner, owner_id: ownerId, number, expiry, label, from, consent, ...flags }) })
    const json = await res.json().catch(() => ({})) as Record<string, unknown>
    setBusy(false)
    if (res.status === 409 && json.confirm) {
      if (!(await confirmDialog(`${json.message}\n\n${json.confirm === 'dup' ? '그래도 여기에 따로 등록할까요?' : '이 번호 그대로 저장할까요?'}`))) return
      return submit({ ...flags, ...(json.confirm === 'dup' ? { allow_dup: true } : { confirm_luhn: true }) })
    }
    if (!res.ok) { setErr(String(json.error ?? '등록 실패')); return }
    onDone({ id: String(json.id), owner, reused: json.reused === true, filled: json.filled === true, auto_link: json.auto_link === true, masked_only: json.masked_only === true, temp: !!json.temp_until })
  }

  return (
    <Modal title="새 카드 입력" onClose={onClose} size="md"
      footer={<><Button onClick={onClose}>취소</Button><Button variant="primary" disabled={busy} onClick={() => submit()}>등록</Button></>}>
      <div className="space-y-3">
        <Field label="누구 카드인가요?" required hint="지점 카드는 이 지점의 누가 주문해도 목록에 나오고, 고객 개인 카드는 고객이 지점을 옮겨도 따라갑니다">
          <div className="space-y-1.5">
            {vendor && (
              <label className="flex items-center gap-2 text-sm text-slate-900">
                <input type="radio" checked={owner === 'vendor'} onChange={() => setOwner('vendor')} />
                <span><b>지점 카드</b> <span className="text-slate-600">(법인 · 지점 공용) — {vendor.name}에 저장</span></span>
              </label>
            )}
            <label className="flex items-center gap-2 text-sm text-slate-900 flex-wrap">
              <input type="radio" checked={owner === 'contact'} onChange={() => setOwner('contact')} disabled={!contacts.length} />
              <span><b>고객 개인 카드</b></span>
              {contacts.length > 1
                ? <Select kind="pick" fieldSize="sm" className="!w-48" value={contactId} onChange={e => { setContactId(e.target.value); setOwner('contact') }}>
                    {contacts.map(c => <option key={c.id} value={c.id}>{c.label}</option>)}
                  </Select>
                : contacts.length === 1 ? <span className="text-slate-600">— {contacts[0].label}에게 저장</span>
                : <span className="text-xs text-slate-500">고객(담당자)을 먼저 골라야 고객 카드로 넣을 수 있습니다</span>}
            </label>
          </div>
        </Field>
        <div className="grid grid-cols-3 gap-3">
          <Field label="카드번호 (16자리 전체)" required className="col-span-2">
            <Input className="font-mono" inputMode="numeric" autoComplete="off" value={number} placeholder="0000-0000-0000-0000" onChange={e => setNumber(fmtCardNumber(e.target.value))} />
          </Field>
          <Field label="유효기간" required>
            <Input className="font-mono" inputMode="numeric" autoComplete="off" value={expiry} placeholder="MM/YY" onChange={e => setExpiry(fmtCardExpiry(e.target.value))} />
          </Field>
        </div>
        <Field label="별명" hint="드롭다운에 보이는 이름 — 비워 두면 '지점 카드' · '개인 카드'">
          <Input value={label} placeholder="예: 지점 공용, 명절 선물용" onChange={e => setLabel(e.target.value)} />
        </Field>
        <Field label="이 카드정보를 어떻게 보관할까요?" required>
          <div className="space-y-1.5">
            {([
              [false, '이번 결제에만 사용', `결제가 끝나면(결제 기록 저장) 전체 번호 · 유효기간을 바로 지웁니다. 결제 기록이 없어도 ${CARD_TEMP_DAYS}일 뒤 자동으로 지웁니다. 고객 동의 없이 쓸 수 있습니다.`],
              [true, '계속 보관 — 고객에게 안내하고 동의를 받았습니다', '다음 결제 때 다시 볼 수 있습니다. 유효기간이 지나거나 마지막 사용 후 1년이 지나면 자동으로 지웁니다.'],
            ] as const).map(([v, title, desc]) => (
              <label key={String(v)} className={`flex items-start gap-2 rounded-lg border px-3 py-2 text-sm cursor-pointer ${consent === v ? 'border-slate-900 bg-slate-50' : 'border-slate-300'}`}>
                <input type="radio" className="mt-0.5" checked={consent === v} onChange={() => setConsent(v)} />
                <span>
                  <b className="text-slate-900">{title}</b>{!v && <span className="ml-1.5 px-1.5 py-px rounded bg-amber-100 text-amber-800 text-xs font-semibold">임시 보관</span>}
                  <span className="block text-xs text-slate-600">{desc}</span>
                </span>
              </label>
            ))}
          </div>
        </Field>
        {err && <div className="px-3 py-2 rounded-lg bg-red-50 border border-red-200 text-xs text-red-700">{err}</div>}
        <div className="text-xs text-slate-500">입력하는 동안만 번호가 보이고, 등록하면 바로 가려집니다. 카드 뒷면 보안코드(CVC)는 저장하지 않습니다 — 입력 칸이 없습니다.</div>
      </div>
    </Modal>
  )
}
