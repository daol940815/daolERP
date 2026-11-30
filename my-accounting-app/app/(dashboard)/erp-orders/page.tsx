import { redirect } from 'next/navigation'

// 회계 · 재무 'ERP 주문내역'은 2026-11-30 삭제(사용자 결정) — 옛 ERP 업로드용 화면이었고, 같은 주문 표를
// 영업 · 주문 › 주문내역(/orders)이 업로드분 · 직접 입력분 모두 보여준다. 옛 주소는 주문내역으로 보낸다.
// ?q=주문번호 는 주문번호 검색 조건으로 바꾸고 기간은 비운다(오래된 주문도 보이게).
export default function LegacyErpOrdersPage({ searchParams }: { searchParams: Record<string, string | string[] | undefined> }) {
  const q = typeof searchParams.q === 'string' ? searchParams.q.trim() : ''
  if (!q) redirect('/orders')
  const p = new URLSearchParams({ c: `order_no:${q}`, from: '', to: '' })
  redirect(`/orders?${p}`)
}
