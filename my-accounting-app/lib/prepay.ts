import type { SupabaseClient } from '@supabase/supabase-js'
import { fetchAllRows } from './fetch-all-rows'
import { kstToday, writeEditLogs, type Editor } from './orders-portal'
import { loadReceivableMap } from './orders-portal-list'
import { logLink } from './match-log'

// ── 선결제 사용 (514, 2026-11-05 사용자 확정 — 시안 docs/mockups/선결제_사용_시안.html) ──
// 선결제 사용 = 주문 결제 수단 하나. 사용 1건 =
//   ① erp_prepayments 차감(deduction, order_id 연결) + ② erp_payment_matches(source_type 'prepay', source_id = ①.id)
// ②로 표준 미수가 통장·카드처럼 줄어든다(뷰 규칙 불변). 해제는 ①②를 함께 지운다.
// 확정 규칙(가안): 주문 상세에서만 사용 · 잔액 초과 차단 · 미수 초과 차단 · 해제는 주문 수정 권한자 누구나(변경 이력 기록).
// 잔액은 매출처(vendor) 단위 = 그 거래처의 모든 매출처 별칭 원장 합 (매출처 허브 선결제 원장과 같은 기준).

import { branchOnly, contactPrepayBalance, hasPrepayContact, MIGRATION_1320_MSG } from './prepay-owner'
import { contactLabel } from './contact-label'
const won = (n: number) => n.toLocaleString('ko-KR')

export interface PrepayBalance { vendor_id: string | null; deposit: number; deduction: number; balance: number }

async function aliasIdsOfVendor(admin: SupabaseClient, vendorId: string): Promise<string[]> {
  const { data } = await admin.from('erp_vendor_aliases')
    .select('id').eq('vendor_id', vendorId).eq('alias_type', 'customer')
  return (data ?? []).map(a => a.id as string)
}

// 주문의 거래처: direct는 erp_orders.vendor_id, 없으면 매출처 별칭의 vendor_id
export async function vendorOfOrder(admin: SupabaseClient, order: { vendor_id?: unknown; customer_alias_id?: unknown }): Promise<string | null> {
  if (order.vendor_id) return order.vendor_id as string
  if (!order.customer_alias_id) return null
  const { data } = await admin.from('erp_vendor_aliases').select('vendor_id').eq('id', order.customer_alias_id as string).maybeSingle()
  return (data?.vendor_id as string | null) ?? null
}

export async function prepayBalanceOf(admin: SupabaseClient, vendorId: string | null, extraAliasId?: string | null): Promise<PrepayBalance> {
  const aliasIds = vendorId ? await aliasIdsOfVendor(admin, vendorId) : []
  if (extraAliasId && !aliasIds.includes(extraAliasId)) aliasIds.push(extraAliasId)
  const out: PrepayBalance = { vendor_id: vendorId, deposit: 0, deduction: 0, balance: 0 }
  if (!aliasIds.length) return out
  const pc = await hasPrepayContact(admin)   // 지점 잔액 = 고객 개인 선결제(1320)를 뺀 줄만
  const r = await fetchAllRows<{ entry_type: string; amount: number | null }>((f, t) =>
    branchOnly(admin.from('erp_prepayments').select('entry_type, amount')
      .eq('direction', 'customer').in('alias_id', aliasIds), pc).range(f, t))
  if ('error' in r) return out
  for (const e of r.data) {
    const a = Number(e.amount ?? 0)
    if (e.entry_type === 'deposit') out.deposit += a
    else out.deduction += a
  }
  out.balance = out.deposit - out.deduction
  return out
}

// 이 주문에 붙은 선결제 사용 합계
export async function prepayUsedOf(admin: SupabaseClient, orderId: string): Promise<number> {
  const { data } = await admin.from('erp_payment_matches').select('amount')
    .eq('order_id', orderId).eq('source_type', 'prepay')
  return (data ?? []).reduce((s, m) => s + Number(m.amount ?? 0), 0)
}

type OrderRow = { id: string; order_no: string | null; source: string | null; canceled_at: string | null; vendor_id: string | null; customer_alias_id: string | null; contact_id?: string | null }

