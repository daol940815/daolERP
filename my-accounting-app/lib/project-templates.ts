// 프로젝트 유형(시작 구성) · 할 일 단계 (1603, docs/project-track.md — 시안 docs/mockups/프로젝트_유형_명단_시안.html 1~3절)
// 유형은 만들 때 단계 · 할 일 · 명단 · 탭을 깔아 주는 시작 구성일 뿐 묶어 두지 않는다(만든 뒤 프로젝트마다 자유롭게 고침).
// 1차는 기본 구성을 여기(코드)에 둔다 — 바꿀 때 요청(2026-12-10 사용자 "제안대로"). 유형 관리 화면은 2차.

import type { ProjectKind } from '@/lib/projects'

export interface Phase { key: string; name: string; start?: string | null; end?: string | null }
export type TemplateId = 'holiday' | 'bazaar' | 'special' | 'gift' | 'party' | 'expo' | 'print' | 'general'
export const TEMPLATE_IDS: TemplateId[] = ['holiday', 'bazaar', 'special', 'gift', 'party', 'expo', 'print', 'general']

/** 숨길 수 있는 탭(일정 · 할 일은 늘 보임) */
export type OptionalTab = 'lists' | 'collect' | 'posts' | 'money' | 'vendors' | 'files' | 'rounds'
export const OPTIONAL_TABS: OptionalTab[] = ['lists', 'collect', 'posts', 'money', 'vendors', 'files', 'rounds']

export interface ProjectTemplate {
  id: TemplateId
  name: string
  short: string
  kind: ProjectKind | null
  phases: string[]
  todos: { title: string; phase: number }[]
  lists: string[]          // LIST_PRESETS id
  hidden_tabs: OptionalTab[]
  account?: string         // 비용 기본 계정 추천(계정 코드) — 없으면 성격 기본(KIND_ACCOUNT_CODE)
}

export const TEMPLATES: ProjectTemplate[] = [
  {
    id: 'holiday', name: '명절 운영', short: '카탈로그 · 아웃콜 · 아르바이트 · 주문기간 · 수금', kind: 'client',
    phases: ['준비', '배포 · 아웃콜', '주문기간 운영', '수금 · 정산'],
    todos: [
      { title: '원가표 작성', phase: 0 },
      { title: '카탈로그 파일 제작', phase: 0 },
      { title: '카탈로그 인쇄 발주', phase: 0 },
      { title: '아르바이트 구인 공고', phase: 0 },
      { title: '아르바이트 근로계약서 · 보안서약서', phase: 1 },
      { title: '카탈로그 배포', phase: 1 },
      { title: '배송 대상 아웃콜 마치기', phase: 1 },
      { title: '폐쇄몰(고도몰) 오픈 · 상품 등록', phase: 2 },
      { title: '주문 응대 · 발주 확인', phase: 2 },
      { title: '폐쇄몰 종료', phase: 2 },
      { title: '수금 독촉', phase: 3 },
      { title: '아르바이트 정산', phase: 3 },
    ],
    lists: ['outcall'],
    hidden_tabs: ['vendors'],
  },
  {
    id: 'bazaar', name: '적십자바자회', short: '제안 · 지점별 발송 · 사무가구 · 정산 · 수금', kind: 'client',
    phases: ['제안', '준비 · 발송', '행사', '회수 · 정산 · 수금'],
    todos: [
      { title: '상품 제안서 작성', phase: 0 },
      { title: '선정 결과 받기', phase: 0 },
      { title: '지점별 주문 목록 받기', phase: 1 },
      { title: '물품 준비', phase: 1 },
      { title: '지점별 발송', phase: 1 },
      { title: '사무가구 준비', phase: 1 },
      { title: '행사 당일 운영', phase: 2 },
      { title: '사무가구 회수', phase: 3 },
      { title: '행사 결과 정산', phase: 3 },
      { title: '지점별 수금', phase: 3 },
    ],
    lists: ['branch_ship', 'furniture'],
    hidden_tabs: [],
  },
  {
    id: 'special', name: '특판', short: '품목 선정 · 배송 · 정산', kind: 'client',
    phases: ['품목 선정', '주문 · 배송', '정산'],
    todos: [
      { title: '후보 품목 제안', phase: 0 },
      { title: '품목 선정', phase: 0 },
      { title: '주문 입력', phase: 1 },
      { title: '배송 확인', phase: 1 },
      { title: '정산 · 수금', phase: 2 },
    ],
    lists: ['candidates'],
    hidden_tabs: [],
  },
  // ── 2026-12-29 사용자 "나머지도 시안대로" (docs/mockups/프로젝트_성격_유형_정리_시안.html 2절) ──
  {
    id: 'gift', name: '거래처 명절 선물', short: '대상 · 발주 · 발송 · 정산', kind: 'internal', account: '5107',   // 접대비 — 세무사 확인 대상
    phases: ['대상 정하기', '발주 · 발송', '정산'],
    todos: [
      { title: '선물 대상 확정', phase: 0 },
      { title: '선물 품목 · 단가 정하기', phase: 0 },
      { title: '품목 발주', phase: 1 },
      { title: '발송 확인', phase: 1 },
      { title: '비용 정산', phase: 2 },
    ],
    lists: ['gift_targets'],
    hidden_tabs: ['vendors'],
  },
  {
    id: 'party', name: '송년회 · 워크숍', short: '장소 · 참석 인원 · 정산', kind: 'internal',
    phases: ['준비', '행사', '정산'],
    todos: [
      { title: '장소 예약', phase: 0 },
      { title: '참석 인원 확정', phase: 0 },
      { title: '행사 진행', phase: 1 },
      { title: '비용 정산', phase: 2 },
    ],
    lists: ['attendees'],
    hidden_tabs: ['vendors'],
  },
  {
    id: 'expo', name: '박람회 · 전시', short: '신청 · 부스 · 반출 · 회수', kind: 'promo',
    phases: ['신청', '준비', '행사', '정산'],
    todos: [
      { title: '참가 신청', phase: 0 },
      { title: '부스 제작', phase: 1 },
      { title: '물품 반출', phase: 1 },
      { title: '행사 운영', phase: 2 },
      { title: '물품 회수', phase: 3 },
      { title: '비용 정산', phase: 3 },
    ],
    lists: ['expo_items'],
    hidden_tabs: [],
  },
  {
    id: 'print', name: '카탈로그 · 인쇄물', short: '원고 · 시안 · 인쇄 · 배포', kind: 'promo',
    phases: ['제작', '인쇄 발주', '배포'],
    todos: [
      { title: '원고 · 시안 확정', phase: 0 },
      { title: '인쇄 발주', phase: 1 },
      { title: '입고 확인', phase: 1 },
      { title: '배포', phase: 2 },
    ],
    lists: ['distribute'],
    hidden_tabs: ['vendors'],
  },
  { id: 'general', name: '일반', short: '빈 구성(지금과 같음)', kind: null, phases: [], todos: [], lists: [], hidden_tabs: [] },
]
export const templateOf = (id: string | null | undefined) => TEMPLATES.find(t => t.id === id) ?? null
/** 유형이 정하는 성격과 지금 성격이 다르면 그 성격(알림용). 일반 · 유형 없음이면 null */
export const kindMismatch = (template: string | null | undefined, kind: ProjectKind): ProjectKind | null => {
  const t = templateOf(template)
  return t?.kind && t.kind !== kind ? t.kind : null
}

