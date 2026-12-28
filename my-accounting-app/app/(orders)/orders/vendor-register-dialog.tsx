'use client'

// 매출처 등록 · 변경 창 (2026-12-17 — 개편 3단계. 시안 docs/mockups/매출처_소속업체_재발방지_시안.html 7번 탭 ·
// 기획서 docs/mockups/매출처_담당자_별칭_개편_기획서.html 3장). 상담일지 · 주문서가 함께 쓴다.
// 전에는 업체 정보 카드 아래에 패널 3종(지점 · 담당자 · 개인 고객)이 따로 펼쳐졌다 — 창 하나로 모으고 지점 + 담당자를 한 번에 등록한다.
// 1차(이 파일): 새 지점 등록 / 담당자 추가 · 교체. 2차(4단계, 2026-12-18): 담당자 이동 / 지점 이름 변경(vendor-change-tabs.tsx) · 은행 점포 대조 · 직함 변경.
// 저장은 기존 API 그대로(/api/orders-portal/masters — create_sales_vendor · create_individual · add_contact). 새 표 없음.
// 창이 하지 않는 것: 사업자번호 · 청구처 · 카드 · 소속 업체 변경(매출처 상세), 이미 저장된 주문의 표기 고치기.
import { useEffect, useMemo, useState } from 'react'
import { Modal } from '@/components/ui/modal'
import { Button, Field, fieldBox } from '@/components/ui/kit'
import { contactLabel } from '@/lib/contact-label'
import { BranchStdHint, ExistingVendorNote, GroupStdHint, NamePreview, useVendorNameCheck } from '@/components/vendors/vendor-name-hints'
import { asgPlace, useCustomerSearch, type CustomerAsg, type CustomerHit } from './customer-search'
import type { ContactOpt, Employee, Vendor, VendorGroup } from './form-shared'
import { MoveTab, RenameTab, type MovePerson } from './vendor-change-tabs'

export type RegisterTask = 'branch' | 'move' | 'rename' | 'contact'
export interface RegisterInitial {
  task: RegisterTask
  groupId: string | null
  groupName: string
  branchName: string
  vendorId: string | null          // 화면에서 이미 고른 지점(담당자 추가 · 교체의 대상)
  vendorLabel?: string
  contactId?: string | null        // 화면에서 이미 고른 담당자(담당자 이동의 대상)
  contactLabelName?: string
  contactName: string
  contactTitle: string
  contactPhone: string
}
export interface RegisterResult {
  group_id: string | null
  group_name: string | null
  vendor_id: string
  vendor_name: string
  individual: boolean
  vendor_created: boolean          // 새로 만들었거나 비활성에서 되살림 — 화면의 매출처 목록을 다시 읽어야 한다
  contact: { contact_id: string; name: string; title: string | null; phone: string | null; staff_employee_id: string | null } | null
  keep_contact?: boolean           // 지점 이름만 바꾼 경우 — 화면의 담당자는 그대로 둔다
  notice: string
}

