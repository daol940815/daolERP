// 배송명단 공용 로직 — 707(2026-11-09) 상담 단위 명단 → 712(2026-12-08) 품목 줄 단위 명단
//  - 명단은 품목 줄(line_key)에 붙는다. 품목 줄에서 올리면 명단의 모든 줄이 그 품목으로 연결되고 제품명 칸은 보지 않는다.
//  - 양식 = 발주서 배송명단 시트와 같은 양식(NO. · 발송인 · 발송인 연락처 · 수령인 · 주소 · 연락처 · 제품명 · 수량 · 배송메모).
//    707 표준 양식(NO · 수령인 · 연락처 · 우편번호 · 주소 · 상세주소 · 상품명 · 수량 · 배송메모)도 계속 받는다(머리줄로 구분).
//  - 지점 · 샘플 품목도 명단이 있으면 기본 배송지 대신 명단 주소로 나간다(판매가는 배송종류 그대로).
//  - 발송인: 명단 줄에 적힌 값 → 보내는분 명의 → 품목 주문시기가 상시면 다올커머스 · 명절이면 빈칸(2026-12-11 사용자 결정). 발송인 연락처는 발송인이 있을 때만 회사 대표번호, 없으면 빈칸.
//  - 우편번호: 항목만 두고 확인·경고·결합 없음 (주소 앞에 붙이지 않는다).
//  - 매입처 자체 발주서 양식(lib/custom-po.ts, 대경사과)은 명단 자동 채움 대상 아님.
import * as XLSX from 'xlsx'
import { ROSTER_COMPANY_SENDER, isAlwaysSeason, keepSenderPhone, rosterFallbackSender } from './roster-sender'

// 발주서 배송명단 시트 머리줄 — lib/po-form.ts ROSTER_HEADERS 가 이 값을 쓴다(한 곳)
export const ROSTER_PO_HEADERS = ['NO.', '발송인', '발송인 연락처', '수령인', '주소', '연락처', '제품명', '수량', '배송메모'] as const
// 707 표준 양식 — 예전에 받아 둔 파일도 올릴 수 있게 남긴다
export const ROSTER_TEMPLATE_HEADERS = ['NO', '수령인', '연락처', '우편번호', '주소', '상세주소', '상품명', '수량', '배송메모'] as const
export const ROSTER_MIGRATION_HINT =
  '707 마이그레이션(배송명단)이 아직 적용되지 않았습니다. SQL 편집기에서 실행해주세요.'
export const ROSTER_712_HINT =
  '712 마이그레이션(품목별 배송명단)이 아직 적용되지 않았습니다. SQL 편집기에서 실행해주세요.'
export const isRosterMissing = (msg: string) =>
  /erp_delivery_roster|delivery-rosters|relation .* does not exist|bucket/i.test(msg)
export const is712Missing = (msg: string) => /line_key|sender_name|erp_delivery_roster_files/i.test(msg)
export const ROSTER_BUCKET = 'delivery-rosters'
export const ROSTER_MAX_BYTES = 5 * 1024 * 1024
export const ROSTER_MAX_ROWS = 5000

// 헤더 비교용 정규화 — 공백·괄호 안 설명("(선택)")·마침표 무시
export const normHeader = (v: unknown) =>
  String(v ?? '').replace(/\([^)]*\)/g, '').replace(/[\s.]/g, '').trim()
// 상품명 매칭용 정규화 — 공백·대소문자 무시
export const normName = (v: unknown) => String(v ?? '').replace(/\s+/g, '').toLowerCase()

export interface RosterRowInput {
  id?: string | null
  seq: number
  recipient_name: string | null
  phone: string | null
  zip: string | null
  addr1: string | null
  addr2: string | null
  item_name_raw: string | null
  product_id: string | null
  item_code: string | null
  item_name: string | null       // 연결된 품목 상품명 (null = 미연결)
  quantity: number
  memo: string | null
  line_key?: string | null       // 붙은 품목 줄 (712) — null = 미연결 또는 옛 명단(상품명 연결)
  sender_name?: string | null    // 명단에 적힌 발송인 (712) — 비면 보내는분 명의 → 주문시기
  sender_phone?: string | null   // 명단에 적힌 발송인 연락처 (714) — 비면 발송인이 있을 때 회사 대표번호
  order_id?: string | null       // 연결된 주문 (상담 명단은 전환 때 채워진다)
}

