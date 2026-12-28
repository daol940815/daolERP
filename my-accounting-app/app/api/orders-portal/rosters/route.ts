import { NextRequest, NextResponse } from 'next/server'
import { createAdminClient } from '@/lib/supabase-server'
import { getCurrentUser } from '@/lib/user-role'
import {
  ROSTER_712_HINT, ROSTER_BUCKET, ROSTER_MAX_BYTES, ROSTER_MAX_ROWS, ROSTER_MIGRATION_HINT, is712Missing, isRosterMissing,
  parseRosterWorkbook, type RosterItemCandidate, type RosterRowInput,
  without712,
} from '@/lib/delivery-roster'
import {
  docSenderName, ensureRoster, findRoster, replaceLineFile, replaceLineRows, rosterCandidates,
} from '@/lib/delivery-roster-server'
import { COMPANY_NAME } from '@/lib/po-form'
import { is714Missing, without714 } from '@/lib/delivery-roster'
import { keepSenderPhone } from '@/lib/roster-sender'

export const dynamic = 'force-dynamic'
export const maxDuration = 60

// 배송명단 (707 → 712 품목 줄 단위)
// GET  ?consultation_id=… | ?order_id=…  → { roster, rows, files, doc_sender }
//      상담 기준 = 명단 전체(주문에 넘어간 줄 포함 — order_id 로 구분), 주문 기준 = 그 주문에 연결된 줄만
// POST FormData — 세 가지
//   1) parse_only=1 + file (+ line)            → 저장 없이 읽기만 (저장 전 상담 · 주문: 화면에 잡아 두었다가 문서 저장 때 함께 저장)
//   2) line(JSON) + file 그리고/또는 rows_json  → 그 품목 줄의 명단만 교체 (+ 원본 파일 보관). replace_ids = 함께 바꿀 옛 명단 줄 id
//   3) file 만                                  → 여러 품목 한 번에 올리기: 제품명으로 품목 줄을 찾아 연결, 이 화면의 명단 전체 교체
// 권한: 조회 = 주문 그룹 조회(미들웨어), 업로드 = 수정(미들웨어).

type Row = Record<string, unknown>
const t = (v: unknown) => { const s = String(v ?? '').trim(); return s || null }

export async function GET(req: NextRequest) {
  const me = await getCurrentUser()
  if (!me) return NextResponse.json({ error: '로그인이 필요합니다.' }, { status: 401 })
  const admin = createAdminClient()
  const sp = req.nextUrl.searchParams
  const consultationId = sp.get('consultation_id')
  const orderId = consultationId ? null : sp.get('order_id')
  if (!consultationId && !orderId) return NextResponse.json({ error: 'consultation_id 또는 order_id가 필요합니다.' }, { status: 400 })

  const { roster, error } = await findRoster(admin, { consultationId, orderId })
  if (error) {
    if (isRosterMissing(error.message)) return NextResponse.json({ roster: null, rows: [], files: [], hint: ROSTER_MIGRATION_HINT })
    return NextResponse.json({ error: error.message }, { status: 500 })
  }
  const docSender = await docSenderName(admin, { consultationId, orderId })
  if (!roster) return NextResponse.json({ roster: null, rows: [], files: [], doc_sender: docSender })

  let q = admin.from('erp_delivery_roster_rows').select('*').eq('roster_id', roster.id as string).order('seq')
  if (orderId) q = q.eq('order_id', orderId)
  const { data: rows, error: rErr } = await q.limit(5000)
  if (rErr) return NextResponse.json({ error: rErr.message }, { status: 500 })

  let fq = admin.from('erp_delivery_roster_files').select('id, line_key, order_id, file_name, created_at, uploaded_by')
    .eq('roster_id', roster.id as string).order('created_at')
  if (orderId) fq = fq.eq('order_id', orderId)
  const fRes = await fq
  const files = (fRes.error ? [] : (fRes.data ?? [])) as Row[]
  const empIds = Array.from(new Set([roster.uploaded_by, ...files.map(f => f.uploaded_by)].filter(Boolean) as string[]))
  const { data: emps } = empIds.length ? await admin.from('employees').select('id, name').in('id', empIds) : { data: [] }
  const nameOf = new Map(((emps ?? []) as Row[]).map(e => [String(e.id), String(e.name ?? '')]))
  return NextResponse.json({
    roster: { ...roster, uploader_name: roster.uploaded_by ? nameOf.get(String(roster.uploaded_by)) ?? null : null },
    rows: rows ?? [],
    files: files.map(f => ({ ...f, uploader_name: f.uploaded_by ? nameOf.get(String(f.uploaded_by)) ?? null : null })),
    doc_sender: docSender,
    ...(fRes.error && is712Missing(fRes.error.message) ? { hint: ROSTER_712_HINT } : {}),
  })
}