const squash = (s: string) => s.replace(/^\s*(\(주\)|㈜|주식회사)\s*/, '').replace(/\s+/g, '').toLowerCase()
const post = async (body: Record<string, unknown>) => {
  const res = await fetch('/api/orders-portal/masters', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
  const json = await res.json().catch(() => ({}))
  return { ok: res.ok, status: res.status, json: json as Record<string, unknown> }
}
const TASKS: { id: RegisterTask; title: string; sub: string }[] = [
  { id: 'branch', title: '새 지점 등록', sub: '처음 거래하는 곳' },
  { id: 'move', title: '담당자 이동', sub: '다른 지점으로 옮김 · 겸임' },
  { id: 'rename', title: '지점 이름 변경', sub: '같은 곳인데 이름만 바뀜' },
  { id: 'contact', title: '담당자 추가 · 교체', sub: '고른 지점에 새 담당자' },
]

export default function VendorRegisterDialog({ source, groups, vendors, employees, canEditCustomers, initial, onClose, onDone }: {
  source: '상담일지' | '주문서'
  groups: VendorGroup[]
  vendors: Vendor[]                // 담당자 이동의 옮긴 곳 · 이름이 바뀐 지점을 고를 때 쓴다(화면에 이미 내려와 있는 목록)
  employees: Employee[]
  canEditCustomers: boolean        // 이전 담당자 종료 · 대표 지정(변경 조작) 노출
  initial: RegisterInitial
  onClose: () => void
  onDone: (r: RegisterResult) => void
}) {
  const [task, setTask] = useState<RegisterTask>(initial.task === 'contact' && !initial.vendorId ? 'branch' : initial.task)
  // 1. 업체 · 지점
  const [groupText, setGroupText] = useState(initial.groupName || groups.find(g => g.id === initial.groupId)?.name || '')
  const [branch, setBranch] = useState(initial.branchName)
  const selGroup = useMemo(() => {
    const k = squash(groupText)
    return k ? groups.find(g => squash(g.name) === k) ?? null : null
  }, [groupText, groups])
  const individual = !!selGroup?.is_individual
  const groupHits = useMemo(() => {
    const k = squash(groupText)
    if (!k || selGroup) return []
    return groups.filter(g => squash(g.name).includes(k)).slice(0, 6)
  }, [groupText, groups, selGroup])
  const check = useVendorNameCheck('/api/orders-portal/masters?name_check=1', groupText, branch,
    { groupId: selGroup?.id ?? null, groupName: selGroup?.name ?? null, enabled: task === 'branch' && !individual })
  const existingVendor = task === 'branch' && !individual && check.checked && !check.mismatch ? check.existing : null

  // 2. 담당자
  const targetVendorId = task === 'contact' ? initial.vendorId : existingVendor?.id ?? null
  const [current, setCurrent] = useState<ContactOpt[]>([])
  const [pick, setPick] = useState<string>('new')       // 'new' | 'none' | 기존 담당자 contact_id
  const [name, setName] = useState(initial.contactName)
  const [title, setTitle] = useState(initial.contactTitle)
  const [phone, setPhone] = useState(initial.contactPhone)
  const [staff, setStaff] = useState('')
  const [same, setSame] = useState<string | null>(null)  // 다른 지점의 같은 분(contact_id) | 'other'(다른 분) | null(아직 안 고름)
  const [endIds, setEndIds] = useState<Set<string>>(new Set())
  const [makeRep, setMakeRep] = useState(false)
  const [dups, setDups] = useState<{ contact_id: string; vendor_id: string; vendor_name?: string; name: string; title: string | null; phone: string | null; staff_employee_id: string | null }[]>([])
  const [forceNew, setForceNew] = useState(false)
  const [err, setErr] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [movePerson, setMovePerson] = useState<MovePerson | null>(initial.contactId ? { contact_id: initial.contactId, name: initial.contactLabelName ?? initial.contactName, phone: initial.contactPhone || null } : null)
  // 옮긴 곳의 기본값 — 화면에서 담당자를 이미 골랐으면 그 지점은 '지금 소속'이므로 비워 두고, 아니면 화면에서 고른 지점
  const [moveTo, setMoveTo] = useState<string | null>(initial.contactId ? null : initial.vendorId)
  const [retitle, setRetitle] = useState(false)          // 고른 담당자의 직함도 함께 바꾼다(117 이력)
  // 은행 점포 대조(121) — 그 은행에 없는 지점명인데 다른 은행에 같은 이름의 점포가 있으면 경고. 막지는 않고 한 번 확인받는다
  const [bank, setBank] = useState<{ key: string; elsewhere: { group_name: string; display_name: string; address: string | null }[] } | null>(null)
  const [bankAck, setBankAck] = useState<string | null>(null)

  useEffect(() => {
    setCurrent([]); setEndIds(new Set())
    if (!targetVendorId) return
    let alive = true
    fetch(`/api/orders-portal/masters?vendor_id=${targetVendorId}`).then(r => r.ok ? r.json() : null).then(j => {
      if (!alive || !j) return
      const list = (j.contacts ?? []) as ContactOpt[]
      setCurrent(list)
      // 적어 둔 이름이 이 지점에 이미 있으면 그 담당자를 고른 상태로
      const hit = list.find(c => squash(c.name) === squash(name))
      if (hit && task === 'branch') setPick(hit.contact_id)
    }).catch(() => {})
    return () => { alive = false }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [targetVendorId])
  useEffect(() => { setSame(null); setDups([]); setForceNew(false) }, [name, task])

  const bankKey = `${selGroup?.name ?? ''}\u0000${branch.trim()}`
  const bankApplies = task === 'branch' && !individual && !!selGroup && !!branch.trim() && check.checked && !check.existing
  useEffect(() => {
    if (!bankApplies || !selGroup) { setBank(null); return }
    let alive = true
    fetch(`/api/orders-portal/vendor-change?bank_check=1&group=${encodeURIComponent(selGroup.name)}&branch=${encodeURIComponent(branch.trim())}`)
      .then(r => r.ok ? r.json() : null).then(j => { if (alive) setBank(j && j.is_bank && !j.found && j.elsewhere?.length ? { key: bankKey, elsewhere: j.elsewhere } : null) }).catch(() => {})
    return () => { alive = false }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [bankApplies, bankKey])
  const bankWarn = bankApplies && bank?.key === bankKey ? bank : null

  // 고른 담당자의 직함이 적어 둔 직함과 다르면 함께 바꿀지 묻는다(기획서 2장 '라' — 승진). 변경 조작이라 수정 권한자에게만
  const titleTarget = pick !== 'new' && pick !== 'none' ? current.find(c => c.contact_id === pick) ?? null : null
  const titleDiff = canEditCustomers && !!targetVendorId && !!titleTarget && !!title.trim() && title.trim().replace(/님$/, '') !== (titleTarget.title ?? '')

  // 다른 곳에 같은 이름의 담당자(인물 마스터 전체) — 같은 분이면 인물을 새로 만들지 않는다
  const wantsNew = pick === 'new' && name.trim().length >= 2
  const search = useCustomerSearch(name, wantsNew)
  const elsewhere = useMemo(() => {
    if (!wantsNew) return []
    const out: { hit: CustomerHit; asg: CustomerAsg }[] = []
    for (const h of search.hits) {
      if (squash(h.name) !== squash(name)) continue
      if (targetVendorId && h.assignments.some(a => a.current && a.vendor_id === targetVendorId)) continue   // 이 지점에 이미 있는 분은 서버가 다시 쓴다
      const asg = h.assignments.find(a => a.current) ?? null
      if (asg) out.push({ hit: h, asg })
    }
    return out.slice(0, 4)
  }, [search.hits, name, wantsNew, targetVendorId])
  const inThisVendor = wantsNew ? current.find(c => squash(c.name) === squash(name)) ?? null : null
  const needSameChoice = elsewhere.length > 0 && !inThisVendor && same === null
  const sameHit = same && same !== 'other' ? elsewhere.find(e => e.hit.contact_id === same) ?? null : null

  const staffName = (id: string | null | undefined) => employees.find(e => e.id === id)?.name ?? ''
  const fullName = individual ? '' : check.input.fullName
  const vendorLabel = task === 'contact' ? (initial.vendorLabel ?? '') : (existingVendor?.name ?? fullName)

  // 등록 버튼을 끄는 이유(없으면 null)
  const blockReason = (() => {
    if (task === 'branch') {
      if (!groupText.trim()) return '업체를 입력하세요.'
      if (individual) {
        if (!sameHit && name.trim().length < 2) return '고객 이름을 입력하세요.'
        if (!staff) return '다올 담당을 고르세요.'
        if (needSameChoice) return '같은 이름의 고객이 있습니다 — 같은 분인지 골라 주세요.'
        return null
      }
      if (!check.checked) return '이름을 확인하는 중입니다.'
      if (check.mismatch) return '소속 업체가 다른 매출처라 쓸 수 없습니다 — 위 안내를 확인하세요.'
      if (bankWarn && bankAck !== bankKey) return '은행 점포 목록에 없는 지점명입니다 — 위 안내에서 골라 주세요.'
    } else if (!initial.vendorId) return '화면에서 지점을 먼저 고르세요.'
    if (pick === 'new') {
      if (task === 'contact' && name.trim().length < 2) return '담당자 이름을 입력하세요.'
      if (name.trim() && !inThisVendor) {
        if (!staff) return '다올 담당을 고르세요.'
        if (needSameChoice) return '다른 지점에 같은 이름의 담당자가 있습니다 — 같은 분인지 골라 주세요.'
      }
    }
    return null
  })()

  const summary = (() => {
    if (blockReason) return null
    const who = pick !== 'new' && pick !== 'none'
      ? (() => { const c = current.find(x => x.contact_id === pick); return c ? `담당자 ${contactLabel(c.name, c.title)}` : '' })()
      : pick === 'new' && name.trim()
        ? (inThisVendor ? `이 지점에 이미 있는 담당자 ${contactLabel(inThisVendor.name, inThisVendor.title)}`
          : sameHit ? `${contactLabel(sameHit.hit.name, title || sameHit.asg.title)}(${asgPlace(sameHit.asg)} 소속과 같은 분 — 소속만 하나 더)`
          : `새 담당자 ${contactLabel(name.trim(), title.trim() || null)}(다올 담당 ${staffName(staff)})`)
        : ''
    if (task === 'branch' && individual) {
      return sameHit
        ? `${contactLabel(sameHit.hit.name, sameHit.asg.title)}(${asgPlace(sameHit.asg)} 소속과 같은 분)의 개인 고객 매출처를 만들어 이 ${source === '상담일지' ? '상담' : '주문'}에 선택합니다. 인물은 새로 만들지 않습니다.`
        : `고객 1명 · 전용 매출처 1곳(개인 ${name.trim()})을 만들어 이 ${source === '상담일지' ? '상담' : '주문'}에 바로 선택합니다.`
    }
    const where = source === '상담일지' ? '상담' : '주문'
    if (task === 'branch') {
      return existingVendor
        ? `기존 매출처 ${existingVendor.name}${who ? ` · ${who}` : ''} — 이 ${where}에 선택합니다(매출처는 새로 만들지 않음).`
        : `매출처 1곳(${fullName})${who ? ` · ${who}` : ''} — 등록하고 이 ${where}에 바로 선택합니다.`
    }
    const extra = [endIds.size ? `이전 담당자 ${endIds.size}명의 소속을 오늘 날짜로 끝냅니다` : '', makeRep ? '대표 담당자로 지정합니다' : ''].filter(Boolean).join(' · ')
    return `${vendorLabel} ← ${who} — 이 지점에 붙이고 이 ${where}에 선택합니다.${extra ? ` ${extra}.` : ''}`
  })()

  const submit = async () => {
    if (blockReason || busy) return
    setBusy(true); setErr(null)
    try {
      // ── 개인 고객 ──
      if (task === 'branch' && individual && selGroup) {
        const r = await post({
          action: 'create_individual', group_id: selGroup.id, name: name.trim(), title: title.trim(), phone: phone.trim(), staff_employee_id: staff,
          ...(sameHit ? { existing_contact_id: sameHit.hit.contact_id } : {}), force_new: forceNew,
        })
        if (r.status === 409) { setDups((r.json.duplicates as typeof dups) ?? []); setErr(String(r.json.error ?? '같은 이름의 개인 고객이 있습니다.')); return }
        if (!r.ok) { setErr(String(r.json.error ?? '등록하지 못했습니다.')); return }
        onDone({
          group_id: selGroup.id, group_name: selGroup.name, vendor_id: String(r.json.vendor_id), vendor_name: String(r.json.vendor_name ?? ''), individual: true, vendor_created: true,
          contact: { contact_id: String(r.json.contact_id), name: sameHit?.hit.name ?? name.trim(), title: title.trim() || sameHit?.asg.title || null, phone: phone.trim() || sameHit?.hit.phone || null, staff_employee_id: staff },
          notice: r.json.linked_existing ? '지점 담당자로 등록돼 있던 분의 개인 고객 매출처를 만들었습니다 — 인물은 하나로 이어집니다.' : '개인 고객을 등록했습니다 — 고객 전용 매출처가 함께 만들어졌습니다.',
        })
        return
      }

      // ── 지점(새로 또는 기존) ──
      let vendorId = initial.vendorId ?? ''
      let vendorName = initial.vendorLabel ?? ''
      let groupId: string | null = initial.groupId
      let groupName: string | null = groups.find(g => g.id === initial.groupId)?.name ?? null
      let created = false
      const notes: string[] = []
      const newPerson = pick === 'new' && !!name.trim() && !inThisVendor && !sameHit
      if (task === 'branch') {
        const r = await post({
          action: 'create_sales_vendor', group_id: selGroup?.id, group_name: groupText.trim(), branch_name: branch.trim(),
          ...(newPerson ? { contact_name: name.trim(), contact_title: title.trim(), contact_phone: phone.trim(), staff_employee_id: staff } : {}),
        })
        if (!r.ok) { setErr(String(r.json.error ?? '등록하지 못했습니다.')); return }
        vendorId = String(r.json.vendor_id); vendorName = String(r.json.vendor_name ?? '')
        groupId = (r.json.group_id as string | null) ?? null; groupName = (r.json.group_name as string | null) ?? null
        created = !r.json.vendor_reused || !!r.json.vendor_reactivated
        notes.push(r.json.vendor_reactivated ? '비활성이던 같은 이름의 지점을 다시 사용합니다(새로 만들지 않음)' : r.json.vendor_reused ? '기존 지점을 선택했습니다' : '지점을 매출처 마스터에 등록했습니다')
        if (newPerson && r.json.contact_id) {
          notes.push(r.json.contact_reused ? '기존 담당자에 연결했습니다' : '담당자를 등록했습니다')
          onDone({ group_id: groupId, group_name: groupName, vendor_id: vendorId, vendor_name: vendorName, individual: false, vendor_created: created,
            contact: { contact_id: String(r.json.contact_id), name: name.trim(), title: title.trim() || null, phone: phone.trim() || null, staff_employee_id: staff },
            notice: notes.join(' · ') + ' — 매출처 목록에 반영됩니다.' })
          return
        }
      }

      // ── 담당자 ──
      let contact: RegisterResult['contact'] = null
      if (pick !== 'new' && pick !== 'none') {
        const c = current.find(x => x.contact_id === pick)
        if (c) contact = { contact_id: c.contact_id, name: c.name, title: c.title, phone: c.phone, staff_employee_id: c.staff_employee_id ?? null }
        if (c && titleDiff && retitle) {
          const tr = await fetch('/api/orders-portal/vendor-change', { method: 'POST', headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ action: 'change_title', vendor_id: vendorId, contact_id: c.contact_id, title: title.trim() }) })
          if (tr.ok) { contact = { ...contact!, title: title.trim().replace(/님$/, '') }; notes.push(`직함을 ${title.trim().replace(/님$/, '')}(으)로 바꿨습니다`) }
          else notes.push('직함은 바꾸지 못했습니다')
        }
      } else if (pick === 'new' && name.trim()) {
        const r = await post({
          action: 'add_contact', vendor_id: vendorId, name: name.trim(), title: title.trim(), phone: phone.trim(), staff_employee_id: staff,
          ...(sameHit ? { existing_contact_id: sameHit.hit.contact_id } : {}),
          ...(task === 'contact' && endIds.size ? { end_contact_ids: Array.from(endIds) } : {}),
          ...(task === 'contact' && makeRep ? { make_representative: true } : {}),
        })
        if (!r.ok) { setErr(String(r.json.error ?? '담당자를 등록하지 못했습니다.') + (notes.length ? ` (${notes.join(' · ')})` : '')); return }
        const reused = inThisVendor
        contact = {
          contact_id: String(r.json.contact_id), name: sameHit?.hit.name ?? reused?.name ?? name.trim(),
          title: reused ? reused.title : title.trim() || sameHit?.asg.title || null,
          phone: reused ? reused.phone : phone.trim() || sameHit?.hit.phone || null,
          staff_employee_id: reused ? reused.staff_employee_id ?? null : staff,
        }
        notes.push(r.json.reused ? '이 지점에 이미 있는 담당자를 선택했습니다' : sameHit ? '같은 분의 소속을 이 지점에 하나 더 붙였습니다' : '담당자를 등록했습니다')
        if (Number(r.json.ended ?? 0) > 0) notes.push(`이전 담당자 ${r.json.ended}명의 소속을 끝냈습니다`)
        if (r.json.representative) notes.push('대표 담당자로 지정했습니다')
      }
      onDone({ group_id: groupId, group_name: groupName, vendor_id: vendorId, vendor_name: vendorName, individual: false, vendor_created: created, contact,
        notice: notes.join(' · ') + (created ? ' — 매출처 목록에 반영됩니다.' : '') })
    } finally { setBusy(false) }
  }

  const contactFields = (
    <div className="grid grid-cols-2 md:grid-cols-4 gap-x-3 gap-y-2">
      <Field label={individual ? '고객 이름' : '이름'} required={task === 'contact' || individual} hint="직함 · 님 제외">
        <input value={name} onChange={e => setName(e.target.value)} disabled={busy} placeholder="예: 권오병" className={fieldBox()} />
      </Field>
      <Field label="직함">
        <input value={title} onChange={e => setTitle(e.target.value)} disabled={busy} placeholder="예: 부장" className={fieldBox()} />
      </Field>
      <Field label="핸드폰">
        <input value={phone} onChange={e => setPhone(e.target.value)} disabled={busy} placeholder="010-" className={fieldBox()} />
      </Field>
      <Field label="다올 담당" required={!!name.trim() || individual}>
        <select value={staff} onChange={e => setStaff(e.target.value)} disabled={busy} className={fieldBox({ kind: 'pick' })}>
          <option value="">선택</option>
          {employees.map(e => <option key={e.id} value={e.id}>{e.name}</option>)}
        </select>
      </Field>
    </div>
  )
  const sameBox = (inThisVendor && !individual) ? (
    <div className="mt-2 rounded-lg border border-blue-200 bg-blue-50 px-3 py-2 text-xs text-blue-800">
      이 지점에 이미 <b>{contactLabel(inThisVendor.name, inThisVendor.title)}</b>이(가) 있습니다 — 새로 만들지 않고 이 담당자를 선택합니다.
    </div>
  ) : elsewhere.length > 0 ? (
    <div className="mt-2 rounded-lg border border-amber-300 bg-amber-50 px-3 py-2 text-xs text-amber-900 leading-relaxed">
      <b>{individual ? '다른 곳에 같은 이름의 고객이 있습니다' : '다른 지점에 같은 이름의 담당자가 있습니다'}</b> — 같은 분이면 인물을 새로 만들지 않습니다.
      <div className="mt-1.5 space-y-1">
        {elsewhere.map(({ hit, asg }) => (
          <label key={hit.contact_id} className="flex items-start gap-2">
            <input type="radio" name="same-person" className="mt-0.5" checked={same === hit.contact_id} onChange={() => setSame(hit.contact_id)} disabled={busy} />
            <span>같은 분 — <b>{contactLabel(hit.name, asg.title)}</b> ({asgPlace(asg)}{hit.phone ? ` · ${hit.phone}` : ''})
              <span className="text-amber-800"> {individual ? '· 이 고객으로 등록' : '· 이 지점에도 소속을 하나 더 붙입니다(겸임)'}</span></span>
          </label>
        ))}
        <label className="flex items-start gap-2">
          <input type="radio" name="same-person" className="mt-0.5" checked={same === 'other'} onChange={() => setSame('other')} disabled={busy} />
          <span>다른 분 — 새로 등록</span>
        </label>
      </div>
      {!individual && (
        <div className="mt-1 text-amber-800">
          지점을 옮겨 온 것이면{' '}
          {targetVendorId && elsewhere[0]
            ? <button type="button" disabled={busy} className="underline font-semibold"
                onClick={() => { setMovePerson({ contact_id: elsewhere[0].hit.contact_id, name: elsewhere[0].hit.name, phone: elsewhere[0].hit.phone }); setMoveTo(targetVendorId); setTask('move'); setErr(null) }}>담당자 이동으로</button>
            : <>지점을 먼저 등록한 뒤 &lsquo;담당자 이동&rsquo;을 쓰세요</>}
          {' '}— 이전 지점의 소속을 끝냅니다.
        </div>
      )}
    </div>
  ) : null

  return (
    <Modal title="매출처 등록 · 변경" size="lg" onClose={busy ? undefined : onClose}
      desc={`${source}에 적은 내용을 미리 채웠습니다. 저장하면 이 ${source === '상담일지' ? '상담' : '주문'}에 바로 선택됩니다.`}
      footer={task === 'move' || task === 'rename' ? undefined : <>
        {blockReason && <span className="mr-auto self-center text-xs text-slate-600">{blockReason}</span>}
        <Button onClick={onClose} disabled={busy}>취소</Button>
        <Button variant="primary" onClick={submit} disabled={busy || !!blockReason}>
          {busy ? '등록 중...' : task === 'branch' && existingVendor && (pick !== 'new' || !name.trim() || !!inThisVendor) ? '선택' : '등록하고 선택'}
        </Button>
      </>}>
      <div className="grid grid-cols-2 md:grid-cols-4 gap-2">
        {TASKS.map(t => {
          const off = t.id === 'contact' && !initial.vendorId
          return (
            <button key={t.id} type="button" disabled={busy || off} onClick={() => { setTask(t.id); setErr(null); setPick('new'); setRetitle(false) }}
              title={off ? '화면에서 지점을 먼저 고르면 쓸 수 있습니다' : undefined}
              className={`text-left rounded-lg border px-3 py-2 disabled:opacity-50 ${task === t.id ? 'border-slate-900 ring-1 ring-slate-900 bg-slate-50' : 'border-slate-300 hover:border-slate-500'}`}>
              <div className="text-sm font-bold text-slate-900">{t.title}</div>
              <div className="text-xs text-slate-600">{t.sub}</div>
            </button>
          )
        })}
      </div>

      {task === 'move' ? (
        <MoveTab key={`${movePerson?.contact_id ?? 'none'}:${moveTo ?? ''}`} source={source} vendors={vendors} groups={groups} employees={employees} canEdit={canEditCustomers}
          person={movePerson} personQuery={initial.contactName} toVendorId={moveTo} newTitle={movePerson && !initial.contactId ? title : ''}
          onClose={onClose} onDone={onDone} />
      ) : task === 'rename' ? (
        <RenameTab source={source} vendors={vendors} groups={groups} canEdit={canEditCustomers} vendorId={initial.vendorId} newBranch={initial.vendorId ? '' : initial.branchName}
          onClose={onClose} onDone={onDone} />
      ) : task === 'branch' ? (
        <>
          <div className="mt-4 text-xs font-bold text-slate-800">1. 업체 · 지점</div>
          <div className="mt-1.5 grid grid-cols-2 gap-3">
            <Field label="업체(은행)" required hint={selGroup ? '등록된 업체' : groupText.trim() ? '목록에 없으면 새 업체로 등록됩니다' : undefined}>
              <input value={groupText} onChange={e => setGroupText(e.target.value)} disabled={busy} placeholder="예: 하나은행" className={fieldBox({ kind: selGroup ? 'pick' : 'free' })} />
              {groupHits.length > 0 && (
                <div className="mt-1 flex flex-wrap gap-1">
                  {groupHits.map(g => (
                    <button key={g.id} type="button" onClick={() => setGroupText(g.name)}
                      className="px-1.5 py-0.5 rounded border border-blue-200 bg-blue-50 text-xs text-blue-700 hover:bg-blue-100">{g.name}</button>
                  ))}
                </div>
              )}
            </Field>
            <Field label="지점(부서)명" hint={individual ? undefined : '없으면 비움(단일 업체)'}>
              {individual
                ? <div className={fieldBox({ kind: 'auto', extra: 'flex items-center' })}>개인 고객은 지점 없음 — 전용 매출처 자동 생성</div>
                : <input value={branch} onChange={e => setBranch(e.target.value)} disabled={busy} placeholder="예: 오류동지점" className={fieldBox()} />}
            </Field>
          </div>
          {!individual && (groupText.trim() || branch.trim()) && (
            <div className="mt-2 space-y-1.5">
              <GroupStdHint c={check} onSuggest={n => setGroupText(n)} />
              <BranchStdHint c={check} />
              {check.checked && !check.existing && <NamePreview c={check} label="새 매출처로 등록됩니다 —" />}
              <ExistingVendorNote c={check} reuseInactive />
            </div>
          )}
          {bankWarn && selGroup && (
            <div className="mt-2 rounded-lg border border-amber-300 bg-amber-50 px-3 py-2 text-xs text-amber-900 leading-relaxed">
              <b>{selGroup.name} 점포 목록(은행연합회)에 &ldquo;{branch.trim()}&rdquo;이(가) 없습니다.</b> 같은 이름의 점포가 있는 은행:
              <div className="mt-1 space-y-1">
                {bankWarn.elsewhere.map(e => (
                  <div key={e.group_name} className="flex items-center gap-2 flex-wrap">
                    <span><b>{e.group_name} {e.display_name}</b>{e.address ? <span className="text-amber-800"> · {e.address}</span> : null}</span>
                    <button type="button" disabled={busy} onClick={() => { setGroupText(e.group_name); setBankAck(null) }}
                      className="px-2 py-0.5 rounded border border-amber-400 bg-white font-semibold hover:bg-amber-100">업체를 {e.group_name}(으)로 바꾸기</button>
                  </div>
                ))}
                <label className="flex items-center gap-2">
                  <input type="checkbox" checked={bankAck === bankKey} onChange={e => setBankAck(e.target.checked ? bankKey : null)} disabled={busy} />
                  <span><b>{selGroup.name}</b>이(가) 맞음 — 그대로 등록</span>
                </label>
              </div>
              <div className="mt-1 text-amber-800">본점 부서 · 팀 · 새로 생긴 점포는 목록에 없을 수 있어 막지는 않습니다.</div>
            </div>
          )}

          <div className="mt-4 text-xs font-bold text-slate-800">
            {individual ? '2. 고객' : '2. 담당자'}
            <span className="ml-1 font-normal text-slate-600">{individual ? '— 개인 고객은 필수' : existingVendor ? '— 이 지점의 담당자를 고르거나 새로 추가' : '— 선택. 비워 두고 지점만 등록해도 됩니다'}</span>
          </div>
          {!individual && existingVendor && (
            <div className="mt-1.5 space-y-1">
              {current.map(c => (
                <label key={c.contact_id} className={`flex items-center gap-2 px-2.5 py-1.5 rounded-lg border text-sm cursor-pointer ${pick === c.contact_id ? 'border-slate-900 ring-1 ring-slate-900' : 'border-slate-300'}`}>
                  <input type="radio" name="reg-contact" checked={pick === c.contact_id} onChange={() => setPick(c.contact_id)} disabled={busy} />
                  <span><b>{contactLabel(c.name, c.title)}</b>{c.is_representative ? <span className="ml-1 text-xs text-blue-700">대표</span> : null}
                    <span className="ml-1.5 text-xs text-slate-600">{[c.phone, staffName(c.staff_employee_id) ? `다올 ${staffName(c.staff_employee_id)}` : ''].filter(Boolean).join(' · ')}</span></span>
                </label>
              ))}
              <label className={`flex items-center gap-2 px-2.5 py-1.5 rounded-lg border text-sm cursor-pointer ${pick === 'new' ? 'border-slate-900 ring-1 ring-slate-900' : 'border-slate-300'}`}>
                <input type="radio" name="reg-contact" checked={pick === 'new'} onChange={() => setPick('new')} disabled={busy} />
                <span>+ 새 담당자 추가{!current.length && <span className="ml-1.5 text-xs text-slate-600">이 지점에 등록된 담당자가 없습니다</span>}</span>
              </label>
            </div>
          )}
          {titleDiff && titleTarget && (
            <label className="mt-2 flex items-start gap-2 rounded-lg border border-slate-300 px-3 py-2 text-xs text-slate-800">
              <input type="checkbox" className="mt-0.5" checked={retitle} onChange={e => setRetitle(e.target.checked)} disabled={busy} />
              <span>{source}에 적은 직함이 다릅니다 — <b>{contactLabel(titleTarget.name, null)}</b>의 직함을 <b>{title.trim().replace(/님$/, '')}</b>(으)로 바꾸기 <span className="text-slate-600">(지금: {titleTarget.title ?? '없음'} · 변경 이력에 남습니다)</span></span>
            </label>
          )}
          {(individual || pick === 'new') && <div className="mt-2">{contactFields}</div>}
          {(individual || pick === 'new') && sameBox}
          {individual && dups.length > 0 && (
            <div className="mt-2 rounded-lg border border-amber-300 bg-amber-50 px-3 py-2 text-xs text-amber-900">
              <b>같은 이름의 개인 고객이 이미 있습니다</b> — 같은 분이면 그 고객을 고르세요.
              <div className="mt-1 flex flex-wrap gap-1.5">
                {dups.map(d => (
                  <button key={d.contact_id} type="button" disabled={busy}
                    onClick={() => selGroup && onDone({ group_id: selGroup.id, group_name: selGroup.name, vendor_id: d.vendor_id, vendor_name: d.vendor_name ?? `개인 ${d.name}`, individual: true, vendor_created: false,
                      contact: { contact_id: d.contact_id, name: d.name, title: d.title, phone: d.phone, staff_employee_id: d.staff_employee_id }, notice: '이미 등록된 개인 고객을 선택했습니다.' })}
                    className="px-2 py-1 rounded border border-blue-300 bg-white text-blue-700 hover:bg-blue-50">{contactLabel(d.name, d.title)}{d.phone ? ` · ${d.phone}` : ''}</button>
                ))}
                <label className="flex items-center gap-1.5 ml-1"><input type="checkbox" checked={forceNew} onChange={e => setForceNew(e.target.checked)} disabled={busy} />다른 분 — 새 고객으로(전화번호 필요)</label>
              </div>
            </div>
          )}
        </>
      ) : (
        <>
          <div className="mt-4 grid grid-cols-2 gap-3">
            <Field label="지점" hint="화면에서 고른 지점">
              <div className={fieldBox({ kind: 'auto', extra: 'flex items-center' })}>{initial.vendorLabel || '-'}</div>
            </Field>
            <Field label="지금 담당자">
              <div className={fieldBox({ kind: 'auto', extra: 'h-auto min-h-9 py-1.5 whitespace-normal' })}>
                {current.length ? current.map(c => contactLabel(c.name, c.title) + (c.is_representative ? '(대표)' : '')).join(' · ') : '없음'}
              </div>
            </Field>
          </div>
          <div className="mt-3 text-xs font-bold text-slate-800">새 담당자</div>
          <div className="mt-1.5">{contactFields}</div>
          {sameBox}
          {canEditCustomers && current.length > 0 && !inThisVendor && (
            <div className="mt-3 rounded-lg border border-slate-300 px-3 py-2 text-xs text-slate-800 space-y-1">
              <div className="font-bold text-slate-700">교체인 경우</div>
              {current.map(c => (
                <label key={c.contact_id} className="flex items-start gap-2">
                  <input type="checkbox" className="mt-0.5" checked={endIds.has(c.contact_id)} disabled={busy}
                    onChange={e => setEndIds(prev => { const n = new Set(prev); if (e.target.checked) n.add(c.contact_id); else n.delete(c.contact_id); return n })} />
                  <span>이전 담당자 <b>{contactLabel(c.name, c.title)}</b>은(는) 이 지점을 떠났다 — 소속을 오늘 날짜로 끝낸다</span>
                </label>
              ))}
              <label className="flex items-start gap-2">
                <input type="checkbox" className="mt-0.5" checked={makeRep} onChange={e => setMakeRep(e.target.checked)} disabled={busy} />
                <span>새 담당자를 이 지점의 <b>대표 담당자</b>로</span>
              </label>
            </div>
          )}
          {!canEditCustomers && current.length > 0 && (
            <div className="mt-2 text-xs text-slate-600">이전 담당자의 소속 종료 · 대표 담당자 지정은 거래처 관리 수정 권한자가 고객 화면에서 합니다.</div>
          )}
        </>
      )}

      {task !== 'move' && task !== 'rename' && summary && (
        <div className="mt-3 rounded-lg border border-emerald-300 bg-emerald-50 px-3 py-2 text-xs text-emerald-900 leading-relaxed"><b>등록하면</b> {summary}</div>
      )}
      {task !== 'move' && task !== 'rename' && err && <div className="mt-2 rounded-lg border border-red-300 bg-red-50 px-3 py-2 text-xs text-red-800">{err}</div>}
      {task !== 'move' && task !== 'rename' && <div className="mt-2 text-xs text-slate-500">인물 마스터에는 이름만 저장됩니다 — 직함은 소속 정보로, 존칭은 표시에서 붙습니다. 사업자번호 · 청구처 · 카드 · 소속 업체 변경은 매출처 상세에서 합니다.</div>}
    </Modal>
  )
}
