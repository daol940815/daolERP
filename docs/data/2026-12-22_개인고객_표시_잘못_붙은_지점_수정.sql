-- 지점 매출처에 잘못 붙은 "개인 고객" 표시 정리 (2026-12-22)
--
-- 배경: '개인 강고은'(개인 고객 전용 매출처)을 '제주아이돌봄광역지원센터 사업지원팀'에 합쳤더니,
--   합치기의 DB 동작(115 트리거)이 "개인 고객" 연결(vendors.individual_contact_id)을 남는 쪽 지점으로 넘겼다.
--   그 결과 지점이 강고은 님의 개인 고객 전용 매출처로 표시되고, 주문서 · 상담일지의 지점 목록에서 빠진다.
-- 고치는 것: 그 지점의 individual_contact_id 한 칸만 비운다. 주문 · 선결제 · 담당자 소속 · 주문 표기 · 병합 이력은 건드리지 않는다.
--   강고은 님은 이 지점의 담당자로 그대로 남는다. 병합 취소(병합 이력)는 이 수정 뒤에도 그대로 된다.
-- 코드는 2026-12-22 배포분부터 합칠 때 이 표시를 넘기지 않는다(lib/vendor-merge.ts).
--
-- 순서: [1] 확인(조회만) → 결과를 보고 → [2] 수정 → [3] 검증(= [1]을 다시 실행). 한 번에 하나씩 실행하세요.

-- ───────── [1] 확인 (조회만) ─────────
-- 개인 고객 업체('개인')가 아닌 업체에 속했는데 "개인 고객" 표시가 붙은 매출처 전부. 이번 건 하나만 나오는 것이 정상입니다.
SELECT v.name AS 매출처, g.name AS 소속_업체, c.name AS 개인고객으로_연결된_인물, c.code AS 고객코드,
       (SELECT count(*) FROM erp_orders o WHERE o.vendor_id = v.id) AS 주문_수,
       (SELECT string_agg(a.erp_name, ', ') FROM erp_vendor_aliases a WHERE a.vendor_id = v.id AND a.alias_type = 'customer') AS 주문_표기,
       (SELECT count(*) FROM contact_assignments ca WHERE ca.vendor_id = v.id AND ca.ended_at IS NULL) AS 현재_담당자_수
FROM vendors v
LEFT JOIN vendor_groups g ON g.id = v.group_id
LEFT JOIN contacts c ON c.id = v.individual_contact_id
WHERE v.individual_contact_id IS NOT NULL AND v.status <> 'merged' AND COALESCE(g.is_individual, false) = false
ORDER BY v.name;

-- ───────── [2] 수정 (위 결과가 '제주아이돌봄광역지원센터 사업지원팀' · 강고은 · C-691397 한 줄일 때만 실행) ─────────
DO $do$
DECLARE
  v_id UUID; v_cnt INT; v_code TEXT; v_ind BOOLEAN;
BEGIN
  SELECT count(*) INTO v_cnt FROM vendors WHERE name = '제주아이돌봄광역지원센터 사업지원팀' AND status <> 'merged';
  IF v_cnt <> 1 THEN RAISE EXCEPTION '이름이 같은 매출처가 %곳입니다 — 1곳일 때만 실행합니다. 멈춥니다.', v_cnt; END IF;
  SELECT v.id, c.code, COALESCE(g.is_individual, false) INTO v_id, v_code, v_ind
    FROM vendors v LEFT JOIN contacts c ON c.id = v.individual_contact_id LEFT JOIN vendor_groups g ON g.id = v.group_id
   WHERE v.name = '제주아이돌봄광역지원센터 사업지원팀' AND v.status <> 'merged';
  IF v_ind THEN RAISE EXCEPTION '이 매출처의 소속 업체가 개인 고객 업체입니다 — 대상이 아닙니다. 멈춥니다.'; END IF;
  IF v_code IS NULL THEN RAISE NOTICE '이미 정리돼 있습니다(개인 고객 표시 없음). 바꾼 것이 없습니다.'; RETURN; END IF;
  IF v_code <> 'C-691397' THEN RAISE EXCEPTION '연결된 인물이 예상(C-691397)과 다릅니다: % — 멈춥니다.', v_code; END IF;
  UPDATE vendors SET individual_contact_id = NULL WHERE id = v_id;
  RAISE NOTICE '개인 고객 표시를 내렸습니다 — 제주아이돌봄광역지원센터 사업지원팀 (강고은 C-691397 은 담당자로 그대로 남습니다).';
END
$do$;

-- ───────── [3] 검증 ─────────
-- [1]을 다시 실행해 0줄인지 확인하고, 아래에서 강고은 님이 이 지점의 담당자로 남아 있는지 봅니다(기대: 1줄 이상, 종료일 비어 있음).
SELECT v.name AS 매출처, c.name AS 담당자, c.code AS 고객코드, ca.title AS 직함, ca.started_at AS 시작일, ca.ended_at AS 종료일,
       (v.individual_contact_id IS NOT NULL) AS 개인고객_표시_기대false
FROM contact_assignments ca
JOIN vendors v ON v.id = ca.vendor_id
JOIN contacts c ON c.id = ca.contact_id
WHERE v.name = '제주아이돌봄광역지원센터 사업지원팀' AND v.status <> 'merged' AND c.code = 'C-691397';
