import { NextRequest, NextResponse } from 'next/server'
import { createAdminClient } from '@/lib/supabase-server'
import { getCurrentUser } from '@/lib/user-role'
import { can, isHrAdmin } from '@/lib/permissions'
import { kstToday } from '@/lib/attendance'
import { isHalfStep, type GrantKind } from '@/lib/leave-balance'
import { grantPeriodStart, loadPeriodBalances } from '@/lib/leave-balance.server'
import { HIRE_BASIS_FROM, PERIOD_KIND_LABEL, renewalEvents, type RenewalKind } from '@/lib/leave-period'

export const dynamic = 'force-dynamic'

// 연차 내역 › 연차 관리 › 이번 달 갱신 (209, 2027-01-01 입사일 기준 전환 — 2026-12-16 대표 승인)
// API_OWNERS: /api/attendance/balance → 인사 · 총무 (GET 조회 · POST 수정)
// GET ?month=YYYY-MM — 그달에 생기는 갱신 추천: 기념일 부여 · 전환 비례(2027-01) · 1년 미만 월 발생 · 보상 이월
//     + 그달에 끝나는(끝난) 기간의 기본 잔여(소멸 · 수당 대상) · 초과. 이미 부여된 것은 exists=true.
// POST { action: 'confirm', items: [{ employee_id, kind, days, date, period_start, period_end, reason }] } — 체크한 행만 부여로.
// 시스템은 추천만, 확정은 인사 · 총무(CLAUDE.md 원칙). 월 발생은 결근한 달이면 체크를 빼고 확정한다.

const HINT_209 = '209 마이그레이션(연차 입사일 기준)이 아직 적용되지 않았습니다. 인사 · 총무 담당(ERP 총괄)에게 실행을 요청하세요.'
const KIND_MAP: Record<RenewalKind, GrantKind> = { transition: 'transition', base: 'base', monthly: 'monthly', carry: 'carry' }
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/
type Emp = { id: string; name: string; position: string | null; team: string | null; hire_date: string | null; resign_date?: string | null; employment_type?: string | null }

export async function GET(req: NextRequest) {
  const me = await getCurrentUser()
  if (!me) return NextResponse.json({ error: '로그인이 필요합니다.' }, { status: 401 })
  if (!(me.isMaster || can(me, 'hr', 'view'))) {
    return NextResponse.json({ error: '연차 갱신은 인사 · 총무 조회 권한이 필요합니다. 권한은 마스터 계정에 요청하세요.' }, { status: 403 })
  }
  const today = kstToday()
  const month = /^\d{4}-\d{2}$/.test(req.nextUrl.searchParams.get('month') ?? '') ? req.nextUrl.searchParams.get('month')! : today.slice(0, 7)
  const from = `${month}-01`
  const [yy, mm] = month.split('-').map(Number)
  const to = new Date(Date.UTC(yy, mm, 0)).toISOString().slice(0, 10)
  const admin = createAdminClient()

  const probe = await admin.from('attendance_leave_grants').select('period_start').limit(1)
  const periodReady = !probe.error

  const { data: empData, error: eErr } = await admin.from('employees').select('*').eq('is_active', true).order('name')
  if (eErr) return NextResponse.json({ error: eErr.message }, { status: 500 })
  const emps = ((empData ?? []) as Emp[]).filter(e => e.employment_type !== 'parttime')
  const noHire = emps.filter(e => !e.hire_date).map(e => e.name)

  type Row = {
    key: string; employee_id: string; name: string; position: string | null; hire_date: string
    date: string; kind: RenewalKind; days: number | null; rule: string
    period_start: string; period_end: string; period_kind: string
    prev_start?: string; prev_end?: string; exists: boolean; note: string
  }
  const rows: Row[] = []
  for (const e of emps) {
    if (!e.hire_date) continue
    for (const ev of renewalEvents(e.hire_date, from, to)) {
      if (e.resign_date && ev.date > e.resign_date) continue   // 퇴사일 뒤 갱신은 없음
      rows.push({
        key: `${e.id}:${ev.kind}:${ev.date}`, employee_id: e.id, name: e.name, position: e.position, hire_date: e.hire_date,
        date: ev.date, kind: ev.kind, days: ev.days, rule: ev.rule,
        period_start: ev.period.start, period_end: ev.period.end, period_kind: PERIOD_KIND_LABEL[ev.period.kind],
        prev_start: ev.prev?.start, prev_end: ev.prev?.end, exists: false, note: '',
      })
    }
  }

  // 이월 · 기간 종료 — 끝나는 기간의 잔여 (끝나는 날 기준)
  const ends: { employee_id: string; name: string; prev_start: string; prev_end: string; remainBase: number; remainComp: number; over: number; ended: boolean }[] = []
  const byEnd = new Map<string, Row[]>()
  for (const r of rows.filter(x => x.kind === 'carry' && x.prev_end)) byEnd.set(r.prev_end!, [...(byEnd.get(r.prev_end!) ?? []), r])
  for (const [endDate, list] of Array.from(byEnd.entries())) {
    const hires = new Map(list.map(r => [r.employee_id, r.hire_date]))
    const pb = await loadPeriodBalances(admin, hires, endDate)
    for (const r of list) {
      const b = pb.map.get(r.employee_id)
      const comp = b?.balance.remainComp ?? 0
      r.days = comp
      if (endDate >= today) r.note = '기간이 아직 끝나지 않음 — 끝난 뒤 다시 확인 권장'
      if (b && (b.balance.remainBase > 0 || b.balance.over > 0 || b.managed)) {
        ends.push({ employee_id: r.employee_id, name: r.name, prev_start: r.prev_start!, prev_end: endDate, remainBase: b.balance.remainBase, remainComp: comp, over: b.balance.over, ended: endDate < today })
      }
    }
  }
  const visible = rows.filter(r => !(r.kind === 'carry' && !r.days))   // 이월할 보상 잔여가 없으면 줄을 만들지 않는다

  // 이미 부여된 것
  if (visible.length && periodReady) {
    const ids = Array.from(new Set(visible.map(r => r.employee_id)))
    const years = Array.from(new Set(visible.map(r => Number(r.period_start.slice(0, 4)))))
    const { data: gs } = await admin.from('attendance_leave_grants').select('*').in('employee_id', ids).in('year', years).eq('status', 'active')
    for (const r of visible) {
      r.exists = ((gs ?? []) as { employee_id: string; kind: string; year: number; period_start?: string | null; grant_date: string }[]).some(g =>
        g.employee_id === r.employee_id && g.kind === KIND_MAP[r.kind] && grantPeriodStart(g) === r.period_start && (r.kind !== 'monthly' || g.grant_date === r.date))
    }
  }

  return NextResponse.json({
    month, from, to, today, basisFrom: HIRE_BASIS_FROM, periodReady,
    hint: periodReady ? null : HINT_209,
    rows: visible, ends: ends.sort((a, b) => a.prev_end.localeCompare(b.prev_end) || a.name.localeCompare(b.name, 'ko')),
    noHire, can_edit: isHrAdmin(me),
  })
}

