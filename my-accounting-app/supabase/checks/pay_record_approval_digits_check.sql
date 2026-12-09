-- =====================================================
-- pay_record_approval_digits_check.sql  (결제처리 트랙 — docs/payment-track.md)
-- 결제 기록(카드결제) 승인번호에 숫자가 아닌 글자가 섞인 기록 확인  (2026-12-08 사용자 결정: 승인번호 칸은 숫자만)
-- 조회만 한다 — 아무것도 바꾸지 않는다. 고치는 것은 pay_record_approval_digits_run.sql (결과를 보고 승인 후 실행).
-- =====================================================

-- ① 카드 매출 원본의 승인번호에 숫자가 아닌 글자가 있는가 (0이어야 숫자만 받는 규칙이 안전하다)
SELECT count(*) AS card_sales_non_digit
FROM card_sales
WHERE approval_number ~ '[^0-9]';

-- ② 고칠 대상 — 카드결제 기록 중 승인번호에 숫자가 아닌 글자가 섞인 것 (before → after)
SELECT r.id, r.pay_date, r.amount, r.created_by_name,
       r.approval_number AS before,
       regexp_replace(r.approval_number, '[^0-9]', '', 'g') AS after,
       (r.confirmed_at IS NOT NULL) AS confirmed,
       EXISTS (SELECT 1 FROM card_sales c WHERE c.approval_number = regexp_replace(r.approval_number, '[^0-9]', '', 'g')) AS source_found
FROM order_payment_records r
WHERE r.method = 'card' AND r.approval_number ~ '[^0-9]'
ORDER BY r.pay_date DESC;

-- ③ 건수
SELECT count(*) AS to_fix,
       count(*) FILTER (WHERE regexp_replace(approval_number, '[^0-9]', '', 'g') = '') AS becomes_empty   -- 숫자가 하나도 없는 기록(고치지 않고 남긴다)
FROM order_payment_records
WHERE method = 'card' AND approval_number ~ '[^0-9]';
