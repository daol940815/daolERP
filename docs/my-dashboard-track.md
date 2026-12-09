# 내 대시보드 트랙 (직원 개인화면, 300번대)

작성 2026-11-19. 이 세션은 **내 대시보드 `/me`** 화면의 관리 · 개선을 맡는다.
대화는 기억 장소가 아니다 — 결정 · 미결 · DB 변경은 이 문서에 바로 기록하고 main에 반영한다.

## 범위

- 맡는 것: 내 대시보드 화면 `app/(orders)/me/page.tsx`, 집계 API `app/api/me/summary/route.ts`,
  집계 RPC `supabase/migrations/300_my_dashboard.sql`(`my_dashboard_summary`), 도움말 `lib/help-registry.ts`의 `/me` 항목.
- 맡지 않는 것(다른 트랙 소유 — 대시보드는 **가져다 보여주기만** 한다):
  - 확인할 것 패널 · 알림 계산: 업무요청 트랙(`/api/notifications`, `components/layout/NotificationCenter.tsx`의 `TodoPanel`, docs/work-request-track.md)
  - 받은 · 보낸 요청 숫자: 업무요청 트랙(`/api/work-requests?summary=1`)
  - 근태 · 휴가: 인사·총무 트랙(docs/hr-track.md)
  - 업무일지 `/me/worklog` · 영업일지 `/me/journal`: 상담·영업·업무일지 트랙(docs/consultation-journal-track.md)
  - 내 정보 `/me/profile`: 기존 규칙(CLAUDE.md 직원 마스터 절 — 권한 정보 비노출)
  - 주문 · 미수 숫자의 정의: 주문시스템 트랙 · 결제처리 트랙(미수는 2차 확정에서만 줄어든다)
- 다른 트랙 소유 데이터의 정의가 바뀌어야 하면 이 트랙에서 고치지 말고 해당 트랙 문서에 요청을 남긴다.

## 확정된 방향 (이전 결정 — 다시 논의하지 않음)

- B안 직원 워크스페이스: 일반 직원의 홈 = 내 대시보드. 모드 선택(/portal)은 admin 전용(CLAUDE.md 직원 개인화면 절).
- 메뉴는 `lib/menu-registry.ts` 단일 원천 — `내 업무 › 내 대시보드` (`href: '/me', exact: true`). 영역 `all` 그룹이라 전 영역 사이드바 맨 위.
- 영업일지 카드 · 목록은 기록이 있는 직원에게만 보인다(2026-09-29 사용자 결정 — 영업팀만 씀).
- 모든 숫자는 원본 화면으로 드릴다운(카드 = 링크).
- 자동 갱신은 `useNotifRefresh` 구독만(자체 폴링 금지).

## 현재 화면 구성 (2026-11-19 코드 기준)

| 구역 | 데이터 원천 | 누르면 |
|---|---|---|
| 확인할 것 패널 | `/api/notifications` | 각 알림 대상 |
| 받은 요청 / 보낸 요청 카드 | `/api/work-requests?summary=1` | `/me/requests`, `?tab=outbox` |
| 이번 달 내 작성 주문 | `lib/my-dashboard.ts` (입력자 = 나) | `/orders?mine=handled&from=당월 1일&to=오늘` |
| 내 작성 주문 미수 | 같음 (기간 무관, 표준 미수) | `/orders?mine=handled&from=&to=&collect=outstanding` |
| 이번 달 내 담당 지점 주문 (담당 지점이 있을 때만) | 같음 (매출처의 현재 지점 담당 = 나) | 결제 확인 `/payments`(기본 필터 = 내 담당). 수금 · 회계 권한 없으면 링크 없음 |
| 담당 거래처 | RPC (`vendor_staff.employee_id`, 현재 배정) | 거래처 권한 있으면 `/sales-hub?mine=1`, 없으면 `/me/profile?tab=work` |
| 이번 달 업무일지 | `/api/me/worklog` | `/me/worklog` |
| 이번 달 영업일지 | RPC (`contact_activities.employee_id`) | `/me/journal` |
| 올해 남은 연차 (부여 원장이 있는 직원만) | `loadBalanceData` + `computeBalance` (207, 연차 관리와 같은 계산) | `/hr/attendance` |
| 오늘 근태 · 휴가 | `attendance_records` · `attendance_leaves` | `/hr/attendance` |
| 최근 내 작성 주문 / 최근 업무일지 / 최근 영업일지 | summary API | 각 전체 화면 |

## 알고 있는 문제 · 미결 (사용자 확인 필요)

