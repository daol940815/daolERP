import { NextRequest, NextResponse } from 'next/server'
import { createAdminClient } from '@/lib/supabase-server'
import { getCurrentUser } from '@/lib/user-role'
import { loadStatementBase } from '@/lib/statement-base'
import { cleanLines, validateLines, type StatementLine } from '@/lib/statement-adjust'
import { fileResponse, isStatementFormat, statementFile } from '@/lib/statement-server'

export const dynamic = 'force-dynamic'

// 조정한 내용으로 거래명세서 파일 (POST { lines, format: 'xlsx' | 'pdf' }) — 합계가 주문 금액과 같을 때만 (2026-12-07 사용자 결정)
export async function POST(req: NextRequest, { params }: { params: { id: string } }) {
  const me = await getCurrentUser()
  if (!me) return NextResponse.json({ error: '로그인이 필요합니다.' }, { status: 401 })
  const body = await req.json().catch(() => null) as { lines?: StatementLine[]; format?: string } | null
  const admin = createAdminClient()
  const base = await loadStatementBase(admin, params.id)
  if ('error' in base) return NextResponse.json({ error: base.error }, { status: base.status })
  const bad = validateLines(body?.lines, base.total)
  if (bad) return NextResponse.json({ error: bad }, { status: 400 })
  const { buf, filename } = await statementFile(base, cleanLines(body!.lines!), isStatementFormat(body?.format) ? body!.format : 'xlsx')
  return fileResponse(buf, filename)
}
