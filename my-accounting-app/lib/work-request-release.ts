// 결제 기록 확인 해제 요청 (907, 2026-12-16 사용자 결정 — 시안 docs/mockups/결제기록_취소_오인방지_시안.html, 기록 docs/payment-track.md) — 서버 전용
//  · 확인(매칭 완료)된 결제 기록을 잘못 적었을 때, 입력자가 주문 상세 [잘못 입력]으로 보낸다. 그 기록을 확인한 사람에게 간다.
//    확인한 사람이 없거나(시스템 자동) · 퇴사 · 비활성 · 결제 확인 수정 권한이 없으면 대신 받는 사람(오철준 과장 — HELP_QUESTION_RECIPIENT_LOGIN)에게.
//  · 요청은 결제 기록 · 주문을 가리키기만 한다(work_request_refs). 사유 · 바른 내용은 본문에 적는다.
//  · 기록이 확인 해제되면(이 요청의 버튼 · 결제 확인 화면 · 자동 해제 어느 길이든) 열려 있는 요청을 자동 처리 보고한다 — syncReleaseRequests.
//  · 같은 기록에 처리 안 된 요청이 있으면 새로 만들지 않는다.
import type { SupabaseClient } from '@supabase/supabase-js'
import { OPEN_STATUSES, WR_TAG_MAX, recommendTagIds, type WrRow } from '@/lib/work-requests'
import { ROW_SELECT_KIND, applyAggregate, hintFor, kindReady, loadTags, normalize, type RawRow } from '@/lib/work-requests-server'
import { can, type PermSubject } from '@/lib/permissions'
import { cardNumberBlock } from '@/lib/card-number-guard'
import { HELP_QUESTION_RECIPIENT_LOGIN } from '@/lib/help-registry'
import { broadcastWrChanged } from '@/lib/realtime-broadcast'
import { sendPush } from '@/lib/push-server'

const won = (n: number) => n.toLocaleString('ko-KR')
const METHOD: Record<string, string> = { card: '카드결제', transfer: '계좌이체', invoice: '계산서 발행' }
export const AUTO_PREFIX = '(자동)'

// 잘못된 것 — 화면 선택 목록과 같다
export const RELEASE_ASK_REASONS = ['다른 주문의 결제였습니다', '금액을 잘못 적었습니다', '날짜를 잘못 적었습니다', '중복으로 적었습니다', '결제 수단을 잘못 골랐습니다', '기타']

type Emp = Record<string, unknown>
const todayKst = () => new Date(Date.now() + 9 * 3600 * 1000).toISOString().slice(0, 10)
function usable(e: Emp | null): boolean {
  if (!e || e.is_active === false) return false
  const t = todayKst()
  if (typeof e.resign_date === 'string' && e.resign_date < t) return false
  if (typeof e.work_end === 'string' && e.work_end < t) return false
  const subj: PermSubject = { role: e.role === 'admin' || e.role === 'manager' ? (e.role as 'admin' | 'manager') : 'sales', isMaster: e.is_master === true, permissions: (e.permissions as PermSubject['permissions']) ?? {}, canApprove: e.can_approve === true }
  return can(subj, 'collections', 'edit')
}

// 받는 사람: 확인한 사람 → 안 되면 대신 받는 사람
export async function releaseAssignee(admin: SupabaseClient, confirmedBy: string | null): Promise<{ id: string; name: string; fallback: boolean } | null> {
  if (confirmedBy) {
    const { data } = await admin.from('employees').select('*').eq('id', confirmedBy).maybeSingle()
    if (usable(data as Emp | null)) return { id: (data as Emp).id as string, name: (data as Emp).name as string, fallback: false }
  }
  const { data: fb } = await admin.from('employees').select('*').eq('login_id', HELP_QUESTION_RECIPIENT_LOGIN).maybeSingle()
  if (fb && (fb as Emp).is_active !== false) return { id: (fb as Emp).id as string, name: (fb as Emp).name as string, fallback: true }
  return null
}

