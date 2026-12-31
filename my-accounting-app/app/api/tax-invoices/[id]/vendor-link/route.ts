import { NextRequest, NextResponse } from 'next/server'
import { createAdminClient } from '@/lib/supabase-server'
import { getCurrentUser } from '@/lib/user-role'
import { applyVendorLink, previewVendorLink } from '@/lib/invoice-vendor-link'

export const dynamic = 'force-dynamic'

// 매출 계산서 거래처 연결 창 (2026-12-31) — lib/invoice-vendor-link.ts
// GET  /api/tax-invoices/:id/vendor-link[?q=검색어]  비슷한 매출처 후보(또는 검색 결과) + 연결하면 기억할 것
// POST /api/tax-invoices/:id/vendor-link  { vendor_id }  이 계산서와 같은 상대처의 미연결 매출 계산서를 연결하고 짝을 기억한다
// 미들웨어: GET = 회계 조회, POST = 회계 수정 권한
export async function GET(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params
  const r = await previewVendorLink(createAdminClient(), id, new URL(req.url).searchParams.get('q') ?? '')
  if ('error' in r) return NextResponse.json({ error: r.error }, { status: r.status })
  return NextResponse.json(r)
}

export async function POST(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params
  const body = await req.json().catch(() => ({})) as { vendor_id?: string }
  if (!body.vendor_id) return NextResponse.json({ error: '연결할 거래처를 골라 주세요.' }, { status: 400 })
  const me = await getCurrentUser()
  const r = await applyVendorLink(createAdminClient(), id, body.vendor_id, { id: me?.employeeId ?? null, name: me?.employeeName ?? null })
  if ('error' in r) return NextResponse.json({ error: r.error }, { status: r.status })
  return NextResponse.json(r)
}
