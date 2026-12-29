import { NextRequest, NextResponse } from 'next/server'
import { createAdminClient } from '@/lib/supabase-server'
import { fetchAllRows } from '@/lib/fetch-all-rows'
import { getCurrentUser } from '@/lib/user-role'
import {
  PROJECT_COLS, PROJECT_KINDS, PROJECT_KIND_LABEL, REPEAT_KINDS, SOURCE_LABEL, SOURCE_TYPES, canLinkProject, canManageProject, canWriteProject,
  addDays, elapsedRatio, kstToday, linkableTypes, progressVerdict, projectStatus, won, type ProjectKind, type ProjectRow, type RepeatKind, type SourceType,
} from '@/lib/projects'
import { loadEvents, viewerOf as scheduleViewerOf } from '@/lib/schedule-events-server'
import { HINT_1600, HINT_1603, HINT_1604, inChunks, isMissing1600, loadMoney, loadProjectExtras, loadProjectSeasons, loadTodoPhases, systemPost, vendorsFromLines, viewerOf, type RelatedVendor } from '@/lib/projects-server'
import { OPTIONAL_TABS, cleanPhases, phaseStats, templateOf } from '@/lib/project-templates'
import { SEASON_ALWAYS, normalizeSeason } from '@/lib/order-season'

export const dynamic = 'force-dynamic'

// 프로젝트 상세 (1600 — docs/project-track.md)
// GET   — 정보 · 참여 인원 · 진행 기록 · 할 일 · 돈(연결 원본) · 관련 업체 · 회차 · 내 권한. 참여자가 열면 읽음 기록.
// POST  action:
//   update · close · reopen · delete · members      — 담당자 · 만든 사람 · 마스터
//   post · todo_add · todo_toggle · todo_delete · vendor_note — 참여자 · 마스터 (delete_post 는 쓴 사람 · 마스터)
//   link · unlink                                   — 참여자 · 회계 · 재무 수정 권한 · 마스터

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/
const UUID_RE = /^[0-9a-f-]{36}$/i
const uuidOrNull = (x: unknown) => (typeof x === 'string' && UUID_RE.test(x) ? x : null)
type Admin = ReturnType<typeof createAdminClient>

async function loadProject(admin: Admin, id: string) {
  const { data, error } = await admin.from('projects').select(PROJECT_COLS).eq('id', id).is('deleted_at', null).maybeSingle()
  return { p: (data as ProjectRow | null) ?? null, error: error?.message ?? null }
}
async function memberIdsOf(admin: Admin, id: string) {
  const { data } = await admin.from('project_members').select('employee_id').eq('project_id', id)
  return (data ?? []).map(m => m.employee_id as string)
}

