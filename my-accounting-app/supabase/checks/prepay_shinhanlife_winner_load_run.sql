-- =====================================================
-- prepay_shinhanlife_winner_load_run.sql  (실행 — 드라이런 확인 후, 2026-12-17)
-- 신한라이프 위너지점 선결제 기초 잔액 1줄(2026-09-30, 입금 101,000) — 이전 ERP 관리 잔액.
-- 사용 중인 매출처가 정확히 1곳일 때만, 그 매출처의 병합되지 않은 가장 오래된 고객 별칭에 붙인다(화면 잔액은 매출처의 별칭 전부 합산).
-- 고객 별칭이 없으면 매출처 이름으로 만든다. 이미 들어가 있으면 아무것도 하지 않는다. 결과는 메시지 탭(NOTICE)과 아래 검증 표로 본다.
-- =====================================================
DO $$
DECLARE n int; vid uuid; vname text; aid uuid;
BEGIN
  IF EXISTS (SELECT 1 FROM erp_prepayments WHERE source_key = 'legacy:shlwinner:open:20260930') THEN RAISE NOTICE '이미 들어가 있음 — 아무것도 하지 않음'; RETURN; END IF;
  SELECT count(*) INTO n FROM vendors WHERE COALESCE(status, '') <> 'merged' AND name ILIKE '%신한라이프%' AND name ILIKE '%위너%';
  IF n <> 1 THEN RAISE NOTICE '사용 중인 매출처 후보가 %곳 — 1곳이 아니라 넣지 않음(드라이런 결과를 보내 주세요)', n; RETURN; END IF;
  SELECT id, name INTO vid, vname FROM vendors WHERE COALESCE(status, '') <> 'merged' AND name ILIKE '%신한라이프%' AND name ILIKE '%위너%';
  SELECT id INTO aid FROM erp_vendor_aliases WHERE alias_type = 'customer' AND vendor_id = vid AND merged_into_alias_id IS NULL ORDER BY created_at LIMIT 1;
  IF aid IS NULL THEN
    IF EXISTS (SELECT 1 FROM erp_vendor_aliases WHERE alias_type = 'customer' AND erp_name = vname AND vendor_id IS NOT NULL AND vendor_id <> vid) THEN
      RAISE NOTICE '매출처 이름과 같은 별칭이 다른 매출처에 연결돼 있어 넣지 않음'; RETURN;
    END IF;
    INSERT INTO erp_vendor_aliases (alias_type, erp_name, vendor_id) VALUES ('customer', vname, vid)
    ON CONFLICT (alias_type, erp_name) DO UPDATE SET vendor_id = vid RETURNING id INTO aid;
    RAISE NOTICE '고객 별칭을 새로 만듦: %', vname;
  END IF;
  INSERT INTO erp_prepayments (direction, alias_id, entry_date, entry_type, amount, source_key, memo)
  VALUES ('customer', aid, DATE '2026-09-30', 'deposit', 101000, 'legacy:shlwinner:open:20260930',
    '기초 잔액(이관) — 이전 ERP에서 관리하던 선결제 잔액. 출처: 사용자 제공(2026-12-17). 이후 사용은 주문 · 원장에서 차감');
  RAISE NOTICE '넣음: % / 별칭 %', vname, aid;
END $$;

-- 검증 — 기대: 이관 줄 1 · 금액 101,000 · 붙은 곳 = 신한라이프 위너지점 · 매출처 잔액 = 이전 잔액 + 101,000
SELECT
  (SELECT count(*) FROM erp_prepayments WHERE source_key = 'legacy:shlwinner:open:20260930') AS 이관_줄_기대1,
  (SELECT amount FROM erp_prepayments WHERE source_key = 'legacy:shlwinner:open:20260930') AS 이관_금액_기대101000,
  (SELECT a.erp_name || ' / ' || v.name FROM erp_prepayments p JOIN erp_vendor_aliases a ON a.id = p.alias_id JOIN vendors v ON v.id = a.vendor_id
    WHERE p.source_key = 'legacy:shlwinner:open:20260930') AS 붙은_별칭_매출처,
  (SELECT SUM(CASE WHEN p.entry_type = 'deposit' THEN p.amount ELSE -p.amount END) FROM erp_prepayments p JOIN erp_vendor_aliases a ON a.id = p.alias_id
    WHERE p.direction = 'customer' AND a.alias_type = 'customer'
      AND a.vendor_id = (SELECT a2.vendor_id FROM erp_prepayments p2 JOIN erp_vendor_aliases a2 ON a2.id = p2.alias_id WHERE p2.source_key = 'legacy:shlwinner:open:20260930')) AS 매출처_선결제_잔액;
