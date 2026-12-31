'use client'

// 매출처 삭제 — 화면 흐름 한 곳 (매출처 목록 · 매출처 상세가 함께 쓴다, 2026-12-29 사용자 제안 "삭제하기 전에 확인창을 한 번 띄워주는게")
//   전: "삭제할까요? 연결된 데이터가 있으면 비활성을 안내합니다"를 한 번 묻고 바로 지웠다. 막히는 경우가 대부분이던 때의 문구라
//       '확인'을 누르면 정말 지워진다는 것이 드러나지 않았다(끝난 담당자 · 표기 연결이 삭제를 막지 않게 되면서 실제로 지워지기 시작).
//   후: 먼저 서버에 물어본다(지울 수 있는가 · 함께 지워지는 것) →
//       지울 수 없으면 이유와 함께 비활성 처리를 제안 / 지울 수 있으면 "매출처 삭제" 창에서 되돌릴 수 없음과 함께 지워지는 것을 보여 주고 [삭제]를 받는다.
import { alertDialog, confirmDialog } from '@/components/ui/confirm-dialog'

interface DeletePreview {
  name: string
  linked: Record<string, number>          // 삭제를 막는 연결(있으면 지울 수 없다)
  ended_contacts: string[]                // 함께 지워지는 이전 거래처 담당자(표시 이름)
  ended_staff: number                     // 함께 지워지는 해제된 담당직원 기록
  name_links: number                      // 함께 지워지는 담당자 표기 연결
  empty_labels?: string[]                 // 함께 지워지는 주문 표기(주문 · 선결제 원장이 없는 것, 2026-12-31)
  error?: string
}

export type VendorDeleteOutcome = 'deleted' | 'deactivated' | 'none'

export async function deleteVendorFlow(vendorId: string, vendorName: string): Promise<VendorDeleteOutcome> {
  const pr = await fetch(`/api/vendor-hub/${vendorId}?delete_preview=1`)
  const pv = await pr.json().catch(() => ({})) as DeletePreview
  if (!pr.ok) { await alertDialog(pv.error ?? '삭제할 수 있는지 확인하지 못했습니다. 잠시 뒤 다시 시도하세요.'); return 'none' }

  const deactivate = async (summary: string): Promise<VendorDeleteOutcome> => {
    if (!(await confirmDialog(`'${vendorName}'은(는) 연결된 데이터가 있어 삭제할 수 없습니다.\n(${summary})\n\n대신 비활성 처리할까요? 이력 · 회계 연결은 그대로 남고 입력 목록에서만 빠집니다.`,
      { title: '삭제할 수 없는 매출처', confirmLabel: '비활성 처리', danger: false }))) return 'none'
    const r2 = await fetch(`/api/vendor-hub/${vendorId}`, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ is_active: false }) })
    if (!r2.ok) { await alertDialog('비활성 처리에 실패했습니다.'); return 'none' }
    return 'deactivated'
  }
  const summaryOf = (linked: Record<string, number>) => Object.entries(linked).map(([k, v]) => `${k} ${v}건`).join(' · ')

  if (Object.keys(pv.linked ?? {}).length) return deactivate(summaryOf(pv.linked))

  const gone = [
    pv.ended_contacts?.length ? `이전 거래처 담당자 ${pv.ended_contacts.length}명(${pv.ended_contacts.slice(0, 5).join(', ')}${pv.ended_contacts.length > 5 ? ' 외' : ''})의 이 매출처 소속 이력 — 고객 기록은 남고, 고객 메모에 '이전 소속: ${vendorName}'이 적힙니다` : '',
    pv.ended_staff ? `해제된 담당직원 기록 ${pv.ended_staff}건` : '',
    pv.name_links ? `담당자 표기 연결 ${pv.name_links}건` : '',
    pv.empty_labels?.length ? `주문이 없는 주문 표기 ${pv.empty_labels.length}개(${pv.empty_labels.slice(0, 3).join(', ')}${pv.empty_labels.length > 3 ? ' 외' : ''})` : '',
  ].filter(Boolean)
  const msg = `'${vendorName}' 매출처를 삭제합니다.\n삭제하면 되돌릴 수 없습니다.\n\n`
    + (gone.length ? `함께 지워지는 것\n${gone.map(g => `· ${g}`).join('\n')}` : '주문 · 상담일지 · 계산서 등 연결된 데이터는 없습니다.')
    + `\n\n나중에 다시 쓸 수 있는 곳이면 삭제 대신 비활성 처리를 쓰세요.`
  if (!(await confirmDialog(msg, { title: '매출처 삭제', confirmLabel: '삭제', danger: true }))) return 'none'

  const res = await fetch(`/api/vendor-hub/${vendorId}`, { method: 'DELETE' })
  const json = await res.json().catch(() => ({})) as { linked?: Record<string, number>; error?: string }
  if (res.ok) return 'deleted'
  // 확인하는 사이에 연결이 생긴 경우(다른 사람이 주문을 저장 등)
  if (res.status === 409) return deactivate(summaryOf(json.linked ?? {}))
  await alertDialog(json.error ?? '삭제에 실패했습니다.')
  return 'none'
}
