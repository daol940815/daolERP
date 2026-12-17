'use client'

// 매출처 관리 › "미연결 표기 N" (2026-12-17 — 개편 2단계)
// 어느 매출처에도 붙어 있지 않은데 주문 · 선결제 원장이 달린 주문 표기. 그 주문의 매출 · 미수는 어느 매출처 집계에도 잡히지 않는다.
// 0건이면 회색 칩(눌리지 않음). 연결은 거래처 관리 수정 권한(창은 매출처 상세의 "주문 표기 옮기기"와 같은 것).
import { useCallback, useEffect, useState } from 'react'
import { Modal } from '@/components/ui/modal'
import { Button, btnCls, tbl } from '@/components/ui/kit'
import { LabelMoveDialog, attachedText } from './[vendorId]/names-panel'

interface Unlinked { id: string; erp_name: string; orders: number; live_orders: number; ledger_lines: number; last_order_date: string | null }

export default function UnlinkedLabelsChip({ onChanged }: { onChanged: () => void }) {
  const [rows, setRows] = useState<Unlinked[]>([])
  const [canEdit, setCanEdit] = useState(false)
  const [open, setOpen] = useState(false)
  const [move, setMove] = useState<Unlinked | null>(null)
  const [msg, setMsg] = useState<string | null>(null)
  const [loaded, setLoaded] = useState(false)

  const load = useCallback(async () => {
    const res = await fetch('/api/vendor-hub/names?unlinked=1')
    if (!res.ok) return
    const json = await res.json().catch(() => ({}))
    setRows(json.labels ?? []); setCanEdit(!!json.can_edit); setLoaded(true)
  }, [])
  useEffect(() => { load() }, [load])

  // 0건이어도 늘 보인다(2026-12-18 사용자 결정 — 업체 불일치 칩과 같게). 불러오기 전 · 실패했을 때만 숨긴다
  if (!loaded && !open) return null
  const none = rows.length === 0
  return (
    <>
      <button onClick={() => setOpen(true)} disabled={none && !open}
        title={none ? '어느 매출처에도 붙어 있지 않은 주문 표기가 없습니다' : '어느 매출처에도 붙어 있지 않은 주문 표기 — 그 주문의 매출 · 미수가 집계에 잡히지 않습니다'}
        className={`px-2.5 py-1 rounded-full text-xs font-bold border ${none ? 'bg-white text-slate-600 border-slate-300 cursor-default' : 'bg-amber-50 text-amber-800 border-amber-300'}`}>
        미연결 표기 {rows.length}
      </button>
      {open && (
        <Modal title="미연결 주문 표기" size="lg" onClose={() => setOpen(false)}
          desc="주문에 찍힌 표기가 어느 매출처에도 붙어 있지 않습니다. 이 주문들의 매출 · 미수 · 선결제는 어느 매출처에도 잡히지 않으니, 맞는 매출처에 연결해 주세요."
          footer={<Button onClick={() => setOpen(false)}>닫기</Button>}>
          {msg && <div className="mb-2 rounded-lg border border-emerald-300 bg-emerald-50 px-3 py-2 text-xs text-emerald-800">{msg}</div>}
          {!rows.length ? <div className="py-6 text-center text-sm text-slate-600">미연결 표기가 없습니다.</div> : (
            <div className="border border-slate-300 rounded-lg overflow-hidden">
              <table className={tbl.table}>
                <thead><tr><th className={tbl.th}>주문 표기</th><th className={tbl.th}>달려 있는 것</th><th className={tbl.th}>마지막 주문</th><th className={tbl.th}></th></tr></thead>
                <tbody>
                  {rows.map(r => (
                    <tr key={r.id} className={tbl.tr}>
                      <td className={tbl.td}><b>{r.erp_name}</b></td>
                      <td className={tbl.td}>{attachedText(r)}</td>
                      <td className={`${tbl.td} text-slate-600`}>{r.last_order_date ?? '-'}</td>
                      <td className={`${tbl.td} text-right whitespace-nowrap`}>
                        {canEdit
                          ? <button onClick={() => setMove(r)} className={btnCls('primary', 'sm')}>매출처에 연결</button>
                          : <span className="text-xs text-slate-600">거래처 관리 수정 권한 필요</span>}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </Modal>
      )}
      {move && (
        <LabelMoveDialog label={{ id: move.id, erp_name: move.erp_name }} onClose={() => setMove(null)}
          onDone={async m => { setMove(null); setMsg(m); await load(); onChanged() }} />
      )}
    </>
  )
}
