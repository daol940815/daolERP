import { NextRequest, NextResponse } from 'next/server'
import { createAdminClient } from '@/lib/supabase-server'
import { getCurrentUser } from '@/lib/user-role'
import { can } from '@/lib/permissions'
import { syncApproverLevels, type LevelChange } from '@/lib/leave-approval.server'
import type { LeaveLine } from '@/lib/leave-lines'

export const dynamic = 'force-dynamic'

// 휴가 결재선 부서별(215, 2026-12-30) — 계정 관리 › 휴가 결재선
// GET: 결재선 · 1 · 2차 명단 · 3차(공통) · 직원별 결재선 (인사·총무 조회 이상)
// POST (마스터만) body.action:
//   save_line  { id?, name, step1: id[], step2: id[] }   — 없으면 새로 만든다
//   set_active { id, active }                             — 숨김(삭제 없음 — 숨긴 결재선의 직원은 3차가 한 번에 결재)
//   set_third  { ids: id[] }                              — 3차(공통) 결재자
//   assign     { items: { employee_id, line_id|null }[] }  — 직원 결재선 배정
// 저장 뒤 employees.leave_approve_level 사본을 맞추고(syncApproverLevels), 바뀐 직원은 권한 변경 이력에 남긴다.

type Ret = { ready: false } | { ready: true; lines: LeaveLine[]; third: string[]; assign: Record<string, string | null> }

async function load(admin: ReturnType<typeof createAdminClient>): Promise<Ret> {
  const [lines, members, emps] = await Promise.all([
    admin.from('leave_approval_lines').select('id, name, sort, active').order('sort').order('name'),
    admin.from('leave_approval_line_members').select('line_id, step, employee_id'),
    admin.from('employees').select('id, leave_line_id, leave_approve_level'),
  ])
  if (lines.error || members.error || emps.error) return { ready: false }
  const out: LeaveLine[] = ((lines.data ?? []) as { id: string; name: string; sort: number; active: boolean }[])
    .map(l => ({ ...l, step1: [], step2: [] }))
  const byId = new Map(out.map(l => [l.id, l]))
  for (const m of (members.data ?? []) as { line_id: string; step: number; employee_id: string }[]) {
    const l = byId.get(m.line_id)
    if (l) (m.step === 1 ? l.step1 : l.step2).push(m.employee_id)
  }
  const rows = (emps.data ?? []) as { id: string; leave_line_id: string | null; leave_approve_level: number | null }[]
  return {
    ready: true, lines: out,
    third: rows.filter(e => e.leave_approve_level === 3).map(e => e.id),
    assign: Object.fromEntries(rows.map(e => [e.id, e.leave_line_id])),
  }
}

export async function GET() {
  const me = await getCurrentUser()
  if (!me) return NextResponse.json({ error: '로그인이 필요합니다.' }, { status: 401 })
  if (!(me.isMaster || can(me, 'hr', 'view'))) return NextResponse.json({ error: '인사·총무 조회 권한이 필요합니다.' }, { status: 403 })
  return NextResponse.json({ ...(await load(createAdminClient())), canEdit: me.isMaster })
}

const ids = (v: unknown): string[] => (Array.isArray(v) ? Array.from(new Set(v.filter((x): x is string => typeof x === 'string' && !!x))) : [])