// 연결 후보 = 상담 품목 또는 주문 품목의 본 상품 줄 (부자재 · 배송비 줄 제외는 호출부에서)
export interface RosterItemCandidate {
  line_key: string | null
  product_id: string | null
  item_code: string | null
  item_name: string
  option: string | null          // 옵션 · 비고 (상담 = option_note, 주문 = memo) — 같은 상품 두 줄을 구분하는 표시
  order_kind: string | null
  quantity: number
  order_season?: string | null   // 주문시기 (708) — 명단 시트 받기의 발송인(명의가 없을 때)
}

// 품목 줄 표시 이름 — 같은 상품이 여러 줄이면 옵션까지
export const lineLabel = (c: { item_name: string | null; option?: string | null }) =>
  [c.item_name ?? '', c.option?.trim() ? `(${c.option.trim()})` : ''].filter(Boolean).join(' ')

const t = (v: unknown) => {
  const s = String(v ?? '').trim()
  return s || null
}
const toInt = (v: unknown) => {
  const n = Number(String(v ?? '').replace(/[^\d-]/g, ''))
  return Number.isFinite(n) && n > 0 ? Math.round(n) : 0
}

// 상품명(또는 품번)으로 품목 줄 찾기 — '여러 품목 한 번에 올리기'용. 정확 일치만, 두 줄 이상 맞으면 옵션 표기('상품명 (옵션)')로 좁히고
// 그래도 여러 줄이면 연결하지 않는다(임의 연결 금지 — 화면에서 사용자가 고른다)
export function linkItem(raw: string | null, cands: RosterItemCandidate[]): RosterItemCandidate | null {
  if (!raw) return null
  const key = normName(raw)
  const byLabel = cands.filter(c => normName(lineLabel(c)) === key)
  if (byLabel.length === 1) return byLabel[0]
  const byName = cands.filter(c => normName(c.item_name) === key)
  if (byName.length === 1) return byName[0]
  if (byName.length > 1) return null
  const byCode = cands.filter(c => c.item_code && normName(c.item_code) === key)
  return byCode.length === 1 ? byCode[0] : null
}

