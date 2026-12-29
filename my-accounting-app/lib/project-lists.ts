// 프로젝트 체크 명단 (1602, docs/project-track.md) — 화면 · 서버 공용 규칙
// 줄 = 매출처(지점) · 고객 담당자(마스터) 또는 자유 항목, 칸 = 프로젝트마다 정한다. 값은 vals JSONB.

export type ListColType = 'check' | 'select' | 'number' | 'date' | 'text' | 'employee'
export const LIST_COL_TYPES: ListColType[] = ['check', 'select', 'number', 'date', 'text', 'employee']
export const LIST_COL_TYPE_LABEL: Record<ListColType, string> = { check: '체크', select: '선택', number: '숫자', date: '날짜', text: '글', employee: '직원' }

export interface ListColumn { key: string; label: string; type: ListColType; options?: string[]; hidden?: boolean }
export type ListRowKind = 'vendor' | 'free'
export const LIST_ROW_KIND_LABEL: Record<ListRowKind, string> = { vendor: '매출처(지점) · 담당자', free: '자유 항목' }

export type ListVal = string | number | boolean | null
export type ListVals = Record<string, ListVal>

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/
const UUID_RE = /^[0-9a-f-]{36}$/i

export const newColKey = () => `c${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`

/** 칸 정의 정리 — 이름 · 종류 검사, 선택지 다듬기, 같은 key 중복 제거 */
export function cleanColumns(raw: unknown): ListColumn[] {
  if (!Array.isArray(raw)) return []
  const seen = new Set<string>()
  const out: ListColumn[] = []
  for (const c of raw.slice(0, 30)) {
    if (!c || typeof c !== 'object') continue
    const o = c as Record<string, unknown>
    const key = String(o.key ?? '').trim().slice(0, 40) || newColKey()
    const label = String(o.label ?? '').trim().slice(0, 40)
    const type = String(o.type ?? '') as ListColType
    if (!label || !LIST_COL_TYPES.includes(type) || seen.has(key)) continue
    seen.add(key)
    const col: ListColumn = { key, label, type }
    if (type === 'select') {
      const opts = (Array.isArray(o.options) ? o.options : String(o.options ?? '').split(/[,·\n]/))
        .map(x => String(x).trim()).filter(Boolean).slice(0, 20)
      col.options = Array.from(new Set(opts))
    }
    if (o.hidden) col.hidden = true
    out.push(col)
  }
  return out
}

const TRUE_WORDS = new Set(['o', 'y', 'yes', 'v', '1', 'true', '예', '네', '완료', '확인', '함', '○', '●', '√'])

