'use client'
// 담당자 등록 창 (2026-12-04 사용자 승인 B안 — 시안 docs/mockups/담당자등록_창_시안.html)
// 전에는 브라우저 기본 창(prompt)으로 이름만 받고, 소속은 상세에서 따로 넣었다. 이제 이름 · 직함 · 소속 거래처 · 핸드폰 · 다올 담당을 한 번에.
// 저장은 기존 /api/contact-manager `create_contact` 그대로(새 저장 방식 없음) — 소속을 넣으면 다올 담당 필수(112)도 서버 규칙 그대로.
import { useEffect, useMemo, useRef, useState } from 'react'
import { Modal } from '@/components/ui/modal'
import { Button, Field, fieldBox } from '@/components/ui/kit'
import { contactLabel } from '@/lib/contact-label'

export interface ExistingContact { contact_id: string; name: string; vendor_name: string | null; title: string | null }
interface VendorOpt { id: string; name: string }
const norm = (s: string) => s.replace(/\s+/g, '').toLowerCase()

/** 미연결 담당자명(주문에 적힌 이름)을 새 인물로 등록할 때 — 소속은 그 주문의 거래처로 고정, 주문 표기(raw_name)도 함께 연결 */
export interface RegisterPreset { vendor: VendorOpt; rawName: string; name: string; title: string }

