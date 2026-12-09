import { NextRequest, NextResponse } from 'next/server'
import { createAdminClient } from '@/lib/supabase-server'

export const dynamic = 'force-dynamic'

// GET /api/erp-matching/order-search?q=검색어 — 입금 배분에서 기간 밖 · 다른 거래처 주문을 찾는다 (2026-11-04)
// 2026-12-08: 주문번호뿐 아니라 은행 · 지점 · 고객(담당자) 이름으로도 찾는다. 띄어 쓴 낱말은 모두 맞아야 한다(예: "하나 계동").
// 반환: 잔액(청구 금액 − 전체 매칭) 있는 주문. 뷰 v_erp_order_receivable 기준.
export async function GET(req: NextRequest) {
  const admin = createAdminClient()
  const q = (new URL(req.url).searchParams.get('q') ?? '').trim()
  // PostgREST or 필터 문법을 깨는 글자는 뺀다
  const tokens = q.split(/\s+/).map(t => t.replace(/[,()%*\\"]/g, '')).filter(Boolean).slice(0, 5)
  if (tokens.join('').length < 2) return NextResponse.json({ error: '검색어를 2자 이상 입력하세요.' }, { status: 400 })
  let oq = admin.from('erp_orders').select('id, manager_name')
  for (const t of tokens) oq = oq.or(`order_no.ilike.%${t}%,bank_name.ilike.%${t}%,branch_name.ilike.%${t}%,manager_name.ilike.%${t}%`)
  const { data: hits, error: hitErr } = await oq.order('order_date', { ascending: false }).limit(300)
  if (hitErr) return NextResponse.json({ error: hitErr.message }, { status: 500 })
  const manager = new Map<string, string>()
  for (const h of hits ?? []) manager.set(h.id as string, (h.manager_name as string | null) ?? '')
  const ids = Array.from(manager.keys())
  const BASE = 'order_id, order_no, order_date, vendor_id, collect_status, net_sales, matched_all, bank_name, branch_name'
  const all: Record<string, unknown>[] = []
  for (let i = 0; i < ids.length; i += 100) {
    const part = ids.slice(i, i + 100)
    const read = (cols: string) => admin.from('v_erp_order_receivable').select(cols).in('order_id', part)
    let res = await read(`${BASE}, billable`)
    if (res.error) res = await read(BASE)   // 1308 미적용
    if (res.error) return NextResponse.json({ error: res.error.message }, { status: 500 })
    all.push(...((res.data ?? []) as unknown as Record<string, unknown>[]))
  }
  // 잔액 있는 주문만, 최근 것부터 30건
  const data = all
    .filter(r => Number(r.billable ?? r.net_sales ?? 0) - Number(r.matched_all ?? 0) > 0)
    .sort((a, b) => String(b.order_date).localeCompare(String(a.order_date)))
  const total = data.length
  data.splice(30)
  const vendorIds = Array.from(new Set((data ?? []).map(r => r.vendor_id).filter(Boolean))) as string[]
  const vname = new Map<string, string>()
  if (vendorIds.length) {
    const { data: vs } = await admin.from('vendors').select('id, name').in('id', vendorIds)
    for (const v of vs ?? []) vname.set(v.id as string, v.name as string)
  }
  return NextResponse.json({
    total,
    data: (data ?? []).map(r => ({
      manager: manager.get(r.order_id as string) ?? '',
      id: r.order_id, order_no: r.order_no, order_date: r.order_date, vendor_id: r.vendor_id,
      customer_name: [r.bank_name, r.branch_name].filter(Boolean).join(' ') || (r.vendor_id ? vname.get(r.vendor_id as string) ?? '' : ''),
      // 받을 돈 = 청구 금액(선결제 포함, 1308)
      collect_status: r.collect_status, net_amount: Number(r.billable ?? r.net_sales ?? 0),
      allocated: Number(r.matched_all ?? 0), remaining: Math.max(0, (Number(r.billable ?? r.net_sales ?? 0)) - (Number(r.matched_all ?? 0))),
    })),
  })
}
