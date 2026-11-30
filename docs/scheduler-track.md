# 스케줄러 트랙 (`/hr/schedule`) — 인수인계

- 2026-11-30 개설. 그 전까지는 인사·총무 트랙(200번대) 안에서 만들어졌다 — 이전 기록은 `docs/hr-track.md`
  "직원 스케줄" · "스케줄 1단계" · "스케줄 관리 탭(202)" · "생일 + 경영 현황 노출(203)" · "스케줄 2단계 설계" 절(지우지 않음).
- **마이그레이션 번호 대역: `1500번대`** (2026-11-30 사용자 확정). 200번대는 인사·총무 트랙이 계속 쓰고, 209는 연차 입사일 기준 전환용 예약.
- 휴가 표시 규칙은 `docs/attendance-design.md`, 시안 `docs/mockups/직원스케줄_시안.html`.

## 1. 지금 있는 것 (2026-11-30 main 기준, 코드 대조 확인)

- 화면 `/hr/schedule` — **캘린더 탭**(월 캘린더 + 기간 타임라인, 종류별 칩 필터, 날짜 클릭 상세, 다가오는 2주) /
  **관리 탭**(`?tab=rules`, PageTabs 관례). 메뉴는 인사·총무 그룹과 경영 현황(mgmt) 그룹 양쪽(`lib/menu-registry.ts`).
- 파일: `app/(hr)/hr/schedule/page.tsx` · `calendar-tab.tsx` · `rules-tab.tsx`, API `app/api/schedule/route.ts`(GET ?month=YYYY-MM) ·
  `app/api/schedule/rules/route.ts`, 공용 로직 `lib/schedule.ts`(`expandRules` · `loanPayments` · `partTimePeriods` · `birthdays` · `SOURCE_HREF`),
  휴일 계산은 `lib/attendance.ts` 재사용. 도움말 `lib/help-registry.ts`의 `/hr/schedule` · `/hr/schedule?tab=rules`.
- 원칙: **스케줄 전용으로 날짜를 저장하지 않는다.** ERP 원본에서 파생하고, 원본에 자리가 없는 일정만 `schedule_rules`(202)에 조건으로 둔다.
  반복 일정은 날짜가 아니라 규칙을 저장하고 그 달 날짜로 펼친다.

| 표시 항목 | 원천 |
|---|---|
| 휴가(승인) · 휴가(대기, 흐리게) | `attendance_leaves`(200). 사유는 싣지 않는다. 근무일 칸에만 표시(`workDaysOnly`) |
| 아르바이트 근무기간 | `employees.work_start/work_end` + employment_type=parttime |
| 공휴일 | `attendance_holidays`(201) — 배경 |
| 대출 원리금 상환일(금액 포함) | `loans.payment_day`(402) |
| 직원 생일 | `employees.birth_date`(203) — 재직자, 월·일만 |
| 급여 · 세무 마감 · 회사 행사 · 외근·회의 · 기타 | `schedule_rules`(202) — category / repeat_kind(monthly·yearly·once) / repeat_day(31=말일) / holiday_shift(prev·next·none) / finance_only |

- 휴일 처리: 세무 · 자동이체는 다음 영업일(`next`), **급여는 말일이 휴일이면 앞당김(`prev`)**, 1회성 일정은 옮기지 않음(`none`).
- 권한: 화면 · API는 `hr`·`mgmt` 그룹 조회(any-of, `API_OWNERS`의 `/api/schedule`). 금액이 붙는 항목(대출 · 세무 · `finance_only` 규칙)은
  `can(me,'accounting','view')`가 없으면 **서버에서 응답에서 뺀다**. 관리 탭 등록 · 수정 · 삭제는 인사·총무 수정 권한(`isHrAdmin`),
  `finance_only` 건은 회계 조회 권한도 필요. mgmt는 조회 전용.

## 2. 후보 (진행 여부는 사용자 결정)

1. **거래처 결제 조건 → 수금 · 지급 예정일** (2026-10-14 설계 확정, 미구현 — hr-track "스케줄 2단계 설계"). `vendors`에 조건(ar_* · ap_*)을 두고 파생,
   금액은 매출처 허브 미수 · 매입처 허브(600) 미지급 잔액. `erp_orders.payment_term`과는 "거래처 조건 = 기본값, 주문이 덮어씀".
   **매출처 허브(100) · 매입처 허브(600) 트랙과 조율 필요.** 설계 문서의 파일명 `202_...`는 쓰지 말 것(1500번대로).
