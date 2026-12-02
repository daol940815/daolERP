import RequestsBoard from './requests-board'

// 주문 진행 요청 (2026-12-02 실무자 요청 · 사용자 승인) — 상담일지에서 보낸 · 받은 주문 진행 요청만 모아 보는 화면.
// 탭 ?tab=inbox(내가 받은, 기본)|outbox(내가 보낸), ?card= 요약 카드 미리 선택(알림 링크). 새 요청은 상담일지에서 보낸다.
export default function OrderRequestsPage({ searchParams }: { searchParams: { tab?: string; card?: string } }) {
  const tab = searchParams.tab === 'outbox' ? 'outbox' : 'inbox'
  return <RequestsBoard key={tab} tab={tab} initialCard={searchParams.card ?? null} />
}
