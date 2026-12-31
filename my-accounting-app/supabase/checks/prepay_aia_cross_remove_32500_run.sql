-- =====================================================
-- prepay_aia_cross_remove_32500_run.sql  (실행, 2026-12-31 사용자 지시 "32,500원 사용내역은 다시 빼줘")
-- AIA프리미어파트너스 영업운영팀 선결제 원장에서 2026-09-15 다른 부서 사용 32,500원(기존 주문 dD_sHf_ · 리쿠르팅지원팀) 줄 1개를 지운다.
--   2026-12-30 에 넣은 이관 3줄 중 하나(source_key legacy:aia:use:dD_sHf_). 입금 150,500 · 사용 118,000 줄은 그대로.
--   지운 뒤 영업운영팀 잔액 = 150,500 − 118,000 = 32,500.
-- 지우기 전에 이력(erp_prepayment_logs, action 'delete')을 남긴다. 줄이 정확히 1개 · 금액 32,500 · 차감일 때만 지운다. 여러 번 실행해도 같다.
-- =====================================================
DO $$
DECLARE r erp_prepayments%ROWTYPE; n int;
BEGIN
  SELECT count(*) INTO n FROM erp_prepayments WHERE source_key = 'legacy:aia:use:dD_sHf_';
  IF n = 0 THEN RAISE NOTICE '이미 지워짐 — 아무것도 하지 않음'; RETURN; END IF;
  SELECT * INTO r FROM erp_prepayments WHERE source_key = 'legacy:aia:use:dD_sHf_';
  IF r.amount <> 32500 OR r.entry_type <> 'deduction' THEN RAISE NOTICE '줄 내용이 다름(금액 % · 구분 %) — 지우지 않음', r.amount, r.entry_type; RETURN; END IF;
  INSERT INTO erp_prepayment_logs (prepayment_id, action, vendor_id, alias_id, entry_date, amount, legacy_order_date, legacy_order_no, memo, reason_code, reason_text, employee_name)
  VALUES (r.id, 'delete', (SELECT vendor_id FROM erp_vendor_aliases WHERE id = r.alias_id), r.alias_id, r.entry_date, r.amount, r.legacy_order_date, r.legacy_order_no, r.memo,
          'etc', '사용자 지시(2026-12-31) — 이관 내역에서 32,500원 사용분 제외', '기존 ERP 이관');
  DELETE FROM erp_prepayments WHERE id = r.id;
  RAISE NOTICE '지움: % % %원', r.entry_date, r.legacy_order_no, r.amount;
END $$;

-- 검증 — 기대: 이관 줄 2 · 입금 150,500 · 사용 118,000 · 지운 줄 0 · 삭제 이력 1 · 영업운영팀 잔액 32,500
SELECT
  (SELECT count(*) FROM erp_prepayments WHERE source_key LIKE 'legacy:aia:%') AS 이관_줄_기대2,
  (SELECT COALESCE(SUM(amount), 0) FROM erp_prepayments WHERE source_key LIKE 'legacy:aia:%' AND entry_type = 'deposit') AS 입금_기대150500,
  (SELECT COALESCE(SUM(amount), 0) FROM erp_prepayments WHERE source_key LIKE 'legacy:aia:%' AND entry_type = 'deduction') AS 사용_기대118000,
  (SELECT count(*) FROM erp_prepayments WHERE source_key = 'legacy:aia:use:dD_sHf_') AS 지운_줄_기대0,
  (SELECT count(*) FROM erp_prepayment_logs WHERE action = 'delete' AND legacy_order_no = 'dD_sHf_') AS 삭제_이력_기대1,
  (SELECT COALESCE(SUM(CASE WHEN p.entry_type = 'deposit' THEN p.amount ELSE -p.amount END), 0) FROM erp_prepayments p JOIN erp_vendor_aliases a ON a.id = p.alias_id
    WHERE p.direction = 'customer' AND p.contact_id IS NULL AND a.alias_type = 'customer' AND a.vendor_id = '1b5a2589-628e-4c26-a3a6-88851bc5e1d1') AS 영업운영팀_잔액_기대32500;
