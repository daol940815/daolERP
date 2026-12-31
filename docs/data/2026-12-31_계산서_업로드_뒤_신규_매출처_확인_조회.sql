-- 계산서 업로드 뒤 확인 — 새 매출처가 생겼는가 · 매출 계산서가 어디에 붙었는가 (데이터 변경 없음)
-- 2026-12-31부터 매출 계산서 업로드는 새 매출처를 만들지 않는다(못 찾으면 거래처 미연결). 그 변경이 운영에서 그대로 도는지 보는 조회다.
-- 날짜는 한국 시간 기준 '오늘'. 다른 날을 보려면 세 군데의 (now() AT TIME ZONE 'Asia/Seoul')::date 를 DATE '2026-12-31' 같은 값으로 바꾼다.
-- 세 덩어리를 하나씩 골라 실행한다.  [1] 요약  [2] 오늘 등록된 거래처  [3] 오늘 새로 들어온 매출 계산서의 연결 결과

-- ── [1] 요약 ─────────────────────────────────────────
SELECT
  (SELECT COUNT(*) FROM vendors v WHERE (v.created_at AT TIME ZONE 'Asia/Seoul')::date = (now() AT TIME ZONE 'Asia/Seoul')::date AND v.type IN ('customer', 'both')) AS 오늘_등록된_매출처,
  (SELECT COUNT(*) FROM vendors v WHERE (v.created_at AT TIME ZONE 'Asia/Seoul')::date = (now() AT TIME ZONE 'Asia/Seoul')::date AND v.type = 'vendor') AS 오늘_등록된_매입처,
  (SELECT COUNT(*) FROM tax_invoices t WHERE t.direction = 'sales' AND (t.created_at AT TIME ZONE 'Asia/Seoul')::date = (now() AT TIME ZONE 'Asia/Seoul')::date) AS 오늘_새로_들어온_매출계산서,
  (SELECT COUNT(*) FROM tax_invoices t WHERE t.direction = 'sales' AND (t.created_at AT TIME ZONE 'Asia/Seoul')::date = (now() AT TIME ZONE 'Asia/Seoul')::date AND t.vendor_id IS NOT NULL) AS 그중_거래처_연결됨,
  (SELECT COUNT(*) FROM tax_invoices t WHERE t.direction = 'sales' AND (t.created_at AT TIME ZONE 'Asia/Seoul')::date = (now() AT TIME ZONE 'Asia/Seoul')::date AND t.vendor_id IS NULL) AS 그중_거래처_미연결,
  (SELECT COUNT(*) FROM tax_invoices t WHERE t.direction = 'sales' AND t.vendor_id IS NULL) AS 전체_거래처_미연결_매출계산서;

-- ── [2] 오늘 등록된 거래처 ─────────────────────────────
-- 매출 계산서 업로드로 생긴 것이면 '소속_업체' 없음 · 매출계산서 있음 · 주문 없음으로 나온다(변경 뒤에는 나오면 안 된다).
-- 화면에서 직접 등록한 매출처, 매입 계산서 · 카드 지출 업로드로 생긴 매입처는 정상이다.
SELECT v.name AS 거래처, CASE v.type WHEN 'customer' THEN '매출처' WHEN 'vendor' THEN '매입처' ELSE '매출 · 매입 겸용' END AS 구분,
       v.biz_number AS 사업자번호, to_char(v.created_at AT TIME ZONE 'Asia/Seoul', 'HH24:MI') AS 등록_시각, g.name AS 소속_업체,
       (SELECT COUNT(*) FROM tax_invoices t WHERE t.vendor_id = v.id AND t.direction = 'sales') AS 매출계산서_건수,
       (SELECT COUNT(*) FROM tax_invoices t WHERE t.vendor_id = v.id AND t.direction = 'purchase') AS 매입계산서_건수,
       (SELECT COUNT(*) FROM erp_orders o WHERE o.vendor_id = v.id) AS 주문수,
       CASE WHEN v.type IN ('customer', 'both') AND v.group_id IS NULL AND v.individual_contact_id IS NULL
                 AND EXISTS (SELECT 1 FROM tax_invoices t WHERE t.vendor_id = v.id AND t.direction = 'sales')
                 AND NOT EXISTS (SELECT 1 FROM erp_orders o WHERE o.vendor_id = v.id)
            THEN '매출 계산서로 생긴 것으로 보임 — 확인 필요' ELSE '' END AS 판정
  FROM vendors v LEFT JOIN vendor_groups g ON g.id = v.group_id
 WHERE (v.created_at AT TIME ZONE 'Asia/Seoul')::date = (now() AT TIME ZONE 'Asia/Seoul')::date
 ORDER BY v.created_at;

-- ── [3] 오늘 새로 들어온 매출 계산서의 연결 결과 ───────────────
-- 미연결이 먼저 나온다. '매출처_등록일'이 오늘이면 그 매출처가 오늘 생긴 것이다.
SELECT t.issue_date AS 발행일, t.counterparty_name AS 계산서_상호, t.counterparty_biz_number AS 사업자번호, t.total_amount AS 합계,
       COALESCE(v.name, '(거래처 미연결)') AS 연결된_매출처, v.biz_number AS 매출처_사업자번호,
       (v.created_at AT TIME ZONE 'Asia/Seoul')::date AS 매출처_등록일,
       CASE WHEN v.id IS NULL THEN '미연결 — 계산서 내역에서 연결'
            WHEN (v.created_at AT TIME ZONE 'Asia/Seoul')::date = (now() AT TIME ZONE 'Asia/Seoul')::date THEN '오늘 등록된 매출처에 연결 — 확인 필요'
            WHEN COALESCE(v.biz_number, '') = COALESCE(t.counterparty_biz_number, '') AND COALESCE(v.biz_number, '') <> '' THEN '사업자번호로 연결'
            ELSE '이름 규칙 · 기억해 둔 짝으로 연결' END AS 연결_방식
  FROM tax_invoices t LEFT JOIN vendors v ON v.id = t.vendor_id
 WHERE t.direction = 'sales' AND (t.created_at AT TIME ZONE 'Asia/Seoul')::date = (now() AT TIME ZONE 'Asia/Seoul')::date
 ORDER BY (v.id IS NOT NULL), 연결_방식, t.issue_date DESC, t.counterparty_name;
