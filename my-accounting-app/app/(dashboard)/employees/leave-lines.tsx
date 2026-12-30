'use client'

import { useCallback, useEffect, useMemo, useState } from 'react'
import { Modal } from '@/components/ui/modal'
import { btnCls, fieldBox } from '@/components/ui/kit'
import { confirmDialog } from '@/components/ui/confirm-dialog'
import { defaultLineName, needsLine, type LeaveLine } from '@/lib/leave-lines'
import { stageList, type ApproverRoster } from '@/lib/leave-approval'

// 계정 관리 › 휴가 결재선 (215, 2026-12-30 사용자 결정 — 시안 docs/mockups/휴가결재선_부서별_시안.html)
// 결재선마다 1 · 2차 결재자 + 소속 직원, 3차는 전 결재선 공통. 결재선 · 결재자 · 직원 배정은 마스터 계정만.

export interface LineEmp {
  id: string
  name: string
  position: string | null
  team: string | null
  company?: 'daol' | 'yoalab'
  is_active: boolean
  auth_user_id: string | null
  employment_type?: string | null
  leave_line_id?: string | null
}
interface Data { ready: boolean; lines: LeaveLine[]; third: string[]; assign: Record<string, string | null> }

const pill = { 1: 'bg-sky-50 text-sky-800', 2: 'bg-violet-50 text-violet-800', 3: 'bg-pink-50 text-pink-800' } as const

/** reloadKey 가 바뀔 때마다 다시 읽는다. null 이면 읽지 않는다(215 미적용) */
export function useLeaveLines(reloadKey: number | null) {
  const [data, setData] = useState<Data | null>(null)
  const load = useCallback(async () => {
    const res = await fetch('/api/employees/leave-lines')
    const j = await res.json().catch(() => ({}))
    setData(res.ok && j.ready ? { ready: true, lines: j.lines, third: j.third, assign: j.assign } : null)
  }, [])
  useEffect(() => { if (reloadKey !== null) load(); else setData(null) }, [load, reloadKey])
  return { data, setData, reload: load }
}

export function LeaveLinesCard({ rows, data, canEdit, onManage }: { rows: LineEmp[]; data: Data; canEdit: boolean; onManage: () => void }) {
  const byId = useMemo(() => new Map(rows.map(r => [r.id, r])), [rows])
  const label = (id: string) => { const e = byId.get(id); return e ? `${e.name}${e.position ? ` ${e.position}` : ''}` : '(알 수 없음)' }
  const alive = (id: string) => byId.get(id)?.is_active !== false
  const staff = rows.filter(needsLine)
  const unassigned = staff.filter(r => !r.leave_line_id || !data.lines.some(l => l.id === r.leave_line_id && l.active))
  const third = data.third.filter(alive)
  const Pills = ({ ids, step }: { ids: string[]; step: 1 | 2 | 3 }) => {
    const list = ids.filter(alive)
    return list.length
      ? <>{list.map(id => <span key={id} className={`px-2 py-0.5 rounded-full text-xs ${pill[step]}`}>{label(id)}</span>)}</>
      : <span className="text-xs text-slate-500">없음{step < 3 ? ' — 다음 단계가 함께 결재' : ''}</span>
  }
  return (
    <div className="bg-white border border-slate-300 rounded-xl px-4 py-3 mt-4">
      <div className="flex items-center gap-2 flex-wrap">
        <span className="font-bold text-slate-900 text-sm">휴가 결재선</span>
        <span className="text-xs text-slate-600">직원에게 보이는 결재 순서 — 같은 사람이 맡은 단계는 한 번, 최종은 전 결재선 공통</span>
        {canEdit && <button type="button" onClick={onManage} className={btnCls('primary', 'sm', 'ml-auto')}>결재선 관리</button>}
      </div>
      <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-2.5 mt-2.5">
        {data.lines.filter(l => l.active).map(l => {
          const mem = staff.filter(r => r.leave_line_id === l.id)
          return (
            <div key={l.id} className="border border-slate-200 rounded-lg px-3 py-2.5 text-sm">
              <div className="flex justify-between font-bold text-slate-900">{l.name}<span className="text-xs text-slate-600 font-semibold">{mem.length}명</span></div>
              {(() => {
                // 화면 단계(2026-12-30) — 휴가 목록 · 신청 창과 같은 규칙(stageList)으로 1 · 2 · 3차를 합쳐 보인다
                const person = (id: string) => { const e = byId.get(id); return { id, name: e?.name ?? '(알 수 없음)', position: e?.position ?? null } }
                const roster: ApproverRoster = { 1: l.step1.filter(alive).map(person), 2: l.step2.filter(alive).map(person), 3: third.map(person) }
                const stages = stageList(roster)
                return stages.map((g, i) => {
                  const filled = g.steps.filter(st => roster[st].length)
                  const top = filled[filled.length - 1]
                  const tone = g.steps.includes(3) ? 3 : (Math.min(i + 1, 2) as 1 | 2)
                  return (
                    <div key={g.steps.join('')} className="flex items-center gap-1.5 flex-wrap py-0.5">
                      <b className="w-9 text-xs text-slate-600">{g.label}</b>
                      {top ? <Pills ids={roster[top].map(p => p.id)} step={tone} /> : <span className="text-xs text-slate-500">없음</span>}
                    </div>
                  )
                })
              })()}
              <div className="mt-1.5 pt-1.5 border-t border-dashed border-slate-200 text-xs text-slate-700 leading-5">
                {mem.length ? mem.map(r => r.name).join(' · ') : <span className="text-slate-500">소속 직원 없음</span>}
              </div>
            </div>
          )
        })}
      </div>
      {!third.length && <p className="text-xs text-red-700 mt-2">3차(공통) 결재자가 없습니다 — 결재가 끝나지 않는 휴가가 생깁니다. 결재선 관리에서 지정하세요.</p>}
      {unassigned.length > 0 && (
        <p className="text-xs text-amber-700 mt-2">
          결재선이 없는 직원 {unassigned.length}명 — {unassigned.map(r => r.name).join(', ')}. 이 직원의 휴가는 최종 결재자가 한 번에 결재합니다{canEdit ? ' · 결재선 관리에서 배정하세요' : ' · 마스터 계정이 배정합니다'}.
        </p>
      )}
    </div>
  )
}

