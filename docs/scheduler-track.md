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

## 4. 일정 등록 설계 (2026-11-30 사용자 요청 — 승인 · 구현 완료, 아래 5절)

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
- **알림 예약 작업 시간대(2026-11-30 사용자 확정): 08:00 ~ 18:00 (KST).** 10분 간격 — `vercel.json` crons 안
  `*/10 23,0-8 * * *`(UTC, = KST 08:00~17:50) + `0 9 * * *`(= 18:00). 하루 61회.
  - 결과: 시작 1시간 전 알림은 **09:00 ~ 19:00 시작 일정**만 나간다(그 밖은 전일 09·13시 · 당일 09:00 알림만).
    당일 09:00 알림은 09:00 이전 시작 일정이면 보내지 않는다(이미 시작). 실제 도착은 50~60분 전.
  - 한 회차가 빠지거나 실패해도 발송 기록 표 기준으로 다음 회차에 보충(Vercel 문서: 크론은 누락 · 중복이 있을 수 있고 재시도하지 않음 —
    중복은 UNIQUE 기록으로 막는다). 18:00 이후 빠진 알림은 보충하지 않는다.
  - Vercel Pro: 크론 1분 간격까지 · 프로젝트당 100개, 실행은 함수 호출로 과금(2026-11-30 문서 확인). Hobby였다면 하루 1회만 가능.
  - **배포 후 비용 · 부담 점검(사용자 요청 — 필수)**: 배포 1주 뒤 ① Vercel Usage(함수 호출 수 · 실행 시간, 크론 로그의 실패 · 지연)
    ② Supabase Usage(요청 수 · DB 부하) 를 배포 전 1주와 비교해 결과를 이 문서에 기록. 대시보드는 사용자 계정이라 사용자가 화면 캡처 또는 수치를 전달.
    예상치: Vercel 하루 61회 · 회차당 1초 미만, Supabase 회차당 조회 1~3회(하루 약 60~180회 — 직원 1명이 화면을 켜둔 60초 알림 확인 하루 약 480회보다 적음).
- 1500 미적용 배포 시: 등록 버튼 · 일정 목록은 안내만, 캘린더는 기존 항목 그대로(생일 방식 폴백).

### 사용자 결정 (2026-11-30)

- 추가 기능 **A~G 진행**: A 등록 · 변경 · 취소 즉시 알림 / B 전일 = 직전 영업일 / **C = 묶지 않는다 — 일정마다 따로(일정 3개면 알림 3개)** /
  D 겹침 경고(막지 않음) / E 삭제 대신 취소(사유 + 알림, 기록 유지) / F 알림 종류 기기별 끄기 / G 일정 목록 탭.
  H(내 대시보드 위젯) · I(매주 반복) · J(거래처 연결 · 첨부)는 2차.
- 권한(제안대로): 등록 = 전 직원, 수정 · 취소 = 등록자 + 인사 · 총무 수정 권한, 공개 범위 = 전체 공개 / 관련 인원만. 일반 직원은 내 업무 › 내 일정.
- 관리 탭의 기존 "1회" 일정 → 새 일정 표로 옮김(데이터 작업: 드라이런 → 승인 → 실행 → 검증). 관리 탭은 반복 규칙 전용.
- 시안: `docs/mockups/일정등록_시안.html` (2026-11-30) — 사용자 확인 대기. 시안 안의 질문 4개(수정 버튼 범위 · 알림 나간 일정 삭제 제한 ·
  일반 직원 겹침 확인에 타인 휴가 "휴가"로 표시 · 아르바이트 내 일정 허용).

