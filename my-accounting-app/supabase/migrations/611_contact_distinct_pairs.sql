-- =====================================================
-- 611_contact_distinct_pairs.sql  (매입처 허브 트랙 세션에서 작업 — 대상은 매출처 고객(거래처 담당자), docs/purchase-hub-track.md)
-- '같은 번호 다른 고객' 확인에서 "다른 사람"으로 고른 쌍 (2026-12-28 사용자 확정 — 고객 겸임 관리)
--
-- 같은 휴대폰 번호인데 인물이 둘 이상인 묶음을 고객 목록에서 보여 주고, 사람이 판단한다(자동으로 합치지 않는다).
--   같은 사람 → 합치기(기본: 합치고 이동 / 또는 합치고 겸임) — 기존 인물 병합(contact merge)으로 처리, 이 표는 쓰지 않는다.
--   다른 사람 → 이 표에 쌍을 남겨 다시 묻지 않는다.
-- 적용 완료 2026-12-28 (다른사람_확인쌍 0).
-- 미적용 환경: 목록은 정상, '다른 사람' 버튼만 실패 안내(611 필요).
-- =====================================================

CREATE TABLE IF NOT EXISTS contact_distinct_pairs (
  contact_a   UUID NOT NULL REFERENCES contacts(id) ON DELETE CASCADE,
  contact_b   UUID NOT NULL REFERENCES contacts(id) ON DELETE CASCADE,
  decided_by  TEXT,
  decided_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (contact_a, contact_b),
  CHECK (contact_a < contact_b)          -- 쌍은 작은 id 먼저 한 번만
);

ALTER TABLE contact_distinct_pairs ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "contact_distinct_pairs_all" ON contact_distinct_pairs;
CREATE POLICY "contact_distinct_pairs_all" ON contact_distinct_pairs FOR ALL USING (true) WITH CHECK (true);

COMMENT ON TABLE contact_distinct_pairs IS '같은 번호지만 다른 사람으로 확인한 고객 쌍 — 고객 목록 같은 번호 확인에서 다시 묻지 않는다. 611';

-- 검증 — 표가 생겼는지(처음엔 0행)
SELECT COUNT(*) AS 다른사람_확인쌍 FROM contact_distinct_pairs;
