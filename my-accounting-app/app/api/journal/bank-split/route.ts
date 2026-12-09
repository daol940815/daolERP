import { NextRequest, NextResponse } from 'next/server'
import { createAdminClient } from '@/lib/supabase-server'
import { getCurrentUser } from '@/lib/user-role'
import { can } from '@/lib/permissions'
import { loadSplitTargets, resyncSplitTargets } from '@/lib/journal/bank-resync'

export const dynamic = 'force-dynamic'
export const maxDuration = 120

// 통장 분개 금액 분할의 기존분 정리 (2026-12-09 사용자 승인)
//   GET  → 저장된 분개가 새 규칙(계산서 몫 = 외상매출금 회수)과 다른 입금 목록 + 바뀌기 전 · 후 분개(미리보기, 저장 없음)
//   POST { ids } → 고른 입금만 다시 전기하고 검증 결과를 돌려준다. 결산 · 세무 자료 수정 권한.
const DENY = '분개 다시 전기는 결산 · 세무 자료 수정 권한이 필요합니다. 경영지원팀 오철준 대리 또는 ERP 담당에게 요청해주세요.'

export async function GET() {
  const me = await getCurrentUser()
  if (!me) return NextResponse.json({ error: '로그인이 필요합니다.' }, { status: 401 })
  const r = await loadSplitTargets(createAdminClient())
  if ('error' in r) return NextResponse.json({ error: r.error }, { status: 500 })
  return NextResponse.json({ targets: r.data, can_edit: can(me, 'closing', 'edit') })
}

export async function POST(req: NextRequest) {
  const me = await getCurrentUser()
  if (!me) return NextResponse.json({ error: '로그인이 필요합니다.' }, { status: 401 })
  if (!can(me, 'closing', 'edit')) return NextResponse.json({ error: DENY }, { status: 403 })
  const body = await req.json().catch(() => ({})) as { ids?: string[] }
  const r = await resyncSplitTargets(createAdminClient(), Array.isArray(body.ids) ? body.ids : [])
  if ('error' in r) return NextResponse.json({ error: r.error }, { status: 400 })
  return NextResponse.json(r)
}
