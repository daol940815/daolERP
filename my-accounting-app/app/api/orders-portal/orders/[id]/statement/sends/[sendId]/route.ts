import { NextRequest, NextResponse } from 'next/server'
import { createAdminClient } from '@/lib/supabase-server'
import { getCurrentUser } from '@/lib/user-role'
import { loadStatementBase } from '@/lib/statement-base'
import type { StatementLine } from '@/lib/statement-adjust'
import { fileResponse, isStatementFormat, statementFile } from '@/lib/statement-server'

export const dynamic = 'force-dynamic'

// 그때 보낸 거래명세서 다시 받기 — 기록된 줄로 다시 만든다(파일은 저장하지 않음, 520)
export async function GET(req: NextRequest, { params }: { params: { id: string; sendId: string } }) {
  const me = await getCurrentUser()
  if (!me) return NextResponse.json({ error: '로그인이 필요합니다.' }, { status: 401 })
  const admin = createAdminClient()
  const { data: s } = await admin.from('erp_trade_statement_sends').select('order_id, lines, file_name')
    .eq('id', params.sendId).eq('order_id', params.id).maybeSingle()
  if (!s) return NextResponse.json({ error: '발송 기록을 찾을 수 없습니다.' }, { status: 404 })
  const base = await loadStatementBase(admin, params.id)
  if ('error' in base) return NextResponse.json({ error: base.error }, { status: base.status })
  // ?format=pdf|xlsx — 없으면 그때 보낸 자동 첨부 형식(첫 파일 이름의 확장자), 그것도 없으면 엑셀
  const fmtQ = req.nextUrl.searchParams.get('format')
  const sentNames = String(s.file_name ?? '').split(',').map(x => x.trim()).filter(Boolean)
  const fmt = isStatementFormat(fmtQ) ? fmtQ : /\.pdf$/i.test(sentNames[0] ?? '') ? 'pdf' : 'xlsx'
  const { buf, filename } = await statementFile(base, s.lines as StatementLine[], fmt)
  const sameExt = sentNames.find(n => n.toLowerCase().endsWith(`.${fmt}`))
  return fileResponse(buf, sameExt ?? filename)
}