1. (해결 2026-11-19) 300 마이그레이션 — 사용자 실행 완료 확인.
2. (해결 2026-11-19) 내 주문 판정 — 아래 결정 기록 참고.
4. (구현 2026-12-07 — 아래 결정 기록) **내 업무 메뉴 정리 · 대시보드 탭** — 사용자 제안: 내 일정 · 내 정보 · 근태를 대시보드 탭으로. 세션 피드백(사용자 답 대기):
   대시보드 [요약 | 일정 | 근태 | 내 연차], 내 정보는 사이드바 하단 이름 클릭(탭 안의 탭 5개 회피, '내 업무 요약' 탭은 대시보드와 중복),
   도움말 메뉴 삭제(도움말 패널에 전체 목록 링크 있음), 영업일지 + 업무일지 → '일지' [업무일지 | 영업일지], 업무 요청 · 프로젝트 내역은 유지.
   옛 주소는 리다이렉트 스텁. 시안(HTML) → 확인 → 구현.
5. (구현 2026-12-07 — 아래 결정 기록) **연차 내역 공개 범위** — 사용자 제안: 연차 내역은 권한자만, 일반 직원은 대시보드 '내 연차' 탭에서 신청 · 본인 내역만(형평성 — 보상 연차 의문 방지).
   현재 상태(코드 확인): 일반 직원도 휴가 목록에서 전 직원의 이름 · 기간 · 종류 · 일수 · 상태를 본다. 사유 · 잔여 · 부여(보상) 내역은 이미 숨김 — 그러나 사용 일수 합으로 추정 가능.
   세션 피드백: 권한자 = 인사 · 총무 조회 권한 + 휴가 결재 단계 지정자(`leave_approve_level`) + 마스터(결재자를 빼면 결재가 막힘).
   API `GET /api/attendance/leaves?scope=all` 을 서버에서 같은 기준으로 막아야 함(지금은 아르바이트만 막음). 메뉴는 항목 권한 조건 추가.
   미결: 동료가 언제 쉬는지(업무 공백 파악)를 일반 직원에게 아예 숨길지, 내 일정 캘린더에 '이름 + 휴가'만(종류 · 일수 없이) 보일지.
3. 역할별 대시보드 구성(영업팀 / 영업지원팀 / 경영지원팀)을 다르게 할지 — 미정. 지금은 전원 같은 구성.

## 작업 규칙

- 마이그레이션 번호: **300번대** (300 사용 중, 다음은 301). 실행은 사용자가 SQL 편집기에서.
- 새 구역은 기존 카드 패턴(둥근 카드, slate, 얇은 표)과 `check-ui` 규칙(rem 글자 크기, 색 코드 금지).
- 화면을 고치면 도움말 `/me` 항목 `updated` + `changes` 한 줄 → `npm run build` → 브랜치 커밋 · push → 원격 main pull → `--no-ff` 병합 → push.
- `app/(orders)/` 는 주문시스템 트랙과 공유 — 병합 전 반드시 원격 main을 먼저 받는다.
- 새 화면(구역 신설 포함)은 시안(HTML) → 사용자 확인 → 구현.

## 결정 기록

- 2026-11-19: 내 대시보드 관리 세션 개설(사용자 요청). 이 문서를 인수인계 문서로 둔다.
- 2026-11-19: 300 마이그레이션 적용 완료(사용자 회신).
- 2026-11-19 (사용자 결정): '이번 달 내 주문' → **'이번 달 내 작성 주문'**. 기준 = 입력자(`created_by_employee_id`, 비어 있는 옛 주문만
  `staff_name` 이름 대조) — 주문내역 '내 주문처리 건'과 같은 판정. '내 미수 잔액' → '내 작성 주문 미수', '최근 내 주문' → '최근 내 작성 주문'.
- 2026-11-19 (사용자 제안 채택): **'이번 달 내 담당 지점 주문'** 카드 신설. 기준 = 주문의 매출처(별칭 거래처 우선, 없으면 `vendor_id`)의
  현재 지점 담당(`vendor_staff`, `ended_at IS NULL`)이 나 — 결제 확인 '지점 담당' 필터와 같은 기준. 담당 지점이 0곳이면 카드 숨김.
  주의: 이것은 **상담자(고객별 다올 담당, `counselor_employee_id`)와 다른 기준**이다(payment-overview 주석의 기존 사용자 결정 —
  지점 담당 ≠ 주문의 상담자). 상담자 기준 카드(주문내역 '내 상담자 건')는 두지 않았다 — 필요하면 사용자 확인 후 추가.
- 구현: 주문 집계를 300 RPC에서 `lib/my-dashboard.ts`(`loadMyOrderStats`)로 옮김. 취소 주문 제외, 미수는 표준 미수
  (`v_erp_order_receivable`, 매칭 반영 — 전에는 RPC가 원본 `outstanding_amount`를 그대로 합산하고 취소 주문도 포함했다). DB 변경 없음.
  300 RPC는 담당 거래처 수 · 영업일지 수 · 이번 달 상담 주문 수에만 쓴다.
