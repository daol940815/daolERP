import { NextRequest, NextResponse } from 'next/server'
import { getAttendanceEmployee } from '@/lib/attendance-employee.server'
import { kstToday } from '@/lib/attendance'
import { loadPeriodBalances } from '@/lib/leave-balance.server'
import { nextPeriod, baseRate, periodLabel, PERIOD_KIND_LABEL } from '@/lib/leave-period'

export const dynamic = 'force-dynamic'

// 내 연차 잔여 (207 · 209) — 연차 내역의 내 연차 줄 · 휴가 신청 창의 잔여 표시 · 초과 경고용. 전원(API_OWNERS: /api/attendance → my).
// 2027-01-01부터 입사일 기준 — 잔여는 오늘이 속한 산정 기간(전환 기간 · 기념일 기간) 기준. 그 전은 회계연도.
// 대상이 아니면(그 기간 부여 없음) managed=false — 화면은 잔여 줄을 숨긴다.
// ?date=YYYY-MM-DD (2026-12-30) — 그 날이 속한 기간의 잔여. 휴가 신청 창이 휴가 시작일 기준으로 부른다(연말에 1월 휴가를 신청하면 2027 전환 기간 잔여).
export async function GET(req: NextRequest) {
  const ctx = await getAttendanceEmployee()
  if ('error' in ctx) return NextResponse.json({ error: ctx.error }, { status: ctx.status })
  const { employeeId, admin } = ctx
  const today = kstToday()
  const { data: emp } = await admin.from('employees').select('hire_date').eq('id', employeeId).maybeSingle()
  const hire = (emp?.hire_date as string | null) ?? null
  const qd = req.nextUrl.searchParams.get('date')
  const asOf = qd && /^\d{4}-\d{2}-\d{2}$/.test(qd) ? qd : today
  const r = await loadPeriodBalances(admin, new Map([[employeeId, hire]]), asOf)
  if (!r.ready) return NextResponse.json({ ready: false, year: Number(today.slice(0, 4)) })
  const pb = r.map.get(employeeId)!
  const np = nextPeriod(hire, pb.period)
  // 본인 부여 내역(유효분, 지금 기간) — 내 대시보드 › 내 연차 탭 (2026-12-07). 본인 것만이라 사유까지 싣는다
  const grants = pb.grants.filter(g => g.status === 'active')
    .map(g => ({ id: g.id, kind: g.kind, days: g.days, grant_date: g.grant_date, reason: g.reason }))
    .sort((a, b) => a.grant_date.localeCompare(b.grant_date))
  return NextResponse.json({
    ready: true, year: Number(pb.period.start.slice(0, 4)), managed: pb.managed, balance: pb.balance, grants,
    asOf, period: { ...pb.period, label: periodLabel(pb.period), kindLabel: PERIOD_KIND_LABEL[pb.period.kind], daysLeft: Math.round((Date.parse(pb.period.end) - Date.parse(today)) / 86400_000) },
    // 다음 기간 기본 일수 안내 (입사일 기준 기념일 · 2027-01-01 이후만)
    next: hire && np.kind === 'anniv' ? { start: np.start, days: baseRate(np.years), years: np.years } : null,
  })
}