type Rec = { id: string; method: string; pay_date: string; amount: number; approval_number: string | null; confirmed_at: string | null; confirmed_by: string | null; confirmed_by_name: string | null; cancel_of?: string | null }
async function loadRec(admin: SupabaseClient, id: string): Promise<Rec | null> {
  const { data } = await admin.from('order_payment_records').select('id, method, pay_date, amount, approval_number, confirmed_at, confirmed_by, confirmed_by_name, cancel_of').eq('id', id).maybeSingle()
  return data ? { ...(data as Rec), amount: Number((data as Rec).amount ?? 0) } : null
}
async function ordersOf(admin: SupabaseClient, recordId: string): Promise<{ id: string; order_no: string | null }[]> {
  const { data: ls } = await admin.from('order_payment_record_orders').select('order_id').eq('record_id', recordId)
  const ids = Array.from(new Set((ls ?? []).map(l => l.order_id as string)))
  if (!ids.length) return []
  const { data } = await admin.from('erp_orders').select('id, order_no').in('id', ids)
  return ((data ?? []) as { id: string; order_no: string | null }[]).sort((a, b) => (a.order_no ?? '').localeCompare(b.order_no ?? ''))
}

// 이 기록에 열려 있는 확인 해제 요청
export async function openReleaseRequestOf(admin: SupabaseClient, recordId: string): Promise<{ id: string; created_at: string; assignee: string | null } | null> {
  if (!(await kindReady(admin))) return null
  const { data: refs } = await admin.from('work_request_refs').select('request_id').eq('ref_type', 'payment_record').eq('ref_id', recordId)
  const ids = (refs ?? []).map(r => r.request_id as string)
  if (!ids.length) return null
  const { data } = await admin.from('work_requests').select('id, created_at, status, kind, assignee:employees!work_requests_assignee_id_fkey(name)').in('id', ids).eq('kind', 'record_release').in('status', OPEN_STATUSES).order('created_at', { ascending: false }).limit(1)
  const r = data?.[0] as { id: string; created_at: string; assignee: { name: string } | { name: string }[] | null } | undefined
  if (!r) return null
  const a = Array.isArray(r.assignee) ? r.assignee[0] : r.assignee
  return { id: r.id, created_at: r.created_at, assignee: a?.name ?? null }
}

