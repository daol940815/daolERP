import RequireEdit from '@/components/permissions/require-edit'
import OrderForm from '../order-form'

// 신규 주문 — consult: 상담일지 전환 프리필 / reissue: 취소·재등록 프리필 (511)
//  group: 보내는분 그룹(713) — 보내는분이 둘 이상인 상담은 그룹마다 주문서를 쓴다(값 = 보내는분, 빈 값 = 보내는분 없음 그룹)
export default function NewOrderPage({ searchParams }: { searchParams: { consult?: string; reissue?: string; group?: string } }) {
  return (
    <RequireEdit group="orders" title="신규 주문" backHref="/orders" backLabel="주문내역으로">
      <OrderForm consultId={searchParams.consult} reissueId={searchParams.reissue} groupSender={searchParams.group} />
    </RequireEdit>
  )
}