type Layout = 'po' | 'legacy'
// 명단 파일 읽기. 헤더가 다르면 error에 어느 열이 다른지 담아 돌려준다.
//  - line: 품목 줄에서 올린 경우 — 모든 줄을 그 줄로 연결(제품명 칸은 보지 않고, 다르면 name_mismatch 로 알려준다)
//  - cands: '여러 품목 한 번에 올리기' — 제품명으로 품목 줄을 찾는다
//  - companyName · docSender: 발송인 칸이 이 값(회사명 · 지금의 보내는분 명의 — 양식 받기가 미리 채운 값)이면 비운 것으로 본다(나중에 명의를 바꿔도 따라가게)
export function parseRosterWorkbook(buffer: Buffer, opts: {
  line?: RosterItemCandidate | null; cands?: RosterItemCandidate[]; companyName?: string; docSender?: string | null
}): { rows: RosterRowInput[]; skipped: number; name_mismatch: string[] } | { error: string } {
  const wb = XLSX.read(buffer, { type: 'buffer' })
  const wsName = wb.SheetNames[0]
  if (!wsName) return { error: '시트가 없는 파일입니다.' }
  const grid = XLSX.utils.sheet_to_json<unknown[]>(wb.Sheets[wsName], { header: 1, raw: false, defval: '' })
  const headerIdx = grid.findIndex(r => r.some(c => normHeader(c) === '수령인'))
  if (headerIdx < 0) return { error: `배송명단 양식이 아닙니다 — 머리줄에 ${ROSTER_PO_HEADERS.join(' | ')} 가 있어야 합니다. "양식 받기"로 받은 파일에 작성해주세요.` }

  const header = grid[headerIdx].map(normHeader)
  const same = (want: readonly string[]) => want.every((w, i) => header[i] === normHeader(w))
  const layout: Layout | null = same(ROSTER_PO_HEADERS) ? 'po' : same(ROSTER_TEMPLATE_HEADERS) ? 'legacy' : null
  if (!layout) {
    const bad: string[] = []
    ROSTER_PO_HEADERS.forEach((w, i) => { if (header[i] !== normHeader(w)) bad.push(`${i + 1}번째 열: "${w}" 자리에 "${grid[headerIdx][i] ?? ''}"`) })
    return { error: `발주서 배송명단 양식과 열이 다릅니다 — ${bad.join(', ')}. 열 순서와 이름을 양식 그대로 맞춰주세요.` }
  }

  const rows: RosterRowInput[] = []
  const mismatch = new Set<string>()
  let skipped = 0
  let seq = 0
  const ignore = new Set([opts.companyName, opts.docSender].map(v => normName(v ?? '')).filter(Boolean))
  for (const r of grid.slice(headerIdx + 1)) {
    let sender: unknown, senderTel: unknown, name: unknown, phone: unknown, zip: unknown, addr1: unknown, addr2: unknown, item: unknown, qty: unknown, memo: unknown
    if (layout === 'po') [, sender, senderTel, name, addr1, phone, item, qty, memo] = r
    else [, name, phone, zip, addr1, addr2, item, qty, memo] = r
    // 양식 받기로 미리 채운 칸(NO · 발송인 · 제품명 · 수량)만 있는 줄은 빈 줄
    if ([name, phone, addr1, addr2].every(v => !t(v))) continue
    if (!t(name) && !t(addr1)) { skipped++; continue }     // 수령인도 주소도 없는 줄은 버림
    if (rows.length >= ROSTER_MAX_ROWS) return { error: `명단이 ${ROSTER_MAX_ROWS}줄을 넘습니다. 나눠서 올려주세요.` }
    const raw = t(item)
    const hit = opts.line ?? linkItem(raw, opts.cands ?? [])
    if (opts.line && raw && normName(raw) !== normName(opts.line.item_name) && normName(raw) !== normName(lineLabel(opts.line))) mismatch.add(raw)
    const snd = t(sender)
    seq += 1
    rows.push({
      seq, recipient_name: t(name), phone: t(phone), zip: t(zip), addr1: t(addr1), addr2: t(addr2),
      item_name_raw: raw,
      product_id: hit?.product_id ?? null, item_code: hit?.item_code ?? null, item_name: hit?.item_name ?? null,
      line_key: hit?.line_key ?? null,
      quantity: toInt(qty) || 1,
      memo: t(memo),
      sender_name: snd && !ignore.has(normName(snd)) ? snd : null,
      sender_phone: keepSenderPhone(senderTel),   // 발송인 연락처 (714) — 회사 대표번호와 같으면 저장 안 함
    })
  }
  if (!rows.length) return { error: '명단 줄이 없습니다. 머리줄 아래에 수령인 · 주소를 적어주세요.' }
  return { rows, skipped, name_mismatch: Array.from(mismatch).slice(0, 5) }
}

// 발주서 배송명단용 — 주소는 addr1 + 상세만 (우편번호 결합 금지)
export const rosterAddr = (r: { addr1: string | null; addr2: string | null }) =>
  [r.addr1, r.addr2].filter(Boolean).join(' ')

// 발송인 — 명단 줄 → 보내는분 명의 → (둘 다 없을 때) 품목 주문시기로 (2026-12-11 사용자 결정, 12-10 '항상 빈칸'을 고침)
//   주문시기 '상시'(또는 비어 있음 — 기본값이 생기기 전 줄) = 다올커머스 · 그 밖(27설 · 27추석 등 명절) = 빈칸.
//   명의 · 명단 줄 발송인이 있으면 주문시기와 상관없이 그 값. 한 발주서에 상시 · 명절이 섞이면 품목 줄마다 따로.
export { ROSTER_COMPANY_SENDER, isAlwaysSeason, rosterFallbackSender, keepSenderPhone }
export const rosterSender = (r: { sender_name?: string | null } | null | undefined, docSender: string | null | undefined, season?: string | null) =>
  t(r?.sender_name) ?? t(docSender) ?? rosterFallbackSender(season)
