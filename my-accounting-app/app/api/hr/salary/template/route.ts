import { NextRequest, NextResponse } from 'next/server'
import { createAdminClient } from '@/lib/supabase-server'
import { getCurrentUser } from '@/lib/user-role'
import { kstToday } from '@/lib/attendance'
import { buildPayTemplate } from '@/lib/pay-template'
import { isMissing212, loadPayEmployees, loadTerms, MIGRATION_HINT_212, SALARY_DENIED, salaryAccess } from '@/lib/dc-pension.server'

export const dynamic = 'force-dynamic'

// 급여 표 양식 내려받기 (2026-12-21 사용자 요청 — 회사 급여 표는 임시 허가 대외비라 계속 쓸 수 없음 → ERP 양식으로 대신)
// 모양은 회사 급여 표를 따른다: 위 줄 연도(병합) · 머리줄 '이름 · 직위 · 입사일 · 월급 · 기타' + 마지막 해 구성(기본급 · 비과세 · 성과급) + 숨은 관리 키.
// 칸마다 그 해 1월 1일(입사한 해는 입사일)에 적용되던 월급을 미리 채운다. 해 중간 변경은 '기타'에 글로 보여 준다(양식은 연도당 1칸).
// 같은 파일을 급여 이력 탭 [급여 표 올리기]로 올리면 바뀐 칸만 추가 · 금액 다름으로 잡힌다(lib/pay-table-upload.ts).
// GET ?from=YYYY&to=YYYY&gone=1 — 급여 열람 + 인사 · 총무 조회 권한자만(금액이 들어간 파일).

export async function GET(req: NextRequest) {
  const me = await getCurrentUser()
  if (!me) return NextResponse.json({ error: '로그인이 필요합니다.' }, { status: 401 })
  if (!salaryAccess(me).view) return NextResponse.json({ error: SALARY_DENIED }, { status: 403 })
  const admin = createAdminClient()
  const today = kstToday()
  const thisYear = Number(today.slice(0, 4))
  const sp = req.nextUrl.searchParams
  const gone = sp.get('gone') === '1'

  const emps = (await loadPayEmployees(admin)).filter(e => gone || e.is_active)
  const t = await loadTerms(admin)
  if (t.error) return NextResponse.json({ error: isMissing212(t.error) ? MIGRATION_HINT_212 : t.error }, { status: isMissing212(t.error) ? 409 : 500 })

  const firstTermYear = Array.from(t.map.values()).flat().reduce((m, x) => Math.min(m, Number(x.effective_from.slice(0, 4))), thisYear)
  let from = Number(sp.get('from')) || Math.min(firstTermYear, thisYear - 2)
  let to = Number(sp.get('to')) || thisYear
  from = Math.max(2000, Math.min(from, thisYear + 1)); to = Math.max(from, Math.min(to, thisYear + 1))
  if (to - from > 14) from = to - 14
  const years = Array.from({ length: to - from + 1 }, (_, i) => from + i)

  const wb = buildPayTemplate({ emps, terms: t.map, years, today })
  const buf = await wb.xlsx.writeBuffer()
  const fileName = `급여표_${from}-${to}_${today}.xlsx`
  return new NextResponse(Buffer.from(buf as ArrayBuffer), {
    headers: {
      'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      'Content-Disposition': `attachment; filename*=UTF-8''${encodeURIComponent(fileName)}`,
      'Cache-Control': 'no-store',
    },
  })
}
