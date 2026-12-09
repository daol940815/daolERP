import { NextRequest, NextResponse } from 'next/server'
import { createAdminClient } from '@/lib/supabase-server'
import { getCurrentUser } from '@/lib/user-role'
import { can } from '@/lib/permissions'
import { markInvoiceRemainder } from '@/lib/payment-invoice-prior'

export const dynamic = 'force-dynamic'

// 계산서 연결 창 — 주문에 연결하고 남는 계산서 금액을 "신규 ERP 이전 주문분"으로 표시 (1316 구조, 2026-12-08) — 수금 · 정산 작업 수정 권한자
//   POST { items: [{ invoice_id, amount }], reason: { code, text }, memo }   연결을 저장한 뒤에 부른다. amount = 화면이 본 남는 금액(서버가 다시 계산해 다르면 거부)
const DENY = '이전 주문분 표시는 수금 · 정산 작업 수정 권한이 필요합니다. 경영지원팀 오철준 대리 또는 ERP 담당에게 요청해주세요.'

export async function POST(req: NextRequest) {
  const me = await getCurrentUser()
  if (!me) return NextResponse.json({ error: '로그인이 필요합니다.' }, { status: 401 })
  if (!can(me, 'collections', 'edit')) return NextResponse.json({ error: DENY }, { status: 403 })
  const b = await req.json().catch(() => ({})) as { items?: { invoice_id?: string; amount?: number }[]; reason?: unknown; memo?: string }
  const items = (b.items ?? []).filter(i => i.invoice_id && Number(i.amount) > 0).slice(0, 20)
  if (!items.length) return NextResponse.json({ error: '표시할 계산서가 없습니다.' }, { status: 400 })
  const admin = createAdminClient()
  const editor = { employeeId: me.employeeId, employeeName: me.employeeName }
  let amount = 0, count = 0
  const errors: string[] = []
  for (const it of items) {
    const r = await markInvoiceRemainder(admin, it.invoice_id!, Number(it.amount), b.reason, b.memo, editor)
    if ('error' in r) errors.push(r.error); else { amount += r.amount; count++ }
  }
  if (!count) return NextResponse.json({ error: errors[0] ?? '표시하지 못했습니다.' }, { status: 400 })
  return NextResponse.json({ ok: true, count, amount, errors })
}
