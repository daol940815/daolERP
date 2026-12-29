-- =====================================================
-- prepay_personal_shinhyeyoung_load_run.sql  (실행 — 드라이런 확인 후, 2026-12-29)
-- 하나은행 삼성도심공항센터지점 신혜영 차장님 — 고객 개인 선결제 잔액 1줄(2026-10-29, 입금 204,000).
-- 조건(하나라도 어긋나면 아무것도 넣지 않는다): 이름에 '삼성도심공항'이 들어간 사용 중 매출처가 정확히 1곳 · 그 매출처에 소속 이력이 있는 '신혜영'(병합 안 된 인물)이 정확히 1명.
-- 원장 줄은 그 매출처의 병합되지 않은 가장 오래된 고객 별칭에 붙이고 contact_id 로 주인을 적는다(개인 잔액은 contact_id 로 합산 — 지점 잔액에는 들어가지 않는다).
-- 이미 들어가 있으면 아무것도 하지 않는다. 결과는 메시지 탭(NOTICE)과 아래 검증 표로 본다.
-- =====================================================
DO $$
DECLARE n int; vid uuid; vname text; cid uuid; aid uuid;
BEGIN
  IF EXISTS (SELECT 1 FROM erp_prepayments WHERE source_key = 'legacy:personal:shinhyeyoung:open:20261029') THEN RAISE NOTICE '이미 들어가 있음 — 아무것도 하지 않음'; RETURN; END IF;
  SELECT count(*) INTO n FROM vendors WHERE COALESCE(status, '') <> 'merged' AND name ILIKE '%삼성도심공항%';
  IF n <> 1 THEN RAISE NOTICE '사용 중인 매출처 후보가 %곳 — 1곳이 아니라 넣지 않음(드라이런 결과를 보내 주세요)', n; RETURN; END IF;
  SELECT id, name INTO vid, vname FROM vendors WHERE COALESCE(status, '') <> 'merged' AND name ILIKE '%삼성도심공항%';
  SELECT count(*) INTO n FROM contacts c WHERE c.name = '신혜영' AND c.merged_into_id IS NULL
    AND EXISTS (SELECT 1 FROM contact_assignments ca WHERE ca.contact_id = c.id AND ca.vendor_id = vid);
  IF n <> 1 THEN RAISE NOTICE '이 지점 소속 신혜영 후보가 %명 — 1명이 아니라 넣지 않음(드라이런 결과를 보내 주세요)', n; RETURN; END IF;
  SELECT c.id INTO cid FROM contacts c WHERE c.name = '신혜영' AND c.merged_into_id IS NULL
    AND EXISTS (SELECT 1 FROM contact_assignments ca WHERE ca.contact_id = c.id AND ca.vendor_id = vid);
  SELECT id INTO aid FROM erp_vendor_aliases WHERE alias_type = 'customer' AND vendor_id = vid AND merged_into_alias_id IS NULL ORDER BY created_at LIMIT 1;
  IF aid IS NULL THEN RAISE NOTICE '이 매출처에 고객 별칭이 없어 넣지 않음(드라이런 결과를 보내 주세요)'; RETURN; END IF;
  INSERT INTO erp_prepayments (direction, alias_id, contact_id, entry_date, entry_type, amount, source_key, memo)
  VALUES ('customer', aid, cid, DATE '2026-10-29', 'deposit', 204000, 'legacy:personal:shinhyeyoung:open:20261029',
    '[고객 개인 선결제] 기초 잔액(소급) — 2026-10-29 기준 개인 선결제 잔액. 출처: 사용자 제공(2026-12-29). 이후 사용은 주문 상세 › 선결제 사용에서 차감');
  RAISE NOTICE '넣음: % / 고객 % / 별칭 %', vname, cid, aid;
END $$;

-- 검증 — 기대: 이관 줄 1 · 금액 204,000 · 주인 = 신혜영 · 붙은 지점 = 하나은행 삼성도심공항센터지점 · 개인 잔액 = 이전 개인 잔액 + 204,000 · 지점 잔액은 실행 전과 같음
SELECT
  (SELECT count(*) FROM erp_prepayments WHERE source_key = 'legacy:personal:shinhyeyoung:open:20261029') AS 이관_줄_기대1,
  (SELECT amount FROM erp_prepayments WHERE source_key = 'legacy:personal:shinhyeyoung:open:20261029') AS 이관_금액_기대204000,
  (SELECT c.name || ' / ' || v.name FROM erp_prepayments p JOIN contacts c ON c.id = p.contact_id JOIN erp_vendor_aliases a ON a.id = p.alias_id JOIN vendors v ON v.id = a.vendor_id
    WHERE p.source_key = 'legacy:personal:shinhyeyoung:open:20261029') AS 주인_지점,
  (SELECT SUM(CASE WHEN p.entry_type = 'deposit' THEN p.amount ELSE -p.amount END) FROM erp_prepayments p
    WHERE p.direction = 'customer' AND p.contact_id = (SELECT contact_id FROM erp_prepayments WHERE source_key = 'legacy:personal:shinhyeyoung:open:20261029')) AS 고객_개인_잔액,
  (SELECT COALESCE(SUM(CASE WHEN p.entry_type = 'deposit' THEN p.amount ELSE -p.amount END), 0) FROM erp_prepayments p JOIN erp_vendor_aliases a ON a.id = p.alias_id
    WHERE p.direction = 'customer' AND p.contact_id IS NULL AND a.alias_type = 'customer'
      AND a.vendor_id = (SELECT a2.vendor_id FROM erp_prepayments p2 JOIN erp_vendor_aliases a2 ON a2.id = p2.alias_id WHERE p2.source_key = 'legacy:personal:shinhyeyoung:open:20261029')) AS 지점_잔액_실행전과_같아야함;
