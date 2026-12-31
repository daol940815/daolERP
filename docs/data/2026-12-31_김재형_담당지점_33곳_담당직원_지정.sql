-- 김재형 대표 담당 지점 33곳 — 담당직원(지점 담당 · 주담당) 일괄 지정
-- 2026-12-31 사용자 제공 파일 '매출처관리_지점_2026-12-31_김재형.xlsx'(매출처 관리 › 담당직원: 없음 엑셀) 첫 시트에서 담당직원 칸이 적힌 33줄 — '김재형' 32줄 + 다르게 적힌 1줄(보류: 조회에는 나오고 적용에서는 빠진다).
-- 파일에는 매출처 id가 없어 이름으로 찾는다. 이름이 정확히 같은 매출처가 한 곳이고, 활성이며, 지금 담당직원이 한 명도 없는 곳만 지정한다.
-- (이름이 바뀌었거나 · 같은 이름이 둘이거나 · 그사이 담당직원이 생긴 곳은 건드리지 않고 [1]에 사유로 나온다)
-- [1] 조회 → 확인 → [2] 적용 → [1] 다시 실행('지정 가능' 0줄 기대). 두 덩어리를 따로 실행.

-- ── [1] 조회 (데이터 변경 없음) ───────────────────────
WITH want(name, biz, hold) AS (VALUES
    ('(재) 서강동문장학회', '105-82-04118', NULL),
    ('(주)이브릿지', '121-81-64144', NULL),
    ('(주)케이디알기업서비스', '202-81-54547', NULL),
    ('개인 심통회', '', NULL),
    ('개인 풀향기', '', NULL),
    ('개인 한록회30기', '', NULL),
    ('글로벌 금융판매 개인', '', NULL),
    ('삼성화재 GA2사업부', '', NULL),
    ('삼성화재해상보험(주)', '202-81-45617', NULL),
    ('삼성회재 GA2사업단', '', NULL),
    ('삼화회계법인 경영지원', '', NULL),
    ('삼화회계법인 총무실', '', NULL),
    ('서강ROTC 골프모임', '', NULL),
    ('서울보증기금 광진지점', '', NULL),
    ('연합자산관리(주)유암코', '104-86-23371', NULL),
    ('유앤아이대부 개인', '', NULL),
    ('유퍼스트 유퍼스트', '', NULL),
    ('인천공항공사', '', NULL),
    ('주식회사 하나금융지주', '107-86-71509', '김재형?'),
    ('청와옥 광명밤일마을점', '167-07-02765', NULL),
    ('청와옥 군자역직영점', '466-16-01461', NULL),
    ('청와옥 본사직영학동점', '524-23-02013', NULL),
    ('청와옥 본점', '593-85-02021', NULL),
    ('청와옥 석촌호수직영점', '206-86-94906', NULL),
    ('청와옥 양재직영점', '295-22-01934', NULL),
    ('청와옥 을지로3가직영점', '175-85-02589', NULL),
    ('하나은행 기관영업부', '274-85-00118', NULL),
    ('하나은행 본점', '202-81-14695', NULL),
    ('하나은행 영업지원부', '', NULL),
    ('하나은행 직원행복부', '', NULL),
    ('하니은행 경인영업본부', '', NULL),
    ('IBK기업은행 본점', '202-81-00978', NULL),
    ('KB국민은행 본점', '201-81-68693', NULL)
), emp AS (
  SELECT id, name FROM employees WHERE name = '김재형' AND is_active IS NOT FALSE
), hit AS (
  SELECT w.name, w.biz, w.hold, v.id AS vendor_id, v.is_active, v.biz_number,
         COUNT(v.id) OVER (PARTITION BY w.name) AS same_name
    FROM want w
    LEFT JOIN vendors v ON v.name = w.name AND v.type IN ('customer', 'both') AND COALESCE(v.status, 'active') <> 'merged'
), judged AS (
  SELECT h.*,
         (SELECT string_agg(e.name, ' · ') FROM vendor_staff s JOIN employees e ON e.id = s.employee_id WHERE s.vendor_id = h.vendor_id AND s.ended_at IS NULL) AS now_staff,
         CASE WHEN (SELECT COUNT(*) FROM emp) <> 1 THEN '직원 김재형 계정이 ' || (SELECT COUNT(*) FROM emp) || '개 — 확인 필요'
              WHEN h.vendor_id IS NULL THEN '매출처 없음(이름이 바뀌었거나 합쳐짐)'
              WHEN h.same_name > 1 THEN '같은 이름 매출처가 ' || h.same_name || '곳'
              WHEN h.is_active IS FALSE THEN '비활성 매출처'
              WHEN EXISTS (SELECT 1 FROM vendor_staff s WHERE s.vendor_id = h.vendor_id AND s.ended_at IS NULL) THEN '이미 담당직원 있음'
              WHEN h.hold IS NOT NULL THEN '보류 — 파일에 ''' || h.hold || '''로 적힘(확인 필요)'
              ELSE '지정 가능' END AS verdict
    FROM hit h
)
SELECT j.name AS 파일의_매출처명, j.verdict AS 판정, j.now_staff AS 지금_담당직원,
       CASE WHEN j.vendor_id IS NOT NULL AND COALESCE(j.biz, '') <> COALESCE(j.biz_number, '') THEN '파일 ' || COALESCE(NULLIF(j.biz, ''), '-') || ' / 지금 ' || COALESCE(j.biz_number, '-') END AS 사업자번호_다름,
       (SELECT COUNT(*) FROM contact_assignments ca WHERE ca.vendor_id = j.vendor_id AND ca.ended_at IS NULL) AS 거래처_담당자_수,
       (SELECT COUNT(*) FROM erp_orders o WHERE o.vendor_id = j.vendor_id AND o.canceled_at IS NULL) AS 주문수
  FROM judged j
 ORDER BY (j.verdict = '지정 가능'), j.verdict, j.name;

-- ── [2] 적용 ─────────────────────────────────────────
-- WITH want(name, biz, hold) AS (VALUES
--     ('(재) 서강동문장학회', '105-82-04118', NULL),
--     ('(주)이브릿지', '121-81-64144', NULL),
--     ('(주)케이디알기업서비스', '202-81-54547', NULL),
--     ('개인 심통회', '', NULL),
--     ('개인 풀향기', '', NULL),
--     ('개인 한록회30기', '', NULL),
--     ('글로벌 금융판매 개인', '', NULL),
--     ('삼성화재 GA2사업부', '', NULL),
--     ('삼성화재해상보험(주)', '202-81-45617', NULL),
--     ('삼성회재 GA2사업단', '', NULL),
--     ('삼화회계법인 경영지원', '', NULL),
--     ('삼화회계법인 총무실', '', NULL),
--     ('서강ROTC 골프모임', '', NULL),
--     ('서울보증기금 광진지점', '', NULL),
--     ('연합자산관리(주)유암코', '104-86-23371', NULL),
--     ('유앤아이대부 개인', '', NULL),
--     ('유퍼스트 유퍼스트', '', NULL),
--     ('인천공항공사', '', NULL),
--     ('주식회사 하나금융지주', '107-86-71509', '김재형?'),
--     ('청와옥 광명밤일마을점', '167-07-02765', NULL),
--     ('청와옥 군자역직영점', '466-16-01461', NULL),
--     ('청와옥 본사직영학동점', '524-23-02013', NULL),
--     ('청와옥 본점', '593-85-02021', NULL),
--     ('청와옥 석촌호수직영점', '206-86-94906', NULL),
--     ('청와옥 양재직영점', '295-22-01934', NULL),
--     ('청와옥 을지로3가직영점', '175-85-02589', NULL),
--     ('하나은행 기관영업부', '274-85-00118', NULL),
--     ('하나은행 본점', '202-81-14695', NULL),
--     ('하나은행 영업지원부', '', NULL),
--     ('하나은행 직원행복부', '', NULL),
--     ('하니은행 경인영업본부', '', NULL),
--     ('IBK기업은행 본점', '202-81-00978', NULL),
--     ('KB국민은행 본점', '201-81-68693', NULL)
-- ), emp AS (
--   SELECT id, name FROM employees WHERE name = '김재형' AND is_active IS NOT FALSE
-- ), hit AS (
--   SELECT w.name, w.biz, w.hold, v.id AS vendor_id, v.is_active, v.biz_number,
--          COUNT(v.id) OVER (PARTITION BY w.name) AS same_name
--     FROM want w
--     LEFT JOIN vendors v ON v.name = w.name AND v.type IN ('customer', 'both') AND COALESCE(v.status, 'active') <> 'merged'
-- ), judged AS (
--   SELECT h.*,
--          (SELECT string_agg(e.name, ' · ') FROM vendor_staff s JOIN employees e ON e.id = s.employee_id WHERE s.vendor_id = h.vendor_id AND s.ended_at IS NULL) AS now_staff,
--          CASE WHEN (SELECT COUNT(*) FROM emp) <> 1 THEN '직원 김재형 계정이 ' || (SELECT COUNT(*) FROM emp) || '개 — 확인 필요'
--               WHEN h.vendor_id IS NULL THEN '매출처 없음(이름이 바뀌었거나 합쳐짐)'
--               WHEN h.same_name > 1 THEN '같은 이름 매출처가 ' || h.same_name || '곳'
--               WHEN h.is_active IS FALSE THEN '비활성 매출처'
--               WHEN EXISTS (SELECT 1 FROM vendor_staff s WHERE s.vendor_id = h.vendor_id AND s.ended_at IS NULL) THEN '이미 담당직원 있음'
--               WHEN h.hold IS NOT NULL THEN '보류 — 파일에 ''' || h.hold || '''로 적힘(확인 필요)'
--               ELSE '지정 가능' END AS verdict
--     FROM hit h
-- )
-- INSERT INTO vendor_staff (vendor_id, employee_id, is_primary, started_at, memo)
-- SELECT j.vendor_id, (SELECT id FROM emp), true, CURRENT_DATE, '엑셀 일괄 지정 — 김재형 대표 담당 지점(2026-12-31 파일)'
--   FROM judged j
--  WHERE j.verdict = '지정 가능'
-- RETURNING (SELECT name FROM vendors WHERE id = vendor_id) AS 매출처, (SELECT name FROM employees WHERE id = employee_id) AS 지정한_직원;
