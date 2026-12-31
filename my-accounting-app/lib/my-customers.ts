// 내 담당 지점 · 담당 고객으로 가는 주소 (2026-12-03 — '내 고객' 메뉴 폐지, 사용자 결정)
// 매출처 관리 (지점) · (고객) 화면을 담당직원 = 로그인 직원으로 걸어서 연다. staff=me 는 화면이 API의 me_name 으로 바꿔 끼운다.
// 지점은 기간도 전체 기간(period=all) — 당년이면 해가 바뀔 때 지난해 미수가 빠진다.
export const MY_BRANCHES_HREF = '/sales-hub?staff=me&period=all'
export const MY_CUSTOMERS_HREF = '/sales-hub/contacts?staff=me'

// 매출처 관리 (지점)의 담당직원 필터 값 — '담당직원 없음'(자사 담당직원이 한 명도 지정되지 않은 지점, 2026-12-31).
// 직원 이름과 겹치지 않는 값이어야 한다. 화면 필터 · 주소(?staff=) · 엑셀이 같은 값을 쓴다.
export const STAFF_NONE = '__none'