- 시안 질문 답(2026-11-30 사용자): ① 수정 · 취소 · 삭제 버튼 = 등록자 + 인사 · 총무 수정 권한자만(관련 인원은 보기만) ②
  알림이 한 번이라도 나간 일정은 삭제 불가(취소만) ③ 일반 직원 겹침 확인에 다른 직원 휴가는 "휴가"로만(종류 · 사유 없이) —
  모두 제안대로. ④ **아르바이트는 본인 관련 일정만 조회**(관련 인원 · 등록자인 일정 + 내 휴가 + 공휴일, 규칙 일정 없음).
  등록 · 수정은 막음(Claude 해석 — 사용자 지시는 "조회"만이었으므로 더 좁은 쪽. 바꾸려면 `app/api/schedule/events/route.ts` POST 첫 검사).

## 5. 일정 등록 구현 (2026-11-30 — 1500 적용 2026-11-30, 1501 미실행 · 사용자 직접 조치)

**실행 순서(사용자, Supabase SQL 편집기)**: ① `1500_schedule_events.sql` → ② 아래 "1501 드라이런" SELECT 실행 → 결과 공유 · 승인 →
③ `1501_move_once_rules.sql` → 검증 SELECT(파일 끝) 결과 공유. 1500 전에도 화면은 깨지지 않는다(등록 버튼 숨김 · 안내, 크론은 건너뜀).

```sql
-- 1501 드라이런 — 옮길 대상 · 남길 대상 (읽기만)
SELECT finance_only, active, category, count(*) AS n,
       count(employee_id) AS with_employee, count(amount) AS with_amount,
       min(on_date) AS first_date, max(coalesce(end_date, on_date)) AS last_date
FROM schedule_rules WHERE repeat_kind = 'once'
GROUP BY 1, 2, 3 ORDER BY 1, 2, 3;
-- 표본 (옮길 행)
SELECT id, title, category, on_date, end_date, employee_id, amount, active, memo
FROM schedule_rules WHERE repeat_kind = 'once' AND finance_only = false ORDER BY on_date LIMIT 20;
```

- 표(1500): `schedule_events`(구분 meeting · visit · education · company · other, 종일 / 시작 · 종료 시각, 공개 all · attendees,
  `schedule_set_at` = 날짜 · 시각이 정해진 때 — 이보다 앞선 알림 회차는 안 보냄, 취소 = cancelled_at + 사유, `from_rule_id` = 1501 출처) ·
  `schedule_event_attendees`(added_at — 늦게 추가된 사람에게 지난 회차 안 보냄) · `schedule_event_notices`(UNIQUE event · employee · slot · slot_key — 중복 방지 · 상세 "보냄") ·
  `schedule_event_changes`(칸별 전/후).
- 1501: 회계 전용이 아닌 "1회" 규칙 → 종일 · 전체 공개 일정, 대상 직원 → 관련 인원, 금액 → 메모, 꺼진 규칙 → 취소된 일정. 원래 규칙은 끔(지우지 않음). 두 번 실행해도 중복 없음.
  회계 전용 "1회" 규칙은 관리 탭에 남고, 고칠 때만 "1회" 선택지가 보인다(새로 넣을 때는 매월 · 매년만).
- 화면: `/hr/schedule` 탭 3개(캘린더 / 일정 목록 `?tab=events` / 관리 `?tab=rules`) · **`/me/schedule` 내 일정**(내 업무 메뉴, 탭 캘린더 / 일정 목록).
  부품 `components/schedule/` — `CalendarView`(옛 calendar-tab, api 만 바꿔 두 화면 공용) · `EventFormModal` · `EventDetailModal` · `EventsList`.
  `?event=<id>` 로 들어오면 그 일정 상세를 연다(PC 알림 링크 = `/me/schedule?event=`).
- API: `/api/schedule/events`(내 업무 — GET 목록 · `?id=` 상세 · `?people=1` · `?conflict=1`, POST create · update · cancel · delete) ·
  `/api/me/schedule`(내 일정 캘린더 — 공휴일 · 내 휴가 · 공개 규칙(금액 · 대상 직원 뺌) · 공개 일정) · `/api/schedule`(기존, 직접 등록 일정 추가) ·
  `/api/schedule/cron`(예약 알림). 공용 로직 `lib/schedule-events.ts`(권한 · 회차 계산 · 겹침) · `lib/schedule-events-server.ts`(공개 범위 조회 · 발송 · 기록).
