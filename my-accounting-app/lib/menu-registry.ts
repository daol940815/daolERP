// 메뉴 목록 — 단일 원천 (docs/ui-reorg-track.md, 재배치안 v2)
//
// 사이드바 4영역·업무 선택 화면·페이지 접근 가드가 모두 이 목록을 읽는다. 항목을 옮기거나
// 이름을 바꿀 때는 이 파일만 고친다. 화면 코드(경로)는 옮기지 않았다 — 메뉴 위치·이름만.
// 노출 규칙: 그룹의 권한 키(GroupKey)에 조회 이상 / 'my'는 전원 / 'team'은 승인권.

import { AREAS, type AreaKey, type GroupKey } from '@/lib/permissions'

export type MenuGroupKey = GroupKey | 'my' | 'team'

export interface MenuItem {
  label: string
  href: string
  // 활성 판정용 접두(기본 href). 상세 경로(/orders/123 등)도 이 항목으로 잡힌다.
  prefix?: string
  // 사이드바 하위 동적 목록: 계좌별·카드별 바로가기
  dynamic?: 'banks' | 'cards'
  // 고정 하위 항목 (세금계산서 4종 등)
  children?: { label: string; href: string; exact?: boolean }[]
  wip?: boolean           // 준비 중 (비활성)
  exact?: boolean         // 활성 판정을 정확 일치로
  // 그룹과 다른 권한이 필요한 항목 (예: 내 업무 그룹의 '내 고객'은 고객 권한 필요)
  requires?: GroupKey
  // 아르바이트(employment_type=parttime)에게 숨기고 주소 접근도 막는 항목 (2026-11-30 휴가 목록 → 연차 내역)
  noParttime?: boolean
  // 전 직원 휴가를 보는 권한자에게만 보이는 항목 (2026-12-07, lib/leave-visibility.ts isLeaveViewer — 연차 내역).
  // 숨기기만 한다 — 화면(/hr/leaves)이 권한 없는 직원을 내 대시보드 › 내 연차 탭으로 보내고, API 가 따로 막는다.
  leaveViewer?: boolean
  // 마스터 계정에게만 보이는 항목 (2026-12-21, 212 급여 · 퇴직연금 — 사용자 결정: 마스터 외 접근 불가). 숨기기만 — 화면 · API가 salaryAccess 로 따로 막는다.
  masterOnly?: boolean
  // 작성 전용 화면 — 그 그룹의 수정 권한자에게만 보인다 (2026-12-29). 숨기기만 하고, 화면은 page.tsx 의 RequireEdit 가 막는다
  editOnly?: boolean
  salaryOnly?: boolean   // 급여 · 퇴직연금 — 마스터 또는 급여 담당만(lib/salary-access.ts, 214)
}

// 그룹 소속 영역. 'all' = 모든 영역 사이드바에 나오는 공통 그룹(내 업무 — 2026-10-01: 회계·재무·인사·총무만 보는
// 직원도 출근 체크·근태·휴가·업무일지를 써야 하므로 영업·주문에서 떼어 전 영역 공통으로)
export type MenuArea = AreaKey | 'all'

export interface MenuGroup {
  key: MenuGroupKey   // 권한 그룹 — 같은 권한의 그룹이 한 영역에 둘이면 id 로 구분
  id?: string         // 화면용 키(사이드바 접기 상태 · React key). 없으면 key
  area: MenuArea
  label: string
  items: MenuItem[]
  foldDefault?: boolean   // 기본 접힘
}

// 보고자료 그룹 항목 — 영업 · 주문과 회계 · 재무 두 영역이 같은 목록을 쓴다
const REPORT_ITEMS: MenuItem[] = [
  { label: '매출정산', href: '/reports/print/sales', noParttime: true },      // 일일 매출정산 (A3 가로)
  { label: '매입정산', href: '/reports/print/purchase', noParttime: true, wip: true },   // 매입처 정산 — 시안 결정 대기
]

