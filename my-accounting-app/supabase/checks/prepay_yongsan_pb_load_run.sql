-- =====================================================
-- prepay_yongsan_pb_load_run.sql  (실행 — 드라이런 결과 확인 후, 2026-12-15 사용자 지시)
-- 하나은행 용산PB센터지점(서민경 센터장님) 선결제 기초 잔액 1줄(2026-09-30, 9,485,550). 11월 이후 건은 넣지 않는다(사용자가 직접 차감).
-- 대상 별칭이 정확히 1개일 때만 넣는다. source_key 고유라 다시 실행해도 두 번 들어가지 않는다.
-- =====================================================
WITH tgt AS (
  SELECT al.id AS alias_id
  FROM erp_vendor_aliases al JOIN vendors v ON v.id = al.vendor_id
  WHERE al.alias_type = 'customer' AND COALESCE(v.status, '') <> 'merged'
    AND v.name ILIKE '%하나%' AND v.name ILIKE '%용산%' AND v.name ILIKE '%PB%'
),
lines(entry_date, entry_type, amount, source_key, memo) AS (
  VALUES
    (DATE '2026-09-30', 'deposit', 9485550, 'legacy:yspb:open:20260930',
     '기초 잔액(이관) — 서민경 센터장님 선결제 관리표 9월 말 잔액. 이월 19,345,800(2025-01-13, 투자상품전략부 최지연 차장님 건 배분) − 사용 22줄 9,860,250(2026-01-29 ~ 2026-09-10). 출처: 사용자 제공 관리표(2026-12-15, 24줄). 11월 이후 사용은 주문 · 원장에서 직접 차감')
)
INSERT INTO erp_prepayments (direction, alias_id, entry_date, entry_type, amount, source_key, memo)
SELECT 'customer', tgt.alias_id, l.entry_date, l.entry_type, l.amount, l.source_key, l.memo
FROM lines l CROSS JOIN tgt
WHERE (SELECT count(*) FROM tgt) = 1
ON CONFLICT (source_key) DO NOTHING;

-- 검증 — 기대: 이관 줄 1 · 이관 금액 9,485,550 · 별칭 잔액 = 이관 전 별칭 잔액 + 9,485,550
SELECT
  (SELECT count(*) FROM erp_prepayments WHERE source_key = 'legacy:yspb:open:20260930') AS 이관_줄_기대1,
  (SELECT amount FROM erp_prepayments WHERE source_key = 'legacy:yspb:open:20260930') AS 이관_금액_기대9485550,
  (SELECT a.erp_name || ' / ' || v.name FROM erp_prepayments p JOIN erp_vendor_aliases a ON a.id = p.alias_id JOIN vendors v ON v.id = a.vendor_id
    WHERE p.source_key = 'legacy:yspb:open:20260930') AS 붙은_별칭_매출처,
  (SELECT SUM(CASE WHEN p.entry_type = 'deposit' THEN p.amount ELSE -p.amount END) FROM erp_prepayments p
    WHERE p.direction = 'customer' AND p.alias_id = (SELECT alias_id FROM erp_prepayments WHERE source_key = 'legacy:yspb:open:20260930')) AS 별칭_잔액;
