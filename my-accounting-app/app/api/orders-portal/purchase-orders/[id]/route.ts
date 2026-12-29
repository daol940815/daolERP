import { parseEmailList } from '@/lib/email-list'
import { NextRequest, NextResponse } from 'next/server'
import { isRequestPo } from '@/lib/order-method-server'
import { REQUEST_PO_EMAIL } from '@/lib/order-method'
import { createAdminClient } from '@/lib/supabase-server'
import { getCurrentUser } from '@/lib/user-role'
import type { SupabaseClient } from '@supabase/supabase-js'
import { buildPoExcel, sendPoMail, smtpReady } from '@/lib/purchase-orders'
import { fillMailTemplate, poMailVars, poShippingLines } from '@/lib/po-form'
import { findCustomPoForm } from '@/lib/custom-po'
import { loadUnsentRevisions } from '@/lib/po-revise'
import { replyPromptAfterSend } from '@/lib/order-reply-prompt'
import { loadResendNote, loadRevisions } from '@/lib/po-revise'
import { loadPo, currentStaff, assembleForm, formExtraOf, one, poFileNameFor } from '@/lib/po-assemble'
import { activeVendorForm, draftVendorForm, buildWithVendorForm, recordFormUsed } from '@/lib/po-vendor-form-server'

export const dynamic = 'force-dynamic'

// 발주서 1건 — 조회(?excel=1 = 엑셀 다운로드, 업체 양식이면 X-Po-Warnings 헤더) / 발송·취소 처리. 전 직원 사용 가능
// (2026-08-13 사용자 결정: 매입가 전 직원 공개).
// PATCH { action: 'send_email' | 'manual_sent' | 'cancel' | 'update', ... }
//  - send_email: { to? } — 엑셀 첨부 메일 발송 (성공·실패 이력 보존)
//  - manual_sent: 자체 양식 등 수동 발송 완료 기록
//  - cancel: 발주 취소 — 품목은 미발주로 복귀 (이력은 보존)
//  - update: { delivery_note?, email_to? } — 발송 전 내용 보정

// 발주서 파일 만들기 — 다운로드 · 메일 첨부 공용. 분기 (2026-11-09 업체 양식 연동):
//  ① 매입처에 '사용 중' 업로드 양식(516, 매입처 상세 › 발주서 양식)이 있으면 그 양식
//  ② 코드로 만든 자체 양식(lib/custom-po.ts 레지스트리 — 대경사과)
//  ③ 그 외 자사 기본 발주서
// ①의 양식 파일을 못 읽으면 기본 양식으로 바꾸지 않고 오류를 낸다(업체에 다른 양식이 나가지 않게).
type PoOutput =
  | { ok: true; buffer: Buffer; fileName: string; kind: 'vendor' | 'code' | 'standard'; vendorForm: { id: string; version: number; file_name: string } | null; warnings: string[] }
  | { ok: false; error: string }
async function outputOf(
  admin: SupabaseClient,
  data: NonNullable<Awaited<ReturnType<typeof loadPo>>>,
  staff: { name: string | null; phone: string | null },
  employeeId: string | null | undefined,
): Promise<PoOutput> {
  const form = await assembleForm(admin, data, staff)
  const vf = await activeVendorForm(admin, data.po.vendor_id)
  if (vf) {
    const r = await buildWithVendorForm(admin, vf, form, await formExtraOf(admin, data, employeeId))
    if (!r.ok) return r
    return { ok: true, buffer: r.buffer, fileName: await poFileNameFor(admin, data), kind: 'vendor', vendorForm: { id: vf.id, version: vf.version, file_name: vf.file_name }, warnings: r.warnings }
  }
  const custom = findCustomPoForm(data.po.vendor_name)
  if (custom) return { ok: true, buffer: await custom.build(form), fileName: await poFileNameFor(admin, data), kind: 'code', vendorForm: null, warnings: [] }
  // 자사 기본 양식: 택배비 줄 확인 알림(나누어떨어지지 않음 등, 2026-11-12)도 업체 양식처럼 내려보낸다
  return { ok: true, buffer: await buildPoExcel(form), fileName: await poFileNameFor(admin, data), kind: 'standard', vendorForm: null, warnings: poShippingLines(form).warnings }
}