export const MENU: MenuGroup[] = [
  // ── 영업 · 주문 ─────────────────────────────────────
  { key: 'my', area: 'all', label: '내 업무', items: [
    // 2026-12-07 메뉴 정리(사용자 결정, 시안 docs/mockups/내업무_메뉴정리_대시보드탭_시안.html) — 10개 → 4개(권한자 5개)
    //  내 대시보드 = 탭 [요약 | 일정 | 근태 | 내 연차] — 옛 내 일정(/me/schedule) · 근태(/hr/attendance)는 리다이렉트
    //  일지 = 탭 [업무일지 | 영업일지] — 옛 /me/worklog · /me/journal 은 리다이렉트
    //  내 정보(/me/profile)는 사이드바 위 내 이름을 눌러 연다 · 도움말(/me/help)은 '이 화면 도움말' 창의 전체 목록에서 연다
    //  (두 화면 모두 그대로 있고 메뉴에서만 빠짐 — 소속은 EXTRA_PATH_OWNERS 의 /me)
    { label: '내 대시보드', href: '/me', exact: true },
    { label: '업무 요청', href: '/me/requests' },   // 받은/보낸 요청 (900, 2026-10-16) — 사이드바 배지는 AreaSidebar
    { label: '프로젝트 내역', href: '/me/projects' },   // 행사 등 주문이 아닌 일 — 원본 연결로 돈 합산 · 진행 기록 · 이전 회차 (1600, 2026-12-03)
    // '내 고객'(/sales-hub?mine=1) 메뉴는 2026-12-03 폐지 — 매출처 관리와 같은 화면인데 이름이 달라 헷갈림(사용자 결정).
    // 내 대시보드 '담당 지점' · '담당 고객' 카드가 매출처 관리(지점 · 고객)을 담당직원 = 나로 걸어서 연다. 옛 주소는 같은 필터로 열린다.
    { label: '일지', href: '/me/logs' },
    // 연차 내역 = 휴가 목록(전 직원 휴가 + 3단계 결재) | 연차 관리(인사 · 총무 조회 권한자만) 탭 (2026-11-30 통합).
    // 2026-12-07: 권한자(인사 · 총무 조회 · 휴가 결재자 · 마스터)에게만 — 그 밖의 직원은 내 대시보드 › 내 연차 탭
    { label: '연차 내역', href: '/hr/leaves', noParttime: true, leaveViewer: true },
  ]},
  { key: 'customers', area: 'sales', label: '거래처 관리', items: [
    // 고객 관리(거래처 담당자, /sales-hub/contacts)는 매출처 관리 안의 [지점 기준|고객 기준] 토글로 진입
    // (2026-09-29 사용자 확정 (b) — 사이드바 항목 없음)
    { label: '매출처 관리', href: '/sales-hub' },
    { label: '매입처 관리', href: '/orders/purchase-hub' },
  ]},
  { key: 'orders', area: 'sales', label: '주문 · 발주', items: [
    { label: '상담일지', href: '/orders/consultations' },
    // 주문 진행 요청 — 상담일지에서 주고받은 요청만 (내가 받은 | 내가 보낸 탭, 2026-12-02 실무자 요청 · 상담일지 요청 카드에서 분리)
    { label: '주문 진행 요청', href: '/orders/requests' },
    { label: '주문내역', href: '/orders', exact: true },   // 2026-11-12 '주문 현황'에서 이름 변경(사용자 결정)
    { label: '신규 주문', href: '/orders/new', editOnly: true },
    { label: '발주서', href: '/orders/purchase' },
    { label: '배송 관리', href: '/orders/delivery', wip: true },
    { label: '품목 관리', href: '/orders/products' },
    // 재고 관리 (1400, 2026-11-23) — 선매입 재고 / 샘플 재고 탭. 옛 주소 /orders/sample-stock 은 리다이렉트 스텁
    { label: '재고 관리', href: '/orders/stock' },
  ]},
  // 보고자료 (docs/report-print-track.md, 2026-12-09 사용자 지시 "상위 항목으로 분리, 매출정산 · 매입정산 하위") — 출력용 보고서.
  // 권한은 주문 · 발주 조회(key 'orders'), 매입가 · 마진이 보여 아르바이트 제외. 회계 · 재무 영역에도 같은 그룹(아래 reports-finance).
  { key: 'orders', id: 'reports-sales', area: 'sales', label: '보고자료', items: REPORT_ITEMS },
  { key: 'collections', area: 'sales', label: '수금 · 정산 작업', items: [
    // 결제 확인 — 탭 5개(2026-11-18): 전체 현황 / 매칭 대기 / 결제 안내 대상 / 입금대장(전 기록 없는 입금 · 입금 매칭) / 계산서 확인. 이전 설명: 매칭 대기 / 기록 없는 입금(전 입금 매칭) / 결제 안내 대상(전 수금 대상) / 계산서 확인(전 계산서 발행 대상)
    // 2026-11-16 통합. 옛 주소 /erp-matching · /reports/erp-receivables · /sales-cycle 은 리다이렉트 스텁(EXTRA_PATH_OWNERS)
    { label: '결제 확인', href: '/payments' },
    // 회계 · 재무에서도 열린다(EXTRA_PATH_OWNERS) — 회계 또는 수금 · 정산 작업 권한 중 하나 (2026-11-12 사용자 결정)
    { label: '카드번호 매출처 연결', href: '/card-sales/customer-links' },
    // 매입 결제 예외(/purchase-cycle)는 매입처 관리의 '결제 예외' 탭으로 통합 (2026-09-30 통합 7)
  ]},
  { key: 'team', area: 'sales', label: '팀 관리', items: [
    { label: '주문 수정 승인', href: '/orders/approvals' },
    // 휴가 승인은 내 업무 › 연차 내역(휴가 목록 탭)으로 통합 (2026-11-04)
    { label: '팀 업무 현황', href: '/me/team-worklog' },
  ]},

  // ── 회계 · 재무 ─────────────────────────────────────
  { key: 'accounting', area: 'finance', label: '회계 · 재무', items: [
    { label: '파일 업로드', href: '/upload' },
    { label: '통장 내역', href: '/transactions', dynamic: 'banks' },   // 거래 내역 / 분류 작업 탭 (2026-09-30 통합 5)
    { label: '카드 내역', href: '/cards', dynamic: 'cards' },   // 매출 / 법인카드 탭 (2026-09-30 통합)
    // 계산서 목록(매출·매입 × 과세·면세 칩) / 매입 분류 탭 — 하위 5개 항목은 삭제 (2026-09-30 통합 6)
    { label: '계산서 내역', href: '/tax-invoices' },
    { label: '현금영수증', href: '/cash-receipts' },
    { label: '미수금 관리', href: '/reports/receivables-aging' },
    { label: '미지급금 관리', href: '/reports/payables-aging' },
    { label: '매출처 관리', href: '/sales-hub' },
    { label: '매입처 관리', href: '/purchase-hub' },
  ]},
  { key: 'orders', id: 'reports-finance', area: 'finance', label: '보고자료', items: REPORT_ITEMS },
  { key: 'closing', area: 'finance', label: '결산 · 세무 자료', foldDefault: true, items: [
    { label: '월별 손익현황', href: '/reports/monthly-pl' },
    { label: '예상 부가세', href: '/reports/vat-estimate' },
    { label: '분개 자료', href: '/journal' },
    { label: '계정별 원장', href: '/ledger' },
    { label: '거래처 원장', href: '/vendor-ledger' },
    { label: '기초잔액', href: '/opening-balances' },   // 계정과목 / 거래처 탭 (2026-09-30 통합)
    { label: '계정과목', href: '/accounts' },
  ]},
  { key: 'tools', area: 'finance', label: '점검 · 정리 도구', foldDefault: true, items: [
    { label: '매출처 연결 키워드', href: '/erp-aliases?type=customer', prefix: '/erp-aliases' },
    { label: '매입처 연결 키워드', href: '/erp-aliases?type=purchase', prefix: '/erp-aliases?type=purchase' },
    { label: '키워드 관리', href: '/keywords' },   // 통장 키워드 · 계산서 키워드 탭 (2026-11-26)
    { label: '거래처 중복 정리', href: '/vendor-dedup' },
    { label: '거래처 정산 대조', href: '/reports/vendor-reconciliation' },
    { label: '이중계상 검사', href: '/reports/double-count' },
    { label: 'ERP VIP 선결제', href: '/reports/erp-special' },
  ]},

  // ── 인사 · 총무 ─────────────────────────────────────
  { key: 'hr', area: 'hr', label: '인사 · 총무', items: [
    { label: '계정 관리', href: '/employees' },   // 2026-12-01 '직원 · 계정 · 권한'에서 이름 변경
    { label: '근태 현황', href: '/hr/admin' },
    { label: '연차 내역', href: '/hr/leaves', noParttime: true, leaveViewer: true },   // 휴가 목록 + 연차 관리(207) 탭 통합 (2026-11-30)
    // 아르바이트 관리(211, 2026-12-17) — 모집 · 면접 / 근무자 / 근무 기록 / 정산 · 지급 / 설정. 담당 직원의 근무 확인은 /me/parttime(내 업무)
    { label: '아르바이트 관리', href: '/hr/parttime', noParttime: true },
    // 급여 · 퇴직연금(212, 2026-12-21) — 월급 이력 · 급여대장 · DC 퇴직연금 부담금 · 납입 내역. 마스터 또는 급여 담당(214, 2026-12-22)
    { label: '급여 · 퇴직연금', href: '/hr/salary', noParttime: true, salaryOnly: true },
    { label: '스케줄', href: '/hr/schedule' },
  ]},

  // ── 경영 현황 ───────────────────────────────────────
  { key: 'mgmt', area: 'mgmt', label: '경영 현황', items: [
    { label: '대시보드', href: '/', exact: true },
    { label: '자금 · 계좌', href: '/reports/cash' },   // 계좌 통합현황 / 자금일보 탭 (2026-09-30 통합)
    { label: '대출 관리', href: '/loans' },
    { label: '스케줄', href: '/hr/schedule' },   // 인사·총무와 공유 — 사장님용 인원·일정 현황 (2026-10-23)
    { label: '거래처별 매출 분석', href: '/reports/vendor-sales' },
    { label: '거래처별 수익성 분석', href: '/reports/vendor-profitability' },
    { label: '업무 요청 현황', href: '/reports/work-requests' },   // 전 직원 요청 현황 (900, 조회 전용)
    { label: '매출처 관리', href: '/sales-hub' },
    { label: '매입처 관리', href: '/purchase-hub' },
  ]},
]

