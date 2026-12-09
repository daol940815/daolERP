'use client'

import { useState } from 'react'
import { Modal } from '@/components/ui/modal'
import { btnCls } from '@/components/ui/kit'

// 고객 카드 열람 기록 (1315, 2026-12-07) — 계정 관리 화면의 마스터 전용 카드. 접속 기록 점검용(누가 · 언제 · 어느 카드 · 어느 화면).
interface Row { id: string; at: string; by: string | null; screen: string; card: string; owner: string }
const kst = (iso: string) => new Date(new Date(iso).getTime() + 9 * 3600000).toISOString().slice(0, 16).replace('T', ' ')

export default function CardViewLogCard() {
  const [rows, setRows] = useState<Row[] | null>(null)
  const [err, setErr] = useState<string | null>(null)
  const open = async () => {
    setErr(null); setRows([])
    const res = await fetch('/api/employees/card-views', { cache: 'no-store' })
    const j = await res.json().catch(() => ({}))
    if (!res.ok) { setErr(j.error ?? '불러오지 못했습니다.'); return }
    setRows(j.rows ?? [])
  }
  return (
    <div className="bg-white border border-slate-300 rounded-xl px-4 py-3 mb-4 flex items-center justify-between gap-3 flex-wrap">
      <div>
        <div className="text-sm font-bold text-slate-900">고객 카드 열람 기록</div>
        <div className="text-xs text-slate-600">카드번호 전체 · 유효기간을 누가 · 언제 · 어느 화면에서 봤는지 확인합니다. 한 달에 한 번 점검하세요.</div>
      </div>
      <button onClick={open} className={btnCls('secondary', 'sm')}>열람 기록 보기</button>
      {rows && (
        <Modal title="고객 카드 열람 기록" desc="최근 300건 · 카드번호는 가려진 번호로만 보입니다" size="xl" onClose={() => setRows(null)}
          footer={<button onClick={() => setRows(null)} className={btnCls('secondary')}>닫기</button>}>
          {err ? <div className="text-sm text-red-700">{err}</div>
            : rows.length === 0 ? <div className="text-sm text-slate-500 py-6 text-center">열람 기록이 없습니다.</div>
            : (
              <div className="overflow-x-auto">
                <table className="w-full text-sm min-w-[40rem]">
                  <thead><tr className="text-left">
                    <th className="py-1.5 pr-3 whitespace-nowrap">시각</th><th className="py-1.5 pr-3">본 사람</th><th className="py-1.5 pr-3">화면</th>
                    <th className="py-1.5 pr-3">카드</th><th className="py-1.5">매출처 · 고객</th>
                  </tr></thead>
                  <tbody>
                    {rows.map(r => (
                      <tr key={r.id} className="border-b border-slate-200">
                        <td className="py-1.5 pr-3 tabular-nums text-slate-700 whitespace-nowrap">{kst(r.at)}</td>
                        <td className="py-1.5 pr-3 whitespace-nowrap">{r.by ?? '-'}</td>
                        <td className="py-1.5 pr-3 whitespace-nowrap">{r.screen}</td>
                        <td className="py-1.5 pr-3 font-mono text-xs">{r.card}</td>
                        <td className="py-1.5">{r.owner}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
        </Modal>
      )}
    </div>
  )
}
