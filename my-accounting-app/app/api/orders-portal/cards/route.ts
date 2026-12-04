import { NextRequest, NextResponse } from 'next/server'
import { createAdminClient } from '@/lib/supabase-server'
import { getCurrentUser } from '@/lib/user-role'
import { CARDS_MIGRATION_HINT, loadFormCards, registerCard } from '@/lib/customer-cards'

export const dynamic = 'force-dynamic'

// 상담일지 · 주문서 · 결제 기록의 카드 칸 (122 2단계, 2026-12-04 — 시안 docs/mockups/카드_이메일_재정립_시안.html 3 · 3-1 탭)
//
// GET ?vendor_id=&contact_id=&include=<이미 연결된 카드 id>
//   고른 지점의 카드 + 고른 고객의 개인 카드(사용 중인 것) · 계산서 이메일 기본값(지점 → 청구처 → 고객) · 사업자등록번호 기본값.
//   번호는 보기 단계에 맞는 것만(none = 이름만).
// POST { action: 'register', owner, owner_id, number, expiry, label, from }
//   새 카드 입력 — 주문 · 상담을 쓰는 사람 누구나(주문 수정 권한, 미들웨어). 번호 비공개 계정도 입력은 되고 저장 뒤에는 보이지 않는다(2026-12-04 결정).
//   지점 것인지 고객 것인지는 입력하는 사람이 고른다.

const noStore = { 'Cache-Control': 'no-store' }

export async function GET(req: NextRequest) {
  const me = await getCurrentUser()
  if (!me) return NextResponse.json({ error: '로그인이 필요합니다.' }, { status: 401 })
  const sp = new URL(req.url).searchParams
  const r = await loadFormCards(createAdminClient(), { vendorId: sp.get('vendor_id') || null, contactId: sp.get('contact_id') || null, includeId: sp.get('include') || null }, me.cardView)
  if ('error' in r) return NextResponse.json({ error: r.error }, { status: 500, headers: noStore })
  return NextResponse.json({ ...r, view: me.cardView, hint: r.ready ? null : CARDS_MIGRATION_HINT }, { headers: noStore })
}

export async function POST(req: NextRequest) {
  const me = await getCurrentUser()
  if (!me) return NextResponse.json({ error: '로그인이 필요합니다.' }, { status: 401 })
  const body = await req.json().catch(() => ({})) as Record<string, unknown>
  const str = (k: string) => (typeof body[k] === 'string' ? (body[k] as string) : '')
  if (body.action !== 'register') return NextResponse.json({ error: '알 수 없는 action' }, { status: 400 })
  const owner = body.owner === 'contact' ? 'contact' : body.owner === 'vendor' ? 'vendor' : null
  if (!owner || !str('owner_id')) return NextResponse.json({ error: '누구 카드인지(지점 · 고객) 골라 주세요.' }, { status: 400 })
  const from = body.from === 'order' ? 'order' : body.from === 'payrecord' ? 'payrecord' : 'consult'
  const r = await registerCard(createAdminClient(), {
    owner, owner_id: str('owner_id'), number: str('number'), expiry: str('expiry'), label: str('label') || null,
    from, confirm_luhn: body.confirm_luhn === true, allow_dup: body.allow_dup === true,
  }, { id: me.employeeId, name: me.employeeName })
  if ('error' in r) return NextResponse.json({ error: r.error }, { status: 400 })
  if ('confirm' in r) return NextResponse.json(r, { status: 409 })
  return NextResponse.json(r)
}
