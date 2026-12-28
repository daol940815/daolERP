import { NextRequest, NextResponse } from 'next/server'
import { createAdminClient } from '@/lib/supabase-server'
import { syncTransactionPaymentEntry } from '@/lib/vendor-ledger'
import { syncTransactionJournal } from '@/lib/journal/bank-posting'
import { computeVendorSuggestions } from '@/lib/tx-vendor-suggest'

export const dynamic = 'force-dynamic'
export const maxDuration = 300

// 통장 내역 거래처 추천 · 연결 (2026-12-21 개편 — lib/tx-vendor-suggest.ts, 시안 방식 A)
// GET  /api/transactions/match-vendors[?log=<upload_log_id>]
//      → 거래처 없는 거래를 표기별로 묶은 추천(확실 · 고르기 · 못 찾음 · 연결 불필요). 저장 없음.
//        log 를 주면 그 업로드로 들어온 거래만(업로드 결과의 추천 건수용).
// POST { links: [{ tx_ids: string[], vendor_id: string }] }
//      → 사람이 체크 · 고른 것만 연결. 거래처가 비어 있는 거래에만 쓴다(이미 붙은 값은 덮어쓰지 않는다).
//        매입처 지급 원장을 맞추고, 확정된 거래면 분개 줄의 거래처도 맞춘다(거래처 칸을 직접 고쳤을 때와 같은 처리).
export async function GET(req: NextRequest) {
  const log = new URL(req.url).searchParams.get('log')
  const r = await computeVendorSuggestions(createAdminClient(), { uploadLogId: log })
  if ('error' in r) return NextResponse.json({ error: r.error }, { status: 500 })
  return NextResponse.json(r)
}

export async function POST(req: NextRequest) {
  const admin = createAdminClient()
  const body = await req.json().catch(() => ({})) as { links?: { tx_ids?: string[]; vendor_id?: string }[] }
  const links = (body.links ?? []).filter(l => l?.vendor_id && Array.isArray(l.tx_ids) && l.tx_ids.length)
  if (!links.length) return NextResponse.json({ error: '연결할 거래가 없습니다.' }, { status: 400 })

  // 거래처 확인 — 사용 중인 거래처만
  const vIds = Array.from(new Set(links.map(l => l.vendor_id!)))
  const okVendor = new Set<string>()
  for (let i = 0; i < vIds.length; i += 150) {
    const { data, error } = await admin.from('vendors').select('id').eq('is_active', true).eq('status', 'active').in('id', vIds.slice(i, i + 150))
    if (error) return NextResponse.json({ error: error.message }, { status: 500 })
    for (const v of data ?? []) okVendor.add(v.id as string)
  }

  let matched = 0, skipped = 0
  for (const l of links) {
    if (!okVendor.has(l.vendor_id!)) { skipped += l.tx_ids!.length; continue }
    const ids = Array.from(new Set(l.tx_ids!))
    for (let i = 0; i < ids.length; i += 100) {
      // 거래처가 비어 있고 이체가 아닌 거래만 — 미리보기 뒤에 바뀐 거래는 자동으로 빠진다
      const { data: rows, error } = await admin.from('transactions').update({ vendor_id: l.vendor_id })
        .in('id', ids.slice(i, i + 100)).is('vendor_id', null).is('transfer_pair_id', null)
        .select('id, amount_out, tx_date, description, status')
      if (error) return NextResponse.json({ error: error.message, matched }, { status: 500 })
      for (const t of rows ?? []) {
        await syncTransactionPaymentEntry(admin, {
          transactionId: t.id as string, prevVendorId: null, newVendorId: l.vendor_id!,
          amountOut: (t.amount_out as number | null) ?? 0, txDate: t.tx_date as string, description: (t.description as string | null) || null,
        })
        if (t.status === 'confirmed') await syncTransactionJournal(admin, t.id as string).catch(() => null)   // 분개 줄 거래처 맞춤
        matched++
      }
      skipped += ids.slice(i, i + 100).length - (rows?.length ?? 0)
    }
  }
  return NextResponse.json({ matched, skipped })
}
