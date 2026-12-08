import { NextRequest, NextResponse } from 'next/server'
import { createAdminClient } from '@/lib/supabase-server'
import { getCurrentUser } from '@/lib/user-role'
import { can } from '@/lib/permissions'
import {
  CARDS_MIGRATION_HINT, listContactCards, listVendorCards, registerCard, removeVirtualCard, revealCard, setCardActive, setInvoiceEmail, updateCard,
} from '@/lib/customer-cards'

export const dynamic = 'force-dynamic'

// 고객 카드 목록 · 계산서 이메일 (122, 2026-12-04 — 시안 docs/mockups/카드_이메일_재정립_시안.html)
//
// GET ?vendor_id=   매출처 상세: 지점 카드 + 이 지점 고객의 카드 + 가려진 번호만 있는 줄, 계산서 이메일, 청구처
// GET ?contact_id=  고객(담당자) 상세: 그 고객의 카드
// GET ?reveal=<카드 id>&screen=  전체 번호 · 유효기간 (보기 단계 '전체' 계정만, 열람 기록 남김)
// POST { action }   register · update · set_active · remove_virtual · set_invoice_email — 거래처 관리 수정 권한(미들웨어)
//
// 번호는 보기 단계에 맞는 것만 내려보낸다(none = 번호 없음). 응답은 캐시하지 않는다.

const noStore = { 'Cache-Control': 'no-store' }

export async function GET(req: NextRequest) {
  const me = await getCurrentUser()
  if (!me) return NextResponse.json({ error: '로그인이 필요합니다.' }, { status: 401 })
  const admin = createAdminClient()
  const sp = new URL(req.url).searchParams
  const actor = { id: me.employeeId, name: me.employeeName }

  const revealId = sp.get('reveal')
  if (revealId) {
    if (me.cardView !== 'full') {
      return NextResponse.json({ error: '카드번호 전체 보기 권한이 없습니다 — 계정 관리의 "카드 정보 보기"가 \'전체\'인 계정만 볼 수 있습니다. 마스터 계정에 요청하세요.' }, { status: 403, headers: noStore })
    }
    // 이번 결제용 임시 카드(1318)는 카드 목록에서 전체 보기를 하지 않는다 — 결제 기록에서만
    const r = await revealCard(admin, revealId, actor, sp.get('screen') ?? 'vendor', { noTemp: true })
    if ('error' in r) return NextResponse.json({ error: r.error }, { status: 400, headers: noStore })
    return NextResponse.json(r, { headers: noStore })
  }

  const canEdit = can(me, 'customers', 'edit')
  const vendorId = sp.get('vendor_id')
  if (vendorId) {
    const r = await listVendorCards(admin, vendorId, me.cardView)
    if ('error' in r) return NextResponse.json({ error: r.error }, { status: 500, headers: noStore })
    return NextResponse.json({ ...r, view: me.cardView, can_edit: canEdit, hint: r.ready ? null : CARDS_MIGRATION_HINT }, { headers: noStore })
  }
  const contactId = sp.get('contact_id')
  if (contactId) {
    const r = await listContactCards(admin, contactId, me.cardView)
    if ('error' in r) return NextResponse.json({ error: r.error }, { status: 500, headers: noStore })
    return NextResponse.json({ ...r, view: me.cardView, can_edit: canEdit, hint: r.ready ? null : CARDS_MIGRATION_HINT }, { headers: noStore })
  }
  return NextResponse.json({ error: 'vendor_id 또는 contact_id가 필요합니다.' }, { status: 400 })
}

export async function POST(req: NextRequest) {
  const me = await getCurrentUser()
  if (!me) return NextResponse.json({ error: '로그인이 필요합니다.' }, { status: 401 })
  const admin = createAdminClient()
  const body = await req.json().catch(() => ({})) as Record<string, unknown>
  const actor = { id: me.employeeId, name: me.employeeName }
  const str = (k: string) => (typeof body[k] === 'string' ? (body[k] as string) : '')

  switch (body.action) {
    case 'register': {
      const owner = body.owner === 'contact' ? 'contact' : body.owner === 'vendor' ? 'vendor' : null
      if (!owner || !str('owner_id')) return NextResponse.json({ error: '누구 카드인지(지점 · 고객) 골라 주세요.' }, { status: 400 })
      const r = await registerCard(admin, {
        owner, owner_id: str('owner_id'), number: str('number'), expiry: str('expiry'), label: str('label') || null,
        from: body.from === 'contact' ? 'contact' : 'vendor', confirm_luhn: body.confirm_luhn === true, allow_dup: body.allow_dup === true, consent: body.consent === true,
      }, actor)
      if ('error' in r) return NextResponse.json({ error: r.error }, { status: 400 })
      if ('confirm' in r) return NextResponse.json(r, { status: 409 })
      return NextResponse.json(r)
    }
    case 'update': {
      const r = await updateCard(admin, str('id'), {
        ...('label' in body ? { label: str('label') } : {}),
        ...(str('expiry') ? { expiry: str('expiry') } : {}),
        ...(body.owner === 'vendor' || body.owner === 'contact' ? { owner: body.owner, owner_id: str('owner_id') } : {}),
      }, actor)
      return 'error' in r ? NextResponse.json({ error: r.error }, { status: 400 }) : NextResponse.json(r)
    }
    case 'set_active': {
      const r = await setCardActive(admin, str('id'), body.active === true, actor)
      return 'error' in r ? NextResponse.json({ error: r.error }, { status: 400 }) : NextResponse.json(r)
    }
    case 'remove_virtual': {
      const r = await removeVirtualCard(admin, str('vendor_id'), str('vkey'))
      return 'error' in r ? NextResponse.json({ error: r.error }, { status: 400 }) : NextResponse.json(r)
    }
    case 'set_invoice_email': {
      const r = await setInvoiceEmail(admin, str('vendor_id'), str('email'))
      return 'error' in r ? NextResponse.json({ error: r.error }, { status: 400 }) : NextResponse.json(r)
    }
    default:
      return NextResponse.json({ error: '알 수 없는 action' }, { status: 400 })
  }
}
