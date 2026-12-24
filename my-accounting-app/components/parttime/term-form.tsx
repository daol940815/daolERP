'use client'
// 근무 조건 입력 칸 묶음 (211) — 합격 → 계정 만들기 창과 근무자 탭의 [근무 조건 고치기] 창이 같이 쓴다.
import { Field, Input, Select, chipCls } from '@/components/ui/kit'
import { WEEK_LABELS } from './common'

export interface StaffOpt { id: string; name: string; position: string | null; team: string | null }
export interface TermDraft {
  start_date: string; end_date: string; hourly_rate: string
  work_start: string; work_end: string; break_start: string; break_end: string
  work_days: number[]; supervisor_id: string; duties: string
}
export const hm5 = (t: string | null | undefined) => (t ? t.slice(0, 5) : '')

export function termBody(d: TermDraft): Record<string, unknown> {
  return { ...d, hourly_rate: Number(d.hourly_rate.replace(/,/g, '')) }
}

export default function TermForm({ d, set, staff, minWage }: { d: TermDraft; set: (p: Partial<TermDraft>) => void; staff: StaffOpt[]; minWage: number }) {
  const rate = Number(d.hourly_rate.replace(/,/g, ''))
  const low = Number.isFinite(rate) && rate > 0 && rate < minWage
  const toggleDay = (n: number) => set({ work_days: d.work_days.includes(n) ? d.work_days.filter(x => x !== n) : [...d.work_days, n].sort() })
  return (
    <div className="grid grid-cols-2 gap-3">
      <Field label="근무 시작일" required><Input type="date" value={d.start_date} onChange={e => set({ start_date: e.target.value })} /></Field>
      <Field label="근무 종료일" required hint="다음 날부터 로그인 차단"><Input type="date" value={d.end_date} onChange={e => set({ end_date: e.target.value })} /></Field>
      <Field label="시급(원)" required hint={`최저임금 ${minWage.toLocaleString('ko-KR')}원`}>
        <Input inputMode="numeric" value={d.hourly_rate} onChange={e => set({ hourly_rate: e.target.value })} />
        {low && <span className="text-xs text-red-700">최저임금보다 낮습니다.</span>}
      </Field>
      <Field label="담당 직원" hint="근무 확인을 맡는 사람">
        <Select kind="pick" value={d.supervisor_id} onChange={e => set({ supervisor_id: e.target.value })}>
          <option value="">(정하지 않음 — 인사 · 총무가 확인)</option>
          {staff.map(s => <option key={s.id} value={s.id}>{s.name}{s.position ? ` ${s.position}` : ''}{s.team ? ` · ${s.team}` : ''}</option>)}
        </Select>
      </Field>
      <Field label="근무 시간"><div className="flex items-center gap-1.5"><Input type="time" value={d.work_start} onChange={e => set({ work_start: e.target.value })} /><span className="text-slate-600">~</span><Input type="time" value={d.work_end} onChange={e => set({ work_end: e.target.value })} /></div></Field>
      <Field label="휴게 시간" hint="자동 차감"><div className="flex items-center gap-1.5"><Input type="time" value={d.break_start} onChange={e => set({ break_start: e.target.value })} /><span className="text-slate-600">~</span><Input type="time" value={d.break_end} onChange={e => set({ break_end: e.target.value })} /></div></Field>
      <div className="col-span-2">
        <span className="block mb-1 text-xs font-bold text-slate-700">근무 요일 <span className="text-red-600">*</span></span>
        <div className="flex gap-1.5 flex-wrap">
          {[1, 2, 3, 4, 5, 6, 0].map(n => <button key={n} type="button" className={chipCls(d.work_days.includes(n))} onClick={() => toggleDay(n)}>{WEEK_LABELS[n]}</button>)}
        </div>
      </div>
      <Field label="맡을 일" className="col-span-2"><Input value={d.duties} onChange={e => set({ duties: e.target.value })} placeholder="예: 주문 입력 보조 · 배송명단 정리" /></Field>
    </div>
  )
}
