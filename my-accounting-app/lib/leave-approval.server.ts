import type { SupabaseClient } from '@supabase/supabase-js'
import {
  asLevel, emptyRoster, turnLevel,
  type ApproveLevel, type ApproverRoster, type LeaveStep,
} from '@/lib/leave-approval'

// 휴가 3단계 결재 — 서버 전용 조회 (204). 화면 규칙은 lib/leave-approval.ts.
// 204 미적용이면 ready=false 를 돌려주고, 라우트는 기존 1단계 승인(can_approve)으로 동작한다.
// 215(부서별 결재선, 2026-12-30)가 적용되면 신청자마다 결재선이 다르다 — 처리자 단계는 levelFor(처리자, 신청자), 명단은 rosterFor(신청자).

export interface ApprovalCtx {
  ready: boolean
  /** 회사 전체 명단 — 215 전에는 이것이 결재선. 215 뒤에는 3차(공통)만 의미가 있다 */
  roster: ApproverRoster
  /** 휴가 결재선 부서별(215) 적용 여부 */
  linesReady: boolean
  /** 결재 권한 사본(어느 결재선에서든 맡은 가장 높은 단계 · 3차 공통) — 휴가 보기 · '결재자인가' 판정용 */
  levelOf: (employeeId: string | null | undefined) => ApproveLevel | null
  /** 이 신청자의 결재선 명단 — 1 · 2차 = 신청자 결재선, 3차 = 공통 */
  rosterFor: (applicantId: string) => ApproverRoster
  /** 처리자가 이 신청자의 휴가에서 가진 단계 (3차 공통 → 3, 신청자 결재선의 1 · 2차 → 그 단계) */
  levelFor: (actorId: string | null | undefined, applicantId: string) => ApproveLevel | null
  /** 신청자의 결재선 이름 (없으면 null) */
  lineName: (applicantId: string) => string | null
}

const NO_CTX: ApprovalCtx = { ready: false, roster: emptyRoster(), linesReady: false, levelOf: () => null, rosterFor: () => emptyRoster(), levelFor: () => null, lineName: () => null }

/** 결재 권한자 명단 + 204 · 215 적용 여부 */
export async function loadApprovalCtx(admin: SupabaseClient): Promise<ApprovalCtx> {
  const [emps, steps] = await Promise.all([
    admin.from('employees').select('id, name, position, leave_approve_level, work_end')
      .eq('is_active', true).not('leave_approve_level', 'is', null).order('name'),
    admin.from('attendance_leave_steps').select('id', { count: 'exact', head: true }),
  ])
  if (emps.error || steps.error) return NO_CTX
  const roster = emptyRoster()
  const today = new Date(Date.now() + 9 * 3600 * 1000).toISOString().slice(0, 10)
  const level = new Map<string, ApproveLevel>()
  for (const e of (emps.data ?? []) as { id: string; name: string; position: string | null; leave_approve_level: number; work_end: string | null }[]) {
    const lv = asLevel(e.leave_approve_level)
    if (!lv || (e.work_end && e.work_end < today)) continue   // 근무 종료된 아르바이트는 제외
    level.set(e.id, lv)
    roster[lv].push({ id: e.id, name: e.name, position: e.position })
  }
  const levelOf = (id: string | null | undefined) => (id ? level.get(id) ?? null : null)
  const legacy: ApprovalCtx = { ready: true, roster, linesReady: false, levelOf, rosterFor: () => roster, levelFor: id => levelOf(id), lineName: () => null }

  // ── 결재선 부서별 (215) — 미적용이면 회사 전체 결재선 그대로 ──
  const [lines, members, assign] = await Promise.all([
    admin.from('leave_approval_lines').select('id, name, active'),
    admin.from('leave_approval_line_members').select('line_id, step, employee_id'),
    admin.from('employees').select('id, name, position, is_active, work_end, leave_line_id'),
  ])
  if (lines.error || members.error || assign.error) return legacy
  type E = { id: string; name: string; position: string | null; is_active: boolean; work_end: string | null; leave_line_id: string | null }
  const empById = new Map(((assign.data ?? []) as E[]).map(e => [e.id, e]))
  const lineNameById = new Map(((lines.data ?? []) as { id: string; name: string; active: boolean }[]).map(l => [l.id, l.name]))
  const lineRoster = new Map<string, { 1: ApproverRoster[1]; 2: ApproverRoster[2] }>()
  const memberStep = new Map<string, Map<string, ApproveLevel>>()   // line → (employee → 가장 높은 단계)
  for (const m of (members.data ?? []) as { line_id: string; step: number; employee_id: string }[]) {
    const e = empById.get(m.employee_id)
    const st = asLevel(m.step)
    if (!e || !e.is_active || (e.work_end && e.work_end < today) || (st !== 1 && st !== 2)) continue
    const r = lineRoster.get(m.line_id) ?? { 1: [], 2: [] }
    r[st].push({ id: e.id, name: e.name, position: e.position })
    lineRoster.set(m.line_id, r)
    const ms = memberStep.get(m.line_id) ?? new Map<string, ApproveLevel>()
    ms.set(e.id, Math.max(ms.get(e.id) ?? 0, st) as ApproveLevel)
    memberStep.set(m.line_id, ms)
  }
  lineRoster.forEach(r => { r[1].sort((a, b) => a.name.localeCompare(b.name, 'ko')); r[2].sort((a, b) => a.name.localeCompare(b.name, 'ko')) })
  const third = new Set(roster[3].map(p => p.id))
  const lineOf = (applicantId: string) => empById.get(applicantId)?.leave_line_id ?? null
  return {
    ready: true, roster, linesReady: true, levelOf,
    rosterFor: applicantId => {
      const lr = lineRoster.get(lineOf(applicantId) ?? '')
      return { 1: lr?.[1] ?? [], 2: lr?.[2] ?? [], 3: roster[3] }
    },
    levelFor: (actorId, applicantId) => {
      if (!actorId) return null
      if (third.has(actorId)) return 3
      const line = lineOf(applicantId)
      return line ? memberStep.get(line)?.get(actorId) ?? null : null
    },
    lineName: applicantId => { const l = lineOf(applicantId); return l ? lineNameById.get(l) ?? null : null },
  }
}

