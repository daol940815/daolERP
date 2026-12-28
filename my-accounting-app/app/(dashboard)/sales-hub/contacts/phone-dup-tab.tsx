'use client'

// 같은 번호 다른 고객 확인 (2026-12-28 겸임 관리 — 시안 docs/mockups/고객_겸임관리_시안.html ③)
// 같은 휴대폰 번호인데 인물이 둘 이상 등록된 묶음. 사람이 판단한다(자동으로 합치지 않는다).
//   같은 사람 — 합치고 이동(기본, 사용자 결정: 겸임은 드물다): 남길 소속 하나만 두고 나머지 현재 소속은 오늘 날짜로 끝낸다
//   같은 사람 — 합치고 겸임: 현재 소속을 모두 그대로
//   다른 사람: 쌍을 기록해 다시 묻지 않는다(611)

import { useState } from 'react'
import Link from 'next/link'
import { contactLabel } from '@/lib/contact-label'
import { btnCls } from '@/components/ui/kit'
import { confirmDialog } from '@/components/ui/confirm-dialog'

export interface PhoneDupGroup {
  phone: string
  members: {
    contact_id: string; name: string; code: string | null; order_count: number; last_order_date: string | null
    affiliations: { assignment_id: string; vendor_id: string; vendor_name: string; title: string | null; started_at: string | null; last_order: string | null }[]
  }[]
}

// 기본 남길 인물 = 주문이 많은 쪽 → 최근 주문 / 기본 남길 소속 = 최근 주문 지점 → 최근 시작
const defaultTarget = (g: PhoneDupGroup) =>
  [...g.members].sort((a, b) => b.order_count - a.order_count || (b.last_order_date ?? '').localeCompare(a.last_order_date ?? ''))[0].contact_id
const allAffs = (g: PhoneDupGroup) => g.members.flatMap(m => m.affiliations.map(a => ({ ...a, contact_id: m.contact_id, name: m.name })))
const defaultKeep = (g: PhoneDupGroup) =>
  [...allAffs(g)].sort((a, b) => (b.last_order ?? '').localeCompare(a.last_order ?? '') || (b.started_at ?? '').localeCompare(a.started_at ?? ''))[0]?.assignment_id ?? ''