export async function POST(req: NextRequest) {
  const me = await getCurrentUser()
  if (!me) return NextResponse.json({ error: '로그인이 필요합니다.' }, { status: 401 })
  if (!me.isMaster) return NextResponse.json({ error: '휴가 결재선은 마스터 계정만 바꿀 수 있습니다.' }, { status: 403 })
  const admin = createAdminClient()
  const body = await req.json().catch(() => ({})) as Record<string, unknown>
  const action = body.action
  const before = await load(admin)
  if (!before.ready) return NextResponse.json({ error: '215 마이그레이션(휴가 결재선 부서별)을 먼저 실행해주세요.' }, { status: 500 })
  const lineName = (id: string | null | undefined) => (id ? before.lines.find(l => l.id === id)?.name ?? null : null)
  const logs: { employee_id: string; before_state: Record<string, unknown>; after_state: Record<string, unknown>; note: string }[] = []

  if (action === 'save_line') {
    const name = typeof body.name === 'string' ? body.name.trim() : ''
    if (!name) return NextResponse.json({ error: '결재선 이름을 적어주세요.' }, { status: 400 })
    const step1 = ids(body.step1), step2 = ids(body.step2)
    let id = typeof body.id === 'string' ? body.id : ''
    if (before.lines.some(l => l.name === name && l.id !== id)) return NextResponse.json({ error: '같은 이름의 결재선이 있습니다.' }, { status: 400 })
    if (id) {
      if (!before.lines.some(l => l.id === id)) return NextResponse.json({ error: '결재선을 찾을 수 없습니다.' }, { status: 404 })
      const { error } = await admin.from('leave_approval_lines').update({ name }).eq('id', id)
      if (error) return NextResponse.json({ error: error.message }, { status: 500 })
    } else {
      const sort = Math.max(0, ...before.lines.map(l => l.sort)) + 1
      const { data, error } = await admin.from('leave_approval_lines').insert({ name, sort }).select('id').single()
      if (error) return NextResponse.json({ error: error.message }, { status: 500 })
      id = data.id as string
    }
    const del = await admin.from('leave_approval_line_members').delete().eq('line_id', id)
    if (del.error) return NextResponse.json({ error: del.error.message }, { status: 500 })
    const rows = [...step1.map(e => ({ line_id: id, step: 1, employee_id: e })), ...step2.map(e => ({ line_id: id, step: 2, employee_id: e }))]
    if (rows.length) {
      const ins = await admin.from('leave_approval_line_members').insert(rows)
      if (ins.error) return NextResponse.json({ error: ins.error.message }, { status: 500 })
    }
  } else if (action === 'set_active') {
    const id = typeof body.id === 'string' ? body.id : ''
    if (!before.lines.some(l => l.id === id)) return NextResponse.json({ error: '결재선을 찾을 수 없습니다.' }, { status: 404 })
    if (body.active !== true) {
      const { count } = await admin.from('employees').select('id', { count: 'exact', head: true }).eq('leave_line_id', id).eq('is_active', true)
      if (count) return NextResponse.json({ error: `이 결재선에 재직 직원 ${count}명이 있어 숨길 수 없습니다 — 먼저 다른 결재선으로 옮기세요.` }, { status: 400 })
    }
    const { error } = await admin.from('leave_approval_lines').update({ active: body.active === true }).eq('id', id)
    if (error) return NextResponse.json({ error: error.message }, { status: 500 })
  } else if (action === 'set_third') {
    const want = new Set(ids(body.ids))
    if (!want.size) return NextResponse.json({ error: '3차 결재자를 한 명 이상 골라주세요 — 3차가 없으면 결재가 끝나지 않는 휴가가 생깁니다.' }, { status: 400 })
    const cur = new Set(before.third)
    for (const id of Array.from(want)) {
      if (cur.has(id)) continue
      const { data: prev } = await admin.from('employees').select('leave_approve_level').eq('id', id).maybeSingle()
      const { error } = await admin.from('employees').update({ leave_approve_level: 3 }).eq('id', id)
      if (error) return NextResponse.json({ error: error.message }, { status: 500 })
      logs.push({ employee_id: id, before_state: { leave_approve_level: (prev?.leave_approve_level as number | null) ?? null }, after_state: { leave_approve_level: 3 }, note: '휴가 결재선 — 3차(공통) 지정' })
    }
    for (const id of Array.from(cur)) {
      if (want.has(id)) continue
      const { error } = await admin.from('employees').update({ leave_approve_level: null }).eq('id', id)
      if (error) return NextResponse.json({ error: error.message }, { status: 500 })
      logs.push({ employee_id: id, before_state: { leave_approve_level: 3 }, after_state: { leave_approve_level: null }, note: '휴가 결재선 — 3차(공통) 해제' })
    }
  } else if (action === 'assign') {
    const items = (Array.isArray(body.items) ? body.items : []) as { employee_id?: unknown; line_id?: unknown }[]
    for (const it of items) {
      const emp = typeof it.employee_id === 'string' ? it.employee_id : ''
      const line = typeof it.line_id === 'string' && it.line_id ? it.line_id : null
      if (!emp || !(emp in before.assign)) continue
      if (line && !before.lines.some(l => l.id === line)) return NextResponse.json({ error: '결재선을 찾을 수 없습니다.' }, { status: 404 })
      if ((before.assign[emp] ?? null) === line) continue
      const { error } = await admin.from('employees').update({ leave_line_id: line }).eq('id', emp)
      if (error) return NextResponse.json({ error: error.message }, { status: 500 })
      logs.push({ employee_id: emp, before_state: { leave_line: lineName(before.assign[emp]) }, after_state: { leave_line: lineName(line) }, note: '휴가 결재선 배정' })
    }
  } else {
    return NextResponse.json({ error: '알 수 없는 요청입니다.' }, { status: 400 })
  }

  // 결재 권한 사본(1 · 2차) 맞추기 — 바뀐 직원은 이력에
  const changes: LevelChange[] = []
  const syncErr = await syncApproverLevels(admin, changes)
  for (const c of changes) {
    logs.push({ employee_id: c.id, before_state: { leave_approve_level: c.before }, after_state: { leave_approve_level: c.after }, note: '휴가 결재선 변경에 따른 결재 단계' })
  }
  if (logs.length) await admin.from('employee_permission_logs').insert(logs.map(l => ({ ...l, changed_by: me.employeeId })))
  if (syncErr) return NextResponse.json({ error: `저장했지만 결재 단계 맞추기에 실패했습니다: ${syncErr}` }, { status: 500 })
  return NextResponse.json({ ok: true, ...(await load(admin)) })
}
