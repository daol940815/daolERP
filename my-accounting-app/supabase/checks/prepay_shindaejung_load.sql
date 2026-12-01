-- =====================================================
-- prepay_shindaejung_load.sql  (드라이런 — 읽기 전용, DB를 바꾸지 않음, 2026-12-01)
-- 삼성화재 수도권마케팅2팀(신대중 부장님) 선결제 원장 이관 — 사용자 승인 "처음 제안대로"(2026-12-01):
--   9월 말까지 기초 잔액 1줄(6,744,600) + 10월 줄별 8줄(사용 6줄 −4,147,000 · 입금 2줄 +7,350,000). 날짜 = 관리표 날짜, 통장 입금일은 메모.
-- 기대: 넣을 줄 9 · 이미 들어간 줄 0 · 넣을 합계 +9,947,600 · 지금 이 별칭 잔액 21,435,000 → 넣은 뒤 31,382,600
-- =====================================================
-- 대상 별칭 = 11월 선결제 주문 D261105-020 이 자동 적립된 별칭(같은 매출처 삼성화재 수도권마케팅2팀의 기존 원장과 같은 별칭에 붙인다)
WITH tgt AS (SELECT alias_id FROM erp_prepayments WHERE source_key = 'pre:direct:7bfc7ebc-abb4-4e56-a459-e907d9f00622:1' LIMIT 1),
lines(entry_date, entry_type, amount, source_key, memo) AS (
  VALUES
    (DATE '2026-09-30', 'deposit',   6744600, 'legacy:sdj:open:20260930',  '기초 잔액(이관) — 신대중 부장님 잔액 관리표 2025-11-25 ~ 2026-09-08 기준 9월 말 잔액. 관리표 시작 전 잔액 25,754,600 포함. 출처: 사용자 제공 관리표(2026-12-01, 53줄)'),
    (DATE '2026-10-06', 'deduction', 1470000, 'legacy:sdj:20261006:1',     '선결제 사용(이관) — 셀린느 스니커즈 1,470,000 × 1'),
    (DATE '2026-10-06', 'deduction', 1106000, 'legacy:sdj:20261006:2',     '선결제 사용(이관) — LV 벨트 1,106,000 × 1'),
    (DATE '2026-10-06', 'deduction',  953000, 'legacy:sdj:20261006:3',     '선결제 사용(이관) — 셀린느 벨트 953,000 × 1'),
    (DATE '2026-10-06', 'deduction',  200000, 'legacy:sdj:20261006:4',     '선결제 사용(이관) — 리포솜 세럼75ml 200,000 × 1'),
    (DATE '2026-10-06', 'deduction',   90000, 'legacy:sdj:20261006:5',     '선결제 사용(이관) — 리포솜 트리트먼트 90,000 × 1'),
    (DATE '2026-10-07', 'deposit',   2950000, 'legacy:sdj:20261007:dep',   '선결제 입금(이관) — 통장 2026-10-12 삼성화재해상보험 2,950,000'),
    (DATE '2026-10-14', 'deduction',  328000, 'legacy:sdj:20261014:1',     '선결제 사용(이관) — 타이틀리스트 벨트 328,000 × 1'),
    (DATE '2026-10-20', 'deposit',   4400000, 'legacy:sdj:20261020:dep',   '선결제 입금(이관) — 통장 2026-10-21 삼성화재해상보험 4,400,000')
)
SELECT
  (SELECT a.erp_name || ' / ' || v.name FROM tgt JOIN erp_vendor_aliases a ON a.id = tgt.alias_id JOIN vendors v ON v.id = a.vendor_id) AS 대상_별칭_매출처,
  (SELECT count(*) FROM lines) AS 넣을_줄_기대9,
  (SELECT count(*) FROM lines l JOIN erp_prepayments p ON p.source_key = l.source_key) AS 이미_들어간_줄_기대0,
  (SELECT SUM(CASE WHEN entry_type = 'deposit' THEN amount ELSE -amount END) FROM lines) AS 넣을_합계_기대9947600,
  (SELECT SUM(CASE WHEN p.entry_type = 'deposit' THEN p.amount ELSE -p.amount END) FROM erp_prepayments p JOIN tgt USING (alias_id) WHERE p.direction = 'customer') AS 지금_별칭_잔액_기대21435000;
