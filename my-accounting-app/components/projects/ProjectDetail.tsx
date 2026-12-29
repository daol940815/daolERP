'use client'

// 프로젝트 상세 (1600, 시안 3~5번 — docs/project-track.md)
// 맨 위 = 진행 현황(진행률 · 기간 · 다음 일정 · 할 일 경고, 2026-12-08 사용자 요청 "일정 · 진행률 같은 내용이 가장 먼저").
// 탭: 일정(기본) · 할 일 · 진행 기록 · 금액(원본 연결 + 금액 요약 카드) · 관련 업체 · 파일 · 이전 회차.
// 다른 사람이 기록을 남기면 알림 센터 폴링(60초)이 바뀌면서 이 화면도 다시 읽는다(useNotifRefresh — 자체 폴링 없음).

import { useCallback, useEffect, useMemo, useState } from 'react'
import Link from 'next/link'
import { useRouter } from 'next/navigation'
import AttachmentBox from '@/components/attachments/AttachmentBox'
import { Modal } from '@/components/ui/modal'
import { Badge, Button, Card, Chip, Input, KpiCard, KpiGrid, SectionTitle, Select, TableCard, Textarea, btnCls, tbl } from '@/components/ui/kit'
import { requestNotifRefresh, useNotifRefresh } from '@/lib/use-notif-refresh'
import {
  MONEY_ROLE_LABEL, PROGRESS_VERDICT_LABEL, isSeasonLinkId, PROJECT_KIND_LABEL, daysBetween, PROJECT_STATUS_LABEL, REPEAT_LABEL, SOURCE_LABEL, periodText, sourceHref, won,
  type MoneyLine, type MoneySummary, type ProgressVerdict, type ProjectKind, type ProjectRow, type ProjectStatus, type SourceType,
} from '@/lib/projects'
import type { RelatedVendor } from '@/lib/projects-server'
import { KIND_TONE, STATUS_TONE } from '@/components/projects/ProjectsList'
import ProjectFormModal from '@/components/projects/ProjectFormModal'
import LinkModal from '@/components/projects/LinkModal'
import ScheduleTab from '@/components/projects/ScheduleTab'
import ListsTab from '@/components/projects/ListsTab'
import CollectTab from '@/components/projects/CollectTab'
import { cleanPhases, kindMismatch, newPhaseKey, templateOf, type PhaseStat } from '@/lib/project-templates'
import { confirmDialog } from '@/components/ui/confirm-dialog'
import EventDetailModal from '@/components/schedule/EventDetailModal'
import { eventWhen } from '@/lib/schedule-events'
import type { Tone } from '@/components/ui/kit'

const VERDICT_TONE: Record<ProgressVerdict, Tone> = { ok: 'green', soon: 'amber', late: 'red', prep: 'gray', wait: 'amber', done: 'blue' }

type Tab = 'posts' | 'money' | 'schedule' | 'vendors' | 'todos' | 'lists' | 'collect' | 'files' | 'rounds'
const TABS: Tab[] = ['schedule', 'todos', 'lists', 'collect', 'posts', 'money', 'vendors', 'files', 'rounds']   // 2026-12-10 명단(1602) · 수금 현황 추가, 숨긴 탭(1603)은 빠짐   // 2026-12-08 일정 · 할 일을 앞으로, 기본 = 일정
// 2026-12-04 사용자: 탭 '돈' → '금액', '일정' 탭 추가(1601)
const TAB_LABEL: Record<Tab, string> = { lists: '명단', collect: '수금 현황', posts: '진행 기록', money: '금액', schedule: '일정', vendors: '관련 업체', todos: '할 일', files: '파일', rounds: '이전 회차' }

interface Detail {
  ready: boolean
  hint?: string
  project: ProjectRow & { owner_name: string | null; created_by_name: string | null; closed_by_name: string | null; customer_name: string | null; expense_account: string | null; status: ProjectStatus }
  members: { id: string; name: string | null }[]
  posts: { id: string; kind: string; body: string; author_id: string | null; author_name: string | null; created_at: string }[]
  todos: { id: string; title: string; assignee_id: string | null; assignee_name: string | null; due_date: string | null; done_at: string | null; done_by_name: string | null; phase_key: string | null }[]
  phases?: PhaseStat[]
  template?: string | null
  hidden_tabs?: string[]
  phases_ready?: boolean
  order_seasons?: string[] | null   // 1604 — null 이면 미적용
  summary: MoneySummary
  lines: MoneyLine[]
  vendors: RelatedVendor[]
  rounds: { id: string; name: string; round: number; start_date: string; end_date: string | null; sales: number; cost: number; profit: number; vendors: string[]; current: boolean }[]
  perms: { manage: boolean; write: boolean; link: boolean; linkTypes: SourceType[] }
  lists?: { id: string; name: string; has_done: boolean; total: number; done: number }[]
  progress?: {
    today: string; elapsed: number; verdict: ProgressVerdict; upcoming: number
    todo: { total: number; done: number; overdue: number; soon: number }
    next_event: { id: string; title: string; start_date: string; end_date: string; all_day: boolean; start_time: string | null; end_time: string | null; location: string | null } | null
  }
}

const kst = (iso: string) => new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Seoul', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false }).format(new Date(iso)).replace(',', '')
const addDays = (d: string, n: number) => { const t = new Date(`${d}T00:00:00Z`); t.setUTCDate(t.getUTCDate() + n); return t.toISOString().slice(0, 10) }
const errBox = 'px-3 py-2 bg-red-50 text-red-700 text-sm rounded-lg'

