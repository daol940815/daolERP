-- =====================================================
-- 1317_prepay_cross_use.sql  (결제처리 트랙 — docs/payment-track.md)
-- 선결제 — 다른 부서 잔액으로 사용  (2026-12-08 사용자 승인, 시안 docs/mockups/선결제_다른부서잔액사용_시안.html)
--
-- A업체 B부서가 낸 선결제를 부서끼리 협의해 A업체 C부서 주문에 쓰는 경우.
-- 차감 줄은 잔액을 낸 쪽(B부서) 원장에 kind = 'cross_use' 로 남기고(order_id = C부서 주문), 수금 매칭은 C부서 주문에 붙는다.
-- 잔액을 C부서로 옮기지 않는다 — 잔액 계산(원장 줄의 매출처 기준)은 그대로다.
--   used_for_vendor_id = 그 주문의 매출처(C부서) · agree_note = 협의 내용(필수). kind · created_by · created_by_name 칸은 1314에서 만들었다.
-- 매출 · 계산서 · 분개는 바뀌지 않는다. 재실행 안전.
-- =====================================================

ALTER TABLE erp_prepayments ADD COLUMN IF NOT EXISTS kind               TEXT;   -- 1314 미적용 환경 대비(있으면 건너뜀)
ALTER TABLE erp_prepayments ADD COLUMN IF NOT EXISTS created_by         UUID;
ALTER TABLE erp_prepayments ADD COLUMN IF NOT EXISTS created_by_name    TEXT;
ALTER TABLE erp_prepayments ADD COLUMN IF NOT EXISTS used_for_vendor_id UUID;
ALTER TABLE erp_prepayments ADD COLUMN IF NOT EXISTS agree_note         TEXT;

COMMENT ON COLUMN erp_prepayments.used_for_vendor_id IS '다른 부서 사용(1317, kind = cross_use) — 이 잔액으로 결제한 주문의 매출처';
COMMENT ON COLUMN erp_prepayments.agree_note         IS '다른 부서 사용(1317) — 협의 내용(누구와 협의했는지)';

-- ── 검증 ─────────────────────────────────────
SELECT (SELECT count(*) FROM information_schema.columns WHERE table_name = 'erp_prepayments' AND column_name IN ('used_for_vendor_id', 'agree_note')) AS cols_added,   -- 기대 2
       (SELECT count(*) FROM erp_prepayments WHERE kind = 'cross_use') AS cross_rows;                                                                                   -- 기대 0
