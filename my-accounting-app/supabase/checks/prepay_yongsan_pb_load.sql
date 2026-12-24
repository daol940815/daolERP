-- =====================================================
-- prepay_yongsan_pb_load.sql  (드라이런 — 읽기 전용, DB를 바꾸지 않음, 2026-12-15)
-- 하나은행 용산PB센터지점(서민경 센터장님) 선결제 원장 이관 — 사용자 지시(2026-12-15): 2026-11 이전 건만 적용, 11월 이후 건은 사용자가 직접 차감.
--   관리표 이월 19,345,800(25.01.13, 투자상품전략부 최지연 차장님 건 배분) − 사용 22줄(26.01.29 ~ 26.09.10) 9,860,250 = 9월 말 잔액 9,485,550.
--   10월 사용 없음 → 넣을 줄 = 기초 잔액 1줄(2026-09-30, 입금 9,485,550). 12-15 과일선물세트 600,000 은 넣지 않는다.
-- 대상 별칭 = 이름이 하나 · 용산 · PB 인 매출처의 고객 별칭 — 정확히 1개일 때만 넣는다(여럿이면 실행 SQL이 아무것도 넣지 않음).
-- 기대: 대상 별칭 수 1 · 넣을 줄 1 · 이미 들어간 줄 0 · 넣을 합계 9,485,550
-- =====================================================
WITH tgt AS (
  SELECT al.id AS alias_id, al.erp_name, v.name AS vendor_name, v.id AS vendor_id
  FROM erp_vendor_aliases al JOIN vendors v ON v.id = al.vendor_id
  WHERE al.alias_type = 'customer' AND COALESCE(v.status, '') <> 'merged'
    AND v.name ILIKE '%하나%' AND v.name ILIKE '%용산%' AND v.name ILIKE '%PB%'
),
lines(entry_date, entry_type, amount, source_key, memo) AS (
  VALUES
    (DATE '2026-09-30', 'deposit', 9485550, 'legacy:yspb:open:20260930',
     '기초 잔액(이관) — 서민경 센터장님 선결제 관리표 9월 말 잔액. 이월 19,345,800(2025-01-13, 투자상품전략부 최지연 차장님 건 배분) − 사용 22줄 9,860,250(2026-01-29 ~ 2026-09-10). 출처: 사용자 제공 관리표(2026-12-15, 24줄). 11월 이후 사용은 주문 · 원장에서 직접 차감')
)
SELECT
  (SELECT count(*) FROM tgt) AS 대상_별칭_수_기대1,
  (SELECT string_agg(erp_name || ' / ' || vendor_name, ', ') FROM tgt) AS 대상_별칭_매출처,
  (SELECT count(*) FROM lines) AS 넣을_줄_기대1,
  (SELECT count(*) FROM lines l JOIN erp_prepayments p ON p.source_key = l.source_key) AS 이미_들어간_줄_기대0,
  (SELECT SUM(amount) FROM lines) AS 넣을_합계_기대9485550,
  (SELECT SUM(CASE WHEN p.entry_type = 'deposit' THEN p.amount ELSE -p.amount END) FROM erp_prepayments p JOIN tgt USING (alias_id) WHERE p.direction = 'customer') AS 지금_별칭_잔액;
