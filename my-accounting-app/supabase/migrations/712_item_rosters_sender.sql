-- =====================================================
-- 712_item_rosters_sender.sql
-- 품목별 배송명단 · 발주서 발송인 = 보내는분 명의 (사용자 승인 2026-12-08, 시안 docs/mockups/품목별_배송명단_시안.html)
--
-- 1) 품목 줄 고유 번호 line_key — 상담 품목(erp_consultation_items) · 주문 품목(erp_order_items)
--    상담 저장은 품목을 지웠다 다시 넣으므로 행 id가 바뀐다. 화면이 이 번호를 들고 다니며 다시 보내고,
--    상담 → 주문 전환 때 같은 번호를 이어받는다. 같은 상품을 옵션별로 두 줄 적어도 줄마다 명단이 따로 붙는다.
--    기존 행은 ADD COLUMN 의 기본값(gen_random_uuid)으로 줄마다 다른 번호가 채워진다.
-- 2) 명단 줄(erp_delivery_roster_rows): line_key(붙은 품목 줄) · sender_name(명단에 적힌 발송인 — 비면 보내는분 명의 → 다올커머스)
-- 3) 품목 줄별 원본 파일 기록(erp_delivery_roster_files) — 품목 줄에서 올린 엑셀 원본 (Storage 버킷 delivery-rosters 그대로)
-- 4) 주문서 보내는분 명의(erp_orders.sender_name) — 상담일지(erp_consultations.sender_name)에서 전환 때 이어받고, 직접 입력 주문도 지정
-- 5) 기존 명단 줄 연결 보정(데이터 변경): 상품명이 그 상담 · 주문 안에서 한 줄에만 맞으면 그 줄 번호를 넣는다.
--    두 줄 이상 맞으면 개별 품목 한 줄로 좁혀 보고, 그래도 여러 줄이면 비워 둔다(화면에서 '미연결'로 보이고 직접 고른다).
--
-- 실행 전 확인(드라이런) — 아래 SELECT 로 보정 대상 건수를 먼저 볼 수 있다:
--   SELECT COUNT(*) AS 명단줄_전체 FROM erp_delivery_roster_rows;
-- =====================================================

-- ── 1) 품목 줄 고유 번호 ──────────────────────────────
ALTER TABLE erp_consultation_items ADD COLUMN IF NOT EXISTS line_key UUID DEFAULT gen_random_uuid();
ALTER TABLE erp_order_items        ADD COLUMN IF NOT EXISTS line_key UUID DEFAULT gen_random_uuid();
UPDATE erp_consultation_items SET line_key = gen_random_uuid() WHERE line_key IS NULL;
UPDATE erp_order_items        SET line_key = gen_random_uuid() WHERE line_key IS NULL;
CREATE INDEX IF NOT EXISTS idx_consult_items_line_key ON erp_consultation_items(line_key);
CREATE INDEX IF NOT EXISTS idx_order_items_line_key   ON erp_order_items(line_key);
COMMENT ON COLUMN erp_consultation_items.line_key IS '품목 줄 고유 번호 (712) — 저장해도 유지, 주문 전환 때 주문 품목으로 승계, 배송명단 연결 키';
COMMENT ON COLUMN erp_order_items.line_key IS '품목 줄 고유 번호 (712) — 상담 품목에서 승계, 배송명단(erp_delivery_roster_rows.line_key) 연결 키';

-- ── 2) 명단 줄: 품목 줄 · 발송인 ──────────────────────
ALTER TABLE erp_delivery_roster_rows ADD COLUMN IF NOT EXISTS line_key UUID;
ALTER TABLE erp_delivery_roster_rows ADD COLUMN IF NOT EXISTS sender_name TEXT;
CREATE INDEX IF NOT EXISTS idx_roster_rows_line ON erp_delivery_roster_rows(roster_id, line_key);
COMMENT ON COLUMN erp_delivery_roster_rows.line_key IS '붙은 품목 줄 (712) — 상담 · 주문 품목 line_key. NULL = 미연결(옛 명단은 상품명 연결)';
COMMENT ON COLUMN erp_delivery_roster_rows.sender_name IS '명단에 적힌 발송인 (712) — 비면 발주서는 보내는분 명의 → 다올커머스';

-- ── 3) 품목 줄별 원본 파일 ────────────────────────────
CREATE TABLE IF NOT EXISTS erp_delivery_roster_files (
  id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  roster_id     UUID NOT NULL REFERENCES erp_delivery_rosters(id) ON DELETE CASCADE,
  line_key      UUID NOT NULL,                                   -- 올린 품목 줄
  order_id      UUID REFERENCES erp_orders(id) ON DELETE CASCADE, -- 주문 화면에서 올렸으면 그 주문 (상담에서 올렸으면 NULL)
  file_name     TEXT NOT NULL,                                   -- 원본 파일명 (한글 그대로)
  storage_path  TEXT NOT NULL,                                   -- delivery-rosters 버킷 경로 (ASCII)
  uploaded_by   UUID REFERENCES employees(id) ON DELETE SET NULL,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_roster_files ON erp_delivery_roster_files(roster_id, line_key);
ALTER TABLE erp_delivery_roster_files ENABLE ROW LEVEL SECURITY;
COMMENT ON TABLE erp_delivery_roster_files IS '품목 줄에서 올린 배송명단 원본 파일 (712) — 다시 올리면 그 줄의 이전 파일은 지운다';

-- ── 4) 주문서 보내는분 명의 ───────────────────────────
ALTER TABLE erp_orders ADD COLUMN IF NOT EXISTS sender_name TEXT;
COMMENT ON COLUMN erp_orders.sender_name IS '보내는분 명의 (712) — 발주서 발송인. 비면 다올커머스. 상담 전환 때 상담 값 승계';
-- 이미 상담에서 전환된 주문은 상담의 보내는분 명의를 이어받는다 (빈 칸만)
UPDATE erp_orders o SET sender_name = c.sender_name
  FROM erp_consultations c
 WHERE o.consultation_id = c.id AND o.sender_name IS NULL
   AND NULLIF(TRIM(c.sender_name), '') IS NOT NULL;

