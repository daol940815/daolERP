'use client'

// 프로젝트 만들기 · 수정 · 이전 회차에서 이어 만들기 (1600, 시안 2번 — docs/project-track.md)

import { useEffect, useMemo, useState } from 'react'
import { Modal } from '@/components/ui/modal'
import { Button, Field, Input, Select, Textarea, fieldBox } from '@/components/ui/kit'
import {
  KIND_ACCOUNT_CODE, PROJECT_KINDS, PROJECT_KIND_HINT, PROJECT_KIND_LABEL, REPEAT_KINDS, REPEAT_LABEL,
  type ProjectKind, type RepeatKind,
} from '@/lib/projects'

interface Person { id: string; name: string; position: string | null }
interface Account { id: string; code: string; name: string }
interface SeriesRow { id: string; name: string; kind: ProjectKind; round: number; start_date: string; end_date: string | null; repeat_kind: RepeatKind }
export interface ProjectFormInitial {
  id: string
  name: string
  kind: ProjectKind
  customer_vendor_id: string | null
  customer_name: string | null
  customer_label: string | null
  expense_account_id: string | null
  start_date: string
  end_date: string | null
  owner_id: string | null
  repeat_kind: RepeatKind
  memo: string | null
  member_ids: string[]
}

const cx = (...a: (string | false | null | undefined)[]) => a.filter(Boolean).join(' ')

