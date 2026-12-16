'use client'

import { useEffect, useState } from 'react'
import { btnCls } from '@/components/ui/kit'
import LeaveRequestDialog from '@/components/hr/LeaveRequestDialog'
import { requestNotifRefresh } from '@/lib/use-notif-refresh'
import { GRANT_KIND_LABEL, type GrantKind } from '@/lib/leave-balance'
import ListTab from '@/app/(hr)/hr/leaves/list-tab'

// 내 대시보드 › 내 연차 탭 (2026-12-07 사용자 결정 — 전 직원 휴가 목록은 권한자만, lib/leave-visibility.ts)
// 연차 신청 · 본인 휴가(결재 진행 · 취소 · 취소 요청) · 본인 부여 내역. 휴가 줄 · 잔여 줄은 연차 내역의 휴가 목록 부품을
// 본인 모드(selfOnly — API scope=self)로 그대로 쓴다. 계산 규칙은 인사 · 총무 트랙 원천(lib/leave-balance.ts) 하나.
interface Grant { id: string; kind: GrantKind; days: number; grant_date: string; reason: string | null }

export default function MyLeaveTab() {
  const [msg, setMsg] = useState<string | null>(null)
  const [reloadKey, setReloadKey] = useState(0)
  const [requesting, setRequesting] = useState(false)
  const [grants, setGrants] = useState<{ year: number; rows: Grant[]; period?: { kind: string; label: string } } | null>(null)
  const flash = (m: string) => { setMsg(m); setTimeout(() => setMsg(null), 4000) }

  useEffect(() => {
    fetch('/api/attendance/my-balance').then(r => r.json().then(j => ({ ok: r.ok, j })))
      .then(({ ok, j }) => setGrants(ok && j.ready ? { year: j.year, rows: Array.isArray(j.grants) ? j.grants : [], period: j.period } : null))
      .catch(() => setGrants(null))
  }, [reloadKey])

  return (
    <div>
      <div className="flex items-start justify-between gap-3 flex-wrap">
        <p className="text-sm text-slate-700">내 휴가 신청과 결재 진행, 올해 연차를 봅니다. 다른 직원의 휴가는 일정 탭 캘린더에 이름만 보입니다.</p>
        <button onClick={() => setRequesting(true)} className={btnCls('primary', 'md')}>+ 휴가 신청</button>
      </div>
      {msg && <div className="mt-3 px-4 py-2.5 bg-slate-900 text-white text-sm rounded-lg">{msg}</div>}
      {requesting && (
        <LeaveRequestDialog onClose={() => setRequesting(false)}
          onDone={m => { setRequesting(false); flash(m); setReloadKey(k => k + 1); requestNotifRefresh() }} />
      )}

      <ListTab reloadKey={reloadKey} initialKpi={null} onFlash={flash} selfOnly />

      {grants && grants.rows.length > 0 && (
        <div className="mt-6">
          <h2 className="text-sm font-semibold text-slate-900 mb-2">{grants.period && grants.period.kind !== 'year' ? `내 부여 내역 (${grants.period.label})` : `${grants.year}년 내 부여 내역`}</h2>
          <div className="bg-white border border-slate-300 rounded-xl overflow-x-auto">
            <table className="w-full text-sm">
              <thead>
                <tr>
                  <th className="py-2 px-3 text-left">날짜</th>
                  <th className="py-2 px-3 text-left">구분</th>
                  <th className="py-2 px-3 text-right">일수</th>
                  <th className="py-2 px-3 text-left">사유</th>
                </tr>
              </thead>
              <tbody>
                {grants.rows.map(g => (
                  <tr key={g.id} className="border-t border-slate-200">
                    <td className="py-2 px-3 tabular-nums whitespace-nowrap">{g.grant_date}</td>
                    <td className="py-2 px-3 whitespace-nowrap">{GRANT_KIND_LABEL[g.kind] ?? g.kind}</td>
                    <td className="py-2 px-3 text-right tabular-nums">{g.days}</td>
                    <td className="py-2 px-3 text-slate-700">{g.reason ?? '-'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <p className="text-xs text-slate-500 mt-2">기본 연차를 먼저 쓰고 넘치면 보상 연차에서 뺍니다. 남은 기본 연차는 연말에 소멸하고 보상 연차만 다음 해로 넘어갑니다. 부여가 틀리면 인사 · 총무에 요청하세요.</p>
        </div>
      )}
    </div>
  )
}
