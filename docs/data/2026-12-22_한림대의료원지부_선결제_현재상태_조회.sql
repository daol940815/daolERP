-- 한림대(학교)의료원지부 선결제 — 지금 상태 확인 (조회만 — 아무것도 바꾸지 않습니다)
--
-- 목적: 기존 ERP의 선결제(2026-10-20 입금 6,400,000원)와 11월 1일 이전 사용분을 신규 ERP 선결제 원장에 넣기 전에,
--   ① 어느 매출처에 넣을지 ② 원장에 이미 들어간 줄이 있는지 ③ 11월 이후 주문이 신규 ERP에 어떻게 들어가 있는지를 봅니다.
-- 결과는 한 표로 나옵니다(구분 칸으로 나눠 보세요): 1 매출처 / 2 주문 표기 / 3 선결제 원장 / 4 신규 ERP 주문 / 5 담당자.
WITH v AS (
  SELECT v.id, v.name, v.is_active, v.status, g.name AS group_name
  FROM vendors v LEFT JOIN vendor_groups g ON g.id = v.group_id
  WHERE (v.name LIKE '%한림대%의료%' OR EXISTS (SELECT 1 FROM unnest(v.match_aliases) m WHERE m LIKE '%한림대%의료%'))
    AND v.status <> 'merged' AND v.type IN ('customer', 'both')
), a AS (
  SELECT a.id, a.erp_name, a.vendor_id FROM erp_vendor_aliases a WHERE a.alias_type = 'customer' AND a.vendor_id IN (SELECT id FROM v)
)
SELECT * FROM (
  SELECT '1 매출처' AS 구분, v.name AS 항목, NULL::date AS 날짜, NULL::bigint AS 금액,
         '업체 ' || COALESCE(v.group_name, '(없음)') || CASE WHEN v.is_active THEN '' ELSE ' · 비활성' END AS 비고
  FROM v
  UNION ALL
  SELECT '2 주문 표기', a.erp_name, NULL, NULL, '붙은 매출처: ' || (SELECT name FROM v WHERE v.id = a.vendor_id)
  FROM a
  UNION ALL
  SELECT '3 선결제 원장', CASE p.entry_type WHEN 'deposit' THEN '입금' ELSE '차감' END, p.entry_date,
         CASE p.entry_type WHEN 'deposit' THEN p.amount ELSE -p.amount END,
         COALESCE(p.memo, '') || COALESCE(' · 주문 ' || o.order_no, '') || COALESCE(' · ' || p.source_key, '')
  FROM erp_prepayments p JOIN a ON a.id = p.alias_id LEFT JOIN erp_orders o ON o.id = p.order_id
  WHERE p.direction = 'customer'
  UNION ALL
  SELECT '3 선결제 원장', '== 잔액 ==', NULL,
         COALESCE(sum(CASE p.entry_type WHEN 'deposit' THEN p.amount ELSE -p.amount END), 0), count(*) || '줄'
  FROM erp_prepayments p JOIN a ON a.id = p.alias_id WHERE p.direction = 'customer'
  UNION ALL
  SELECT '4 신규 ERP 주문', o.order_no, o.order_date, o.total_amount,
         '미수 ' || COALESCE(o.outstanding_amount, 0) || CASE WHEN o.canceled_at IS NOT NULL THEN ' · 취소' ELSE '' END
           || ' · 선결제 사용 ' || COALESCE((SELECT sum(m.amount) FROM erp_payment_matches m WHERE m.order_id = o.id AND m.source_type = 'prepay'), 0)
           || COALESCE(' · 담당 ' || o.manager_name, '')
  FROM erp_orders o
  WHERE o.vendor_id IN (SELECT id FROM v) OR o.customer_alias_id IN (SELECT id FROM a)
  UNION ALL
  SELECT '5 담당자', c.name || COALESCE(' ' || ca.title, ''), ca.started_at, NULL,
         COALESCE(c.code, '') || COALESCE(' · ' || c.phone, '') || ' · ' || vv.name || CASE WHEN ca.ended_at IS NOT NULL THEN ' (종료)' ELSE '' END
  FROM contact_assignments ca JOIN contacts c ON c.id = ca.contact_id JOIN v vv ON vv.id = ca.vendor_id
) t
ORDER BY 구분, 날짜 NULLS FIRST, 항목;