/** 값 하나를 칸 종류에 맞게 바꾼다(빈 값 = null). 맞지 않으면 { error } */
export function coerceVal(col: ListColumn, raw: unknown): { v: ListVal } | { error: string } {
  if (raw === null || raw === undefined || (typeof raw === 'string' && raw.trim() === '')) return { v: col.type === 'check' ? false : null }
  switch (col.type) {
    case 'check':
      if (typeof raw === 'boolean') return { v: raw }
      return { v: TRUE_WORDS.has(String(raw).trim().toLowerCase()) }
    case 'number': {
      const n = typeof raw === 'number' ? raw : Number(String(raw).replace(/[,\s원개]/g, ''))
      return Number.isFinite(n) ? { v: n } : { error: `${col.label}: 숫자가 아닙니다 (${String(raw).slice(0, 20)})` }
    }
    case 'date': {
      const s = String(raw).trim().replace(/[./]/g, '-')
      const m = s.match(/^(\d{4})-(\d{1,2})-(\d{1,2})$/) ?? s.match(/^(\d{1,2})-(\d{1,2})$/)
      if (!m) return { error: `${col.label}: 날짜 형식이 아닙니다 (${String(raw).slice(0, 20)})` }
      const [y, mo, d] = m.length === 4 && m[1].length === 4 ? [m[1], m[2], m[3]] : [new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Seoul' }).format(new Date()).slice(0, 4), m[1], m[2]]
      const v = `${y}-${mo.padStart(2, '0')}-${d.padStart(2, '0')}`
      return DATE_RE.test(v) ? { v } : { error: `${col.label}: 날짜 형식이 아닙니다` }
    }
    case 'select': {
      const s = String(raw).trim()
      const hit = (col.options ?? []).find(o => o === s) ?? (col.options ?? []).find(o => o.replace(/\s/g, '') === s.replace(/\s/g, ''))
      return hit ? { v: hit } : { error: `${col.label}: 선택지(${(col.options ?? []).join(' · ')})에 없는 값입니다 (${s.slice(0, 20)})` }
    }
    case 'employee': {
      const s = String(raw).trim()
      return UUID_RE.test(s) ? { v: s } : { error: `${col.label}: 직원을 골라 주세요` }
    }
    default:
      return { v: String(raw).slice(0, 500) }
  }
}

/** 기록용 문자열 */
export const valText = (v: ListVal | undefined) => (v === null || v === undefined ? '' : typeof v === 'boolean' ? (v ? '체크' : '해제') : String(v))

/** 줄이 완료 기준을 채웠는가 */
export const isRowDone = (vals: ListVals, doneKey: string | null) => !!doneKey && vals[doneKey] === true

/** 이름 대조용 정규화(공백 · 법인 표기 제거) */
export const normName = (s: string) => s.replace(/\s+|\(주\)|㈜|주식회사/g, '').toLowerCase()
/** 담당자 이름에서 존칭 · 직함 떼기("권오병 부장님" → "권오병") */
export const bareContactName = (s: string) => s.trim().replace(/\s*님$/, '').split(/\s+/)[0] ?? ''

/** 명단 견본 — 새 명단 창 · 프로젝트 유형(템플릿)이 같이 쓴다. 칸 key 는 견본 안에서만 고유하면 된다. */
export interface ListPreset { id: string; name: string; row_kind: ListRowKind; columns: ListColumn[]; done_key: string | null; hint: string }
export const LIST_PRESETS: ListPreset[] = [
  {
    id: 'outcall', name: '배송 대상 아웃콜', row_kind: 'vendor', done_key: 'called', hint: '명절 — 지점에 전화해 배송 여부를 확인',
    columns: [
      { key: 'ship', label: '배송 여부', type: 'select', options: ['예', '아니오', '미정'] },
      { key: 'called', label: '통화 완료', type: 'check' },
      { key: 'call_date', label: '통화일', type: 'date' },
      { key: 'memo', label: '메모', type: 'text' },
    ],
  },
  {
    id: 'branch_ship', name: '지점별 발송', row_kind: 'vendor', done_key: 'sent', hint: '바자회 — 받은 지점별 품목 · 수량 목록을 붙여 넣고 발송 체크',
    columns: [
      { key: 'item', label: '품목', type: 'text' },
      { key: 'qty', label: '수량', type: 'number' },
      { key: 'sent', label: '발송', type: 'check' },
      { key: 'invoice', label: '송장', type: 'text' },
      { key: 'memo', label: '메모', type: 'text' },
    ],
  },
  {
    id: 'furniture', name: '사무가구 반출 · 회수', row_kind: 'free', done_key: 'back', hint: '바자회 — 테이블 · 의자 · 천막 등 반출과 회수',
    columns: [
      { key: 'qty', label: '수량', type: 'number' },
      { key: 'out', label: '반출', type: 'check' },
      { key: 'back', label: '회수', type: 'check' },
      { key: 'memo', label: '메모', type: 'text' },
    ],
  },
  {
    id: 'gift_targets', name: '선물 대상', row_kind: 'vendor', done_key: 'sent', hint: '거래처 선물 — 보낼 매출처 · 품목 · 수량과 발송',
    columns: [
      { key: 'item', label: '품목', type: 'text' },
      { key: 'qty', label: '수량', type: 'number' },
      { key: 'sent', label: '발송', type: 'check' },
      { key: 'memo', label: '메모', type: 'text' },
    ],
  },
  {
    id: 'attendees', name: '참석자', row_kind: 'free', done_key: 'attend', hint: '송년회 · 워크숍 — 참석 여부',
    columns: [
      { key: 'attend', label: '참석', type: 'check' },
      { key: 'memo', label: '메모', type: 'text' },
    ],
  },
  {
    id: 'expo_items', name: '반출 물품', row_kind: 'free', done_key: 'back', hint: '박람회 · 전시 — 부스 물품 반출과 회수',
    columns: [
      { key: 'qty', label: '수량', type: 'number' },
      { key: 'out', label: '반출', type: 'check' },
      { key: 'back', label: '회수', type: 'check' },
      { key: 'memo', label: '메모', type: 'text' },
    ],
  },
  {
    id: 'distribute', name: '지점별 배포', row_kind: 'vendor', done_key: 'sent', hint: '카탈로그 · 인쇄물 — 지점별 배포 수량과 발송',
    columns: [
      { key: 'qty', label: '수량', type: 'number' },
      { key: 'sent', label: '발송', type: 'check' },
      { key: 'memo', label: '메모', type: 'text' },
    ],
  },
  {
    id: 'candidates', name: '후보 품목', row_kind: 'free', done_key: 'picked', hint: '특판 — 제안할 품목과 선정 결과',
    columns: [
      { key: 'proposed', label: '제안', type: 'check' },
      { key: 'picked', label: '선정', type: 'check' },
      { key: 'price', label: '단가', type: 'number' },
      { key: 'memo', label: '메모', type: 'text' },
    ],
  },
]
