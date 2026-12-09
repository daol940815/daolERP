-- =====================================================
-- bank_invoice_split_check.sql  (결제처리 트랙 — docs/payment-track.md '결제 확인 조작별 분개 점검' ② 가 안, 2026-12-08)
-- 조회만 한다(아무것도 바꾸지 않는다).
--
-- 통장 분개 금액 분할: 수익 계정(예: 상품매출 4001)으로 확정한 통장 입금에 매출 계산서 입금이 붙어 있으면
--   계산서 몫은 (대) 외상매출금 1101, 나머지만 (대) 확정 계정으로 잡는다(lib/journal/bank-posting.ts).
-- 이 조회는 "이미 확정돼 있어 지금 분개가 입금 전액 = 수익으로 잡혀 있는" 입금을 찾는다 — 다시 전기하면 분개가 나뉘는 대상.
-- =====================================================

-- ① 요약
WITH pay AS (
  SELECT p.transaction_id, sum(p.amount) AS invoice_amount, count(*) AS invoices
    FROM tax_invoice_payments p
    JOIN tax_invoices i ON i.id = p.tax_invoice_id
   WHERE i.direction = 'sales' AND p.amount > 0
   GROUP BY p.transaction_id
), tgt AS (
  SELECT t.id, t.tx_date, t.amount_in, a.code, a.name, pay.invoice_amount, pay.invoices
    FROM transactions t
    JOIN accounts a ON a.id = t.confirmed_account_id
    JOIN pay ON pay.transaction_id = t.id
   WHERE t.status = 'confirmed' AND a.type = 'income' AND t.transfer_pair_id IS NULL AND t.amount_in > 0
)
SELECT count(*)                                              AS deposits,            -- 다시 전기하면 나뉘는 입금 수 (0이면 할 일 없음)
       coalesce(sum(amount_in), 0)                           AS deposit_total,       -- 그 입금 합계(지금 전액이 수익으로 잡혀 있음)
       coalesce(sum(least(invoice_amount, amount_in)), 0)    AS to_receivable,       -- 외상매출금 회수로 옮겨질 금액(= 지금 매출이 두 번 잡힌 금액)
       coalesce(sum(amount_in - least(invoice_amount, amount_in)), 0) AS stays_income, -- 수익 계정에 남는 금액
       count(*) FILTER (WHERE invoice_amount >= amount_in)   AS fully_invoice        -- 입금 전액이 계산서 몫인 입금 수
  FROM tgt;

-- ② 목록 (최근 것부터 200건)
WITH pay AS (
  SELECT p.transaction_id, sum(p.amount) AS invoice_amount, count(*) AS invoices
    FROM tax_invoice_payments p
    JOIN tax_invoices i ON i.id = p.tax_invoice_id
   WHERE i.direction = 'sales' AND p.amount > 0
   GROUP BY p.transaction_id
)
SELECT t.tx_date, t.counterparty_name, t.amount_in,
       a.code || ' ' || a.name                         AS confirmed_account,
       least(pay.invoice_amount, t.amount_in)          AS to_receivable,
       t.amount_in - least(pay.invoice_amount, t.amount_in) AS stays_income,
       pay.invoices, v.name AS vendor, t.id
  FROM transactions t
  JOIN accounts a ON a.id = t.confirmed_account_id
  JOIN pay ON pay.transaction_id = t.id
  LEFT JOIN vendors v ON v.id = t.vendor_id
 WHERE t.status = 'confirmed' AND a.type = 'income' AND t.transfer_pair_id IS NULL AND t.amount_in > 0
 ORDER BY t.tx_date DESC
 LIMIT 200;
