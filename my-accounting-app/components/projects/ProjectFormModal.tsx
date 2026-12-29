'use client'

// 프로젝트 만들기 · 수정 · 이전 회차에서 이어 만들기 (1600, 시안 2번 — docs/project-track.md)

import { useEffect, useMemo, useState } from 'react'
import { Modal } from '@/components/ui/modal'
import { Button, Field, Input, Select, Textarea, fieldBox } from '@/components/ui/kit'
import {
  KIND_ACCOUNT_CODE, PROJECT_KINDS, PROJECT_KIND_HINT, PROJECT_KIND_LABEL, REPEAT_KINDS, REPEAT_LABEL,
  type ProjectKind, type RepeatKind,
} from '@/lib/projects'
import { OPTIONAL_TABS, TEMPLATES, type OptionalTab, type TemplateId } from '@/lib/project-templates'
import { LIST_PRESETS } from '@/lib/project-lists'
import { SEASON_ALWAYS, normalizeSeason, seasonOptions } from '@/lib/order-season'
import { alertDialog } from '@/components/ui/confirm-dialog'

const TAB_NAME: Record<OptionalTab, string> = { lists: '명단', collect: '수금 현황', posts: '진행 기록', money: '금액', vendors: '관련 업체', files: '파일', rounds: '이전 회차' }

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
  hidden_tabs?: string[]   // 1603 적용 시에만 — 없으면 탭 켜고 끄기를 숨김
  order_seasons?: string[] // 1604 적용 시에만 — 없으면 연결할 주문시기를 숨김
  template?: string | null // 1603 — 수정 창에서 유형(기록용)을 고칠 수 있다
}