/** 결재선 저장 뒤 — employees.leave_approve_level 사본을 맞춘다(3차는 그대로, 1 · 2차 = 결재선에서 맡은 가장 높은 단계) */
export interface LevelChange { id: string; before: number | null; after: number | null }
export async function syncApproverLevels(admin: SupabaseClient, changes: LevelChange[] = []): Promise<string | null> {
  const [emps, members, lines] = await Promise.all([
    admin.from('employees').select('id, leave_approve_level'),
    admin.from('leave_approval_line_members').select('line_id, step, employee_id'),
    admin.from('leave_approval_lines').select('id, active'),
  ])
  if (emps.error || members.error || lines.error) return emps.error?.message ?? members.error?.message ?? lines.error?.message ?? '조회 실패'
  const activeLine = new Set(((lines.data ?? []) as { id: string; active: boolean }[]).filter(l => l.active).map(l => l.id))
  const best = new Map<string, number>()
  for (const m of (members.data ?? []) as { line_id: string; step: number; employee_id: string }[]) {
    if (!activeLine.has(m.line_id)) continue
    best.set(m.employee_id, Math.max(best.get(m.employee_id) ?? 0, m.step))
  }
  for (const e of (emps.data ?? []) as { id: string; leave_approve_level: number | null }[]) {
    if (e.leave_approve_level === 3) continue
    const want = best.get(e.id) ?? null
    if ((e.leave_approve_level ?? null) !== want) {
      const { error } = await admin.from('employees').update({ leave_approve_level: want }).eq('id', e.id)
      if (error) return error.message
      changes.push({ id: e.id, before: e.leave_approve_level ?? null, after: want })
    }
  }
  return null
}

/** 휴가별 결재 이력 (처리자 이름 포함). .in() 은 150개씩 나눈다 */
export async function loadSteps(admin: SupabaseClient, leaveIds: string[]): Promise<Map<string, LeaveStep[]>> {
  const out = new Map<string, LeaveStep[]>()
  const rows: (LeaveStep & { leave_id: string })[] = []
  for (let i = 0; i < leaveIds.length; i += 150) {
    const { data, error } = await admin.from('attendance_leave_steps')
      .select('leave_id, step, action, actor_id, actor_level, note, created_at')
      .in('leave_id', leaveIds.slice(i, i + 150))
    if (error) throw new Error(error.message)
    rows.push(...((data ?? []) as (LeaveStep & { leave_id: string })[]))
  }
  const actorIds = Array.from(new Set(rows.map(r => r.actor_id).filter((v): v is string => !!v)))
  const names = new Map<string, string>()
  for (let i = 0; i < actorIds.length; i += 150) {
    const { data } = await admin.from('employees').select('id, name').in('id', actorIds.slice(i, i + 150))
    for (const e of data ?? []) names.set(e.id as string, e.name as string)
  }
  for (const r of rows) {
    const list = out.get(r.leave_id) ?? []
    list.push({ ...r, actor_name: r.actor_id ? names.get(r.actor_id) ?? null : null })
    out.set(r.leave_id, list)
  }
  for (const list of Array.from(out.values())) list.sort((a, b) => a.step - b.step)
  return out
}

/** 이 단계 차례인 사람들 (알림 대상) — 신청자 제외 */
export function turnPeople(step: ApproveLevel, roster: ApproverRoster, applicantId: string): string[] {
  const lv = turnLevel(step, roster, applicantId)
  return lv ? roster[lv].filter(p => p.id !== applicantId).map(p => p.id) : []
}

/** 특정 단계 권한자 (사후 알림 대상) — 신청자 제외 */
export const levelPeople = (lv: ApproveLevel, roster: ApproverRoster, exceptId: string) =>
  roster[lv].filter(p => p.id !== exceptId).map(p => p.id)
