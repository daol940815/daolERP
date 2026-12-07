import { NextRequest, NextResponse } from 'next/server'
import { createAdminClient } from '@/lib/supabase-server'
import { getCurrentUser } from '@/lib/user-role'
import { can } from '@/lib/permissions'
import { loadStatementBase } from '@/lib/statement-base'
import { cleanLines, MAX_LINES, type StatementLine } from '@/lib/statement-adjust'
import { isMissing520, loadDraft, STATEMENT_520_HINT } from '@/lib/statement-server'
import { mailFromOf, smtpReady } from '@/lib/purchase-orders'

export const dynamic = 'force-dynamic'

// 거래명세서 발행 화면 데이터 (520, 2026-12-07)
// GET → 주문 요약 · 주문 그대로 줄 · 작업 중 줄 · 발송 이력 · 권한
// PUT { lines } → 작업 중 내용 저장(합계가 달라도 저장은 됨 — 내려받기 · 발송만 막는다) / DELETE → 작업 중 내용 지우기(주문 내용으로 되돌리기)
export async function GET(_req: NextRequest, { params }: { params: { id: string } }) {
  const me = await getCurrentUser()
  if (!me) return NextResponse.json({ error: '로그인이 필요합니다.' }, { status: 401 })
  const admin = createAdminClient()
  const base = await loadStatementBase(admin, params.id)
  if ('error' in base) return NextResponse.json({ error: base.error }, { status: base.status })
  const o = base.order
  const draft = await loadDraft(admin, params.id)
  let sends: Record<string, unknown>[] = []
  if (!draft.pending) {
    const { data } = await admin.from('erp_trade_statement_sends')
      .select('id, total_amount, adjusted, to_email, cc, subject, attachment_names, file_name, sent_at, sent_by')
      .eq('order_id', params.id).order('sent_at', { ascending: false }).limit(50)
    const ids = Array.from(new Set((data ?? []).map(s => s.sent_by).filter(Boolean))) as string[]
    const names = new Map<string, string>()
    if (ids.length) {
      const { data: emps } = await admin.from('employees').select('id, name').in('id', ids)
      for (const e of emps ?? []) names.set(e.id as string, e.name as string)
    }
    sends = (data ?? []).map(s => ({ ...s, sent_by_name: s.sent_by ? names.get(s.sent_by as string) ?? null : null }))
  }
  // 면세 품명 추천(나안, 2026-12-07) — 최근 발송 이력(모든 주문)에서 면세로 보낸 품명, 많이 쓴 순
  let exemptNames: { name: string; count: number }[] = []
  if (!draft.pending) {
    const { data: recent } = await admin.from('erp_trade_statement_sends')
      .select('lines').order('sent_at', { ascending: false }).limit(300)
    const cnt = new Map<string, number>()
    for (const r of recent ?? []) {
      for (const l of ((r.lines ?? []) as { item_name?: string; tax?: string }[])) {
        const n = String(l.item_name ?? '').trim()
        if (n && l.tax === 'exempt') cnt.set(n, (cnt.get(n) ?? 0) + 1)
      }
    }
    exemptNames = Array.from(cnt, ([name, count]) => ({ name, count })).sort((a, b) => b.count - a.count || a.name.localeCompare(b.name, 'ko')).slice(0, 30)
  }
  return NextResponse.json({
    order: {
      id: o.id, order_no: o.order_no, order_date: o.order_date, bank_name: o.bank_name, branch_name: o.branch_name,
      manager_name: o.manager_name, contact_phone: base.head.phone, invoice_email: (o.invoice_email as string | null) ?? null, canceled: !!o.canceled_at,
    },
    base_lines: base.lines,
    total: base.total,
    draft_lines: draft.lines,
    draft_updated_at: draft.updated_at,
    sends,
    exempt_names: exemptNames,
    can_edit: can(me, 'orders', 'edit') && !o.canceled_at,
    smtp_ready: smtpReady('sales'),
    mail_from: mailFromOf('sales'),   // 매출처 메일 계정(daol45) — 없으면 발송 막고 내려받기만
    me_name: me.employeeName,
    migration_pending: draft.pending,
    migration_hint: draft.pending ? STATEMENT_520_HINT : null,
  })
}

export async function PUT(req: NextRequest, { params }: { params: { id: string } }) {
  const me = await getCurrentUser()
  if (!me) return NextResponse.json({ error: '로그인이 필요합니다.' }, { status: 401 })
  const body = await req.json().catch(() => null) as { lines?: StatementLine[] } | null
  if (!body || !Array.isArray(body.lines)) return NextResponse.json({ error: '저장할 내용이 없습니다.' }, { status: 400 })
  if (body.lines.length > MAX_LINES) return NextResponse.json({ error: `줄은 ${MAX_LINES}개까지입니다.` }, { status: 400 })
  const admin = createAdminClient()
  const { data: ord } = await admin.from('erp_orders').select('id, canceled_at').eq('id', params.id).maybeSingle()
  if (!ord) return NextResponse.json({ error: '주문을 찾을 수 없습니다.' }, { status: 404 })
  if (ord.canceled_at) return NextResponse.json({ error: '취소된 주문은 거래명세서를 발행할 수 없습니다.' }, { status: 400 })
  const { error } = await admin.from('erp_trade_statement_drafts').upsert({
    order_id: params.id, lines: cleanLines(body.lines), updated_by: me.employeeId, updated_at: new Date().toISOString(),
  })
  if (error) return NextResponse.json({ error: isMissing520(error.message) ? STATEMENT_520_HINT : error.message }, { status: 500 })
  return NextResponse.json({ ok: true })
}

export async function DELETE(_req: NextRequest, { params }: { params: { id: string } }) {
  const me = await getCurrentUser()
  if (!me) return NextResponse.json({ error: '로그인이 필요합니다.' }, { status: 401 })
  const admin = createAdminClient()
  const { error } = await admin.from('erp_trade_statement_drafts').delete().eq('order_id', params.id)
  if (error && !isMissing520(error.message)) return NextResponse.json({ error: error.message }, { status: 500 })
  return NextResponse.json({ ok: true })
}
