-- =====================================================
-- ebenezer_rest_check.sql  (읽기 전용, 2026-12-21)
-- 에벤에셀기업 416,900 계산서 ↔ 통장 461,900(차액 45,000 환불) — '나머지 금액 계정 지정'이 안 보이는 이유 확인
--   1 계산서: 방향 · 계정 분류 여부      2 붙은 통장 거래: 금액 · 상태 · 지정된 계정 · 자동 확정/나머지 표시
--   3 45,000원 거래 전부(환불 후보 — 표기 무관, 2026-10-01 이후): 계정 · 상태 · 이체쌍 여부
-- =====================================================
WITH inv AS (
  SELECT t.* FROM tax_invoices t WHERE t.counterparty_name LIKE '%에벤에셀%' AND t.total_amount = 416900
)
SELECT '1 계산서' AS 구분, inv.issue_date::text AS 일자, inv.direction AS 값1, inv.payment_status AS 값2,
       COALESCE((SELECT code || ' ' || name FROM accounts WHERE id = inv.confirmed_account_id), '계정 분류 전') AS 값3, NULL::text AS 값4
FROM inv
UNION ALL
SELECT '2 붙은 통장 거래', x.tx_date::text, '입금 ' || COALESCE(x.amount_in, 0) || ' / 출금 ' || COALESCE(x.amount_out, 0) || ' · 붙인 금액 ' || p.amount,
       x.status, COALESCE((SELECT code || ' ' || name FROM accounts WHERE id = x.confirmed_account_id), '계정 없음'),
       '자동확정 ' || COALESCE(x.invoice_auto_confirmed, false) || ' · 나머지지정 ' || COALESCE(x.invoice_split, false)
FROM tax_invoice_payments p JOIN inv ON inv.id = p.tax_invoice_id JOIN transactions x ON x.id = p.transaction_id
UNION ALL
SELECT '3 45,000원 거래', x.tx_date::text, COALESCE(x.counterparty_name, x.description) || ' · 입금 ' || COALESCE(x.amount_in, 0) || ' / 출금 ' || COALESCE(x.amount_out, 0),
       x.status, COALESCE((SELECT code || ' ' || name FROM accounts WHERE id = x.confirmed_account_id), '계정 없음'),
       CASE WHEN x.transfer_pair_id IS NOT NULL THEN '이체쌍으로 묶임' ELSE '이체쌍 아님' END
FROM transactions x WHERE (x.amount_in = 45000 OR x.amount_out = 45000) AND x.tx_date >= '2026-10-01'
ORDER BY 1, 2;
