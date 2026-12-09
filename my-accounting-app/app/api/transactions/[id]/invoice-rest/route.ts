import { NextRequest, NextResponse } from 'next/server'
import { createAdminClient } from '@/lib/supabase-server'
import { createClient } from '@/lib/supabase-server'
import { getCurrentUser } from '@/lib/user-role'
import { confirmInvoiceRest, loadInvoiceRest } from '@/lib/journal/bank-invoice-confirm'

export const dynamic = 'force-dynamic'

// 계산서 대금이 통장 입금 · 출금의 일부일 때 — 나머지 금액의 계정을 사람이 고른다 (1319, 2026-12-09 사용자 결정)
//   GET  → 이 내역의 계산서 몫 · 나머지 금액(지정이 필요 없으면 rest: null)
//   POST { account_id } → 확정 계정 = 나머지용. 분개는 계산서 몫(외상매출금 · 미지급금) + 나머지(고른 계정)로 나뉜다.
// 권한: 회계 원본 수정(미들웨어 — /api/transactions, GET 외 = 수정).
export async function GET(_req: NextRequest, { params }: { params: { id: string } }) {
  const me = await getCurrentUser()
  if (!me) return NextResponse.json({ error: '로그인이 필요합니다.' }, { status: 401 })
  const rest = (await loadInvoiceRest(createAdminClient(), [params.id]))[0] ?? null
  return NextResponse.json({ rest })
}

export async function POST(req: NextRequest, { params }: { params: { id: string } }) {
  const me = await getCurrentUser()
  if (!me) return NextResponse.json({ error: '로그인이 필요합니다.' }, { status: 401 })
  const body = await req.json().catch(() => ({})) as { account_id?: string }
  if (!body.account_id) return NextResponse.json({ error: '나머지 금액의 계정과목을 고르세요.' }, { status: 400 })
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  const r = await confirmInvoiceRest(createAdminClient(), params.id, body.account_id, user?.id ?? null)
  if ('error' in r) return NextResponse.json({ error: r.error }, { status: 400 })
  return NextResponse.json(r)
}
