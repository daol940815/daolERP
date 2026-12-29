// 아르바이트 상담 저장 규칙 (2026-12-24 사용자 승인 — 교육 트랙 점검 5번)
//  - 아르바이트는 매출처 · 담당자를 새로 등록할 수 없다(미들웨어 `/masters` 차단). 상담 저장의 자동 판별도 이미 있는 인물만 찾는다.
//  - 아르바이트는 마스터 미연결 상담을 열 수 없으므로(2026-09-29 (b) 정책) 미연결 상태로 저장하지 않는다.
export const consultMasterLinked = (f: { vendor_id?: unknown; contact_id?: unknown }) => !!f.vendor_id && !!f.contact_id
export const PARTTIME_UNLINKED_SAVE_MSG =
  '아르바이트 계정은 지점 · 담당자를 목록에서 골라야 저장할 수 있습니다. 목록에 없는 지점 · 담당자는 담당 직원에게 등록을 요청해주세요.'