export async function POST(req: NextRequest) {
  const me = await getCurrentUser()
  if (!me) return NextResponse.json({ error: '로그인이 필요합니다.' }, { status: 401 })
  if (!isHrAdmin(me)) return NextResponse.json({ error: '연차 갱신 확정은 인사 · 총무 수정 권한이 필요합니다. 권한은 마스터 계정에 요청하세요.' }, { status: 403 })
  const admin = createAdminClient()
  const body = await req.json().catch(() => ({})) as Record<string, unknown>
  if (body.action !== 'confirm') return NextResponse.json({ error: '알 수 없는 action' }, { status: 400 })
  const items = Array.isArray(body.items) ? body.items as Record<string, unknown>[] : []
  if (!items.length) return NextResponse.json({ error: '확정할 행을 체크하세요.' }, { status: 400 })

  const probe = await admin.from('attendance_leave_grants').select('period_start').limit(1)
  if (probe.error) return NextResponse.json({ error: HINT_209 }, { status: 409 })

  const rows: Record<string, unknown>[] = []
  for (const it of items) {
    const kind = it.kind as RenewalKind
    const days = Number(it.days)
    const date = String(it.date ?? ''), ps = String(it.period_start ?? ''), pe = String(it.period_end ?? '')
    if (!it.employee_id || !KIND_MAP[kind] || !DATE_RE.test(date) || !DATE_RE.test(ps) || !DATE_RE.test(pe)) {
      return NextResponse.json({ error: '확정할 행 정보가 올바르지 않습니다. 새로고침 후 다시 하세요.' }, { status: 400 })
    }
    if (!(days > 0) || !isHalfStep(days)) return NextResponse.json({ error: '일수는 0.5 단위 양수로 입력하세요.' }, { status: 400 })
    rows.push({
      employee_id: it.employee_id, year: Number(ps.slice(0, 4)), kind: KIND_MAP[kind], days, grant_date: date,
      period_start: ps, period_end: pe, reason: typeof it.reason === 'string' ? it.reason : null,
      source: 'recommend', created_by: me.employeeId,
    })
  }
  // 두 번 확정 방지 — 같은 직원 · 구분 · 기간(월 발생은 같은 날짜)이 이미 있으면 건너뛴다
  const ids = Array.from(new Set(rows.map(r => r.employee_id as string)))
  const { data: gs } = await admin.from('attendance_leave_grants').select('employee_id, kind, period_start, grant_date')
    .in('employee_id', ids).eq('status', 'active').in('kind', ['base', 'transition', 'monthly', 'carry'])
  const exist = new Set(((gs ?? []) as { employee_id: string; kind: string; period_start: string | null; grant_date: string }[])
    .map(g => `${g.employee_id}:${g.kind}:${g.period_start}:${g.kind === 'monthly' ? g.grant_date : ''}`))
  const fresh = rows.filter(r => !exist.has(`${r.employee_id}:${r.kind}:${r.period_start}:${r.kind === 'monthly' ? r.grant_date : ''}`))
  if (fresh.length) {
    const { error } = await admin.from('attendance_leave_grants').insert(fresh)
    if (error) return NextResponse.json({ error: error.message }, { status: 500 })
  }
  return NextResponse.json({ ok: true, inserted: fresh.length, skipped: rows.length - fresh.length })
}