- 알림: PC 알림 종류 2개 추가(`lib/push.ts` — `sched_remind` 일정 알림 · `sched_change` 추가 · 변경 · 취소), 둘 다 저절로 내려감, **1시간 전만 sticky**.
  즉시 알림은 조작한 본인 제외. 변경 알림은 제목 · 날짜 · 시각 · 장소가 바뀔 때만(메모 · 구분 · 공개만 바뀌면 안 보냄). 관련 인원에서 빠진 사람 = "일정에서 제외".
  예약: `vercel.json` `*/10 23,0-8 * * *` + `0 9 * * *`(UTC) — 미들웨어가 `/api/schedule/cron` 을 통과시키고 라우트가 CRON_SECRET 검사(기존 `/api/push/cron` 방식).
  회차를 놓쳐도 60분 안이면 다음 실행이 보충(1시간 전은 시작 전까지), 18:09 이후 실행은 건너뜀.
- 공개 범위 판정 `canSeeEvent`: 아르바이트 = 관련 · 등록만 / all = 전원 / attendees = 관련 · 등록 · 인사 · 총무 수정 권한. 수정 `canEditEvent` = 등록자 · 인사 · 총무 수정 권한(`isHrAdmin`), 아르바이트 불가.
  겹침 확인의 휴가는 인사 · 총무 수정 권한자에게만 종류 · 상태, 그 외 "휴가". 볼 수 없는 일정과 겹치면 제목 대신 "다른 일정".
- 관련 인원 고르기 = 재직 · 로그인 계정 있는 직원(계정 없는 상담자 21명 제외 — 알림을 받을 수 없음).
- 다른 트랙 파일: `middleware.ts`(크론 통과 1줄) · `lib/push.ts`(알림 종류 2개 — 업무요청 트랙 문서에 한 줄) · `lib/menu-registry.ts`(내 일정 메뉴 · API 소유).
- 회차 계산 점검(tsx 실행): 월요일 일정 → 금요일 09 · 13시, 성탄절 다음 토요일 → 12-24, 14:00 시작 → 13:00 1시간 전, 08:30 시작 → 당일 09:00 · 1시간 전 없음,
  19:30 시작 → 1시간 전 없음(18:30 시간대 밖), 종일 → 1시간 전 없음. 실제 발송은 1500 실행 · 배포 후 확인 필요.

## 미결

- [x] **1500 실행 완료 (2026-11-30 사용자)** — 확인 SELECT: schedule_events 0 · schedule_event_attendees 0 (표 생성, 빈 상태 정상)
- [x] **1501 드라이런 (2026-11-30 사용자 실행)**: "1회" 규칙 1건뿐 — 회계 전용 아님 · 켜짐 · other ·
  "요아럽 재고감사" 2026-12-07(월) · 대상 직원 없음 · 금액 없음 · 메모 "09:00 ~ 09:30". 회계 전용 1회 규칙 0건(남길 것 없음).
  1501 결과 예상: 일정 1건(종일 · 기타 · 전체 공개 · 관련 인원 0명), 원래 규칙 끔. **관련 인원이 없으면 알림이 아무에게도 안 간다** —
  실행 후 상세 › 수정에서 시각 09:00~09:30 · 관련 인원을 넣도록 안내(시각을 넣으면 1시간 전 08:00 · 전일 12-04(금) 09:00 · 13:00, 당일 09:00 알림은 09:00 시작이라 없음).
