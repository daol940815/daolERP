'use client'
// 내 대시보드 › 내 급여 탭 — 아르바이트 본인 (211, 결정 7: 본인 예상 급여 공개).
// 확인된 근무 시간 · 예상 급여(세금 · 공제 전 근사값) · 확정된 임금명세서. 근무 확인 · 정산은 담당 직원 · 인사 · 총무가 한다.
import { useEffect, useState } from 'react'
import { Badge, Card, KpiCard, KpiGrid } from '@/components/ui/kit'
import { fmtDur, won, type Payslip } from '@/lib/parttime'
import { getJson } from '@/components/parttime/common'
import PayslipView from '@/components/parttime/payslip-view'

interface MyTerm {
  term: { id: string; season_name: string | null; start_date: string; end_date: string; hourly_rate: number; work_start: string; work_end: string; supervisor_name: string | null }
  workedDays: number; confirmedDays: number; confirmedMin: number; pending: number; missing: number; estimate: number; payslip: Payslip | null
}

export default function MyParttimePay() {
  const [terms, setTerms] = useState<MyTerm[] | null>(null)
  const [err, setErr] = useState<string | null>(null)
  useEffect(() => { getJson<{ terms: MyTerm[] }>('/api/me/parttime?view=mine').then(r => (r.error ? setErr(r.error) : setTerms(r.data!.terms))) }, [])

  if (err) return <Card><p className="text-sm text-red-700">{err}</p></Card>
  if (!terms) return <p className="text-sm text-slate-600">불러오는 중…</p>
  if (!terms.length) return <Card><p className="text-sm text-slate-700">등록된 근무가 없습니다.</p></Card>
  return (
    <div className="space-y-6">
      {terms.map(x => (
        <div key={x.term.id}>
          <div className="flex items-baseline gap-2 flex-wrap">
            <h2 className="text-lg font-bold text-slate-900">{x.term.season_name ?? '근무'}</h2>
            <span className="text-sm text-slate-700">{x.term.start_date} ~ {x.term.end_date} · 시급 {won(x.term.hourly_rate)}원 · {x.term.work_start.slice(0, 5)}~{x.term.work_end.slice(0, 5)}{x.term.supervisor_name ? ` · 담당 ${x.term.supervisor_name}` : ''}</span>
            {x.payslip ? <Badge tone="green">정산 확정</Badge> : <Badge tone="blue">정산 전</Badge>}
          </div>
          <KpiGrid cols={4}>
            <KpiCard label="출근한 날" value={`${x.workedDays}일`} sub={`담당 직원 확인 ${x.confirmedDays}일`} />
            <KpiCard label="확인된 근무 시간" value={fmtDur(x.confirmedMin)} sub="휴게 시간 뺀 시간" />
            <KpiCard label="확인 기다리는 날" value={`${x.pending + x.missing}일`} tone={x.missing ? 'red' : x.pending ? 'amber' : 'default'}
              sub={x.missing ? `출근 · 퇴근 누락 ${x.missing}일 — 담당 직원에게 알려 주세요` : '담당 직원이 확인하면 줄어듭니다'} />
            <KpiCard label={x.payslip ? '실지급액' : '예상 급여'} value={`${won(x.payslip ? x.payslip.net : x.estimate)}원`}
              sub={x.payslip ? '확정된 금액' : '확인된 근무 기준 · 세금 공제 전 · 주휴 등은 정산 때 확정'} />
          </KpiGrid>
          {x.payslip && <PayslipView ps={x.payslip} compact />}
        </div>
      ))}
    </div>
  )
}
