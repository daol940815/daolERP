import { NextResponse } from 'next/server'
import { createAdminClient } from '@/lib/supabase-server'
import { getCurrentUser } from '@/lib/user-role'
import { contactLabel } from '@/lib/contact-label'

export const dynamic = 'force-dynamic'

// 고객 카드 열람 기록 (1315, 2026-12-07) — 계정 관리 화면, 마스터 계정만.
// 누가 · 언제 · 어느 카드(가려진 번호) · 어느 화면에서 전체 번호를 봤는지 최근 300건. 번호 자체는 싣지 않는다.
const SCREEN: Record<string, string> = {
  vendor: '매출처 상세', contact: '담당자 상세', payrecord: '결제 기록(수기결제)', consult: '상담일지', order: '주문서',
  'consult-sheet': '상담일지 출력 양식', 'consult-legacy': '옛 상담일지 결제정보',
}

export async function GET() {
  const me = await getCurrentUser()
  if (!me) return NextResponse.json({ error: '로그인이 필요합니다.' }, { status: 401 })
  if (!me.isMaster) return NextResponse.json({ error: '카드 열람 기록은 마스터 계정만 볼 수 있습니다.' }, { status: 403 })
  const admin = createAdminClient()
  let res = await admin.from('customer_card_views').select('id, card_id, consultation_id, employee_name, screen, viewed_at').order('viewed_at', { ascending: false }).limit(300)
  if (res.error) res = await admin.from('customer_card_views').select('id, card_id, employee_name, screen, viewed_at').order('viewed_at', { ascending: false }).limit(300) as unknown as typeof res
  if (res.error) return NextResponse.json({ rows: [], available: false })
  const views = (res.data ?? []) as { id: string; card_id: string | null; consultation_id?: string | null; employee_name: string | null; screen: string | null; viewed_at: string }[]
  const cardIds = Array.from(new Set(views.map(v => v.card_id).filter((x): x is string => !!x)))
  const cards = new Map<string, { masked: string; label: string | null; vendor_id: string | null; contact_id: string | null }>()
  for (let i = 0; i < cardIds.length; i += 150) {
    const { data } = await admin.from('customer_cards').select('id, card_masked, label, vendor_id, contact_id').in('id', cardIds.slice(i, i + 150))
    for (const c of data ?? []) cards.set(c.id as string, { masked: c.card_masked as string, label: c.label as string | null, vendor_id: c.vendor_id as string | null, contact_id: c.contact_id as string | null })
  }
  const vIds = Array.from(new Set(Array.from(cards.values()).map(c => c.vendor_id).filter((x): x is string => !!x)))
  const cIds = Array.from(new Set(Array.from(cards.values()).map(c => c.contact_id).filter((x): x is string => !!x)))
  const names = new Map<string, string>()
  if (vIds.length) { const { data } = await admin.from('vendors').select('id, name').in('id', vIds.slice(0, 300)); for (const v of data ?? []) names.set(v.id as string, v.name as string) }
  if (cIds.length) { const { data } = await admin.from('contacts').select('id, name').in('id', cIds.slice(0, 300)); for (const c of data ?? []) names.set(c.id as string, contactLabel(c.name as string, null)) }
  return NextResponse.json({
    available: true,
    rows: views.map(v => {
      const c = v.card_id ? cards.get(v.card_id) : null
      return {
        id: v.id, at: v.viewed_at, by: v.employee_name, screen: SCREEN[v.screen ?? ''] ?? v.screen ?? '-',
        card: c ? [c.label, c.masked].filter(Boolean).join(' ') : v.consultation_id ? '옛 상담일지 결제정보(자유 입력)' : '(삭제된 카드)',
        owner: c ? names.get((c.vendor_id ?? c.contact_id) as string) ?? '-' : '-',
      }
    }),
  })
}
