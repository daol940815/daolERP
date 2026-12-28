import { NextRequest, NextResponse } from 'next/server'
import { createAdminClient } from '@/lib/supabase-server'
import { getCurrentUser } from '@/lib/user-role'
import { can } from '@/lib/permissions'
import { ensureAlias } from '@/lib/orders-portal'
import { loadPurchaseVendorPicks } from '@/lib/purchase-vendor-check'
import { createPurchaseVendor, type PurchaseVendorBody } from '@/lib/purchase-vendor-create'
import type { PurchaseVendorPick } from '@/lib/purchase-vendor-pick'

export const dynamic = 'force-dynamic'

// 매입처 칸 목록 · 등록 (2026-12-28 사용자 결정 — 주문서 · 상담일지 · 품목 등록에서 목록에 없는 매입처는 등록해야 저장)
// GET  → { vendors: PurchaseVendorPick[], can_register }
// POST { name, purchase_kind(partner · retail 필수), contact_name?, contact_phone?, email?, biz_number?, force? } → { pick } 또는 { needs_confirm, candidates }
// POST { use_vendor_id, purchase_kind? } → 이미 있는 거래처(매출처 포함)를 매입처로 쓰기 → { pick }
// 권한: 영업 · 주문 수정(미들웨어) — 매출처 등록(/api/orders-portal/masters)과 같은 기준. 아르바이트는 거래처를 등록할 수 없다.

const isParttime = (me: { employmentType?: string | null }) => me.employmentType === 'parttime'

export async function GET() {
  const me = await getCurrentUser()
  if (!me) return NextResponse.json({ error: '로그인이 필요합니다.' }, { status: 401 })
  const r = await loadPurchaseVendorPicks(createAdminClient())
  if ('error' in r) return NextResponse.json({ error: r.error }, { status: 500 })
  return NextResponse.json({ vendors: r.data, can_register: can(me, 'orders', 'edit') && !isParttime(me) })
}

export async function POST(req: NextRequest) {
  const me = await getCurrentUser()
  if (!me) return NextResponse.json({ error: '로그인이 필요합니다.' }, { status: 401 })
  if (isParttime(me)) {
    return NextResponse.json({ error: '아르바이트 계정은 매입처를 등록할 수 없습니다. 담당 직원에게 요청하세요.' }, { status: 403 })
  }
  const admin = createAdminClient()
  const b = await req.json().catch(() => ({})) as PurchaseVendorBody & { name?: string; use_vendor_id?: string }
  const kindOk = b.purchase_kind === 'partner' || b.purchase_kind === 'retail'

  const respond = async (vendorId: string, reused: boolean) => {
    const { data: v } = await admin.from('vendors').select('id, name, purchase_kind').eq('id', vendorId).maybeSingle()
    if (!v) return NextResponse.json({ error: '등록한 매입처를 찾을 수 없습니다.' }, { status: 500 })
    // 별칭까지 바로 연결 — 같은 이름으로 적힌 지난 주문의 매입도 이 매입처로 잡힌다
    const aliasId = await ensureAlias(admin, 'purchase', v.name as string, v.id as string)
    const { data: al } = aliasId ? await admin.from('erp_vendor_aliases').select('vendor_id').eq('id', aliasId).maybeSingle() : { data: null }
    if (al?.vendor_id !== v.id) {
      return NextResponse.json({ error: `'${v.name}' 이름이 다른 매입처에 연결돼 있습니다. 매입처 연결 키워드에서 확인해 주세요.` }, { status: 409 })
    }
    const pick: PurchaseVendorPick = { name: v.name as string, vendor_id: v.id as string, vendor_name: v.name as string, kind: v.purchase_kind as string | null }
    return NextResponse.json({ ok: true, reused, pick })
  }

  if (b.use_vendor_id) {
    const { data: v } = await admin.from('vendors').select('id, name, type, is_active, status').eq('id', b.use_vendor_id).maybeSingle()
    if (!v || v.status === 'merged') return NextResponse.json({ error: '거래처를 찾을 수 없습니다.' }, { status: 404 })
    if (v.is_active === false) {
      return NextResponse.json({ error: `'${v.name}'은(는) 사용하지 않는 거래처로 표시돼 있습니다. 매입처 관리 담당에게 다시 쓰도록 요청해 주세요.` }, { status: 409 })
    }
    if (v.type === 'customer') {
      if (!kindOk) return NextResponse.json({ error: '매출처로만 있던 곳입니다. 구분(상품 매입처 · 별도 구매처)을 고른 뒤 눌러 주세요.' }, { status: 400 })
      const { error } = await admin.from('vendors').update({ type: 'both', purchase_kind: b.purchase_kind }).eq('id', v.id)
      if (error) return NextResponse.json({ error: error.message }, { status: 500 })
    }
    return respond(v.id as string, true)
  }

  if (!b.name?.trim()) return NextResponse.json({ error: '매입처 이름을 적어 주세요.' }, { status: 400 })
  if (!kindOk) return NextResponse.json({ error: '구분을 골라 주세요(상품 매입처 · 별도 구매처).' }, { status: 400 })
  const r = await createPurchaseVendor(admin, {
    group_name: b.name, purchase_kind: b.purchase_kind, contact_name: b.contact_name, contact_phone: b.contact_phone,
    email: b.email, biz_number: b.biz_number, force: b.force === true,
  }, { picker: true })
  const made = r.json.vendor as { id: string } | undefined
  if (r.status !== 200 || !made) return NextResponse.json(r.json, { status: r.status })
  return respond(made.id, r.json.reused === true)
}
