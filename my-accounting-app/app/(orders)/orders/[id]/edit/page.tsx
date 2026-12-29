import RequireEdit from '@/components/permissions/require-edit'
import OrderForm from '../../order-form'

// 주문 수정 (당일: 직접 반영 / 익일 이후: 수정 요청 접수)
export default function EditOrderPage({ params }: { params: { id: string } }) {
  return (
    <RequireEdit group="orders" title="주문 수정" backHref={`/orders/${params.id}`} backLabel="주문 상세로">
      <OrderForm orderId={params.id} />
    </RequireEdit>
  )
}