-- ── 5) 기존 명단 줄 연결 보정 ─────────────────────────
-- 5-1) 상담 명단 중 아직 주문에 넘어가지 않은 줄 → 상담 품목 줄
WITH cand AS (
  SELECT r.id AS row_id, ci.line_key, ci.order_kind,
         COUNT(*) OVER (PARTITION BY r.id) AS n_all,
         COUNT(*) FILTER (WHERE ci.order_kind = '개별') OVER (PARTITION BY r.id) AS n_ind
    FROM erp_delivery_roster_rows r
    JOIN erp_delivery_rosters h ON h.id = r.roster_id
    JOIN erp_consultation_items ci ON ci.consultation_id = h.consultation_id
   WHERE r.line_key IS NULL AND r.order_id IS NULL AND r.item_name IS NOT NULL
     AND ci.parent_line_no IS NULL AND COALESCE(ci.is_shipping, false) = false
     AND lower(regexp_replace(ci.item_name, '\s+', '', 'g')) = lower(regexp_replace(r.item_name, '\s+', '', 'g'))
), pick AS (
  SELECT row_id, line_key FROM cand WHERE n_all = 1
  UNION ALL
  SELECT row_id, line_key FROM cand WHERE n_all > 1 AND n_ind = 1 AND order_kind = '개별'
)
UPDATE erp_delivery_roster_rows r SET line_key = p.line_key FROM pick p WHERE r.id = p.row_id;

-- 5-2) 주문에 연결된 줄 → 그 주문의 (취소 안 된) 품목 줄
WITH cand AS (
  SELECT r.id AS row_id, oi.line_key, oi.order_kind,
         COUNT(*) OVER (PARTITION BY r.id) AS n_all,
         COUNT(*) FILTER (WHERE oi.order_kind = '개별') OVER (PARTITION BY r.id) AS n_ind
    FROM erp_delivery_roster_rows r
    JOIN erp_order_items oi ON oi.order_id = r.order_id
   WHERE r.line_key IS NULL AND r.order_id IS NOT NULL AND r.item_name IS NOT NULL
     AND oi.parent_line_no IS NULL AND COALESCE(oi.is_canceled, false) = false
     AND lower(regexp_replace(oi.item_name, '\s+', '', 'g')) = lower(regexp_replace(r.item_name, '\s+', '', 'g'))
), pick AS (
  SELECT row_id, line_key FROM cand WHERE n_all = 1
  UNION ALL
  SELECT row_id, line_key FROM cand WHERE n_all > 1 AND n_ind = 1 AND order_kind = '개별'
)
UPDATE erp_delivery_roster_rows r SET line_key = p.line_key FROM pick p WHERE r.id = p.row_id;

-- ── 검증 (실행 후) ───────────────────────────────────────
-- 기대: 품목줄번호_기대2 = 2 / 명단칸_기대2 = 2 / 파일표_기대1 = 1 / 주문명의칸_기대1 = 1 / 번호없는품목_기대0 = 0
-- 명단줄_전체 · 명단줄_연결됨 · 명단줄_미연결 은 참고(미연결은 상품명이 맞지 않던 줄 — 화면에서 직접 고름)
SELECT
  (SELECT COUNT(*) FROM information_schema.columns
    WHERE column_name = 'line_key' AND table_name IN ('erp_consultation_items', 'erp_order_items')) AS 품목줄번호_기대2,
  (SELECT COUNT(*) FROM information_schema.columns
    WHERE table_name = 'erp_delivery_roster_rows' AND column_name IN ('line_key', 'sender_name')) AS 명단칸_기대2,
  (SELECT COUNT(*) FROM information_schema.tables WHERE table_name = 'erp_delivery_roster_files') AS 파일표_기대1,
  (SELECT COUNT(*) FROM information_schema.columns WHERE table_name = 'erp_orders' AND column_name = 'sender_name') AS 주문명의칸_기대1,
  (SELECT COUNT(*) FROM erp_consultation_items WHERE line_key IS NULL)
    + (SELECT COUNT(*) FROM erp_order_items WHERE line_key IS NULL) AS 번호없는품목_기대0,
  (SELECT COUNT(*) FROM erp_delivery_roster_rows) AS 명단줄_전체,
  (SELECT COUNT(*) FROM erp_delivery_roster_rows WHERE line_key IS NOT NULL) AS 명단줄_연결됨,
  (SELECT COUNT(*) FROM erp_delivery_roster_rows WHERE line_key IS NULL) AS 명단줄_미연결,
  (SELECT COUNT(*) FROM erp_orders WHERE sender_name IS NOT NULL) AS 명의있는주문;