// 경로 → 이 경로를 담고 있는 (영역, 그룹) 목록. 상세 경로는 접두 일치로 잡는다.
// 메뉴에 없는 경로(드릴다운 /source/…, 상세 /orders/[id] 등)는 접두가 가장 긴 항목을 따른다.
// 'all' 그룹의 경로는 네 영역 모두에 속한다 — 어느 영역에서 들어가도 그 영역에 머문다.
const expandArea = (area: MenuArea): AreaKey[] => area === 'all' ? AREAS.map(a => a.key) : [area]

/** 아르바이트에게 막힌 경로인지 — noParttime 항목의 경로(와 하위 경로) */
export function parttimeBlockedPath(pathname: string): boolean {
  const path = pathname.split('?')[0]
  return MENU.some(g => g.items.some(it => {
    if (!it.noParttime) return false
    const base = (it.prefix ?? it.href).split('?')[0]
    return path === base || path.startsWith(base + '/')
  }))
}

export function ownersOf(pathname: string): { area: AreaKey; group: MenuGroupKey }[] {
  const path = pathname.split('?')[0]
  const hits: { area: AreaKey; group: MenuGroupKey; len: number }[] = []
  for (const g of MENU) {
    for (const it of g.items) {
      const base = (it.prefix ?? it.href).split('?')[0]
      const match = it.exact ? path === base : (path === base || path.startsWith(base.endsWith('/') ? base : base + '/'))
      const group: MenuGroupKey = it.requires ?? g.key
      if (match) for (const area of expandArea(g.area)) hits.push({ area, group, len: base.length })
      for (const c of it.children ?? []) {
        const cb = c.href.split('?')[0]
        if (path === cb) for (const area of expandArea(g.area)) hits.push({ area, group, len: cb.length })
      }
    }
  }
  if (hits.length === 0) return []
  const max = Math.max(...hits.map(h => h.len))
  return hits.filter(h => h.len === max).map(({ area, group }) => ({ area, group }))
}

