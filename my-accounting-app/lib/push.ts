// PC 알림(Web Push) — 공용 타입·라벨 (업무요청 트랙 ⑦, 2026-11-03). 서버·브라우저 공용(환경변수 접근 없음).
// 받을 알림 종류는 구독(기기)마다 prefs 에 두며, 키가 없으면 켠 것으로 본다. 주문 수정 승인은 제도 폐지(2026-08-25)로 제외.

export type PushKind = 'wr_new' | 'wr_result' | 'wr_memo' | 'wr_closed' | 'wr_due_today' | 'leave_approve' | 'order_req' | 'order_done' | 'order_reply' | 'order_reply_wait' | 'sched_remind' | 'sched_change' | 'proj_todo_due'
export const PUSH_KINDS: PushKind[] = ['wr_new', 'wr_result', 'wr_memo', 'wr_closed', 'wr_due_today', 'leave_approve', 'order_req', 'order_done', 'order_reply', 'order_reply_wait', 'sched_remind', 'sched_change', 'proj_todo_due']
export const PUSH_KIND_LABEL: Record<PushKind, string> = {
  wr_new: '새 업무 요청을 받았을 때',
  wr_result: '내 요청이 반려 · 처리 보고됐을 때',
  wr_memo: '내 요청 · 내 담당 요청에 진행 메모가 달렸을 때',
  wr_closed: '내 담당 요청이 완료 확정 · 취소됐을 때',
  wr_due_today: '오늘 마감 요청 (아침 09:00 1회)',
  leave_approve: '휴가 결재 요청 (결재 권한자)',
  order_req: '상담일지 주문 진행 요청을 받았을 때 (미처리 시 다음 날 아침 09:00 1회 더)',
  order_done: '내가 요청 · 상담한 주문이 입력됐을 때',
  order_reply: '내가 요청 · 상담한 주문에 완료 회신이 왔을 때',
  order_reply_wait: '회신 안 한 주문 (입력 다음 날 아침 09:00 1회)',
  sched_remind: '일정 알림 — 전일 09:00 · 13:00, 당일 09:00, 시작 1시간 전',
  sched_change: '내 일정이 추가 · 변경 · 취소됐을 때',
  proj_todo_due: '프로젝트 할 일 마감 임박 — 오늘 · 내일 마감인데 안 끝난 할 일 (아침 09:00 1회)',
}
// 화면에 남는 방식(2026-11-18 사용자 결정): 진행 메모 · 아침 오늘 마감 알림은 몇 초 뒤 저절로 내려가고(Windows 알림 센터로),
//  나머지는 눌러서 확인해야 내려간다(requireInteraction — 크롬 · 엣지 Windows 지원). 서비스 워커는 발송 본문의 sticky 만 따른다.
//  아침 정기 알림 중 주문 진행 요청 재알림(order_req) · 회신 안 한 주문(order_reply_wait)은 남는 쪽.
// 일정(1500): 1시간 전 알림만 남고(발송 시 sticky: true 로 지정), 나머지 일정 알림 · 추가 · 변경 · 취소는 저절로 내려간다.
export const PUSH_AUTO_DISMISS: PushKind[] = ['wr_memo', 'wr_due_today', 'sched_remind', 'sched_change']
export const pushSticky = (kind: PushKind) => !PUSH_AUTO_DISMISS.includes(kind)
export type PushPrefs = Partial<Record<PushKind, boolean>>
export const prefOn = (prefs: PushPrefs | null | undefined, kind: PushKind) => prefs?.[kind] !== false

export interface PushSubRow {
  id: string
  endpoint: string
  device_label: string | null
  user_agent: string | null
  enabled: boolean
  prefs: PushPrefs
  last_used_at: string | null
  last_error: string | null
  created_at: string
}

// 푸시 본문 — 서비스 워커(public/sw.js)가 읽는 모양
export interface PushPayload { title: string; body: string; url: string; tag?: string; kind: PushKind; sticky?: boolean }   // sticky 는 발송 시 kind 로 채운다

// 브라우저 UA → 기기 이름 기본값 ("Chrome · Windows")
export function deviceLabelFrom(ua: string): string {
  const b = /Edg\//.test(ua) ? 'Edge' : /OPR\//.test(ua) ? 'Opera' : /Whale\//.test(ua) ? 'Whale' : /Chrome\//.test(ua) ? 'Chrome' : /Safari\//.test(ua) ? 'Safari' : /Firefox\//.test(ua) ? 'Firefox' : '브라우저'
  const os = /Windows/.test(ua) ? 'Windows' : /Mac OS X/.test(ua) && !/iPhone|iPad/.test(ua) ? 'Mac' : /iPhone|iPad/.test(ua) ? 'iOS' : /Android/.test(ua) ? 'Android' : /Linux/.test(ua) ? 'Linux' : 'PC'
  return `${b} · ${os}`
}
// "나중에" 를 눌렀을 때 다시 묻기까지 (브라우저별 localStorage)
export const PUSH_LATER_KEY = 'push-later-until'
export const PUSH_LATER_DAYS = 7
