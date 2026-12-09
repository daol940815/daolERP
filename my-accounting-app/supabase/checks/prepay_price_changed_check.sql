-- =====================================================
-- 선결제 · VIP 품목에 '단가변경'이 붙는 문제 확인 — 2026-12-02 문의(D261201-019, 12/1 하나은행 서린지점 상담일지 — 선결제 품목)
-- 원인(코드, consult-form priceChanged): 상담일지 저장 때 품목 마스터에서 고른 품목(product_id 있음)의 판매가가 원가표 값과 다르면
--   상태에 '단가변경'을 자동으로 붙인다. '선결제'(고객이 먼저 낸 금액) · 'VIP' 품목은 매번 금액이 달라 원가표 값과 거의 항상 달라서 붙는다.
--   주문으로 전환하면 주문 품목 메모에 '상태 단가변경'으로 옮겨진다.
-- 조회만 한다 (데이터 변경 없음). SQL 편집기는 마지막 결과만 보여주므로 [3]이 한 줄 요약.
-- =====================================================

-- [1] 품목 마스터의 선결제 · VIP 품목 (원가표 판매가)
SELECT id, item_code, item_name, sale_price, individual_sale_price, purchase_price
  FROM erp_products WHERE btrim(item_name) IN ('선결제', 'VIP');

-- [2] 문의 건: D261201-019 의 상담 품목 · 주문 품목 (선결제 · VIP)
SELECT 'consult' AS 구분, ci.item_name, ci.sale_price, ci.status AS 상태_메모, ci.product_id IS NOT NULL AS 마스터품목
  FROM erp_orders o JOIN erp_consultation_items ci ON ci.consultation_id = o.consultation_id
 WHERE o.order_no = 'D261201-019' AND btrim(ci.item_name) IN ('선결제', 'VIP')
UNION ALL
SELECT 'order', oi.item_name, oi.sale_price, oi.memo, oi.product_id IS NOT NULL
  FROM erp_orders o JOIN erp_order_items oi ON oi.order_id = o.id
 WHERE o.order_no = 'D261201-019' AND btrim(oi.item_name) IN ('선결제', 'VIP');

-- [3] 한 줄 요약 — 원가표 선결제 판매가 · '단가변경'이 붙은 선결제/VIP 상담 품목 수 · 그중 주문 품목 메모로 넘어간 수
SELECT
  (SELECT string_agg(item_name || ' ' || coalesce(sale_price::text, 'NULL'), ', ') FROM erp_products WHERE btrim(item_name) IN ('선결제', 'VIP')) AS 원가표_판매가,
  (SELECT count(*) FROM erp_consultation_items WHERE btrim(item_name) IN ('선결제', 'VIP') AND status LIKE '%단가변경%') AS 단가변경_상담품목,
  (SELECT count(*) FROM erp_order_items WHERE btrim(item_name) IN ('선결제', 'VIP') AND memo LIKE '%단가변경%')        AS 단가변경_주문품목;

-- ── 정리 (2026-12-02 [3] 결과: 원가표 선결제 0 · VIP 0, 단가변경 상담 품목 30 · 주문 품목 30) ──
-- 코드는 2026-12-02 수정 배포(선결제 · VIP는 단가변경 판정 제외). 이미 붙은 표기에서 '단가변경' 글자만 뺀다 — 다른 상태 · 메모는 그대로.

-- [4] 드라이런 — 바뀔 값 미리보기 (상담 품목 상태 · 주문 품목 메모, 전 → 후)
SELECT '상담' AS 구분, ci.item_name AS 품목, ci.status AS 전,
       nullif(btrim(regexp_replace(regexp_replace(regexp_replace(ci.status, '\s*·?\s*단가변경', '', 'g'), '(\s*·\s*){2,}', ' · ', 'g'), '^\s*·\s*|\s*·\s*$', '', 'g')), '') AS 후
  FROM erp_consultation_items ci
 WHERE btrim(ci.item_name) IN ('선결제', 'VIP') AND ci.status LIKE '%단가변경%'
UNION ALL
SELECT '주문', oi.item_name, oi.memo,
       nullif(btrim(regexp_replace(regexp_replace(regexp_replace(regexp_replace(oi.memo, '상태 단가변경', '', 'g'), '\s*·\s*단가변경', '', 'g'), '(\s*·\s*){2,}', ' · ', 'g'), '^\s*·\s*|\s*·\s*$', '', 'g')), '')
  FROM erp_order_items oi
 WHERE btrim(oi.item_name) IN ('선결제', 'VIP') AND oi.memo LIKE '%단가변경%'
 ORDER BY 1, 3;

-- [5] 실행 (드라이런 확인 후 주석을 풀고 실행 — 기대: 상담_정리 30 · 주문_정리 30)
-- WITH a AS (
--   UPDATE erp_consultation_items ci
--      SET status = nullif(btrim(regexp_replace(regexp_replace(regexp_replace(ci.status, '\s*·?\s*단가변경', '', 'g'), '(\s*·\s*){2,}', ' · ', 'g'), '^\s*·\s*|\s*·\s*$', '', 'g')), '')
--    WHERE btrim(ci.item_name) IN ('선결제', 'VIP') AND ci.status LIKE '%단가변경%'
--   RETURNING ci.id
-- ), b AS (
--   UPDATE erp_order_items oi
--      SET memo = nullif(btrim(regexp_replace(regexp_replace(regexp_replace(regexp_replace(oi.memo, '상태 단가변경', '', 'g'), '\s*·\s*단가변경', '', 'g'), '(\s*·\s*){2,}', ' · ', 'g'), '^\s*·\s*|\s*·\s*$', '', 'g')), '')
--    WHERE btrim(oi.item_name) IN ('선결제', 'VIP') AND oi.memo LIKE '%단가변경%'
--   RETURNING oi.id
-- )
-- SELECT (SELECT count(*) FROM a) AS 상담_정리, (SELECT count(*) FROM b) AS 주문_정리;
--
-- [6] 검증 — [3]을 다시 실행: 단가변경_상담품목 0 · 단가변경_주문품목 0
