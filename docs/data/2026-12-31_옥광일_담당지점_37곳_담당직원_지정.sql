-- 옥광일 대표 담당 지점 37곳 — 담당직원(지점 담당 · 주담당) 일괄 지정
-- 2026-12-31 사용자 제공 파일 '매출처관리_지점_2026-12-31_옥광일.xlsx'(매출처 관리 › 담당직원: 없음 엑셀) 첫 시트에서 담당직원 칸에 '옥광일'이 적힌 37줄.
-- 파일에는 매출처 id가 없어 이름으로 찾는다. 이름이 정확히 같은 매출처가 한 곳이고, 활성이며, 지금 담당직원이 한 명도 없는 곳만 지정한다.
-- (이름이 바뀌었거나 · 같은 이름이 둘이거나 · 그사이 담당직원이 생긴 곳은 건드리지 않고 [1]에 사유로 나온다)
-- [1] 조회 → 확인 → [2] 적용 → [1] 다시 실행('지정 가능' 0줄 · '이미 담당직원 있음(옥광일)' 기대). 두 덩어리를 따로 실행.

-- ── [1] 조회 (데이터 변경 없음) ───────────────────────
WITH want(name, biz) AS (VALUES
    ('(주)심네트', '128-81-38443'),
    ('(주)엔디에스', '118-81-15384'),
    ('20기갑여단', ''),
    ('경기북부보훈지청', '127-83-03931'),
    ('고양지구회 송년회', ''),
    ('글로벌 금융판매 개인', ''),
    ('기아 주식회사', '119-81-02316'),
    ('김영수 신한 보험대리점', '885-94-01694'),
    ('농업협동조합중앙회', '104-82-07072'),
    ('더:하다 한방병원', '602-96-52554'),
    ('데블스램&펍 위례신도시점', '216-22-16282'),
    ('동작구 치매안심센터', ''),
    ('법무법인 신원', ''),
    ('변호사 공대호 법률사무소', '691-01-03474'),
    ('보물창꼬', '290-09-02754'),
    ('사단법인 대한민국 ROTC사회공헌단', '651-82-00672'),
    ('사단법인 대한민국알오티씨통일정신문화원', '220-82-09294'),
    ('수학은 밥이다', '344-97-01665'),
    ('아주대학교', '124-82-10324'),
    ('우리은행 서울대학교지점', '119-85-23454'),
    ('육군학생군사학교', '129-83-01036'),
    ('제20기갑여단', '886-83-00028'),
    ('제3군단사령부', '223-83-00474'),
    ('제60보병사단 160보병여단', ''),
    ('제6128부대', '609-83-00019'),
    ('제주특별자치도 아이돌봄 광역지원센터', '231-82-01098'),
    ('주식회사 뷰미디어', '186-87-01376'),
    ('충북대ROTC총동문회', ''),
    ('케이비증권 주식회사', '116-81-29539'),
    ('케이지에이에셋 주식회사', '114-86-73903'),
    ('한림대학교강남성심병원', '118-82-00457'),
    ('AIA프리미어파트너스 주식회사', '297-86-03075'),
    ('IM라이프', ''),
    ('NH농협생명보험', '104-86-39723'),
    ('NH농협손해보험 경인GA지점', ''),
    ('ROTC총동기회', ''),
    ('SRC병원 노동조합', '')
), emp AS (
  SELECT id, name FROM employees WHERE name = '옥광일' AND is_active IS NOT FALSE
), hit AS (
  SELECT w.name, w.biz, v.id AS vendor_id, v.is_active, v.biz_number,
         COUNT(v.id) OVER (PARTITION BY w.name) AS same_name
    FROM want w
    LEFT JOIN vendors v ON v.name = w.name AND v.type IN ('customer', 'both') AND COALESCE(v.status, 'active') <> 'merged'
), judged AS (
  SELECT h.*,
         (SELECT string_agg(e.name, ' · ') FROM vendor_staff s JOIN employees e ON e.id = s.employee_id WHERE s.vendor_id = h.vendor_id AND s.ended_at IS NULL) AS now_staff,
         CASE WHEN (SELECT COUNT(*) FROM emp) <> 1 THEN '직원 옥광일 계정이 ' || (SELECT COUNT(*) FROM emp) || '개 — 확인 필요'
              WHEN h.vendor_id IS NULL THEN '매출처 없음(이름이 바뀌었거나 합쳐짐)'
              WHEN h.same_name > 1 THEN '같은 이름 매출처가 ' || h.same_name || '곳'
              WHEN h.is_active IS FALSE THEN '비활성 매출처'
              WHEN EXISTS (SELECT 1 FROM vendor_staff s WHERE s.vendor_id = h.vendor_id AND s.ended_at IS NULL) THEN '이미 담당직원 있음'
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
-- WITH want(name, biz) AS (VALUES
--     ('(주)심네트', '128-81-38443'),
--     ('(주)엔디에스', '118-81-15384'),
--     ('20기갑여단', ''),
--     ('경기북부보훈지청', '127-83-03931'),
--     ('고양지구회 송년회', ''),
--     ('글로벌 금융판매 개인', ''),
--     ('기아 주식회사', '119-81-02316'),
--     ('김영수 신한 보험대리점', '885-94-01694'),
--     ('농업협동조합중앙회', '104-82-07072'),
--     ('더:하다 한방병원', '602-96-52554'),
--     ('데블스램&펍 위례신도시점', '216-22-16282'),
--     ('동작구 치매안심센터', ''),
--     ('법무법인 신원', ''),
--     ('변호사 공대호 법률사무소', '691-01-03474'),
--     ('보물창꼬', '290-09-02754'),
--     ('사단법인 대한민국 ROTC사회공헌단', '651-82-00672'),
--     ('사단법인 대한민국알오티씨통일정신문화원', '220-82-09294'),
--     ('수학은 밥이다', '344-97-01665'),
--     ('아주대학교', '124-82-10324'),
--     ('우리은행 서울대학교지점', '119-85-23454'),
--     ('육군학생군사학교', '129-83-01036'),
--     ('제20기갑여단', '886-83-00028'),
--     ('제3군단사령부', '223-83-00474'),
--     ('제60보병사단 160보병여단', ''),
--     ('제6128부대', '609-83-00019'),
--     ('제주특별자치도 아이돌봄 광역지원센터', '231-82-01098'),
--     ('주식회사 뷰미디어', '186-87-01376'),
--     ('충북대ROTC총동문회', ''),
--     ('케이비증권 주식회사', '116-81-29539'),
--     ('케이지에이에셋 주식회사', '114-86-73903'),
--     ('한림대학교강남성심병원', '118-82-00457'),
--     ('AIA프리미어파트너스 주식회사', '297-86-03075'),
--     ('IM라이프', ''),
--     ('NH농협생명보험', '104-86-39723'),
--     ('NH농협손해보험 경인GA지점', ''),
--     ('ROTC총동기회', ''),
--     ('SRC병원 노동조합', '')
-- ), emp AS (
--   SELECT id, name FROM employees WHERE name = '옥광일' AND is_active IS NOT FALSE
-- ), hit AS (
--   SELECT w.name, w.biz, v.id AS vendor_id, v.is_active, v.biz_number,
--          COUNT(v.id) OVER (PARTITION BY w.name) AS same_name
--     FROM want w
--     LEFT JOIN vendors v ON v.name = w.name AND v.type IN ('customer', 'both') AND COALESCE(v.status, 'active') <> 'merged'
-- ), judged AS (
--   SELECT h.*,
--          (SELECT string_agg(e.name, ' · ') FROM vendor_staff s JOIN employees e ON e.id = s.employee_id WHERE s.vendor_id = h.vendor_id AND s.ended_at IS NULL) AS now_staff,
--          CASE WHEN (SELECT COUNT(*) FROM emp) <> 1 THEN '직원 옥광일 계정이 ' || (SELECT COUNT(*) FROM emp) || '개 — 확인 필요'
--               WHEN h.vendor_id IS NULL THEN '매출처 없음(이름이 바뀌었거나 합쳐짐)'
--               WHEN h.same_name > 1 THEN '같은 이름 매출처가 ' || h.same_name || '곳'
--               WHEN h.is_active IS FALSE THEN '비활성 매출처'
--               WHEN EXISTS (SELECT 1 FROM vendor_staff s WHERE s.vendor_id = h.vendor_id AND s.ended_at IS NULL) THEN '이미 담당직원 있음'
--               ELSE '지정 가능' END AS verdict
--     FROM hit h
-- )
-- INSERT INTO vendor_staff (vendor_id, employee_id, is_primary, started_at, memo)
-- SELECT j.vendor_id, (SELECT id FROM emp), true, CURRENT_DATE, '엑셀 일괄 지정 — 옥광일 대표 담당 지점(2026-12-31 파일)'
--   FROM judged j
--  WHERE j.verdict = '지정 가능'
-- RETURNING (SELECT name FROM vendors WHERE id = vendor_id) AS 매출처, (SELECT name FROM employees WHERE id = employee_id) AS 지정한_직원;