async function loadOrder(admin: SupabaseClient, orderId: string): Promise<OrderRow | null> {
  const { data } = await admin.from('erp_orders')
    .select('id, order_no, source, canceled_at, vendor_id, customer_alias_id, contact_id').eq('id', orderId).maybeSingle()
  return (data as OrderRow | null) ?? null
}

// ── 다른 부서 잔액으로 사용 (1317, 2026-12-08 사용자 결정 — 시안 docs/mockups/선결제_다른부서잔액사용_시안.html) ──
// A업체 B부서가 낸 선결제를 부서끼리 협의해 A업체 C부서 주문에 쓰는 경우. 잔액을 옮기지 않고, C부서 주문에서 B부서 잔액을 골라 바로 쓴다.
//   차감 줄 = B부서 원장(kind 'cross_use', order_id = C부서 주문, used_for_vendor_id = C부서, agree_note = 협의 내용 — 필수)
//   수금 매칭 = C부서 주문(source_type 'prepay'). 해제는 지금과 같다(주문 상세 — 원장 줄 · 매칭을 함께 지운다).
// 고를 수 있는 곳 = 같은 업체(vendors.group_id) 또는 같은 청구처 가족(114) 중 잔액이 있는 매출처.
export const CROSS_KIND = 'cross_use'
export const MIGRATION_1317_MSG = '1317 마이그레이션(선결제 다른 부서 잔액 사용)이 아직 적용되지 않았습니다. SQL 편집기에서 실행해주세요.'
export interface PrepaySource { vendor_id: string; name: string; balance: number; self: boolean }

// 이 매출처와 같은 업체 · 같은 청구처 가족인 매출처(자기 자신 포함, 병합된 곳 제외)
async function relatedVendors(admin: SupabaseClient, vendorId: string): Promise<Map<string, string>> {
  const out = new Map<string, string>()
  type V = { id: string; name: string; status?: string | null; group_id?: string | null; billing_vendor_id?: string | null }
  let me = (await admin.from('vendors').select('id, name, status, group_id, billing_vendor_id').eq('id', vendorId).maybeSingle()).data as V | null
  if (!me) me = (await admin.from('vendors').select('id, name, status').eq('id', vendorId).maybeSingle()).data as V | null   // 114 · group_id 가 없는 환경
  if (!me) return out
  out.set(me.id, me.name)
  const add = (rows: V[] | null | undefined) => { for (const v of rows ?? []) if (v.status !== 'merged') out.set(v.id, v.name) }
  if (me.group_id) {
    const r = await fetchAllRows<V>((f, t) => admin.from('vendors').select('id, name, status').eq('group_id', me!.group_id as string).range(f, t))
    if (!('error' in r)) add(r.data)
  }
  const root = me.billing_vendor_id ?? me.id
  const [kids, rootRow] = await Promise.all([
    admin.from('vendors').select('id, name, status').eq('billing_vendor_id', root),
    admin.from('vendors').select('id, name, status').eq('id', root),
  ])
  if (!kids.error) add(kids.data as V[]); if (!rootRow.error) add(rootRow.data as V[])
  return out
}

// 선결제 사용 창의 "어느 잔액에서 쓰나요?" 목록 — 이 주문의 매출처 + 같은 업체의 다른 매출처 중 잔액이 있는 곳
// 이 주문 고객의 개인 선결제(1320) — 잔액이 있을 때만. 개인 선결제는 그 고객의 주문에서만 쓴다
export interface PersonalPrepay { contact_id: string; label: string; balance: number }
export async function personalPrepayOf(admin: SupabaseClient, order: { contact_id?: unknown; vendor_id?: unknown }): Promise<PersonalPrepay | null> {
  const cid = (order.contact_id as string | null) ?? null
  const bal = await contactPrepayBalance(admin, cid)
  if (!cid || !bal || bal.balance <= 0) return null
  const { data: c } = await admin.from('contacts').select('name').eq('id', cid).maybeSingle()
  let title: string | null = null
  if (order.vendor_id) {
    const { data: a } = await admin.from('contact_assignments').select('title').eq('contact_id', cid).eq('vendor_id', order.vendor_id as string).is('ended_at', null).limit(1)
    title = (a?.[0]?.title as string | null) ?? null
  }
  return { contact_id: cid, label: contactLabel((c?.name as string) ?? '고객', title), balance: bal.balance }
}

