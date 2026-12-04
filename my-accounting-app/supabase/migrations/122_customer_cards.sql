-- =====================================================
-- 122_customer_cards.sql
-- 고객 카드 목록 · 계산서 이메일 · 카드 정보 보기 권한 — 사용자 결정 2026-12-04
-- (시안 docs/mockups/카드_이메일_재정립_시안.html, 기록 docs/customer-management-track.md)
--
-- 배경: 카드번호가 세 군데(매출처의 가려진 번호 · 상담일지 결제정보 · 결제 기록 뒤 4자리)에 따로 있고 서로 이어지지 않았다.
--   카드를 매출처 관리 한 곳에서 등록 · 수정하고, 상담일지 · 주문 · 결제 기록에서는 저장된 카드를 골라 쓴다.
-- 저장: 카드번호 전체(16자리) · 유효기간은 앱 서버에서 암호화한 글자만 넣는다(AES-256-GCM, 키는 서버 환경변수 PAYMENT_ENC_KEY —
--   상담일지 결제정보와 같은 방식). DB에는 평문이 없다. 가려진 번호(앞 6 · 뒤 4)는 평문 — 목록 표시 · 카드매출 대조 · 중복 확인용.
--   보안코드(CVC)는 칸을 두지 않는다(저장 금지).
-- 카드는 지점(vendor_id) 또는 고객(contact_id) 중 한 곳에 붙는다. 고객 카드는 고객이 지점을 옮겨도 따라간다.
-- 원본(card_sales · 주문 · 상담)은 건드리지 않는다. 재실행 안전.
-- =====================================================

-- ── 1) 고객 카드 ─────────────────────────────────────
CREATE TABLE IF NOT EXISTS customer_cards (
  id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  vendor_id       UUID REFERENCES vendors(id)  ON DELETE CASCADE,   -- 지점 카드(법인 · 지점 공용)
  contact_id      UUID REFERENCES contacts(id) ON DELETE CASCADE,   -- 고객 개인 카드
  card_key        TEXT NOT NULL,          -- 대조 키 '앞6|뒤4' (lib/card-number.ts cardNumberKey)
  card_masked     TEXT NOT NULL,          -- 표시용 가려진 번호 (예: 9410-61**-****-7071)
  number_enc      TEXT,                   -- 전체 번호 암호문 (없으면 가려진 번호만 아는 카드)
  expiry_enc      TEXT,                   -- 유효기간(MM/YY) 암호문
  label           TEXT,                   -- 별명 (드롭다운에 보이는 이름)
  is_active       BOOLEAN NOT NULL DEFAULT true,   -- 사용 중지 = false (삭제하지 않는다)
  created_by      UUID,
  created_by_name TEXT,
  created_from    TEXT,                   -- vendor · contact · consult · order · payrecord · existing(가려진 번호 승계)
  updated_by_name TEXT,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT customer_cards_one_owner CHECK ((vendor_id IS NOT NULL) <> (contact_id IS NOT NULL))
);
CREATE INDEX IF NOT EXISTS idx_customer_cards_vendor  ON customer_cards(vendor_id)  WHERE vendor_id  IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_customer_cards_contact ON customer_cards(contact_id) WHERE contact_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_customer_cards_key     ON customer_cards(card_key);
ALTER TABLE customer_cards ENABLE ROW LEVEL SECURITY;
COMMENT ON TABLE customer_cards IS '고객 카드 목록 (122) — 지점 또는 고객에 붙는다. 전체 번호 · 유효기간은 앱 서버 암호문, 가려진 번호만 평문.';

-- ── 2) 전체 보기 기록 ────────────────────────────────
CREATE TABLE IF NOT EXISTS customer_card_views (
  id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  card_id       UUID NOT NULL REFERENCES customer_cards(id) ON DELETE CASCADE,
  employee_id   UUID,
  employee_name TEXT,
  screen        TEXT,                     -- 어느 화면에서 봤는지 (vendor · contact · consult · order · payrecord)
  viewed_at     TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_customer_card_views_card ON customer_card_views(card_id, viewed_at DESC);
ALTER TABLE customer_card_views ENABLE ROW LEVEL SECURITY;
COMMENT ON TABLE customer_card_views IS '고객 카드 전체 번호 열람 기록 (122) — 누가 · 언제 · 어느 화면에서.';

-- ── 3) 계산서 이메일 (매출처) ────────────────────────
ALTER TABLE vendors ADD COLUMN IF NOT EXISTS invoice_email TEXT;
COMMENT ON COLUMN vendors.invoice_email IS '계산서 수신 이메일 (122) — 상담일지 · 주문에 자동 입력. 비면 청구처 → 주문 고객의 이메일 순.';