- [x] **1501은 실행하지 않음 (2026-11-30 사용자 결정 "직접 조치할게")** — 대상 1건(요아럽 재고감사)을 사용자가 화면에서 직접 등록하고
  관리 탭 규칙을 끄거나 삭제한다. `1501_move_once_rules.sql` 파일은 남겨 두되 실행 대상 아님(나중에 실행해도 이미 꺼진 규칙도 옮기므로 실행하지 말 것).
  남은 회계 전용 "1회" 규칙 0건 → 관리 탭에서 "1회" 선택지는 사실상 쓰이지 않는다.
- [x] 2026-11-30 사용자가 "요아럽 재고감사"(12-07) 일정을 화면에서 직접 등록 — 첫 실사용 건. 알림 도착은 사용자 확인 중.
- [ ] 배포 후 확인: 일정 등록 → 관련 인원 즉시 알림, 다음 날 09:00 · 13:00 · 1시간 전 알림 도착, 상세 창 "보냄" 표시, Vercel 크론 로그 정상
- [ ] 아르바이트 등록 차단이 맞는지 사용자 확인(지시는 "조회"만)
- [ ] 알림 예약 작업 배포 후 1주 비용 · 부담 점검(Vercel · Supabase Usage 비교) — 구현 · 배포 후
- [ ] 법인카드 출금일 날짜 — 사용자 확인 중.
- [ ] 거래처 결제 조건(후보 1) — 100 · 600 트랙 조율.

## 프로젝트 일정 (2026-12-04, 프로젝트 내역 트랙 1601 — docs/project-track.md)

- `schedule_events.project_id`(1601, 프로젝트 트랙 번호) — 프로젝트 상세 › 일정 탭에서 등록한 일정. 회사 캘린더에도 그대로 보인다.
- `/api/schedule/events` POST create 가 `project_id` 를 받으면 그 프로젝트 참여자 · 마스터만 허용, 상세 GET 응답에 `project`. `CalendarView` · `EventFormModal` 에 `project` prop(선택).
- `EVENT_COLS` 는 그대로(1601 미적용 대비).
- 2026-12-04: 프로젝트 일정 탭 캘린더는 회사 일정을 함께 보여 준다(회계 관련 · 생일 제외, 다른 직원 휴가는 '휴가'로만). `ScheduleEvent.project` · `CalendarView` 칩 "이 프로젝트 일정만". 세부는 docs/project-track.md.

## 2026-12-07 내 일정 → 내 대시보드 › 일정 탭 (내 대시보드 트랙에서 작업 — docs/my-dashboard-track.md)

- `/me/schedule` 은 `/me?tab=schedule` 로 리다이렉트(?event · ?tab=events → ?view=list 보존). 일정 알림 URL `eventUrl` 도 새 주소.
- 동료 휴가: `/api/me/schedule` 에 새 종류 `peer_leave`(승인분 · 본인 제외 · 이름 + '휴가', 종류 · 일수 · 사유 · 링크 없음, 아르바이트에게는 안 실음) — 사용자 결정(b). 칩 '동료 휴가' 기본 켜짐.
- '내 일정만' 칩은 켜 둔 상태를 기억(CalendarView localStorage `daol:cal-mine-only:<api>`, 사용자 결정).
- 2026-12-07 (사용자 결정): 프로젝트 일정 탭도 다른 직원 휴가는 **승인분만**(승인 대기는 본인 것만) — 내 일정과 같은 기준. `/api/me/projects/[id]/schedule` 조회 조건.

- 2026-12-08 (프로젝트 내역 트랙): 프로젝트 일정 탭 캘린더는 회사 전체가 아니라 이 프로젝트 일정 + 관련 인원(담당 · 참여 · 만든 사람)의 휴가 · 일정만. 세부 docs/project-track.md.
- 2026-12-09 (프로젝트 내역 트랙): `CalendarView` 프로젝트 모드(`project` prop)만 — 보기 스위치 '이 프로젝트 일정만(기본) | 전체 보기', 기타 · 공휴일 · 내 일정만 칩 숨김, 휴가 칩 묶음, 종류 칩 건수 = 보기 기준. 다른 캘린더는 변화 없음.