export async function GET(_req: NextRequest, { params }: { params: { id: string } }) {
  const me = await getCurrentUser()
  if (!me) return NextResponse.json({ error: '로그인이 필요합니다.' }, { status: 401 })
  if (!UUID_RE.test(params.id)) return NextResponse.json({ error: '잘못된 주소입니다.' }, { status: 400 })
  const admin = createAdminClient()
  const v = viewerOf(me)
  const { p, error } = await loadProject(admin, params.id)
  if (error) return NextResponse.json(isMissing1600(error) ? { ready: false, hint: HINT_1600 } : { error }, { status: isMissing1600(error) ? 200 : 500 })
  if (!p) return NextResponse.json({ error: '프로젝트를 찾지 못했습니다(삭제됐을 수 있습니다).' }, { status: 404 })

  // 같은 반복 묶음의 회차들
  const seriesRows: ProjectRow[] = p.series_id
    ? (((await admin.from('projects').select(PROJECT_COLS).eq('series_id', p.series_id).is('deleted_at', null).order('round')).data ?? []) as ProjectRow[])
    : [p]
  const roundIds = seriesRows.map(r => r.id)

  const [members, postsRes, todosRes, money, notes] = await Promise.all([
    memberIdsOf(admin, p.id),
    admin.from('project_posts').select('id, kind, body, author_id, created_at').eq('project_id', p.id).is('deleted_at', null).order('created_at', { ascending: false }).limit(300),
    admin.from('project_todos').select('id, title, assignee_id, due_date, sort, done_at, done_by, created_at').eq('project_id', p.id).is('deleted_at', null).order('sort').order('created_at'),
    loadMoney(admin, roundIds),
    inChunks(roundIds, async part => ((await admin.from('project_vendor_notes').select('project_id, vendor_key, vendor_name, role, note, author_id, updated_at').in('project_id', part)).data ?? []) as
      { project_id: string; vendor_key: string; vendor_name: string; role: string | null; note: string | null; author_id: string | null; updated_at: string }[]),
  ])
  const posts = (postsRes.data ?? []) as { id: string; kind: string; body: string; author_id: string | null; created_at: string }[]
  const todos0 = (todosRes.data ?? []) as { id: string; title: string; assignee_id: string | null; due_date: string | null; sort: number; done_at: string | null; done_by: string | null; created_at: string }[]
  // 단계 · 유형 · 숨긴 탭(1603) — 미적용이면 phases_ready = false
  const [extrasMap, todoPhase, seasonMap] = await Promise.all([loadProjectExtras(admin, [p.id]), loadTodoPhases(admin, [p.id]), loadProjectSeasons(admin, [p.id])])
  const extras = extrasMap?.get(p.id) ?? { template: null, phases: [], hidden_tabs: [] }
  const todos = todos0.map(t => ({ ...t, phase_key: todoPhase.get(t.id) ?? null }))

  const empIds = Array.from(new Set([
    p.owner_id, p.created_by, p.closed_by, ...members, ...posts.map(x => x.author_id), ...todos.map(t => t.assignee_id), ...todos.map(t => t.done_by), ...notes.map(n => n.author_id),
  ].filter((x): x is string => !!x)))
  const [emps, cust, acc] = await Promise.all([
    inChunks(empIds, async part => ((await admin.from('employees').select('id, name, position').in('id', part)).data ?? []) as { id: string; name: string; position: string | null }[]),
    p.customer_vendor_id ? admin.from('vendors').select('id, name').eq('id', p.customer_vendor_id).maybeSingle() : Promise.resolve({ data: null }),
    p.expense_account_id ? admin.from('accounts').select('id, code, name').eq('id', p.expense_account_id).maybeSingle() : Promise.resolve({ data: null }),
  ])
  const empName = new Map(emps.map(e => [e.id, e.name]))
  const nm = (id: string | null) => (id ? empName.get(id) ?? '(퇴사 · 삭제)' : null)

  const mine = money.get(p.id)!
  const today = kstToday()
  const status = projectStatus(p, mine.summary, today)

  // 관련 업체 — 이번 회차 + 다른 회차(참고). 평은 이번 회차 것이 있으면 그것, 없으면 가장 최근 회차 것.
  const roundOf = new Map(seriesRows.map(r => [r.id, r.round]))
  const perRound = new Map(seriesRows.map(r => [r.id, vendorsFromLines(money.get(r.id)?.lines ?? [])]))
  const keys = new Set<string>()
  for (const m of Array.from(perRound.values())) for (const k of Array.from(m.keys())) keys.add(k)
  for (const n of notes) keys.add(n.vendor_key)
  const cur = perRound.get(p.id) ?? new Map()
  const vendorIds = Array.from(keys).filter(k => k.startsWith('v:')).map(k => k.slice(2))
  const vinfo = await inChunks(vendorIds, async part => ((await admin.from('vendors').select('id, name, contact_name, contact_phone').in('id', part)).data ?? []) as { id: string; name: string; contact_name: string | null; contact_phone: string | null }[])
  const vById = new Map(vinfo.map(x => [x.id, x]))
  const vendors: RelatedVendor[] = Array.from(keys).map(key => {
    const here = cur.get(key)
    const others = seriesRows.filter(r => r.id !== p.id && (perRound.get(r.id)?.has(key) || notes.some(n => n.project_id === r.id && n.vendor_key === key))).map(r => r.round)
    const myNote = notes.find(n => n.project_id === p.id && n.vendor_key === key)
    const oldNote = notes.filter(n => n.project_id !== p.id && n.vendor_key === key).sort((a, b) => (roundOf.get(b.project_id) ?? 0) - (roundOf.get(a.project_id) ?? 0))[0]
    const note = myNote ?? oldNote
    let name = here?.name ?? note?.vendor_name ?? ''
    if (!name) for (const m of Array.from(perRound.values())) { const g = m.get(key); if (g?.name) { name = g.name; break } }
    const vid = key.startsWith('v:') ? key.slice(2) : null
    const vi = vid ? vById.get(vid) : undefined
    return {
      vendor_key: key, vendor_id: vid, name: vi?.name ?? name,
      amount: here?.amount ?? 0, payable: here?.payable ?? 0,
      phone: vi ? [vi.contact_phone, vi.contact_name ? `${vi.contact_name} 님` : null].filter(Boolean).join(' · ') || null : null,
      role: note?.role ?? null,
      note: note?.note ? (myNote ? note.note : `${note.note} (${roundOf.get(note.project_id)}회차)`) : null,
      note_by: note?.author_id ? nm(note.author_id) : null, note_at: note?.updated_at ?? null,
      other_rounds: others,
    }
  }).filter(x => x.name).sort((a, b) => (b.amount - a.amount) || a.name.localeCompare(b.name, 'ko'))

  const rounds = seriesRows.map(r => {
    const s = money.get(r.id)!.summary
    const vs = Array.from((perRound.get(r.id) ?? new Map()).values()).sort((a, b) => b.amount - a.amount).slice(0, 4).map(x => x.name)
    return { id: r.id, name: r.name, round: r.round, start_date: r.start_date, end_date: r.end_date, sales: s.sales, cost: s.cost, profit: s.profit, vendors: vs, current: r.id === p.id }
  })

  // 진행 현황(상세 맨 위, 2026-12-08 사용자 요청 "일정 · 진행률 같은 내용이 가장 먼저") — 목록 진행 현황 탭과 같은 판정(progressVerdict)
  const openTodos = todos.filter(t => !t.done_at)
  const todoStat = {
    total: todos.length, done: todos.length - openTodos.length,
    overdue: openTodos.filter(t => t.due_date && t.due_date < today).length,
    soon: openTodos.filter(t => t.due_date && t.due_date >= today && t.due_date <= addDays(today, 1)).length,
  }
  // 다음 일정 — 이 프로젝트 일정(1601) 중 오늘 이후 가장 가까운 것(공개 범위는 일정 규칙). 1601 미적용이면 없음.
  const evIdsRes = await admin.from('schedule_events').select('id').eq('project_id', p.id).is('cancelled_at', null).gte('end_date', today).limit(300)
  const evIds = evIdsRes.error ? [] : (evIdsRes.data ?? []).map(r => r.id as string)
  const upcomingEvents = evIds.length ? (await loadEvents(admin, scheduleViewerOf(me), { from: today, to: '9999-12-31', ids: evIds })).events : []
  const ne = upcomingEvents[0] ?? null
  const progress = {
    today, todo: todoStat, elapsed: elapsedRatio(p, today), verdict: progressVerdict(p, todoStat, today),
    upcoming: upcomingEvents.length,
    next_event: ne ? { id: ne.id, title: ne.title, start_date: ne.start_date, end_date: ne.end_date, all_day: ne.all_day, start_time: ne.start_time, end_time: ne.end_time, location: ne.location } : null,
  }

  // 명단 진행(1602) — 명단별 완료 기준 칸이 체크된 줄 수. 1602 미적용이면 빈 목록.
  const listsRes = await admin.from('project_lists').select('id, name, done_key').eq('project_id', p.id).is('deleted_at', null).order('sort').order('created_at')
  const listRows = listsRes.error ? [] : (listsRes.data ?? []) as { id: string; name: string; done_key: string | null }[]
  const listVals = listRows.length
    ? await fetchAllRows<{ list_id: string; vals: Record<string, unknown> }>((f, t) => admin.from('project_list_rows').select('list_id, vals').in('list_id', listRows.map(l => l.id)).is('deleted_at', null).range(f, t))
    : { data: [] }
  const lv = 'error' in listVals ? [] : listVals.data
  const lists = listRows.map(l => {
    const rs = lv.filter(r => r.list_id === l.id)
    return { id: l.id, name: l.name, has_done: !!l.done_key, total: rs.length, done: l.done_key ? rs.filter(r => r.vals?.[l.done_key!] === true).length : 0 }
  })

  const isPart = canWriteProject(v, p, members)
  if (isPart && me.employeeId) {
    await admin.from('project_reads').upsert({ project_id: p.id, employee_id: me.employeeId, seen_at: new Date().toISOString() }, { onConflict: 'project_id,employee_id' })
  }

  return NextResponse.json({
    ready: true,
    project: {
      ...p,
      owner_name: nm(p.owner_id), created_by_name: nm(p.created_by), closed_by_name: nm(p.closed_by),
      customer_name: (cust.data as { name?: string } | null)?.name ?? null,
      expense_account: acc.data ? `${(acc.data as { name: string }).name}` : null,
      status,
    },
    members: members.map(id => ({ id, name: nm(id) })),
    posts: posts.map(x => ({ ...x, author_name: nm(x.author_id) })),
    todos: todos.map(t => ({ ...t, assignee_name: nm(t.assignee_id), done_by_name: nm(t.done_by) })),
    summary: mine.summary, lines: mine.lines, vendors, rounds, progress, lists,
    phases: phaseStats(extras.phases, todos, today), template: extras.template, hidden_tabs: extras.hidden_tabs, phases_ready: !!extrasMap,
    order_seasons: seasonMap ? seasonMap.get(p.id) ?? [] : null,
    perms: { manage: canManageProject(v, p), write: isPart, link: canLinkProject(v, p, members), linkTypes: canLinkProject(v, p, members) ? linkableTypes(v) : [] },
  })
}