export default function ContactRegisterDialog({ existing, employees, defaultStaffName, preset, onClose, onDone }: {
  existing: ExistingContact[]                 // 같은 이름 미리 알림용 — 화면이 이미 가진 담당자 목록
  employees: { id: string; name: string }[]
  defaultStaffName?: string | null            // 로그인 직원 — 다올 담당 기본값
  preset?: RegisterPreset | null
  onClose: () => void
  onDone: (name: string) => void
}) {
  const [name, setName] = useState(preset?.name ?? '')
  const [title, setTitle] = useState(preset?.title ?? '')
  const [phone, setPhone] = useState('')
  const [vendor, setVendor] = useState<VendorOpt | null>(preset?.vendor ?? null)
  const [vq, setVq] = useState('')
  const [vopts, setVopts] = useState<VendorOpt[]>([])
  const [vopen, setVopen] = useState(false)
  const [staff, setStaff] = useState('')
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState('')
  const nameRef = useRef<HTMLInputElement>(null)
  useEffect(() => { nameRef.current?.focus() }, [])
  useEffect(() => {
    if (!staff && defaultStaffName) { const me = employees.find(e => e.name === defaultStaffName); if (me) setStaff(me.id) }
  }, [employees, defaultStaffName]) // eslint-disable-line react-hooks/exhaustive-deps

  // 소속 거래처 검색 — 기존 조회 주소(search_vendor) 사용, 입력이 멈춘 뒤 한 번만
  useEffect(() => {
    const q = vq.trim()
    if (vendor || q.length < 1) { setVopts([]); return }
    const t = setTimeout(async () => {
      try {
        const res = await fetch(`/api/contact-manager?search_vendor=${encodeURIComponent(q)}`)
        const json = await res.json()
        setVopts(res.ok ? (json.vendors ?? []) : [])
      } catch { setVopts([]) }
    }, 250)
    return () => clearTimeout(t)
  }, [vq, vendor])

  const same = useMemo(() => {
    const n = norm(name)
    return n.length >= 2 ? existing.filter(c => norm(c.name) === n).slice(0, 4) : []
  }, [name, existing])

  const save = async () => {
    const nm = name.trim()
    if (!nm) { setErr('이름을 넣어 주세요.'); return }
    if (vq.trim() && !vendor) { setErr('소속 거래처는 목록에서 골라 주세요. 지정하지 않으려면 칸을 비우세요.'); return }
    if (vendor && !staff) { setErr('소속 거래처를 넣으면 다올 담당을 골라야 합니다.'); return }
    setBusy(true); setErr('')
    try {
      const res = await fetch('/api/contact-manager', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'create_contact', name: nm, title: title.trim() || undefined, phone: phone.trim() || undefined,
          ...(vendor ? { vendor_id: vendor.id, staff_employee_id: staff } : {}),
          ...(preset ? { raw_name: preset.rawName } : {}),
        }),
      })
      const json = await res.json().catch(() => ({}))
      if (!res.ok) { setErr(json.error ?? '등록하지 못했습니다.'); return }
      onDone(nm)
    } catch { setErr('등록하지 못했습니다. 연결을 확인해 주세요.') } finally { setBusy(false) }
  }

  return (
    <Modal title={preset ? '신규 인물 등록' : '담당자 등록'}
      desc={preset
        ? `주문에 적힌 이름 "${preset.rawName}"을(를) 새 담당자로 등록하고 이 거래처의 주문과 연결합니다.`
        : '이름과 소속을 한 번에 등록합니다. 소속은 비워 두고 나중에 지정해도 됩니다.'}
      onClose={busy ? undefined : onClose}
      footer={<><Button onClick={onClose} disabled={busy}>취소</Button><Button variant="primary" onClick={save} disabled={busy}>{busy ? '등록 중...' : '등록'}</Button></>}>
      {same.length > 0 && (
        <div className="mb-3 px-2.5 py-2 rounded-lg border border-amber-300 bg-amber-50 text-xs text-amber-900">
          같은 이름이 {same.length}명 있습니다 — {same.map(c => `${contactLabel(c.name, c.title)}${c.vendor_name ? ` (${c.vendor_name})` : ' (소속 없음)'}`).join(', ')}.
          같은 사람이면 등록하지 말고 목록에서 그 담당자를 여세요.
        </div>
      )}
      <div className="grid grid-cols-2 gap-2.5">
        <Field label="이름" required hint="직함 · 님은 빼고">
          <input ref={nameRef} value={name} onChange={e => setName(e.target.value)} placeholder="예: 김수영" className={fieldBox()}
            onKeyDown={e => { if (e.key === 'Enter') save() }} />
        </Field>
        <Field label="직함">
          <input value={title} onChange={e => setTitle(e.target.value)} placeholder="예: 과장" className={fieldBox()} />
        </Field>
      </div>
      {preset ? (
        <Field label="소속 거래처" hint="이 주문의 거래처 — 바꿀 수 없음" className="mt-2.5">
          <input value={preset.vendor.name} readOnly className={fieldBox({ kind: 'auto' })} />
        </Field>
      ) : (
      <Field label="소속 거래처" hint="목록에서 선택" className="mt-2.5">
        <div className="relative">
          <input value={vendor ? vendor.name : vq} placeholder="매출처 검색 — 업체 · 지점명" className={fieldBox({ kind: 'pick' })}
            onChange={e => { setVendor(null); setVq(e.target.value); setVopen(true) }}
            onFocus={() => setVopen(true)} onBlur={() => setTimeout(() => setVopen(false), 150)} />
          {vendor && (
            <button type="button" onClick={() => { setVendor(null); setVq('') }} title="소속 지우기"
              className="absolute right-2 top-1/2 -translate-y-1/2 text-xs text-slate-600 hover:text-slate-900">지우기</button>
          )}
          {vopen && !vendor && vq.trim() && (
            <div className="absolute z-10 left-0 right-0 mt-1 max-h-36 overflow-y-auto bg-white border border-slate-400 rounded-lg shadow-lg text-sm">
              {vopts.length === 0
                ? <div className="px-3 py-2 text-xs text-slate-600">일치하는 매출처가 없습니다</div>
                : vopts.map(o => (
                  <button key={o.id} type="button" onMouseDown={e => { e.preventDefault(); setVendor(o); setVopen(false) }}
                    className="block w-full text-left px-3 py-1.5 border-b border-slate-200 hover:bg-slate-100">{o.name}</button>
                ))}
            </div>
          )}
        </div>
      </Field>
      )}
      <div className="grid grid-cols-2 gap-2.5 mt-2.5">
        <Field label="핸드폰">
          <input value={phone} onChange={e => setPhone(e.target.value)} placeholder="010-0000-0000" className={fieldBox()} />
        </Field>
        <Field label="다올 담당" required={!!vendor} hint={vendor ? undefined : '소속을 넣으면 필수'}>
          <select value={staff} onChange={e => setStaff(e.target.value)} className={fieldBox({ kind: 'pick' })}>
            <option value="">선택</option>
            {employees.map(e => <option key={e.id} value={e.id}>{e.name}</option>)}
          </select>
        </Field>
      </div>
      {err && <div className="mt-3 px-2.5 py-2 rounded-lg bg-red-50 text-xs text-red-700">{err}</div>}
    </Modal>
  )
}
