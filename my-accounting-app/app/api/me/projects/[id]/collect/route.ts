import { NextResponse } from 'next/server'
import { createAdminClient } from '@/lib/supabase-server'
import { getCurrentUser } from '@/lib/user-role'
import { can } from '@/lib/permissions'
import { loadReceivableMap } from '@/lib/orders-portal-list'
import { loadPayStateMap } from '@/lib/pay-state-server'
import { inChunks } from '@/lib/projects-server'

export const dynamic = 'force-dynamic'

// 프로젝트 상세 › 수금 현황 (시안 docs/mockups/프로젝트_유형_명단_시안.html 5절, 마이그레이션 없음)
// 이 프로젝트에 연결된 주문을 매출처(지점)별로 묶어 청구 금액 · 받은 돈 · 미수 · 결제 상태 · 최근 결제 안내를 보여 준다.
// 숫자는 기존 계산 그대로 — 청구 금액 · 미수 = loadReceivableMap(v_erp_order_receivable), 결제 상태 = loadPayStateMap(lib/pay-state.ts).
// 여기서 입력하지 않는다(결제 기록 = 주문 상세, 확정 = 결제 확인, 연락 기록 = 결제 확인 › 결제 안내 대상).
// 금액 정보라 주문 · 발주 조회 권한자만(2026-12-10 사용자 "제안대로").

const UUID_RE = /^[0-9a-f-]{36}$/i

export async function GET(_req: Request, { params }: { params: { id: string } }) {
  const me = await getCurrentUser()
  if (!me) return NextResponse.json({ error: '로그인이 필요합니다.' }, { status: 401 })
  if (!UUID_RE.test(params.id)) return NextResponse.json({ error: '잘못된 주소입니다.' }, { status: 400 })
  if (!me.isMaster && !can(me, 'orders', 'view')) {
    return NextResponse.json({ error: '수금 현황은 주문 · 발주 조회 권한이 있어야 볼 수 있습니다. 권한은 계정 관리 담당(마스터)에게 요청해 주세요.' }, { status: 403 })
  }
  const admin = createAdminClient()
  const { data: links } = await admin.from('project_links').select('source_id').eq('project_id', params.id).eq('source_type', 'order')
  const ids = (links ?? []).map(l => l.source_id as string)
  if (!ids.length) return NextResponse.json({ orders: [], groups: [], myVendorIds: [] })

  const orders = await inChunks(ids, async part => ((await admin.from('erp_orders')
    .select('id, order_no, order_date, bank_name, branch_name, customer_alias_id, canceled_at').in('id', part)).data ?? []) as
    { id: string; order_no: string; order_date: string | null; bank_name: string | null; branch_name: string | null; customer_alias_id: string | null; canceled_at: string | null }[])
  const live = orders.filter(o => !o.canceled_at)
  const recv = await loadReceivableMap(admin, live.map(o => o.id))
  const pay = await loadPayStateMap(admin, live.map(o => ({ id: o.id, canceled: false })), recv)

  const aliasIds = Array.from(new Set(live.map(o => o.customer_alias_id).filter((x): x is string => !!x)))
  const aliases = await inChunks(aliasIds, async part => ((await admin.from('erp_vendor_aliases').select('id, vendor_id').in('id', part)).data ?? []) as { id: string; vendor_id: string | null }[])
  const vOfAlias = new Map(aliases.map(a => [a.id, a.vendor_id]))
  const vendorIds = Array.from(new Set(aliases.map(a => a.vendor_id).filter((x): x is string => !!x)))
  const [vends, staff, contacts, mine] = await Promise.all([
    inChunks(vendorIds, async part => ((await admin.from('vendors').select('id, name').in('id', part)).data ?? []) as { id: string; name: string }[]),
    inChunks(vendorIds, async part => ((await admin.from('vendor_staff').select('vendor_id, employee_id, is_primary, employees(name)').in('vendor_id', part).is('ended_at', null)).data ?? []) as unknown as
      { vendor_id: string; employee_id: string; is_primary: boolean; employees: { name: string } | null }[]),
    inChunks(live.map(o => o.id), async part => {
      const r = await admin.from('order_payment_contacts').select('order_id, contact_date, method, memo, created_by_name').in('order_id', part).order('contact_date', { ascending: false })
      return r.error ? [] : ((r.data ?? []) as { order_id: string; contact_date: string; method: string; memo: string | null; created_by_name: string | null }[])
    }),
    me.employeeId ? admin.from('vendor_staff').select('vendor_id').eq('employee_id', me.employeeId).is('ended_at', null) : Promise.resolve({ data: [] }),
  ])
  const vName = new Map(vends.map(v => [v.id, v.name]))
  const METHOD: Record<string, string> = { phone: '전화', sms: '문자', email: '메일', visit: '방문', etc: '기타' }

  const rows = live.map(o => {
    const r = recv?.get(o.id)
    const billable = r?.billable ?? r?.net_sales ?? 0
    const outstanding = Math.max(0, r?.outstanding ?? 0)
    const ps = pay.get(o.id)
    const vid = o.customer_alias_id ? vOfAlias.get(o.customer_alias_id) ?? null : null
    const lc = contacts.find(c => c.order_id === o.id) ?? null
    return {
      id: o.id, order_no: o.order_no, order_date: o.order_date,
      vendor_id: vid, vendor_name: (vid ? vName.get(vid) : null) ?? ([o.bank_name, o.branch_name].filter(Boolean).join(' ') || '(매출처 없음)'),
      billable, received: Math.max(0, billable - outstanding), outstanding,
      pending: ps ? Math.max(0, ps.recorded - ps.matched) : 0,
      stage: ps?.stage ?? null,
      last_contact: lc ? `${lc.contact_date.slice(5)} ${METHOD[lc.method] ?? ''}${lc.created_by_name ? ` · ${lc.created_by_name}` : ''}` : null,
    }
  })
  const staffOf = (vid: string | null) => !vid ? [] : staff.filter(s => s.vendor_id === vid).sort((a, b) => Number(b.is_primary) - Number(a.is_primary)).map(s => s.employees?.name ?? '').filter(Boolean)

  return NextResponse.json({
    orders: rows,
    staff: Object.fromEntries(Array.from(new Set(rows.map(r => r.vendor_id).filter((x): x is string => !!x))).map(v => [v, staffOf(v)])),
    myVendorIds: ((mine.data ?? []) as { vendor_id: string }[]).map(x => x.vendor_id),
    canceled: orders.length - live.length,
  })
}
