-- =====================================================
-- 1604_project_order_season.sql
-- 프로젝트 내역 트랙 — 프로젝트가 주문시기로 주문을 읽는다 (2026-12-28 사용자 "주문시기 연결로 진행")
--
--  - projects.order_seasons : 이 프로젝트에 넣을 주문시기(예: {27설}). 품목 주문시기(erp_order_items.order_season, 708)가
--    이 값인 주문은 '프로젝트 주문'으로 따로 지정하지 않아도 프로젝트의 금액 · 수금 현황에 들어간다(저장 없음 — 그때그때 원본에서 읽음).
--  - '상시'는 넣지 않는다(라우트가 막음). 같은 주문시기는 프로젝트 한 곳에만(라우트가 막음 — 두 프로젝트에 같은 돈이 잡히지 않게).
--  - 주문 쪽에서 직접 다른 프로젝트로 지정한 주문은 그 지정이 우선(주문시기로 다시 잡지 않음).
--
-- 실행 전 화면: 프로젝트 수정 창의 '연결할 주문시기' 저장 시 "1604 필요" 안내, 나머지는 그대로.
-- 재실행 안전(IF NOT EXISTS).
-- =====================================================

ALTER TABLE projects ADD COLUMN IF NOT EXISTS order_seasons TEXT[] NOT NULL DEFAULT '{}';

COMMENT ON COLUMN projects.order_seasons IS '이 프로젝트에 넣을 주문시기(품목 order_season, 예: 27설) — 1604';

-- 검증
SELECT count(*) FILTER (WHERE cardinality(order_seasons) > 0) AS with_season, count(*) AS projects FROM projects;