/** 여러 명 고르기 — 고른 사람 알약(x) + 추가 목록 */
function PeoplePick({ value, onChange, options }: { value: string[]; onChange: (v: string[]) => void; options: LineEmp[] }) {
  const byId = new Map(options.map(o => [o.id, o]))
  return (
    <div className="flex items-center gap-1 flex-wrap">
      {value.map(id => (
        <span key={id} className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-xs bg-slate-100 text-slate-900">
          {byId.get(id)?.name ?? '(퇴사 · 알 수 없음)'}
          <button type="button" onClick={() => onChange(value.filter(x => x !== id))} className="text-slate-500 hover:text-red-700" aria-label="빼기">x</button>
        </span>
      ))}
      <select value="" onChange={e => { if (e.target.value) onChange([...value, e.target.value]) }}
        className={fieldBox({ kind: 'pick', size: 'sm', noWidth: true, extra: 'w-28' })}>
        <option value="">{value.length ? '+ 추가' : '없음 · 고르기'}</option>
        {options.filter(o => !value.includes(o.id)).map(o => <option key={o.id} value={o.id}>{o.name}{o.position ? ` ${o.position}` : ''}</option>)}
      </select>
    </div>
  )
}

export function LeaveLinesManager({ rows, data, onClose, onSaved }: { rows: LineEmp[]; data: Data; onClose: () => void; onSaved: (d: Data, msg: string) => void }) {
  const people = useMemo(() => rows.filter(needsLine).sort((a, b) => a.name.localeCompare(b.name, 'ko')), [rows])
  const [edit, setEdit] = useState<Record<string, { name: string; step1: string[]; step2: string[] }>>(
    () => Object.fromEntries(data.lines.map(l => [l.id, { name: l.name, step1: l.step1, step2: l.step2 }])))
  const [newName, setNewName] = useState('')
  const [third, setThird] = useState<string[]>(data.third)
  const [assign, setAssign] = useState<Record<string, string | null>>(data.assign)
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState<string | null>(null)
  const nameToId = new Map(data.lines.filter(l => l.active).map(l => [l.name, l.id]))

  const post = async (body: Record<string, unknown>, msg: string) => {
    setBusy(true); setErr(null)
    const res = await fetch('/api/employees/leave-lines', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
    const j = await res.json().catch(() => ({}))
    setBusy(false)
    if (!res.ok) { setErr(j.error ?? '저장 실패'); return null }
    const d: Data = { ready: true, lines: j.lines, third: j.third, assign: j.assign }
    onSaved(d, msg)
    return d
  }
  const same = (a: string[], b: string[]) => a.length === b.length && a.every(x => b.includes(x))
  const lineDirty = (l: LeaveLine) => { const e = edit[l.id]; return !!e && (e.name.trim() !== l.name || !same(e.step1, l.step1) || !same(e.step2, l.step2)) }
  const saveLine = async (l: LeaveLine) => {
    const e = edit[l.id]
    await post({ action: 'save_line', id: l.id, name: e.name, step1: e.step1, step2: e.step2 }, `결재선 '${e.name.trim()}'을 저장했습니다.`)
  }
  const addLine = async () => {
    const d = await post({ action: 'save_line', name: newName, step1: [], step2: [] }, `결재선 '${newName.trim()}'을 만들었습니다. 1 · 2차를 고르고 저장하세요.`)
    if (d) { setNewName(''); setEdit(Object.fromEntries(d.lines.map(l => [l.id, edit[l.id] ?? { name: l.name, step1: l.step1, step2: l.step2 }]))) }
  }
  const toggleActive = async (l: LeaveLine) => {
    const members = people.filter(p => data.assign[p.id] === l.id)
    if (l.active && members.length) { setErr(`'${l.name}' 결재선에 직원 ${members.length}명이 있어 숨길 수 없습니다 — 먼저 다른 결재선으로 옮기세요.`); return }
    if (l.active && !(await confirmDialog(`'${l.name}' 결재선을 숨길까요? (지우지 않고 목록에서만 뺍니다)`))) return
    await post({ action: 'set_active', id: l.id, active: !l.active }, l.active ? '결재선을 숨겼습니다.' : '결재선을 다시 씁니다.')
  }
  const changedAssign = people.filter(p => (assign[p.id] ?? null) !== (data.assign[p.id] ?? null))
  const saveAssign = () => post({ action: 'assign', items: changedAssign.map(p => ({ employee_id: p.id, line_id: assign[p.id] ?? null })) }, `직원 ${changedAssign.length}명의 결재선을 저장했습니다.`)

  return (
    <Modal size="xl" title="휴가 결재선 관리" onClose={onClose}
      desc="결재선마다 1 · 2차 결재자, 3차는 전 결재선 공통. 1 · 2차가 비면 다음 단계가 함께 결재합니다. 직원 화면에는 같은 사람이 맡은 단계를 합쳐 '1차 → 최종'처럼 결재자 수만큼만 보입니다. 한 사람이 여러 결재선의 결재자가 될 수 있습니다."
      footer={<button type="button" onClick={onClose} className={btnCls('secondary')}>닫기</button>}>
      {err && <div className="mb-3 px-3 py-2 bg-red-50 text-red-700 text-sm rounded-lg">{err}</div>}

      <div className="text-sm font-bold text-slate-900 mb-1.5">결재선 · 결재자</div>
      <table className="w-full text-sm">
        <thead><tr><th className="px-2 py-1.5 text-left text-xs w-40">결재선</th><th className="px-2 py-1.5 text-left text-xs">1차</th><th className="px-2 py-1.5 text-left text-xs">2차</th><th className="px-2 py-1.5 text-xs w-36"></th></tr></thead>
        <tbody>
          {data.lines.map(l => {
            const e = edit[l.id] ?? { name: l.name, step1: l.step1, step2: l.step2 }
            const set = (p: Partial<typeof e>) => setEdit(s => ({ ...s, [l.id]: { ...e, ...p } }))
            return (
              <tr key={l.id} className={`border-b border-slate-200 ${l.active ? '' : 'opacity-60'}`}>
                <td className="px-2 py-1.5"><input value={e.name} onChange={ev => set({ name: ev.target.value })} disabled={!l.active} className={fieldBox({ size: 'sm' })} /></td>
                <td className="px-2 py-1.5">{l.active ? <PeoplePick value={e.step1} onChange={v => set({ step1: v })} options={people} /> : <span className="text-xs text-slate-500">숨김</span>}</td>
                <td className="px-2 py-1.5">{l.active && <PeoplePick value={e.step2} onChange={v => set({ step2: v })} options={people} />}</td>
                <td className="px-2 py-1.5 text-right whitespace-nowrap">
                  {l.active && <button type="button" disabled={busy || !lineDirty(l) || !e.name.trim()} onClick={() => saveLine(l)} className={btnCls('primary', 'sm', 'mr-1')}>저장</button>}
                  <button type="button" disabled={busy} onClick={() => toggleActive(l)} className={btnCls('secondary', 'sm')}>{l.active ? '숨김' : '다시 쓰기'}</button>
                </td>
              </tr>
            )
          })}
          <tr>
            <td className="px-2 py-1.5"><input value={newName} onChange={e => setNewName(e.target.value)} placeholder="새 결재선 이름" className={fieldBox({ size: 'sm' })} /></td>
            <td className="px-2 py-1.5" colSpan={3}><button type="button" disabled={busy || !newName.trim()} onClick={addLine} className={btnCls('secondary', 'sm')}>결재선 추가</button></td>
          </tr>
        </tbody>
      </table>
      <div className="flex items-center gap-2 flex-wrap mt-3 px-2">
        <b className="text-sm text-slate-900">3차(공통)</b>
        <PeoplePick value={third} onChange={setThird} options={people} />
        <button type="button" disabled={busy || same(third, data.third) || !third.length} onClick={() => post({ action: 'set_third', ids: third }, '3차(공통) 결재자를 저장했습니다.')} className={btnCls('primary', 'sm')}>저장</button>
        <span className="text-xs text-slate-600">3차 결재자는 모든 직원의 휴가를 마지막에 결재합니다.</span>
      </div>

      <div className="flex items-center gap-2 mt-5 mb-1.5">
        <span className="text-sm font-bold text-slate-900">직원 배정</span>
        <span className="text-xs text-slate-600">새 직원은 등록할 때 팀으로 자동 — 다르면 고르기</span>
        <button type="button" disabled={busy || !changedAssign.length} onClick={saveAssign} className={btnCls('primary', 'sm', 'ml-auto')}>
          배정 저장{changedAssign.length ? ` (${changedAssign.length}명)` : ''}
        </button>
      </div>
      <table className="w-full text-sm">
        <thead><tr><th className="px-2 py-1.5 text-left text-xs">직원</th><th className="px-2 py-1.5 text-left text-xs">팀 · 법인</th><th className="px-2 py-1.5 text-left text-xs">결재선</th></tr></thead>
        <tbody>
          {people.map(p => {
            const cur = assign[p.id] ?? null
            const want = nameToId.get(defaultLineName(p.team, p.company) ?? '') ?? null
            const changed = cur !== (data.assign[p.id] ?? null)
            return (
              <tr key={p.id} className={`border-b border-slate-200 ${changed ? 'bg-amber-50/60' : ''}`}>
                <td className="px-2 py-1.5 font-semibold">{p.name}{p.position ? <span className="font-normal text-slate-600"> {p.position}</span> : null}</td>
                <td className="px-2 py-1.5 text-slate-700">{p.team || '팀 미지정'}{p.company === 'yoalab' ? ' · 요아럽 법인' : ''}</td>
                <td className="px-2 py-1.5">
                  <select value={cur ?? ''} onChange={e => setAssign(s => ({ ...s, [p.id]: e.target.value || null }))}
                    className={fieldBox({ kind: 'pick', size: 'sm', noWidth: true, extra: 'w-40' })}>
                    <option value="">결재선 없음</option>
                    {data.lines.filter(l => l.active || l.id === cur).map(l => <option key={l.id} value={l.id}>{l.name}{l.active ? '' : ' (숨김)'}</option>)}
                  </select>
                  {!cur && <span className="ml-1.5 px-1.5 py-0.5 rounded text-xs bg-amber-50 text-amber-800">최종 결재자가 한 번에 결재</span>}
                  {cur && want && cur !== want && <span className="ml-1.5 px-1.5 py-0.5 rounded text-xs bg-slate-100 text-slate-700">팀 기준과 다름</span>}
                </td>
              </tr>
            )
          })}
        </tbody>
      </table>
    </Modal>
  )
}