export async function listPrepaySources(admin: SupabaseClient, orderId: string): Promise<{ error: string } | { sources: PrepaySource[]; personal: PersonalPrepay | null }> {
  const order = await loadOrder(admin, orderId)
  if (!order) return { error: '주문을 찾을 수 없습니다.' }
  const vendorId = await vendorOfOrder(admin, order)
  const selfBal = await prepayBalanceOf(admin, vendorId, order.customer_alias_id)
  const sources: PrepaySource[] = []
  const personal = await personalPrepayOf(admin, order)
  if (!vendorId) return { sources, personal }
  const rel = await relatedVendors(admin, vendorId)
  sources.push({ vendor_id: vendorId, name: rel.get(vendorId) ?? '이 주문의 매출처', balance: selfBal.balance, self: true })
  const others = Array.from(rel.keys()).filter(id => id !== vendorId)
  if (!others.length) return { sources, personal }
  // 별칭 → 원장 합계를 한 번에(같은 업체 매출처가 수백 곳일 수 있다)
  const aliasVendor = new Map<string, string>()
  for (let i = 0; i < others.length; i += 150) {
    const { data } = await admin.from('erp_vendor_aliases').select('id, vendor_id').eq('alias_type', 'customer').in('vendor_id', others.slice(i, i + 150))
    for (const a of data ?? []) aliasVendor.set(a.id as string, a.vendor_id as string)
  }
  const bal = new Map<string, number>()
  const pcOn = await hasPrepayContact(admin)
  const aliasIds = Array.from(aliasVendor.keys())
  for (let i = 0; i < aliasIds.length; i += 100) {
    const ch = aliasIds.slice(i, i + 100)
    const r = await fetchAllRows<{ alias_id: string; entry_type: string; amount: number | null }>((f, t) =>
      branchOnly(admin.from('erp_prepayments').select('alias_id, entry_type, amount').eq('direction', 'customer').in('alias_id', ch), pcOn).range(f, t))
    if ('error' in r) continue
    for (const e of r.data) { const v = aliasVendor.get(e.alias_id)!; bal.set(v, (bal.get(v) ?? 0) + (e.entry_type === 'deposit' ? 1 : -1) * Number(e.amount ?? 0)) }
  }
  for (const [id, b] of Array.from(bal)) if (b > 0) sources.push({ vendor_id: id, name: rel.get(id) ?? '', balance: b, self: false })
  sources.sort((a, b) => Number(b.self) - Number(a.self) || a.name.localeCompare(b.name, 'ko'))
  return { sources, personal }
}

