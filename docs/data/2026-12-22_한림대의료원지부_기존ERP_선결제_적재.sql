-- 한림대의료원지부 — 기존 ERP 선결제 내역 적재 (1회성 데이터 작업 · 2026-12-22)
--
-- 요청: 조준 사무장님 2026-10-20 선결제 6,400,000원과 11월 1일 이전 사용분을 신규 ERP 선결제 원장에 반영.
-- 넣는 것 = 입금 1줄 + 차감 6줄(3,378,000원) → 적재 뒤 잔액 3,022,000원.
--   차감 줄은 매출처 상세 › 선결제 내역의 "기존 ERP 미수 차감"(1314)이 만드는 줄과 같은 모양(kind legacy_order)이라
--   화면에 그대로 보이고, 잘못 넣은 줄은 화면에서 사유를 적어 지울 수 있다.
-- 넣지 않는 것 = 11월 1일 이후 주문 — 신규 ERP에 주문이 있으므로 주문 상세의 "선결제 사용"으로 차감한다.
-- 바뀌는 것은 선결제 원장(erp_prepayments)과 그 이력(erp_prepayment_logs)뿐 — 매출 · 주문 미수 · 계산서 · 분개는 바뀌지 않는다.
-- 재실행 안전: source_key 가 같으면 다시 넣지 않는다. 2026-12-22 조회 때 이 매출처의 원장은 0줄이었다.
--
-- 순서: [1] 드라이런(조회만) → [2] 적재 → [3] 검증. 한 번에 하나씩 실행하세요.

-- ───────── [1] 드라이런 (조회만) ─────────
-- 넣을 줄과 적재 뒤 잔액을 미리 봅니다. "지금_원장_줄수"가 0이 아니면 [2]를 실행하지 말고 알려 주세요.
WITH tgt AS (
  SELECT v.id AS vendor_id, v.name, a.id AS alias_id,
         (v.individual_contact_id IS NOT NULL) AS 개인고객_표시
  FROM vendors v JOIN erp_vendor_aliases a ON a.vendor_id = v.id AND a.alias_type = 'customer' AND a.erp_name = '한림대의료원지부'
  WHERE v.name = '한림대의료원지부' AND v.status <> 'merged'
), src(entry_date, entry_type, amount, what) AS (VALUES
  (DATE '2026-10-20', 'deposit',   6400000, '선결제 입금'),
  (DATE '2026-10-21', 'deduction', 2360000, '상품권'),
  (DATE '2026-10-23', 'deduction',  144000, '단결 핫팩 (1)'),
  (DATE '2026-10-23', 'deduction',  144000, '단결 핫팩 (2)'),
  (DATE '2026-10-28', 'deduction',  420000, '요아럽 프리지아엠버 바디케어세트'),
  (DATE '2026-10-28', 'deduction',  135000, '요아럽 바이탈라이징 바디케어세트'),
  (DATE '2026-10-28', 'deduction',  175000, '요아럽 핸드크림 만다린 바질릭 1P')
)
SELECT (SELECT count(*) FROM tgt)                                         AS 대상_매출처_기대1,
       (SELECT bool_or(개인고객_표시) FROM tgt)                             AS 개인고객_표시_기대false,
       (SELECT count(*) FROM erp_prepayments p WHERE p.direction = 'customer'
          AND p.alias_id IN (SELECT a.id FROM erp_vendor_aliases a WHERE a.vendor_id IN (SELECT vendor_id FROM tgt))) AS 지금_원장_줄수_기대0,
       count(*)                                                           AS 넣을_줄수_기대7,
       sum(amount) FILTER (WHERE entry_type = 'deposit')                  AS 입금_기대6400000,
       sum(amount) FILTER (WHERE entry_type = 'deduction')                AS 차감_기대3378000,
       sum(CASE entry_type WHEN 'deposit' THEN amount ELSE -amount END)   AS 적재_뒤_잔액_기대3022000
FROM src;

-- ───────── [2] 적재 ([1]이 기대값과 같을 때만 실행) ─────────
DO $do$
DECLARE
  v_vendor UUID; v_alias UUID; v_cnt INT; v_other INT; v_ins INT := 0; r RECORD; v_id UUID;