2. 영업 예정일 — `contact_activities.planned_date` 없음(700 트랙 소관).
3. 납품 · 출고 · 배송 예정일 — 주문(500) 데이터에서 파생 검토.
4. 법인카드 출금일 — 날짜만 확인되면 관리 탭에서 등록(코드 수정 불필요).
5. 업무일정(예정) — `erp_work_logs`는 지나간 기록뿐. 정책 결정 필요. → 아래 "일정 등록" 설계가 이 자리를 채울 수 있다.
6. 공휴일 자동 갱신 — 지금은 연 1회 버튼 수동.

## 3. (가) 정리 — 2026-11-30 구현 (마이그레이션 없음)

사용자 "가 진행하고 1500번대로 해줘".
- 주석 현행화: `lib/schedule.ts` 머리 주석(세무 = 코드 상수 → 202 규칙 표), 캘린더 탭 "1단계" 표기.
- 타임라인 날짜 숫자 `text-[0.5625rem]`(9px) → `text-xs`. **`check-ui`의 12px 미만 검사가 0.5625rem 등은 못 잡는다**
  (정규식이 0.625 · 0.65625 · 0.6875 · 0.71875rem만) — 남은 위반 1건 `components/hr/LeaveSteps.tsx` `text-[0.59375rem]`. UI 디자인 트랙에 기록.
- 공용 부품 이전: 페이지 제목 `PageHeader`, 카드 `Card`/`TableCard`, 버튼 `btnCls`, 입력 칸 `fieldBox`, 라벨 `labelCls`, 관리 표 `tbl`(머리줄 색은 globals 공통 규칙).
- **원본 화면 링크(드릴다운)**: 일정 상세에 "원본 보기" — 휴가 → 휴가 목록, 아르바이트 · 생일 → 직원 · 계정 · 권한, 대출 → 대출 관리,
  관리 규칙 → 관리 탭. `lib/schedule.ts` `SOURCE_HREF`, 서버가 `pathAccessible(me, href)`로 **들어갈 수 있는 화면만** `href`를 붙인다.
- 자동 갱신: 캘린더가 `useNotifRefresh`로 조용히 재조회(알림 결과가 바뀔 때 — 예: 휴가 승인). 자체 폴링 없음.

## 4. 일정 등록 설계 (2026-11-30 사용자 요청 — 제안 · 승인 대기)

사용자 요청:
1. 다른 기능과 연계되어 자동으로 뜨는 일정 외에 **직접 등록**하는 기능
2. 일자 · 시간 · 관련 인원 등록. 캘린더에서 일정을 누르면 **일정 상세**
3. 알림: **전일 09:00 · 전일 13:00 · 당일 09:00 · 시작 1시간 전** — 관련 인원에게
4. 그 밖에 필요한 기능은 Claude가 제안 → 사용자 승인

제안(승인 전 — 결정 항목은 아래 "미결"):
- 테이블(1500, 안): `schedule_events`(제목 · 구분 · 시작일 · 종료일 · 종일 여부 · 시작/종료 시각 · 장소 · 메모 · 공개 범위 · 작성자 · 취소일시/사유) +
  `schedule_event_attendees`(event_id · employee_id) + 알림 발송 기록 `schedule_event_notices`(event_id · employee_id · slot, UNIQUE — 중복 발송 방지).
  반복 규칙(`schedule_rules`)과는 분리: 규칙 = 날짜를 계산하는 조건, 일정 = 사람이 정한 한 번의 약속.
- 알림: 기존 PC 알림(903 Web Push, `lib/push-server.ts` `sendPush`) 재사용. 새 알림 종류 `sched_remind`(직원이 기기별로 끌 수 있음).
  발송은 새 크론 `/api/schedule/cron` — 시작 1시간 전 때문에 10분 간격(근무 시간대만). 한 사람에게 같은 시각에 일정이 여러 개면 한 통으로 묶음.
  등록 시점에 이미 지난 알림 시각은 보내지 않는다.
- 1500 미적용 배포 시: 등록 버튼 · 일정 목록은 안내만, 캘린더는 기존 항목 그대로(생일 방식 폴백).

## 미결

- [ ] 일정 등록 설계 — 사용자 승인 대기(4절 + 대화 제안 목록). 승인 후 시안(HTML) → 확인 → 구현.
- [ ] 법인카드 출금일 날짜 — 사용자 확인 중.
- [ ] 거래처 결제 조건(후보 1) — 100 · 600 트랙 조율.
