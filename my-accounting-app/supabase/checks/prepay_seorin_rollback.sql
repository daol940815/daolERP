-- =====================================================
-- prepay_seorin_rollback.sql  (드라이런 — 읽기 전용, DB를 바꾸지 않음, 2026-12-01)
-- 하나은행 서린지점 선결제 조정 — 사용자 요청(2026-12-01): ERP에서 직접 입력한 줄을 빼고 모두 지운다.
--   남기는 줄 = 주문에서 생긴 줄(주문 선결제 품목 자동 적립 · 마이너스 품목 자동 차감 source_key 'pre:direct:%' · 주문 상세 '선결제 사용' order_id 있음).
--   지우는 줄 = 그 밖 전부(426 일괄 적재 이월 · 10월 이후 줄 'legacy:%' 등).
-- 11월 이후 선결제는 사용자가 직접 입력하고, 그 이전 내역은 스냅샷으로 따로 넣는다.
-- 한 줄 = 지금 서린지점 원장 1줄. "되돌림" 칸 = 이번에 지울 줄. 마지막 줄에 지금 잔액 / 지운 뒤 잔액.
-- =====================================================
WITH a AS (
  SELECT al.id FROM erp_vendor_aliases al
  LEFT JOIN vendors v ON v.id = al.vendor_id
  WHERE al.erp_name ILIKE '%서린%' OR v.name ILIKE '%하나은행%서린%'
),
p AS (
  SELECT pp.*, NOT (pp.order_id IS NOT NULL OR COALESCE(pp.source_key, '') LIKE 'pre:direct:%') AS rb
  FROM erp_prepayments pp JOIN a ON a.id = pp.alias_id WHERE pp.direction = 'customer'
)
SELECT entry_date::text AS 일자, entry_type AS 구분, amount AS 금액, source_key, memo,
       CASE WHEN rb THEN '되돌림' ELSE '' END AS 되돌림
FROM p
UNION ALL
SELECT '합계', '지금 잔액 → 지운 뒤 잔액',
       SUM(CASE WHEN entry_type = 'deposit' THEN amount ELSE -amount END),
       '지운 뒤: ' || SUM(CASE WHEN rb THEN 0 WHEN entry_type = 'deposit' THEN amount ELSE -amount END)::text,
       '지울 줄 ' || count(*) FILTER (WHERE rb) || '건 · 합 ' || COALESCE(SUM(CASE WHEN rb AND entry_type = 'deposit' THEN amount WHEN rb THEN -amount END), 0)::text,
       NULL
FROM p
ORDER BY 1, 4;
