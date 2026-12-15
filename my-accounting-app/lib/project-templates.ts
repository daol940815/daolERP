// 프로젝트 유형(시작 구성) · 할 일 단계 (1603, docs/project-track.md — 시안 docs/mockups/프로젝트_유형_명단_시안.html 1~3절)
// 유형은 만들 때 단계 · 할 일 · 명단 · 탭을 깔아 주는 시작 구성일 뿐 묶어 두지 않는다(만든 뒤 프로젝트마다 자유롭게 고침).
// 1차는 기본 구성을 여기(코드)에 둔다 — 바꿀 때 요청(2026-12-10 사용자 "제안대로"). 유형 관리 화면은 2차.

import type { ProjectKind } from '@/lib/projects'

export interface Phase { key: string; name: string; start?: string | null; end?: string | null }
export type TemplateId = 'holiday' | 'bazaar' | 'special' | 'general'
export const TEMPLATE_IDS: TemplateId[] = ['holiday', 'bazaar', 'special', 'general']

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
  { id: 'general', name: '일반', short: '빈 구성(지금과 같음)', kind: null, phases: [], todos: [], lists: [], hidden_tabs: [] },
]
export const templateOf = (id: string | null | undefined) => TEMPLATES.find(t => t.id === id) ?? null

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