// 메뉴에 없지만 존재하는 경로의 소속 (드릴다운·상세·API 없는 화면)
export const EXTRA_PATH_OWNERS: { prefix: string; area: MenuArea; group: MenuGroupKey }[] = [
  { prefix: '/source/', area: 'finance', group: 'accounting' },
  { prefix: '/erp-aliases/pending', area: 'finance', group: 'tools' },
  { prefix: '/card-sales/customer-links', area: 'finance', group: 'accounting' },
  // 통합 전 옛 주소(리다이렉트 스텁) — 소속을 유지해 영역이 튀지 않게 한다
  { prefix: '/card-sales', area: 'finance', group: 'accounting' },
  { prefix: '/card-expenses', area: 'finance', group: 'accounting' },
  { prefix: '/vendor-opening-balances', area: 'finance', group: 'closing' },
  { prefix: '/bank-classify', area: 'finance', group: 'accounting' },
  { prefix: '/purchase-cycle', area: 'sales', group: 'collections' },
  // 결제 확인으로 통합된 옛 주소(리다이렉트 스텁, 2026-11-16)
  { prefix: '/erp-matching', area: 'sales', group: 'collections' },
  { prefix: '/reports/erp-receivables', area: 'sales', group: 'collections' },
  { prefix: '/sales-cycle', area: 'sales', group: 'collections' },   // 옛 주소 스텁 + 거래처 진행상태 상세
  { prefix: '/reports/cash-position', area: 'mgmt', group: 'mgmt' },
  { prefix: '/reports/daily-cash', area: 'mgmt', group: 'mgmt' },
  { prefix: '/customers', area: 'finance', group: 'accounting' },
  { prefix: '/erp-orders', area: 'finance', group: 'accounting' },   // ERP 주문내역 삭제(2026-11-30) — 주문내역으로 리다이렉트
  { prefix: '/vendors', area: 'finance', group: 'accounting' },
  { prefix: '/hr/leave-balance', area: 'hr', group: 'hr' },   // 옛 연차 관리 주소 — 연차 내역 › 연차 관리 탭으로 리다이렉트 (2026-11-30)
  { prefix: '/hr', area: 'all', group: 'my' },
  { prefix: '/me', area: 'all', group: 'my' },
  { prefix: '/orders', area: 'sales', group: 'orders' },
]

