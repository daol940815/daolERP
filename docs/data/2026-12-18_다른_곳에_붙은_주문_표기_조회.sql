-- 주문처와 주문 표기가 서로 다른 매출처를 가리키는 주문 찾기 (조회만 — 아무것도 바꾸지 않습니다)
--
-- 주문은 매출처에 두 갈래로 매달립니다.
--   ① 주문처 칸(erp_orders.vendor_id)                      — 주문 상세 · 선결제 · 합치기가 봅니다
--   ② 주문 표기(erp_orders.customer_alias_id → 표기의 매출처) — 매출처 관리의 매출 · 미수 집계와 선결제 원장이 봅니다
-- 둘이 다르면 그 주문의 매출 · 미수가 주문처가 아닌 다른 매출처에 잡힙니다.
-- 매출처 상세 › 이름 · 연결 칸의 노란 줄 "다른 곳에 붙은 표기"와 같은 것을 전체에서 한 번에 봅니다.
--
-- 결과가 0줄이면 그런 주문이 없는 것입니다.
-- 줄이 나오면: "주문처" 매출처의 상세 › 이름 · 연결 › "이 매출처로 옮기기"로 고칩니다(넘어가는 주문 · 선결제 잔액을 먼저 보여 줍니다).
--   단, "표기_주인"이 '예'인 줄은 그 표기가 다른 매출처의 지금 이름에서 나오는 것이라 옮길 수 없습니다 —
--   같은 곳이 두 매출처로 나뉜 경우일 가능성이 높으니 "다른 매출처와 합치기"를 검토하세요.
-- 판정 코드: my-accounting-app/lib/vendor-names.ts (loadVendorNames 의 strays) — 2026-12-18.
WITH o AS (
  SELECT o.id, o.order_no, o.order_date, o.vendor_id, o.customer_alias_id, o.canceled_at, COALESCE(o.total_amount, 0) AS amt
  FROM erp_orders o
  WHERE o.vendor_id IS NOT NULL AND o.customer_alias_id IS NOT NULL
)
SELECT
  ov.name                                            AS 주문처,
  a.erp_name                                         AS 주문_표기,
  COALESCE(av.name, '(어느 매출처에도 안 붙음)')        AS 표기가_붙은_매출처,
  CASE WHEN av.id IS NULL THEN '-'
       WHEN a.erp_name = CASE WHEN ag.name IS NULL THEN av.name
                              WHEN starts_with(av.name, ag.name) THEN btrim(ag.name || ' ' || btrim(substr(av.name, length(ag.name) + 1)))
                              ELSE ag.name || ' ' || av.name END
       THEN '예' ELSE '아니오' END                    AS 표기_주인,   -- 표기가 붙은 매출처의 지금 이름에서 나오는 표기인가
  count(*)                                           AS 주문_수,
  count(*) FILTER (WHERE o.canceled_at IS NULL)      AS 진행_주문,
  sum(o.amt) FILTER (WHERE o.canceled_at IS NULL)    AS 진행_주문_합계,
  max(o.order_date)                                  AS 최근_주문일,
  (array_agg(o.order_no ORDER BY o.order_date DESC))[1:5] AS 주문번호_예시
FROM o
JOIN erp_vendor_aliases a ON a.id = o.customer_alias_id AND a.alias_type = 'customer'
JOIN vendors ov ON ov.id = o.vendor_id
LEFT JOIN vendors av ON av.id = a.vendor_id
LEFT JOIN vendor_groups ag ON ag.id = av.group_id
WHERE a.vendor_id IS DISTINCT FROM o.vendor_id
GROUP BY ov.name, a.erp_name, av.id, av.name, ag.name
ORDER BY max(o.order_date) DESC, count(*) DESC;