export async function POST(req: NextRequest, { params }: { params: { id: string } }) {
  const me = await getCurrentUser()
  if (!me) return NextResponse.json({ error: '로그인이 필요합니다.' }, { status: 401 })
  if (!UUID_RE.test(params.id)) return NextResponse.json({ error: '잘못된 주소입니다.' }, { status: 400 })
  const admin = createAdminClient()
  const v = viewerOf(me)
  const { p, error } = await loadProject(admin, params.id)
  if (error) return NextResponse.json({ error: isMissing1600(error) ? HINT_1600 : error }, { status: 500 })
  if (!p) return NextResponse.json({ error: '프로젝트를 찾지 못했습니다.' }, { status: 404 })
  const members = await memberIdsOf(admin, p.id)
  const b = await req.json().catch(() => ({})) as Record<string, unknown>
  const action = String(b.action ?? '')
  const who = me.employeeName ?? ''
  const deny = (what: string) => NextResponse.json({ error: `${what}은(는) ${what === '원본 연결' ? '참여자 · 회계 · 재무 수정 권한자' : what === '진행 기록 · 할 일' ? '이 프로젝트 참여자(담당 · 참여 인원)' : '담당자 · 만든 사람'}만 할 수 있습니다. 담당자에게 참여 인원 추가를 요청해 주세요.` }, { status: 403 })
  const touch = () => admin.from('projects').update({ updated_at: new Date().toISOString(), updated_by: me.employeeId }).eq('id', p.id)

  // ── 정보 · 마감 · 삭제 · 참여 인원 (관리) ──
  if (['update', 'close', 'reopen', 'delete', 'members', 'tabs_save', 'seasons_save', 'template_save', 'kind_save'].includes(action)) {
    if (!canManageProject(v, p)) return deny('프로젝트 정보 수정 · 마감 · 삭제')
    // 유형(기록용, 1603) — 단계 · 할 일을 다시 깔지 않는다
    if (action === 'template_save') {
      const t = b.template ? templateOf(String(b.template)) : null
      if (b.template && !t) return NextResponse.json({ error: '유형이 올바르지 않습니다.' }, { status: 400 })
      const { error: e } = await admin.from('projects').update({ template: t?.id ?? null }).eq('id', p.id)
      if (e) return NextResponse.json({ error: /template/.test(e.message) ? HINT_1603 : e.message }, { status: 500 })
      await systemPost(admin, p.id, me.employeeId, `${who} 님이 유형을 ${t ? `"${t.name}"(으)로` : '비우도록'} 바꿨습니다.`)
      return NextResponse.json({ ok: true })
    }
    // 유형과 성격이 어긋날 때 알림의 [바꾸기] — 성격만 바꾼다(매출이 아니면 고객사 · 주문시기 연결을 비움)
    if (action === 'kind_save') {
      const kind = String(b.kind ?? '') as ProjectKind
      if (!PROJECT_KINDS.includes(kind)) return NextResponse.json({ error: '성격이 올바르지 않습니다.' }, { status: 400 })
      const { error: e } = await admin.from('projects').update({
        kind, ...(kind !== 'client' ? { customer_vendor_id: null } : {}), updated_at: new Date().toISOString(), updated_by: me.employeeId,
      }).eq('id', p.id)
      if (e) return NextResponse.json({ error: e.message }, { status: 500 })
      if (kind !== 'client') await admin.from('projects').update({ order_seasons: [] }).eq('id', p.id)   // 1604 미적용이면 무시
      await systemPost(admin, p.id, me.employeeId, `${who} 님이 성격을 "${PROJECT_KIND_LABEL[p.kind as ProjectKind] ?? p.kind}"에서 "${PROJECT_KIND_LABEL[kind]}"(으)로 바꿨습니다.`)
      return NextResponse.json({ ok: true })
    }
    // 연결할 주문시기(1604) — '상시' 제외, 같은 주문시기는 프로젝트 한 곳에만(두 프로젝트에 같은 돈이 잡히지 않게)
    if (action === 'seasons_save') {
      const want = Array.from(new Set((Array.isArray(b.order_seasons) ? b.order_seasons : []).map(x => normalizeSeason(String(x))).filter(x => x && x !== SEASON_ALWAYS))).slice(0, 10)
      if (want.length) {
        const { data: others, error: oe } = await admin.from('projects').select('id, name, order_seasons').overlaps('order_seasons', want).is('deleted_at', null).neq('id', p.id)
        if (oe) return NextResponse.json({ error: /order_seasons/.test(oe.message) ? HINT_1604 : oe.message }, { status: 500 })
        const clash = (others ?? []) as { id: string; name: string; order_seasons: string[] }[]
        if (clash.length) {
          const c = clash[0]
          return NextResponse.json({ error: `주문시기 ${c.order_seasons.filter(x => want.includes(x)).join(' · ')}은(는) 이미 "${c.name}" 프로젝트에 연결되어 있습니다. 같은 주문시기는 한 프로젝트에만 연결할 수 있습니다.` }, { status: 409 })
        }
      }
      const before = (await loadProjectSeasons(admin, [p.id]))?.get(p.id) ?? []
      const { error: e } = await admin.from('projects').update({ order_seasons: want }).eq('id', p.id)
      if (e) return NextResponse.json({ error: /order_seasons/.test(e.message) ? HINT_1604 : e.message }, { status: 500 })
      if (before.slice().sort().join() !== want.slice().sort().join()) {
        await systemPost(admin, p.id, me.employeeId, want.length
          ? `${who} 님이 연결할 주문시기를 ${want.join(' · ')}(으)로 정했습니다. 품목 주문시기가 이 값인 주문이 금액 · 수금 현황에 들어갑니다.`
          : `${who} 님이 연결할 주문시기를 비웠습니다.`)
      }
      return NextResponse.json({ ok: true })
    }
    if (action === 'tabs_save') {
      const hidden = (Array.isArray(b.hidden_tabs) ? b.hidden_tabs : []).map(String).filter(t => (OPTIONAL_TABS as string[]).includes(t))
      const { error: e } = await admin.from('projects').update({ hidden_tabs: hidden }).eq('id', p.id)
      if (e) return NextResponse.json({ error: /hidden_tabs/.test(e.message) ? HINT_1603 : e.message }, { status: 500 })
      return NextResponse.json({ ok: true })
    }
    if (action === 'update') {
      const name = String(b.name ?? '').trim()
      const kind = String(b.kind ?? '') as ProjectKind
      const start = String(b.start_date ?? '')
      const end = b.end_date ? String(b.end_date) : null
      const repeat = String(b.repeat_kind ?? 'none') as RepeatKind
      if (!name) return NextResponse.json({ error: '프로젝트명을 적어 주세요.' }, { status: 400 })
      if (!PROJECT_KINDS.includes(kind)) return NextResponse.json({ error: '성격을 골라 주세요.' }, { status: 400 })
      if (!DATE_RE.test(start) || (end && (!DATE_RE.test(end) || end < start))) return NextResponse.json({ error: '기간을 확인해 주세요.' }, { status: 400 })
      if (!REPEAT_KINDS.includes(repeat)) return NextResponse.json({ error: '반복 구분이 올바르지 않습니다.' }, { status: 400 })
      const upd = {
        name, kind, start_date: start, end_date: end, repeat_kind: repeat,
        customer_vendor_id: kind === 'client' ? uuidOrNull(b.customer_vendor_id) : null,
        customer_label: String(b.customer_label ?? '').trim() || null,
        expense_account_id: uuidOrNull(b.expense_account_id),
        owner_id: uuidOrNull(b.owner_id) ?? p.owner_id,
        memo: String(b.memo ?? '').trim() || null,
        series_id: p.series_id ?? (repeat !== 'none' ? p.id : null),
        updated_at: new Date().toISOString(), updated_by: me.employeeId,
      }
      const { error: e } = await admin.from('projects').update(upd).eq('id', p.id)
      if (e) return NextResponse.json({ error: e.message }, { status: 500 })
      if (Array.isArray(b.member_ids)) {
        const want = new Set(b.member_ids.map(uuidOrNull).filter((x): x is string => !!x)); want.delete(upd.owner_id ?? '')
        const del = members.filter(m => !want.has(m)), add = Array.from(want).filter(m => !members.includes(m))
        if (del.length) await admin.from('project_members').delete().eq('project_id', p.id).in('employee_id', del)
        if (add.length) await admin.from('project_members').insert(add.map(e2 => ({ project_id: p.id, employee_id: e2 })))
      }
      await systemPost(admin, p.id, me.employeeId, `${who} 님이 프로젝트 정보를 수정했습니다.`)
      return NextResponse.json({ ok: true })
    }
    if (action === 'close' || action === 'reopen') {
      const close = action === 'close'
      await admin.from('projects').update({ closed_at: close ? new Date().toISOString() : null, closed_by: close ? me.employeeId : null, updated_at: new Date().toISOString(), updated_by: me.employeeId }).eq('id', p.id)
      await systemPost(admin, p.id, me.employeeId, close ? `${who} 님이 프로젝트를 마감했습니다.` : `${who} 님이 마감을 풀었습니다.`)
      return NextResponse.json({ ok: true })
    }
    if (action === 'delete') {
      const { count } = await admin.from('project_links').select('id', { count: 'exact', head: true }).eq('project_id', p.id)
      if ((count ?? 0) > 0) return NextResponse.json({ error: `연결된 원본 ${count}건이 있어 삭제할 수 없습니다. 돈 탭에서 연결을 먼저 풀어 주세요.` }, { status: 400 })
      await admin.from('projects').update({ deleted_at: new Date().toISOString(), deleted_by: me.employeeId }).eq('id', p.id)
      return NextResponse.json({ ok: true })
    }
  }

  // ── 진행 기록 · 할 일 · 업체 평 (참여자) ──
  if (['post', 'todo_add', 'todo_toggle', 'todo_delete', 'todo_phase', 'phases_save', 'vendor_note', 'delete_post'].includes(action)) {
    if (action === 'delete_post') {
      const id = uuidOrNull(b.post_id)
      const { data: post } = id ? await admin.from('project_posts').select('id, author_id, kind').eq('id', id).eq('project_id', p.id).maybeSingle() : { data: null }
      if (!post || post.kind !== 'note') return NextResponse.json({ error: '기록을 찾지 못했습니다.' }, { status: 404 })
      if (!v.isMaster && post.author_id !== me.employeeId) return NextResponse.json({ error: '기록은 쓴 사람만 지울 수 있습니다.' }, { status: 403 })
      await admin.from('project_posts').update({ deleted_at: new Date().toISOString() }).eq('id', id!)
      return NextResponse.json({ ok: true })
    }
    if (!canWriteProject(v, p, members)) return deny('진행 기록 · 할 일')
    if (action === 'post') {
      const body = String(b.body ?? '').trim()
      if (!body) return NextResponse.json({ error: '내용을 적어 주세요.' }, { status: 400 })
      if (body.length > 4000) return NextResponse.json({ error: '4,000자 이하로 적어 주세요.' }, { status: 400 })
      const { error: e } = await admin.from('project_posts').insert({ project_id: p.id, kind: 'note', body, author_id: me.employeeId })
      if (e) return NextResponse.json({ error: e.message }, { status: 500 })
      await touch()
      return NextResponse.json({ ok: true })
    }
    if (action === 'todo_add') {
      const title = String(b.title ?? '').trim()
      if (!title) return NextResponse.json({ error: '할 일을 적어 주세요.' }, { status: 400 })
      const due = b.due_date && DATE_RE.test(String(b.due_date)) ? String(b.due_date) : null
      const { data: last } = await admin.from('project_todos').select('sort').eq('project_id', p.id).order('sort', { ascending: false }).limit(1)
      const row = { project_id: p.id, title, assignee_id: uuidOrNull(b.assignee_id), due_date: due, sort: Number(last?.[0]?.sort ?? -1) + 1, created_by: me.employeeId }
      const phaseKey = typeof b.phase_key === 'string' && b.phase_key ? b.phase_key.slice(0, 30) : null
      let { error: e } = phaseKey ? await admin.from('project_todos').insert({ ...row, phase_key: phaseKey }) : await admin.from('project_todos').insert(row)
      if (e && phaseKey) ({ error: e } = await admin.from('project_todos').insert(row))   // 1603 미적용
      if (e) return NextResponse.json({ error: e.message }, { status: 500 })
      await touch()
      return NextResponse.json({ ok: true })
    }
    if (action === 'todo_toggle' || action === 'todo_delete') {
      const id = uuidOrNull(b.todo_id)
      const { data: t } = id ? await admin.from('project_todos').select('id, title, done_at').eq('id', id).eq('project_id', p.id).is('deleted_at', null).maybeSingle() : { data: null }
      if (!t) return NextResponse.json({ error: '할 일을 찾지 못했습니다.' }, { status: 404 })
      if (action === 'todo_delete') await admin.from('project_todos').update({ deleted_at: new Date().toISOString() }).eq('id', id!)
      else {
        const done = !t.done_at
        await admin.from('project_todos').update({ done_at: done ? new Date().toISOString() : null, done_by: done ? me.employeeId : null }).eq('id', id!)
        if (done) await systemPost(admin, p.id, me.employeeId, `${who} 님이 할 일 "${t.title}"을(를) 끝냈습니다.`)
      }
      await touch()
      return NextResponse.json({ ok: true })
    }
    // 할 일 단계 바꾸기 · 단계 편집(1603)
    if (action === 'todo_phase') {
      const id = uuidOrNull(b.todo_id)
      const key = typeof b.phase_key === 'string' && b.phase_key ? b.phase_key.slice(0, 30) : null
      if (!id) return NextResponse.json({ error: '할 일을 찾지 못했습니다.' }, { status: 404 })
      const { error: e } = await admin.from('project_todos').update({ phase_key: key }).eq('id', id).eq('project_id', p.id)
      if (e) return NextResponse.json({ error: /phase_key/.test(e.message) ? HINT_1603 : e.message }, { status: 500 })
      return NextResponse.json({ ok: true })
    }
    if (action === 'phases_save') {
      const phases = cleanPhases(b.phases)
      const { error: e } = await admin.from('projects').update({ phases, updated_at: new Date().toISOString(), updated_by: me.employeeId }).eq('id', p.id)
      if (e) return NextResponse.json({ error: /phases/.test(e.message) ? HINT_1603 : e.message }, { status: 500 })
      // 없어진 단계에 있던 할 일은 '단계 없음'으로(지우지 않음)
      const keys = phases.map(x => x.key)
      const tp = await loadTodoPhases(admin, [p.id])
      const orphan = Array.from(tp.entries()).filter(([, k]) => k && !keys.includes(k)).map(([tid]) => tid)
      if (orphan.length) await admin.from('project_todos').update({ phase_key: null }).in('id', orphan)
      await systemPost(admin, p.id, me.employeeId, `${who} 님이 단계를 고쳤습니다: ${phases.map(x => x.name).join(' → ') || '(없음)'}`)
      return NextResponse.json({ ok: true })
    }
    if (action === 'vendor_note') {
      const key = String(b.vendor_key ?? '').trim(), name = String(b.vendor_name ?? '').trim()
      if (!key || !name) return NextResponse.json({ error: '업체를 찾지 못했습니다.' }, { status: 400 })
      const role = String(b.role ?? '').trim() || null, note = String(b.note ?? '').trim() || null
      const { error: e } = await admin.from('project_vendor_notes').upsert(
        { project_id: p.id, vendor_key: key, vendor_name: name, role, note, author_id: me.employeeId, updated_at: new Date().toISOString() },
        { onConflict: 'project_id,vendor_key' })
      if (e) return NextResponse.json({ error: e.message }, { status: 500 })
      return NextResponse.json({ ok: true })
    }
  }

  // ── 원본 연결 · 해제 ──
  if (action === 'link' || action === 'unlink') {
    if (!canLinkProject(v, p, members)) return deny('원본 연결')
    if (action === 'unlink') {
      const id = uuidOrNull(b.link_id)
      const { data: l } = id ? await admin.from('project_links').select('id, source_type').eq('id', id).eq('project_id', p.id).maybeSingle() : { data: null }
      if (!l) return NextResponse.json({ error: '연결을 찾지 못했습니다.' }, { status: 404 })
      await admin.from('project_links').delete().eq('id', id!)
      await systemPost(admin, p.id, me.employeeId, `${who} 님이 ${SOURCE_LABEL[l.source_type as SourceType] ?? ''} 1건의 연결을 풀었습니다.${b.label ? ` (${String(b.label).slice(0, 80)})` : ''}`)
      await touch()
      return NextResponse.json({ ok: true })
    }
    const type = String(b.source_type ?? '') as SourceType
    if (!SOURCE_TYPES.includes(type)) return NextResponse.json({ error: '원본 종류가 올바르지 않습니다.' }, { status: 400 })
    if (!linkableTypes(v).includes(type)) return NextResponse.json({ error: `${SOURCE_LABEL[type]} 연결은 ${type === 'order' ? '주문 · 발주' : '회계 · 재무'} 조회 권한이 필요합니다. 회계 담당에게 연결을 요청해 주세요.` }, { status: 403 })
    const ids = Array.from(new Set((Array.isArray(b.source_ids) ? b.source_ids : []).map(uuidOrNull).filter((x): x is string => !!x))).slice(0, 200)
    if (!ids.length) return NextResponse.json({ error: '연결할 원본을 골라 주세요.' }, { status: 400 })
    // 이미 다른 프로젝트에 붙은 원본은 건너뛴다(원본 1건 = 프로젝트 1개)
    const { data: taken } = await admin.from('project_links').select('source_id, project_id').eq('source_type', type).in('source_id', ids)
    const takenSet = new Set((taken ?? []).map(t => t.source_id as string))
    const fresh = ids.filter(id => !takenSet.has(id))
    if (fresh.length) {
      const { error: e } = await admin.from('project_links').insert(fresh.map(id => ({ project_id: p.id, source_type: type, source_id: id, linked_by: me.employeeId })))
      if (e) return NextResponse.json({ error: e.message }, { status: 500 })
      const amt = typeof b.amount_total === 'number' ? ` · ${won(b.amount_total)}원` : ''
      await systemPost(admin, p.id, me.employeeId, `${who} 님이 ${SOURCE_LABEL[type]} ${fresh.length}건을 이 프로젝트에 연결했습니다${amt}.${b.label ? ` (${String(b.label).slice(0, 80)})` : ''}`)
      await touch()
    }
    return NextResponse.json({ ok: true, linked: fresh.length, skipped: ids.length - fresh.length })
  }

  return NextResponse.json({ error: '알 수 없는 작업입니다.' }, { status: 400 })
}
