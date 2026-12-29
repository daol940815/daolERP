import type { SupabaseClient } from '@supabase/supabase-js'
import { buildContactDetail } from './contact-manager'

// ─────────────────────────────────────────────────────────
// 고객(인물) 삭제 (125, 2026-12-29 사용자 요청)
//
// 잘못 만든 고객 기록을 화면에서 지운다. **아무 기록도 없는 고객만** — 하나라도 있으면 막고 병합 · 배정 종료로 안내한다.
//   막는 것: 주문(주문에 저장된 고객 + 이름 · 표기 연결로 귀속된 것, 취소 주문 포함) · 상담일지 · 영업일지 · 고객 카드 ·
//           과거 매출(고객관리문서) · 샘플 출고 · 프로젝트 명단 · 개인 고객 전용 매출처 · 이 인물로 합쳐 받은 다른 인물 ·
//           이미 다른 인물에 합쳐진 기록.
//   이유: 주문 · 상담의 고객 연결은 FK 가 SET NULL 이라 지우면 "누구 주문인지"가 사라진다. 영업일지 · 카드는 CASCADE 로 함께 지워진다.
//   함께 지워지는 것(막지 않음): 소속(배정) · 직함 변경 이력 · 표기 연결 · 확인 대기 기록 — 지우기 직전에 contact_deletions 에 통째로 남긴다.
// 사유는 필수. 기록 표(125)가 없으면 지우지 않는다(기록 없이 삭제하지 않는다).
// 화면: 담당자 상세 › 담당자 정보 › 고객 삭제. API: /api/contact-manager (GET ?delete_preview= · POST action delete_contact)
// ─────────────────────────────────────────────────────────

export const CONTACT_DELETE_125_HINT = '고객 삭제는 125 마이그레이션(고객 삭제 기록)을 적용한 뒤에 쓸 수 있습니다.'

export interface ContactDeletePreview {
  contact: { id: string; name: string; code: string | null }
  can_delete: boolean
  blockers: string[]                                  // 지울 수 없는 이유 (하나라도 있으면 막음)
  counts: { key: string; label: string; count: number }[]   // 막는 기록의 건수 (0 포함)
  cascades: string[]                                  // 함께 지워지는 것 안내
  assignments: { vendor_name: string; title: string | null; current: boolean }[]
}

const REFS: { key: string; label: string; table: string; col: string }[] = [
  { key: 'consultations', label: '상담일지', table: 'erp_consultations', col: 'contact_id' },
  { key: 'activities', label: '영업일지', table: 'contact_activities', col: 'contact_id' },
  { key: 'cards', label: '고객 카드', table: 'customer_cards', col: 'contact_id' },
  { key: 'doc_sales', label: '과거 매출(고객관리문서)', table: 'doc_sales_snapshot', col: 'contact_id' },
  { key: 'samples', label: '샘플 출고 기록', table: 'erp_sample_moves', col: 'contact_id' },
  { key: 'project_rows', label: '프로젝트 명단', table: 'project_list_rows', col: 'contact_id' },
  { key: 'individual_vendor', label: '개인 고객 전용 매출처', table: 'vendors', col: 'individual_contact_id' },
  { key: 'absorbed', label: '이 고객으로 합쳐 받은 다른 기록', table: 'contacts', col: 'merged_into_id' },
]

// 없는 표(마이그레이션 미적용)는 0건으로 본다
async function countOf(admin: SupabaseClient, table: string, col: string, id: string): Promise<number> {
  const { count, error } = await admin.from(table).select(col, { count: 'exact', head: true }).eq(col, id)
  return error ? 0 : (count ?? 0)
}

