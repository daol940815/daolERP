-- 1201: 공통 첨부 파일 1개 상한 10MB → 500MB — 2026-12-10 사용자 요청 (docs/attachments-track.md)
--  · 이유: 일러스트(.ai) · 포토샵(.psd) 이미지 시안 파일을 종종 올려야 한다. Supabase Pro 플랜 사용 중.
--  · 앱 쪽 상한(lib/attachments.ts ATTACH_MAX_BYTES)도 500MB 로 같이 올렸다. 거래명세서 첨부만 메일 한도 때문에 10MB 그대로(앱에서 판정).
--  · 형식 제한(allowed_mime_types)은 두지 않는다 — 형식은 앱이 확장자로 판정한다(ai · psd 는 브라우저가 형식을 제각각 보낸다).
--
--  [먼저 할 일 — SQL 로는 바뀌지 않음]
--  Supabase 대시보드 › Storage › Settings(또는 Project Settings › Storage)의
--  'Upload file size limit'(전체 파일 크기 한도)을 500 MB 이상으로 저장한다. 버킷 한도는 전체 한도를 넘지 못한다.
--
--  실행: Supabase SQL 편집기에서 전체 실행. 여러 번 실행해도 안전하다. 되돌리기: 아래 500MB 숫자를 10485760 으로 바꿔 다시 실행.

UPDATE storage.buckets
SET file_size_limit = 524288000          -- 500 * 1024 * 1024
WHERE id = 'attachments';

-- ── 검증 ──────────────────────────────────────────────
SELECT
  id                                   AS 버킷,
  public                               AS 공개_기대false,
  file_size_limit                      AS 파일한도_기대524288000,
  allowed_mime_types                   AS 형식제한_기대NULL
FROM storage.buckets
WHERE id = 'attachments';
