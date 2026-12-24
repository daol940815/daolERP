-- 1003: 매입처 이메일에 잘못 저장된 자사 메일 정리 (2026-12-24)
--
-- 원인: 발주서 메일 발송 뒤 매입처 이메일이 비어 있으면 받는 주소로 채우는 동작이,
--       구매 요청 발주서(자사 메일 daol825@naver.com 으로 발송)에도 적용됐다.
--       → 매입처 6곳의 이메일이 자사 메일로 저장됨(2026-12-24 조회).
-- 처리: 자사 메일로 저장된 매입처 이메일을 비운다(NULL). 다른 칸은 건드리지 않는다.
--       코드 수정(구매 요청 · 자사 메일이면 채우지 않음)과 함께 적용한다.
--
-- 순서: 1) 드라이런 → 결과 확인 → 2) 실행 → 3) 검증

-- 1) 드라이런 — 대상 매입처와, 그 매입처에 나간 발주서 메일이 어디로 갔는지
SELECT v.id, v.name, v.email,
       count(l.id) FILTER (WHERE lower(btrim(l.email_to)) = 'daol825@naver.com') AS sent_to_company,
       count(l.id) FILTER (WHERE l.method = 'email' AND lower(btrim(coalesce(l.email_to, ''))) <> 'daol825@naver.com') AS sent_to_other,
       min(l.sent_at) FILTER (WHERE lower(btrim(l.email_to)) = 'daol825@naver.com') AS first_company_send
FROM vendors v
LEFT JOIN erp_purchase_orders po ON po.vendor_id = v.id
LEFT JOIN erp_po_send_logs l ON l.po_id = po.id AND l.ok
WHERE lower(btrim(v.email)) = 'daol825@naver.com'
GROUP BY v.id, v.name, v.email
ORDER BY v.name;

-- 2) 실행
-- UPDATE vendors SET email = NULL
-- WHERE lower(btrim(email)) = 'daol825@naver.com';

-- 3) 검증 — 0건이어야 한다
-- SELECT count(*) FROM vendors WHERE lower(btrim(email)) = 'daol825@naver.com';
