// 배송명단 서버 공용 (707 → 712 품목 줄 단위) — route 파일은 핸들러만 export 해야 하므로 여기에 둔다
import type { SupabaseClient } from '@supabase/supabase-js'
import type { RosterItemCandidate, RosterRowInput } from './delivery-roster'
import { ROSTER_BUCKET, is712Missing, is714Missing, isRosterMissing, normName, without714 } from './delivery-roster'

type Row = Record<string, unknown>
export interface RosterKey { consultationId?: string | null; orderId?: string | null }

// 712 미적용 DB 호환 — line_key 칸이 없으면 빼고 다시 읽는다
async function selectItems(admin: SupabaseClient, table: string, cols: string, col: string, id: string) {
  const first = await admin.from(table).select(`${cols}, line_key`).eq(col, id).order('line_no')
  if (!first.error) return (first.data ?? []) as unknown as Row[]
  if (!is712Missing(first.error.message)) throw new Error(first.error.message)
  const { data } = await admin.from(table).select(cols).eq(col, id).order('line_no')
  return (data ?? []) as unknown as Row[]
}

// 연결 후보 = 상담 품목 또는 주문 품목 (본 상품만 — 부자재·배송비 줄 · 취소 줄 제외)
export async function rosterCandidates(admin: SupabaseClient, key: RosterKey): Promise<RosterItemCandidate[]> {
  const map = (r: Row, option: unknown): RosterItemCandidate => ({
    line_key: (r.line_key as string) ?? null,
    product_id: (r.product_id as string) ?? null, item_code: (r.item_code as string) ?? null,
    item_name: String(r.item_name), option: (option as string) || null,
    order_kind: (r.order_kind as string) ?? null, quantity: Number(r.quantity ?? 0),
    order_season: (r.order_season as string | null) ?? null,
  })
  if (key.consultationId) {
    const data = await selectItems(admin, 'erp_consultation_items',
      'product_id, item_code, item_name, order_kind, quantity, parent_line_no, is_shipping, option_note, order_season', 'consultation_id', key.consultationId)
    return data.filter(r => !r.parent_line_no && !r.is_shipping && r.item_name).map(r => map(r, r.option_note))
  }
  if (key.orderId) {
    const data = await selectItems(admin, 'erp_order_items',
      'product_id, item_code, item_name, order_kind, quantity, parent_line_no, is_canceled, memo, order_season', 'order_id', key.orderId)
    // 주문 품목에는 배송비 표시 칸이 없어(상담 품목에만 is_shipping) 품목 관리의 '비용 품목'으로 거른다 (2026-12-23 점검)
    const pids = Array.from(new Set(data.map(r => r.product_id).filter(Boolean))) as string[]
    const feeIds = new Set<string>()
    for (let i = 0; i < pids.length; i += 150) {
      const { data: prods, error } = await admin.from('erp_products').select('id, is_shipping').in('id', pids.slice(i, i + 150))
      if (error) break   // 703 미적용 — 거르지 않는다
      for (const p of (prods ?? []) as { id: string; is_shipping?: boolean }[]) if (p.is_shipping) feeIds.add(p.id)
    }
    return data.filter(r => !r.parent_line_no && !r.is_canceled && r.item_name && !(r.product_id && feeIds.has(r.product_id as string)))
      .map(r => map(r, r.memo))
  }
  return []
}

// 명단 머리 찾기 — 상담 기준, 또는 주문 기준(상담 전환분은 상담 명단을, 직접 업로드분은 주문 명단을)
export async function findRoster(admin: SupabaseClient, key: RosterKey) {
  if (key.consultationId) {
    const { data, error } = await admin.from('erp_delivery_rosters').select('*').eq('consultation_id', key.consultationId).maybeSingle()
    return { roster: data as Row | null, error }
  }
  if (key.orderId) {
    const direct = await admin.from('erp_delivery_rosters').select('*').eq('order_id', key.orderId).maybeSingle()
    if (direct.error) return { roster: null, error: direct.error }
    if (direct.data) return { roster: direct.data as Row, error: null }
    // 상담 전환 주문: 주문의 consultation_id로 상담 명단
    const { data: ord } = await admin.from('erp_orders').select('consultation_id').eq('id', key.orderId).maybeSingle()
    if (ord?.consultation_id) {
      const { data, error } = await admin.from('erp_delivery_rosters').select('*').eq('consultation_id', ord.consultation_id).maybeSingle()
      return { roster: data as Row | null, error }
    }
  }
  return { roster: null, error: null }
}

