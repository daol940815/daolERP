import SplitBoard from './split-board'

// 보내는분별 주문서 (713, 2026-12-10) — 보내는분이 둘 이상인 상담을 그룹마다 주문서로 전환하는 화면
export default function ConsultSplitPage({ params }: { params: { id: string } }) {
  return <SplitBoard consultId={params.id} />
}
