import type { SupabaseClient } from '@supabase/supabase-js'

// 매출처 삭제 가드 (2026-12-17) — 연결된 데이터가 있으면 지우지 않는다(비활성으로).
// 매출처 관리의 삭제(/api/vendor-hub/[vendorId] DELETE)와 ERP 별칭 화면의 "거래처 삭제"(/api/vendors/[id] DELETE)가 함께 쓰는 한 곳.
// vendors 삭제는 담당자 배정 · 지점 담당을 CASCADE 로 지우고 주문 · 상담 · 별칭의 연결을 비운다 — 2026-12-16 점검에서 가드가 없는 것을 확인.
// 담당직원은 지금 담당 중인 배정만 센다(2026-12-29 사용자 결정) — 해제된 배정(ended_at)은 화면에 보이지도 지울 수도 없어
// "담당직원 0명"인데 삭제가 막혔다. 해제된 기록은 매출처를 지울 때 CASCADE 로 함께 지워진다.
// 거래처 담당자(고객사 인물)도 지금 소속만 센다(2026-12-29 사용자 화면 — 서강대ROTC 32기동기회: 활성 0명 · 이전 1명인데 '담당자배정 1건'으로 막힘).
// 끝난 소속(ended_at)은 삭제를 막지 않되, 그 사람의 소속 이력이 함께 지워지므로 지우기 전에 loadEndedContacts 로 읽어 두었다가
// 지운 뒤 keepEndedContactTrace 로 고객 메모에 이전 소속 한 줄을 남긴다 — 소속이 하나뿐이던 고객이 '소속 없음(이력 없음)'으로 남아 누구인지 모르게 되는 것을 막는다.
// 주문 표기(erp_vendor_aliases)는 주문 · 선결제 원장이 달린 것만 삭제를 막는다(2026-12-31 사용자 결정 — '삼성회재 GA2사업단': 주문 0건인데 '주문별칭 1건'으로 막힘).
// 매출처를 등록하면 그 이름의 표기가 하나 생기는데, 지금 이름의 표기는 이름 · 연결에서 지울 수 없어 잘못 만든 빈 매출처를 지울 길이 없었다.
// 아무것도 달리지 않은 매출처 표기(loadEmptyLabels)는 매출처와 함께 지운다(removeEmptyLabels). 매입 표기는 전처럼 막는다.
export interface EmptyLabel { id: string; erp_name: string }
export async function loadEmptyLabels(admin: SupabaseClient, vendorId: string): Promise<EmptyLabel[]> {
  const { data, error, status } = await admin.from('erp_vendor_aliases').select('id, erp_name, alias_type').eq('vendor_id', vendorId)
  if (error && status === 404) return []
  if (error) throw new Error(`연결 검사 실패(erp_vendor_aliases) — 잠시 뒤 다시 시도하세요. ${error.message}`.trim())
  const labels = (data ?? []).filter(a => a.alias_type === 'customer')
  const used = await Promise.all(labels.map(a => labelInUse(admin, a.id as string)))
  return labels.filter((_, i) => !used[i]).map(a => ({ id: a.id as string, erp_name: (a.erp_name as string | null) ?? '' }))
}
// 표기에 주문 · 선결제 원장 · 합쳐진 다른 표기가 달려 있는가 — 세지 못하면 '달려 있음'으로 보지 않고 멈춘다(삭제는 되돌릴 수 없다)
async function labelInUse(admin: SupabaseClient, aliasId: string): Promise<boolean> {
  const count = async (table: string, col: string) => {
    const { count: n, error, status } = await admin.from(table).select('id', { count: 'exact', head: true }).eq(col, aliasId)
    if (error && status === 404) return 0
    if (error) throw new Error(`연결 검사 실패(${table}) — 잠시 뒤 다시 시도하세요. ${error.message}`.trim())
    return n ?? 0
  }
  const [o, p, m] = await Promise.all([
    count('erp_orders', 'customer_alias_id'), count('erp_prepayments', 'alias_id'), count('erp_vendor_aliases', 'merged_into_alias_id'),
  ])
  return o + p + m > 0
}
// 매출처를 지운 뒤 — 미리 읽어 둔 빈 표기를 지운다. 매출처가 지워지면 표기의 연결이 비므로(ON DELETE SET NULL) 그 상태인 것만,
// 그사이 주문이 달리지 않은 것만 지운다. 못 지운 표기는 '미연결 표기'로 남는다(이름을 돌려준다).
export async function removeEmptyLabels(admin: SupabaseClient, labels: EmptyLabel[]): Promise<{ removed: number; left: string[] }> {
  let removed = 0
  const left: string[] = []
  for (const l of labels) {
    try {
      if (await labelInUse(admin, l.id)) { left.push(l.erp_name); continue }
      const { data, error } = await admin.from('erp_vendor_aliases').delete().eq('id', l.id).is('vendor_id', null).select('id')
      if (error || !data?.length) left.push(l.erp_name); else removed++   // 지워진 줄이 없으면(아직 어딘가에 붙어 있음) 남은 것으로 센다
    } catch { left.push(l.erp_name) }
  }
  return { removed, left }
}

