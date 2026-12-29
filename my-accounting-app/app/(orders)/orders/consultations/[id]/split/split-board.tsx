'use client'

import { useCanEdit } from '@/components/permissions/perm-context'
import { useCallback, useEffect, useState } from 'react'
import { useRouter } from 'next/navigation'
import { Badge, Page, PageHeader, TableCard, btnCls, tbl } from '@/components/ui/kit'
import { confirmDialog } from '@/components/ui/confirm-dialog'
import { payPresetLine, type PayGroupEntry } from '@/lib/consult-groups'

// 보내는분별 주문서 (713) — 시안 docs/mockups/보내는분별_분할주문_결제요청_시안.html 3번
//  · 그룹마다 [이 그룹 주문서 작성] → 주문서(보내는분 명의 잠금 · 그 그룹 품목만) → 저장하면 이 화면으로 돌아온다.
//  · 모든 그룹의 주문서를 써야 상담이 '주문전환'이 된다. 남은 그룹을 주문하지 않으려면 '전환 마감'.
interface Group {
  sender: string; label: string; summary: string; total: number; main_count: number; converted: boolean
  orders: { id: string; order_no: string | null }[]; entry: PayGroupEntry
}
interface Data {
  consult: { id: string; status: string; consult_date: string; bank_name: string | null; branch_name: string | null; manager_name: string | null; vendor_id: string | null; contact_id: string | null; deleted_at?: string | null }
  group_state: { groups: Group[]; multi: boolean; done: number; partial: boolean }
  pay_names: Record<string, string>
}
const won = (n: number) => n.toLocaleString('ko-KR')