export default function ProjectFormModal({ mode, initial, myId, onClose, onSaved }: {
  mode: 'create' | 'edit' | 'continue'
  initial?: ProjectFormInitial | null
  myId: string | null
  onClose: () => void
  onSaved: (id: string) => void
}) {
  const [people, setPeople] = useState<Person[]>([])
  const [accounts, setAccounts] = useState<Account[]>([])
  const [series, setSeries] = useState<SeriesRow[]>([])
  const [fromId, setFromId] = useState('')
  const [copy, setCopy] = useState({ members: true, todos: true })

  const [name, setName] = useState(initial?.name ?? '')
  const [kind, setKind] = useState<ProjectKind>(initial?.kind ?? 'internal')
  const [custId, setCustId] = useState<string | null>(initial?.customer_vendor_id ?? null)
  const [custName, setCustName] = useState(initial?.customer_name ?? '')
  const [custLabel, setCustLabel] = useState(initial?.customer_label ?? '')
  const [custQ, setCustQ] = useState('')
  const [custHits, setCustHits] = useState<{ id: string; name: string }[]>([])
  const [accountId, setAccountId] = useState(initial?.expense_account_id ?? '')
  const [accountTouched, setAccountTouched] = useState(!!initial?.expense_account_id)
  const [start, setStart] = useState(initial?.start_date ?? '')
  const [end, setEnd] = useState(initial?.end_date ?? '')
  const [ownerId, setOwnerId] = useState(initial?.owner_id ?? myId ?? '')
  const [memberIds, setMemberIds] = useState<string[]>(initial?.member_ids ?? [])
  const [repeat, setRepeat] = useState<RepeatKind>(initial?.repeat_kind ?? 'none')
  const [memo, setMemo] = useState(initial?.memo ?? '')
  const [saving, setSaving] = useState(false)
  const [err, setErr] = useState<string | null>(null)

  useEffect(() => {
    fetch('/api/me/projects?meta=1').then(r => r.json()).then(j => { setPeople(j.people ?? []); setAccounts(j.accounts ?? []) }).catch(() => {})
    if (mode === 'continue') fetch('/api/me/projects?series=1').then(r => r.json()).then(j => setSeries(j.projects ?? [])).catch(() => {})
  }, [mode])

  // 성격이 바뀌면 비용 기본 계정 추천(사람이 고른 뒤에는 건드리지 않음)
  useEffect(() => {
    if (accountTouched || !accounts.length) return
    const a = accounts.find(x => x.code === KIND_ACCOUNT_CODE[kind])
    if (a) setAccountId(a.id)
  }, [kind, accounts, accountTouched])

  // 고객사 찾기
  useEffect(() => {
    const q = custQ.trim()
    if (!q) { setCustHits([]); return }
    const t = setTimeout(() => {
      fetch(`/api/me/projects?vendors=${encodeURIComponent(q)}`).then(r => r.json()).then(j => setCustHits(j.vendors ?? [])).catch(() => {})
    }, 250)
    return () => clearTimeout(t)
  }, [custQ])

  // 이어 만들기 — 이전 프로젝트를 고르면 이름(연도 + 1) · 성격 · 반복을 채운다
  const pickFrom = (id: string) => {
    setFromId(id)
    const p = series.find(s => s.id === id)
    if (!p) return
    const thisYear = new Date().getFullYear()
    setName(p.name.replace(/(20\d\d)/, m => String(Math.max(Number(m) + 1, thisYear))))
    setKind(p.kind)
    setRepeat(p.repeat_kind === 'none' ? 'irregular' : p.repeat_kind)
  }

  const peopleById = useMemo(() => new Map(people.map(p => [p.id, p])), [people])
  const addMember = (id: string) => { if (id && id !== ownerId && !memberIds.includes(id)) setMemberIds(m => [...m, id]) }

  const save = async () => {
    setErr(null)
    if (mode === 'continue' && !fromId) { setErr('이전 프로젝트를 골라 주세요.'); return }
    setSaving(true)
    const body = {
      name, kind, customer_vendor_id: custId, customer_label: custLabel, expense_account_id: accountId || null,
      start_date: start, end_date: end || null, owner_id: ownerId || null, member_ids: memberIds, repeat_kind: repeat, memo,
      ...(mode === 'continue' ? { from_project_id: fromId, copy } : {}),
      ...(mode === 'edit' ? { action: 'update' } : {}),
    }
    const res = await fetch(mode === 'edit' ? `/api/me/projects/${initial!.id}` : '/api/me/projects', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
    })
    const j = await res.json().catch(() => ({}))
    setSaving(false)
    if (!res.ok) { setErr(j.error ?? '저장하지 못했습니다.'); return }
    onSaved(mode === 'edit' ? initial!.id : j.id)
  }

  const title = mode === 'edit' ? '프로젝트 수정' : mode === 'continue' ? '이전 회차에서 이어 만들기' : '새 프로젝트'
  return (
    <Modal size="lg" title={title} onClose={onClose}
      desc={mode === 'continue' ? '이전 프로젝트의 성격 · 인원 · 할 일을 가져와 다음 회차를 만듭니다. 금액(원본) 연결은 가져오지 않습니다(관련 업체는 이전 회차 탭에서 참고).' : '성격에 따라 매출 · 비용이 어떻게 보일지가 정해집니다. 금액은 만든 뒤 상세의 금액 탭에서 원본을 연결합니다.'}
      footer={<>
        <Button onClick={onClose}>취소</Button>
        <Button variant="primary" disabled={saving} onClick={save}>{saving ? '저장 중...' : mode === 'edit' ? '저장' : '만들기'}</Button>
      </>}>
      <div className="space-y-3">
        {mode === 'continue' && (
          <div className="p-3 rounded-lg border border-slate-300 bg-slate-50 space-y-2">
            <Field label="이전 프로젝트" required>
              <Select kind="pick" value={fromId} onChange={e => pickFrom(e.target.value)}>
                <option value="">골라 주세요</option>
                {series.map(s => <option key={s.id} value={s.id}>{s.name} ({s.round}회차 · {s.start_date})</option>)}
              </Select>
            </Field>
            <div className="flex flex-wrap gap-4 text-sm text-slate-900">
              <label className="flex items-center gap-1.5"><input type="checkbox" checked={copy.members} onChange={e => setCopy(c => ({ ...c, members: e.target.checked }))} /> 참여 인원 가져오기</label>
              <label className="flex items-center gap-1.5"><input type="checkbox" checked={copy.todos} onChange={e => setCopy(c => ({ ...c, todos: e.target.checked }))} /> 할 일 목록 가져오기(완료 표시는 지움)</label>
            </div>
          </div>
        )}

        <Field label="프로젝트명" required><Input value={name} onChange={e => setName(e.target.value)} placeholder="예: 2026 송년회" /></Field>

        <div>
          <span className="block mb-1 text-xs font-bold text-slate-700">성격 <span className="text-red-600">*</span></span>
          <div className="grid gap-1.5 md:grid-cols-3">
            {PROJECT_KINDS.map(k => (
              <button key={k} type="button" onClick={() => setKind(k)}
                className={cx('text-left rounded-lg border px-3 py-2', kind === k ? 'border-slate-900 ring-1 ring-slate-900 bg-white' : 'border-slate-300 bg-white hover:border-slate-500')}>
                <div className="text-sm font-bold text-slate-900">{PROJECT_KIND_LABEL[k]}</div>
                <div className="text-xs text-slate-600">{PROJECT_KIND_HINT[k]}</div>
              </button>
            ))}
          </div>
        </div>

        {kind === 'client' && (
          <div className="grid gap-3 md:grid-cols-2">
            <Field label="고객사(매출처)" hint={custId ? '' : '매출처 관리에 있는 곳'}>
              {custId ? (
                <div className="flex items-center gap-1.5">
                  <div className={fieldBox({ kind: 'pick', extra: 'flex items-center' })}>{custName}</div>
                  <Button size="sm" onClick={() => { setCustId(null); setCustName('') }}>바꾸기</Button>
                </div>
              ) : (
                <div className="relative">
                  <Input kind="pick" value={custQ} onChange={e => setCustQ(e.target.value)} placeholder="매출처 이름 검색" />
                  {custHits.length > 0 && (
                    <div className="absolute z-10 mt-1 w-full max-h-56 overflow-y-auto bg-white border border-slate-300 rounded-lg shadow">
                      {custHits.map(h => (
                        <button key={h.id} type="button" className="block w-full text-left px-3 py-1.5 text-sm hover:bg-slate-100"
                          onClick={() => { setCustId(h.id); setCustName(h.name); setCustQ(''); setCustHits([]) }}>{h.name}</button>
                      ))}
                    </div>
                  )}
                </div>
              )}
            </Field>
            <Field label="지점 · 부서 등"><Input value={custLabel} onChange={e => setCustLabel(e.target.value)} placeholder="예: 중앙지점" /></Field>
          </div>
        )}

        <div className="grid gap-3 md:grid-cols-3">
          <Field label="시작일" required><Input type="date" value={start} onChange={e => setStart(e.target.value)} /></Field>
          <Field label="종료일" hint="하루면 비움"><Input type="date" value={end} onChange={e => setEnd(e.target.value)} /></Field>
          <Field label="반복">
            <Select value={repeat} onChange={e => setRepeat(e.target.value as RepeatKind)}>
              {REPEAT_KINDS.map(r => <option key={r} value={r}>{REPEAT_LABEL[r]}</option>)}
            </Select>
          </Field>
        </div>

        <div className="grid gap-3 md:grid-cols-2">
          <Field label="담당자">
            <Select kind="pick" value={ownerId} onChange={e => { setOwnerId(e.target.value); setMemberIds(m => m.filter(x => x !== e.target.value)) }}>
              <option value="">-</option>
              {people.map(p => <option key={p.id} value={p.id}>{p.name}{p.position ? ` ${p.position}` : ''}</option>)}
            </Select>
          </Field>
          <Field label="비용 기본 계정" hint="성격에 따라 추천 — 원본 계정을 바꾸지는 않음">
            <Select kind="pick" value={accountId} onChange={e => { setAccountId(e.target.value); setAccountTouched(true) }}>
              <option value="">-</option>
              {accounts.map(a => <option key={a.id} value={a.id}>{a.name} ({a.code})</option>)}
            </Select>
          </Field>
        </div>

        <div>
          <span className="block mb-1 text-xs font-bold text-slate-700">참여 인원 <span className="font-normal text-slate-600">진행 기록 · 할 일을 쓸 수 있고 새 소식 알림을 받습니다{mode === 'continue' && copy.members ? ' — 이전 회차 인원은 만들 때 더해집니다' : ''}</span></span>
          <div className="flex flex-wrap items-center gap-1.5">
            {memberIds.map(id => (
              <span key={id} className="inline-flex items-center gap-1 h-7 px-2.5 rounded-full border border-slate-400 bg-white text-xs font-semibold text-slate-900">
                {peopleById.get(id)?.name ?? '(퇴사 · 삭제)'}
                <button type="button" className="text-slate-500 hover:text-red-700" onClick={() => setMemberIds(m => m.filter(x => x !== id))} aria-label="빼기">x</button>
              </span>
            ))}
            <Select kind="pick" fieldSize="sm" className="w-44" value="" onChange={e => addMember(e.target.value)}>
              <option value="">+ 인원 추가</option>
              {people.filter(p => p.id !== ownerId && !memberIds.includes(p.id)).map(p => <option key={p.id} value={p.id}>{p.name}{p.position ? ` ${p.position}` : ''}</option>)}
            </Select>
          </div>
        </div>

        <Field label="메모"><Textarea rows={2} value={memo} onChange={e => setMemo(e.target.value)} placeholder="예: VIP 고객 120명 초청 · 기념품 + 다과" /></Field>
        {err && <div className="px-3 py-2 bg-red-50 text-red-700 text-sm rounded-lg">{err}</div>}
      </div>
    </Modal>
  )
}
