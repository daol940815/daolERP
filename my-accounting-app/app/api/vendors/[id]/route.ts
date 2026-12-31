import { NextRequest, NextResponse } from 'next/server'
import { createAdminClient } from '@/lib/supabase-server'
import { bankKeywordsColumnExists } from '@/lib/vendor-keywords.server'
import { keepEndedContactTrace, loadEmptyLabels, loadEndedContacts, removeEmptyLabels, vendorLinkedCounts, type EmptyLabel, type EndedContact } from '@/lib/vendor-delete-guard'

const VENDOR_FIELDS = 'id, name, biz_number, type, contact_name, contact_phone, email, note, match_aliases, card_numbers, ledger_balance, ledger_balance_updated_at, is_active, created_at, updated_at'
// 423(통장 키워드) 실행 전에는 컬럼이 없어 select가 통째로 실패하므로 프로브 뒤에만 붙인다
const fieldsFor = (hasBank: boolean): string => hasBank ? `${VENDOR_FIELDS}, bank_keywords` : VENDOR_FIELDS

// GET /api/vendors/:id
export async function GET(
  _req: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  const admin = createAdminClient()
  const { id } = await params
  const hasBank = await bankKeywordsColumnExists(admin)

  const { data, error } = await admin
    .from('vendors')
    .select(fieldsFor(hasBank))
    .eq('id', id)
    .single()

  if (error) return NextResponse.json({ error: error.message }, { status: 404 })

  return NextResponse.json({ data })
}

// PATCH /api/vendors/:id — 거래처 정보 수정
export async function PATCH(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  const admin = createAdminClient()
  const { id } = await params
  const body = await req.json() as {
    name?: string; biz_number?: string | null; type?: string; is_active?: boolean
    contact_name?: string | null; contact_phone?: string | null; email?: string | null; note?: string | null
    match_aliases?: string[]; card_numbers?: string[]
    bank_keywords?: string[]          // 통장 키워드 (423) — 계산서 키워드(match_aliases)와 별개
    ledger_balance?: number | null
    uses_custom_po?: boolean; po_use_sale_price?: boolean   // 발주 관련 플래그 (507·509)
  }

  const updates: Record<string, unknown> = {}
  if (body.name          !== undefined) updates.name          = body.name.trim()
  if (body.biz_number    !== undefined) updates.biz_number    = body.biz_number?.trim()    || null
  if (body.type          !== undefined) updates.type          = body.type
  if (body.is_active     !== undefined) updates.is_active     = body.is_active
  if (body.contact_name  !== undefined) updates.contact_name  = body.contact_name?.trim()  || null
  if (body.contact_phone !== undefined) updates.contact_phone = body.contact_phone?.trim() || null
  if (body.email         !== undefined) updates.email         = body.email?.trim()         || null
  if (body.note          !== undefined) updates.note          = body.note?.trim()          || null
  if (body.match_aliases !== undefined) updates.match_aliases = clean(body.match_aliases)
  if (body.card_numbers  !== undefined) updates.card_numbers  = body.card_numbers
  const hasBank = await bankKeywordsColumnExists(admin)
  // 통장 키워드: 다른 거래처가 같은 키워드를 가지면 자동 연결이 둘 다 건너뛰므로 저장은 하되 경고를 돌려준다
  const warnings: string[] = []
  if (body.bank_keywords !== undefined) {
    if (!hasBank) return NextResponse.json({ error: '통장 키워드 칸이 아직 없습니다 — 마이그레이션 423을 먼저 실행하세요.' }, { status: 400 })
    const kws = clean(body.bank_keywords)
    updates.bank_keywords = kws
    for (const kw of kws) {
      const dup = await admin.from('vendors').select('id, name').contains('bank_keywords', [kw]).neq('id', id).neq('status', 'merged').limit(3)
      if (!dup.error && dup.data?.length) warnings.push(`"${kw}" — ${dup.data.map(d => d.name).join(', ')}에도 있음 (자동 연결은 둘 다 건너뜀)`)
    }
  }
  if (body.uses_custom_po    !== undefined) updates.uses_custom_po    = body.uses_custom_po
  if (body.po_use_sale_price !== undefined) updates.po_use_sale_price = body.po_use_sale_price
  // 거래처원장 잔액은 거래처가 통보할 때마다 사람이 수기로 갱신하는 값 — 입력 시점을 갱신일자로 기록
  if (body.ledger_balance !== undefined) {
    updates.ledger_balance             = body.ledger_balance
    updates.ledger_balance_updated_at  = body.ledger_balance == null ? null : new Date().toISOString().slice(0, 10)
  }

  if (!Object.keys(updates).length) {
    return NextResponse.json({ error: '업데이트할 항목이 없습니다.' }, { status: 400 })
  }

  const { data, error } = await admin
    .from('vendors')
    .update(updates)
    .eq('id', id)
    .select(fieldsFor(hasBank))
    .single()

  if (error) return NextResponse.json({ error: error.message }, { status: 500 })

  return NextResponse.json({ data, warnings })
}

const clean = (arr: string[]) => Array.from(new Set(arr.map(s => String(s).trim()).filter(s => s.length >= 1)))

// DELETE /api/vendors/:id
export async function DELETE(
  _req: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  const admin = createAdminClient()
  const { id } = await params

  // 매출처(customer · both)는 연결된 데이터가 있으면 지우지 않는다(2026-12-17 — 매출처 관리의 삭제와 같은 기준).
  // vendors 삭제는 담당자 배정을 함께 지우고 주문 · 상담 · 별칭의 연결을 비운다. 매입처(vendor)는 지금 동작 그대로.
  let emptyLabels: EmptyLabel[] = []   // 주문 없는 주문 표기 — 매출처와 함께 지운다(2026-12-31, 매출처 관리의 삭제와 같게)
  {
    const { data: v } = await admin.from('vendors').select('type').eq('id', id).maybeSingle()
    if (v && (v.type === 'customer' || v.type === 'both')) {
      let linked: Record<string, number>
      try { linked = await vendorLinkedCounts(admin, id); emptyLabels = await loadEmptyLabels(admin, id) }
      catch (e) { return NextResponse.json({ error: e instanceof Error ? e.message : '연결 검사 실패' }, { status: 500 }) }
      if (Object.keys(linked).length) {
        const summary = Object.entries(linked).map(([k, n]) => `${k} ${n}건`).join(' · ')
        return NextResponse.json({ error: `연결된 데이터가 있어 삭제할 수 없습니다(${summary}). 비활성 처리를 쓰거나, 같은 곳이 둘이면 매출처 관리에서 합치기를 쓰세요.`, linked }, { status: 409 })
      }
    }
  }
  // 거래처 삭제 시 연결된 transactions.vendor_id / tax_invoices.vendor_id 는 ON DELETE SET NULL 로 자동 처리
  // 끝난 거래처 담당자 소속은 함께 지워진다 — 지운 뒤 고객 메모에 이전 소속을 남긴다(매출처 관리의 삭제와 같게, 2026-12-29)
  const { data: v0 } = await admin.from('vendors').select('name, type').eq('id', id).maybeSingle()
  const ended: EndedContact[] = v0 && (v0.type === 'customer' || v0.type === 'both') ? await loadEndedContacts(admin, id) : []
  const { error } = await admin.from('vendors').delete().eq('id', id)

  if (error) return NextResponse.json({ error: error.message }, { status: 500 })
  if (ended.length) await keepEndedContactTrace(admin, (v0?.name as string | undefined) ?? '', ended)
  if (emptyLabels.length) await removeEmptyLabels(admin, emptyLabels)

  return NextResponse.json({ success: true })
}
