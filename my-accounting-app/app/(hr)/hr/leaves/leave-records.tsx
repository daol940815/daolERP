'use client'

import { useState } from 'react'
import Link from 'next/link'
import PageTabs from '@/components/ui/PageTabs'
import { btnCls, chipCls } from '@/components/ui/kit'
import LeaveRequestDialog from '@/components/hr/LeaveRequestDialog'
import ProxyLeaveDialog, { type ProxyEmp } from '@/components/hr/ProxyLeaveDialog'
import { requestNotifRefresh } from '@/lib/use-notif-refresh'
import ListTab from './list-tab'
import StatusTab from './balance-status'
import GrantsTab from './balance-grants'
import RenewalTab from './balance-renewal'

// 연차 내역 화면 틀 — 제목 · 공용 버튼(휴가 대리 등록 · 휴가 신청) · 탭. 두 버튼은 어느 탭에서나 같은 창을 연다.
// 등록 · 신청이 끝나면 reloadKey 를 올려 보이는 탭이 다시 읽는다.
// 2026-12-16: 연말 · 연초 정리 → 이번 달 갱신(209, 입사일 기준 2027-01-01~). 옛 ?sub=yearend 는 renewal 로 연다(page.tsx)
export type BalanceSub = 'status' | 'grants' | 'renewal'
const SUBS: [BalanceSub, string][] = [['status', '현황'], ['grants', '부여 내역'], ['renewal', '이번 달 갱신']]

export default function LeaveRecords({ tab, sub, canBalance, canEdit, initialKpi }: {
  tab: 'list' | 'balance'; sub: BalanceSub; canBalance: boolean; canEdit: boolean; initialKpi: 'mine' | null
}) {
  const [msg, setMsg] = useState<string | null>(null)
  const [reloadKey, setReloadKey] = useState(0)
  const [requesting, setRequesting] = useState(false)
  const [proxyEmps, setProxyEmps] = useState<ProxyEmp[] | null>(null)   // 대리 등록 창 (인사 · 총무 수정 권한)
  const flash = (m: string) => { setMsg(m); setTimeout(() => setMsg(null), 4000) }
  const done = (m: string) => { flash(m); setReloadKey(k => k + 1); requestNotifRefresh() }

  const openProxy = async () => {
    const res = await fetch('/api/employees')
    const json = await res.json().catch(() => ({}))
    if (!res.ok) { flash(json.error ?? '직원 목록 조회 실패'); return }
    setProxyEmps(((json.employees ?? []) as { id: string; name: string; team: string | null; is_active: boolean; auth_user_id: string | null }[])
      .filter(e => e.is_active).map(e => ({ id: e.id, name: e.name, team: e.team, has_login: !!e.auth_user_id })))
  }

  return (
    <div>
      <div className="flex items-center gap-2 flex-wrap">
        <h1 className="text-2xl font-bold text-slate-900">연차 내역</h1>
        <div className="ml-auto flex gap-1.5">
          {canEdit && <button onClick={openProxy} className={btnCls('secondary', 'md')}>휴가 대리 등록</button>}
          <button onClick={() => setRequesting(true)} className={btnCls('primary', 'md')}>+ 휴가 신청</button>
        </div>
      </div>
      {canBalance && (
        <PageTabs className="mt-3" active={tab} tabs={[
          { key: 'list', label: '휴가 목록', href: '/hr/leaves' },
          { key: 'balance', label: '연차 관리', href: '/hr/leaves?tab=balance' },
        ]} />
      )}
      {msg && <div className="mt-3 px-4 py-2.5 bg-slate-900 text-white text-sm rounded-lg">{msg}</div>}

      {requesting && <LeaveRequestDialog onClose={() => setRequesting(false)} onDone={m => { setRequesting(false); done(m) }} />}
      {proxyEmps && (
        <ProxyLeaveDialog employees={proxyEmps} onClose={() => setProxyEmps(null)}
          onDone={m => { setProxyEmps(null); done(m) }} />
      )}

      {tab === 'list' ? <ListTab reloadKey={reloadKey} initialKpi={initialKpi} onFlash={flash} /> : (
        <div className="mt-3">
          <p className="text-sm text-slate-600">
            직원별 연차 부여 · 사용 · 잔여입니다. 사용은 승인된 연차 · 반차 · 병가에서 자동으로 계산되고(공가 · 무급휴가 · 기타는 제외),
            기본 연차를 먼저 쓰고 넘치면 보상 연차에서 뺍니다. 남은 기본 연차는 연말에 소멸하고 보상 연차만 다음 해로 넘어갑니다.
          </p>
          <div className="flex gap-1.5 mt-3 mb-4">
            {SUBS.map(([k, label]) => (
              <Link key={k} href={k === 'status' ? '/hr/leaves?tab=balance' : `/hr/leaves?tab=balance&sub=${k}`} className={chipCls(sub === k)}>{label}</Link>
            ))}
          </div>
          {sub === 'grants' ? <GrantsTab /> : sub === 'renewal' ? <RenewalTab onDone={() => setReloadKey(k => k + 1)} /> : <StatusTab reloadKey={reloadKey} />}
        </div>
      )}
    </div>
  )
}