export async function GET(req: NextRequest, { params }: { params: { id: string } }) {
  const me = await getCurrentUser()
  if (!me) return NextResponse.json({ error: '로그인이 필요합니다.' }, { status: 401 })
  const admin = createAdminClient()

  const data = await loadPo(admin, params.id)
  if (!data) return NextResponse.json({ error: '발주서를 찾을 수 없습니다.' }, { status: 404 })

  const staff = await currentStaff(admin, me.employeeId, data.po)
  if (new URL(req.url).searchParams.get('excel') === '1') {
    const out = await outputOf(admin, data, staff, me.employeeId)
    if (!out.ok) return NextResponse.json({ error: out.error }, { status: 500 })
    await recordFormUsed(admin, data.po.id, out.vendorForm?.id ?? null)
    return new NextResponse(new Uint8Array(out.buffer), {
      headers: {
        'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        'Content-Disposition': `attachment; filename*=UTF-8''${encodeURIComponent(out.fileName)}`,
        'X-Po-Warnings': encodeURIComponent(JSON.stringify(out.warnings)),
      },
    })
  }
  // 발송 로그 (510 — 미적용이면 빈 목록)
  const { data: logs } = await admin.from('erp_po_send_logs')
    .select('id, method, email_to, subject, body, attachment_names, ok, error, sent_at, sender:employees!erp_po_send_logs_sent_by_fkey(name)')
    .eq('po_id', params.id).order('sent_at', { ascending: false })

  // 주문 수정으로 바뀐 품목 표시 (2026-11-19): 발주서 줄이 가리키는 주문 품목이 취소됐으면 경고 대상.
  // 주문 수정은 바뀐 품목을 지우지 않고 취소 + 새 행으로 바꾸므로 링크 NULL만으로는 잡히지 않는다.
  const linkedIds = data.items.map(it => it.order_item_id as string | null).filter(Boolean) as string[]
  const canceledIds = new Set<string>()
  if (linkedIds.length) {
    const { data: ois } = await admin.from('erp_order_items').select('id').in('id', linkedIds).eq('is_canceled', true)
    for (const o of ois ?? []) canceledIds.add(o.id as string)
  }

  const revisions = (await loadRevisions(admin, [data.po.id])).get(data.po.id) ?? []   // 수정 내용 반영 이력 (519)
  const vendorFlags = one(data.po.vendor)
  // form: 화면 미리보기용 양식 데이터 — 엑셀과 같은 조립 함수를 거친다
  const form = await assembleForm(admin, data, staff)
  const requestPo = await isRequestPo(admin, linkedIds)   // 구매 요청(온라인 구매 품목만 담김)
  return NextResponse.json({
    ...data,
    items: data.items.map(it => ({ ...it, order_item_canceled: canceledIds.has(it.order_item_id as string) })),
    po: {
      ...data.po,
      creator: undefined, vendor: undefined,
      uses_custom_po: vendorFlags?.uses_custom_po ?? false,
      po_use_sale_price: vendorFlags?.po_use_sale_price ?? false,
      // 구매 요청(온라인 구매 품목만 담김) — 업체 발송 대신 사내 서버 보고 (2026-12-03 사용자 결정)
      is_request: requestPo,
      order_canceled: !!data.order?.canceled_at,   // 주문이 취소된 발주서 — 발송 막음 (2026-12-24)
      // 수정본 메일 자동 문구 (2026-12-24 — 이미 보낸 발주서를 다시 보낼 때만, 구매 요청서 제외) — lib/po-resend-note.ts
      resend_note: data.po.status === 'active' && data.po.sent_at && !requestPo
        ? await loadResendNote(admin, { id: data.po.id, po_no: data.po.po_no, sent_at: data.po.sent_at }).catch(() => null)
        : null,
      // 수정 반영 뒤 아직 안 보냄 — 발송 화면 '수정본 발송 전' 표시 · 발주 상태 '발송 전' (2026-12-10)
      revision_unsent: (await loadUnsentRevisions(admin, [data.po.id])).has(data.po.id),
    },
    send_logs: (logs ?? []).map(l => ({
      ...l,
      sender_name: (l.sender as unknown as { name: string } | null)?.name ?? null,
      sender: undefined,
    })),
    revisions,
    form,
    smtp_ready: smtpReady(),
    // 출력 양식 (2026-11-09): 업체 양식이면 버전 · 확인 목록, 사용 시작 전 버전만 있으면 안내
    output: await (async () => {
      const vf = await activeVendorForm(admin, data.po.vendor_id)
      if (vf) {
        const out = await outputOf(admin, data, staff, me.employeeId)
        return { kind: 'vendor', vendor_form: { id: vf.id, version: vf.version, file_name: vf.file_name }, file_name: out.ok ? out.fileName : await poFileNameFor(admin, data),
          warnings: out.ok ? out.warnings : [], error: out.ok ? null : out.error }
      }
      const draft = await draftVendorForm(admin, data.po.vendor_id)
      const code = !!findCustomPoForm(data.po.vendor_name)
      return { kind: code ? 'code' : 'standard', vendor_form: null, warnings: code ? [] : poShippingLines(form).warnings, error: null, file_name: await poFileNameFor(admin, data),
        draft_version: draft?.version ?? null, vendor_id: data.po.vendor_id }
    })(),
  })
}