export async function applyPrepayUse(
  admin: SupabaseClient, orderId: string, rawAmount: unknown, memo: string | null, editor: Editor,
  cross: { fromVendorId?: string | null; agreeNote?: string | null; fromContact?: boolean } = {},
): Promise<{ error: string } | { ok: true; balance: number; outstanding: number }> {
  const order = await loadOrder(admin, orderId)
  if (!order) return { error: '주문을 찾을 수 없습니다.' }
  if (order.source !== 'direct') return { error: '업로드 주문에는 선결제를 사용할 수 없습니다.' }
  if (order.canceled_at) return { error: '취소된 주문입니다.' }
  if (!order.customer_alias_id) return { error: '매출처 별칭이 없는 주문이라 선결제를 사용할 수 없습니다.' }
  const amount = Math.round(Number(String(rawAmount ?? '').replace(/,/g, '')))
  if (!Number.isFinite(amount) || amount <= 0) return { error: '사용 금액을 입력하세요.' }

  const vendorId = await vendorOfOrder(admin, order)
  // 다른 부서 잔액으로 사용(1317) — 같은 업체 · 같은 청구처 가족의 매출처만, 협의 내용 필수
  // 고객 개인 선결제로 사용(1320) — 이 주문의 고객 본인 잔액만
  const personal = cross.fromContact === true
  if (personal) {
    if (!(await hasPrepayContact(admin))) return { error: MIGRATION_1320_MSG }
    if (!order.contact_id) return { error: '이 주문에 고객이 지정돼 있지 않아 고객 개인 선결제를 쓸 수 없습니다. 주문 수정에서 고객을 먼저 고르세요.' }
  }
  const fromId = !personal && cross.fromVendorId && cross.fromVendorId !== vendorId ? cross.fromVendorId : null
  const agree = (cross.agreeNote ?? '').trim().slice(0, 300)
  let fromName = '', myName = '', fromAlias: string | null = null
  if (fromId) {
    if (!vendorId) return { error: '이 주문에 매출처가 연결돼 있지 않아 다른 부서 잔액을 쓸 수 없습니다.' }
    if (agree.length < 2) return { error: '다른 부서의 잔액을 쓸 때는 협의 내용을 적어야 합니다(누구와 협의했는지).' }
    const rel = await relatedVendors(admin, vendorId)
    if (!rel.has(fromId)) return { error: '이 주문의 매출처와 같은 업체가 아닌 매출처의 잔액은 쓸 수 없습니다.' }
    fromName = rel.get(fromId) ?? ''; myName = rel.get(vendorId) ?? ''
    const aliases = await aliasIdsOfVendor(admin, fromId)
    if (!aliases.length) return { error: `${fromName}에 선결제 원장이 없습니다.` }
    fromAlias = aliases[0]
    if (aliases.length > 1) {
      const { data: has } = await admin.from('erp_prepayments').select('alias_id').eq('direction', 'customer').in('alias_id', aliases).limit(1)
      if (has?.[0]?.alias_id) fromAlias = has[0].alias_id as string
    }
  }
  const [bal, recv] = await Promise.all([
    personal ? contactPrepayBalance(admin, order.contact_id).then(b => b ?? { vendor_id: null, deposit: 0, deduction: 0, balance: 0 })
      : fromId ? prepayBalanceOf(admin, fromId) : prepayBalanceOf(admin, vendorId, order.customer_alias_id),
    loadReceivableMap(admin, [orderId]),
  ])
  const outstanding = recv?.get(orderId)?.outstanding ?? 0
  if (amount > outstanding) return { error: `사용 금액(${won(amount)}원)이 이 주문 미수(${won(outstanding)}원)보다 큽니다.` }
  if (amount > bal.balance) return { error: `사용 금액(${won(amount)}원)이 ${fromId ? `${fromName}의 ` : personal ? '고객 개인 ' : ''}선결제 잔액(${won(bal.balance)}원)보다 큽니다.` }

  const today = kstToday()
  const note = memo?.trim() || null
  const { data: led, error: le } = await admin.from('erp_prepayments').insert(fromId ? {
    direction: 'customer', entry_type: 'deduction', alias_id: fromAlias,
    entry_date: today, amount, order_id: orderId,
    kind: CROSS_KIND, used_for_vendor_id: vendorId, agree_note: agree, created_by: editor.employeeId, created_by_name: editor.employeeName,
    memo: [`[다른 부서 사용] ${myName} 주문 ${order.order_no ?? ''} 결제`, `협의: ${agree}`, note].filter(Boolean).join(' · '),
  } : {
    direction: 'customer', entry_type: 'deduction', alias_id: order.customer_alias_id,
    entry_date: today, amount, order_id: orderId,
    ...(personal ? { contact_id: order.contact_id } : {}),
    memo: [`${personal ? '[고객 개인 선결제] ' : ''}주문 ${order.order_no ?? ''} 결제`, editor.employeeName, note].filter(Boolean).join(' · '),
  }).select('id').single()
  if (le || !led) return { error: fromId && /used_for_vendor_id|agree_note|kind|created_by/.test(le?.message ?? '') ? MIGRATION_1317_MSG : `선결제 원장 기록 실패: ${le?.message ?? ''}` }

  const { error: me } = await admin.from('erp_payment_matches').insert({
    order_id: orderId, source_type: 'prepay', source_id: led.id, amount, paid_date: today,
    matched_by: 'manual', memo: fromId
      ? [`다른 부서 선결제 사용 — ${fromName} 잔액`, `협의: ${agree}`, editor.employeeName, note].filter(Boolean).join(' · ')
      : [personal ? '고객 개인 선결제 사용' : '선결제 사용', editor.employeeName, note].filter(Boolean).join(' · '),
  })
  if (me) {
    await admin.from('erp_prepayments').delete().eq('id', led.id)   // 반쪽 기록 방지
    return { error: /check|source_type/i.test(me.message)
      ? '514 마이그레이션(선결제 사용)이 아직 적용되지 않았습니다. SQL 편집기에서 실행해주세요.'
      : `수금 기록 실패: ${me.message}` }
  }
  await writeEditLogs(admin, orderId, editor, [{ field: fromId ? '다른 부서 선결제 사용' : personal ? '고객 개인 선결제 사용' : '선결제 사용', before: null, after: `${won(amount)}원${fromId ? ` — ${fromName} 잔액 · 협의: ${agree}` : ''}${note ? ` (${note})` : ''}` }])
  return { ok: true, balance: bal.balance - amount, outstanding: outstanding - amount }
}