-- ── 4) 카드 정보 보기 권한 (계정마다) ────────────────
-- none = 번호 비공개(이름만 보고 선택 · 입력은 가능, 저장 뒤 안 보임) / masked = 앞 6 · 뒤 4 / full = 전체 보기 가능.
-- NULL = 기본 규칙(마스터 · 결제정보 열람 권한 = full, 아르바이트 = none, 그 외 = masked — lib/user-role.ts).
ALTER TABLE employees ADD COLUMN IF NOT EXISTS card_view TEXT;
DO $do$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'employees_card_view_check') THEN
    ALTER TABLE employees ADD CONSTRAINT employees_card_view_check CHECK (card_view IS NULL OR card_view IN ('none', 'masked', 'full'));
  END IF;
END
$do$;
COMMENT ON COLUMN employees.card_view IS '고객 카드 정보 보기 (122): none · masked · full, NULL = 기본 규칙.';

-- ── 5) 상담 · 주문 · 결제 기록에 "어느 카드" 연결 (2 · 3단계 화면이 쓴다 — 표가 있을 때만) ──
DO $do$
BEGIN
  IF to_regclass('public.erp_consultations') IS NOT NULL THEN
    ALTER TABLE erp_consultations ADD COLUMN IF NOT EXISTS card_id UUID REFERENCES customer_cards(id) ON DELETE SET NULL;
  END IF;
  IF to_regclass('public.erp_orders') IS NOT NULL THEN
    ALTER TABLE erp_orders ADD COLUMN IF NOT EXISTS card_id UUID REFERENCES customer_cards(id) ON DELETE SET NULL;
    ALTER TABLE erp_orders ADD COLUMN IF NOT EXISTS invoice_email TEXT;   -- 계산서 이메일(주문마다 저장 — 2026-12-04 결정)
  END IF;
  IF to_regclass('public.order_payment_records') IS NOT NULL THEN
    ALTER TABLE order_payment_records ADD COLUMN IF NOT EXISTS card_id UUID REFERENCES customer_cards(id) ON DELETE SET NULL;
  END IF;
END
$do$;

-- ── 6) 매출처 병합 승계: 흡수 쪽 지점 카드 → 남는 쪽 ──
CREATE OR REPLACE FUNCTION customer_cards_follow_merge() RETURNS TRIGGER
LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.status = 'merged' AND OLD.status IS DISTINCT FROM 'merged' AND NEW.merged_into_id IS NOT NULL THEN
    UPDATE customer_cards SET vendor_id = NEW.merged_into_id WHERE vendor_id = NEW.id;
  END IF;
  RETURN NULL;
END;
$$;
DROP TRIGGER IF EXISTS trg_customer_cards_follow_merge ON vendors;
CREATE TRIGGER trg_customer_cards_follow_merge
  AFTER UPDATE OF status ON vendors
  FOR EACH ROW EXECUTE FUNCTION customer_cards_follow_merge();

-- 병합 기록(119)에 지점 카드도 함께 남긴다 — 병합 취소 때 119의 공통 처리로 원래 매출처로 되돌아간다.
-- (119 미적용이면 건너뜀. 목록은 121의 것에 customer_cards 만 더한 것)
DO $do$
BEGIN
  IF to_regprocedure('vendor_merge_ref_tables()') IS NULL THEN
    RAISE NOTICE '119 미적용 — 병합 기록 연동은 건너뜀';
    RETURN;
  END IF;
  CREATE OR REPLACE FUNCTION vendor_merge_ref_tables() RETURNS TEXT[]
  LANGUAGE sql IMMUTABLE AS $f$
    SELECT ARRAY[
      'transactions', 'journal_lines', 'tax_invoices', 'card_sales', 'cash_receipts', 'card_accounts',
      'erp_vendor_aliases', 'vendor_ledger_entries',
      'contact_assignments', 'vendor_staff', 'contact_activities',
      'erp_purchase_orders', 'purchase_cycle_reviews', 'erp_orders',
      'contact_name_links', 'doc_sales_snapshot', 'erp_consultations', 'contact_review_events',
      'bank_branches', 'customer_cards'
    ]
  $f$;
END
$do$;

NOTIFY pgrst, 'reload schema';

-- 검증
SELECT
  (SELECT COUNT(*) FROM information_schema.tables  WHERE table_name IN ('customer_cards', 'customer_card_views')) AS 표_기대2,
  (SELECT COUNT(*) FROM information_schema.columns WHERE (table_name, column_name) IN (('vendors', 'invoice_email'), ('employees', 'card_view'))) AS 칸_기대2,
  (SELECT COUNT(*) FROM information_schema.columns WHERE column_name = 'card_id' AND table_name IN ('erp_consultations', 'erp_orders', 'order_payment_records')) AS 카드연결칸_기대3,
  (SELECT COUNT(*) FROM pg_trigger WHERE tgname = 'trg_customer_cards_follow_merge') AS 트리거_기대1,
  (SELECT to_regprocedure('vendor_merge_ref_tables()') IS NULL OR 'customer_cards' = ANY (vendor_merge_ref_tables())) AS 병합기록_연동_기대true;