// 발송인 연락처 — 명단 줄에 적은 번호(714, 2026-12-22) → 없으면 발송인이 있을 때만 회사 대표번호, 없으면 빈칸
export const rosterSenderTel = (sender: string, tel: string, rowPhone?: string | null) => t(rowPhone) ?? (sender ? tel : '')
// 714 미적용 환경 재시도용 — 발송인 연락처 칸을 뺀 사본
export const is714Missing = (m?: string | null) => !!m && /sender_phone/i.test(m)
export function without714<T extends Record<string, unknown>>(r: T): Omit<T, 'sender_phone'> {
  const out: Record<string, unknown> = { ...r }
  delete out.sender_phone
  return out as Omit<T, 'sender_phone'>
}

const XL_WIDTHS = [6, 18, 14, 22, 48, 16, 28, 8, 24]
const styleHead = (ws: import('exceljs').Worksheet) => {
  ws.getRow(1).font = { name: '맑은 고딕', size: 10, bold: true }
  ws.getRow(1).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFF1F5F9' } }
  XL_WIDTHS.forEach((w, i) => { ws.getColumn(i + 1).width = w })
}

// 양식 받기 — 발주서 배송명단 시트 양식. 발송인 · 발송인 연락처 · 제품명을 미리 채운다.
// 개별 품목은 수량만큼 줄(최대 500, 줄마다 수량 1), 그 외는 한 줄(수량 = 품목 수량).
export async function buildRosterTemplate(opts: {
  sender: string; tel: string; item?: string | null; quantity?: number | null; individual?: boolean
  season?: string | null          // 품목 주문시기 — 보내는분 명의가 없을 때 발송인(상시 = 다올커머스, 명절 = 빈칸)
}): Promise<Buffer> {
  const sender = opts.sender.trim() || rosterFallbackSender(opts.season)
  const ExcelJS = (await import('exceljs')).default
  const wb = new ExcelJS.Workbook()
  const ws = wb.addWorksheet('배송명단')
  ws.addRow([...ROSTER_PO_HEADERS])
  const qty = Math.max(1, Math.round(Number(opts.quantity) || 1))
  const n = opts.individual ? Math.min(qty, 500) : 1
  for (let i = 0; i < n; i++) {
    ws.addRow([i + 1, sender, rosterSenderTel(sender, opts.tel), '', '', '', opts.item ?? '', opts.individual ? 1 : qty, ''])
  }
  styleHead(ws)
  return Buffer.from(await wb.xlsx.writeBuffer())
}

// 명단 시트 받기 — 지금 명단을 발주서 배송명단 시트 양식 그대로
export async function buildRosterExcel(rows: RosterRowInput[], opts: {
  docSender: string | null; tel: string; labelOf?: (r: RosterRowInput) => string
  seasonOf?: (r: RosterRowInput) => string | null   // 그 명단 줄이 붙은 품목의 주문시기
}): Promise<Buffer> {
  const ExcelJS = (await import('exceljs')).default
  const wb = new ExcelJS.Workbook()
  const ws = wb.addWorksheet('배송명단')
  ws.addRow([...ROSTER_PO_HEADERS])
  rows.forEach((r, i) => {
    const sender = rosterSender(r, opts.docSender, opts.seasonOf?.(r))
    ws.addRow([i + 1, sender, rosterSenderTel(sender, opts.tel, r.sender_phone), r.recipient_name ?? '', rosterAddr(r), r.phone ?? '',
      opts.labelOf?.(r) ?? r.item_name ?? r.item_name_raw ?? '', r.quantity, r.memo ?? ''])
  })
  styleHead(ws)
  return Buffer.from(await wb.xlsx.writeBuffer())
}

// 712 미적용 환경 재시도용 — 712 칸(line_key · sender_name)을 뺀 사본
export function without712<T extends Record<string, unknown>>(r: T): Omit<T, 'line_key' | 'sender_name'> {
  const out: Record<string, unknown> = { ...r }
  delete out.line_key
  delete out.sender_name
  return out as Omit<T, 'line_key' | 'sender_name'>
}
