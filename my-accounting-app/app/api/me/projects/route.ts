import { NextRequest, NextResponse } from 'next/server'
import { createAdminClient } from '@/lib/supabase-server'
import { getCurrentUser } from '@/lib/user-role'
import {
  PROJECT_COLS, PROJECT_KINDS, REPEAT_KINDS, isParticipant, kstToday, projectStatus,
  type ProjectKind, type ProjectRow, type RepeatKind,
} from '@/lib/projects'
import { HINT_1600, applyStructure, inChunks, isMissing1600, loadMoney, loadProjectExtras, loadTodoPhases, systemPost, viewerOf } from '@/lib/projects-server'
import { templateOf } from '@/lib/project-templates'
import { LIST_PRESETS } from '@/lib/project-lists'

export const dynamic = 'force-dynamic'

// 프로젝트 내역 (1600 — docs/project-track.md). 미들웨어: /api/me = 내 업무(전원).
// GET  ?from&to        — 기간과 겹치는 프로젝트 목록 + 돈 합계 · 상태 · 최근 기록
//      ?meta=1         — 고르기용: 직원(로그인 계정 있는 재직자) · 비용 계정
//      ?vendors=검색어  — 고객사(매출처) 찾기
//      ?series=1       — 이어 만들기용 이전 프로젝트 목록
// POST                 — 프로젝트 만들기(아르바이트 제외 전 직원). from_project_id 가 있으면 이전 회차에서 이어 만들기.

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/
const UUID_RE = /^[0-9a-f-]{36}$/i

