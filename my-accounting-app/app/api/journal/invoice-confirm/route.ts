import { NextRequest, NextResponse } from 'next/server'
import { createAdminClient, createClient } from '@/lib/supabase-server'
import { getCurrentUser } from '@/lib/user-role'
import { can } from '@/lib/permissions'
import { loadAutoConfirmTargets, reconcileInvoiceLinked } from '@/lib/journal/bank-invoice-confirm'

export const dynamic = 'force-dynamic'
export const maxDuration = 300

// 계산서 대금 입금 · 출금의 계정 자동 확정 — 기존분 정리 (1319, 2026-12-09 사용자 승인)
//   새로 붙이는 내역은 붙이는 순간 확정된다. 이미 계산서에 붙어 있는데 계정이 없는 내역은 여기서 목록을 보고 한 번에 확정한다.
//   GET  → 대상 목록(full = 전액 계산서 대금 → 외상매출금 · 미지급금으로 확정 / part = 일부 → 나머지 계정을 사람이 지정)
//   POST { ids } → 고른 full 대상만 확정 · 분개 전기, 실행 뒤 남은 건수로 검증. 결산 · 세무 자료 수정 권한.
const DENY = '계정 확정 · 분개 전기는 결산 · 세무 자료 수정 권한이 필요합니다. 경영지원팀 오철준 대리 또는 ERP 담당에게 요청해주세요.'

export async function GET() {
  const me = await getCurrentUser()
  if (!me) return NextResponse.json({ error: '로그인이 필요합니다.' }, { status: 401 })
  const r = await loadAutoConfirmTargets(createAdminClient())
  if ('error' in r) return NextResponse.json({ error: r.error }, { status: 500 })
  return NextResponse.json({ targets: r.data, ready: r.ready, can_edit: can(me, 'closing', 'edit') })
}

export async function POST(req: NextRequest) {
  const me = await getCurrentUser()
  if (!me) return NextResponse.json({ error: '로그인이 필요합니다.' }, { status: 401 })
  if (!can(me, 'closing', 'edit')) return NextResponse.json({ error: DENY }, { status: 403 })
  const body = await req.json().catch(() => ({})) as { ids?: string[] }
  const admin = createAdminClient()
  const cur = await loadAutoConfirmTargets(admin)
  if ('error' in cur) return NextResponse.json({ error: cur.error }, { status: 500 })
  if (!cur.ready) return NextResponse.json({ error: '1319 마이그레이션(계산서 대금 자동 확정)이 아직 적용되지 않았습니다. SQL 편집기에서 실행해주세요.' }, { status: 400 })
  const allowed = new Set(cur.data.filter(t => t.kind === 'full').map(t => t.id))
  const ids = Array.from(new Set(Array.isArray(body.ids) ? body.ids : [])).filter(id => allowed.has(id))
  if (!ids.length) return NextResponse.json({ error: '확정할 내역을 고르세요.' }, { status: 400 })
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  const confirmed: string[] = []
  for (let i = 0; i < ids.length; i += 100) {
    const r = await reconcileInvoiceLinked(admin, ids.slice(i, i + 100), { autoConfirm: true, userId: user?.id ?? null })
    confirmed.push(...r.confirmed)
  }
  const after = await loadAutoConfirmTargets(admin)
  const left = 'error' in after ? -1 : after.data.filter(t => t.kind === 'full' && ids.includes(t.id)).length
  return NextResponse.json({ ok: true, requested: ids.length, confirmed: confirmed.length, remaining: left })
}