async function post(id: string, body: Record<string, unknown>) {
  const res = await fetch(`/api/me/projects/${id}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
  const j = await res.json().catch(() => ({}))
  return res.ok ? { ok: true as const, j } : { ok: false as const, error: (j.error as string) ?? '처리하지 못했습니다.' }
}

export default function ProjectDetail({ id, myId, initialTab }: { id: string; myId: string | null; initialTab?: string }) {
  const router = useRouter()
  const [d, setD] = useState<Detail | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [tab, setTab] = useState<Tab>(TABS.includes(initialTab as Tab) ? (initialTab as Tab) : 'schedule')
  const [msg, setMsg] = useState<string | null>(null)
  const [edit, setEdit] = useState(false)
  const [linkOpen, setLinkOpen] = useState(false)
  const [eventId, setEventId] = useState<string | null>(null)
  const [phaseFocus, setPhaseFocus] = useState<string | null>(null)

  const load = useCallback(async () => {
    const res = await fetch(`/api/me/projects/${id}`)
    const j = await res.json().catch(() => ({}))
    if (!res.ok) { setError(j.error ?? '조회 실패'); return }
    setError(null); setD(j)
  }, [id])
  useEffect(() => { load() }, [load])
  useNotifRefresh(load)

  const act = async (body: Record<string, unknown>, after?: () => void) => {
    setMsg(null)
    const r = await post(id, body)
    if (!r.ok) { setMsg(r.error); return false }
    await load(); requestNotifRefresh(); after?.()
    return true
  }

  if (error) return <div className={errBox}>{error} <Link href="/me/projects" className={btnCls('link', 'sm')}>목록으로</Link></div>
  if (!d) return <div className={tbl.empty}>불러오는 중...</div>
  if (!d.ready) return <div className="px-4 py-3 bg-amber-50 text-amber-900 text-sm rounded-lg">{d.hint}</div>

  const p = d.project
  const s = d.summary
  // 숨긴 탭(1603) · 수금 현황은 고객 의뢰이면서 연결 주문을 볼 권한(주문 · 발주 조회)이 있을 때만 — 금액 정보(2026-12-10 사용자 "제안대로")
  const hidden = new Set(d.hidden_tabs ?? [])
  const tabs = TABS.filter(t => !hidden.has(t) && (t !== 'collect' || (p.kind === 'client' && d.perms.linkTypes.includes('order'))))
  const tpl = templateOf(d.template)
  const cur: Tab = tabs.includes(tab) ? tab : 'schedule'
  const doneTodos = d.todos.filter(t => t.done_at).length
  const counts: Record<Tab, string | number | null> = {
    posts: d.posts.length, money: d.lines.length, schedule: null, vendors: d.vendors.filter(v => v.amount || v.payable).length || null,
    todos: d.todos.length ? `${doneTodos}/${d.todos.length}` : null, lists: d.lists?.length || null, collect: null, files: null, rounds: d.rounds.length > 1 ? d.rounds.length : null,
  }

  return (
    <div>
      <div className="flex items-start gap-2 mb-1">
        <Link href="/me/projects" className={btnCls('secondary', 'sm', 'mt-1')}>목록</Link>
        <div className="min-w-0">
          <h1 className="text-2xl font-bold text-slate-900">
            {p.name}{(p.round > 1 || p.series_id) && <span className="ml-2 text-base font-bold text-violet-700">{p.round}회차</span>}
          </h1>
        </div>
        {tpl && tpl.id !== 'general' && <span className="mt-2 inline-block px-2 py-px rounded text-xs font-bold bg-violet-100 text-violet-800">{tpl.name}</span>}
        <Badge tone={KIND_TONE[p.kind]} className="mt-2">{PROJECT_KIND_LABEL[p.kind]}</Badge>
        {d.progress && <Badge tone={VERDICT_TONE[d.progress.verdict]} className="mt-2">{PROGRESS_VERDICT_LABEL[d.progress.verdict]}</Badge>}
        {d.perms.manage && (
          <div className="ml-auto flex gap-1.5 flex-wrap justify-end">
            <Button onClick={() => setEdit(true)}>수정</Button>
            {p.closed_at
              ? <Button onClick={() => act({ action: 'reopen' })}>마감 풀기</Button>
              : <Button onClick={() => act({ action: 'close' })}>프로젝트 마감</Button>}
            {!d.lines.length && <Button variant="danger" onClick={() => act({ action: 'delete' }, () => router.push('/me/projects'))}>삭제</Button>}
          </div>
        )}
      </div>
      <p className="text-sm text-slate-700 mb-2">
        {[
          [p.customer_name, p.customer_label].filter(Boolean).join(' '),
          periodText(p),
          p.owner_name ? `담당 ${p.owner_name}` : null,
          d.members.length ? `참여 ${d.members.map(m => m.name).join(' · ')}` : null,
          p.expense_account ? `비용 기본 계정 ${p.expense_account}` : null,
          p.repeat_kind !== 'none' ? REPEAT_LABEL[p.repeat_kind] : null,
          p.closed_at ? `마감 ${kst(p.closed_at).slice(0, 10)}${p.closed_by_name ? ` · ${p.closed_by_name}` : ''}` : null,
        ].filter(Boolean).join(' · ')}
      </p>
      {p.memo && <p className="text-sm text-slate-900 mb-2 whitespace-pre-wrap">{p.memo}</p>}
      {msg && <div className={`${errBox} mb-2`}>{msg}</div>}
      {(() => {
        const want = kindMismatch(d.template, p.kind as ProjectKind)
        if (!want || !tpl) return null
        return (
          <div className="mb-2 flex flex-wrap items-center gap-2 px-3 py-2 rounded-lg border border-amber-400 bg-amber-50 text-sm text-amber-900">
            <span>유형은 <b>{tpl.name}</b>인데 성격이 <b>{PROJECT_KIND_LABEL[p.kind as ProjectKind]}</b>입니다.{want === 'client' ? ' 고객 주문 · 수금을 보려면 ‘매출’이어야 합니다(수금 현황 탭 · 연결할 주문시기).' : ''}</span>
            {d.perms.manage
              ? <Button size="sm" onClick={async () => { if (await confirmDialog(`성격을 "${PROJECT_KIND_LABEL[want]}"(으)로 바꿀까요?`)) act({ action: 'kind_save', kind: want }) }}>{PROJECT_KIND_LABEL[want]}(으)로 바꾸기</Button>
              : <span className="text-xs">담당자가 바꿀 수 있습니다.</span>}
          </div>
        )
      })()}

      {!!d.phases?.length && <PhaseBar phases={d.phases} onPick={k => { setPhaseFocus(k); setTab('todos') }} />}
      {d.progress && <ProgressPanel d={d} onTab={setTab} onEvent={setEventId} />}

      <div className="flex gap-1 border-b border-slate-300 mb-4 overflow-x-auto">
        {tabs.map(t => (
          <button key={t} type="button" onClick={() => setTab(t)}
            className={`px-4 py-2 -mb-px text-sm font-medium border-b-2 whitespace-nowrap ${cur === t ? 'border-slate-900 text-slate-900' : 'border-transparent text-slate-600 hover:text-slate-900'}`}>
            {TAB_LABEL[t]}{counts[t] !== null && counts[t] !== 0 && <span className="ml-1 text-xs font-normal">{counts[t]}</span>}
          </button>
        ))}
      </div>

      {cur === 'posts' && <PostsTab d={d} myId={myId} act={act} />}
      {cur === 'money' && <>
        <div className="flex items-center gap-2 mb-1 text-xs text-slate-700">정산 상태 <Badge tone={STATUS_TONE[p.status]}>{PROJECT_STATUS_LABEL[p.status]}</Badge></div>
        <KpiGrid cols={5}>
          <KpiCard label="매출" value={won(s.sales)} sub={s.counts.order ? `주문 ${s.counts.order}건` : undefined} />
          <KpiCard label="매입 · 비용" value={won(s.cost)} sub={`계산서 ${s.counts.tax_invoice} · 통장 ${s.counts.bank} · 카드 ${s.counts.card}`} />
          <KpiCard label="손익" value={`${s.profit > 0 ? '+' : ''}${won(s.profit)}`} tone={s.profit < 0 ? 'red' : s.profit > 0 ? 'green' : 'default'}
            sub={s.sales ? `이익률 ${((s.profit / s.sales) * 100).toFixed(1)}%` : undefined} />
          <KpiCard label="받을 돈" value={won(s.receivable)} tone={s.receivable ? 'amber' : 'default'} />
          <KpiCard label="아직 줄 돈" value={won(s.payable)} tone={s.payable ? 'red' : 'default'} sub={s.payableVendors ? `매입처 ${s.payableVendors}곳` : undefined} />
        </KpiGrid>
        {s.unconfirmed > 0 && <p className="mb-2 text-xs text-amber-800">계정이 확정되지 않은 통장 · 카드 {s.unconfirmed}건이 있습니다 — 금액은 들어가 있지만 회사 손익에는 확정 후에 잡힙니다(통장 · 카드 내역에서 확정).</p>}

        <MoneyTab d={d} act={act} onLink={() => setLinkOpen(true)} />
      </>}
      {cur === 'schedule' && (
        <ScheduleTab projectId={p.id} projectName={`${p.name}${p.round > 1 ? ` ${p.round}회차` : ''}`} myId={myId}
          attendees={Array.from(new Set([p.owner_id, ...d.members.map(m => m.id)].filter((x): x is string => !!x)))} onChanged={load} />
      )}
      {cur === 'vendors' && <VendorsTab d={d} act={act} />}
      {cur === 'todos' && <TodosTab d={d} act={act} focus={phaseFocus} setFocus={setPhaseFocus} />}
      {cur === 'lists' && <ListsTab projectId={p.id} onChanged={load} />}
      {cur === 'collect' && <CollectTab d={d} />}
      {cur === 'files' && (
        <Card>
          <AttachmentBox ownerType="project" ownerId={p.id} title="파일" pasteAnywhere />
          <p className="mt-2 text-xs text-slate-600">견적서 · 계약서 · 좌석 배치도 · 결과 보고 같은 파일을 올립니다. 보기는 전 직원, 올리기는 참여자.</p>
        </Card>
      )}
      {cur === 'rounds' && <RoundsTab d={d} />}

      {eventId && (
        <EventDetailModal id={eventId} onClose={() => setEventId(null)} onChanged={load}
          onEdit={() => { setEventId(null); setTab('schedule') }} />
      )}
      {edit && <ProjectFormModal mode="edit" myId={myId} onClose={() => setEdit(false)} onSaved={() => { setEdit(false); load() }}
        initial={{
          id: p.id, name: p.name, kind: p.kind as ProjectKind, customer_vendor_id: p.customer_vendor_id, customer_name: p.customer_name, customer_label: p.customer_label,
          expense_account_id: p.expense_account_id, start_date: p.start_date, end_date: p.end_date, owner_id: p.owner_id, repeat_kind: p.repeat_kind, memo: p.memo,
          member_ids: d.members.map(m => m.id), hidden_tabs: d.phases_ready ? d.hidden_tabs ?? [] : undefined,
          order_seasons: d.order_seasons ?? undefined, template: d.template ?? null,
        }} />}
      {linkOpen && <LinkModal projectId={p.id} types={d.perms.linkTypes}
        defaultFrom={addDays(p.start_date, -14)} defaultTo={addDays(p.end_date ?? p.start_date, 14)}
        onClose={() => setLinkOpen(false)} onLinked={() => { setLinkOpen(false); load(); requestNotifRefresh() }} />}
    </div>
  )
}

type Act = (body: Record<string, unknown>, after?: () => void) => Promise<boolean>

// ───────── 진행 기록 ─────────
function PostsTab({ d, myId, act }: { d: Detail; myId: string | null; act: Act }) {
  const [body, setBody] = useState('')
  const [saving, setSaving] = useState(false)
  const submit = async () => {
    if (!body.trim()) return
    setSaving(true)
    const ok = await act({ action: 'post', body })
    setSaving(false)
    if (ok) setBody('')
  }
  const open = d.todos.filter(t => !t.done_at)
  return (
    <div className="grid gap-4 lg:grid-cols-[1.5fr_1fr]">
      <Card>
        {d.perms.write ? (
          <div className="mb-3">
            <Textarea rows={3} value={body} onChange={e => setBody(e.target.value)} placeholder="진행 내용을 적어 주세요. 파일은 파일 탭에 올립니다."
              onKeyDown={e => { if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) submit() }} />
            <div className="flex justify-end mt-1.5"><Button variant="primary" size="sm" disabled={saving || !body.trim()} onClick={submit}>{saving ? '올리는 중...' : '올리기'}</Button></div>
          </div>
        ) : <p className="mb-3 text-xs text-slate-600">진행 기록은 이 프로젝트 참여자가 씁니다. 참여하려면 담당자({d.project.owner_name ?? '-'})에게 참여 인원 추가를 요청해 주세요.</p>}
        {d.posts.map(x => (
          <div key={x.id} className="grid grid-cols-[6.5rem_1fr] gap-3 py-2.5 border-t border-slate-200">
            <div>
              <div className="text-sm font-bold text-slate-900">{x.kind === 'system' ? '자동 기록' : x.author_name ?? '-'}</div>
              <div className="text-xs text-slate-600 tabular-nums">{kst(x.created_at).slice(5)}</div>
            </div>
            <div className={x.kind === 'system' ? 'text-xs text-slate-600 pt-0.5' : 'text-sm text-slate-900 whitespace-pre-wrap'}>
              {x.body}
              {x.kind === 'note' && x.author_id === myId && (
                <button type="button" className="ml-2 text-xs text-slate-500 hover:text-red-700" onClick={() => act({ action: 'delete_post', post_id: x.id })}>지우기</button>
              )}
            </div>
          </div>
        ))}
        {!d.posts.length && <div className={tbl.empty}>아직 기록이 없습니다.</div>}
      </Card>
      <div className="space-y-4">
        <Card>
          <SectionTitle hint={d.todos.length ? `${d.todos.length - open.length}/${d.todos.length} 완료` : undefined}>남은 할 일</SectionTitle>
          {open.slice(0, 8).map(t => (
            <div key={t.id} className="py-1 text-sm text-slate-900">
              {t.title}<span className="block text-xs text-slate-600">{[t.assignee_name, t.due_date ? `마감 ${t.due_date.slice(5)}` : null].filter(Boolean).join(' · ') || '담당 없음'}</span>
            </div>
          ))}
          {!open.length && <p className="text-sm text-slate-600">{d.todos.length ? '모두 끝냈습니다.' : '할 일 탭에서 추가합니다.'}</p>}
        </Card>
        <Card>
          <SectionTitle>알림</SectionTitle>
          <p className="text-sm text-slate-700">참여자가 기록을 남기거나 돈이 연결되면 다른 참여자의 알림 종에 “프로젝트 새 소식”이 뜨고, 열려 있는 화면은 1분 안에 저절로 갱신됩니다.</p>
        </Card>
      </div>
    </div>
  )
}

// ───────── 금액 ─────────
type MoneyFilter = 'all' | 'sale' | 'cost' | 'other' | 'warn'
// ───────── 진행 현황 (상세 맨 위, 2026-12-08) ─────────
// 진행률 = 끝낸 할 일 ÷ 전체 할 일, 세로선 = 기간 경과(오늘). 판정 규칙은 lib/projects.ts progressVerdict(목록 진행 현황 탭과 같음).
function ProgressPanel({ d, onTab, onEvent }: { d: Detail; onTab: (t: Tab) => void; onEvent: (id: string) => void }) {
  const g = d.progress!
  const p = d.project
  const today = g.today
  const end = p.end_date ?? p.start_date
  const rate = g.todo.total ? g.todo.done / g.todo.total : null
  const fill = g.verdict === 'late' ? 'bg-red-500' : g.verdict === 'soon' ? 'bg-amber-500' : 'bg-blue-500'
  const dl = (n: number) => (n === 0 ? '오늘' : n > 0 ? `D-${n}` : `${-n}일 지남`)
  const periodNote = p.closed_at ? '마감됨'
    : today < p.start_date ? `시작까지 ${daysBetween(today, p.start_date)}일`
    : today > end ? `기간 끝남 · ${daysBetween(end, today)}일 지남`
    : `종료 ${dl(daysBetween(today, end))} · 기간 ${Math.round(g.elapsed * 100)}% 지남`
  const ne = g.next_event
  // 명단 진행(1602) — 완료 기준이 있는 명단 중 줄이 가장 많은 것
  const tracked = (d.lists ?? []).filter(l => l.has_done && l.total > 0).sort((a, b) => b.total - a.total)
  const ml = tracked[0]
  return (
    <div className={`grid gap-2.5 my-2.5 ${ml ? 'md:grid-cols-[1.6fr_1.2fr_1fr_1.3fr_1fr]' : 'md:grid-cols-[2fr_1fr_1.4fr_1fr]'}`}>
      <div className="bg-white rounded-xl px-3.5 py-2.5 border border-slate-300">
        <div className="flex items-baseline gap-2">
          <span className="text-xs font-bold text-slate-700">진행률</span>
          <span className="text-xl font-extrabold tabular-nums text-slate-900">{rate === null ? '-' : `${Math.round(rate * 100)}%`}</span>
          <span className="text-xs text-slate-600">{rate === null ? '할 일이 없습니다 — 할 일 탭에서 추가하면 진행률이 잡힙니다' : `할 일 ${g.todo.done} / ${g.todo.total} 완료`}</span>
        </div>
        <div className="relative mt-2 h-4 rounded-full bg-slate-100 border border-slate-300">
          {rate !== null && <div className={`absolute inset-y-0 left-0 rounded-full ${fill}`} style={{ width: `${rate * 100}%` }} />}
          {today >= p.start_date && !p.closed_at && <div className="absolute -top-1 -bottom-1 w-0.5 bg-slate-900" style={{ left: `calc(${g.elapsed * 100}% - 1px)` }} title="오늘(기간 경과)" />}
        </div>
        <div className="mt-1 text-xs text-slate-600">막대 = 할 일 완료 · 세로선 = 오늘(기간 경과)</div>
      </div>
      {ml && (
        <button type="button" onClick={() => onTab('lists')} className="text-left bg-white rounded-xl px-3.5 py-2.5 border border-slate-300 hover:border-slate-500">
          <div className="text-xs font-bold text-slate-700">명단 진행</div>
          <div className="text-xl font-extrabold tabular-nums text-slate-900">{ml.done} / {ml.total}</div>
          <div className="relative mt-1 h-2.5 rounded-full bg-slate-100 border border-slate-300"><div className="absolute inset-y-0 left-0 rounded-full bg-violet-500" style={{ width: `${(ml.done / ml.total) * 100}%` }} /></div>
          <div className="mt-0.5 text-xs text-slate-600 truncate">{ml.name}{tracked.length > 1 ? ` 외 ${tracked.length - 1}개` : ''}</div>
        </button>
      )}
      <div className="bg-white rounded-xl px-3.5 py-2.5 border border-slate-300">
        <div className="text-xs font-bold text-slate-700">기간</div>
        <div className="text-base font-bold text-slate-900 tabular-nums">{periodText(p)}</div>
        <div className="text-xs text-slate-600">{periodNote}</div>
      </div>
      <button type="button" onClick={() => (ne ? onEvent(ne.id) : onTab('schedule'))}
        className="text-left bg-white rounded-xl px-3.5 py-2.5 border border-slate-300 hover:border-slate-500">
        <div className="text-xs font-bold text-slate-700">다음 일정{g.upcoming > 1 ? <span className="font-normal"> · 남은 일정 {g.upcoming}건</span> : null}</div>
        {ne ? <>
          <div className="text-base font-bold text-slate-900 truncate">{ne.title}</div>
          <div className="text-xs text-slate-600">{eventWhen(ne)}{ne.location ? ` · ${ne.location}` : ''} · {dl(daysBetween(today, ne.start_date < today ? today : ne.start_date))}</div>
        </> : <div className="text-sm text-slate-600 mt-1">남은 일정이 없습니다 — 일정 탭에서 등록</div>}
      </button>
      <button type="button" onClick={() => onTab('todos')}
        className="text-left bg-white rounded-xl px-3.5 py-2.5 border border-slate-300 hover:border-slate-500">
        <div className="text-xs font-bold text-slate-700">할 일 경고</div>
        {g.todo.overdue || g.todo.soon ? <>
          {g.todo.overdue > 0 && <div className="text-base font-bold text-red-700">기한 지남 {g.todo.overdue}건</div>}
          {g.todo.soon > 0 && <div className="text-base font-bold text-amber-800">오늘 · 내일 마감 {g.todo.soon}건</div>}
        </> : <div className="text-base font-bold text-slate-900">없음</div>}
        <div className="text-xs text-slate-600">남은 할 일 {g.todo.total - g.todo.done}건</div>
      </button>
    </div>
  )
}

function MoneyTab({ d, act, onLink }: { d: Detail; act: Act; onLink: () => void }) {
  const [f, setF] = useState<MoneyFilter>('all')
  const [confirmId, setConfirmId] = useState<string | null>(null)
  const isSale = (l: MoneyLine) => l.role === 'sale'
  const isCost = (l: MoneyLine) => l.role === 'cost'
  const shown = d.lines.filter(l => f === 'all' || (f === 'sale' ? isSale(l) : f === 'cost' ? isCost(l) : f === 'warn' ? l.warn : !isSale(l) && !isCost(l)))
  const n = { sale: d.lines.filter(isSale).length, cost: d.lines.filter(isCost).length, other: d.lines.filter(l => !isSale(l) && !isCost(l)).length, warn: d.lines.filter(l => l.warn).length }
  const groups: { label: string; rows: MoneyLine[] }[] = [
    { label: '매출', rows: shown.filter(l => l.role === 'sale' || l.role === 'proof_sale') },
    { label: '매입 · 비용', rows: shown.filter(l => l.role === 'cost' || l.role === 'proof_cost') },
    { label: '지급 · 입금 (합계에 안 들어감)', rows: shown.filter(l => l.role === 'pay_out' || l.role === 'pay_in') },
  ].filter(g => g.rows.length)
  return (
    <div>
      <div className="flex flex-wrap items-center gap-1.5 mb-2">
        <Chip on={f === 'all'} count={d.lines.length} onClick={() => setF('all')}>전체</Chip>
        <Chip on={f === 'sale'} count={n.sale} onClick={() => setF('sale')}>매출</Chip>
        <Chip on={f === 'cost'} count={n.cost} onClick={() => setF('cost')}>매입 · 비용</Chip>
        <Chip on={f === 'other'} count={n.other} onClick={() => setF('other')}>지급 · 증빙</Chip>
        <Chip on={f === 'warn'} count={n.warn} onClick={() => setF('warn')}>확인 필요</Chip>
        {d.perms.link && d.perms.linkTypes.length > 0 && <Button variant="primary" className="ml-auto" onClick={onLink}>+ 원본 연결</Button>}
      </div>
      {d.perms.link && d.perms.linkTypes.length < 4 && (
        <p className="mb-2 text-xs text-slate-600">{d.perms.linkTypes.includes('order') ? '주문만' : '통장 · 카드 · 계산서만'} 직접 연결할 수 있습니다. {d.perms.linkTypes.includes('order') ? '통장 · 카드 · 계산서 연결은 회계 담당에게 요청해 주세요(업무 요청).' : '주문 연결은 주문 담당에게 요청해 주세요.'}</p>
      )}
      <TableCard>
        <table className={`${tbl.table} min-w-[1100px]`}>
          <thead><tr>
            <th className={tbl.th}>날짜</th><th className={tbl.th}>원본</th><th className={tbl.th}>거래처 · 가맹점</th><th className={tbl.th}>내용</th><th className={tbl.th}>구분</th>
            <th className={tbl.th}>계정</th><th className={tbl.thNum}>금액</th><th className={tbl.th}>상태</th><th className={tbl.th}>연결한 사람</th><th className={tbl.th}></th>
          </tr></thead>
          <tbody>
            {groups.map(g => [
              <tr key={`g-${g.label}`}><td colSpan={10} className="px-3 py-1.5 bg-slate-100 text-xs font-bold text-slate-700">{g.label}</td></tr>,
              ...g.rows.map((l, i) => {
                const first = d.lines.findIndex(x => x.link_id === l.link_id) === d.lines.indexOf(l)
                return (
                  <tr key={`${l.link_id}-${l.role}-${l.vendor_key ?? i}`} className={tbl.tr}>
                    <td className={`${tbl.td} whitespace-nowrap tabular-nums`}>{l.date?.slice(5) ?? '-'}</td>
                    <td className={`${tbl.td} whitespace-nowrap`}>
                      <a href={sourceHref(l.source_type, l.source_id)} className="inline-block px-1.5 rounded border border-slate-300 bg-slate-50 text-xs text-slate-700 hover:border-slate-500">
                        {l.source_type === 'order' ? `주문 ${l.ref}` : l.source_type === 'bank' ? `통장 ${l.ref}` : l.source_type === 'tax_invoice' ? l.ref : SOURCE_LABEL[l.source_type]}
                      </a>
                    </td>
                    <td className={tbl.td}>{l.counterparty ?? '-'}</td>
                    <td className={`${tbl.td} max-w-[18rem]`}>{l.content ?? <span className="text-slate-400">-</span>}</td>
                    <td className={`${tbl.td} whitespace-nowrap`}>{MONEY_ROLE_LABEL[l.role]}</td>
                    <td className={`${tbl.td} whitespace-nowrap`}>{l.account ?? '-'}</td>
                    <td className={`${tbl.tdNum} ${l.role.startsWith('proof') || l.role.startsWith('pay') ? 'text-slate-500' : ''}`}>{won(l.amount)}</td>
                    <td className={`${tbl.td} whitespace-nowrap ${l.warn ? 'text-red-700 font-semibold' : ''}`}>{l.state ?? ''}</td>
                    <td className={`${tbl.td} whitespace-nowrap`}>{l.linked_by_name ?? '-'}</td>
                    <td className={`${tbl.td} whitespace-nowrap`}>
                      {d.perms.link && first && l.link_id && !isSeasonLinkId(l.link_id) && (confirmId === l.link_id
                        ? <>
                            <Button size="sm" variant="danger" onClick={() => act({ action: 'unlink', link_id: l.link_id, label: `${l.counterparty ?? ''} ${won(l.amount)}` }, () => setConfirmId(null))}>정말 풀기</Button>
                            <Button size="sm" className="ml-1" onClick={() => setConfirmId(null)}>취소</Button>
                          </>
                        : <Button size="sm" onClick={() => setConfirmId(l.link_id)}>연결 해제</Button>)}
                    </td>
                  </tr>
                )
              }),
            ])}
            {!groups.length && <tr><td colSpan={10} className={tbl.empty}>{d.lines.length ? '조건에 맞는 줄이 없습니다.' : '아직 연결된 원본이 없습니다. "+ 원본 연결"로 이 프로젝트에서 생긴 주문 · 계산서 · 통장 · 카드를 붙여 주세요.'}</td></tr>}
          </tbody>
        </table>
      </TableCard>
      <div className="mt-3 grid gap-3 md:grid-cols-2 text-sm text-slate-700">
        <Card><b className="text-slate-900">겹침 방지</b>
          <ul className="mt-1 list-disc pl-5 space-y-0.5">
            <li>연결 주문의 매입처가 보낸 매입 계산서는 “증빙(매입)”으로 보여 주고 합계에 다시 넣지 않습니다(주문 매입과 같은 돈).</li>
            <li>연결 계산서의 대금 출금 · 연결 주문의 수금 입금은 “지급 · 입금”으로만 보입니다 — 아직 줄 돈 · 받을 돈이 줄어듭니다.</li>
            <li>원본 1건은 프로젝트 하나에만 붙습니다.</li>
          </ul>
        </Card>
        <Card><b className="text-slate-900">회사 숫자와의 관계</b>
          <ul className="mt-1 list-disc pl-5 space-y-0.5">
            <li>연결해도 원본의 계정 · 매출 · 미수는 바뀌지 않습니다. 이 화면은 프로젝트별로 모아 보는 곳입니다.</li>
            <li>금액은 부가세 포함입니다(주문 판매가 · 매입가와 같은 기준).</li>
          </ul>
        </Card>
      </div>
    </div>
  )
}

// ───────── 관련 업체 ─────────
function VendorsTab({ d, act }: { d: Detail; act: Act }) {
  const [editing, setEditing] = useState<RelatedVendor | null>(null)
  const [role, setRole] = useState('')
  const [note, setNote] = useState('')
  const open = (v: RelatedVendor) => { setEditing(v); setRole(v.role ?? ''); setNote(v.note && !/\(\d+회차\)$/.test(v.note) ? v.note : '') }
  const hasRounds = d.rounds.length > 1
  return (
    <div>
      <p className="mb-2 text-sm text-slate-700">연결된 원본에서 업체가 자동으로 모입니다(따로 입력하지 않음). “무엇을”과 한 줄 평을 남겨 두면 다음 회차에서 참고할 수 있습니다.{hasRounds ? ' 다른 회차에만 나온 업체도 함께 보입니다.' : ''}</p>
      <TableCard>
        <table className={`${tbl.table} min-w-[900px]`}>
          <thead><tr>
            <th className={tbl.th}>업체</th><th className={tbl.th}>무엇을</th><th className={tbl.th}>연락처</th><th className={tbl.thNum}>이번 회차</th><th className={tbl.thNum}>아직 줄 돈</th>
            {hasRounds && <th className={tbl.th}>다른 회차에도</th>}<th className={tbl.th}>한 줄 평</th><th className={tbl.th}></th>
          </tr></thead>
          <tbody>
            {d.vendors.map(v => (
              <tr key={v.vendor_key} className={tbl.tr}>
                <td className={tbl.td}>
                  <span className={tbl.name}>{v.name}</span>
                  {v.vendor_id && <a href={`/orders/purchase-hub/${v.vendor_id}`} className={tbl.sub}>매입처 관리에서 보기</a>}
                </td>
                <td className={tbl.td}>{v.role ?? <span className="text-slate-400">-</span>}</td>
                <td className={`${tbl.td} whitespace-nowrap`}>{v.phone ?? <span className="text-slate-400">-</span>}</td>
                <td className={tbl.tdNum}>{v.amount ? won(v.amount) : <span className="text-slate-400">-</span>}</td>
                <td className={`${tbl.tdNum} ${v.payable ? 'text-red-700 font-semibold' : ''}`}>{v.payable ? won(v.payable) : <span className="text-slate-400">-</span>}</td>
                {hasRounds && <td className={`${tbl.td} whitespace-nowrap`}>{v.other_rounds.length ? v.other_rounds.map(r => `${r}회차`).join(' · ') : <span className="text-slate-400">-</span>}</td>}
                <td className={tbl.td}>{v.note ?? <span className="text-slate-400">-</span>}{v.note_by && <span className={tbl.sub}>{v.note_by}</span>}</td>
                <td className={tbl.td}>{d.perms.write && <Button size="sm" onClick={() => open(v)}>평 남기기</Button>}</td>
              </tr>
            ))}
            {!d.vendors.length && <tr><td colSpan={8} className={tbl.empty}>금액 탭에서 원본을 연결하면 업체가 여기에 모입니다.</td></tr>}
          </tbody>
        </table>
      </TableCard>
      {editing && (
        <Modal title={`${editing.name} — 한 줄 평`} onClose={() => setEditing(null)}
          footer={<>
            <Button onClick={() => setEditing(null)}>취소</Button>
            <Button variant="primary" onClick={() => act({ action: 'vendor_note', vendor_key: editing.vendor_key, vendor_name: editing.name, role, note }, () => setEditing(null))}>저장</Button>
          </>}>
          <div className="space-y-2">
            <label className="block"><span className="block mb-1 text-xs font-bold text-slate-700">무엇을</span><Input value={role} onChange={e => setRole(e.target.value)} placeholder="예: 장소 대관 · 케이터링 · 기념품" /></label>
            <label className="block"><span className="block mb-1 text-xs font-bold text-slate-700">한 줄 평</span><Textarea rows={2} value={note} onChange={e => setNote(e.target.value)} placeholder="예: 주차 협소 — 셔틀 필요 / 양 넉넉, 1인 22,000원" /></label>
          </div>
        </Modal>
      )}
    </div>
  )
}

// ───────── 단계 막대 (1603 — 시안 2절) ─────────
// '지금' = 끝나지 않은 첫 단계(할 일 완료에서 계산). 누르면 할 일 탭이 그 단계로 좁혀진다.
function PhaseBar({ phases, onPick }: { phases: PhaseStat[]; onPick: (key: string) => void }) {
  return (
    <div className="flex my-2.5 overflow-x-auto">
      {phases.map((ph, i) => (
        <button key={ph.key} type="button" onClick={() => onPick(ph.key)}
          className={`flex-1 min-w-[9rem] text-left px-3 py-2 border border-slate-300 text-xs text-slate-700 hover:border-slate-500 ${i ? '-ml-px' : 'rounded-l-xl'} ${i === phases.length - 1 ? 'rounded-r-xl' : ''} ${ph.finished ? 'bg-green-50' : ph.current ? 'bg-blue-50 ring-2 ring-inset ring-blue-600' : 'bg-white'}`}>
          <b className="block text-sm text-slate-900">{ph.name}{ph.current ? ' — 지금' : ph.finished ? ' — 끝남' : ''}</b>
          {[ph.start || ph.end ? `${(ph.start ?? '').slice(5)}~${(ph.end ?? '').slice(5)}` : null, ph.total ? `할 일 ${ph.done} / ${ph.total}` : '할 일 없음'].filter(Boolean).join(' · ')}
        </button>
      ))}
    </div>
  )
}

// ───────── 할 일 (단계별 묶음, 1603) ─────────
function TodosTab({ d, act, focus, setFocus }: { d: Detail; act: Act; focus: string | null; setFocus: (k: string | null) => void }) {
  const [title, setTitle] = useState('')
  const [assignee, setAssignee] = useState('')
  const [due, setDue] = useState('')
  const phases = d.phases ?? []
  const cur = phases.find(x => x.current)?.key ?? phases[0]?.key ?? ''
  const [phase, setPhase] = useState(focus ?? cur)
  const [editPhases, setEditPhases] = useState(false)
  useEffect(() => { if (focus) setPhase(focus) }, [focus])
  const people = useMemo(() => {
    const m = new Map<string, string>()
    if (d.project.owner_id) m.set(d.project.owner_id, d.project.owner_name ?? '')
    for (const x of d.members) m.set(x.id, x.name ?? '')
    return Array.from(m.entries())
  }, [d])
  const add = () => { if (title.trim()) act({ action: 'todo_add', title, assignee_id: assignee || null, due_date: due || null, phase_key: phase || null }, () => { setTitle(''); setDue('') }) }
  const today = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Seoul' }).format(new Date())
  const keys = new Set(phases.map(x => x.key))
  const groups: { key: string | null; label: string; stat?: PhaseStat; rows: Detail['todos'] }[] = phases.length
    ? [
        ...phases.map(ph => ({ key: ph.key, label: ph.name, stat: ph, rows: d.todos.filter(t => t.phase_key === ph.key) })),
        { key: null, label: '단계 없음', rows: d.todos.filter(t => !t.phase_key || !keys.has(t.phase_key)) },
      ].filter(g => g.key !== null || g.rows.length)
    : [{ key: null, label: '', rows: d.todos }]
  const shownGroups = focus ? groups.filter(g => g.key === focus) : groups
  const todoRow = (t: Detail['todos'][number]) => (
    <div key={t.id} className="flex items-start gap-2.5 py-2 border-t border-slate-200">
      <input type="checkbox" className="mt-1" checked={!!t.done_at} disabled={!d.perms.write} onChange={() => act({ action: 'todo_toggle', todo_id: t.id })} />
      <div className="flex-1">
        <div className={`text-sm ${t.done_at ? 'text-slate-500 line-through' : 'text-slate-900'}`}>{t.title}</div>
        <div className="text-xs text-slate-600">
          {[t.assignee_name ?? '담당 없음', t.due_date ? `마감 ${t.due_date}` : null, t.done_at ? `완료 ${kst(t.done_at).slice(5, 10)}${t.done_by_name ? ` · ${t.done_by_name}` : ''}` : null].filter(Boolean).join(' · ')}
          {!t.done_at && t.due_date && t.due_date < today && <span className="ml-1.5 text-red-700 font-semibold">마감 지남</span>}
          {/* 하루 전 경고 (2026-12-08 사용자 요청): 내일 · 오늘 마감인데 완료 안 됨 */}
          {!t.done_at && t.due_date && t.due_date >= today && t.due_date <= addDays(today, 1) && <span className="ml-1.5 text-amber-800 font-semibold">{t.due_date === today ? '오늘 마감' : '내일 마감'}</span>}
        </div>
      </div>
      {d.perms.write && phases.length > 0 && (
        <Select kind="pick" fieldSize="sm" className="w-36" value={t.phase_key && keys.has(t.phase_key) ? t.phase_key : ''} onChange={e => act({ action: 'todo_phase', todo_id: t.id, phase_key: e.target.value || null })} aria-label="단계">
          <option value="">단계 없음</option>
          {phases.map(ph => <option key={ph.key} value={ph.key}>{ph.name}</option>)}
        </Select>
      )}
      {d.perms.write && <button type="button" className="text-xs text-slate-500 hover:text-red-700" onClick={() => act({ action: 'todo_delete', todo_id: t.id })}>지우기</button>}
    </div>
  )
  return (
    <Card>
      {d.perms.write && (
        <div className="flex flex-wrap items-center gap-1.5 mb-3">
          <Input className="flex-1 min-w-[14rem]" value={title} onChange={e => setTitle(e.target.value)} onKeyDown={e => { if (e.key === 'Enter') add() }} placeholder="할 일 (예: 케이터링 계약)" />
          {phases.length > 0 && (
            <Select kind="pick" className="w-40" value={phase} onChange={e => setPhase(e.target.value)} aria-label="단계">
              <option value="">단계 없음</option>
              {phases.map(ph => <option key={ph.key} value={ph.key}>단계: {ph.name}</option>)}
            </Select>
          )}
          <Select kind="pick" className="w-36" value={assignee} onChange={e => setAssignee(e.target.value)}>
            <option value="">담당 없음</option>
            {people.map(([pid, nm]) => <option key={pid} value={pid}>{nm}</option>)}
          </Select>
          <Input type="date" className="w-40" value={due} onChange={e => setDue(e.target.value)} />
          <Button variant="primary" disabled={!title.trim()} onClick={add}>추가</Button>
          {d.phases_ready && <Button onClick={() => setEditPhases(true)}>단계 편집</Button>}
        </div>
      )}
      {focus && (
        <div className="mb-2 flex items-center gap-2 text-sm text-slate-700">
          단계 <b className="text-slate-900">{phases.find(x => x.key === focus)?.name}</b>만 보는 중
          <Button size="sm" onClick={() => setFocus(null)}>전체 단계 보기</Button>
        </div>
      )}
      {shownGroups.map(g => (
        <div key={g.key ?? 'none'} className={g.label ? 'mb-2' : ''}>
          {g.label && (
            <div className="flex items-center gap-2 px-2 py-1.5 rounded bg-slate-100 text-xs font-bold text-slate-700">
              {g.label}{g.stat ? ` — ${g.stat.done} / ${g.stat.total}` : ` — ${g.rows.length}`}
              {g.stat?.current && <Badge tone="blue">지금</Badge>}
              {g.stat?.finished && g.stat.total > 0 && <Badge tone="green">끝남</Badge>}
              {g.stat && (g.stat.start || g.stat.end) && <span className="font-normal">{g.stat.start ?? ''} ~ {g.stat.end ?? ''}</span>}
            </div>
          )}
          {g.rows.map(todoRow)}
          {g.label && !g.rows.length && <div className="py-2 text-xs text-slate-600 border-t border-slate-200">할 일이 없습니다.</div>}
        </div>
      ))}
      {!d.todos.length && !phases.length && <div className={tbl.empty}>할 일이 없습니다.</div>}
      {!d.phases_ready && <p className="mt-2 text-xs text-slate-600">할 일을 단계(준비 → 진행 → 정산 …)로 묶으려면 1603 마이그레이션이 필요합니다.</p>}
      {d.phases_ready && !phases.length && d.perms.write && <p className="mt-2 text-xs text-slate-600">“단계 편집”으로 단계(예: 준비 → 배포 · 아웃콜 → 주문기간 운영 → 수금 · 정산)를 만들면 할 일을 단계별로 묶고 상세 맨 위에 단계 막대가 보입니다.</p>}
      {editPhases && <PhasesModal phases={phases} onClose={() => setEditPhases(false)} onSave={list => act({ action: 'phases_save', phases: list }, () => setEditPhases(false))} />}
    </Card>
  )
}

function PhasesModal({ phases, onClose, onSave }: { phases: PhaseStat[]; onClose: () => void; onSave: (p: { key: string; name: string; start: string | null; end: string | null }[]) => void }) {
  const [rows, setRows] = useState(phases.map(p => ({ key: p.key, name: p.name, start: p.start ?? '', end: p.end ?? '', total: p.total })))
  const upd = (i: number, patch: Partial<typeof rows[number]>) => setRows(rs => rs.map((r, j) => (j === i ? { ...r, ...patch } : r)))
  const move = (i: number, dd: -1 | 1) => setRows(rs => { const n = [...rs]; const t = n[i + dd]; if (!t) return rs; n[i + dd] = n[i]; n[i] = t; return n })
  const valid = cleanPhases(rows.map(r => ({ ...r, start: r.start || null, end: r.end || null })))
  return (
    <Modal size="lg" title="단계 편집" onClose={onClose}
      desc="단계는 순서대로 진행됩니다. 기간은 선택 — 적어 두면 단계 막대에 보입니다. 단계를 빼면 그 단계의 할 일은 '단계 없음'으로 옮겨집니다(지우지 않음)."
      footer={<><Button onClick={onClose}>취소</Button><Button variant="primary" onClick={() => onSave(valid.map(v => ({ key: v.key, name: v.name, start: v.start ?? null, end: v.end ?? null })))}>저장</Button></>}>
      <table className={tbl.table}>
        <thead><tr><th className={tbl.th}>단계 이름</th><th className={tbl.th}>시작</th><th className={tbl.th}>끝</th><th className={tbl.th}></th></tr></thead>
        <tbody>
          {rows.map((r, i) => (
            <tr key={r.key} className={tbl.tr}>
              <td className={tbl.td}><Input fieldSize="sm" value={r.name} onChange={e => upd(i, { name: e.target.value })} placeholder="예: 준비" /></td>
              <td className={tbl.td}><Input fieldSize="sm" type="date" className="w-36" value={r.start} onChange={e => upd(i, { start: e.target.value })} /></td>
              <td className={tbl.td}><Input fieldSize="sm" type="date" className="w-36" value={r.end} onChange={e => upd(i, { end: e.target.value })} /></td>
              <td className={`${tbl.td} whitespace-nowrap`}>
                <Button size="sm" onClick={() => move(i, -1)}>위</Button>
                <Button size="sm" className="ml-1" onClick={() => move(i, 1)}>아래</Button>
                <Button size="sm" variant="danger" className="ml-1" onClick={() => setRows(rs => rs.filter((_, j) => j !== i))}>빼기{r.total ? ` (할 일 ${r.total})` : ''}</Button>
              </td>
            </tr>
          ))}
          {!rows.length && <tr><td colSpan={4} className="px-3 py-4 text-center text-sm text-slate-600">단계가 없습니다.</td></tr>}
        </tbody>
      </table>
      <Button className="mt-2" onClick={() => setRows(rs => [...rs, { key: newPhaseKey(), name: '', start: '', end: '', total: 0 }])}>+ 단계 추가</Button>
    </Modal>
  )
}

// ───────── 이전 회차 ─────────
function RoundsTab({ d }: { d: Detail }) {
  if (d.rounds.length <= 1) {
    return <Card><p className="text-sm text-slate-700">
      {d.project.repeat_kind === 'none' ? '반복 프로젝트가 아닙니다. ' : '아직 다른 회차가 없습니다. '}
      다음에 같은 행사를 할 때 목록의 “이전 회차에서 이어 만들기”로 이 프로젝트를 고르면, 여기서 회차별 비용 · 업체를 나란히 볼 수 있습니다.
    </p></Card>
  }
  const rows: { label: string; cell: (r: Detail['rounds'][number]) => React.ReactNode }[] = [
    { label: '기간', cell: r => periodText(r) },
    { label: '매출', cell: r => (r.sales ? won(r.sales) : '-') },
    { label: '매입 · 비용', cell: r => won(r.cost) },
    { label: '손익', cell: r => `${r.profit > 0 ? '+' : ''}${won(r.profit)}` },
    { label: '주요 업체', cell: r => r.vendors.join(' · ') || '-' },
  ]
  return (
    <TableCard>
      <table className={tbl.table}>
        <thead><tr>
          <th className={tbl.th}>항목</th>
          {d.rounds.map(r => <th key={r.id} className={tbl.thNum}>{r.round}회차{r.current ? ' (이번)' : ''}<span className="block font-normal">{r.name}</span></th>)}
        </tr></thead>
        <tbody>
          {rows.map(row => (
            <tr key={row.label} className={tbl.tr}>
              <td className={`${tbl.td} font-semibold`}>{row.label}</td>
              {d.rounds.map(r => <td key={r.id} className={`${tbl.tdNum} ${r.current ? 'bg-slate-50' : ''}`}>{row.cell(r)}</td>)}
            </tr>
          ))}
          <tr>
            <td className={tbl.td}></td>
            {d.rounds.map(r => <td key={r.id} className={tbl.tdNum}>{!r.current && <Link href={`/me/projects/${r.id}`} className={btnCls('secondary', 'sm')}>{r.round}회차 열기</Link>}</td>)}
          </tr>
        </tbody>
      </table>
    </TableCard>
  )
}