export async function createReleaseRequest(admin: SupabaseClient, a: {
  recordId: string; requester: { id: string; name: string | null }; reason: string; note: string | null
}): Promise<{ ok: true; id: string; existing: boolean; assignee: string; fallback: boolean } | { error: string }> {
  if (!(await kindReady(admin))) return { error: '업무 요청 유형(906 · 907) 마이그레이션이 아직 적용되지 않았습니다. SQL 편집기에서 실행해주세요.' }
  const reason = (a.reason ?? '').trim()
  const note = (a.note ?? '').trim() || null
  if (!reason) return { error: '무엇이 잘못됐는지 고르세요.' }
  const blocked = cardNumberBlock(reason, note)
  if (blocked) return { error: blocked }
  const rec = await loadRec(admin, a.recordId)
  if (!rec) return { error: '결제 기록을 찾을 수 없습니다.' }
  if (rec.cancel_of) return { error: '취소 줄은 확인 해제 요청 대상이 아닙니다.' }
  if (!rec.confirmed_at) return { error: '확인(매칭) 전 기록입니다 — 주문 상세에서 바로 수정 · 삭제할 수 있습니다.' }
  const open = await openReleaseRequestOf(admin, rec.id)
  if (open) return { ok: true, id: open.id, existing: true, assignee: open.assignee ?? '', fallback: false }
  const to = await releaseAssignee(admin, rec.confirmed_by)
  if (!to) return { error: '요청을 받을 사람을 찾지 못했습니다. ERP 담당에게 알려 주세요.' }
  const orders = await ordersOf(admin, rec.id)
  const orderNos = orders.map(o => o.order_no ?? '').filter(Boolean).join(', ')

  const title = `확인 해제 요청 — ${orderNos || '주문'} ${METHOD[rec.method] ?? rec.method} ${won(rec.amount)}원`
  const content = [
    `잘못된 것: ${reason}`,
    note ? `바르게는: ${note}` : null,
    '',
    `결제 기록: ${METHOD[rec.method] ?? rec.method} ${rec.pay_date} · ${won(rec.amount)}원${rec.approval_number ? ` · 승인번호 ${rec.approval_number}` : ''}`,
    `확인: ${rec.confirmed_by_name ?? '시스템'} ${String(rec.confirmed_at).slice(0, 16).replace('T', ' ')}`,
    to.fallback ? `(이 기록을 확인한 사람에게 보낼 수 없어 ${to.name}님에게 보냅니다)` : null,
    '',
    '이 기록을 확인 해제하면 입력자가 수정 · 삭제할 수 있습니다. 해제하면 이 요청은 자동으로 처리 보고됩니다.',
  ].filter(x => x !== null).join('\n')
  const now = new Date()
  const kst = (d: Date) => new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Seoul' }).format(d)
  let due = new Date(`${kst(now)}T18:00:00+09:00`)
  if (due.getTime() <= now.getTime() + 30 * 60 * 1000) due = new Date(`${kst(new Date(now.getTime() + 24 * 3600 * 1000))}T18:00:00+09:00`)
  const tags = (await loadTags(admin)).filter(t => t.active)
  let tagIds: string[] = []
  if (tags.length) {
    tagIds = recommendTagIds(title, tags).slice(0, WR_TAG_MAX)
    if (!tagIds.length) tagIds = [(tags.find(t => t.code === 'collect') ?? tags.find(t => t.code === 'acct') ?? tags[0]).id]
  }

  const r = await admin.from('work_requests').insert({
    kind: 'record_release', payload: null, card_id: null,
    requester_id: a.requester.id, assignee_id: to.id, assign_mode: 'single', title, content, link: null,
    due_at: due.toISOString(), is_urgent: false, is_private: false,
  }).select('id').single()
  if (r.error) return { error: /work_requests_kind_check|violates check/i.test(r.error.message) ? '907 마이그레이션(확인 해제 요청)이 아직 적용되지 않았습니다. SQL 편집기에서 실행해주세요.' : hintFor(r.error.message) }
  const reqId = r.data.id as string
  const undo = async (msg: string) => { await admin.from('work_requests').delete().eq('id', reqId); return { error: /ref_type_check|violates check/i.test(msg) ? '907 마이그레이션(확인 해제 요청)이 아직 적용되지 않았습니다. SQL 편집기에서 실행해주세요.' : hintFor(msg) } }
  const { error: asgErr } = await admin.from('work_request_assignees').insert({ request_id: reqId, employee_id: to.id, status: 'invited' })
  if (asgErr) return undo(asgErr.message)
  if (tagIds.length) {
    const { error: tagErr } = await admin.from('work_request_tag_links').insert(tagIds.map(tag_id => ({ request_id: reqId, tag_id })))
    if (tagErr) return undo(tagErr.message)
  }
  const { error: refErr } = await admin.from('work_request_refs').insert([
    { request_id: reqId, ref_type: 'payment_record', ref_id: rec.id, amount: null },
    ...orders.map(o => ({ request_id: reqId, ref_type: 'order', ref_id: o.id, amount: null })),
  ])
  if (refErr) return undo(refErr.message)
  await admin.from('work_request_events').insert({ request_id: reqId, actor_id: a.requester.id, event: 'created', memo: `확인 해제 요청 · ${reason}` })
  await broadcastWrChanged(reqId, [a.requester.id, to.id])
  if (to.id !== a.requester.id) {
    await sendPush(admin, [to.id], { kind: 'wr_new', title: `확인 해제 요청 — ${a.requester.name ?? '요청자'}`, body: `${title} · ${reason}`, url: `/me/requests/${reqId}`, tag: `wr:${reqId}` })
  }
  return { ok: true, id: reqId, existing: false, assignee: to.name, fallback: to.fallback }
}

