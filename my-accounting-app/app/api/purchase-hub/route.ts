import { NextRequest, NextResponse } from 'next/server'
import { createAdminClient } from '@/lib/supabase-server'
import { buildPurchaseHubList } from '@/lib/purchase-hub'
import { createPurchaseVendor, type PurchaseVendorBody } from '@/lib/purchase-vendor-create'

export const dynamic = 'force-dynamic'
export const maxDuration = 300

// GET /api/purchase-hub?from=YYYY-MM-DD&to=YYYY-MM-DD
// 매입처 허브 목록 — 기간 매입·지급·미지급 잔액·담당·상태
export async function GET(req: NextRequest) {
  const admin = createAdminClient()
  const sp = new URL(req.url).searchParams
  const result = await buildPurchaseHubList(admin, sp.get('from'), sp.get('to'))
  if ('error' in result) return NextResponse.json({ error: result.error }, { status: 500 })
  return NextResponse.json(result)
}

// POST /api/purchase-hub — 신규 매입처 등록 (2026-08-14 사용자 결정)
// 매출처 등록(orders-portal/masters create_sales_vendor)과 같은 모양:
//   업체명(필수) + 지점명 + 담당자명·연락처·직함, 나머지는 전부 선택.
//   지점명을 적으면 업체(vendor_groups) 아래 지점(vendors)으로 만든다.
// 중복 방지(vendors는 매출처와 공유 마스터 — 롯데쇼핑 5분할 사례):
//   · 사업자번호가 같으면 즉시 거부
//   · 이름이 정규화 기준 완전히 같으면 조용히 기존 거래처를 재사용 (직원 손을 덜기 위해)
//   · 비슷하기만 하면 후보를 보여주고 확인받은 뒤에만 새로 만든다
// 등록 즉시 사용 가능하다 — 별도 승인 단계를 두지 않는다.
export async function POST(req: NextRequest) {
  const body = await req.json().catch(() => ({})) as PurchaseVendorBody
  const r = await createPurchaseVendor(createAdminClient(), body)
  return NextResponse.json(r.json, { status: r.status })
}