export function ownersOfPath(pathname: string) {
  const own = ownersOf(pathname)
  const path = pathname.split('?')[0]
  const extra = EXTRA_PATH_OWNERS
    .filter(e => path === e.prefix.replace(/\/$/, '') || path.startsWith(e.prefix))
    .sort((a, b) => b.prefix.length - a.prefix.length)
  if (own.length) {
    // 메뉴 항목과 같은 경로를 EXTRA 에도 적으면 두 그룹 중 하나로 열린다(any-of) — 예: 카드번호 매출처 연결
    // (메뉴 = 수금 · 정산 작업, EXTRA = 회계 · 재무). 메뉴 항목보다 짧은 EXTRA 접두는 무시한다.
    const menuLen = Math.max(...MENU.flatMap(g => g.items).map(it => (it.prefix ?? it.href).split('?')[0])
      .filter(b => path === b || path.startsWith(b.endsWith('/') ? b : b + '/')).map(b => b.length), 0)
    const same = extra.filter(e => e.prefix.replace(/\/$/, '').length >= menuLen)
    const out = [...own]
    for (const e of same) for (const area of expandArea(e.area)) {
      if (!out.some(o => o.area === area && o.group === e.group)) out.push({ area, group: e.group })
    }
    return out
  }
  return extra.length ? expandArea(extra[0].area).map(area => ({ area, group: extra[0].group })) : []
}

