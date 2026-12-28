-- =====================================================
-- 123_vendor_change_log.sql
-- 매출처 변경 이력 넓히기 — 사용자 승인 2026-12-17 (기획서 docs/mockups/매출처_담당자_별칭_개편_기획서.html 결정 3 · 20)
--
-- 배경: 2026-12-16 매출처 "우리은행 장위지점"이 이름만 우리은행이고 소속 업체는 하나은행이어서 주문이 다른 업체로 찍혔다.
--   화면에 소속 업체 변경 기능을 만들면서, 누가 · 언제 · 무엇을 · 왜 바꿨는지 남긴다.
-- 방법: 새 표를 만들지 않고 120의 vendor_org_changes(상위 조직 · 위치 변경 이력)를 넓혀 같이 쓴다.
--   field 에 소속 업체(group) · 이름(name) · 주문 표기 옮기기/지우기/추가(alias_*) · 담당자 이동(contact_move)을 더하고,
--   사유(reason)와 딸린 내용(detail)을 둔다. 기존 줄은 그대로다.
-- 이 파일을 실행하기 전에도 소속 업체 변경은 동작한다(이력만 남지 않는다). 재실행 안전. 원본(주문 · 계산서 · 통장)은 건드리지 않는다.
-- =====================================================

DO $do$
DECLARE c RECORD;
BEGIN
  IF to_regclass('public.vendor_org_changes') IS NULL THEN
    RAISE EXCEPTION '120(vendor_org_changes)이 먼저 적용돼 있어야 합니다.';
  END IF;
  -- field 값 제한을 넓힌다(제약 이름이 환경마다 다를 수 있어 field 를 보는 CHECK 를 찾아 바꾼다)
  FOR c IN
    SELECT conname FROM pg_constraint
     WHERE conrelid = 'public.vendor_org_changes'::regclass AND contype = 'c' AND pg_get_constraintdef(oid) ILIKE '%field%'
  LOOP
    EXECUTE format('ALTER TABLE vendor_org_changes DROP CONSTRAINT %I', c.conname);
  END LOOP;
  ALTER TABLE vendor_org_changes ADD CONSTRAINT vendor_org_changes_field_check
    CHECK (field IN ('parent', 'location', 'group', 'name', 'alias_move', 'alias_delete', 'alias_add', 'contact_move'));
END
$do$;

ALTER TABLE vendor_org_changes ADD COLUMN IF NOT EXISTS reason TEXT;
ALTER TABLE vendor_org_changes ADD COLUMN IF NOT EXISTS detail JSONB;
COMMENT ON COLUMN vendor_org_changes.reason IS '변경 사유 (123) — 소속 업체 변경 등 사람이 적은 사유';
COMMENT ON COLUMN vendor_org_changes.detail IS '딸린 내용 (123) — 함께 바뀐 이름 · 뺀 옛 이름 · 바꾼 주문 표기 등';
COMMENT ON TABLE vendor_org_changes IS '매출처 변경 이력 (120 상위 조직 · 위치, 123 소속 업체 · 이름 · 주문 표기 · 담당자 이동).';

NOTIFY pgrst, 'reload schema';

-- 검증
SELECT
  (SELECT COUNT(*) FROM information_schema.columns WHERE table_name = 'vendor_org_changes' AND column_name IN ('reason', 'detail')) AS 칸_기대2,
  (SELECT pg_get_constraintdef(oid) ILIKE '%group%' FROM pg_constraint WHERE conname = 'vendor_org_changes_field_check') AS 종류_넓힘_기대true,
  (SELECT COUNT(*) FROM vendor_org_changes) AS 기존_이력_건수;