export default function SplitBoard({ consultId }: { consultId: string }) {
  const canWrite = useCanEdit('orders')
  const router = useRouter()
  const [data, setData] = useState<Data | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  const load = useCallback(async () => {
    const res = await fetch(`/api/orders-portal/consultations/${consultId}`, { cache: 'no-store' })
    const json = await res.json().catch(() => ({}))
    if (!res.ok) { setError(json.error ?? '상담일지를 불러오지 못했습니다.'); return }
    setData(json as Data); setError(null)
  }, [consultId])
  useEffect(() => { load() }, [load])

  if (error) return <Page><div className="px-4 py-3 bg-red-50 border border-red-200 text-red-700 text-sm rounded-lg">{error}</div></Page>
  if (!data) return <Page><div className="text-center py-16 text-slate-500">로딩 중...</div></Page>

  const c = data.consult
  const gs = data.group_state
  const where = [c.bank_name, c.branch_name].filter(Boolean).join(' ') || '상담'
  const left = gs.groups.filter(g => !g.converted)
  const closedOrDeleted = c.status === '종결' || !!c.deleted_at
  const linked = !!c.vendor_id && !!c.contact_id
  const finish = async () => {
    if (!(await confirmDialog(`남은 그룹(${left.map(g => g.label).join(', ')})은 주문하지 않고 상담을 '주문전환'으로 마감할까요?\n마감한 뒤에도 이 화면에서 남은 그룹의 주문서를 쓸 수 있습니다.`))) return
    setBusy(true)
    const res = await fetch(`/api/orders-portal/consultations/${consultId}`, {
      method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action: 'finish_split' }),
    })
    const json = await res.json().catch(() => ({}))
    setBusy(false)
    if (!res.ok) { setError(json.error ?? '처리 실패'); return }
    load()
  }

  return (
    <Page>
      <PageHeader title="보내는분별 주문서"
        desc={`${where} 상담 · ${c.consult_date} — 보내는분마다 주문서를 1건씩 씁니다(주문서 한 건 = 보내는분 한 명)`}
        actions={<button type="button" onClick={() => router.push(`/orders/consultations/${consultId}`)} className={btnCls('secondary', 'md')}>상담일지로</button>} />

      {!gs.multi && (
        <div className="mb-3 px-4 py-2.5 bg-slate-50 border border-slate-300 text-slate-900 text-sm rounded-lg">
          이 상담은 보내는분이 하나입니다 — 주문서 한 건으로 전환합니다.
        </div>
      )}
      {!linked && (
        <div className="mb-3 px-4 py-2.5 bg-amber-50 border border-amber-200 text-amber-800 text-sm rounded-lg">
          주문처 · 담당자가 마스터에 연결되지 않은 상담은 전환할 수 없습니다 — 상담일지에서 먼저 연결해 주세요.
        </div>
      )}

      <TableCard>
        <table className={tbl.table}>
          <thead>
            <tr>
              <th className={tbl.th}>보내는분</th>
              <th className={tbl.th}>품목</th>
              <th className={tbl.thNum}>상담 합계</th>
              <th className={tbl.th}>결제 진행 요청</th>
              <th className={tbl.th}>주문서</th>
            </tr>
          </thead>
          <tbody>
            {gs.groups.map(g => (
              <tr key={g.sender} className={`${tbl.tr} ${!g.converted ? 'bg-amber-50/40' : ''}`}>
                <td className={tbl.td}><span className={tbl.name}>{g.label}</span></td>
                <td className={tbl.td}>{g.summary || <span className="text-slate-500">본 상품 없음</span>}</td>
                <td className={tbl.tdNum}>{won(g.total)}원</td>
                <td className={tbl.td}>
                  {g.entry.sent
                    ? <a href={`/me/requests/${g.entry.sent.request_id}`} className="text-blue-700 hover:underline">보냄 — 업무 요청 보기</a>
                    : g.entry.pay_request
                      ? <span>{payPresetLine(g.entry.pay_request, id => data.pay_names[id])}<span className={tbl.sub}>{g.converted ? '상담에서 정했지만 주문서에서 보내지 않음' : '주문서에 미리 채워집니다 — 저장할 때 나갑니다'}</span></span>
                      : <span className="text-slate-600">{g.converted ? '보내지 않음' : '상담에서 안 정함 — 주문서에서 정할 수 있음'}</span>}
                </td>
                <td className={tbl.td}>
                  <div className="flex items-center gap-2 flex-wrap">
                    {g.converted && <Badge tone="green">전환 완료</Badge>}
                    {g.orders.map(o => <a key={o.id} href={`/orders/${o.id}`} className="text-blue-700 hover:underline tabular-nums">{o.order_no ?? '주문'}</a>)}
                    {canWrite && !g.converted && !closedOrDeleted && (
                      <button type="button" disabled={!linked}
                        onClick={() => router.push(`/orders/new?consult=${consultId}&group=${encodeURIComponent(g.sender)}`)}
                        className={btnCls('primary', 'sm')}>이 그룹 주문서 작성</button>
                    )}
                  </div>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </TableCard>

      {gs.multi && !closedOrDeleted && (
        left.length > 0 ? (
          <div className="mt-3 px-4 py-2.5 bg-amber-50 border border-amber-200 text-amber-900 text-sm rounded-lg flex items-center gap-3 flex-wrap">
            <span>
              <b>{left.length}그룹이 남았습니다</b>
              {c.status === '진행중'
                ? ` — 모든 그룹의 주문서를 써야 상담이 '주문전환'이 됩니다. 지금 나가도 상담일지 목록에 '부분 전환 ${gs.done}/${gs.groups.length}'로 남습니다.`
                : ' — 전환 마감된 상담입니다. 필요하면 남은 그룹의 주문서를 지금 써도 됩니다.'}
            </span>
            {canWrite && gs.partial && (
              <button type="button" disabled={busy} onClick={finish} className={btnCls('secondary', 'sm', 'ml-auto')}>남은 그룹은 주문하지 않음 — 전환 마감</button>
            )}
          </div>
        ) : (
          <div className="mt-3 px-4 py-2.5 bg-emerald-50 border border-emerald-200 text-emerald-800 text-sm rounded-lg">
            모든 그룹의 주문서를 썼습니다 — 상담이 &lsquo;주문전환&rsquo;이 되었습니다.
          </div>
        )
      )}
      <div className="mt-2 text-xs text-slate-600">
        택배비 · 매입배송비는 주문서마다 그 주문의 박스 수로 다시 계산됩니다 — 주문을 나누면 상담 때 합계와 달라질 수 있습니다.
        한 품목 안에서 받는 사람마다 명의가 다르면 배송명단 줄의 발송인으로 적습니다(그 줄만 덮어씁니다).
      </div>
    </Page>
  )
}
