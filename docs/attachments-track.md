# 공통 첨부 파일 트랙 (1200번대)

화면마다 따로 만들지 않는 **한 벌의 첨부 모듈**. 업무 요청이 1차, 회의록(1100)이 다음 사용처.

## 사용자 결정 (2026-11-11)

- 사용자들이 업무 요청 등에 사진 · 파일 첨부를 원함(지금은 카톡 · 로컬 폴더로 공유). 서버 · DB 부담 질문 → 아래 방식이면 부담 없음으로 답변.
- **1차 범위: 업무 요청만**(결정 카드). 발주서 첨부(510, 서버 경유)는 지금 방식 그대로 둔다 — 4.5MB 초과 실패 가능성은 알려둠, 이전은 미결.
- 10월 16일 결정(첨부 없이 '관련 링크 · 서버 경로' 칸)은 유지하고 첨부를 더한다. 10MB 넘는 파일은 회사 서버 + 링크 칸.
- 파일 정리: 자동 삭제 없음. 마스터 화면에서 오래된 · 큰 파일을 골라 묶어 내려받고 정리하는 기능은 **2차(미구현)**. 정리해도 기록 행은 남긴다.
- DB 정기 백업은 별도 작업(스레드 'DB 정기 백업 구축')으로 분리. 백업에 버킷 `attachments` 파일 복사를 포함하기로 함.

## 2026-12-10 파일 1개 상한 500MB (사용자 요청)

- 요청: 일러스트(.ai) · 포토샵(.psd) 이미지 시안 파일을 종종 올려야 한다. Supabase는 Pro 플랜(2026-12-10 사용자 확인).
- 상한: 파일 1개 **500MB**(`lib/attachments.ts` `ATTACH_MAX_BYTES`) — 버킷은 `1201_attachments_500mb.sql`. **거래명세서 첨부(`trade_statement`)만 10MB 유지**(메일 첨부 합계 10MB 한도, `ATTACH_MAX_BYTES_BY_OWNER`).
- **Supabase 대시보드 › Storage › Settings 의 전체 업로드 한도(Upload file size limit)를 500MB 이상으로 먼저 올려야 한다** — 버킷 한도는 전체 한도를 넘지 못한다(SQL로는 못 바꾸는 프로젝트 설정). Pro 는 최대 500GB까지 설정 가능.
- 받는 형식 추가: ai · psd · psb · eps · svg · tif · tiff · indd · 7z(미리보기 없이 파일로). 버킷 형식 제한(allowed_mime_types)은 두지 않는다 — 판정은 확장자.
- 업로드 방식: `lib/attachments-upload.ts` — 6MB 이하는 한 번에(서명 URL PUT, XHR 진행률), 6MB 초과는 이어 올리기(TUS `/storage/v1/upload/resumable/sign` + `x-signature` = sign 토큰, 6MB 조각, `<ref>.storage.supabase.co` 전용 주소).
  TUS 가 첫 조각 전에 실패하면 한 번에 올리기로 한 번 더 시도. 새로 고침 뒤 이어 올리기는 하지 않는다(sign 이 매번 새 경로). 부품에 진행률 막대 · 취소 · 창 닫기 경고.
  서명 토큰 유효 2시간 — 500MB 를 2시간 안에 못 올리는 회선이면 실패한다.