export async function GET(req: NextRequest) {
  const me = await getCurrentUser()
  if (!me) return NextResponse.json({ error: '로그인이 필요합니다.' }, { status: 401 })
  const admin = createAdminClient()
  const sp = req.nextUrl.searchParams
  const v = viewerOf(me)

  if (sp.get('meta')) {
    const [{ data: people }, { data: accounts }] = await Promise.all([
      admin.from('employees').select('id, name, position, team').eq('is_active', true).not('auth_user_id', 'is', null).order('name'),
      admin.from('accounts').select('id, code, name').eq('type', 'expense').eq('is_active', true).order('code'),
    ])
    return NextResponse.json({ people: people ?? [], accounts: accounts ?? [] })
  }

  const vq = sp.get('vendors')
  if (vq !== null) {
    const q = vq.trim()
    if (!q) return NextResponse.json({ vendors: [] })
    const { data } = await admin.from('vendors').select('id, name, type').in('type', ['customer', 'both'])
      .eq('is_active', true).ilike('name', `%${q.replace(/[%_,()]/g, ' ')}%`).order('name').limit(20)
    return NextResponse.json({ vendors: data ?? [] })
  }

  // 주문 화면의 "프로젝트" 칸 — 마감 안 된 프로젝트 (2단계 1번)
  if (sp.get('pick')) {
    const { data, error } = await admin.from('projects').select('id, name, kind, round, start_date, end_date')
      .is('deleted_at', null).is('closed_at', null).order('start_date', { ascending: false }).limit(300)
    if (error) return NextResponse.json(isMissing1600(error.message) ? { ready: false, projects: [] } : { error: error.message }, { status: isMissing1600(error.message) ? 200 : 500 })
    return NextResponse.json({ ready: true, projects: data ?? [] })
  }

  if (sp.get('series')) {
    const { data, error } = await admin.from('projects').select('id, name, kind, round, start_date, end_date, repeat_kind, series_id')
      .is('deleted_at', null).order('start_date', { ascending: false }).limit(300)
    if (error) return NextResponse.json(isMissing1600(error.message) ? { ready: false, hint: HINT_1600, projects: [] } : { error: error.message }, { status: isMissing1600(error.message) ? 200 : 500 })
    return NextResponse.json({ ready: true, projects: data ?? [] })
  }

  const from = sp.get('from') ?? '', to = sp.get('to') ?? ''
  let q = admin.from('projects').select(PROJECT_COLS).is('deleted_at', null).order('start_date', { ascending: false }).limit(1000)
  if (DATE_RE.test(to)) q = q.lte('start_date', to)
  const { data, error } = await q
  if (error) {
    if (isMissing1600(error.message)) return NextResponse.json({ ready: false, hint: HINT_1600, projects: [], canCreate: false })
    return NextResponse.json({ error: error.message }, { status: 500 })
  }
  // 기간과 겹침: 끝(없으면 시작) >= from
  const rows = ((data ?? []) as ProjectRow[]).filter(p => !DATE_RE.test(from) || (p.end_date ?? p.start_date) >= from)
  const ids = rows.map(p => p.id)

  const [money, members, posts, reads] = await Promise.all([
    loadMoney(admin, ids),
    inChunks(ids, async part => ((await admin.from('project_members').select('project_id, employee_id').in('project_id', part)).data ?? []) as { project_id: string; employee_id: string }[]),
    inChunks(ids, async part => ((await admin.from('project_posts').select('project_id, body, kind, author_id, created_at')
      .in('project_id', part).is('deleted_at', null).order('created_at', { ascending: false }).limit(2000)).data ?? []) as { project_id: string; body: string; kind: string; author_id: string | null; created_at: string }[]),
    me.employeeId
      ? inChunks(ids, async part => ((await admin.from('project_reads').select('project_id, seen_at').eq('employee_id', me.employeeId!).in('project_id', part)).data ?? []) as { project_id: string; seen_at: string }[])
      : Promise.resolve([] as { project_id: string; seen_at: string }[]),
  ])
  const memberMap = new Map<string, string[]>()
  for (const m of members) memberMap.set(m.project_id, [...(memberMap.get(m.project_id) ?? []), m.employee_id])
  const lastPost = new Map<string, typeof posts[number]>()
  for (const p of posts) if (!lastPost.has(p.project_id)) lastPost.set(p.project_id, p)
  const seen = new Map(reads.map(r => [r.project_id, r.seen_at]))

  const empIds = Array.from(new Set([...rows.map(r => r.owner_id), ...posts.map(p => p.author_id)].filter((x): x is string => !!x)))
  const vendorIds = Array.from(new Set(rows.map(r => r.customer_vendor_id).filter((x): x is string => !!x)))
  const [emps, vends] = await Promise.all([
    inChunks(empIds, async part => ((await admin.from('employees').select('id, name').in('id', part)).data ?? []) as { id: string; name: string }[]),
    inChunks(vendorIds, async part => ((await admin.from('vendors').select('id, name').in('id', part)).data ?? []) as { id: string; name: string }[]),
  ])
  const empName = new Map(emps.map(e => [e.id, e.name]))
  const vendName = new Map(vends.map(e => [e.id, e.name]))
  const today = kstToday()

  const projects = rows.map(p => {
    const s = money.get(p.id)!.summary
    const mem = memberMap.get(p.id) ?? []
    const lp = lastPost.get(p.id) ?? null
    const mine = isParticipant(v, p, mem)
    return {
      ...p,
      owner_name: p.owner_id ? empName.get(p.owner_id) ?? null : null,
      customer_name: p.customer_vendor_id ? vendName.get(p.customer_vendor_id) ?? null : null,
      member_count: new Set([...mem, p.owner_id].filter(Boolean)).size,
      summary: s,
      status: projectStatus(p, s, today),
      last_post: lp ? { body: lp.body, kind: lp.kind, at: lp.created_at, author: lp.author_id ? empName.get(lp.author_id) ?? null : null } : null,
      mine,
      unread: mine && !!lp && lp.author_id !== me.employeeId && (!seen.get(p.id) || lp.created_at > seen.get(p.id)!),
    }
  })
  return NextResponse.json({ ready: true, projects, canCreate: !v.parttime && !!me.employeeId })
}

