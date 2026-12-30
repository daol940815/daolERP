-- 계산서 · 통장 매칭 점검 ⑤⑥ 상세 (2026-12-30) — 조회만, 한 문장.
-- 통장 키워드(입금자명 학습, vendors.bank_keywords)가 여러 거래처에 겹치거나, 2글자 이하 · 흔한 말인 것.
-- 이런 키워드는 매칭 미리보기의 '신원'(보낸 거래처) 판정을 흐리게 하거나 엉뚱한 거래처로 보낼 수 있다.
SELECT k AS 키워드,
  count(DISTINCT v.id) AS 거래처수,
  string_agg(DISTINCT v.name, ' / ') AS 거래처,
  CASE WHEN char_length(k) <= 2 THEN '2글자 이하'
       WHEN k ~ '(이체|입금|송금|인터넷|모바일|CMS|펌뱅킹|타행|당행|대체|결제)' THEN '흔한 말'
       ELSE '' END AS 흔한_키워드
FROM vendors v, LATERAL unnest(COALESCE(v.bank_keywords, '{}'::text[])) AS k
WHERE COALESCE(v.status, 'active') = 'active'
GROUP BY k
HAVING count(DISTINCT v.id) > 1 OR bool_or(char_length(k) <= 2 OR k ~ '(이체|입금|송금|인터넷|모바일|CMS|펌뱅킹|타행|당행|대체|결제)')
ORDER BY count(DISTINCT v.id) DESC, k;