// 화면이 보낸 줄 정리 — 칸 이름만 골라 받는다
function cleanRows(raw: unknown, line: RosterItemCandidate | null): RosterRowInput[] {
  if (!Array.isArray(raw)) return []
  return raw.slice(0, ROSTER_MAX_ROWS).map((r: Row, i) => {
    const qty = Math.round(Number(r.quantity))
    return {
      seq: i + 1,
      recipient_name: t(r.recipient_name), phone: t(r.phone), zip: t(r.zip), addr1: t(r.addr1), addr2: t(r.addr2),
      item_name_raw: t(r.item_name_raw),
      product_id: line?.product_id ?? null, item_code: line?.item_code ?? null, item_name: line?.item_name ?? null,
      line_key: line?.line_key ?? null,
      quantity: Number.isFinite(qty) && qty > 0 ? qty : 1,
      memo: t(r.memo), sender_name: t(r.sender_name), sender_phone: keepSenderPhone(r.sender_phone),
    }
  }).filter(r => r.recipient_name || r.addr1 || r.phone)
}

function parseLine(raw: unknown): RosterItemCandidate | null {
  if (!raw) return null
  try {
    const l = JSON.parse(String(raw)) as Row
    const key = t(l.line_key)
    if (!key || !/^[0-9a-f-]{36}$/i.test(key) || !t(l.item_name)) return null
    return {
      line_key: key, product_id: t(l.product_id), item_code: t(l.item_code), item_name: String(l.item_name).trim(),
      option: t(l.option), order_kind: t(l.order_kind), quantity: Number(l.quantity ?? 0) || 0,
    }
  } catch { return null }
}

async function storeOriginal(admin: ReturnType<typeof createAdminClient>, owner: string, file: File, buf: Buffer) {
  const safeName = file.name.replace(/[/\\]/g, '_')
  const ext = (safeName.match(/\.[A-Za-z0-9]+$/)?.[0] ?? '.xlsx').toLowerCase()
  const path = `${owner}/${Date.now()}_roster${ext}`   // Storage 키는 ASCII만 (한글 파일명은 DB에 보존)
  const { error } = await admin.storage.from(ROSTER_BUCKET).upload(path, buf, { contentType: file.type || 'application/octet-stream' })
  return error ? { error: error.message } : { path, safeName }
}