export async function previewContactDelete(admin: SupabaseClient, contactId: string): Promise<ContactDeletePreview | { error: string }> {
  if (!/^[0-9a-f-]{36}$/i.test(contactId)) return { error: '고객을 찾을 수 없습니다.' }
  const { data: c } = await admin.from('contacts').select('*').eq('id', contactId).maybeSingle()
  if (!c) return { error: '고객을 찾을 수 없습니다.' }
  const detail = await buildContactDetail(admin, contactId)
  if ('error' in detail) return { error: detail.error }

  const orders = detail.stats.order_count + (detail.stats.canceled_count ?? 0)   // 이름 · 표기 연결로 귀속된 주문, 취소 주문 포함
  const refCounts = await Promise.all(REFS.map(r => countOf(admin, r.table, r.col, contactId)))
  const counts = [{ key: 'orders', label: '주문', count: orders }, ...REFS.map((r, i) => ({ key: r.key, label: r.label, count: refCounts[i] }))]

  const blockers: string[] = []
  if ((c as { merged_into_id?: string | null }).merged_into_id) blockers.push('이미 다른 고객에 합쳐진 기록입니다 — 남은 쪽 고객에서 처리하세요.')
  for (const k of counts) if (k.count > 0) blockers.push(`${k.label} ${k.count}건이 있습니다.`)
  const n = detail.assignments.length
  return {
    contact: { id: contactId, name: c.name as string, code: ((c as { code?: string | null }).code) ?? null },
    can_delete: blockers.length === 0,
    blockers,
    counts,
    cascades: [
      n ? `소속 이력 ${n}건(현재 ${detail.assignments.filter(a => !a.ended_at).length}건) · 직함 변경 이력` : '',
      '주문 표기 연결 · 확인 대기 기록(있으면)',
    ].filter(Boolean),
    assignments: detail.assignments.map(a => ({ vendor_name: a.vendor_name, title: a.title, current: !a.ended_at })),
  }
}

export async function executeContactDelete(
  admin: SupabaseClient, contactId: string, reason: string, actor: { employeeId: string | null; name: string | null },
): Promise<{ ok: true; name: string } | { error: string; blockers?: string[] }> {
  const why = reason.trim()
  if (why.length < 2) return { error: '삭제 사유를 적어 주세요.' }
  const pv = await previewContactDelete(admin, contactId)
  if ('error' in pv) return pv
  if (!pv.can_delete) return { error: `기록이 있어 지울 수 없습니다 — ${pv.blockers.join(' ')} 같은 사람이면 동명이인 병합, 떠난 사람이면 배정 종료를 쓰세요.`, blockers: pv.blockers }

  // 지우기 직전 상태를 통째로 남긴다 (함께 지워지는 것 포함)
  const one = async (table: string) => {
    const { data, error } = await admin.from(table).select('*').eq('contact_id', contactId)
    return error ? [] : (data ?? [])
  }
  const [{ data: contact }, assignments, nameLinks, reviewEvents, assignmentChanges] = await Promise.all([
    admin.from('contacts').select('*').eq('id', contactId).maybeSingle(),
    one('contact_assignments'), one('contact_name_links'), one('contact_review_events'), one('contact_assignment_changes'),
  ])
  if (!contact) return { error: '고객을 찾을 수 없습니다.' }
  const log = await admin.from('contact_deletions').insert({
    contact_id: contactId, name: pv.contact.name, code: pv.contact.code, reason: why,
    snapshot: { contact, assignments, name_links: nameLinks, review_events: reviewEvents, assignment_changes: assignmentChanges },
    deleted_by: actor.employeeId, deleted_by_name: actor.name,
  }).select('id').single()
  if (log.error || !log.data) {
    return { error: /contact_deletions|schema cache|does not exist/i.test(log.error?.message ?? '') ? CONTACT_DELETE_125_HINT : `삭제 기록을 남기지 못해 지우지 않았습니다: ${log.error?.message ?? ''}` }
  }
  const del = await admin.from('contacts').delete().eq('id', contactId)
  if (del.error) {
    await admin.from('contact_deletions').delete().eq('id', log.data.id)   // 지우지 못했으면 기록도 거둔다
    return { error: `삭제 실패: ${del.error.message}` }
  }
  return { ok: true, name: pv.contact.name }
}
