-- =====================================================
-- 608_vendor_settlement_type.sql  (매입처 허브 트랙)
-- 매입처 정산유형 — 월정산 / 일정산(선입금 후출고) (2026-12-09 사용자 요청)
--
-- 배경: 결제방식은 019부터 ERP 매입 별칭(erp_vendor_aliases.payment_term: monthly | advance)에만 있었다.
--   별칭 단위라 한 매입처의 별칭끼리 달라질 수 있고, 매입 별칭 466개 중 advance는 1개뿐이라 사실상 쓰이지 않았다.
-- 정산유형은 매입처(vendors)의 성질이므로 vendors에 둔다:
--   monthly = 월정산(월말 계산서 → 익월 지급) / advance = 일정산(입금해야 출고, 선입금 후출고)
-- 별칭의 payment_term은 다른 화면(ERP 매입 정산 /reports/erp-payables)이 아직 읽으므로 지우지 않는다 —
--   매입처 관리에서 정산유형을 바꾸면 그 매입처의 매입 별칭 payment_term도 함께 맞춘다(API).
-- 이 파일은 칼럼 추가 + 별칭에서 옮겨 오기(advance 별칭이 하나라도 있는 매입처 → advance) + 별칭 맞추기 + 검증.
-- =====================================================

ALTER TABLE vendors
  ADD COLUMN IF NOT EXISTS settlement_type TEXT NOT NULL DEFAULT 'monthly';

DO $$ BEGIN
  ALTER TABLE vendors ADD CONSTRAINT vendors_settlement_type_check
    CHECK (settlement_type IN ('monthly', 'advance'));
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

COMMENT ON COLUMN vendors.settlement_type IS
  '매입 정산유형: monthly 월정산 / advance 일정산(선입금 후출고). 608, 매입처 관리에서 지정';

-- 별칭에서 옮겨 오기
UPDATE vendors v SET settlement_type = 'advance'
WHERE v.settlement_type = 'monthly'
  AND EXISTS (SELECT 1 FROM erp_vendor_aliases a
              WHERE a.vendor_id = v.id AND a.alias_type = 'purchase' AND a.payment_term = 'advance');

-- 별칭 결제방식을 매입처 정산유형에 맞춘다 — 발주 화면 · ERP 매입 정산 화면이 별칭 값을 읽으므로 한 매입처 안에서 어긋나지 않게
-- (2026-12-09 드라이런: 매입 별칭 466개 중 advance 1개, 별칭끼리 섞인 매입처 1곳)
UPDATE erp_vendor_aliases a SET payment_term = v.settlement_type
FROM vendors v
WHERE a.vendor_id = v.id AND a.alias_type = 'purchase'
  AND a.payment_term IS DISTINCT FROM v.settlement_type;

-- 검증 — 기대: advance 1곳(온라인, 별칭 '인터넷'), 나머지 monthly / 별칭과 매입처가 어긋난 행 0
SELECT settlement_type, COUNT(*) FROM vendors GROUP BY settlement_type ORDER BY 1;
SELECT v.name, v.settlement_type, a.erp_name, a.payment_term
FROM vendors v JOIN erp_vendor_aliases a ON a.vendor_id = v.id AND a.alias_type = 'purchase'
WHERE v.settlement_type = 'advance' OR a.payment_term = 'advance';
SELECT COUNT(*) AS 어긋난_별칭
FROM erp_vendor_aliases a JOIN vendors v ON v.id = a.vendor_id
WHERE a.alias_type = 'purchase' AND a.payment_term IS DISTINCT FROM v.settlement_type;
