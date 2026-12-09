import { NextRequest, NextResponse } from 'next/server'
import { createAdminClient } from '@/lib/supabase-server'
import { getCurrentUser } from '@/lib/user-role'
import { loadStatementBase } from '@/lib/statement-base'
import { fileResponse, isStatementFormat, statementFile } from '@/lib/statement-server'

export const dynamic = 'force-dynamic'

// 거래명세서 엑셀 — 주문 그대로(조정 없음). 실무자 양식, 단가는 할인 반영가, 배송비는 '택배비' 줄 (lib/statement-base.ts).
// 단가 조정 · 품명 변경 · 메일 발송은 발행 화면 /orders/[id]/statement (2026-12-07, 520).
export async function GET(req: NextRequest, { params }: { params: { id: string } }) {
  const me = await getCurrentUser()
  if (!me) return NextResponse.json({ error: '로그인이 필요합니다.' }, { status: 401 })
  const admin = createAdminClient()
  const base = await loadStatementBase(admin, params.id)
  if ('error' in base) return NextResponse.json({ error: base.error }, { status: base.status })
  const fmt = req.nextUrl.searchParams.get('format')   // ?format=pdf → PDF (2026-12-07)
  const { buf, filename } = await statementFile(base, base.lines, isStatementFormat(fmt) ? fmt : 'xlsx')
  return fileResponse(buf, filename)
}