export async function releasePrepay(
  admin: SupabaseClient, orderId: string, matchId: string, editor: Editor, reason: { code: string; text: string } | null = null,
): Promise<{ error: string } | { ok: true }> {
  const { data: m } = await admin.from('erp_payment_matches')
    .select('id, order_id, source_type, source_id, amount').eq('id', matchId).maybeSingle()
  if (!m || m.order_id !== orderId || m.source_type !== 'prepay') return { error: '선결제 사용 기록을 찾을 수 없습니다.' }
  const order = await loadOrder(admin, orderId)
  if (order?.canceled_at) return { error: '취소된 주문의 기록은 해제할 수 없습니다.' }
  const { error: de } = await admin.from('erp_payment_matches').delete().eq('id', matchId)
  if (de) return { error: `해제 실패: ${de.message}` }
  await admin.from('erp_prepayments').delete().eq('id', m.source_id as string).eq('entry_type', 'deduction')
  await logLink(admin, 'unmatch', [{ id: m.id, order_id: orderId, source_type: 'prepay', source_id: m.source_id, amount: m.amount }], '선결제 사용 해제', reason, editor)
  await writeEditLogs(admin, orderId, editor, [{ field: '선결제 사용 해제', before: `${won(Number(m.amount ?? 0))}원`, after: reason ? `사유: ${reason.text}` : null }])
  return { ok: true }
}

