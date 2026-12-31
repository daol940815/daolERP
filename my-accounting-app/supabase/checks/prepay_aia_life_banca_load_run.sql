-- =====================================================
-- prepay_aia_life_banca_load_run.sql  (실행 — 드라이런 확인 후, 2026-12-31)
-- AIA생명 방카슈랑스팀 — 기존 ERP 선결제 입금 1줄(2026-09-07, 5,000원 · 박재현 차장님 · 기존 주문 mlwWXH5). 지점(부서) 선결제.
-- 매출처 id 는 2026-12-30 조회에서 확인한 값으로 고정: 69d6ba32-7677-47c0-9e68-77405b73016f (AIA생명 방카슈랑스팀)
-- 조건(어긋나면 아무것도 넣지 않는다): 그 매출처가 사용 중이고 이름에 '방카' · 병합 안 된 고객 별칭이 있음 · 같은 기존 주문번호로 들어간 줄이 없음.
-- 원장 줄은 매출처 이름과 같은 고객 별칭(e0365387…)에 붙인다(잔액은 매출처의 별칭 전부 합산). 여러 번 실행해도 같다. 결과는 메시지 탭(NOTICE)과 아래 검증 표로 본다.
-- =====================================================
DO $$
DECLARE vid uuid := '69d6ba32-7677-47c0-9e68-77405b73016f'; aid uuid;
BEGIN
  IF EXISTS (SELECT 1 FROM erp_prepayments WHERE source_key = 'legacy:aialife:dep:mlwWXH5') THEN RAISE NOTICE '이미 들어가 있음 — 아무것도 하지 않음'; RETURN; END IF;
  IF EXISTS (SELECT 1 FROM erp_prepayments WHERE legacy_order_no = 'mlwWXH5') THEN RAISE NOTICE '같은 기존 주문번호로 들어간 줄이 있음 — 넣지 않음(드라이런 결과를 보내 주세요)'; RETURN; END IF;
  IF NOT EXISTS (SELECT 1 FROM vendors WHERE id = vid AND COALESCE(status, '') <> 'merged' AND name ILIKE '%AIA생명%' AND name ILIKE '%방카%') THEN RAISE NOTICE '매출처가 달라짐 — 넣지 않음'; RETURN; END IF;
  -- 드라이런(2026-12-31)에서 확인한 별칭으로 고정 — 이 매출처에는 별칭이 둘('AIA생명 방카슈랑스팀' · '개인 박신형')이라 매출처 이름과 같은 쪽에 붙인다
  SELECT id INTO aid FROM erp_vendor_aliases WHERE id = 'e0365387-a895-478b-8497-421b2cddb45d' AND alias_type = 'customer' AND vendor_id = vid AND merged_into_alias_id IS NULL;
  IF aid IS NULL THEN RAISE NOTICE '고객 별칭이 달라짐 — 넣지 않음(드라이런 결과를 다시 보내 주세요)'; RETURN; END IF;
  INSERT INTO erp_prepayments (direction, alias_id, entry_date, entry_type, amount, source_key, legacy_order_date, legacy_order_no, created_by_name, memo)
  VALUES ('customer', aid, DATE '2026-09-07', 'deposit', 5000, 'legacy:aialife:dep:mlwWXH5', DATE '2026-09-07', 'mlwWXH5', '기존 ERP 이관',
          '기존 ERP 선결제 입금(이관) — 박재현 차장님 · 기존 주문 mlwWXH5. 출처: 사용자 제공(2026-12-31)');
  RAISE NOTICE '넣음: 별칭 %', aid;
END $$;

-- 검증 — 기대: 이관 줄 1 · 금액 5,000 · 붙은 곳 = AIA생명 방카슈랑스팀 · 매출처 지점 잔액 = 실행 전 잔액 + 5,000 (드라이런 시점 206,000 → 211,000. 그사이 선결제를 받거나 썼으면 그만큼 다름)
SELECT
  (SELECT count(*) FROM erp_prepayments WHERE source_key = 'legacy:aialife:dep:mlwWXH5') AS 이관_줄_기대1,
  (SELECT amount FROM erp_prepayments WHERE source_key = 'legacy:aialife:dep:mlwWXH5') AS 이관_금액_기대5000,
  (SELECT a.erp_name || ' / ' || v.name FROM erp_prepayments p JOIN erp_vendor_aliases a ON a.id = p.alias_id JOIN vendors v ON v.id = a.vendor_id
    WHERE p.source_key = 'legacy:aialife:dep:mlwWXH5') AS 붙은_별칭_매출처,
  (SELECT COALESCE(SUM(CASE WHEN p.entry_type = 'deposit' THEN p.amount ELSE -p.amount END), 0) FROM erp_prepayments p JOIN erp_vendor_aliases a ON a.id = p.alias_id
    WHERE p.direction = 'customer' AND p.contact_id IS NULL AND a.alias_type = 'customer' AND a.vendor_id = '69d6ba32-7677-47c0-9e68-77405b73016f') AS 매출처_지점_잔액;
