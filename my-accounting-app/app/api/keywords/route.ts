import { NextRequest, NextResponse } from 'next/server'
import { createAdminClient } from '@/lib/supabase-server'
import { getCurrentUser } from '@/lib/user-role'
import { can } from '@/lib/permissions'
import { editKeyword, loadKeywordAdmin, type KeywordTab } from '@/lib/keyword-admin'
import { countKeywordCandidates, decideKeywordCandidate, loadKeywordCandidates } from '@/lib/keyword-learn.server'

export const dynamic = 'force-dynamic'
export const maxDuration = 60

// 키워드 관리 (2026-11-26) — 점검 · 정리 도구
//   GET   ?tab=bank|invoice                     → 거래처별 키워드 · 걸린 수(최근 6개월) · 겹침 · 의심
//   PATCH { tab, vendor_id, add? | remove? }     → 키워드 추가 · 삭제(점검 · 정리 도구 수정 — 미들웨어가 막는다)
//   GET   ?view=candidates                      → 통장 키워드 학습 후보(429, 2026-12-30)
//   POST  { candidate_id, action: register|discard } → 학습 후보 등록 · 버리기
const tabOf = (v: unknown): KeywordTab | null => (v === 'bank' || v === 'invoice' ? v : null)

export async function GET(req: NextRequest) {
  const me = await getCurrentUser()
  if (!me) return NextResponse.json({ error: '로그인이 필요합니다.' }, { status: 401 })
  const sp = new URL(req.url).searchParams
  const admin = createAdminClient()
  if (sp.get('view') === 'candidates') {
    const c = await loadKeywordCandidates(admin)
    if ('error' in c) return NextResponse.json({ error: c.error }, { status: 500 })
    return NextResponse.json({ ...c, can_edit: can(me, 'tools', 'edit') })
  }
  const tab = tabOf(sp.get('tab')) ?? 'bank'
  const [r, pending] = await Promise.all([loadKeywordAdmin(admin, tab), tab === 'bank' ? countKeywordCandidates(admin) : Promise.resolve(null)])
  if ('error' in r) return NextResponse.json({ error: r.error }, { status: 500 })
  return NextResponse.json({ ...r, candidates_pending: pending, can_edit: can(me, 'tools', 'edit') })
}

export async function POST(req: NextRequest) {
  const body = await req.json().catch(() => ({})) as { candidate_id?: string; action?: string }
  if (!body.candidate_id || (body.action !== 'register' && body.action !== 'discard')) return NextResponse.json({ error: 'candidate_id · action(register|discard)이 필요합니다.' }, { status: 400 })
  const r = await decideKeywordCandidate(createAdminClient(), body.candidate_id, body.action)
  if ('error' in r) return NextResponse.json({ error: r.error }, { status: 400 })
  return NextResponse.json(r)
}

export async function PATCH(req: NextRequest) {
  const body = await req.json().catch(() => ({})) as { tab?: string; vendor_id?: string; add?: string; remove?: string }
  const tab = tabOf(body.tab)
  if (!tab || !body.vendor_id) return NextResponse.json({ error: 'tab · vendor_id가 필요합니다.' }, { status: 400 })
  const r = await editKeyword(createAdminClient(), tab, body.vendor_id, { add: body.add, remove: body.remove })
  if ('error' in r) return NextResponse.json({ error: r.error }, { status: 400 })
  return NextResponse.json(r)
}
