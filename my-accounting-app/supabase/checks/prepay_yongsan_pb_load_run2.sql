-- =====================================================
-- prepay_yongsan_pb_load_run2.sql  (실행 — 2026-12-15, 처음 실행 SQL이 아무것도 넣지 못했을 때)
-- 하나은행 용산PB센터지점 선결제 기초 잔액 1줄(2026-09-30, 9,485,550). 11월 이후 건은 넣지 않는다(사용자가 직접 차감).
-- 처음 SQL과 다른 점: 별칭이 여럿(병합된 별칭 포함)이어도 넣는다 —
--   매출처가 정확히 1개일 때, 그 매출처의 병합되지 않은 고객 별칭 중 가장 먼저 만든 것에 붙인다(화면 잔액은 매출처의 별칭 전부를 합산하므로 어느 별칭이든 같다).
--   고객 별칭이 하나도 없으면 매출처 이름으로 별칭을 만든다(주문 저장이 하는 것과 같은 방식).
-- 이미 들어가 있으면 아무것도 하지 않는다(source_key 고유). 결과는 아래 검증 SELECT 와 NOTICE(메시지 탭)로 본다.
-- =====================================================
DO $$
DECLARE
  n_vendor int; vid uuid; vname text; aid uuid;
BEGIN
  IF EXISTS (SELECT 1 FROM erp_prepayments WHERE source_key = 'legacy:yspb:open:20260930') THEN
    RAISE NOTICE '이미 들어가 있음 — 아무것도 하지 않음'; RETURN;
  END IF;
  SELECT count(*) INTO n_vendor FROM vendors
   WHERE COALESCE(status, '') <> 'merged' AND name ILIKE '%하나%' AND name ILIKE '%용산%' AND (name ILIKE '%PB%' OR name ILIKE '%피비%');
  IF n_vendor <> 1 THEN
    RAISE NOTICE '매출처 후보가 %개 — 1개가 아니라 넣지 않음(진단 SQL 결과를 보내 주세요)', n_vendor; RETURN;
  END IF;
  SELECT id, name INTO vid, vname FROM vendors
   WHERE COALESCE(status, '') <> 'merged' AND name ILIKE '%하나%' AND name ILIKE '%용산%' AND (name ILIKE '%PB%' OR name ILIKE '%피비%');
  SELECT id INTO aid FROM erp_vendor_aliases
   WHERE alias_type = 'customer' AND vendor_id = vid AND merged_into_alias_id IS NULL ORDER BY created_at LIMIT 1;
  IF aid IS NULL THEN
    IF EXISTS (SELECT 1 FROM erp_vendor_aliases WHERE alias_type = 'customer' AND erp_name = vname AND vendor_id IS NOT NULL AND vendor_id <> vid) THEN
      RAISE NOTICE '매출처 이름과 같은 별칭이 다른 매출처에 연결돼 있어 넣지 않음'; RETURN;
    END IF;
    INSERT INTO erp_vendor_aliases (alias_type, erp_name, vendor_id) VALUES ('customer', vname, vid)
    ON CONFLICT (alias_type, erp_name) DO UPDATE SET vendor_id = vid
    RETURNING id INTO aid;
    RAISE NOTICE '고객 별칭을 새로 만듦: %', vname;
  END IF;
  INSERT INTO erp_prepayments (direction, alias_id, entry_date, entry_type, amount, source_key, memo)
  VALUES ('customer', aid, DATE '2026-09-30', 'deposit', 9485550, 'legacy:yspb:open:20260930',
    '기초 잔액(이관) — 서민경 센터장님 선결제 관리표 9월 말 잔액. 이월 19,345,800(2025-01-13, 투자상품전략부 최지연 차장님 건 배분) − 사용 22줄 9,860,250(2026-01-29 ~ 2026-09-10). 출처: 사용자 제공 관리표(2026-12-15, 24줄). 11월 이후 사용은 주문 · 원장에서 직접 차감');
  RAISE NOTICE '넣음: % / 별칭 %', vname, aid;
END $$;

-- 검증 — 기대: 이관 줄 1 · 금액 9,485,550 · 매출처 선결제 잔액 = 이전 잔액 + 9,485,550
SELECT
  (SELECT count(*) FROM erp_prepayments WHERE source_key = 'legacy:yspb:open:20260930') AS 이관_줄_기대1,
  (SELECT amount FROM erp_prepayments WHERE source_key = 'legacy:yspb:open:20260930') AS 이관_금액_기대9485550,
  (SELECT a.erp_name || ' / ' || v.name FROM erp_prepayments p JOIN erp_vendor_aliases a ON a.id = p.alias_id JOIN vendors v ON v.id = a.vendor_id
    WHERE p.source_key = 'legacy:yspb:open:20260930') AS 붙은_별칭_매출처,
  (SELECT SUM(CASE WHEN p.entry_type = 'deposit' THEN p.amount ELSE -p.amount END) FROM erp_prepayments p JOIN erp_vendor_aliases a ON a.id = p.alias_id
    WHERE p.direction = 'customer' AND a.alias_type = 'customer'
      AND a.vendor_id = (SELECT a2.vendor_id FROM erp_prepayments p2 JOIN erp_vendor_aliases a2 ON a2.id = p2.alias_id WHERE p2.source_key = 'legacy:yspb:open:20260930')) AS 매출처_선결제_잔액;
