-- =====================================================
-- card_list_delay_check.sql  (읽기 전용, 2026-12-22)
-- 같은 지점 주문 2건: 첫 주문에서 새 카드를 등록했는데 둘째 주문의 결제 카드 목록에 바로 안 나오는 현상 — 원인 확인
--   카드 목록은 "주문의 매출처(vendor_id)에 붙은 카드 + 주문의 고객(contact_id)에 붙은 카드" 를 보여 준다.
--   1 두 주문의 매출처 · 고객이 같은가      2 그 카드가 어디에(지점 · 고객) 붙어 있는가 · 언제 고쳐졌는가
-- 쓰는 법: 아래 두 주문번호를 실제 번호로 바꿔 실행. 카드번호는 뒤 4자리만 나온다.
-- =====================================================
WITH o AS (
  SELECT id, order_no, vendor_id, contact_id, card_id, created_at, updated_at
  FROM erp_orders WHERE order_no IN ('주문번호1', '주문번호2')
)
SELECT '1 주문' AS 구분, o.order_no AS 이름,
       COALESCE((SELECT name FROM vendors v WHERE v.id = o.vendor_id), '매출처 없음') || ' [' || COALESCE(LEFT(o.vendor_id::text, 8), '-') || ']' AS 매출처,
       COALESCE((SELECT name FROM contacts c WHERE c.id = o.contact_id), '고객 없음') || ' [' || COALESCE(LEFT(o.contact_id::text, 8), '-') || ']' AS 고객,
       '주문 등록 ' || to_char(o.created_at AT TIME ZONE 'Asia/Seoul', 'MM-DD HH24:MI') || ' · 수정 ' || COALESCE(to_char(o.updated_at AT TIME ZONE 'Asia/Seoul', 'MM-DD HH24:MI'), '-') AS 시각,
       NULL::text AS 상태
FROM o
UNION ALL
SELECT '2 카드', COALESCE(k.label, '(별명 없음)') || ' 뒤 ' || RIGHT(regexp_replace(k.card_masked, '\D', '', 'g'), 4),
       CASE WHEN k.vendor_id IS NOT NULL THEN '지점 카드: ' || COALESCE((SELECT name FROM vendors v WHERE v.id = k.vendor_id), '?') || ' [' || LEFT(k.vendor_id::text, 8) || ']' ELSE '-' END,
       CASE WHEN k.contact_id IS NOT NULL THEN '고객 카드: ' || COALESCE((SELECT name FROM contacts c WHERE c.id = k.contact_id), '?') || ' [' || LEFT(k.contact_id::text, 8) || ']' ELSE '-' END,
       '등록 ' || to_char(k.created_at AT TIME ZONE 'Asia/Seoul', 'MM-DD HH24:MI') || ' · 수정 ' || COALESCE(to_char(k.updated_at AT TIME ZONE 'Asia/Seoul', 'MM-DD HH24:MI'), '-') || ' · ' || COALESCE(k.created_by_name, ''),
       CASE WHEN k.is_active THEN '사용' ELSE '사용 중지' END
         || CASE WHEN k.number_enc IS NULL THEN ' · 번호 없음' ELSE ' · 번호 있음' END
         || CASE WHEN k.consent_at IS NOT NULL THEN ' · 계속 보관' WHEN k.temp_until IS NOT NULL THEN ' · 임시' ELSE '' END
         || COALESCE(' · 파기 ' || k.purge_reason || ' ' || to_char(k.purged_at AT TIME ZONE 'Asia/Seoul', 'MM-DD HH24:MI'), '')
FROM customer_cards k
WHERE k.vendor_id IN (SELECT vendor_id FROM o) OR k.contact_id IN (SELECT contact_id FROM o) OR k.id IN (SELECT card_id FROM o)
   OR k.id IN (SELECT r.card_id FROM order_payment_records r JOIN order_payment_record_orders ro ON ro.record_id = r.id WHERE ro.order_id IN (SELECT id FROM o))
ORDER BY 1, 5;
