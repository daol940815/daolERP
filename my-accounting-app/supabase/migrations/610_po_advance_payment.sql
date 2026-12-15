-- =====================================================
-- 610_po_advance_payment.sql  (매입처 허브 트랙 — 발주서 표 erp_purchase_orders 는 주문시스템 트랙 507)
-- 발주서에 '선입금 후출고' 표시 (2026-12-15 사용자 요청)
--
-- 배경: 매입처 정산유형(608, 월정산 / 일정산) 분류가 시간이 걸린다. 그래서 먼저 발주할 때
--   "이 발주는 입금해야 출고된다(선입금 후출고)"를 체크해 두고, 체크한 매입처가 아직 월정산이면
--   일정산으로 저장할지 묻는다(화면에서 확인 창 — 매입처 저장은 매입처 관리 API, 거래처 관리 수정 권한).
-- 발주서 한 장의 성질로 저장한다 — 매입처 정산유형이 나중에 바뀌어도 그 발주 당시 판단은 남는다.
-- 미적용 환경: 화면 체크는 저장되지 않고(서버가 칸이 없으면 빼고 저장) 발주는 정상 진행.
-- =====================================================

ALTER TABLE erp_purchase_orders
  ADD COLUMN IF NOT EXISTS advance_payment BOOLEAN NOT NULL DEFAULT false;

COMMENT ON COLUMN erp_purchase_orders.advance_payment IS
  '선입금 후출고 발주(입금해야 출고) — 발주서 만들 때 체크. 610';

-- 검증 — 칸이 생겼는지(기존 발주서는 전부 false)
SELECT advance_payment, COUNT(*) FROM erp_purchase_orders GROUP BY advance_payment;
