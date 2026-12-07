-- =====================================================
-- work_request_card_number_check.sql — 기존 업무 요청에 카드번호가 적혀 있는지 확인 (906 후속, 2026-12-07)
--
-- 906부터 업무 요청의 제목 · 내용 · 메모에는 카드번호를 적을 수 없다(화면 경고 + 서버 거부). 이 조회는 그 전에 적힌 것이 있는지 본다.
-- 판정: 공백 · 하이픈을 사이에 둔 숫자 13~19자리 (화면 규칙의 룬 검사는 SQL에서 생략 — 그래서 계좌번호 등이 함께 잡힐 수 있다. 눈으로 확인).
-- 이 파일은 조회만 한다 — 데이터를 바꾸지 않는다. 카드번호가 있으면 가릴지(마스킹) 따로 승인받는다.
-- 번호가 결과에 그대로 보이지 않도록 앞 6 · 뒤 4자리만 남기고 가려서 보여 준다.
-- =====================================================
WITH src AS (
  SELECT r.id, '요청 제목 · 내용' AS 위치, r.created_at, r.title, coalesce(r.title, '') || ' ' || coalesce(r.content, '') || ' ' || coalesce(r.link, '') || ' ' || coalesce(r.last_memo, '') || ' ' || coalesce(r.reject_reason, '') AS txt
  FROM work_requests r
  UNION ALL
  SELECT e.request_id, '이력 메모(' || e.event || ')', e.created_at, r.title, coalesce(e.memo, '')
  FROM work_request_events e JOIN work_requests r ON r.id = e.request_id
  UNION ALL
  SELECT a.request_id, '담당자 메모', coalesce(a.last_memo_at, r.created_at), r.title, coalesce(a.last_memo, '') || ' ' || coalesce(a.reject_reason, '')
  FROM work_request_assignees a JOIN work_requests r ON r.id = a.request_id
), hit AS (
  SELECT s.*, regexp_replace((regexp_match(s.txt, '\d(?:[ \-]?\d){12,18}'))[1], '\D', '', 'g') AS digits
  FROM src s WHERE s.txt ~ '\d(?:[ \-]?\d){12,18}'
)
SELECT to_char(created_at AT TIME ZONE 'Asia/Seoul', 'YYYY-MM-DD') AS 날짜, 위치, title AS 요청_제목,
       left(digits, 6) || repeat('*', greatest(length(digits) - 10, 0)) || right(digits, 4) AS 숫자_가려서, length(digits) AS 자릿수, id AS 요청_id
FROM hit
ORDER BY created_at DESC;