// 명단 머리 — 없으면 만든다(품목 줄 명단 · 직접 추가는 파일 없이 머리부터)
export async function ensureRoster(admin: SupabaseClient, key: RosterKey, employeeId: string | null): Promise<{ roster: Row } | { error: string }> {
  const found = await findRoster(admin, key)
  if (found.error) return { error: found.error.message }
  if (found.roster) return { roster: found.roster }
  const { data, error } = await admin.from('erp_delivery_rosters').insert({
    consultation_id: key.consultationId ?? null, order_id: key.consultationId ? null : key.orderId ?? null,
    file_name: null, storage_path: null, uploaded_by: employeeId,
  }).select('*').single()
  if (error) return { error: error.message }
  return { roster: data as Row }
}

// 한 품목 줄의 명단을 통째로 바꾼다. 상담 화면 = 아직 주문에 넘어가지 않은 줄(order_id 없음), 주문 화면 = 그 주문의 줄.
export async function replaceLineRows(admin: SupabaseClient, p: {
  rosterId: string; lineKey: string; orderId: string | null; rows: RosterRowInput[]
}): Promise<string | null> {
  let del = admin.from('erp_delivery_roster_rows').delete().eq('roster_id', p.rosterId).eq('line_key', p.lineKey)
  del = p.orderId ? del.eq('order_id', p.orderId) : del.is('order_id', null)
  const { error: dErr } = await del
  if (dErr) return dErr.message
  if (!p.rows.length) return null
  const payload = p.rows.map((r, i) => ({
    roster_id: p.rosterId, line_key: p.lineKey, order_id: p.orderId,
    seq: i + 1, recipient_name: r.recipient_name, phone: r.phone, zip: r.zip ?? null, addr1: r.addr1, addr2: r.addr2 ?? null,
    item_name_raw: r.item_name_raw ?? null, product_id: r.product_id ?? null, item_code: r.item_code ?? null, item_name: r.item_name ?? null,
    quantity: r.quantity > 0 ? Math.round(r.quantity) : 1, memo: r.memo ?? null, sender_name: r.sender_name ?? null,
    ...(r.sender_phone ? { sender_phone: r.sender_phone } : {}),   // 발송인 연락처 (714) — 적은 줄만 보낸다
  }))
  for (let i = 0; i < payload.length; i += 500) {
    let { error } = await admin.from('erp_delivery_roster_rows').insert(payload.slice(i, i + 500))
    // 714 미적용 — 발송인 연락처 없이 다시
    if (error && is714Missing(error.message)) ({ error } = await admin.from('erp_delivery_roster_rows').insert(payload.slice(i, i + 500).map(x => without714(x))))
    if (error) return error.message
  }
  return null
}

// 품목 줄 원본 파일 기록 교체 — 이전 파일은 Storage 에서도 지운다
export async function replaceLineFile(admin: SupabaseClient, p: {
  rosterId: string; lineKey: string; orderId: string | null; fileName: string; path: string; employeeId: string | null
}): Promise<string | null> {
  let q = admin.from('erp_delivery_roster_files').select('id, storage_path').eq('roster_id', p.rosterId).eq('line_key', p.lineKey)
  q = p.orderId ? q.eq('order_id', p.orderId) : q.is('order_id', null)
  const { data: old } = await q
  if (old?.length) {
    await admin.storage.from(ROSTER_BUCKET).remove(old.map(o => String(o.storage_path)))
    await admin.from('erp_delivery_roster_files').delete().in('id', old.map(o => String(o.id)))
  }
  const { error } = await admin.from('erp_delivery_roster_files').insert({
    roster_id: p.rosterId, line_key: p.lineKey, order_id: p.orderId, file_name: p.fileName, storage_path: p.path, uploaded_by: p.employeeId,
  })
  return error ? error.message : null
}

// 주문에 연결된 명단 줄 (발주서용). 707 미적용이면 빈 배열.
export async function rosterRowsForOrder(admin: SupabaseClient, orderId: string): Promise<RosterRowInput[]> {
  const { data, error } = await admin.from('erp_delivery_roster_rows').select('*')
    .eq('order_id', orderId).order('seq').limit(5000)
  if (error) {
    if (isRosterMissing(error.message)) return []
    throw new Error(error.message)
  }
  return (data ?? []) as unknown as RosterRowInput[]
}