- 용량 표시 기준: 무료 1GB → Pro 기본 포함 100GB(`STORAGE_PLAN_BYTES`, 넘으면 추가 요금).
- DB 백업(PR #3, 미병합)이 병합되면 버킷 파일 복사 크기가 커질 수 있다 — 그때 큰 파일 제외 여부를 정할 것.

## 구조

- 마이그레이션 `1200_attachments.sql`: 테이블 `attachments` + 비공개 버킷 `attachments`(file_size_limit 10MB → 1201 에서 500MB) + RPC `storage_usage_by_bucket()`(service_role 전용).
- 업로드: 브라우저 → `POST /api/attachments {action:'sign'}`(권한 · 형식 · 크기 · 개수 검사, 서명 업로드 URL) → `uploadToSignedUrl`로 Storage 직접 → `{action:'confirm'}`(Storage `info`로 실제 크기 확인 후 기록).
  **Vercel 서버는 파일을 만지지 않는다** — 본문 4.5MB 한도 무관.
- 내려받기: `GET /api/attachments?download=<id>` → 5분 서명 URL(`&inline=1`이면 새 탭 보기). 목록의 사진은 10분 미리보기 서명 URL.
- 삭제: Storage 파일 제거 + 행에 `deleted_at · deleted_by`(행은 남김). 저장 전 임시 파일만 행까지 삭제.
- 임시 업로드: 작성 화면이 `draft_key`(uuid)를 만들어 owner_id 없이 올림(본인만 보임) → 저장 API가 `linkDraftAttachments()`로 연결.
  하루 지난 미연결 임시 파일은 아침 크론 `/api/push/cron`이 `purgeStaleDrafts()`로 정리.
- 권한: `lib/attachments-server.ts` `ATTACHMENT_OWNERS[owner_type] = { canView, canAdd, canDelete }`(비동기, owner_id로 원본 조회).
  마스터를 공통 층에서 일괄 통과시키지 않는다(비공개 업무 요청 규칙).
- 화면 부품: `components/attachments/AttachmentBox.tsx` — 선택 · 끌어놓기 · Ctrl+V 붙여넣기(`pasteAnywhere`), 사진 썸네일, 파일 목록.
- 사진 자동 축소: `lib/attachments.ts` `shrinkImage` — jpg · png · webp · bmp를 긴 변 1600px JPEG(품질 0.85)로. gif · heic는 그대로.
- 받는 형식: 사진 · PDF · 엑셀 · CSV · 워드 · 파워포인트 · 한글(hwp · hwpx) · txt · zip + (2026-12-10) ai · psd · psb · eps · svg · tif · tiff · indd · 7z (확장자 판정). 한 건 10개.
- 용량 표시: 직원 · 계정 · 권한 화면(마스터만) `StorageUsageCard` — Storage 전체 버킷별 + 공통 첨부 화면별, 1GB 대비 %, 80% 경고.

## 업무 요청 규칙 (owner_type `work_request`)

- 보기: 상세를 볼 수 있는 사람(공개 = 전원, 비공개 = 요청자 · 담당자 · 승인권자).
- 붙이기: **열린** 요청의 요청자 · 살아 있는 담당자. 닫힌 요청은 붙이기 불가.
- 지우기: 올린 사람 · 마스터 계정.

## 새 화면에 붙이는 법

1. `lib/attachments.ts` `ATTACH_OWNER_LABEL`에 이름, `lib/attachments-server.ts` `ATTACHMENT_OWNERS`에 판정 3개.
2. 저장된 건: `<AttachmentBox ownerType="x" ownerId={id} />`. 작성 화면: `draftKey` 넘기고 저장 API에서 `linkDraftAttachments`.
3. 회의록(1100) 예정: `meeting` · `meeting_comment` — 비공개 회의는 참석자 · 마스터만, 마감 회의 추가 차단, 삭제는 올린 사람 · 주최자 · 마스터(회의록 스레드와 합의).

## 상태

- 2026-11-11 구현 · 배포. **1200 적용 2026-11-11**(검증: 테이블 1 · 버킷 1 · 파일 한도 10485760 · 사용량 버킷 수 2). 사용자 시험 완료 2026-11-11(업로드 · 내려받기 · 삭제 이상 없음).
- 2026-12-10 파일 1개 500MB · 이어 올리기 · 진행률 구현(PR #17 병합). **1201 적용 2026-12-10**(검증: 버킷 attachments · 비공개 · 파일 한도 524288000 · 형식 제한 NULL). 대시보드 전체 업로드 한도(Global file size limit) 500MB 저장 확인 2026-12-11. **사용자 시험 완료 2026-12-11** — 프로젝트 파일 탭에 일러스트(.ai) 34.2MB · PDF 34.2MB 업로드 이상 없음(이어 올리기 경로).
- 미결: 발주서 첨부 이전(4.5MB 문제), 파일 정리(묶어 받기) 화면, 상담일지 등 다른 화면.
