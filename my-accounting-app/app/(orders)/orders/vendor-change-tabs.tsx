'use client'

// 매출처 등록 · 변경 창 2차 — 담당자 이동 / 지점 이름 변경 (2026-12-18, 개편 4단계 · 기획서 2 · 3장)
// vendor-register-dialog.tsx 가 탭으로 끼운다. 저장: /api/orders-portal/vendor-change (lib/vendor-change.ts — 거래처 관리 수정 권한).
// 권한이 없으면 같은 칸을 채운 뒤 "변경 요청"(업무 요청이 내용이 채워져 새 창으로 열림)으로 바뀐다.
import { useEffect, useMemo, useState } from 'react'
import { Button, Field, fieldBox, tbl } from '@/components/ui/kit'
import { contactLabel } from '@/lib/contact-label'
import { asgPlace, useCustomerSearch } from './customer-search'
import { branchLabel } from './form-shared'
import type { Employee, Vendor, VendorGroup } from './form-shared'
import type { RegisterResult } from './vendor-register-dialog'

const squash = (s: string) => s.replace(/\s+/g, '').toLowerCase()
const auto = fieldBox({ kind: 'auto', extra: 'flex items-center' })
const requestHref = (title: string, lines: string[]) =>
  `/me/requests/new?title=${encodeURIComponent(title)}&content=${encodeURIComponent(lines.join('\n'))}`
// 이름을 바꾸며 함께 바꾼 주문 · 상담일지 글자 안내 (126)
const relabelNote = (x: unknown): string => {
  const r = x as { orders?: number; consultations?: number; skipped?: string | null } | null
  if (!r || r.skipped || !((r.orders ?? 0) + (r.consultations ?? 0))) return ''
  return ` · ${[r.orders ? `주문 ${r.orders}건` : '', r.consultations ? `상담일지 ${r.consultations}건` : ''].filter(Boolean).join(' · ')}의 글자도 새 이름으로 바꿨습니다`
}

