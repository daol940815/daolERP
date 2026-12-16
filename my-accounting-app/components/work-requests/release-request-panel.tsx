'use client'

import { useState } from 'react'
import Link from 'next/link'
import { Badge, Button } from '@/components/ui/kit'
import { confirmDialog } from '@/components/ui/confirm-dialog'
import type { ReleasePanelData } from '@/lib/work-request-release'

// 확인 해제 요청(907) — 업무 요청 상세 위쪽. 받는 사람(결제 확인 수정 권한)이 여기서 바로 확인 해제할 수 있다.
//   해제 = 결제 확인의 매칭 해제와 같다(사유 '결제 기록 수정 필요(입력자 요청)', 이력 · 분개 영향 동일). 해제되면 요청은 자동 처리 보고.
const won = (n: number) => n.toLocaleString('ko-KR')
const METHOD: Record<string, string> = { card: '카드결제', transfer: '계좌이체', invoice: '계산서 발행' }
export type ReleasePanel = ReleasePanelData & { can_release: boolean }

export default function ReleaseRequestPanel({ data, isAssignee, onDone }: { data: ReleasePanel; isAssignee: boolean; onDone: () => void }) {
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState<string | null>(null)
  const rec = data.record
  const release = async () => {
    if (!rec) return
    if (!(await confirmDialog('이 결제 기록의 확인을 해제합니다. 붙어 있던 수금 매칭이 풀리고 기록은 매칭 대기로 돌아가 입력자가 고칠 수 있게 됩니다. 계속할까요?'))) return
    setBusy(true); setErr(null)
    const res = await fetch(`/api/payment-records/${rec.id}/confirm`, {
      method: 'DELETE', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ reason: { code: 'record_fix', text: '결제 기록 수정 필요(입력자 요청)' } }),
    })
    const j = await res.json().catch(() => ({}))
    setBusy(false)
    if (!res.ok) { setErr(j.error ?? '확인 해제에 실패했습니다.'); return }
    onDone()
  }
  return (
    <div className="mt-4 rounded-xl border border-orange-300 bg-orange-50 p-4">
      <div className="flex flex-wrap items-center gap-2">
        <b className="text-sm text-slate-900">확인 해제할 결제 기록</b>
        {rec ? (rec.confirmed ? <Badge tone="green">매칭 완료</Badge> : <Badge tone="amber">확인 해제됨 — 입력자가 고칠 수 있음</Badge>) : <Badge tone="gray">기록이 지워짐</Badge>}
      </div>
      {rec && (
        <div className="mt-2 text-sm text-slate-900 leading-relaxed">
          {METHOD[rec.method] ?? rec.method} {rec.pay_date} · <b className="tabular-nums">{won(rec.amount)}원</b>
          {rec.approval_number && <span className="text-slate-700"> · 승인번호 {rec.approval_number}</span>}
          {rec.confirmed_at && <span className="text-slate-700"> · 확인 {rec.confirmed_by_name ?? '시스템'} {rec.confirmed_at.slice(5, 16).replace('T', ' ')}</span>}
          {data.orders.length > 0 && (
            <div className="text-slate-700">주문 {data.orders.map((o, i) => <span key={o.id}>{i > 0 && ', '}<Link href={`/orders/${o.id}`} className="text-blue-700 underline">{o.order_no ?? '주문'}</Link></span>)}</div>
          )}
        </div>
      )}
      {rec?.confirmed && isAssignee && (
        data.can_release ? (
          <div className="mt-3 flex flex-wrap items-center gap-2">
            <Button variant="primary" size="sm" disabled={busy} onClick={release}>{busy ? '해제 중…' : '이 기록 확인 해제'}</Button>
            <span className="text-xs text-slate-700">결제 확인 › 매칭 완료 목록의 매칭 해제와 같습니다. 해제하면 이 요청은 자동으로 처리 보고됩니다. 해제하면 안 되는 건이면 진행 메모로 이유를 적고 반려하세요.</span>
          </div>
        ) : <div className="mt-2 text-xs text-slate-700">확인 해제는 수금 · 정산 작업 수정 권한이 필요합니다.</div>
      )}
      {err && <div className="mt-2 rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-700">{err}</div>}
    </div>
  )
}