const cx = (...a: (string | false | null | undefined)[]) => a.filter(Boolean).join(' ')
// 새 프로젝트 창의 유형 묶음 — 성격(돈 흐름)별
const TPL_GROUPS: { label: string; match: (k: ProjectKind | null) => boolean }[] = [
  { label: '매출', match: k => k === 'client' },
  { label: '행사', match: k => k === 'internal' },
  { label: '홍보 · 그 밖', match: k => k === 'promo' || k === null },
]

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
  const [copy, setCopy] = useState<{ members: boolean; todos: boolean; lists: 'none' | 'cols' | 'rows' }>({ members: true, todos: true, lists: 'cols' })
  const [template, setTemplate] = useState<TemplateId>('general')
  const [applyTpl, setApplyTpl] = useState(true)
  const [hiddenTabs, setHiddenTabs] = useState<string[]>(initial?.hidden_tabs ?? [])
  // 수정 창의 유형(기록용 — 단계 · 할 일을 다시 깔지 않음). 1603 미적용이면 hidden_tabs 가 없어 숨김
  const [editTpl, setEditTpl] = useState<string>(initial?.template ?? '')
  // 새로 만들 때 유형이 성격을 정한다 — [바꾸기]를 누르거나 '일반'이면 성격 카드를 펼친다
  const [kindOpen, setKindOpen] = useState(mode !== 'create')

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
  // 연결할 주문시기(1604) — 품목 주문시기가 이 값인 주문이 프로젝트에 들어간다
  const [seasons, setSeasons] = useState<string[]>(initial?.order_seasons ?? [])
  const [seasonTouched, setSeasonTouched] = useState(false)
  const [seasonQ, setSeasonQ] = useState('')
  const nameSeason = useMemo(() => { const m = name.replace(/\s+/g, '').match(/(?:20)?(\d{2})(설|추석)/); return m ? `${m[1]}${m[2]}` : '' }, [name])
  const seasonChoices = useMemo(() => Array.from(new Set([...seasonOptions(start || null).filter(x => x !== SEASON_ALWAYS), ...(nameSeason ? [nameSeason] : []), ...seasons])).sort(), [start, nameSeason, seasons])
  const showSeasons = kind === 'client' && (mode !== 'edit' || !!initial?.order_seasons)
  // 새로 만들 때 이름에 '27설'이 있고 명절 운영 유형이면 미리 골라 둔다(손대면 그 뒤로는 그대로)
  useEffect(() => {
    if (mode === 'edit' || seasonTouched) return
    setSeasons(template === 'holiday' && nameSeason ? [nameSeason] : [])
  }, [mode, template, nameSeason, seasonTouched])
  const toggleSeason = (x: string) => { setSeasonTouched(true); setSeasons(cur => cur.includes(x) ? cur.filter(y => y !== x) : [...cur, x]) }
  const addSeason = () => {
    const x = normalizeSeason(seasonQ)
    if (!x || x === SEASON_ALWAYS) return
    setSeasonTouched(true); setSeasons(cur => cur.includes(x) ? cur : [...cur, x]); setSeasonQ('')
  }
  const saveSeasons = async (id: string): Promise<string | null> => {
    const r = await fetch(`/api/me/projects/${id}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action: 'seasons_save', order_seasons: seasons }) })
    if (r.ok) return null
    return ((await r.json().catch(() => ({}))) as { error?: string }).error ?? '주문시기를 저장하지 못했습니다.'
  }
  const [saving, setSaving] = useState(false)
  const [err, setErr] = useState<string | null>(null)

  useEffect(() => {
    fetch('/api/me/projects?meta=1').then(r => r.json()).then(j => { setPeople(j.people ?? []); setAccounts(j.accounts ?? []) }).catch(() => {})
    if (mode === 'continue') fetch('/api/me/projects?series=1').then(r => r.json()).then(j => setSeries(j.projects ?? [])).catch(() => {})
  }, [mode])

  // 성격이 바뀌면 비용 기본 계정 추천(사람이 고른 뒤에는 건드리지 않음)
  // 유형에 따로 정한 계정(예: 거래처 명절 선물 = 접대비)이 있으면 그것, 아니면 성격 기본
  useEffect(() => {
    if (accountTouched || !accounts.length) return
    const tpl = mode === 'create' ? TEMPLATES.find(t => t.id === template) : null
    const code = tpl?.account && tpl.kind === kind ? tpl.account : KIND_ACCOUNT_CODE[kind]
    const a = accounts.find(x => x.code === code)
    if (a) setAccountId(a.id)
  }, [kind, accounts, accountTouched, mode, template])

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
    const wantSeasons = showSeasons ? seasons : []
    // 수정: 주문시기를 먼저 저장(다른 프로젝트와 겹치면 여기서 멈춘다)
    if (mode === 'edit' && initial?.order_seasons && wantSeasons.slice().sort().join() !== initial.order_seasons.slice().sort().join()) {
      const e = await saveSeasons(initial.id)
      if (e) { setSaving(false); setErr(e); return }
    }
    const body = {
      name, kind, customer_vendor_id: custId, customer_label: custLabel, expense_account_id: accountId || null,
      start_date: start, end_date: end || null, owner_id: ownerId || null, member_ids: memberIds, repeat_kind: repeat, memo,
      ...(mode === 'continue' ? { from_project_id: fromId, copy } : {}),
      ...(mode === 'create' ? { template, apply_template: applyTpl } : {}),
      ...(mode === 'edit' ? { action: 'update' } : {}),
    }
    const res = await fetch(mode === 'edit' ? `/api/me/projects/${initial!.id}` : '/api/me/projects', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
    })
    const j = await res.json().catch(() => ({}))
    setSaving(false)
    if (!res.ok) { setErr(j.error ?? '저장하지 못했습니다.'); return }
    if (mode === 'edit' && initial?.hidden_tabs && editTpl !== (initial.template ?? '')) {
      await fetch(`/api/me/projects/${initial.id}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action: 'template_save', template: editTpl || null }) })
    }
    if (mode === 'edit' && initial?.hidden_tabs && hiddenTabs.join() !== initial.hidden_tabs.join()) {
      await fetch(`/api/me/projects/${initial.id}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action: 'tabs_save', hidden_tabs: hiddenTabs }) })
    }
    if (mode !== 'edit' && j.id && wantSeasons.length) {
      const e = await saveSeasons(j.id)
      if (e) await alertDialog(`프로젝트는 만들었지만 연결할 주문시기는 저장하지 못했습니다.\n${e}\n프로젝트 수정에서 다시 정해 주세요.`)
    }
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
              <label className="flex items-center gap-1.5"><input type="checkbox" checked={copy.todos} onChange={e => setCopy(c => ({ ...c, todos: e.target.checked }))} /> 할 일 목록 가져오기(단계 포함 · 완료 표시는 지움)</label>
              <label className="flex items-center gap-1.5">명단
                <Select fieldSize="sm" className="w-56" value={copy.lists} onChange={e => setCopy(c => ({ ...c, lists: e.target.value as 'none' | 'cols' | 'rows' }))}>
                  <option value="cols">칸 구성만 가져오기</option><option value="rows">칸 + 줄(지점 · 항목) 가져오기</option><option value="none">가져오지 않기</option>
                </Select>
              </label>
            </div>
            <p className="text-xs text-slate-600">단계 · 숨긴 탭도 이전 회차 그대로 가져옵니다. 명단의 체크 · 값은 비운 채로 시작합니다.</p>
          </div>
        )}

        {mode === 'create' && (
          <div>
            <span className="block mb-1 text-xs font-bold text-slate-700">유형 <span className="font-normal text-slate-600">고르면 단계 · 할 일 · 명단이 미리 깔립니다 — 만든 뒤 자유롭게 고칩니다</span></span>
            {TPL_GROUPS.map(g => (
              <div key={g.label} className="mb-1.5">
                <div className="mb-1 text-xs font-semibold text-slate-600">{g.label}</div>
                <div className="grid gap-1.5 md:grid-cols-4">
                  {TEMPLATES.filter(t => g.match(t.kind)).map(t => (
                    <button key={t.id} type="button" onClick={() => { setTemplate(t.id); if (t.kind) { setKind(t.kind); setKindOpen(false) } else setKindOpen(true) }}
                      className={cx('text-left rounded-lg border px-3 py-2', template === t.id ? 'border-blue-600 ring-1 ring-blue-600 bg-white' : 'border-slate-300 bg-white hover:border-slate-500')}>
                      <div className="text-sm font-bold text-slate-900">{t.name}</div>
                      <div className="text-xs text-slate-600">{t.short}</div>
                    </button>
                  ))}
                </div>
              </div>
            ))}
            {template !== 'general' && (() => {
              const t = TEMPLATES.find(x => x.id === template)!
              return (
                <div className="mt-1.5 p-2.5 rounded-lg border border-slate-300 bg-slate-50 text-xs text-slate-700 space-y-0.5">
                  <label className="flex items-center gap-1.5 text-sm font-semibold text-slate-900"><input type="checkbox" checked={applyTpl} onChange={e => setApplyTpl(e.target.checked)} /> 기본 구성 깔기</label>
                  <div><b className="text-slate-900">단계</b> {t.phases.join(' → ')}</div>
                  <div><b className="text-slate-900">할 일 {t.todos.length}개</b> {t.todos.slice(0, 6).map(x => x.title).join(' · ')}{t.todos.length > 6 ? ' · …' : ''}</div>
                  {t.lists.length > 0 && <div><b className="text-slate-900">명단</b> {t.lists.map(id => LIST_PRESETS.find(x => x.id === id)?.name).join(' · ')}</div>}
                  {t.hidden_tabs.length > 0 && <div><b className="text-slate-900">숨김 탭</b> {t.hidden_tabs.map(x => TAB_NAME[x]).join(' · ')}</div>}
                </div>
              )
            })()}
          </div>
        )}

        <Field label="프로젝트명" required><Input value={name} onChange={e => setName(e.target.value)} placeholder="예: 2026 송년회" /></Field>

        {mode === 'edit' && initial?.hidden_tabs && (
          <Field label="유형" hint="기록용 — 바꿔도 단계 · 할 일을 다시 깔지 않습니다">
            <Select kind="pick" value={editTpl} onChange={e => { setEditTpl(e.target.value); const t = TEMPLATES.find(x => x.id === e.target.value); if (t?.kind) setKind(t.kind) }}>
              <option value="">(고르지 않음)</option>
              {TEMPLATES.map(t => <option key={t.id} value={t.id}>{t.name}{t.kind ? ` — ${PROJECT_KIND_LABEL[t.kind]}` : ''}</option>)}
            </Select>
          </Field>
        )}

        {!(kindOpen || (mode === 'create' && !TEMPLATES.find(t => t.id === template)?.kind)) ? (
          <div className="flex items-center gap-2 px-3 py-2 rounded-lg border border-slate-300 bg-slate-50 text-sm">
            <b className="text-slate-900">성격</b><span className="px-2 py-0.5 rounded bg-green-100 text-green-800 text-xs font-bold">{PROJECT_KIND_LABEL[kind]}</span>
            <span className="text-xs text-slate-600">유형에서 정해짐 — {PROJECT_KIND_HINT[kind]}</span>
            <Button size="sm" className="ml-auto" onClick={() => setKindOpen(true)}>바꾸기</Button>
          </div>
        ) : (
        <div>
          <span className="block mb-1 text-xs font-bold text-slate-700">성격 <span className="text-red-600">*</span> <span className="font-normal text-slate-600">돈 흐름 — 매출이 있으면 ‘매출’(비용도 함께 잡힘)</span></span>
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
        )}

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

        {kind !== 'client' && (mode !== 'edit' || !!initial?.order_seasons) && (
          <p className="text-xs text-slate-600"><b className="text-slate-700">연결할 주문시기</b>는 성격이 ‘매출’일 때 정할 수 있습니다. 명절 운영처럼 고객 주문을 받는 프로젝트는 성격을 매출로 바꾸세요(수금 현황 탭도 매출에서만 보입니다).{initial?.order_seasons?.length ? ` 지금 연결된 주문시기(${initial.order_seasons.join(' · ')})는 매출이 아니면 저장할 때 비워집니다.` : ''}</p>
        )}

        {showSeasons && (
          <div>
            <span className="block mb-1 text-xs font-bold text-slate-700">연결할 주문시기 <span className="font-normal text-slate-600">품목 주문시기가 이 값인 주문은 ‘프로젝트 주문’으로 따로 지정하지 않아도 금액 · 수금 현황에 들어갑니다. 명절 운영이면 그 명절(예: 27설)을 고르세요.</span></span>
            <div className="flex flex-wrap items-center gap-1.5">
              {seasonChoices.map(x => (
                <button key={x} type="button" onClick={() => toggleSeason(x)}
                  className={cx('h-7 px-2.5 rounded-full border text-xs font-semibold', seasons.includes(x) ? 'border-slate-900 bg-slate-900 text-white' : 'border-slate-400 bg-white text-slate-700 hover:border-slate-600')}>{x}</button>
              ))}
              <Input fieldSize="sm" className="w-28" value={seasonQ} onChange={e => setSeasonQ(e.target.value)} onKeyDown={e => { if (e.key === 'Enter') { e.preventDefault(); addSeason() } }} placeholder="직접 입력" />
              <Button size="sm" onClick={addSeason}>추가</Button>
            </div>
            <p className="mt-1 text-xs text-slate-600">{seasons.length ? `고른 주문시기: ${seasons.join(' · ')}` : '고르지 않으면 주문은 주문 화면에서 프로젝트 주문으로 지정한 것만 들어갑니다.'} ‘상시’는 고를 수 없습니다. 같은 주문시기는 한 프로젝트에만 연결됩니다.</p>
          </div>
        )}

        {mode === 'edit' && initial?.hidden_tabs && (
          <div>
            <span className="block mb-1 text-xs font-bold text-slate-700">탭 켜고 끄기 <span className="font-normal text-slate-600">이 프로젝트에서 쓰지 않는 탭은 끕니다(일정 · 할 일은 늘 보임, 꺼도 내용은 지워지지 않음)</span></span>
            <div className="flex flex-wrap gap-3 text-sm text-slate-900">
              {OPTIONAL_TABS.map(t => (
                <label key={t} className="flex items-center gap-1.5">
                  <input type="checkbox" checked={!hiddenTabs.includes(t)} onChange={e => setHiddenTabs(h => e.target.checked ? h.filter(x => x !== t) : [...h, t])} /> {TAB_NAME[t]}
                </label>
              ))}
            </div>
          </div>
        )}

        <Field label="메모"><Textarea rows={2} value={memo} onChange={e => setMemo(e.target.value)} placeholder="예: VIP 고객 120명 초청 · 기념품 + 다과" /></Field>
        {err && <div className="px-3 py-2 bg-red-50 text-red-700 text-sm rounded-lg">{err}</div>}
      </div>
    </Modal>
  )
}
