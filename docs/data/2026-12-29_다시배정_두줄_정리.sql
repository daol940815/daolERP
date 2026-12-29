-- [다시 배정]이 새 줄을 만들던 동안(2026-12-29 한때) 생긴 '지금 1줄 + 끝난 1줄' 정리 — 같은 사람 · 같은 매출처
-- 화면은 이미 한 줄로 보인다(끝난 줄을 숨김). 이 SQL은 데이터도 한 줄로 만든다: 끝난 줄을 되살리고(시작일 · 직함 유지, 다올 담당 · 대표 표시는 새 줄 것), 오늘 만든 새 줄을 지운다.
-- 대상: 지금 줄의 시작일이 2026-12-29 이고 만든 날도 그날인 것 + 같은 사람 · 같은 매출처에 끝난 줄이 있는 것.
--   [다시 배정]으로 생긴 것뿐 아니라 그날 [담당자 추가] · 주문 · 상담 저장으로 같은 사람이 다시 들어온 것도 같은 모양이라 함께 잡힌다(2026-12-29 조회 5건: 버튼 1 · 그 밖 4).
-- [1] 조회 → 확인 → [2] 정리 → [1] 다시 실행(0줄 기대). 두 덩어리를 따로 실행.

-- ── [1] 조회 (데이터 변경 없음) ───────────────────────
SELECT v.name AS 매출처, c.name AS 고객, n.title AS 직함,
       o.started_at AS 끝난줄_시작, o.ended_at AS 끝난줄_종료, n.started_at AS 새줄_시작, n.created_at AS 새줄_만든때
  FROM contact_assignments n
  JOIN contact_assignments o ON o.contact_id = n.contact_id AND o.vendor_id = n.vendor_id AND o.ended_at IS NOT NULL
  JOIN contacts c ON c.id = n.contact_id JOIN vendors v ON v.id = n.vendor_id
 WHERE n.ended_at IS NULL AND n.started_at = DATE '2026-12-29' AND n.created_at::date = DATE '2026-12-29'
   AND o.ended_at = (SELECT MAX(x.ended_at) FROM contact_assignments x WHERE x.contact_id = n.contact_id AND x.vendor_id = n.vendor_id AND x.ended_at IS NOT NULL)
 ORDER BY v.name, c.name;

-- ── [2] 정리 ─────────────────────────────────────────
-- DO $$
-- DECLARE r RECORD; n_done INT := 0;
-- BEGIN
--   FOR r IN
--     SELECT n.id AS new_id, o.id AS old_id, n.staff_employee_id, n.is_representative, n.title, n.role_memo
--       FROM contact_assignments n
--       JOIN contact_assignments o ON o.contact_id = n.contact_id AND o.vendor_id = n.vendor_id AND o.ended_at IS NOT NULL
--      WHERE n.ended_at IS NULL AND n.started_at = DATE '2026-12-29' AND n.created_at::date = DATE '2026-12-29'
--        AND o.ended_at = (SELECT MAX(x.ended_at) FROM contact_assignments x WHERE x.contact_id = n.contact_id AND x.vendor_id = n.vendor_id AND x.ended_at IS NOT NULL)
--   LOOP
--     UPDATE contact_assignment_changes SET assignment_id = r.old_id WHERE assignment_id = r.new_id;   -- 직함 변경 이력은 남기는 줄로
--     DELETE FROM contact_assignments WHERE id = r.new_id;
--     UPDATE contact_assignments
--        SET ended_at = NULL, staff_employee_id = COALESCE(r.staff_employee_id, staff_employee_id), is_representative = r.is_representative,
--            title = COALESCE(r.title, title), role_memo = COALESCE(r.role_memo, role_memo)   -- 새 줄에 적은 직함 · 메모가 있으면 그것을
--      WHERE id = r.old_id;
--     n_done := n_done + 1;
--   END LOOP;
--   RAISE NOTICE '정리한 줄: %', n_done;
-- END $$;