// 상담 → 주문 전환: 상담 명단 줄을 새 주문에 연결.
//  - 품목 줄(line_key)이 이 주문 품목에 있는 줄 (전환 때 주문 품목이 상담 품목 번호를 이어받는다 — 712)
//  - 옛 명단(번호 없음): 상품명 · 품목으로 맞는 줄 + 품목 미연결 줄 (707 규칙 그대로), 상품명이 주문 품목 한 줄에만 맞으면 그 줄 번호도 채운다
// 분할 전환(품목 일부만 주문)은 맞는 줄만 붙는다. 이미 다른 주문에 연결된 줄은 건드리지 않는다.
export async function attachRosterToOrder(admin: SupabaseClient, consultationId: string, orderId: string,
  orderItems: { line_key?: string | null; product_id?: string | null; item_name?: string | null; parent_line_no?: number | null }[]) {
  const { data: roster, error } = await admin.from('erp_delivery_rosters').select('id').eq('consultation_id', consultationId).maybeSingle()
  if (error || !roster) return { attached: 0 }
  let rows: Row[] | null = null
  const sel = await admin.from('erp_delivery_roster_rows').select('id, product_id, item_name, order_id, line_key')
    .eq('roster_id', roster.id).is('order_id', null).limit(5000)
  if (sel.error && is712Missing(sel.error.message)) {
    const legacy = await admin.from('erp_delivery_roster_rows').select('id, product_id, item_name, order_id')
      .eq('roster_id', roster.id).is('order_id', null).limit(5000)
    rows = (legacy.data ?? []) as Row[]
  } else rows = (sel.data ?? []) as Row[]
  if (!rows.length) return { attached: 0 }

  const mains = orderItems.filter(i => !i.parent_line_no)
  const keys = new Set(mains.map(i => i.line_key).filter(Boolean) as string[])
  const pids = new Set(mains.map(i => i.product_id).filter(Boolean) as string[])
  const names = new Set(mains.map(i => normName(i.item_name)).filter(Boolean))
  const byName = new Map<string, string[]>()
  for (const i of mains) if (i.line_key && i.item_name) byName.set(normName(i.item_name), [...(byName.get(normName(i.item_name)) ?? []), i.line_key])

  const plain: string[] = []
  const withKey = new Map<string, string[]>()   // 옛 줄에 채울 줄 번호 → 줄 id
  for (const r of rows) {
    if (r.line_key) { if (keys.has(String(r.line_key))) plain.push(String(r.id)); continue }
    const hit = !r.item_name || (r.product_id && pids.has(String(r.product_id))) || names.has(normName(r.item_name))
    if (!hit) continue
    const cands = r.item_name ? byName.get(normName(r.item_name)) ?? [] : []
    if (cands.length === 1) withKey.set(cands[0], [...(withKey.get(cands[0]) ?? []), String(r.id)])
    else plain.push(String(r.id))
  }
  for (let i = 0; i < plain.length; i += 150) {
    await admin.from('erp_delivery_roster_rows').update({ order_id: orderId }).in('id', plain.slice(i, i + 150))
  }
  for (const [lineKey, ids] of Array.from(withKey.entries())) {
    for (let i = 0; i < ids.length; i += 150) {
      await admin.from('erp_delivery_roster_rows').update({ order_id: orderId, line_key: lineKey }).in('id', ids.slice(i, i + 150))
    }
  }
  // 상담에서 올린 원본 파일 기록도 그 줄이 넘어간 주문을 따라가게 하지는 않는다 — 원본은 상담에 남는다
  return { attached: plain.length + Array.from(withKey.values()).reduce((s, v) => s + v.length, 0) }
}

// 취소 · 재등록: 원래 주문에 붙은 명단 줄 · 직접 올린 명단 머리 · 원본 파일 기록을 새 주문으로 옮긴다
// (재등록 화면은 품목 줄 번호를 그대로 이어받으므로 줄 연결도 유지된다)
export async function moveRosterToOrder(admin: SupabaseClient, fromOrderId: string, toOrderId: string) {
  await Promise.all([
    admin.from('erp_delivery_roster_rows').update({ order_id: toOrderId }).eq('order_id', fromOrderId),
    admin.from('erp_delivery_rosters').update({ order_id: toOrderId }).eq('order_id', fromOrderId),
    admin.from('erp_delivery_roster_files').update({ order_id: toOrderId }).eq('order_id', fromOrderId),
  ]).catch(() => null)
}

// 문서의 보내는분 명의 — 주문(712)이면 주문 값(칸이 있으면 비어 있어도 그 값), 칸이 없으면 상담 값
export async function docSenderName(admin: SupabaseClient, key: RosterKey): Promise<string | null> {
  if (key.orderId && !key.consultationId) {
    const { data } = await admin.from('erp_orders').select('*').eq('id', key.orderId).maybeSingle()
    if (!data) return null
    if ('sender_name' in data) return ((data.sender_name as string) ?? '').trim() || null
    if (!data.consultation_id) return null
    key = { consultationId: data.consultation_id as string }
  }
  if (key.consultationId) {
    const { data } = await admin.from('erp_consultations').select('sender_name').eq('id', key.consultationId).maybeSingle()
    return ((data?.sender_name as string) ?? '').trim() || null
  }
  return null
}