// ── 선결제 주문 취소 · 감액 차단 (2026-11-05 사용자 요청) ──────────────────
// 선결제를 받은 주문(자동 입금 source_key pre:direct:<주문id>:n)을 취소하거나 선결제 금액을 줄이면
// 그 입금 기록이 지워지거나 줄어든다. 그 사이 다른 주문에서 이미 쓴 금액이 있으면 매출처 잔액이 마이너스가 되므로 막는다.
//   잔액(변경 후) = 현재 잔액 − 이 주문 자동 입금 합 + 변경 후 이 주문 선결제 합(같은 거래처일 때만)
// newVendorId: 재등록으로 주문처가 바뀌면 새 입금은 다른 거래처 잔액으로 가므로 원래 거래처 계산에서 뺀다.
// 1320: 이 주문의 선결제가 고객 개인 것이면 그 고객의 개인 잔액으로 따진다. newOwnerContactId 를 주면(지점 = null) 주인이 바뀌는 경우도 같은 규칙 —
//   옛 주인 쪽에서는 이 주문 입금이 통째로 빠지므로, 그 잔액이 마이너스가 되면(이미 다른 주문에서 썼으면) 막는다 = "아직 쓰지 않았을 때만 바꿀 수 있다".
export async function prepayReductionBlock(
  admin: SupabaseClient, orderId: string, newDepositTotal: number, newVendorId?: string | null, newOwnerContactId?: string | null,
): Promise<string | null> {
  const pc = await hasPrepayContact(admin)
  const { data: auto } = await admin.from('erp_prepayments')
    .select(pc ? 'amount, contact_id' : 'amount').like('source_key', `pre:direct:${orderId}:%`).eq('entry_type', 'deposit')   // 자동 '차감'(마이너스 품목, :u키)은 빼고 입금만
  const autoRows = (auto ?? []) as unknown as { amount: number | null; contact_id?: string | null }[]
  const oldTotal = autoRows.reduce((s, e) => s + Number(e.amount ?? 0), 0)
  if (oldTotal <= 0) return null
  const order = await loadOrder(admin, orderId)
  if (!order) return null
  const vendorId = await vendorOfOrder(admin, order)
  const oldOwner = autoRows.find(e => e.contact_id)?.contact_id ?? null   // 지금 이 입금의 주인(고객) — 없으면 지점
  const ownerSame = newOwnerContactId === undefined || (newOwnerContactId ?? null) === oldOwner
  const sameVendor = oldOwner ? true : (newVendorId === undefined || newVendorId === vendorId)   // 개인 잔액은 지점과 무관
  const add = sameVendor && ownerSame ? Math.max(0, newDepositTotal) : 0
  if (add >= oldTotal) return null   // 늘리거나 그대로면 문제없음
  const bal = oldOwner ? (await contactPrepayBalance(admin, oldOwner)) ?? { balance: 0 } : await prepayBalanceOf(admin, vendorId, order.customer_alias_id)
  const after = bal.balance - oldTotal + add
  if (after >= 0) return null
  if (oldOwner) {
    const { data: ded } = await admin.from('erp_prepayments').select('order_id').eq('direction', 'customer').eq('entry_type', 'deduction').eq('contact_id', oldOwner).not('order_id', 'is', null).order('entry_date', { ascending: false }).limit(3)
    const ids = Array.from(new Set((ded ?? []).map(d => d.order_id as string)))
    const { data: os } = ids.length ? await admin.from('erp_orders').select('id, order_no').in('id', ids) : { data: [] as { id: string; order_no: string | null }[] }
    const nos = (os ?? []).map(o => o.order_no).filter(Boolean).join(', ')
    return `이 주문으로 받은 고객 개인 선결제 중 ${won(-after)}원이 이미 다른 주문에서 사용됐습니다${nos ? ` (사용한 주문: ${nos})` : ''}. 그 주문의 결제 내역에서 선결제 사용을 해제한 뒤 다시 시도하세요.`
  }

  // 이 거래처에서 선결제를 쓴 주문 (최근 3건) — 어디서 해제하면 되는지 안내
  const aliasIds = vendorId ? await aliasIdsOfVendor(admin, vendorId) : []
  if (order.customer_alias_id && !aliasIds.includes(order.customer_alias_id)) aliasIds.push(order.customer_alias_id)
  let usedIn = ''
  if (aliasIds.length) {
    const { data: ded } = await admin.from('erp_prepayments')
      .select('order_id, amount, entry_date').eq('direction', 'customer').eq('entry_type', 'deduction')
      .in('alias_id', aliasIds).not('order_id', 'is', null).is(pc ? 'contact_id' : 'settlement_id', null)
      .order('entry_date', { ascending: false }).limit(3)
    const ids = Array.from(new Set((ded ?? []).map(d => d.order_id as string)))
    if (ids.length) {
      const { data: os } = await admin.from('erp_orders').select('id, order_no').in('id', ids)
      const no = new Map((os ?? []).map(o => [o.id as string, (o.order_no as string) ?? '']))
      usedIn = ` (사용한 주문: ${ids.map(id => no.get(id)).filter(Boolean).join(', ')})`
    }
  }
  return `이 주문으로 받은 선결제 중 ${won(-after)}원이 이미 다른 주문에서 사용됐습니다${usedIn}. `
    + `그 주문의 결제 내역에서 선결제 사용을 해제한 뒤 다시 시도하세요.`
}

