-- =====================================================
-- prepay_yongsan_pb_load_run3.sql  (실행 — 2026-12-15)
-- 진단 결과: 이름이 하나 · 용산 · PB 인 활성 매출처가 2곳(하나은행 골드클럽 용산PB센터 · 하나은행 용산PB센터지점)이라 앞 SQL은 넣지 않았다.
-- 대상을 id로 못 박는다: 매출처 "하나은행 용산PB센터지점"(74a6fdd1-36a4-4b56-a462-0e93347a1564) · 고객 별칭 4fbb6de3-d9c1-412a-a2f1-878e7845de41.
-- 기초 잔액 1줄(2026-09-30, 9,485,550). 11월 이후 건은 넣지 않는다(사용자가 직접 차감). 다시 실행해도 두 번 들어가지 않는다.
-- =====================================================
INSERT INTO erp_prepayments (direction, alias_id, entry_date, entry_type, amount, source_key, memo)
SELECT 'customer', a.id, DATE '2026-09-30', 'deposit', 9485550, 'legacy:yspb:open:20260930',
  '기초 잔액(이관) — 서민경 센터장님 선결제 관리표 9월 말 잔액. 이월 19,345,800(2025-01-13, 투자상품전략부 최지연 차장님 건 배분) − 사용 22줄 9,860,250(2026-01-29 ~ 2026-09-10). 출처: 사용자 제공 관리표(2026-12-15, 24줄). 11월 이후 사용은 주문 · 원장에서 직접 차감'
FROM erp_vendor_aliases a
WHERE a.id = '4fbb6de3-d9c1-412a-a2f1-878e7845de41' AND a.alias_type = 'customer'
  AND a.vendor_id = '74a6fdd1-36a4-4b56-a462-0e93347a1564' AND a.merged_into_alias_id IS NULL
ON CONFLICT (source_key) DO NOTHING;

-- 검증 — 기대: 이관 줄 1 · 금액 9,485,550 · 붙은 곳 = 하나은행 용산PB센터지점 · 매출처 잔액 9,485,550(이전 0)
SELECT
  (SELECT count(*) FROM erp_prepayments WHERE source_key = 'legacy:yspb:open:20260930') AS 이관_줄_기대1,
  (SELECT amount FROM erp_prepayments WHERE source_key = 'legacy:yspb:open:20260930') AS 이관_금액_기대9485550,
  (SELECT a.erp_name || ' / ' || v.name FROM erp_prepayments p JOIN erp_vendor_aliases a ON a.id = p.alias_id JOIN vendors v ON v.id = a.vendor_id
    WHERE p.source_key = 'legacy:yspb:open:20260930') AS 붙은_별칭_매출처,
  (SELECT SUM(CASE WHEN p.entry_type = 'deposit' THEN p.amount ELSE -p.amount END) FROM erp_prepayments p JOIN erp_vendor_aliases a ON a.id = p.alias_id
    WHERE p.direction = 'customer' AND a.alias_type = 'customer' AND a.vendor_id = '74a6fdd1-36a4-4b56-a462-0e93347a1564') AS 매출처_잔액_기대9485550;
