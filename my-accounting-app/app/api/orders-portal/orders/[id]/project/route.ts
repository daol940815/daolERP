import { NextRequest, NextResponse } from 'next/server'
import { createAdminClient } from '@/lib/supabase-server'
import { getCurrentUser } from '@/lib/user-role'
import { can } from '@/lib/permissions'
import { setOrderProject } from '@/lib/projects-server'

export const dynamic = 'force-dynamic'

// 주문 상세의 "프로젝트" 칸 (1600 2단계 1번) — POST { project_id: string | null }
// 주문 수정 권한자(미들웨어 orders edit). 프로젝트 상세의 원본 연결과 같은 기록(project_links)
export async function POST(req: NextRequest, { params }: { params: { id: string } }) {
  const me = await getCurrentUser()
  if (!me) return NextResponse.json({ error: '로그인이 필요합니다.' }, { status: 401 })
  if (!can(me, 'orders', 'edit')) return NextResponse.json({ error: '프로젝트 지정은 주문 · 발주 수정 권한이 필요합니다. 마스터 계정에 권한을 요청해 주세요.' }, { status: 403 })
  const b = await req.json().catch(() => ({})) as { project_id?: unknown }
  const pid = typeof b.project_id === 'string' && /^[0-9a-f-]{36}$/i.test(b.project_id) ? b.project_id : null
  const r = await setOrderProject(createAdminClient(), params.id, pid, { employeeId: me.employeeId, employeeName: me.employeeName })
  if ('error' in r) return NextResponse.json({ error: r.error }, { status: r.status })
  return NextResponse.json(r)
}