// ── 선결제 사용 창의 [원장 보기] (2026-12-30 사용자 결정 — 시안 docs/mockups/선결제_메모표시_시안.html) ──
// 창 안에서 고른 잔액의 원장을 펼쳐 본다 — 다른 화면으로 가지 않고, 주문 권한만으로 본다.
//   source = 'personal'(이 주문 고객의 개인 선결제) 또는 매출처 id(이 주문의 매출처 · 같은 업체의 다른 부서 — 사용 창 목록에 나올 수 있는 곳만).
//   memo = 자동 문구('주문 D… 자동 등록 (…)' · '주문 D… 결제 · 이름')를 떼고 사람이 적은 부분만. 없으면 null.
export interface PrepayLedgerLine { id: string; entry_date: string; entry_type: 'deposit' | 'deduction'; amount: number; balance: number; order_id: string | null; order_no: string | null; memo: string | null }
const userNote = (memo: string | null, orderNo: string | null): string | null => {
  let m = (memo ?? '').trim()
  if (!m) return null
  m = m.replace(/^\[(고객 개인 선결제|다른 부서 사용|기존 ERP 미수 차감)\]\s*/, '')
  const auto = m.match(/^주문\s+\S*\s+자동 (등록|차감)\s*\([^)]*\)\s*(?:—\s*)?/)
  if (auto) return m.slice(auto[0].length).trim() || null
  if (orderNo && m.startsWith(`주문 ${orderNo} 결제`)) {
    const rest = m.slice(`주문 ${orderNo} 결제`.length).split(' · ').map(x => x.trim()).filter(Boolean)
    return rest.length > 1 ? rest.slice(1).join(' · ') : null   // 첫 조각 = 처리한 직원 이름
  }
  return m
}
export async function loadPrepayLedgerFor(admin: SupabaseClient, orderId: string, source: string): Promise<{ error: string } | { lines: PrepayLedgerLine[]; deposit: number; deduction: number; balance: number }> {
  const order = await loadOrder(admin, orderId)
  if (!order) return { error: '주문을 찾을 수 없습니다.' }
  const pc = await hasPrepayContact(admin)
  type Row = { id: string; entry_date: string; entry_type: 'deposit' | 'deduction'; amount: number | null; memo: string | null; order_id: string | null; created_at: string | null }
  let rows: Row[] = []
  if (source === 'personal') {
    if (!pc || !order.contact_id) return { lines: [], deposit: 0, deduction: 0, balance: 0 }
    const r = await fetchAllRows<Row>((f, t) => admin.from('erp_prepayments').select('id, entry_date, entry_type, amount, memo, order_id, created_at')
      .eq('direction', 'customer').eq('contact_id', order.contact_id as string).order('id').range(f, t))
    if ('error' in r) return { error: r.error }
    rows = r.data
  } else {
    const vendorId = await vendorOfOrder(admin, order)
    if (!vendorId) return { error: '이 주문에 매출처가 연결돼 있지 않습니다.' }
    if (source !== vendorId && !(await relatedVendors(admin, vendorId)).has(source)) return { error: '이 주문에서 볼 수 있는 선결제 원장이 아닙니다.' }
    const aliasIds = await aliasIdsOfVendor(admin, source)
    if (source === vendorId && order.customer_alias_id && !aliasIds.includes(order.customer_alias_id)) aliasIds.push(order.customer_alias_id)
    for (let i = 0; i < aliasIds.length; i += 100) {
      const r = await fetchAllRows<Row>((f, t) => branchOnly(admin.from('erp_prepayments').select('id, entry_date, entry_type, amount, memo, order_id, created_at')
        .eq('direction', 'customer').in('alias_id', aliasIds.slice(i, i + 100)), pc).order('id').range(f, t))
      if ('error' in r) return { error: r.error }
      rows.push(...r.data)
    }
  }
  rows.sort((a, b) => a.entry_date.localeCompare(b.entry_date) || (a.entry_type === b.entry_type ? String(a.created_at ?? '').localeCompare(String(b.created_at ?? '')) : a.entry_type === 'deposit' ? -1 : 1))
  const orderIds = Array.from(new Set(rows.map(r => r.order_id).filter((x): x is string => !!x)))
  const no = new Map<string, string | null>()
  for (let i = 0; i < orderIds.length; i += 150) {
    const { data } = await admin.from('erp_orders').select('id, order_no').in('id', orderIds.slice(i, i + 150))
    for (const o of data ?? []) no.set(o.id as string, (o.order_no as string | null) ?? null)
  }
  let bal = 0, deposit = 0, deduction = 0
  const lines = rows.map(r => {
    const a = Number(r.amount ?? 0)
    if (r.entry_type === 'deposit') { bal += a; deposit += a } else { bal -= a; deduction += a }
    const orderNo = r.order_id ? no.get(r.order_id) ?? null : null
    return { id: r.id, entry_date: r.entry_date, entry_type: r.entry_type, amount: a, balance: bal, order_id: r.order_id, order_no: orderNo, memo: userNote(r.memo, orderNo) }
  })
  return { lines, deposit, deduction, balance: bal }
}