// 요청 화면용 — 기록의 지금 상태
export interface ReleasePanelData {
  record: { id: string; method: string; pay_date: string; amount: number; approval_number: string | null; confirmed: boolean; confirmed_by_name: string | null; confirmed_at: string | null } | null
  orders: { id: string; order_no: string | null }[]
}
export async function loadReleasePanel(admin: SupabaseClient, row: Pick<WrRow, 'refs'>): Promise<ReleasePanelData> {
  const recId = row.refs.find(x => x.ref_type === 'payment_record')?.ref_id
  if (!recId) return { record: null, orders: [] }
  const rec = await loadRec(admin, recId)
  return {
    record: rec ? { id: rec.id, method: rec.method, pay_date: rec.pay_date, amount: rec.amount, approval_number: rec.approval_number, confirmed: !!rec.confirmed_at, confirmed_by_name: rec.confirmed_by_name, confirmed_at: rec.confirmed_at } : null,
    orders: rec ? await ordersOf(admin, rec.id) : [],
  }
}

// 기록이 확인 해제됐거나 지워졌으면 열려 있는 요청을 처리 보고한다(담당자 몫). 확인 해제를 하는 곳마다 부른다 — 실패해도 원래 조작에는 영향 없음.
export async function syncReleaseRequests(admin: SupabaseClient, actor: { employeeId: string | null; employeeName: string | null }, recordIds?: string[]): Promise<number> {
  let n = 0
  try {
    if (!(await kindReady(admin))) return 0
    let q = admin.from('work_requests').select(ROW_SELECT_KIND).eq('kind', 'record_release').in('status', OPEN_STATUSES)
    if (recordIds?.length) {
      const { data: refs } = await admin.from('work_request_refs').select('request_id').eq('ref_type', 'payment_record').in('ref_id', recordIds)
      const ids = (refs ?? []).map(r => r.request_id as string)
      if (!ids.length) return 0
      q = q.in('id', ids)
    }
    const { data, error } = await q.limit(200)
    if (error || !data?.length) return 0
    const now = new Date().toISOString()
    for (const row of (data as unknown as RawRow[]).map(normalize)) {
      const recId = row.refs.find(x => x.ref_type === 'payment_record')?.ref_id
      if (!recId) continue
      const rec = await loadRec(admin, recId)
      if (rec?.confirmed_at) continue
      const open = row.assignees.filter(x => ['invited', 'accepted', 'in_progress'].includes(x.status))
      if (!open.length) continue
      const memo = `${AUTO_PREFIX} 결제 기록 확인 해제됨${rec ? '' : '(기록 삭제)'} — 입력자가 수정 · 삭제할 수 있습니다`
      const { error: e1 } = await admin.from('work_request_assignees').update({ status: 'done_reported', reported_at: now, last_memo: memo, last_memo_at: now }).in('id', open.map(x => x.id))
      if (e1) continue
      for (const x of open) if (!x.accepted_at) await admin.from('work_request_assignees').update({ accepted_at: now }).eq('id', x.id)
      await admin.from('work_requests').update({ last_memo: memo, last_memo_at: now }).eq('id', row.id)
      await applyAggregate(admin, { ...row, assignees: row.assignees.map(x => open.some(o => o.id === x.id) ? { ...x, status: 'done_reported' } : x) }, now)
      await admin.from('work_request_events').insert({ request_id: row.id, actor_id: actor.employeeId, event: 'reported', memo })
      n++
      const ids = [row.requester?.id, ...row.assignees.map(x => x.employee?.id)]
      await broadcastWrChanged(row.id, ids)
      if (row.requester?.id && row.requester.id !== actor.employeeId) {
        await sendPush(admin, [row.requester.id], { kind: 'wr_result', title: `확인 해제됨 — ${actor.employeeName ?? '담당자'}`, body: `${row.title} · 이제 결제 기록을 고치거나 지울 수 있습니다`, url: `/me/requests/${row.id}`, tag: `wr:${row.id}` })
      }
    }
  } catch { /* 요청 동기화 실패는 확인 해제에 영향 주지 않는다 */ }
  return n
}
