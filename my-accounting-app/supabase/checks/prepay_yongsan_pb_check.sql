-- =====================================================
-- prepay_yongsan_pb_check.sql  (읽기 전용 — DB를 바꾸지 않음, 2026-12-15)
-- 하나은행 용산PB센터지점 서민경 센터장님 선결제 잔액 관리표 이관 전 확인
--   1 매출처(이름 · 서민경 담당자 소속) · 2 별칭 · 3 지금 선결제 원장
--   4 2026-10-01 이후 주문(이 매출처 · 담당자) — 관리표 12-15 과일선물세트 6 x 100,000 = 600,000 이 이미 주문으로 들어왔는지
--   5 투자상품전략부(최지연 차장님) 원장 — 관리표 이월 19,345,800 이 "최지연 차장님 건 배분"이라 원 부서 원장과 겹치는지
-- SQL 편집기는 마지막 결과만 보여 주므로 한 표로 모았다(구분 칸).
-- =====================================================
WITH c AS (SELECT id, name FROM contacts WHERE name IN ('서민경', '최지연')),
v AS (
  SELECT DISTINCT vd.id, vd.name, c.name AS who, ca.title, ca.ended_at
  FROM contact_assignments ca JOIN c ON c.id = ca.contact_id JOIN vendors vd ON vd.id = ca.vendor_id
  UNION
  SELECT vd.id, vd.name, '이름', NULL, NULL FROM vendors vd
  WHERE COALESCE(vd.status, '') <> 'merged'
    AND ((vd.name ILIKE '%하나%' AND vd.name ILIKE '%용산%' AND vd.name ILIKE '%PB%')
      OR (vd.name ILIKE '%하나%' AND vd.name ILIKE '%투자상품전략%'))
),
a AS (SELECT al.id, al.erp_name, al.vendor_id, al.alias_type FROM erp_vendor_aliases al JOIN v ON v.id = al.vendor_id)
SELECT '1 매출처' AS 구분, v.name AS 이름, v.who AS 값1, COALESCE(v.title, '') AS 값2, v.id::text AS 값3, CASE WHEN v.ended_at IS NULL THEN '현재' ELSE '종료' END AS 값4 FROM v
UNION ALL
SELECT '2 별칭', a.erp_name, a.alias_type, a.id::text, (SELECT name FROM vendors WHERE id = a.vendor_id), NULL FROM a
UNION ALL
SELECT '3 지금 선결제 원장', (SELECT erp_name FROM a WHERE a.id = p.alias_id), p.entry_date::text || ' ' || p.entry_type, p.amount::text, p.source_key, p.memo
FROM erp_prepayments p WHERE p.direction = 'customer' AND p.alias_id IN (SELECT id FROM a)
UNION ALL
SELECT '4 10월 이후 주문', o.order_no, o.order_date::text, COALESCE(o.total_amount, 0)::text,
       CASE WHEN o.canceled_at IS NOT NULL THEN '취소' ELSE (SELECT erp_name FROM a WHERE a.id = o.customer_alias_id) END,
       (SELECT string_agg(i.item_name || ' ' || i.quantity || 'x' || i.sale_price || CASE WHEN i.is_prepayment THEN '(선결제)' ELSE '' END, ', ')
          FROM erp_order_items i WHERE i.order_id = o.id AND NOT i.is_canceled)
FROM erp_orders o
WHERE o.order_date >= '2026-10-01' AND (o.contact_id IN (SELECT id FROM c) OR o.customer_alias_id IN (SELECT id FROM a))
UNION ALL
SELECT '5 600,000 주문(12월, 매출처 무관)', o.order_no, o.order_date::text, o.total_amount::text, COALESCE(o.bank_name, '') || ' ' || COALESCE(o.branch_name, ''), COALESCE(o.manager_name, '')
FROM erp_orders o WHERE o.order_date >= '2026-12-01' AND o.total_amount = 600000 AND o.canceled_at IS NULL
ORDER BY 1, 2;