export async function vendorLinkedCounts(admin: SupabaseClient, vendorId: string): Promise<Record<string, number>> {
  const count = async (table: string, activeOnly = false) => {
    let q = admin.from(table).select('id', { count: 'exact', head: true }).eq('vendor_id', vendorId)
    if (activeOnly) q = q.is('ended_at', null)
    const { count: n, error, status } = await q
    if (error && status === 404) return 0   // 없는 표(미적용 환경)
    // 세지 못했으면 '연결 없음'으로 보지 않는다 — 삭제는 되돌릴 수 없다
    if (error) throw new Error(`연결 검사 실패(${table}) — 잠시 뒤 다시 시도하세요. ${error.message}`.trim())
    return n ?? 0
  }
  const [aliasAll, empty, orders, consults, taxInvoices, journal, transactions, assignments, staff, links] = await Promise.all([
    count('erp_vendor_aliases'), loadEmptyLabels(admin, vendorId), count('erp_orders'), count('erp_consultations'),
    count('tax_invoices'), count('journal_lines'), count('transactions'),
    count('contact_assignments', true), count('vendor_staff', true), count('contact_name_links'),
  ])
  const aliases = Math.max(0, aliasAll - empty.length)   // 주문 · 선결제 원장이 달린 표기(와 매입 표기)만 막는다
  const all = { '주문 표기(주문 · 선결제 있음)': aliases, 주문: orders, 상담: consults, 계산서: taxInvoices, 분개: journal, 통장거래: transactions, 담당자배정: assignments, 담당직원: staff, 표기연결: links }
  // 표기연결(주문 담당자 표기 → 인물, contact_name_links)은 그 매출처의 주문을 해석하는 정보다 — 주문 · 주문 표기가 하나도 없으면
  // 가리킬 주문이 없으므로 그것만으로는 삭제를 막지 않는다(2026-12-29 — 10-30 주문 전량 삭제 뒤 연결만 남은 매출처가 많다). 다른 연결이 있을 때만 함께 보여 준다.
  const out = Object.fromEntries(Object.entries(all).filter(([, n]) => n > 0))
  if (Object.keys(out).length === 1 && '표기연결' in out) return {}
  return out
}

// 끝난 거래처 담당자 소속 — 매출처를 지우면 함께 지워지는 이력
export interface EndedContact { contact_id: string; name: string; title: string | null; started_at: string | null; ended_at: string }
export async function loadEndedContacts(admin: SupabaseClient, vendorId: string): Promise<EndedContact[]> {
  const { data, error } = await admin.from('contact_assignments')
    .select('contact_id, title, started_at, ended_at, contacts(name)').eq('vendor_id', vendorId).not('ended_at', 'is', null)
  if (error) return []
  return (data ?? []).map(r => ({
    contact_id: r.contact_id as string, name: ((r.contacts as unknown as { name: string } | null)?.name ?? ''),
    title: (r.title as string | null) ?? null, started_at: (r.started_at as string | null) ?? null, ended_at: r.ended_at as string,
  }))
}

// 매출처를 지운 뒤 — 끝난 소속이 지워진 고객의 메모에 이전 소속을 한 줄 남긴다(같은 줄이 이미 있으면 다시 적지 않는다)
export async function keepEndedContactTrace(admin: SupabaseClient, vendorName: string, rows: EndedContact[]): Promise<number> {
  const today = new Date().toISOString().slice(0, 10)
  const byContact = new Map<string, EndedContact[]>()
  for (const r of rows) byContact.set(r.contact_id, [...(byContact.get(r.contact_id) ?? []), r])
  let n = 0
  for (const [contactId, list] of Array.from(byContact.entries())) {
    const { data: c, error } = await admin.from('contacts').select('note').eq('id', contactId).maybeSingle()
    if (error || !c) continue
    const cur = ((c.note as string | null) ?? '').trim()
    const lines = list
      .sort((a, b) => a.ended_at.localeCompare(b.ended_at))
      .map(r => `이전 소속: ${vendorName}${r.title ? ` ${r.title}` : ''} (${r.started_at ?? ''}~${r.ended_at}) — 매출처 삭제(${today})로 소속 이력에서 빠짐`)
      .filter(l => !cur.includes(l.split(' — ')[0]))
    if (!lines.length) continue
    const { error: ue } = await admin.from('contacts').update({ note: [cur, ...lines].filter(Boolean).join('\n') }).eq('id', contactId)
    if (!ue) n++
  }
  return n
}
