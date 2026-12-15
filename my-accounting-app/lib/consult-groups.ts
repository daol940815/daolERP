// 상담일지 — 보내는분 그룹 · 그룹별 결제 정보 · 결제 진행 요청 대기 (713, 2026-12-10 사용자 결정)
//  시안 docs/mockups/보내는분별_분할주문_결제요청_시안.html · 인수인계 docs/order-system-track.md
//  · 상담 품목마다 보내는분을 정한다(비우면 상담의 보내는분 명의). 주문서는 보내는분별로 1건 — 주문서 한 건 = 보내는분 한 명.
//  · 그룹 = 본 상품 줄의 보내는분(처음 나온 순서). 부자재는 본 상품을 따라가고, 배송비 줄은 적은 보내는분 → 상담 명의 → 첫 그룹.
//  · 결제 정보는 상담 공통 한 벌이 기본, 그룹만 따로 적을 수 있다(own). 결제 진행 요청은 그룹마다(대기 = pay_request, 나간 것 = sent).
//  · 상담에서 정한 값은 주문서에 미리 채워지고, 실제로 보내는 것은 주문서를 저장하는 시점의 값이다.
// 화면 · 서버 공용(순수 함수만) — DB를 읽는 것은 lib/consult-groups-server.ts
import {
  PAY_REQ_METHODS, PAY_REQ_METHOD_LABEL, PAY_REQ_VAT_LABEL, payReqNeedsCard, payReqNeedsVat,
  type PayReqMethod, type PayReqVat,
} from '@/lib/work-requests'

export const CONSULT_713_HINT = '713 마이그레이션(상담 품목 보내는분 · 그룹별 결제)이 아직 적용되지 않았습니다. SQL 편집기에서 713_consult_item_sender_pay_groups.sql을 실행해주세요.'
export const is713Missing = (m?: string | null) => !!m && /pay_groups|erp_consultation_items.*sender_name|sender_name.*erp_consultation_items|column .*sender_name/i.test(m)

export const normSender = (v: unknown) => String(v ?? '').replace(/\s+/g, ' ').trim()
export const senderLabel = (s: string) => s || '보내는분 없음'

// ── 그룹 나누기 ─────────────────────────────────────────
export interface SenderLine {
  line_no: number                    // 1부터 — parent_line_no 가 가리키는 번호
  parent_line_no?: number | null     // 부자재 · 옵션 줄이 딸린 본 상품 줄
  sender_name?: string | null        // 품목 줄의 보내는분(비면 상담 명의)
  is_shipping?: boolean | null       // 배송비 줄
  line_key?: string | null
  item_name?: string | null
  quantity?: number | null
  line_total?: number | null
}
export interface SenderGroup {
  sender: string                     // '' = 보내는분 없음
  line_nos: number[]                 // 이 그룹의 모든 줄(본 상품 · 부자재 · 배송비)
  main_line_keys: string[]           // 본 상품 줄 번호(712) — 어느 주문으로 갔는지 대조
  total: number                      // 상담 합계(판매)
  summary: string                    // "선물세트 A 10 · 선물세트 B 5"
  main_count: number
}

/** 줄마다 실제 보내는분 — 그룹 순서(groups)와 함께 돌려준다 */
export function lineSenders(lines: SenderLine[], docSender: string | null | undefined): { senders: Map<number, string>; order: string[] } {
  const doc = normSender(docSender)
  const byNo = new Map(lines.map(l => [l.line_no, l]))
  const isChild = (l: SenderLine) => !!l.parent_line_no && l.parent_line_no !== l.line_no && byNo.has(l.parent_line_no)
  const senders = new Map<number, string>()
  const order: string[] = []
  // 1) 본 상품 — 적은 값 → 상담 명의
  for (const l of lines) {
    if (isChild(l) || l.is_shipping) continue
    const s = normSender(l.sender_name) || doc
    senders.set(l.line_no, s)
    if (!order.includes(s)) order.push(s)
  }
  if (!order.length) order.push(doc)   // 본 상품이 없으면(배송비만) 상담 명의 한 그룹
  // 2) 배송비 줄(딸린 줄 아님) — 적은 보내는분(그룹에 있을 때) → 상담 명의(그룹에 있을 때) → 첫 그룹
  for (const l of lines) {
    if (isChild(l) || !l.is_shipping) continue
    const own = normSender(l.sender_name)
    senders.set(l.line_no, own && order.includes(own) ? own : order.includes(doc) ? doc : order[0])
  }
  // 3) 부자재 · 옵션 — 본 상품을 따라간다(본 상품의 본 상품까지)
  for (const l of lines) {
    if (!isChild(l)) continue
    let p = byNo.get(l.parent_line_no as number), guard = 0
    while (p && isChild(p) && guard++ < 5) p = byNo.get(p.parent_line_no as number)
    senders.set(l.line_no, (p && senders.get(p.line_no)) ?? order[0])
  }
  return { senders, order }
}

