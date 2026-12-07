-- =====================================================
-- pay_record_approval_digits_run.sql  (결제처리 트랙 — docs/payment-track.md)
-- 결제 기록(카드결제) 승인번호에서 숫자가 아닌 글자를 지운다  (2026-12-08 — 먼저 _check.sql 결과를 확인하고 승인 후 실행)
-- 숫자가 하나도 남지 않는 기록은 건드리지 않는다. 고친 기록마다 결제 기록 이력에 '수정' 한 줄을 남긴다. 재실행 안전(두 번째는 0건).
-- 카드 매출 원본 · 매칭 · 미수는 바뀌지 않는다.
-- =====================================================

WITH target AS (
  SELECT id, approval_number AS before, regexp_replace(approval_number, '[^0-9]', '', 'g') AS after
  FROM order_payment_records
  WHERE method = 'card' AND approval_number ~ '[^0-9]'
    AND regexp_replace(approval_number, '[^0-9]', '', 'g') <> ''
), upd AS (
  UPDATE order_payment_records r SET approval_number = t.after
  FROM target t WHERE r.id = t.id
  RETURNING r.id, t.before, t.after
), logged AS (
  INSERT INTO order_payment_record_logs (record_id, action, employee_name, detail)
  SELECT id, 'update', '시스템 정리', '승인번호 ' || before || ' → ' || after || ' (숫자 외 글자 제거 — 2026-12-08)'
  FROM upd
  RETURNING 1
)
SELECT (SELECT count(*) FROM upd) AS fixed, (SELECT count(*) FROM logged) AS logged;

-- ── 검증 ─────────────────────────────────────
SELECT count(*) AS still_non_digit   -- 기대: _check.sql ③의 becomes_empty 와 같은 수
FROM order_payment_records
WHERE method = 'card' AND approval_number ~ '[^0-9]';
