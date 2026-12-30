-- 주문 ↔ 계산서 연결 창에 주문이 안 나오는 원인 확인 (2026-12-30) — 조회만. 한 문장이라 결과가 한 표로 나온다.
-- 대상: 육군본부 인사참모부 주문 D261120-013 ↔ 같은 360,000원 입금이 붙은 계산서.
-- 연결 창의 주문 목록 규칙(lib/order-invoice-match.ts): 계산서 거래처(또는 그 청구처 가족)의 매출처 별칭에 묶인 주문 중
-- 청구 금액 − 카드 · 현금영수증으로 받은 금액 − 이미 연결된 계산서 금액 > 0 인 것만. 기간을 넘기면 그 날짜 이후 주문만.
WITH o AS (
  SELECT eo.id, eo.order_no, eo.order_date, eo.customer_alias_id, a.erp_name, a.vendor_id AS order_vendor
  FROM erp_orders eo LEFT JOIN erp_vendor_aliases a ON a.id = eo.customer_alias_id
  WHERE eo.order_no = 'D261120-013'
),
net AS (SELECT sum(line_total) FILTER (WHERE NOT COALESCE(is_canceled, false)) AS v FROM erp_order_items WHERE order_id IN (SELECT id FROM o)),
links AS (SELECT l.tax_invoice_id, l.amount FROM erp_order_invoices l WHERE l.order_id IN (SELECT id FROM o)),
bank AS (
  SELECT m.source_id AS tx_id, m.amount, m.from_invoice_id FROM erp_payment_matches m
  WHERE m.order_id IN (SELECT id FROM o) AND m.source_type = 'bank'
),
inv AS (   -- 같은 입금에 직접 붙은 계산서
  SELECT DISTINCT i.id, i.issue_date, i.total_amount, i.vendor_id, i.counterparty_name, i.approval_number, i.payment_status, p.amount
  FROM tax_invoice_payments p JOIN tax_invoices i ON i.id = p.tax_invoice_id
  WHERE p.transaction_id IN (SELECT tx_id FROM bank) AND NOT COALESCE(p.from_order_sync, false)
)
SELECT * FROM (
  SELECT 0 AS 순서, '같은 날 · 같은 금액 육군본부 매출 계산서 수' AS 항목, (SELECT count(*)::text FROM tax_invoices t2 WHERE t2.direction = 'sales' AND t2.total_amount = 360000
      AND t2.issue_date = '2026-11-20' AND t2.counterparty_name LIKE '%육군%') || '장(취소 계산서 제외 안 함)' AS 내용
  UNION ALL
  SELECT 1, '주문' AS 항목, (SELECT order_no || ' · ' || order_date || ' · ERP 이름 ' || COALESCE(erp_name, '(별칭 없음)') FROM o) AS 내용
  UNION ALL
  SELECT 2, '주문의 매출처', (SELECT COALESCE(v.name, '(매출처 미연결)') || ' · id ' || COALESCE(v.id::text, '-')
                                  || ' · 청구처 ' || COALESCE((SELECT b.name FROM vendors b WHERE b.id = v.billing_vendor_id), '(없음)')
                                  || ' · 상위 조직 ' || COALESCE((SELECT p.name FROM vendors p WHERE p.id = v.parent_vendor_id), '(없음)')
                                  || ' · 상태 ' || COALESCE(v.status, '-')
                              FROM o LEFT JOIN vendors v ON v.id = o.order_vendor)
  UNION ALL
  SELECT 3, '청구 금액(취소 제외 품목 합)', (SELECT COALESCE(v, 0)::text FROM net)
  UNION ALL
  SELECT 4, '이미 연결된 계산서', COALESCE((SELECT string_agg(i.issue_date || ' ' || i.total_amount || '원(연결 ' || l.amount || ') ' || COALESCE(i.counterparty_name, '')
                                    || ' · 승인 ' || COALESCE(i.approval_number, '-') || ' · 상태 ' || COALESCE(i.payment_status, '-') || ' · id ' || i.id::text, ' / ')
                                    FROM links l JOIN tax_invoices i ON i.id = l.tax_invoice_id), '(없음)')
  UNION ALL
  SELECT 5, '주문에 붙은 통장 입금', COALESCE((SELECT string_agg(t.tx_date || ' ' || b.amount || '원' || CASE WHEN b.from_invoice_id IS NOT NULL THEN '(계산서에서 넘어옴)' ELSE '(직접)' END, ' / ')
                                    FROM bank b JOIN transactions t ON t.id = b.tx_id), '(없음)')
  UNION ALL
  SELECT 6, '같은 입금에 붙은 계산서', COALESCE((SELECT string_agg(inv.issue_date || ' ' || inv.total_amount || '원 · ' || COALESCE(inv.counterparty_name, '')
                                    || ' · 승인 ' || COALESCE(inv.approval_number, '-') || ' · 상태 ' || COALESCE(inv.payment_status, '-') || ' · id ' || inv.id::text
                                    || ' · 계산서 거래처 ' || COALESCE(v.name, '(미연결)') || ' · 청구처 ' || COALESCE((SELECT b.name FROM vendors b WHERE b.id = v.billing_vendor_id), '(없음)'), ' / ')
                                    FROM inv LEFT JOIN vendors v ON v.id = inv.vendor_id), '(없음)')
  UNION ALL
  SELECT 7, '판정', CASE
      WHEN (SELECT order_vendor FROM o) IS NULL THEN '주문이 매출처에 연결 안 됨(별칭 미연결) — 어느 연결 창에도 안 나옴'
      WHEN NOT EXISTS (SELECT 1 FROM inv) THEN '같은 입금에 붙은 계산서 없음'
      WHEN EXISTS (SELECT 1 FROM inv JOIN links l ON l.tax_invoice_id = inv.id)
        THEN '주문이 입금이 붙은 그 계산서와 이미 연결됨 — 할 일 없음(창에 안 나오는 게 정상)'
      WHEN EXISTS (SELECT 1 FROM links) AND COALESCE((SELECT v FROM net), 0) - COALESCE((SELECT sum(amount) FROM links), 0) <= 0
        THEN '주문은 다른 계산서(4번)와 다 연결됐고, 입금은 또 다른 계산서(6번)에 붙음 — 같은 금액 계산서가 두 장. 중복 발행인지 확인 필요'
      WHEN EXISTS (SELECT 1 FROM inv JOIN vendors iv ON iv.id = inv.vendor_id, o JOIN vendors ov ON ov.id = o.order_vendor
                   WHERE inv.vendor_id = o.order_vendor OR ov.billing_vendor_id = inv.vendor_id
                      OR (iv.billing_vendor_id IS NOT NULL AND iv.billing_vendor_id = ov.billing_vendor_id))
        THEN CASE WHEN COALESCE((SELECT v FROM net), 0) - COALESCE((SELECT sum(amount) FROM links), 0) <= 0
                  THEN '같은 가족이지만 주문 금액이 이미 다른 계산서에 다 연결됨'
                  ELSE '같은 가족이고 연결할 금액도 남음 — 창의 기간(from)이 주문일보다 뒤인지 확인' END
      ELSE '계산서 거래처와 주문 매출처가 다르고 청구처로 묶여 있지 않음 — 창에 안 나옴'
    END
) t ORDER BY 순서;