// 발송 첨부 조립 (510): 수정본(replace)이 있으면 자동 생성본 대신, 추가 자료(extra)는 항상 함께
async function buildAttachments(
  admin: SupabaseClient,
  data: NonNullable<Awaited<ReturnType<typeof loadPo>>>,
  staff: { name: string | null; phone: string | null },
  employeeId: string | null | undefined,
) {
  const { po } = data
  const { data: rows, error } = await admin.from('erp_po_attachments')
    .select('kind, file_name, storage_path').eq('po_id', po.id).order('created_at')
  const uploads = error ? [] : (rows ?? [])   // 510 미적용 — 자동 생성본만 첨부

  const files: { filename: string; content: Buffer }[] = []
  const replaces = uploads.filter(r => r.kind === 'replace')
  let formId: string | null = null
  if (!replaces.length) {
    const out = await outputOf(admin, data, staff, employeeId)
    if (!out.ok) return { error: out.error }
    files.push({ filename: out.fileName, content: out.buffer })
    formId = out.vendorForm?.id ?? null
  }
  for (const r of uploads) {
    const { data: blob, error: dErr } = await admin.storage.from('po-attachments').download(r.storage_path as string)
    if (dErr || !blob) return { error: `첨부 파일을 읽지 못했습니다: ${r.file_name}` }
    files.push({ filename: r.file_name as string, content: Buffer.from(await blob.arrayBuffer()) })
  }
  return { files, formId, auto: !replaces.length }
}

// 발송 로그 기록 — 실제 발송된 제목·본문·첨부 보존 (510 미적용이면 조용히 건너뜀)
async function writeSendLog(admin: SupabaseClient, log: Record<string, unknown>) {
  await admin.from('erp_po_send_logs').insert(log).then(() => undefined, () => undefined)
}