const post = async (body: Record<string, unknown>) => {
  const res = await fetch('/api/orders-portal/vendor-change', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
  return { ok: res.ok, json: await res.json().catch(() => ({})) as Record<string, unknown> }
}

// 매출처 고르기 — 화면에 이미 내려와 있는 매출처 목록에서 이름으로 찾는다(개인 고객 매출처 제외)
function VendorPick({ vendors, groups, value, onPick, disabled, placeholder }: {
  vendors: Vendor[]; groups: VendorGroup[]; value: Vendor | null; onPick: (v: Vendor | null) => void; disabled?: boolean; placeholder: string
}) {
  const [q, setQ] = useState('')
  const hits = useMemo(() => {
    const k = squash(q)
    if (k.length < 2) return []
    return vendors.filter(v => !v.individual_contact_id && squash(v.name).includes(k)).slice(0, 8)
  }, [q, vendors])
  if (value) {
    return (
      <div className="flex items-center gap-2">
        <div className={auto}>{value.name}</div>
        <Button size="sm" onClick={() => { onPick(null); setQ('') }} disabled={disabled}>다시 고르기</Button>
      </div>
    )
  }
  return (
    <>
      <input value={q} onChange={e => setQ(e.target.value)} disabled={disabled} placeholder={placeholder} className={fieldBox()} />
      {hits.length > 0 && (
        <div className="mt-1 border border-slate-300 rounded-lg max-h-44 overflow-y-auto divide-y divide-slate-200">
          {hits.map(v => (
            <button key={v.id} type="button" onClick={() => onPick(v)} className="w-full text-left px-3 py-1.5 text-sm hover:bg-slate-100">
              {v.name} <span className="text-xs text-slate-600">{groups.find(g => g.id === v.group_id)?.name ?? ''}</span>
            </button>
          ))}
        </div>
      )}
      {squash(q).length >= 2 && !hits.length && <div className="mt-1 text-xs text-slate-600">찾는 지점이 없습니다 — 처음 거래하는 곳이면 &lsquo;새 지점 등록&rsquo;을 먼저 하세요.</div>}
    </>
  )
}

// ── 담당자 이동 ──────────────────────────────────────────
interface MoveAsg { assignment_id: string; vendor_id: string; vendor_name: string; title: string | null; is_representative: boolean; started_at: string | null; staff_employee_id: string | null; individual: boolean; orders: number }
interface MovePreview { contact: { id: string; name: string; phone: string | null }; to: { id: string; name: string }; current: MoveAsg[]; ends: string[]; already: boolean; blockers: string[] }
export interface MovePerson { contact_id: string; name: string; phone: string | null }

export function MoveTab({ source, vendors, groups, employees, canEdit, person: person0, personQuery, toVendorId, newTitle, onClose, onDone }: {
  source: '상담일지' | '주문서'
  vendors: Vendor[]; groups: VendorGroup[]; employees: Employee[]
  canEdit: boolean
  person?: MovePerson | null         // 미리 고른 담당자("같은 분 — 옮겨 온 것"에서 넘어온 경우 · 화면에서 고른 담당자)
  personQuery?: string               // 화면에 적어 둔 담당자 이름
  toVendorId?: string | null         // 화면에서 고른 지점 = 옮긴 곳
  newTitle?: string
  onClose: () => void
  onDone: (r: RegisterResult) => void
}) {
  const [person, setPerson] = useState<MovePerson | null>(person0 ?? null)
  const [q, setQ] = useState(personQuery ?? '')
  const search = useCustomerSearch(q, !person)
  const [to, setTo] = useState<Vendor | null>(vendors.find(v => v.id === toVendorId && !v.individual_contact_id) ?? null)
  const [pv, setPv] = useState<MovePreview | null>(null)
  // 기본 선택 없음 — 옮김 · 겸임 중 하나를 꼭 고른다(2026-12-28 사용자 확정: 그대로 눌러 소속이 끝나는 실수 방지)
  const [mode, setMode] = useState<'move' | 'add' | null>(null)
  const [title, setTitle] = useState(newTitle ?? '')
  const [titleTouched, setTitleTouched] = useState(!!newTitle)
  const [staff, setStaff] = useState('')
  const [err, setErr] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const where = source === '상담일지' ? '상담' : '주문'

  useEffect(() => {
    setPv(null); setErr(null)
    if (!person || !to) return
    let alive = true
    fetch(`/api/orders-portal/vendor-change?move=${person.contact_id}&to=${to.id}`).then(async r => {
      const j = await r.json().catch(() => ({}))
      if (!alive) return
      if (!r.ok) { setErr(j.error ?? '불러오지 못했습니다.'); return }
      const p = j.preview as MovePreview
      setPv(p)
      const from = p.current.find(a => p.ends.includes(a.assignment_id)) ?? p.current.find(a => !a.individual) ?? null
      const at = p.current.find(a => a.vendor_id === to.id) ?? null
      if (!titleTouched) setTitle(at?.title ?? from?.title ?? '')
      setStaff(s => s || at?.staff_employee_id || from?.staff_employee_id || '')
      if (!p.ends.length) setMode('add')
    })
    return () => { alive = false }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [person, to])

  const leaving = pv ? pv.current.filter(a => pv.ends.includes(a.assignment_id)) : []
  const block = !person ? '옮긴 담당자를 고르세요.' : !to ? '옮긴 곳(지점)을 고르세요.' : !pv ? (err ? err : '확인하는 중입니다.')
    : pv.blockers[0] ?? (!mode ? '옮김 · 겸임 중 하나를 골라 주세요.' : mode === 'add' && pv.already ? `이미 ${pv.to.name} 소속입니다.` : mode === 'move' && !leaving.length ? '끝낼 이전 소속이 없습니다 — 겸임을 고르세요.' : !pv.already && !staff ? '다올 담당을 고르세요.' : null)
  const label = person ? contactLabel(person.name, title.trim() || null) : ''
  const summary = block || !pv || !to ? null : mode === 'move'
    ? `${label} → ${pv.to.name} 소속으로 옮깁니다. ${leaving.map(a => a.vendor_name).join(', ')} 소속은 오늘 날짜로 끝나고 이력에 남습니다. 이 ${where}의 지점 · 담당자도 ${pv.to.name} · ${label}(으)로 바뀝니다. 이미 저장된 주문은 그때의 지점 주문으로 그대로 남습니다.`
    : `${label} — ${pv.to.name} 소속을 하나 더 붙입니다(겸임). 지금 소속은 그대로입니다. 이 ${where}의 지점 · 담당자가 ${pv.to.name} · ${label}(으)로 바뀝니다.`

  const submit = async () => {
    if (block || !person || !to || !pv || !mode) return
    setBusy(true); setErr(null)
    const r = await post({ action: 'move_contact', contact_id: person.contact_id, to_vendor_id: to.id, mode, title: title.trim(), staff_employee_id: staff })
    setBusy(false)
    if (!r.ok) { setErr(String(r.json.error ?? '옮기지 못했습니다.')); return }
    const g = groups.find(x => x.id === to.group_id)
    onDone({
      group_id: to.group_id ?? null, group_name: g?.name ?? null, vendor_id: to.id, vendor_name: to.name, individual: false, vendor_created: false,
      contact: { contact_id: person.contact_id, name: person.name, title: (r.json.title as string | null) ?? null, phone: person.phone, staff_employee_id: (r.json.staff_employee_id as string | null) ?? null },
      notice: (mode === 'move' ? `담당자 이동: ${label} → ${to.name} (이전 소속 ${r.json.ended}곳 종료)` : `겸임: ${label} — ${to.name} 소속을 하나 더 붙였습니다`)
        + (r.json.logged === false ? ' — 변경 이력은 123 마이그레이션 적용 뒤부터 남습니다' : ''),
    })
  }
  const reqHref = person && to ? requestHref(`담당자 이동 요청 — ${person.name} → ${to.name}`, [
    `담당자: ${contactLabel(person.name, null)}${person.phone ? ` (${person.phone})` : ''}`,
    `지금 소속: ${pv ? pv.current.map(a => `${a.vendor_name}${a.title ? ` ${a.title}` : ''}`).join(', ') || '없음' : ''}`,
    `옮긴 곳: ${to.name}`, `경우: ${mode === 'move' ? '옮김(이전 소속 종료)' : '겸임(소속 추가)'}`, title.trim() ? `새 직함: ${title.trim()}` : '', '',
    `${source}에서 요청 — 매출처 관리 수정 권한자가 '매출처 등록 · 변경 › 담당자 이동'으로 처리해 주세요.`,
  ].filter((l, i) => l || i === 5)) : ''

  return (
    <>
      <div className="mt-4 grid grid-cols-2 gap-3">
        <Field label="담당자" required hint={person ? undefined : '이름이나 전화번호로 찾기'}>
          {person ? (
            <div className="flex items-center gap-2">
              <div className={auto}>{contactLabel(person.name, null)}{person.phone ? ` · ${person.phone}` : ''}</div>
              <Button size="sm" onClick={() => { setPerson(null); setPv(null) }} disabled={busy}>다시 고르기</Button>
            </div>
          ) : (
            <>
              <input value={q} onChange={e => setQ(e.target.value)} disabled={busy} placeholder="예: 이예시" className={fieldBox()} autoFocus />
              {search.hits.length > 0 && (
                <div className="mt-1 border border-slate-300 rounded-lg max-h-44 overflow-y-auto divide-y divide-slate-200">
                  {search.hits.slice(0, 8).map(h => {
                    const cur = h.assignments.filter(a => a.current)
                    return (
                      <button key={h.contact_id} type="button" onClick={() => setPerson({ contact_id: h.contact_id, name: h.name, phone: h.phone })} className="w-full text-left px-3 py-1.5 text-sm hover:bg-slate-100">
                        <b>{h.name}</b> <span className="text-xs text-slate-600">{[cur.map(a => `${asgPlace(a)}${a.title ? ` ${a.title}` : ''}`).join(', ') || '현재 소속 없음', h.phone ?? ''].filter(Boolean).join(' · ')}</span>
                      </button>
                    )
                  })}
                </div>
              )}
              {q.trim().length >= 2 && !search.loading && !search.hits.length && <div className="mt-1 text-xs text-slate-600">마스터에 없는 담당자입니다 — 새 분이면 &lsquo;담당자 추가 · 교체&rsquo;를 쓰세요.</div>}
            </>
          )}
        </Field>
        <Field label="옮긴 곳" required hint={to ? undefined : '지점 이름으로 찾기'}>
          <VendorPick vendors={vendors} groups={groups} value={to} onPick={setTo} disabled={busy} placeholder="예: 다온지점" />
        </Field>
      </div>

      {pv && (
        <>
          <div className="mt-2.5 rounded-lg border border-slate-300 bg-slate-50 px-3 py-2 text-xs text-slate-800 leading-relaxed">
            <b>지금 소속</b>{' '}
            {pv.current.length ? pv.current.map(a => (
              <span key={a.assignment_id} className="mr-2 inline-block">
                {a.vendor_name}{a.title ? ` ${a.title}` : ''}{a.is_representative && !a.individual ? '(대표 담당자)' : ''}{a.individual ? '(개인 고객 — 그대로 둠)' : ''}
                <span className="text-slate-600">{a.started_at ? ` · ${a.started_at}부터` : ''}{a.orders ? ` · 주문 ${a.orders}건` : ''}</span>
              </span>
            )) : '없음'}
          </div>
          {pv.blockers.map((b, i) => <div key={i} className="mt-2 rounded-lg border border-red-300 bg-red-50 px-3 py-2 text-xs text-red-800">{b}</div>)}
          <div className="mt-3 text-xs font-bold text-slate-700">어떤 경우인가요? <span className="text-red-600">*</span></div>
          <div className="mt-1 space-y-1">
            <label className={`flex items-start gap-2 px-2.5 py-1.5 rounded-lg border text-sm ${mode === 'move' ? 'border-slate-900 ring-1 ring-slate-900' : 'border-slate-300'} ${leaving.length ? 'cursor-pointer' : 'opacity-50'}`}>
              <input type="radio" name="move-mode" className="mt-1" checked={mode === 'move'} disabled={busy || !leaving.length} onChange={() => setMode('move')} />
              <span><b>{pv.to.name}(으)로 옮김</b><span className="block text-xs text-slate-600">{leaving.length ? `${leaving.map(a => a.vendor_name).join(', ')} 소속은 오늘 날짜로 끝내고 이력에 남긴다. 그 지점에 다른 담당자가 없으면 "담당 공백"으로 잡힌다` : '끝낼 이전 소속이 없습니다'}</span></span>
            </label>
            <label className={`flex items-start gap-2 px-2.5 py-1.5 rounded-lg border text-sm ${mode === 'add' ? 'border-slate-900 ring-1 ring-slate-900' : 'border-slate-300'} ${pv.already ? 'opacity-50' : 'cursor-pointer'}`}>
              <input type="radio" name="move-mode" className="mt-1" checked={mode === 'add'} disabled={busy || pv.already} onChange={() => setMode('add')} />
              <span><b>두 지점을 함께 담당(겸임)</b><span className="block text-xs text-slate-600">{pv.already ? `이미 ${pv.to.name} 소속입니다` : `지금 소속은 그대로 두고 ${pv.to.name} 소속을 하나 더 붙인다`}</span></span>
            </label>
          </div>
          <div className="mt-2.5 grid grid-cols-2 gap-3">
            <Field label={`${pv.to.name}에서의 직함`} hint={leaving[0]?.title && leaving[0].title !== title.trim() ? `전: ${leaving[0].title}` : undefined}>
              <input value={title} onChange={e => { setTitle(e.target.value); setTitleTouched(true) }} disabled={busy} placeholder="예: 차장" className={fieldBox()} />
            </Field>
            <Field label="다올 담당" required={!pv.already}>
              <select value={staff} onChange={e => setStaff(e.target.value)} disabled={busy} className={fieldBox({ kind: 'pick' })}>
                <option value="">선택</option>
                {employees.map(e => <option key={e.id} value={e.id}>{e.name}</option>)}
              </select>
            </Field>
          </div>
        </>
      )}
      {summary && <div className="mt-3 rounded-lg border border-emerald-300 bg-emerald-50 px-3 py-2 text-xs text-emerald-900 leading-relaxed"><b>저장하면</b> {summary}</div>}
      {err && pv && <div className="mt-2 rounded-lg border border-red-300 bg-red-50 px-3 py-2 text-xs text-red-800">{err}</div>}
      <div className="mt-2 text-xs text-slate-500">떠난 지점의 후임은 &lsquo;담당자 추가 · 교체&rsquo;에서 등록합니다. 누가 · 언제 옮겼는지 양쪽 매출처의 변경 이력에 남습니다.</div>
      <TabFooter block={block} busy={busy} canEdit={canEdit} onClose={onClose} onSubmit={submit} label="옮기고 선택" reqHref={reqHref} />
    </>
  )
}

// ── 지점 이름 변경 ───────────────────────────────────────
interface RenamePreview {
  vendor: { id: string; name: string }; group_name: string | null; old_branch: string | null; new_name: string; orders: number
  existing: { id: string; name: string } | null; relink: { id: string; display_name: string } | null; children: number; blockers: string[]
  relabel?: { available: boolean; to_label: string; orders: number; consultations: number } | null   // 함께 바뀔 주문 · 상담일지 글자 (126)
}

export function RenameTab({ source, vendors, groups, canEdit, vendorId, newBranch, onClose, onDone }: {
  source: '상담일지' | '주문서'
  vendors: Vendor[]; groups: VendorGroup[]
  canEdit: boolean
  vendorId?: string | null            // 화면에서 고른 지점 = 이름이 바뀐 지점
  newBranch?: string                  // 화면에 적어 둔 새 지점명
  onClose: () => void
  onDone: (r: RegisterResult) => void
}) {
  const [v, setV] = useState<Vendor | null>(vendors.find(x => x.id === vendorId && !x.individual_contact_id) ?? null)
  const [branch, setBranch] = useState(newBranch ?? '')
  const [reason, setReason] = useState('')
  const [pv, setPv] = useState<RenamePreview | null>(null)
  const [err, setErr] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const gName = v ? groups.find(g => g.id === v.group_id)?.name ?? null : null

  useEffect(() => {
    setPv(null); setErr(null)
    if (!v || !branch.trim()) return
    let alive = true
    const t = setTimeout(() => {
      fetch(`/api/orders-portal/vendor-change?rename=${v.id}&branch=${encodeURIComponent(branch.trim())}`).then(async r => {
        const j = await r.json().catch(() => ({}))
        if (!alive) return
        if (!r.ok) { setErr(j.error ?? '불러오지 못했습니다.'); return }
        setPv(j.preview as RenamePreview)
      })
    }, 300)
    return () => { alive = false; clearTimeout(t) }
  }, [v, branch])

  const block = !v ? '이름이 바뀐 지점을 고르세요.' : !branch.trim() ? '새 지점명을 적으세요.' : !pv ? (err ?? '확인하는 중입니다.')
    : pv.blockers[0] ? '아래 안내를 확인하세요.' : reason.trim().length < 2 ? '변경 사유를 적으세요.' : null

  const submit = async () => {
    if (block || !v || !pv) return
    setBusy(true); setErr(null)
    const r = await post({ action: 'rename_branch', vendor_id: v.id, branch: branch.trim(), reason: reason.trim() })
    setBusy(false)
    if (!r.ok) { setErr(String(r.json.error ?? '이름을 바꾸지 못했습니다.')); return }
    onDone({
      group_id: v.group_id ?? null, group_name: gName, vendor_id: v.id, vendor_name: String(r.json.name), individual: false, vendor_created: true, contact: null, keep_contact: true,
      notice: `지점 이름 변경: ${r.json.old_name} → ${r.json.name} — 주문 · 담당자 · 선결제 잔액은 그대로 이어집니다${relabelNote(r.json.relabel)}`
        + (r.json.relinked ? ` · 은행 점포 목록의 '${r.json.relinked}'에 다시 연결했습니다` : '') + (r.json.logged === false ? ' (변경 이력은 123 마이그레이션 적용 뒤부터 남습니다)' : ''),
    })
  }
  const reqHref = v && branch.trim() ? requestHref(`지점 이름 변경 요청 — ${v.name}`, [
    `지금 이름: ${v.name}`, `새 지점명: ${branch.trim()}${pv ? ` (바뀐 뒤 이름: ${pv.new_name})` : ''}`, `사유: ${reason.trim()}`, '',
    `${source}에서 요청 — 매출처 관리 수정 권한자가 '매출처 등록 · 변경 › 지점 이름 변경'으로 처리해 주세요.`,
  ]) : ''

  return (
    <>
      <div className="mt-4 grid grid-cols-2 gap-3">
        <Field label="이름이 바뀐 지점" required hint={v ? undefined : '지금 등록돼 있는 이름으로 찾기'}>
          <VendorPick vendors={vendors} groups={groups} value={v} onPick={setV} disabled={busy} placeholder="예: 봄내지점" />
        </Field>
        <Field label="새 지점명" required hint={v && gName ? `지금: ${branchLabel(v.name, gName) || v.name}` : undefined}>
          <input value={branch} onChange={e => setBranch(e.target.value)} disabled={busy} placeholder="예: 새봄지점" className={fieldBox()} />
        </Field>
      </div>
      {pv && pv.blockers.map((b, i) => (
        <div key={i} className="mt-2.5 rounded-lg border border-red-300 bg-red-50 px-3 py-2 text-xs text-red-800 leading-relaxed">
          {b}
          {pv.existing && i === 0 && <> <a href={`/sales-hub/${pv.vendor.id}`} target="_blank" rel="noreferrer" className="underline font-semibold">매출처 상세 열기</a></>}
        </div>
      ))}
      {pv && !pv.blockers.length && (
        <>
          <div className="mt-2.5 rounded-lg border border-blue-200 bg-blue-50 px-3 py-2 text-xs text-blue-900 leading-relaxed">
            <b>같은 매출처의 이름만 바뀝니다</b> — {pv.vendor.name} → <b>{pv.new_name}</b><br />
            주문 · 미수 · 담당자 · 카드 · 선결제 잔액은 그대로 이어집니다. 옛 이름 &ldquo;{pv.vendor.name}&rdquo;은(는) 옛 이름으로 남아, 검색하거나 계산서에 옛 이름이 찍혀도 이 매출처로 이어집니다.
          </div>
          <div className="mt-2.5 border border-slate-300 rounded-lg overflow-hidden">
            <table className={tbl.table}>
              <thead><tr><th className={tbl.th}>항목</th><th className={tbl.th}>바뀐 뒤</th></tr></thead>
              <tbody>
                <tr className={tbl.tr}><td className={tbl.td}>앞으로 쓰는 주문</td><td className={tbl.td}><b>{pv.group_name ? `${pv.group_name} / ${branchLabel(pv.new_name, pv.group_name) || pv.new_name}` : pv.new_name}</b></td></tr>
                <tr className={tbl.tr}><td className={tbl.td}>이미 저장된 주문 {pv.orders}건</td><td className={tbl.td}>{pv.relabel?.available
                  ? <>업체 · 지점 글자가 새 이름으로 바뀐다{pv.relabel.orders + pv.relabel.consultations > 0 ? <> — <b>{[pv.relabel.orders ? `주문 ${pv.relabel.orders}건` : '', pv.relabel.consultations ? `상담일지 ${pv.relabel.consultations}건` : ''].filter(Boolean).join(' · ')}</b></> : ' (바뀔 건 없음)'}. 취소한 주문은 그대로, 옛 글자로도 검색된다</>
                  : '그때의 이름 그대로 — 매출처 상세에서는 한 매출처로 모여 보인다(126 적용 뒤부터 글자도 함께 바뀐다)'}</td></tr>
                {pv.relink && <tr className={tbl.tr}><td className={tbl.td}>은행 점포 목록 연결</td><td className={tbl.td}>은행연합회 목록의 &ldquo;{pv.relink.display_name}&rdquo;(으)로 다시 연결</td></tr>}
                {pv.children > 0 && <tr className={tbl.tr}><td className={tbl.td}>하위 조직 {pv.children}곳</td><td className={tbl.td}>이름은 그대로(필요하면 각 매출처에서 고친다)</td></tr>}
              </tbody>
            </table>
          </div>
        </>
      )}
      <Field label="변경 사유" required className="mt-3">
        <input value={reason} onChange={e => setReason(e.target.value)} disabled={busy} placeholder="예: 지점 명칭 변경(2026-12 은행 공지)" className={fieldBox()} />
      </Field>
      {err && pv && <div className="mt-2 rounded-lg border border-red-300 bg-red-50 px-3 py-2 text-xs text-red-800">{err}</div>}
      <div className="mt-2 text-xs text-slate-500">같은 곳인데 이름만 바뀐 경우에 씁니다. 지점이 다른 지점에 합쳐진 것이면 매출처 상세의 &ldquo;다른 매출처와 합치기&rdquo;를 쓰세요. 누가 · 언제 · 왜 바꿨는지 변경 이력에 남습니다.</div>
      <TabFooter block={block} busy={busy} canEdit={canEdit} onClose={onClose} onSubmit={submit} label="이름 바꾸고 선택" reqHref={reqHref} />
    </>
  )
}

// 탭 아래 버튼 줄 — 권한이 없으면 실행 대신 "변경 요청"(업무 요청을 내용이 채워진 채 새 창으로)
function TabFooter({ block, busy, canEdit, onClose, onSubmit, label, reqHref }: {
  block: string | null; busy: boolean; canEdit: boolean; onClose: () => void; onSubmit: () => void; label: string; reqHref: string
}) {
  return (
    <div className="mt-4 flex items-center justify-end gap-1.5">
      <span className="mr-auto text-xs text-slate-600">
        {canEdit ? block : '이 변경은 거래처 관리 수정 권한자가 합니다 — 내용을 채운 뒤 "변경 요청"으로 부탁하세요.'}
      </span>
      <Button onClick={onClose} disabled={busy}>취소</Button>
      {canEdit
        ? <Button variant="primary" onClick={onSubmit} disabled={busy || !!block}>{busy ? '저장 중...' : label}</Button>
        : reqHref
          ? <a href={reqHref} target="_blank" rel="noreferrer" className="inline-flex items-center h-9 px-3.5 rounded-lg bg-slate-900 text-white text-sm font-semibold hover:bg-slate-800">변경 요청</a>
          : <Button variant="primary" disabled>변경 요청</Button>}
    </div>
  )
}