export async function POST(req: NextRequest) {
  const me = await getCurrentUser()
  if (!me) return NextResponse.json({ error: '로그인이 필요합니다.' }, { status: 401 })
  if (!me.employeeId) return NextResponse.json({ error: '직원 계정으로 로그인해야 프로젝트를 만들 수 있습니다.' }, { status: 403 })
  if (me.employmentType === 'parttime') return NextResponse.json({ error: '아르바이트 계정은 프로젝트를 만들 수 없습니다. 담당 직원에게 요청해 주세요.' }, { status: 403 })
  const admin = createAdminClient()
  const b = await req.json().catch(() => ({})) as Record<string, unknown>

  const name = String(b.name ?? '').trim()
  const kind = String(b.kind ?? '') as ProjectKind
  const start = String(b.start_date ?? '')
  const end = b.end_date ? String(b.end_date) : null
  const repeat = (String(b.repeat_kind ?? 'none') || 'none') as RepeatKind
  if (!name) return NextResponse.json({ error: '프로젝트명을 적어 주세요.' }, { status: 400 })
  if (!PROJECT_KINDS.includes(kind)) return NextResponse.json({ error: '성격을 골라 주세요.' }, { status: 400 })
  if (!DATE_RE.test(start)) return NextResponse.json({ error: '시작일을 골라 주세요.' }, { status: 400 })
  if (end && (!DATE_RE.test(end) || end < start)) return NextResponse.json({ error: '종료일이 시작일보다 빠릅니다.' }, { status: 400 })
  if (!REPEAT_KINDS.includes(repeat)) return NextResponse.json({ error: '반복 구분이 올바르지 않습니다.' }, { status: 400 })
  const uuidOrNull = (x: unknown) => (typeof x === 'string' && UUID_RE.test(x) ? x : null)

  // 이어 만들기 — 이전 회차의 묶음 · 회차를 잇는다
  const fromId = uuidOrNull(b.from_project_id)
  let prev: ProjectRow | null = null
  if (fromId) {
    const { data } = await admin.from('projects').select(PROJECT_COLS).eq('id', fromId).is('deleted_at', null).maybeSingle()
    prev = (data as ProjectRow | null) ?? null
    if (!prev) return NextResponse.json({ error: '이전 프로젝트를 찾지 못했습니다.' }, { status: 404 })
  }
  let round = 1
  if (prev) {
    const series = prev.series_id ?? prev.id
    const { data: sib } = await admin.from('projects').select('round').eq('series_id', series).is('deleted_at', null).order('round', { ascending: false }).limit(1)
    round = Math.max(prev.round, Number(sib?.[0]?.round ?? 0)) + 1
  }

  const row = {
    name, kind, start_date: start, end_date: end,
    customer_vendor_id: kind === 'client' ? uuidOrNull(b.customer_vendor_id) : null,
    customer_label: String(b.customer_label ?? '').trim() || null,
    expense_account_id: uuidOrNull(b.expense_account_id),
    owner_id: uuidOrNull(b.owner_id) ?? me.employeeId,
    repeat_kind: prev && repeat === 'none' ? (prev.repeat_kind === 'none' ? 'irregular' : prev.repeat_kind) : repeat,
    series_id: prev ? (prev.series_id ?? prev.id) : null,
    round, prev_project_id: prev?.id ?? null,
    memo: String(b.memo ?? '').trim() || null,
    created_by: me.employeeId, updated_by: me.employeeId,
  }
  const { data: created, error } = await admin.from('projects').insert(row).select('id').single()
  if (error) return NextResponse.json({ error: isMissing1600(error.message) ? HINT_1600 : error.message }, { status: 500 })
  const id = created.id as string

  // 첫 회차의 묶음 = 자기 id (반복 프로젝트일 때만 — 나중에 이어 만들면 이전 회차 쪽에도 묶음을 채운다)
  if (!prev && row.repeat_kind !== 'none') await admin.from('projects').update({ series_id: id }).eq('id', id)
  if (prev && !prev.series_id) await admin.from('projects').update({ series_id: prev.id }).eq('id', prev.id)

  const memberIds = new Set((Array.isArray(b.member_ids) ? b.member_ids : []).map(uuidOrNull).filter((x): x is string => !!x))
  const copy = (b.copy ?? {}) as { members?: boolean; todos?: boolean; lists?: 'none' | 'cols' | 'rows' }
  if (prev && copy.members) {
    const { data: pm } = await admin.from('project_members').select('employee_id').eq('project_id', prev.id)
    for (const m of pm ?? []) memberIds.add(m.employee_id as string)
  }
  memberIds.delete(row.owner_id)
  if (memberIds.size) await admin.from('project_members').insert(Array.from(memberIds).map(e => ({ project_id: id, employee_id: e })))

  // 시작 구성(1603 · 1602) — 이어 만들기 = 이전 회차의 단계 · 할 일 · 명단 구성(유형보다 우선) / 새로 만들기 = 고른 유형의 기본 구성
  let note = ''
  if (prev) {
    const copy2 = copy as { members?: boolean; todos?: boolean; lists?: 'none' | 'cols' | 'rows' }
    const ex = (await loadProjectExtras(admin, [prev.id]))?.get(prev.id) ?? null
    const { data: tds } = copy2.todos
      ? await admin.from('project_todos').select('id, title, assignee_id, sort').eq('project_id', prev.id).is('deleted_at', null).order('sort')
      : { data: [] as { id: string; title: string; assignee_id: string | null; sort: number }[] }
    const tp = copy2.todos ? await loadTodoPhases(admin, [prev.id]) : new Map<string, string | null>()
    const lists: NonNullable<Parameters<typeof applyStructure>[3]['lists']> = []
    if (copy2.lists && copy2.lists !== 'none') {
      const { data: pl } = await admin.from('project_lists').select('id, name, row_kind, columns, done_key').eq('project_id', prev.id).is('deleted_at', null).order('sort')
      for (const l of (pl ?? []) as { id: string; name: string; row_kind: string; columns: unknown; done_key: string | null }[]) {
        const rows = copy2.lists === 'rows'
          ? ((await admin.from('project_list_rows').select('vendor_id, contact_id, label, contact_text').eq('list_id', l.id).is('deleted_at', null).order('sort').limit(5000)).data ?? []) as { vendor_id: string | null; contact_id: string | null; label: string | null; contact_text: string | null }[]
          : []
        lists.push({ name: l.name, row_kind: l.row_kind, columns: l.columns, done_key: l.done_key, rows })
      }
    }
    const r = await applyStructure(admin, id, me.employeeId, {
      template: ex?.template ?? null, phases: ex?.phases ?? [], hidden_tabs: ex?.hidden_tabs ?? [],
      todos: (tds ?? []).map(t => ({ title: t.title as string, assignee_id: t.assignee_id as string | null, phase_key: tp.get(t.id as string) ?? null })),
      lists,
    })
    note = [r.todos ? `할 일 ${r.todos}개` : '', r.lists ? `명단 ${r.lists}개` : ''].filter(Boolean).join(' · ')
    note = note ? ` ${note}를 가져왔습니다.` : ''
  } else {
    const tpl = templateOf(String(b.template ?? ''))
    if (tpl && tpl.id !== 'general' && b.apply_template !== false) {
      const phases = tpl.phases.map((name, i) => ({ key: `p${i + 1}`, name }))
      const r = await applyStructure(admin, id, me.employeeId, {
        template: tpl.id, phases, hidden_tabs: tpl.hidden_tabs,
        todos: tpl.todos.map(t => ({ title: t.title, phase_key: phases[t.phase]?.key ?? null })),
        lists: tpl.lists.map(pid => LIST_PRESETS.find(x => x.id === pid)).filter((x): x is NonNullable<typeof x> => !!x)
          .map(x => ({ name: x.name, row_kind: x.row_kind, columns: x.columns, done_key: x.done_key })),
      })
      note = ` 유형 "${tpl.name}" 기본 구성(단계 ${phases.length} · 할 일 ${r.todos}${r.lists ? ` · 명단 ${r.lists}` : ''})을 깔았습니다.${r.skipped.length ? ` (${r.skipped.join(', ')} — 건너뜀)` : ''}`
    } else if (tpl) {
      await applyStructure(admin, id, me.employeeId, { template: tpl.id })
    }
  }
  await systemPost(admin, id, me.employeeId, prev
    ? `${me.employeeName ?? ''} 님이 "${prev.name}"(${prev.round}회차)에서 이어 만들었습니다.${note}`
    : `${me.employeeName ?? ''} 님이 프로젝트를 만들었습니다.${note}`)
  return NextResponse.json({ ok: true, id })
}