export async function PATCH(req: NextRequest, { params }: { params: { id: string } }) {
  const me = await getCurrentUser()
  if (!me) return NextResponse.json({ error: '로그인이 필요합니다.' }, { status: 401 })
  const admin = createAdminClient()

  const body = await req.json().catch(() => null) as {
    action?: string; to?: string; subject?: string; mail_body?: string
    delivery_note?: string | null; email_to?: string | null
  } | null
  if (!body?.action) return NextResponse.json({ error: '요청 형식이 올바르지 않습니다.' }, { status: 400 })

  const data = await loadPo(admin, params.id)
  if (!data) return NextResponse.json({ error: '발주서를 찾을 수 없습니다.' }, { status: 404 })
  const { po } = data
  // 주문이 취소된 발주서는 보내지 않는다 (2026-12-24 — 교육 트랙 점검 1번). 발주 취소 · 조회는 그대로
  if ((body.action === 'manual_sent' || body.action === 'send_email') && data.order?.canceled_at) {
    return NextResponse.json({ error: '주문이 취소된 발주서라 보낼 수 없습니다. 이미 보낸 발주서라면 매입처에 취소를 알리고 [발주 취소]로 정리하세요.' }, { status: 400 })
  }

  if (body.action === 'cancel') {
    if (po.status !== 'active') return NextResponse.json({ error: '이미 취소된 발주서입니다.' }, { status: 400 })
    const { error } = await admin.from('erp_purchase_orders')
      .update({ status: 'canceled' }).eq('id', po.id)
    if (error) return NextResponse.json({ error: error.message }, { status: 500 })
    return NextResponse.json({ ok: true })
  }

  if (body.action === 'update') {
    const patch: Record<string, unknown> = {}
    if (body.delivery_note !== undefined) patch.delivery_note = body.delivery_note?.trim() || null
    if (body.email_to !== undefined) {
      const pe = parseEmailList(body.email_to)   // 여러 개 가능 (2026-12-29)
      if (!pe.ok) return NextResponse.json({ error: pe.error }, { status: 400 })
      patch.email_to = pe.value
    }
    if (!Object.keys(patch).length) return NextResponse.json({ error: '수정할 내용이 없습니다.' }, { status: 400 })
    const { error } = await admin.from('erp_purchase_orders').update(patch).eq('id', po.id)
    if (error) return NextResponse.json({ error: error.message }, { status: 500 })
    return NextResponse.json({ ok: true })
  }

  if (body.action === 'manual_sent') {
    if (po.status !== 'active') return NextResponse.json({ error: '취소된 발주서입니다.' }, { status: 400 })
    // 구매 요청 발주서는 자사 메일 발송으로만 — 수동 기록은 받지 않는다 (2026-12-03 실무자 회의: 발송 기록 누락 차단)
    {
      const { data: pis } = await admin.from('erp_purchase_order_items').select('order_item_id').eq('po_id', po.id)
      if (await isRequestPo(admin, (pis ?? []).map(x => x.order_item_id as string | null))) {
        return NextResponse.json({ error: '구매 요청 발주서는 자사 메일로 발송해야 합니다(수동 발송 기록 불가).' }, { status: 400 })
      }
    }
    const { error } = await admin.from('erp_purchase_orders').update({
      send_method: 'manual', sent_at: new Date().toISOString(),
      sent_by: me.employeeId ?? null, send_error: null,
    }).eq('id', po.id)
    if (error) return NextResponse.json({ error: error.message }, { status: 500 })
    await writeSendLog(admin, {
      po_id: po.id, method: 'manual', ok: true, sent_by: me.employeeId ?? null,
    })
    // 발주가 모두 끝났으면 화면이 완료 회신 창을 띄운다 (2026-12-15 사용자 결정 — 자동 완료 아님)
    return NextResponse.json({ ok: true, reply_prompt: await replyPromptAfterSend(admin, po.order_id).catch(() => null) })
  }

  if (body.action === 'send_email') {
    if (po.status !== 'active') return NextResponse.json({ error: '취소된 발주서입니다.' }, { status: 400 })
    // 받는 이메일 여러 개 가능 — 쉼표로 구분, 주소마다 형식 확인 (2026-12-29)
    const pe = parseEmailList(body.to ?? po.email_to ?? '')
    if (!pe.ok) return NextResponse.json({ error: pe.error }, { status: 400 })
    if (!pe.value) return NextResponse.json({ error: '받는 이메일 주소를 확인해주세요.' }, { status: 400 })
    const to = pe.value

    // 제목·본문: 발송 페이지에서 작성한 내용 (미지정 시 기존 기본 문구).
    // 치환 변수({발주번호} 등)는 서버에서 한 번 더 채운다 — 화면과 동일 규칙.
    const staff = await currentStaff(admin, me.employeeId, data.po)
    const form = await assembleForm(admin, data, staff)
    const vars = poMailVars(form, data.order?.order_no ?? null)
    const subject = fillMailTemplate(
      (body.subject ?? '').trim() || `[다올커머스] 발주서 송부 - ${po.po_no} ${po.vendor_name}`, vars)
    const mailBody = fillMailTemplate(
      (body.mail_body ?? '').trim() ||
      `안녕하세요, 다올커머스입니다.\n\n발주서를 첨부하여 송부드립니다.\n- 발주번호: ${po.po_no}\n- 합계금액: ${(po.total_amount ?? 0).toLocaleString('ko-KR')}원\n\n확인 부탁드립니다. 감사합니다.`, vars)

    // 첨부 조립: 수정본 업로드가 있으면 자동 생성본 대신 그 파일이 나간다
    const att = await buildAttachments(admin, data, staff, me.employeeId)
    if ('error' in att) return NextResponse.json({ error: att.error }, { status: 500 })

    const result = await sendPoMail({ to, subject, body: mailBody, attachments: att.files })

    if (!result.ok) {
      await admin.from('erp_purchase_orders').update({ send_error: result.error, email_to: to }).eq('id', po.id)
      await writeSendLog(admin, {
        po_id: po.id, method: 'email', email_to: to, subject, body: mailBody,
        attachment_names: att.files.map(f => f.filename), ok: false, error: result.error,
        sent_by: me.employeeId ?? null,
      })
      return NextResponse.json({ error: `메일 발송 실패: ${result.error}` }, { status: 502 })
    }
    const { error } = await admin.from('erp_purchase_orders').update({
      email_to: to, send_method: 'email', sent_at: new Date().toISOString(),
      sent_by: me.employeeId ?? null, send_error: null,
    }).eq('id', po.id)
    if (error) return NextResponse.json({ error: error.message }, { status: 500 })
    if (att.auto) await recordFormUsed(admin, po.id, att.formId)   // 자동 생성본이 나갔을 때만 — 수정본만 보냈으면 기록 유지
    await writeSendLog(admin, {
      po_id: po.id, method: 'email', email_to: to, subject, body: mailBody,
      attachment_names: att.files.map(f => f.filename), ok: true,
      sent_by: me.employeeId ?? null,
    })

    // 매입처 마스터에 이메일이 비어 있으면 채워둔다 (기확정 값은 덮어쓰지 않음 —
    // 기존 이메일 변경은 매입처 허브에서). 구매 요청 발주서 · 자사 메일로 보낸 경우는 채우지 않는다
    // (2026-12-24 — 매입처 6곳 이메일이 자사 메일로 저장된 사고, 1003 정리)
    const toCompany = pe.list.some(a => a.toLowerCase() === REQUEST_PO_EMAIL.toLowerCase())
    const reqPo = !toCompany && po.vendor_id
      ? await isRequestPo(admin, data.items.map(it => it.order_item_id as string | null))
      : false
    if (po.vendor_id && !toCompany && !reqPo) {
      const { data: v } = await admin.from('vendors').select('email').eq('id', po.vendor_id).maybeSingle()
      if (v && !v.email) await admin.from('vendors').update({ email: to }).eq('id', po.vendor_id)
    }
    // 발주가 모두 끝났으면 화면이 완료 회신 창을 띄운다 (2026-12-15 사용자 결정 — 자동 완료 아님)
    return NextResponse.json({ ok: true, reply_prompt: await replyPromptAfterSend(admin, po.order_id).catch(() => null) })
  }

  return NextResponse.json({ error: '알 수 없는 요청입니다.' }, { status: 400 })
}