- 2026-11-19 (사용자 요청): **올해 남은 연차** 카드 추가. 계산은 인사·총무 트랙 원천(`lib/leave-balance.ts` · `.server.ts`)을 그대로 호출 —
  대시보드에서 규칙을 따로 만들지 않는다. 그해 유효 부여가 없는 직원(연차 대상 아님)은 숨김. 초과 사용이면 '초과 N일'. DB 변경 없음.
- 2026-11-19 (사용자 요청): **승인 대기 휴가** 표시. 오늘 근태 칸에 결재 중(`status = requested`) 신청 전부(최대 50) + 근무일 수,
  남은 연차 카드 아래 줄에 '승인 대기 N일 (승인되면 남는 M일 / 초과 M일)'. N = 차감 종류(연차 · 반차 · 병가)의 올해 안 근무일 —
  남은 일수 자체는 연차 관리와 같게 승인분만 뺀다(두 숫자를 섞지 않음). '최근 휴가 신청'은 승인 대기를 빼고 보여 준다(중복 방지).
- 2026-12-03 (사용자 결정): '담당 거래처' 카드를 **담당 지점** · **담당 고객** 두 장으로 분리. 누르면 매출처 관리 (지점) · (고객)을 담당직원 = 나로 걸어서 연다
  (지점은 전체 기간, 주소 상수 `lib/my-customers.ts`). 사이드바 '내 고객' 메뉴 폐지. 숫자는 `/api/me/summary` `myCustomers`(300 RPC의 vendor_cnt 는 폴백). 기록: docs/customer-management-track.md 같은 날짜 절.
- 2026-12-07 (사용자 결정): 연차 내역 공개 범위 · 메뉴 정리 — (1) 권한자에 휴가 결재자 포함 동의(인사 · 총무 조회 + 결재 단계 지정 + 마스터)
  (2) 동료 휴가는 (b) 내 일정 캘린더에 '이름 + 휴가'만(종류 · 일수 · 사유 없이, 승인분만) (3) 메뉴 정리안 함께 진행.
  시안: docs/mockups/내업무_메뉴정리_대시보드탭_시안.html — 대시보드 [요약 | 일정 | 근태 | 내 연차], 일지 [업무일지 | 영업일지], 내 정보 = 사이드바 하단 이름,
  도움말 메뉴 삭제, 옛 주소 리다이렉트. 사용자 확인 대기(시안 확인 질문 3개: 내 일정만 기억 · 동료 휴가 칩 기본값 · 내 업무 요약 탭 삭제).