export async function POST(req: NextRequest) {
  const me = await getCurrentUser()
  if (!me) return NextResponse.json({ error: '로그인이 필요합니다.' }, { status: 401 })
  const admin = createAdminClient()

  const fd = await req.formData().catch(() => null)
  const file = fd?.get('file') as File | null
  const consultationId = String(fd?.get('consultation_id') ?? '') || null
  const orderId = consultationId ? null : String(fd?.get('order_id') ?? '') || null
  const line = parseLine(fd?.get('line'))
  const rowsJson = fd?.get('rows_json')
  const screenSender = fd?.has('doc_sender') ? String(fd.get('doc_sender') ?? '').trim() || null : undefined   // 화면의 보내는분 명의
  if (file && file.size > ROSTER_MAX_BYTES) return NextResponse.json({ error: '파일이 5MB를 넘습니다.' }, { status: 400 })
  const buf = file ? Buffer.from(await file.arrayBuffer()) : null

  // 1) 읽기만
  if (fd?.get('parse_only')) {
    if (!buf) return NextResponse.json({ error: '파일이 없습니다.' }, { status: 400 })
    const parsed = parseRosterWorkbook(buf, { line, companyName: COMPANY_NAME, docSender: screenSender ?? null })
    if ('error' in parsed) return NextResponse.json({ error: parsed.error }, { status: 400 })
    return NextResponse.json({ ok: true, ...parsed })
  }

  if (!consultationId && !orderId) return NextResponse.json({ error: '상담 또는 주문을 먼저 저장한 뒤 명단을 올려주세요.' }, { status: 400 })
  const key = { consultationId, orderId }
  const senderNow = screenSender !== undefined ? screenSender : await docSenderName(admin, key)

  // 2) 품목 줄 명단 교체
  if (line) {
    let rows: RosterRowInput[]
    let skipped = 0
    let nameMismatch: string[] = []
    if (rowsJson != null) {
      let raw: unknown = []
      try { raw = JSON.parse(String(rowsJson)) } catch { return NextResponse.json({ error: '명단 줄 형식이 올바르지 않습니다.' }, { status: 400 }) }
      rows = cleanRows(raw, line)
    } else {
      if (!buf) return NextResponse.json({ error: '파일이 없습니다.' }, { status: 400 })
      const parsed = parseRosterWorkbook(buf, { line, companyName: COMPANY_NAME, docSender: senderNow })
      if ('error' in parsed) return NextResponse.json({ error: parsed.error }, { status: 400 })
      rows = parsed.rows; skipped = parsed.skipped; nameMismatch = parsed.name_mismatch
    }
    const head = await ensureRoster(admin, key, me.employeeId)
    if ('error' in head) {
      return NextResponse.json({ error: isRosterMissing(head.error) ? ROSTER_MIGRATION_HINT : head.error }, { status: 500 })
    }
    const rosterId = String(head.roster.id)
    // 옛 명단(줄 번호 없음)에서 이 품목 줄로 보이던 줄 — 화면이 함께 고쳐 보냈으면 지우고 새 줄로 바꾼다
    try {
      const ids = (JSON.parse(String(fd?.get('replace_ids') ?? '[]')) as unknown[]).map(String).filter(x => /^[0-9a-f-]{36}$/i.test(x))
      for (let i = 0; i < ids.length; i += 150) {
        await admin.from('erp_delivery_roster_rows').delete().eq('roster_id', rosterId).in('id', ids.slice(i, i + 150))
      }
    } catch { /* 형식이 틀리면 무시 */ }
    const err = await replaceLineRows(admin, { rosterId, lineKey: line.line_key!, orderId, rows })
    if (err) return NextResponse.json({ error: is712Missing(err) ? ROSTER_712_HINT : `명단 저장 실패: ${err}` }, { status: 500 })
    if (file && buf) {
      const st = await storeOriginal(admin, (consultationId ?? orderId)!, file, buf)
      if ('error' in st) return NextResponse.json({ ok: true, row_count: rows.length, skipped, name_mismatch: nameMismatch, warning: `명단은 저장했지만 원본 보관 실패: ${st.error}` })
      const fErr = await replaceLineFile(admin, { rosterId, lineKey: line.line_key!, orderId, fileName: st.safeName, path: st.path, employeeId: me.employeeId })
      if (fErr) await admin.storage.from(ROSTER_BUCKET).remove([st.path])
    }
    await admin.from('erp_delivery_rosters').update({ updated_at: new Date().toISOString() }).eq('id', rosterId)
    return NextResponse.json({ ok: true, row_count: rows.length, skipped, name_mismatch: nameMismatch })
  }

  // 3) 여러 품목 한 번에 올리기 — 제품명으로 품목 줄 연결, 이 화면의 명단 전체 교체
  if (!file || !buf) return NextResponse.json({ error: '파일이 없습니다.' }, { status: 400 })
  const cands = await rosterCandidates(admin, key)
  const parsed = parseRosterWorkbook(buf, { cands, companyName: COMPANY_NAME, docSender: senderNow })
  if ('error' in parsed) return NextResponse.json({ error: parsed.error }, { status: 400 })
  const head = await ensureRoster(admin, key, me.employeeId)
  if ('error' in head) return NextResponse.json({ error: isRosterMissing(head.error) ? ROSTER_MIGRATION_HINT : head.error }, { status: 500 })
  const rosterId = String(head.roster.id)

  let del = admin.from('erp_delivery_roster_rows').delete().eq('roster_id', rosterId)
  del = orderId ? del.eq('order_id', orderId) : del.is('order_id', null)
  const { error: dErr } = await del
  if (dErr) return NextResponse.json({ error: dErr.message }, { status: 500 })
  const payload = parsed.rows.map(r => ({ ...r, id: undefined, roster_id: rosterId, order_id: orderId }))
  for (let i = 0; i < payload.length; i += 500) {
    let { error } = await admin.from('erp_delivery_roster_rows').insert(payload.slice(i, i + 500))
    if (error && is714Missing(error.message)) {
      // 714 미적용 — 발송인 연락처 없이 다시
      ;({ error } = await admin.from('erp_delivery_roster_rows').insert(payload.slice(i, i + 500).map(r => without714(r))))
    }
    if (error && is712Missing(error.message)) {
      // 712 미적용 — 품목 줄 번호 · 발송인 없이 (707 방식)
      ;({ error } = await admin.from('erp_delivery_roster_rows').insert(
        payload.slice(i, i + 500).map(r => without712(r))))
    }
    if (error) return NextResponse.json({ error: `명단 저장 실패: ${error.message}` }, { status: 500 })
  }
  const st = await storeOriginal(admin, (consultationId ?? orderId)!, file, buf)
  if (!('error' in st)) {
    if (head.roster.storage_path) await admin.storage.from(ROSTER_BUCKET).remove([String(head.roster.storage_path)])
    await admin.from('erp_delivery_rosters').update({
      file_name: st.safeName, storage_path: st.path, uploaded_by: me.employeeId, updated_at: new Date().toISOString(),
    }).eq('id', rosterId)
  }
  return NextResponse.json({
    ok: true, row_count: parsed.rows.length, skipped: parsed.skipped,
    unlinked: parsed.rows.filter(r => !r.line_key && !r.item_name).length,
  })
}