// API 경로 → 권한 그룹 (미들웨어 검사용). 접두가 긴 것이 우선. 없는 경로는 로그인만으로 허용.
// 수준은 미들웨어가 정한다: GET/HEAD = 조회, 그 외 = 수정.
// group 을 배열로 주면 그중 하나라도 권한이 있으면 통과(any-of) — 메뉴가 두 영역에 있는 화면용.
export const API_OWNERS: { prefix: string; group: MenuGroupKey | MenuGroupKey[] }[] = [
  // 전원
  { prefix: '/api/me', group: 'my' },
  { prefix: '/api/work-requests', group: 'my' },            // 업무 요청 (당사자 판정은 API 안에서)
  { prefix: '/api/attachments', group: 'my' },              // 공통 첨부 파일 (1200) — 건별 권한은 lib/attachments-server 판정
  { prefix: '/api/notifications', group: 'my' },            // 알림 센터 (본인 기준 확인할 것)
  { prefix: '/api/push', group: 'my' },
  { prefix: '/api/help', group: 'my' },                     // 도움말 점검(마스터 판정은 라우트 안에서)                     // PC 알림(Web Push) 구독 (본인 기기만, /api/push/cron 은 미들웨어가 통과시키고 비밀로 검사)
  { prefix: '/api/work-requests/overview', group: 'mgmt' }, // 전 직원 현황은 경영 현황 조회 권한
  { prefix: '/api/attendance', group: 'my' },
  // 공휴일은 전사 설정 — 조회·편집 모두 인사·총무 권한 (더 긴 접두가 우선 적용됨)
  { prefix: '/api/attendance/holidays', group: 'hr' },
  { prefix: '/api/hr/parttime', group: 'hr' },
  { prefix: '/api/hr/salary', group: 'my' },   // 214: 급여 담당은 인사 · 총무 수정 권한이 없어도 입력 — 라우트 안 salaryAccess 가 유일한 관문(마스터 · 급여 담당)   // 급여 · 퇴직연금 (212) — 라우트 안에서 마스터 계정만 통과(salaryAccess)   // 아르바이트 관리 (211) — 정산 · 지급은 라우트 안에서 급여 열람까지 본다
  { prefix: '/api/attendance/balance', group: 'hr' },   // 연차 내역 › 연차 관리 탭 (207) — 내 잔여는 /api/attendance/my-balance (my)
  // 스케줄 — 인사·총무 + 경영 현황(any-of). mgmt는 viewOnly라 GET만 통과하고 관리 탭 POST는 hr 수정 권한 필요.
  // 자금 항목(대출·세무)은 라우트에서 회계 조회 권한으로 한 번 더 거른다
  { prefix: '/api/schedule', group: ['hr', 'mgmt'] },
  // 직접 등록 일정(1500) — 전원. 공개 범위 · 수정 권한은 라우트에서(등록자 + 인사 · 총무 수정 권한, 아르바이트는 본인 관련 조회만)
  { prefix: '/api/schedule/events', group: 'my' },
  // 팀 관리
  { prefix: '/api/team', group: 'team' },
  // 고객 · 영업
  { prefix: '/api/vendor-hub', group: 'customers' },
  { prefix: '/api/contact-manager', group: 'customers' },
  { prefix: '/api/vendor-master', group: 'customers' },
  { prefix: '/api/vendor-links', group: 'customers' },
  // 주문 · 발주
  { prefix: '/api/orders-portal', group: 'orders' },
  { prefix: '/api/sample-stock', group: 'orders' },
  { prefix: '/api/stock', group: 'orders' },   // 재고 관리 — 선매입 재고 (1400)
  { prefix: '/api/erp-items', group: 'orders' },
  { prefix: '/api/reports/print', group: 'orders' },   // 보고자료 출력 (아르바이트는 라우트에서 막음)
  // 수금 · 정산 작업
  { prefix: '/api/erp-matching', group: 'collections' },
  { prefix: '/api/payment-records', group: 'collections' },   // 결제 확인(2차). 1차 기록은 /api/orders-portal/orders/[id]/pay-records (주문 · 발주)
  { prefix: '/api/sales-cycle', group: 'collections' },
  { prefix: '/api/purchase-cycle', group: 'collections' },
  { prefix: '/api/purchase-hub', group: 'customers' },   // 매입처 관리가 거래처 관리 그룹으로 이동(2026-09-29)
  { prefix: '/api/erp-prepayments', group: 'collections' },
  { prefix: '/api/erp-settlements', group: 'collections' },
  { prefix: '/api/reports/erp-receivables', group: 'collections' },
  { prefix: '/api/reports/erp-payables', group: 'collections' },
  // 회계 · 재무
  { prefix: '/api/bank-accounts', group: 'accounting' },
  { prefix: '/api/card-accounts', group: 'accounting' },
  { prefix: '/api/transactions', group: 'accounting' },
  { prefix: '/api/upload', group: 'accounting' },
  { prefix: '/api/card-sales', group: 'accounting' },
  // 카드번호 매출처 연결 — 회계 · 재무 또는 수금 · 정산 작업 (2026-11-12 사용자 결정)
  { prefix: '/api/card-sales/customer-groups', group: ['accounting', 'collections'] },
  { prefix: '/api/card-sales/assign-customer', group: ['accounting', 'collections'] },
  { prefix: '/api/card-expenses', group: 'accounting' },
  { prefix: '/api/cash-receipts', group: 'accounting' },
  { prefix: '/api/tax-invoices', group: 'accounting' },
  { prefix: '/api/source', group: 'accounting' },
  { prefix: '/api/vendors', group: 'accounting' },
  { prefix: '/api/loans', group: 'accounting' },
  { prefix: '/api/reports/receivables-aging', group: 'accounting' },
  { prefix: '/api/reports/payables-aging', group: 'accounting' },
  // 결산 · 세무 자료
  { prefix: '/api/journal', group: 'closing' },
  { prefix: '/api/ledger', group: 'closing' },
  { prefix: '/api/accounts', group: 'closing' },
  { prefix: '/api/opening-balances', group: 'closing' },
  { prefix: '/api/vendor-opening-balances', group: 'closing' },
  { prefix: '/api/vendor-ledger-entries', group: 'closing' },
  { prefix: '/api/reports/monthly-pl', group: 'closing' },
  { prefix: '/api/reports/vat-estimate', group: 'closing' },
  // 점검 · 정리 도구
  { prefix: '/api/erp-aliases', group: 'tools' },
  { prefix: '/api/keywords', group: 'tools' },
  { prefix: '/api/reports/double-count', group: 'tools' },
  { prefix: '/api/reports/vendor-reconciliation', group: 'tools' },
  { prefix: '/api/reports/erp-special', group: 'tools' },
  // 인사 · 총무
  { prefix: '/api/employees', group: 'hr' },
  // 경영 현황 (조회)
  { prefix: '/api/reports/cash-position', group: 'mgmt' },
  { prefix: '/api/reports/daily-cash', group: 'mgmt' },
  { prefix: '/api/reports/vendor-sales', group: 'mgmt' },
  { prefix: '/api/reports/vendor-profitability', group: 'mgmt' },
]

/** 경로를 소유한 그룹 목록(any-of). 비어 있으면 미등록 — 로그인만으로 허용. */
export function apiOwnersOf(pathname: string): MenuGroupKey[] {
  const hit = API_OWNERS
    .filter(o => pathname === o.prefix || pathname.startsWith(o.prefix + '/') || pathname.startsWith(o.prefix + '?'))
    .sort((a, b) => b.prefix.length - a.prefix.length)[0]
  return hit ? ([] as MenuGroupKey[]).concat(hit.group) : []
}
/** 호환용 — 첫 그룹만. 새 코드는 apiOwnersOf 를 쓸 것. */
export function apiOwnerOf(pathname: string): MenuGroupKey | null {
  return apiOwnersOf(pathname)[0] ?? null
}