export function senderGroups(lines: SenderLine[], docSender: string | null | undefined): SenderGroup[] {
  const { senders, order } = lineSenders(lines, docSender)
  const byNo = new Map(lines.map(l => [l.line_no, l]))
  return order.map(sender => {
    const mine = lines.filter(l => senders.get(l.line_no) === sender)
    const mains = mine.filter(l => !l.is_shipping && !(l.parent_line_no && l.parent_line_no !== l.line_no && byNo.has(l.parent_line_no)))
    return {
      sender,
      line_nos: mine.map(l => l.line_no),
      main_line_keys: mains.map(l => l.line_key).filter((k): k is string => !!k),
      total: mine.reduce((s, l) => s + (Number(l.line_total) || 0), 0),
      summary: mains.map(l => `${String(l.item_name ?? '').trim()} ${Number(l.quantity) || 0}`).join(' · '),
      main_count: mains.length,
    }
  })
}

// ── 그룹별 결제 설정(pay_groups 한 칸) ─────────────────────────────────
export type PayAmountMode = 'full' | 'part'
/** 주문 전환 때 보낼 결제 진행 요청(대기) — 기존 결제 진행 요청(906)과 같은 정보. 카드 · 계산서 이메일은 결제 정보 칸을 쓴다 */
export interface PayRequestPreset {
  assignee_ids: string[]
  method: PayReqMethod
  vat_kind: PayReqVat | null
  amount_mode: PayAmountMode         // full = 주문의 미결제 금액 전부(저장 시점) · part = 일부
  amount: number                     // part 일 때만
  memo: string | null
  set_by?: string | null             // 정한 사람(직원 id) — 주문서에서 그대로 보내면 이 사람이 요청자
  set_by_name?: string | null
  set_at?: string | null
}
export interface PayGroupEntry {
  sender: string
  own: boolean                       // 이 그룹은 결제 정보 따로 — false 면 상담 공통 값
  card_id: string | null
  invoice_email: string | null
  pay_request: PayRequestPreset | null
  sent: { request_id: string; order_id: string; at: string } | null   // 실제로 나간 요청
  order_id?: string | null           // 이 그룹으로 처음 저장한 주문(품목 줄 번호로 못 찾을 때 대비)
}
export const emptyPayGroup = (sender: string): PayGroupEntry => ({ sender, own: false, card_id: null, invoice_email: null, pay_request: null, sent: null, order_id: null })
export const emptyPayPreset = (): PayRequestPreset => ({ assignee_ids: [], method: PAY_REQ_METHODS[0], vat_kind: null, amount_mode: 'full', amount: 0, memo: null })

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const str = (v: unknown) => String(v ?? '').trim() || null

