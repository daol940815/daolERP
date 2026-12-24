import { NextRequest, NextResponse } from 'next/server'
import { createAdminClient } from '@/lib/supabase-server'
import { hasHandlingBranchColumn } from '@/lib/tx-kind'
import { fillBranchFromFileRows } from '@/lib/upload-branch'
import type { ParsedRow } from '@/types/upload'

export const dynamic = 'force-dynamic'
export const maxDuration = 120

// POST /api/upload/fill-branch — 통합계좌 파일에서 "이미 올라온 마지막 거래일 이후만"으로 보내지 않은 기존 행의 처리점만 채운다(2026-12-15).
// 행을 새로 넣지 않는다 — 계좌 · 일자 · 시각 · 입금 · 출금 · 잔액 · 적요가 모두 같은 기존 행 중 처리점이 비어 있는 것만.
export async function POST(req: NextRequest) {
  const body = await req.json().catch(() => null) as { rows?: ParsedRow[] } | null
  const rows = (body?.rows ?? []).filter(r => r?.handling_branch)
  if (!rows.length) return NextResponse.json({ filled: 0 })
  const admin = createAdminClient()
  if (!(await hasHandlingBranchColumn(admin))) return NextResponse.json({ filled: 0 })
  const filled = await fillBranchFromFileRows(admin, rows).catch(() => 0)
  return NextResponse.json({ filled })
}
