-- =====================================================
-- prepay_aia_cross_load_run.sql  (실행 — 드라이런 확인 후, 2026-12-30)
-- AIA프리미어파트너스 — 기존 ERP 선결제 내역 3줄을 영업운영팀 선결제 원장에 넣는다(사용자 요청 2026-12-30).
--   입금 2026-09-03 150,500 (김현아 차장님 · 기존 주문 8rZagA6)
--   다른 부서 사용 2026-09-15 118,000 (리쿠르팅지원팀 백승근 팀장님 · JyhZXD9) · 32,500 (dD_sHf_)   → 잔액 0
-- 드라이런(2026-12-30)에서 확인한 id 를 고정해 쓴다:
--   영업운영팀 1b5a2589-628e-4c26-a3a6-88851bc5e1d1 (별칭 6b659708-9c9c-4d21-9340-da6ead57bc1a) · 리쿠르팅지원팀 6bdd1ff9-dac0-472d-92ad-d6d14484e4ab — 같은 업체(AIA프리미어파트너스) · 같은 청구처
-- 기존 ERP 주문이라 새 ERP 주문 연결 · 수금 매칭은 만들지 않는다(미수 영향 없음). 지점(부서) 선결제 — 고객 개인 선결제 아님.
-- 조건이 어긋나면 아무것도 넣지 않는다. 여러 번 실행해도 같다(source_key 로 중복 방지). 결과는 메시지 탭(NOTICE)과 아래 검증 표로 본다.
-- =====================================================
DO $$
DECLARE
  src uuid := '1b5a2589-628e-4c26-a3a6-88851bc5e1d1'; dst uuid := '6bdd1ff9-dac0-472d-92ad-d6d14484e4ab'; aid uuid := '6b659708-9c9c-4d21-9340-da6ead57bc1a';
  n int;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM vendors WHERE id = src AND COALESCE(status, '') <> 'merged' AND name ILIKE '%영업운영%') THEN RAISE NOTICE '영업운영팀 매출처가 달라짐 — 넣지 않음'; RETURN; END IF;
  IF NOT EXISTS (SELECT 1 FROM vendors WHERE id = dst AND COALESCE(status, '') <> 'merged' AND name ILIKE '%리쿠르팅%') THEN RAISE NOTICE '리쿠르팅지원팀 매출처가 달라짐 — 넣지 않음'; RETURN; END IF;
  IF NOT EXISTS (SELECT 1 FROM erp_vendor_aliases WHERE id = aid AND alias_type = 'customer' AND vendor_id = src AND merged_into_alias_id IS NULL) THEN RAISE NOTICE '영업운영팀 고객 별칭이 달라짐 — 넣지 않음'; RETURN; END IF;
  IF (SELECT group_id FROM vendors WHERE id = src) IS DISTINCT FROM (SELECT group_id FROM vendors WHERE id = dst) THEN RAISE NOTICE '두 부서의 업체가 다름 — 넣지 않음'; RETURN; END IF;

  INSERT INTO erp_prepayments (direction, alias_id, entry_date, entry_type, amount, source_key, legacy_order_date, legacy_order_no, created_by_name, memo)
  VALUES ('customer', aid, DATE '2026-09-03', 'deposit', 150500, 'legacy:aia:dep:8rZagA6', DATE '2026-09-03', '8rZagA6', '기존 ERP 이관',
          '기존 ERP 선결제 입금(이관) — 김현아 차장님 · 기존 주문 8rZagA6. 출처: 사용자 제공(2026-12-30)')
  ON CONFLICT (source_key) DO NOTHING;

  INSERT INTO erp_prepayments (direction, alias_id, entry_date, entry_type, amount, source_key, kind, used_for_vendor_id, agree_note, legacy_order_date, legacy_order_no, created_by_name, memo)
  VALUES
    ('customer', aid, DATE '2026-09-15', 'deduction', 118000, 'legacy:aia:use:JyhZXD9', 'cross_use', dst, '기존 ERP 내역 이관 — 영업운영팀 잔액을 리쿠르팅지원팀이 사용', DATE '2026-09-15', 'JyhZXD9', '기존 ERP 이관',
     '[다른 부서 사용] AIA프리미어파트너스 리쿠르팅지원팀 기존 주문 JyhZXD9 결제 · 백승근 팀장님 · 협의: 기존 ERP 내역 이관(영업운영팀 잔액을 리쿠르팅지원팀이 사용)'),
    ('customer', aid, DATE '2026-09-15', 'deduction', 32500, 'legacy:aia:use:dD_sHf_', 'cross_use', dst, '기존 ERP 내역 이관 — 영업운영팀 잔액을 리쿠르팅지원팀이 사용', DATE '2026-09-15', 'dD_sHf_', '기존 ERP 이관',
     '[다른 부서 사용] AIA프리미어파트너스 리쿠르팅지원팀 기존 주문 dD_sHf_ 결제 · 백승근 팀장님 · 협의: 기존 ERP 내역 이관(영업운영팀 잔액을 리쿠르팅지원팀이 사용)')
  ON CONFLICT (source_key) DO NOTHING;

  SELECT count(*) INTO n FROM erp_prepayments WHERE source_key LIKE 'legacy:aia:%';
  RAISE NOTICE '이관 줄 % (기대 3)', n;
END $$;

-- 검증 — 기대: 이관 줄 3 · 입금 150,500 · 사용 150,500 · 다른 부서 사용 2줄(사용한 곳 = 리쿠르팅지원팀) · 영업운영팀 지점 잔액 0 · 리쿠르팅지원팀 원장 줄 0(실행 전과 같음)
SELECT
  (SELECT count(*) FROM erp_prepayments WHERE source_key LIKE 'legacy:aia:%') AS 이관_줄_기대3,
  (SELECT COALESCE(SUM(amount), 0) FROM erp_prepayments WHERE source_key LIKE 'legacy:aia:%' AND entry_type = 'deposit') AS 입금_기대150500,
  (SELECT COALESCE(SUM(amount), 0) FROM erp_prepayments WHERE source_key LIKE 'legacy:aia:%' AND entry_type = 'deduction') AS 사용_기대150500,
  (SELECT count(*) || '줄 · ' || COALESCE(min(v.name), '') FROM erp_prepayments p LEFT JOIN vendors v ON v.id = p.used_for_vendor_id
    WHERE p.source_key LIKE 'legacy:aia:use:%' AND p.kind = 'cross_use') AS 다른부서사용_기대2줄_리쿠르팅지원팀,
  (SELECT COALESCE(SUM(CASE WHEN p.entry_type = 'deposit' THEN p.amount ELSE -p.amount END), 0) FROM erp_prepayments p JOIN erp_vendor_aliases a ON a.id = p.alias_id
    WHERE p.direction = 'customer' AND p.contact_id IS NULL AND a.alias_type = 'customer' AND a.vendor_id = '1b5a2589-628e-4c26-a3a6-88851bc5e1d1') AS 영업운영팀_잔액_기대0,
  (SELECT count(*) FROM erp_prepayments p JOIN erp_vendor_aliases a ON a.id = p.alias_id
    WHERE p.direction = 'customer' AND a.alias_type = 'customer' AND a.vendor_id = '6bdd1ff9-dac0-472d-92ad-d6d14484e4ab') AS 리쿠르팅지원팀_원장줄_기대0;