export const newPhaseKey = () => `p${Date.now().toString(36)}${Math.random().toString(36).slice(2, 5)}`
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/

/** 단계 정리 — 이름 필수, key 중복 제거, 기간은 날짜 형식만 */
export function cleanPhases(raw: unknown): Phase[] {
  if (!Array.isArray(raw)) return []
  const seen = new Set<string>()
  const out: Phase[] = []
  for (const x of raw.slice(0, 12)) {
    if (!x || typeof x !== 'object') continue
    const o = x as Record<string, unknown>
    const name = String(o.name ?? '').trim().slice(0, 30)
    const key = String(o.key ?? '').trim().slice(0, 30) || newPhaseKey()
    if (!name || seen.has(key)) continue
    seen.add(key)
    const start = typeof o.start === 'string' && DATE_RE.test(o.start) ? o.start : null
    const end = typeof o.end === 'string' && DATE_RE.test(o.end) && (!start || o.end >= start) ? o.end : null
    out.push({ key, name, start, end })
  }
  return out
}

export interface PhaseStat { key: string; name: string; start: string | null; end: string | null; total: number; done: number; finished: boolean; current: boolean }

/** 단계별 할 일 집계 + '지금' 단계 = 끝나지 않은 첫 단계.
 *  끝남 = 할 일이 있으면 모두 완료 / 할 일이 없으면 단계 종료일이 지남. */
export function phaseStats(phases: Phase[], todos: { phase_key?: string | null; done_at: string | null }[], today: string): PhaseStat[] {
  let curSet = false
  return phases.map(ph => {
    const ts = todos.filter(t => t.phase_key === ph.key)
    const done = ts.filter(t => t.done_at).length
    const finished = ts.length ? done === ts.length : !!ph.end && ph.end < today
    const current = !finished && !curSet
    if (current) curSet = true
    return { key: ph.key, name: ph.name, start: ph.start ?? null, end: ph.end ?? null, total: ts.length, done, finished, current }
  })
}
