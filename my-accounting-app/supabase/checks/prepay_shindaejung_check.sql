-- =====================================================
-- prepay_shindaejung_check.sql  (읽기 전용 — DB를 바꾸지 않음, 2026-12-01)
-- 신대중 부장님 선결제 잔액 관리표 이관 전 확인: 담당자 → 거래처 · 별칭 · 지금 선결제 원장 · 2026-10-01 이후 주문(이 담당자 · 그 별칭) · 10월 선결제 입금 후보
-- SQL 편집기는 마지막 결과만 보여 주므로 한 표로 모았다(구분 칸).
-- =====================================================
WITH c AS (SELECT id, name FROM contacts WHERE name = '신대중'),
-- 매출처 = 삼성화재 수도권마케팅2팀 (2026-12-01 사용자) — 이름으로 찾고, 신대중 담당자 연결로도 찾는다
v AS (
  SELECT DISTINCT vd.id, vd.name, vd.type, ca.title, ca.ended_at
  FROM contact_assignments ca JOIN c ON c.id = ca.contact_id JOIN vendors vd ON vd.id = ca.vendor_id
  UNION
  SELECT vd.id, vd.name, vd.type, NULL, NULL FROM vendors vd
  WHERE vd.name ILIKE '%삼성화재%' AND vd.name ILIKE '%수도권%' AND vd.name ILIKE '%마케팅%2%' AND COALESCE(vd.status, '') <> 'merged'
),
a AS (SELECT al.id, al.erp_name, al.vendor_id, al.alias_type FROM erp_vendor_aliases al JOIN v ON v.id = al.vendor_id)
SELECT '1 매출처(이름 · 담당자 소속)' AS 구분, v.name AS 이름, COALESCE(v.title, '') AS 값1, v.id::text AS 값2, CASE WHEN v.ended_at IS NULL THEN '현재' ELSE '종료' END AS 값3, NULL::text AS 값4 FROM v
UNION ALL
SELECT '2 별칭', a.erp_name, a.alias_type, a.id::text, NULL, NULL FROM a
UNION ALL
SELECT '3 지금 선결제 원장', p.entry_date::text, p.entry_type, p.amount::text, p.source_key, p.memo
FROM erp_prepayments p JOIN a ON a.id = p.alias_id WHERE p.direction = 'customer'
UNION ALL
SELECT '4 10월 이후 주문', o.order_no, o.order_date::text, COALESCE(o.total_amount, 0)::text,
       CASE WHEN o.canceled_at IS NOT NULL THEN '취소' WHEN o.contact_id IN (SELECT id FROM c) THEN '담당 신대중' ELSE '' END,
       (SELECT string_agg(i.item_name || ' ' || i.line_total || CASE WHEN i.is_prepayment THEN '(선결제)' ELSE '' END, ', ')
          FROM erp_order_items i WHERE i.order_id = o.id AND NOT i.is_canceled)
FROM erp_orders o
WHERE o.order_date >= '2026-10-01' AND (o.contact_id IN (SELECT id FROM c) OR o.customer_alias_id IN (SELECT id FROM a))
UNION ALL
SELECT '5 10월 입금 후보(2,950,000 · 4,400,000)', t.tx_date::text, COALESCE(t.counterparty_name, t.description), t.amount_in::text, t.id::text, NULL
FROM transactions t WHERE t.amount_in IN (2950000, 4400000) AND t.tx_date BETWEEN '2026-10-01' AND '2026-10-31'
UNION ALL
SELECT '5 10월 카드 후보(2,950,000 · 4,400,000)', s.tx_date::text, s.transaction_type, s.amount::text, s.approval_number, s.card_number
FROM card_sales s WHERE s.amount IN (2950000, 4400000) AND s.tx_date BETWEEN '2026-10-01' AND '2026-10-31'
ORDER BY 1, 2;