export default function PhoneDupTab({ groups, canEdit, onDone, onError }: {
  groups: PhoneDupGroup[]; canEdit: boolean
  onDone: (msg: string) => void; onError: (msg: string) => void
}) {
  const [pick, setPick] = useState<Record<string, { target: string; keep: string }>>({})
  const [busy, setBusy] = useState(false)

  const run = async (body: Record<string, unknown>, msg: string) => {
    setBusy(true)
    const res = await fetch('/api/contact-manager', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action: 'phone_dup_resolve', ...body }) })
    const json = await res.json().catch(() => ({}))
    setBusy(false)
    if (!res.ok) { onError(json.error ?? '알 수 없는 오류'); return }
    onDone(msg)
  }

  if (!groups.length) return <div className="text-center py-16 text-sm text-slate-500">같은 번호로 따로 등록된 고객이 없습니다.</div>

  return (
    <div className="space-y-3">
      <p className="text-xs text-slate-600">
        같은 휴대폰 번호인데 고객이 둘 이상 등록된 경우입니다. 같은 사람이면 합치고(주문 · 상담 · 영업일지 · 카드 이력이 남길 고객으로 모임),
        다른 사람이면 &lsquo;다른 사람&rsquo;을 눌러 다시 묻지 않게 합니다. 교육 · 테스트용 고객은 뺐습니다.
      </p>
      {groups.map(g => {
        const key = g.phone
        const target = pick[key]?.target ?? defaultTarget(g)
        const affs = allAffs(g)
        const keep = pick[key]?.keep ?? defaultKeep(g)
        const keepAff = affs.find(a => a.assignment_id === keep)
        const ids = g.members.map(m => m.contact_id)
        const targetName = g.members.find(m => m.contact_id === target)?.name ?? ''
        const set = (p: Partial<{ target: string; keep: string }>) => setPick(s => ({ ...s, [key]: { target, keep, ...p } }))
        return (
          <div key={key} className="bg-white border border-slate-300 rounded-xl p-4">
            <div className="flex items-center gap-2 mb-2">
              <span className="text-sm font-bold text-slate-900 tabular-nums">{g.phone}</span>
              <span className="text-xs text-slate-600">고객 {g.members.length}명</span>
            </div>
            <div className="grid gap-2 md:grid-cols-2">
              {g.members.map(m => (
                <label key={m.contact_id} className={`flex items-start gap-2 border rounded-lg px-3 py-2 text-sm ${target === m.contact_id ? 'border-slate-900 ring-1 ring-slate-900' : 'border-slate-300'} ${canEdit ? 'cursor-pointer' : ''}`}>
                  {canEdit && <input type="radio" className="mt-1" name={`t-${key}`} checked={target === m.contact_id} onChange={() => set({ target: m.contact_id })} />}
                  <span className="min-w-0">
                    <Link href={`/sales-hub/contacts/${m.contact_id}`} className="font-semibold text-slate-900 hover:underline" onClick={e => e.stopPropagation()}>{contactLabel(m.name)}</Link>
                    {m.code && <span className="ml-1 text-xs text-slate-500 tabular-nums">{m.code}</span>}
                    <span className="block text-xs text-slate-600">주문 {m.order_count}건{m.last_order_date ? ` · 최근 ${m.last_order_date}` : ''}{target === m.contact_id ? ' · 남길 고객' : ''}</span>
                    {m.affiliations.length ? m.affiliations.map(a => (
                      <span key={a.assignment_id} className="block text-xs text-slate-700">{a.vendor_name}{a.title ? ` · ${a.title}` : ''}{a.last_order ? ` (최근 주문 ${a.last_order})` : ''}</span>
                    )) : <span className="block text-xs text-red-600">소속 없음</span>}
                  </span>
                </label>
              ))}
            </div>
            {canEdit && (
              <div className="mt-3 flex items-center gap-2 flex-wrap">
                {affs.length > 1 && (
                  <label className="text-xs text-slate-700 flex items-center gap-1.5">
                    이동이면 남길 소속
                    <select value={keep} onChange={e => set({ keep: e.target.value })}
                      className="border border-slate-400 rounded px-2 py-1 text-xs bg-blue-50">
                      {affs.map(a => <option key={a.assignment_id} value={a.assignment_id}>{a.vendor_name}{a.title ? ` · ${a.title}` : ''}</option>)}
                    </select>
                  </label>
                )}
                <span className="flex-1" />
                {affs.length > 1 ? (
                  <>
                    <button disabled={busy || !keep} className={btnCls('primary', 'sm')}
                      onClick={async () => {
                        if (!(await confirmDialog(`${targetName} 님 한 사람으로 합치고, ${keepAff?.vendor_name ?? ''} 소속만 남깁니다. 나머지 현재 소속은 오늘 날짜로 끝나 이력에 남습니다. 합치기는 되돌리기 어렵습니다.`))) return
                        run({ mode: 'move', contact_ids: ids, target_id: target, keep_assignment_id: keep }, `합쳤습니다 — ${keepAff?.vendor_name ?? ''} 소속만 남김`)
                      }}>같은 사람 — 합치고 이동</button>
                    <button disabled={busy} className={btnCls('secondary', 'sm')}
                      onClick={async () => {
                        if (!(await confirmDialog(`${targetName} 님 한 사람으로 합치고, 현재 소속 ${affs.length}곳을 모두 그대로 둡니다(겸임). 합치기는 되돌리기 어렵습니다.`))) return
                        run({ mode: 'together', contact_ids: ids, target_id: target }, '합쳤습니다 — 현재 소속을 모두 유지(겸임)')
                      }}>같은 사람 — 합치고 겸임</button>
                  </>
                ) : (
                  <button disabled={busy} className={btnCls('primary', 'sm')}
                    onClick={async () => {
                      if (!(await confirmDialog(`${targetName} 님 한 사람으로 합칩니다. 합치기는 되돌리기 어렵습니다.`))) return
                      run({ mode: 'together', contact_ids: ids, target_id: target }, '합쳤습니다')
                    }}>같은 사람 — 합치기</button>
                )}
                <button disabled={busy} className={btnCls('secondary', 'sm')}
                  onClick={() => run({ mode: 'distinct', contact_ids: ids }, '다른 사람으로 기록했습니다 — 다시 묻지 않습니다')}>다른 사람</button>
              </div>
            )}
          </div>
        )
      })}
    </div>
  )
}