/** 받은 값을 대기 요청 모양으로 — 형식만 본다(직원 · 카드 존재 여부는 서버가 따로 확인) */
export function cleanPayPreset(raw: unknown): PayRequestPreset | null {
  if (!raw || typeof raw !== 'object') return null
  const r = raw as Record<string, unknown>
  const method = PAY_REQ_METHODS.includes(r.method as PayReqMethod) ? r.method as PayReqMethod : null
  if (!method) return null
  const ids = Array.from(new Set((Array.isArray(r.assignee_ids) ? r.assignee_ids : []).filter((x): x is string => typeof x === 'string' && UUID.test(x)))).slice(0, 1)
  const vat: PayReqVat | null = payReqNeedsVat(method) && (r.vat_kind === 'taxable' || r.vat_kind === 'exempt') ? r.vat_kind : null
  const part = r.amount_mode === 'part'
  return {
    assignee_ids: ids, method, vat_kind: vat, amount_mode: part ? 'part' : 'full',
    amount: part ? Math.max(0, Math.round(Number(r.amount) || 0)) : 0,
    memo: str(r.memo)?.slice(0, 500) ?? null,
    set_by: typeof r.set_by === 'string' && UUID.test(r.set_by) ? r.set_by : null,
    set_by_name: str(r.set_by_name), set_at: str(r.set_at),
  }
}
export function cleanPayGroup(raw: unknown): PayGroupEntry | null {
  if (!raw || typeof raw !== 'object') return null
  const r = raw as Record<string, unknown>
  const sent = r.sent && typeof r.sent === 'object' ? r.sent as Record<string, unknown> : null
  return {
    sender: normSender(r.sender),
    own: r.own === true,
    card_id: r.own === true && typeof r.card_id === 'string' && UUID.test(r.card_id) ? r.card_id : null,
    invoice_email: r.own === true ? str(r.invoice_email) : null,
    pay_request: cleanPayPreset(r.pay_request),
    sent: sent && typeof sent.request_id === 'string' && typeof sent.order_id === 'string'
      ? { request_id: sent.request_id, order_id: sent.order_id, at: String(sent.at ?? '') } : null,
    order_id: typeof r.order_id === 'string' && UUID.test(r.order_id) ? r.order_id : null,
  }
}
export const cleanPayGroups = (raw: unknown): PayGroupEntry[] =>
  (Array.isArray(raw) ? raw : []).map(cleanPayGroup).filter((g): g is PayGroupEntry => !!g)

/** 주문서에서 보낸 값이 상담에서 정한 값 그대로인지 — 그대로면 요청자 = 상담에서 정한 사람 */
export const samePayPreset = (a: PayRequestPreset | null | undefined, b: PayRequestPreset | null | undefined) =>
  !!a && !!b && a.method === b.method && (a.vat_kind ?? null) === (b.vat_kind ?? null) && a.amount_mode === b.amount_mode
  && (a.amount_mode === 'full' || a.amount === b.amount) && (a.memo ?? '') === (b.memo ?? '')
  && a.assignee_ids.length === b.assignee_ids.length && a.assignee_ids.every(id => b.assignee_ids.includes(id))

/** 저장 전 검사 — 문제 문구 또는 null. hasCard = 이 그룹이 쓸 결제 카드가 있는지, total = 그 주문(그룹)의 합계(일부 금액 상한) */
export function payPresetProblem(p: PayRequestPreset, ctx: { hasCard: boolean; total?: number | null; where?: string }): string | null {
  const at = ctx.where ? `${ctx.where}: ` : ''
  if (!p.assignee_ids.length) return `${at}결제 진행 담당을 고르세요.`
  if (payReqNeedsVat(p.method) && !p.vat_kind) return `${at}과세 구분(과세 · 면세)을 고르세요.`
  if (payReqNeedsCard(p.method) && !ctx.hasCard) return `${at}결제 방식이 카드 수기입니다 — 결제 정보의 결제 카드를 골라 주세요.`
  if (p.amount_mode === 'part') {
    if (!(p.amount > 0)) return `${at}요청 금액을 입력하세요.`
    if (ctx.total != null && p.amount > ctx.total) return `${at}요청 금액 ${p.amount.toLocaleString('ko-KR')}원이 합계 ${ctx.total.toLocaleString('ko-KR')}원보다 큽니다.`
  }
  return null
}
/** 한 줄 요약 — "이가상 · 카드 · 단말기 · 과세 · 전액" */
export function payPresetLine(p: PayRequestPreset, nameOf: (id: string) => string | null | undefined): string {
  return [
    p.assignee_ids.map(id => nameOf(id) ?? '').filter(Boolean).join(', ') || null,
    PAY_REQ_METHOD_LABEL[p.method],
    p.vat_kind ? PAY_REQ_VAT_LABEL[p.vat_kind] : null,
    p.amount_mode === 'full' ? '전액' : `${p.amount.toLocaleString('ko-KR')}원`,
  ].filter(Boolean).join(' · ')
}