BEGIN
  SELECT count(*) INTO v_cnt FROM vendors WHERE name = '한림대의료원지부' AND status <> 'merged';
  IF v_cnt <> 1 THEN RAISE EXCEPTION '한림대의료원지부 매출처가 %곳입니다 — 1곳일 때만 실행합니다. 멈춥니다.', v_cnt; END IF;
  SELECT id INTO v_vendor FROM vendors WHERE name = '한림대의료원지부' AND status <> 'merged';
  SELECT id INTO v_alias FROM erp_vendor_aliases WHERE vendor_id = v_vendor AND alias_type = 'customer' AND erp_name = '한림대의료원지부';
  IF v_alias IS NULL THEN RAISE EXCEPTION '주문 표기 "한림대의료원지부"가 이 매출처에 붙어 있지 않습니다. 멈춥니다.'; END IF;
  -- 이번 적재가 아닌 줄이 그사이 생겼으면 멈춘다(겹쳐 넣지 않게)
  SELECT count(*) INTO v_other FROM erp_prepayments p
   WHERE p.direction = 'customer' AND p.alias_id IN (SELECT id FROM erp_vendor_aliases WHERE vendor_id = v_vendor)
     AND COALESCE(p.source_key, '') NOT LIKE 'legacy:한림대의료원지부:%';
  IF v_other > 0 THEN RAISE EXCEPTION '이 매출처의 선결제 원장에 다른 줄이 %줄 있습니다 — 겹치는지 확인이 필요합니다. 멈춥니다.', v_other; END IF;

  -- 입금 1줄
  INSERT INTO erp_prepayments (direction, alias_id, entry_date, entry_type, amount, memo, source_key, created_by_name)
  VALUES ('customer', v_alias, DATE '2026-10-20', 'deposit', 6400000,
          '기존 ERP 선결제 입금 (조준 사무장님) — 2026-12-22 적재', 'legacy:한림대의료원지부:2026-10-20:deposit', 'SQL 적재(2026-12-22 승인)')
  ON CONFLICT (source_key) DO NOTHING;
  IF FOUND THEN v_ins := v_ins + 1; END IF;

  -- 차감 6줄 — 화면의 "기존 ERP 미수 차감"과 같은 모양 + 입력 이력
  FOR r IN SELECT * FROM (VALUES
      (DATE '2026-10-21', 2360000, '상품권',                              'legacy:한림대의료원지부:2026-10-21:1'),
      (DATE '2026-10-23',  144000, '단결 핫팩 (1)',                        'legacy:한림대의료원지부:2026-10-23:1'),
      (DATE '2026-10-23',  144000, '단결 핫팩 (2)',                        'legacy:한림대의료원지부:2026-10-23:2'),
      (DATE '2026-10-28',  420000, '요아럽 프리지아엠버 바디케어세트',       'legacy:한림대의료원지부:2026-10-28:1'),
      (DATE '2026-10-28',  135000, '요아럽 바이탈라이징 바디케어세트',       'legacy:한림대의료원지부:2026-10-28:2'),
      (DATE '2026-10-28',  175000, '요아럽 핸드크림 만다린 바질릭 1P',       'legacy:한림대의료원지부:2026-10-28:3')
    ) AS t(d, amt, what, skey)
  LOOP
    v_id := NULL;
    INSERT INTO erp_prepayments (direction, alias_id, entry_date, entry_type, amount, memo, source_key, kind, legacy_order_date, created_by_name)
    VALUES ('customer', v_alias, r.d, 'deduction', r.amt,
            '[기존 ERP 미수 차감] 기존 주문 ' || r.d || ' · ' || r.what, r.skey, 'legacy_order', r.d, 'SQL 적재(2026-12-22 승인)')
    ON CONFLICT (source_key) DO NOTHING
    RETURNING id INTO v_id;
    IF v_id IS NOT NULL THEN
      v_ins := v_ins + 1;
      INSERT INTO erp_prepayment_logs (prepayment_id, action, vendor_id, alias_id, entry_date, amount, legacy_order_date, memo, employee_name)
      VALUES (v_id, 'create', v_vendor, v_alias, r.d, r.amt, r.d, '[기존 ERP 미수 차감] 기존 주문 ' || r.d || ' · ' || r.what, 'SQL 적재(2026-12-22 승인)');
    END IF;
  END LOOP;
  RAISE NOTICE '넣은 줄: % (처음 실행이면 7, 다시 실행이면 0)', v_ins;
END
$do$;

-- ───────── [3] 검증 ─────────
-- 기대: 7줄 · 마지막 "== 잔액 ==" 줄이 3,022,000.
SELECT * FROM (
  SELECT p.entry_date AS 날짜, CASE p.entry_type WHEN 'deposit' THEN '입금' ELSE '차감' END AS 구분,
         CASE p.entry_type WHEN 'deposit' THEN p.amount ELSE -p.amount END AS 금액, p.memo AS 내용, p.kind AS 종류
  FROM erp_prepayments p
  WHERE p.direction = 'customer' AND p.alias_id IN (SELECT a.id FROM erp_vendor_aliases a JOIN vendors v ON v.id = a.vendor_id WHERE v.name = '한림대의료원지부' AND v.status <> 'merged')
  UNION ALL
  SELECT NULL, '== 잔액 ==', COALESCE(sum(CASE p.entry_type WHEN 'deposit' THEN p.amount ELSE -p.amount END), 0), count(*) || '줄', NULL
  FROM erp_prepayments p
  WHERE p.direction = 'customer' AND p.alias_id IN (SELECT a.id FROM erp_vendor_aliases a JOIN vendors v ON v.id = a.vendor_id WHERE v.name = '한림대의료원지부' AND v.status <> 'merged')
) t ORDER BY 날짜 NULLS LAST, 금액 DESC;
