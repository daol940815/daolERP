import { NextRequest, NextResponse } from 'next/server'
import { createAdminClient } from '@/lib/supabase-server'
import { getCurrentUser } from '@/lib/user-role'
import { can } from '@/lib/permissions'
import { loadStatementBase } from '@/lib/statement-base'
import { cleanLines, validateLines, type StatementLine } from '@/lib/statement-adjust'
import { isAdjusted, isMissing520, statementFile, STATEMENT_520_HINT, type StatementFormat } from '@/lib/statement-server'
import { sendPoMail } from '@/lib/purchase-orders'
import { ATTACH_BUCKET } from '@/lib/attachments'

export const dynamic = 'force-dynamic'

const MAIL_MAX_BYTES = 10 * 1024 * 1024   // 거래명세서 엑셀 + 첨부 합계 상한
const emailList = (s: string) => s.split(/[,;\s]+/).map(x => x.trim()).filter(Boolean)
const isEmail = (s: string) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(s)

// 거래명세서 메일 발송 (520, 2026-12-07) — 조정한 줄로 엑셀을 만들어 첨부(공통 첨부 'trade_statement')와 함께 보내고 기록을 남긴다.
// 권한: 영업 · 주문 수정(1차 결제 기록과 같은 기준), 취소 주문 불가. 합계가 주문 금액과 같을 때만.
export async function POST(req: NextRequest, { params }: { params: { id: string } }) {
  const me = await getCurrentUser()
  if (!me) return NextResponse.json({ error: '로그인이 필요합니다.' }, { status: 401 })
  if (!can(me, 'orders', 'edit')) return NextResponse.json({ error: '영업 · 주문 수정 권한이 필요합니다. 권한은 마스터 계정에 요청하세요.' }, { status: 403 })
  const body = await req.json().catch(() => null) as { lines?: StatementLine[]; to?: string; cc?: string; subject?: string; body?: string; attach_excel?: boolean; attach?: string } | null
  if (!body) return NextResponse.json({ error: '보낼 내용이 없습니다.' }, { status: 400 })
  const admin = createAdminClient()
  const base = await loadStatementBase(admin, params.id)
  if ('error' in base) return NextResponse.json({ error: base.error }, { status: base.status })
  if (base.order.canceled_at) return NextResponse.json({ error: '취소된 주문은 거래명세서를 보낼 수 없습니다.' }, { status: 400 })
  const bad = validateLines(body.lines, base.total)
  if (bad) return NextResponse.json({ error: bad }, { status: 400 })
  const to = emailList(body.to ?? ''), cc = emailList(body.cc ?? '')
  if (!to.length) return NextResponse.json({ error: '받는 사람 이메일을 입력해주세요.' }, { status: 400 })
  const wrong = [...to, ...cc].find(e => !isEmail(e))
  if (wrong) return NextResponse.json({ error: `이메일 형식이 올바르지 않습니다: ${wrong}` }, { status: 400 })
  const subject = (body.subject ?? '').trim()
  if (!subject) return NextResponse.json({ error: '제목을 입력해주세요.' }, { status: 400 })

  const lines = cleanLines(body.lines!)
  // 자동 첨부 (2026-12-07 사용자 결정) — pdf(기본) · xlsx · both · none(3단계 첨부 파일만). '차이 0원' 검사는 none 이어도 그대로(결정 가)
  // 옛 화면 호환: attach_excel false = none, true = xlsx
  const attach = ['pdf', 'xlsx', 'both', 'none'].includes(String(body.attach))
    ? String(body.attach) : body.attach_excel === false ? 'none' : body.attach_excel === true ? 'xlsx' : 'pdf'
  const formats: StatementFormat[] = attach === 'both' ? ['pdf', 'xlsx'] : attach === 'none' ? [] : [attach as StatementFormat]
  const gens = await Promise.all(formats.map(f => statementFile(base, lines, f)))
  // 첨부 (공통 첨부 1200) — 파일은 Storage에서 서버가 읽는다
  const { data: atts, error: attErr } = await admin.from('attachments').select('file_name, storage_path, size_bytes')
    .eq('owner_type', 'trade_statement').eq('owner_id', params.id).is('deleted_at', null).order('created_at')
  if (attErr && !/attachments/i.test(attErr.message)) return NextResponse.json({ error: attErr.message }, { status: 500 })
  if (!gens.length && !(atts ?? []).length) return NextResponse.json({ error: '보낼 파일이 없습니다 — 자동 첨부(PDF · 엑셀)를 고르거나 3단계 첨부에 파일을 올려주세요.' }, { status: 400 })
  const totalBytes = gens.reduce((s, g) => s + g.buf.length, 0) + (atts ?? []).reduce((s, a) => s + Number(a.size_bytes ?? 0), 0)
  if (totalBytes > MAIL_MAX_BYTES) return NextResponse.json({ error: `첨부 합계가 10MB를 넘습니다(${(totalBytes / 1048576).toFixed(1)}MB). 큰 파일을 빼고 다시 보내주세요.` }, { status: 400 })
  const files: { filename: string; content: Buffer }[] = gens.map(g => ({ filename: g.filename, content: g.buf }))
  for (const a of atts ?? []) {
    const { data: blob, error } = await admin.storage.from(ATTACH_BUCKET).download(a.storage_path as string)
    if (error || !blob) return NextResponse.json({ error: `첨부 파일을 읽지 못했습니다: ${a.file_name}` }, { status: 500 })
    files.push({ filename: a.file_name as string, content: Buffer.from(await blob.arrayBuffer()) })
  }

  const sent = await sendPoMail({ to: to.join(', '), cc: cc.join(', ') || null, subject, body: body.body ?? '', attachments: files, account: 'sales' })   // 매출처 메일 = daol45 (2026-12-07)
  if (!sent.ok) return NextResponse.json({ error: sent.error }, { status: 502 })

  // 기록 — 메일은 이미 나갔으므로 기록 실패는 안내만
  const rec = await admin.from('erp_trade_statement_sends').insert({
    order_id: params.id, lines, total_amount: Math.round(base.total), adjusted: isAdjusted(base.lines, lines),
    to_email: to.join(', '), cc: cc.join(', ') || null, subject, body: body.body ?? null,
    attachment_names: (atts ?? []).map(a => a.file_name as string), file_name: gens.map(g => g.filename).join(', ') || null, sent_by: me.employeeId,   // 자동 첨부 파일 이름(여럿이면 쉼표) · NULL = 자동 첨부 없음
  })
  await admin.from('erp_trade_statement_drafts').upsert({ order_id: params.id, lines, updated_by: me.employeeId, updated_at: new Date().toISOString() })
  if (rec.error) {
    return NextResponse.json({ ok: true, warning: isMissing520(rec.error.message) ? `메일은 보냈지만 발송 기록을 남기지 못했습니다 — ${STATEMENT_520_HINT}` : `메일은 보냈지만 발송 기록을 남기지 못했습니다: ${rec.error.message}` })
  }
  return NextResponse.json({ ok: true })
}
