-- =====================================================
-- tx_vendor_link_status.sql  (읽기 전용 — DB를 바꾸지 않음, 2026-12-21)
-- 통장 내역 거래처 연결 현황 — 거래처 자동 연결 개선 전 기준선
--   1 전체: 거래처 있음 / 없음(이체 제외) — 입금 · 출금, 최근 3개월
--   2 거래처 없는 거래의 표기(적요 · 입금자) 상위 40 — 건수 · 금액 · 같은 표기가 다른 거래에서는 어느 거래처로 연결됐는지(학습 후보)
--   3 같은 표기가 2곳 이상의 거래처로 연결된 경우 상위 20 — 표기만으로는 정할 수 없는 것
--   4 통장 키워드 현황 — 키워드 있는 거래처 수 · 2곳 이상 거래처가 같은 키워드를 가진 것(겹침)
-- =====================================================
WITH t AS (
  SELECT id, tx_date, vendor_id, COALESCE(NULLIF(trim(counterparty_name), ''), NULLIF(trim(description), ''), '(표기 없음)') AS who,
         COALESCE(amount_in, 0) AS ain, COALESCE(amount_out, 0) AS aout
  FROM transactions WHERE transfer_pair_id IS NULL
),
learn AS (   -- 표기 → 연결된 거래처(이미 연결된 거래에서)
  SELECT who, vendor_id, count(*) AS n FROM t WHERE vendor_id IS NOT NULL GROUP BY who, vendor_id
),
learn1 AS (
  SELECT who, count(*) AS vendors, (array_agg(vendor_id ORDER BY n DESC))[1] AS top_vendor, sum(n) AS n FROM learn GROUP BY who
),
kw AS (
  SELECT v.id, v.name, lower(regexp_replace(k, '\s', '', 'g')) AS k FROM vendors v, unnest(COALESCE(v.bank_keywords, '{}')) k
  WHERE v.is_active AND COALESCE(v.status, 'active') = 'active'
)
SELECT '1 전체' AS 구분, CASE WHEN ain > 0 THEN '입금' ELSE '출금' END AS 이름,
       count(*) FILTER (WHERE vendor_id IS NOT NULL)::text AS 값1_거래처있음,
       count(*) FILTER (WHERE vendor_id IS NULL)::text AS 값2_거래처없음,
       count(*) FILTER (WHERE vendor_id IS NULL AND tx_date >= current_date - 90)::text AS 값3_최근3개월_없음,
       NULL::text AS 값4
FROM t GROUP BY 2
UNION ALL
SELECT * FROM (
  SELECT '2 거래처 없는 표기 상위', t.who, count(*)::text, sum(t.ain + t.aout)::text,
         CASE WHEN l.vendors = 1 THEN '학습 후보: ' || (SELECT name FROM vendors WHERE id = l.top_vendor) || ' (' || l.n || '건)'
              WHEN l.vendors > 1 THEN '여러 거래처(' || l.vendors || '곳)' ELSE '' END,
         max(t.tx_date)::text
  FROM t LEFT JOIN learn1 l ON l.who = t.who WHERE t.vendor_id IS NULL
  GROUP BY t.who, l.vendors, l.top_vendor, l.n ORDER BY count(*) DESC LIMIT 40) a
UNION ALL
SELECT * FROM (
  SELECT '3 한 표기 여러 거래처', l.who, l.vendors::text, l.n::text,
         (SELECT string_agg(v.name || ' ' || x.n, ' / ' ORDER BY x.n DESC) FROM learn x JOIN vendors v ON v.id = x.vendor_id WHERE x.who = l.who), NULL
  FROM learn1 l WHERE l.vendors > 1 ORDER BY l.n DESC LIMIT 20) b
UNION ALL
SELECT '4 통장 키워드', '키워드 있는 거래처', count(DISTINCT id)::text, count(*)::text, NULL, NULL FROM kw
UNION ALL
SELECT * FROM (
  SELECT '4 키워드 겹침', k, count(DISTINCT id)::text, NULL, string_agg(DISTINCT name, ' / '), NULL FROM kw GROUP BY k HAVING count(DISTINCT id) > 1 ORDER BY count(DISTINCT id) DESC LIMIT 20) c
ORDER BY 1;