- 2026-12-07 검토: 캘린더 '내 일정만' 버튼은 이미 있음(`components/schedule/CalendarView.tsx` mineOnly — 내가 등록 · 관련 인원 일정 + 내 휴가 + 공휴일). 매번 꺼진 채 열림.
- 2026-12-07 (사용자 답): '내 일정만' 기억 = 예 · '동료 휴가' 칩 기본 = 켜짐 · 내 정보 '내 업무 요약' 탭 = 유지.
- 2026-12-07 **구현**(DB 변경 없음):
  - 메뉴(`lib/menu-registry.ts`): 내 업무 = 내 대시보드 · 업무 요청 · 프로젝트 내역 · 일지 · 연차 내역(`leaveViewer: true` — 권한자만, `lib/area-shell.ts` groupsFor 가 거름).
  - `/me` = 서버 page.tsx 탭 [요약 | 일정 | 근태 | 내 연차]. 요약 = `dashboard-summary.tsx`(옛 page.tsx), 일정 = CalendarView · EventsList(캘린더 | 목록 `?view=list`, `?event=`),
    근태 = `app/(hr)/hr/attendance/attendance-client.tsx`, 내 연차 = `my-leave-tab.tsx`(휴가 신청 창 + 휴가 목록 부품 `list-tab.tsx` selfOnly + 내 부여 내역 — `/api/attendance/my-balance` grants 추가). 아르바이트는 내 연차 탭 없음.
  - `/me/logs` = 탭 [업무일지 | 영업일지](`logs/worklog-tab.tsx` · `logs/journal-tab.tsx` — 옛 page 파일을 옮김). 영업일지 탭은 영업팀 또는 영업일지 기록이 있는 직원(주소로는 언제든).
  - 리다이렉트: `/me/schedule`(→ `/me?tab=schedule`, ?event · ?tab=events→view=list 보존) · `/hr/attendance`(→ `?tab=attendance`, ?tab=leave → 내 연차) · `/me/worklog`(쿼리 보존) · `/me/journal` · `/hr` · `/orders/attendance`.
    `/hr/leaves` 는 권한 없는 직원을 `/me?tab=leave` 로. 일정 알림 URL(`eventUrl`) · 휴가 결과 알림 · 내 일정 내 휴가 링크 · 팀 업무 현황 · 내 정보 링크를 새 주소로.
  - 권한: `lib/leave-visibility.ts` `isLeaveViewer` = 마스터 · 인사 · 총무 조회(또는 isHrAdmin) · `leave_approve_level` 지정(`CurrentUser.leaveApproveLevel` 추가), 아르바이트 제외.
    `GET /api/attendance/leaves?scope=all` 이 같은 기준으로 403. 화면 · 메뉴 · API 모두 이 함수 하나.
  - 동료 휴가: `/api/me/schedule` 에 `peer_leave`(승인분 · 본인 제외 · 이름 + '휴가', 링크 · 비고 없음, 아르바이트 제외). 캘린더 칩 '동료 휴가'(기본 켜짐).
  - '내 일정만' 기억: CalendarView localStorage `daol:cal-mine-only:<api>`(내 일정 · 스케줄 · 프로젝트 따로).
  - 내 정보: 사이드바 **위쪽** 기존 이름 줄을 링크로 바꿈(시안은 아래쪽이었으나 이름이 이미 위에 있어 그 자리를 씀 — 사용자에게 보고).
  - 도움말: `/me` 항목 갱신, `/hr/attendance` · `/me/schedule` 항목을 `/me?tab=attendance` · `/me?tab=schedule` 로, `/me?tab=leave` 항목 신설, `/hr/leaves` 대상 문구, HELP_PENDING `/me/logs`.
  - 확인 못 한 것: 실제 화면(로컬에 Supabase 키 없음) — 배포 후 사용자 확인 필요. 프로젝트 일정 탭도 다른 직원 휴가는 승인분만으로 맞춤(2026-12-07 사용자 결정, 승인 대기는 본인 것만).
- 2026-12-09 (사용자 질문 "내 정보 목록은 어디로?" → 결정): 사이드바 위 이름 줄이 옅은 글자라 눈에 안 띔 → **테두리 버튼**(이름 · 팀 두 줄 + 오른쪽 '내 정보 ›', 동그라미 없음 — 사용자 지시), 자리는 그대로.
  시안: docs/mockups/내정보버튼_요약일정_시안.html. 구현 `components/layout/AreaSidebar.tsx`.
- 2026-12-09 (사용자 요청 · 결정): 요약 탭에 일정 — **B안 주간 칸, 월~금만**(A안 7일 목록 아님). `app/(orders)/me/week-schedule-card.tsx`, KPI 카드 바로 아래 전체 폭.
  원천 `/api/me/schedule`(일정 탭과 같음 — 두 달에 걸친 주는 두 달 조회), 토 · 일에는 다음 주 월~금, 하루 4건 넘으면 '외 N건', 줄 클릭 = `/me?tab=schedule&event=`.
  '내 일정만'은 일정 탭 저장값(localStorage `daol:cal-mine-only:/api/me/schedule`)을 따름 — 시안 질문 3에 답이 없어 권장안으로 진행(사용자에게 보고).
  색 표는 `lib/schedule.ts` `SCHEDULE_COLOR` 로 옮겨 캘린더와 공유(그래서 `tailwind.config.ts` content 에 `./lib/**` 추가).
- 2026-12-09 (사용자 제안 → 반영): 요약 이번 주 일정은 **계정과 관련된 일정만** — `mine`(내가 등록 · 관련 인원 · 내 휴가 · 나를 대상으로 한 규칙 일정) + `forAll`(대상 직원 없는 회사 공통 규칙 일정, 전체 공개 · 관련 인원 없는 회사 행사).
  동료 휴가 · 생일 · 아르바이트 기간 · 다른 직원 대상 규칙 · 남의 전체 공개 일정은 제외(일정 탭에서). 공휴일은 날짜 줄에 이름. 일정 탭 '내 일정만' 설정은 더 이상 따르지 않음(요약은 항상 이 기준).
  `ScheduleEvent.forAll` 추가(`lib/schedule.ts`), `/api/me/schedule` 규칙 일정 태깅(나 대상 → mine — 캘린더 '내 일정만'에도 이제 보임), `eventsAsSchedule` 회사 행사 forAll.
  회사 공통 일정(급여일 · 정기 회의 등)을 넣은 것은 세션 판단 — 빼려면 카드 필터에서 `e.forAll` 만 지우면 됨(사용자에게 보고).
