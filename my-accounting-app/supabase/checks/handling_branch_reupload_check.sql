-- =====================================================
-- handling_branch_reupload_check.sql  (읽기 전용 — DB를 바꾸지 않음, 2026-12-15)
-- 2026-11-01 ~ 통장 재업로드(처리점 채우기) 뒤 확인
--   1 계좌별: 행 수 · 처리점 채워진 행 · 오늘 새로 들어간 행
--   2 중복 의심: 계좌 · 일자 · 시각 · 입금 · 출금 · 잔액이 같은데 행이 2개 이상(적요만 다른 같은 거래가 두 번 들어간 경우)
--   3 처리점 값 상위(입금) — 한 값이 대부분이면 우리 거래 지점(매칭 단서로 안 씀)
-- =====================================================
WITH t AS (
  SELECT t.*, COALESCE(b.alias, b.bank_name, t.account_alias, '') AS acct
  FROM transactions t LEFT JOIN bank_accounts b ON b.id = t.bank_account_id
  WHERE t.tx_date >= '2026-11-01'
),
d AS (
  SELECT acct, tx_date, tx_time, amount_in, amount_out, balance, count(*) AS n,
         string_agg(COALESCE(description, '') || ' / ' || COALESCE(counterparty_name, ''), ' | ') AS memo,
         string_agg(to_char(created_at AT TIME ZONE 'Asia/Seoul', 'MM-DD HH24:MI'), ', ') AS added
  FROM t GROUP BY acct, tx_date, tx_time, amount_in, amount_out, balance HAVING count(*) > 1
)
SELECT '1 계좌별' AS 구분, acct AS 계좌,
       count(*)::text AS 값1,
       count(*) FILTER (WHERE handling_branch IS NOT NULL)::text AS 값2_처리점,
       count(*) FILTER (WHERE created_at >= (now() AT TIME ZONE 'Asia/Seoul')::date)::text AS 값3_오늘추가,
       NULL::text AS 값4
FROM t GROUP BY acct
UNION ALL
SELECT '2 중복 의심', acct, tx_date::text || ' ' || COALESCE(tx_time::text, ''),
       (COALESCE(amount_in, 0) - COALESCE(amount_out, 0))::text, n::text || '행 · 추가 ' || added, memo
FROM d
UNION ALL
SELECT '3 처리점 상위(입금)', acct, handling_branch, count(*)::text, NULL, NULL
FROM t WHERE handling_branch IS NOT NULL AND COALESCE(amount_in, 0) > 0
GROUP BY acct, handling_branch HAVING count(*) >= 5
ORDER BY 1, 2, 3;
