-- 907: 업무 요청 유형 '확인 해제 요청' (2026-12-16 사용자 결정 — docs/payment-track.md, 시안 docs/mockups/결제기록_취소_오인방지_시안.html)
--  · 결제 기록을 잘못 적었는데 회계가 이미 확인(매칭 완료)해 잠긴 경우, 입력자가 [잘못 입력]으로 그 기록을 확인한 사람에게 확인 해제를 요청한다.
--  · 유형(kind) record_release 추가 · 원본 연결(work_request_refs.ref_type)에 payment_record 추가 — 요청은 결제 기록을 가리키기만 한다.
--  · 받는 사람이 확인 해제하면(또는 다른 경로로 풀리면) 요청은 자동 처리 보고된다(조회 · 해제 때 계산, 저장 상태 없음).
--  원본(결제 기록 · 매칭)은 수정하지 않는다. 여러 번 실행해도 안전하다.

ALTER TABLE work_requests DROP CONSTRAINT IF EXISTS work_requests_kind_check;
ALTER TABLE work_requests ADD CONSTRAINT work_requests_kind_check CHECK (kind IN ('general', 'payment', 'record_release'));
COMMENT ON COLUMN work_requests.kind IS '요청 유형 (906 · 907): general 일반 · payment 결제 진행 · record_release 결제 기록 확인 해제 요청';

ALTER TABLE work_request_refs DROP CONSTRAINT IF EXISTS work_request_refs_ref_type_check;
ALTER TABLE work_request_refs ADD CONSTRAINT work_request_refs_ref_type_check CHECK (ref_type IN ('order', 'payment_record'));

-- 검증 (실행 후 결과 확인)
SELECT
  (SELECT pg_get_constraintdef(oid) FROM pg_constraint WHERE conname = 'work_requests_kind_check')        AS 유형_제약_record_release_포함,
  (SELECT pg_get_constraintdef(oid) FROM pg_constraint WHERE conname = 'work_request_refs_ref_type_check') AS 연결_제약_payment_record_포함,
  (SELECT count(*) FROM work_requests WHERE kind = 'record_release')                                     AS 확인해제_요청수_기대0;
