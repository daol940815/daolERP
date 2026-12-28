'use client'
// 아르바이트 관리 › 급여 정산 탭 (211) — 확인된 근무로 정산서를 계산(작성 중) → 남은 것 처리 → 확정(판 번호) → 지급 기록 → 명세서 복사 · 보냄 표시.
// 금액은 급여 정보 열람 권한 + 인사 · 총무 권한자만. 확정 뒤 근무를 고치면 '바뀜' 경고 → 다시 확정하면 새 판(이전 판은 남는다).
import { useCallback, useEffect, useState } from 'react'
import { Badge, Button, Card, Field, Input, SectionTitle, TableCard, chipCls, tbl } from '@/components/ui/kit'
import { confirmDialog } from '@/components/ui/confirm-dialog'
import { POLICY_CHECK_ITEMS, dateLabel, fmtDur, won, type Payslip, type Settlement, type SettleWeek } from '@/lib/parttime'
import { kstToday } from '@/lib/attendance'
import type { TermRow } from '@/lib/parttime-server'
import PayslipView from '@/components/parttime/payslip-view'
import { fmtDateTime, getJson, postJson } from '@/components/parttime/common'
import TermPicker, { useTermList } from './term-picker'

interface Version {
  id: string; version: number; status: 'confirmed' | 'superseded'; gross: number; deduction_total: number; net: number
  confirmed_at: string; confirmed_by_name: string | null; paid_on: string | null; paid_amount: number | null; paid_memo: string | null; sent_at: string | null
  payslip: Payslip
}
interface SettleData { term: TermRow; settlement: Settlement; draftPayslip: Payslip; versions: Version[]; changedSinceConfirm: boolean; phone: string | null; canEdit: boolean }

const API = '/api/hr/parttime'
const WEEK_STATUS: Record<SettleWeek['status'], string> = {
  paid: '지급', under15: '주 15시간 미만', absent: '결근 있음', last_ask: '마지막 주 — 골라 주세요', last_pay: '마지막 주 — 지급', last_skip: '마지막 주 — 안 줌', none: '-',
}

export default function SettleTab({ termId: initial }: { termId: string | null }) {
  const { items, err: listErr } = useTermList()
  const termId = initial ?? items?.find(i => i.state === 'ended' && !i.settlement?.paid_on)?.term.id ?? items?.[0]?.term.id ?? null
  const [choices, setChoices] = useState<{ last: '' | 'pay' | 'skip'; pension: string; health: string; ins: boolean }>({ last: '', pension: '', health: '', ins: false })
  const [data, setData] = useState<SettleData | null>(null)
  const [err, setErr] = useState<string | null>(null)
  const [msg, setMsg] = useState<string | null>(null)
  const [showDays, setShowDays] = useState(false)
  const [busy, setBusy] = useState(false)
  const flash = (m: string) => { setMsg(m); setTimeout(() => setMsg(null), 5000) }

  const query = `last=${choices.last}&pension=${choices.pension}&health=${choices.health}&ins=${choices.ins ? 1 : ''}`
  const load = useCallback(async () => {
    if (!termId) return
    const r = await getJson<SettleData>(`${API}?view=settle&term=${termId}&${query}`)
    if (r.error) setErr(r.error); else { setErr(null); setData(r.data) }
  }, [termId, query])
  useEffect(() => { load() }, [load])
  useEffect(() => { setChoices({ last: '', pension: '', health: '', ins: false }); setData(null) }, [termId])

  const confirm = async () => {
    if (!data) return
    const s = data.settlement
    if (!(await confirmDialog(`${data.term.employee.name} 정산을 확정할까요? 실지급 ${won(s.net)}원. 확정본은 고치지 않고, 바뀌면 다시 확정해 새 판을 만듭니다.`, { confirmLabel: '정산 확정' }))) return
    setBusy(true)
    const r = await postJson<{ version: number }>(API, { action: 'confirm_settlement', term_id: data.term.id, choices: { last: choices.last, pension: choices.pension, health: choices.health, ins: choices.ins } })
    setBusy(false)
    if (r.error) flash(r.error); else { flash(`${r.data!.version}판으로 확정했습니다.`); load() }
  }

  if (listErr) return <Card><p className="text-sm text-red-700">{listErr}</p></Card>
  if (!items) return <p className="text-sm text-slate-600">불러오는 중…</p>
  const s = data?.settlement
  const current = data?.versions.find(v => v.status === 'confirmed') ?? null
  const unchecked = s ? POLICY_CHECK_ITEMS.filter(i => !s.policy.confirmations?.[i.key]) : []
  const ended = data ? data.term.end_date <= kstToday() : false
  const hasLastAsk = s?.weeks.some(w => w.status === 'last_ask' || ((w.status === 'last_pay' || w.status === 'last_skip') && choices.last))

  return (
    <div>
      <TermPicker tab="settle" items={items} termId={termId} mode="settle" />
      {err && <Card><p className="text-sm text-red-700">{err}</p></Card>}
      {termId && !data && !err && <p className="text-sm text-slate-600">계산하는 중…</p>}
      {data && s && (
        <div className="space-y-4">
          <div className="flex items-baseline gap-2 flex-wrap">
            <h2 className="text-lg font-bold text-slate-900">{data.term.employee.name}</h2>
            <span className="text-sm text-slate-700">{s.period.start} ~ {s.period.end} · 시급 {won(s.rate)}원 · 확인 근무 {s.totals.workDays}일 {fmtDur(s.totals.regular + s.totals.overtime)}시간</span>
            {current ? <Badge tone="green">확정 {current.version}판</Badge> : <Badge tone="amber">작성 중</Badge>}
            {msg && <span className="text-sm text-slate-700">{msg}</span>}
          </div>

          {data.changedSinceConfirm && (
            <p className="rounded-lg border border-amber-300 bg-amber-50 p-2.5 text-sm text-amber-800">확정한 뒤 근무 기록이나 선택이 바뀌어 지금 계산이 확정본과 다릅니다. 맞으면 다시 확정해 새 판을 만드세요(이전 판은 기록으로 남습니다).</p>
          )}
          {(s.blockers.length > 0 || s.warnings.length > 0 || unchecked.length > 0) && (
            <Card>
              {s.blockers.length > 0 && <>
                <div className="text-sm font-bold text-red-700 mb-1">확정 전에 남은 것</div>
                <ul className="list-disc pl-5 text-sm text-slate-900 space-y-0.5">{s.blockers.map(b => <li key={b}>{b}</li>)}</ul>
              </>}
              {s.warnings.length > 0 && <ul className="mt-2 list-disc pl-5 text-sm text-amber-800 space-y-0.5">{s.warnings.map(w => <li key={w}>{w}</li>)}</ul>}
              {unchecked.length > 0 && <p className="mt-2 text-sm text-amber-800">설정 탭에서 아직 확인하지 않은 기준: {unchecked.map(i => i.label).join(', ')} — 노무사 · 세무사 확인 뒤 설정 탭에서 체크하세요.</p>}
            </Card>
          )}

          {(hasLastAsk || s.insuranceFlag) && (
            <Card>
              <SectionTitle>정산 때 고를 것</SectionTitle>
              {hasLastAsk && (
                <div className="flex items-center gap-1.5 flex-wrap mb-3">
                  <span className="text-sm text-slate-900 mr-1">근무 마지막 주 주휴수당</span>
                  <button type="button" className={chipCls(choices.last === 'pay')} onClick={() => setChoices(v => ({ ...v, last: 'pay' }))}>포함</button>
                  <button type="button" className={chipCls(choices.last === 'skip')} onClick={() => setChoices(v => ({ ...v, last: 'skip' }))}>제외</button>
                  {choices.last && <button type="button" className={chipCls(false)} onClick={() => setChoices(v => ({ ...v, last: '' }))}>다시 고르기</button>}
                  <span className="text-xs text-slate-600">근무가 그 주 중간에 끝나 다음 주 근로가 이어지지 않으면 주휴를 주지 않는 해석이 있습니다. 확인되지 않았으면 노무사에게 물어보세요.</span>
                </div>
              )}
              {s.insuranceFlag && (
                <div className="grid grid-cols-1 md:grid-cols-4 gap-3 items-end">
                  <Field label="국민연금(원)" hint="대상 아니면 0"><Input inputMode="numeric" value={choices.pension} onChange={e => setChoices(v => ({ ...v, pension: e.target.value }))} /></Field>
                  <Field label="건강보험 + 장기요양(원)" hint="대상 아니면 0"><Input inputMode="numeric" value={choices.health} onChange={e => setChoices(v => ({ ...v, health: e.target.value }))} /></Field>
                  <label className="md:col-span-2 flex items-center gap-2 text-sm text-slate-900 pb-2">
                    <input type="checkbox" checked={choices.ins} onChange={e => setChoices(v => ({ ...v, ins: e.target.checked }))} />
                    근무 1개월 이상 · 한 달 8일 이상이라 가입 대상인지 확인했습니다
                  </label>
                </div>
              )}
            </Card>
          )}

          <div>
            <SectionTitle hint="주(월~일) 단위 — 주 15시간 이상 · 그 주 근무 요일 개근이면 주휴수당">주별 근무 · 주휴</SectionTitle>
            <TableCard>
              <table className={tbl.table}>
                <thead><tr>
                  <th className={tbl.th}>주</th><th className={tbl.thNum}>근무 요일</th><th className={tbl.thNum}>출근</th><th className={tbl.thNum}>인정 시간</th>
                  <th className={tbl.thNum}>연장</th><th className={tbl.thNum}>야간</th><th className={tbl.thNum}>주 소정시간</th><th className={tbl.th}>주휴</th><th className={tbl.thNum}>주휴수당</th>
                </tr></thead>
                <tbody>
                  {s.weeks.map(w => (
                    <tr key={w.start} className={tbl.tr}>
                      <td className={`${tbl.td} whitespace-nowrap`}>{dateLabel(w.start)} ~ {dateLabel(w.end)}</td>
                      <td className={tbl.tdNum}>{w.contractDays}일</td>
                      <td className={tbl.tdNum}>{w.workedDays}일{w.attended ? '' : ' (결근)'}</td>
                      <td className={tbl.tdNum}>{fmtDur(w.regular)}</td>
                      <td className={tbl.tdNum}>{w.overtime ? fmtDur(w.overtime) : '-'}</td>
                      <td className={tbl.tdNum}>{w.night ? fmtDur(w.night) : '-'}</td>
                      <td className={tbl.tdNum}>{w.weeklyHours}시간</td>
                      <td className={tbl.td}>{w.status === 'last_ask' ? <Badge tone="amber">{WEEK_STATUS[w.status]}</Badge> : WEEK_STATUS[w.status]}</td>
                      <td className={tbl.tdNum}>{w.amount ? won(w.amount) : '-'}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </TableCard>
            <Button size="sm" variant="link" className="mt-1" onClick={() => setShowDays(v => !v)}>{showDays ? '날짜별 내역 닫기' : '날짜별 내역 보기'}</Button>
            {showDays && (
              <TableCard className="mt-1">
                <table className={tbl.table}>
                  <thead><tr>
                    <th className={tbl.th}>날짜</th><th className={tbl.th}>구분</th><th className={tbl.thNum}>인정</th><th className={tbl.thNum}>연장</th><th className={tbl.thNum}>야간</th>
                    <th className={tbl.thNum}>근로 급여 + 가산</th><th className={tbl.thNum}>공휴일 수당</th><th className={tbl.thNum}>세금 계산 일급</th>
                  </tr></thead>
                  <tbody>
                    {s.days.filter(d => d.hasRecord || d.holidayPay || d.contract).map(d => (
                      <tr key={d.date} className={tbl.tr}>
                        <td className={`${tbl.td} whitespace-nowrap`}>{dateLabel(d.date)}</td>
                        <td className={tbl.td}>{d.holidayName ?? (d.rest ? '휴일' : d.contract ? '' : '근무 요일 아님')}{d.hasRecord && !d.confirmed && <Badge tone="amber" className="ml-1">확인 전</Badge>}</td>
                        <td className={tbl.tdNum}>{d.regular ? fmtDur(d.regular) : '-'}</td>
                        <td className={tbl.tdNum}>{d.overtime ? fmtDur(d.overtime) : '-'}</td>
                        <td className={tbl.tdNum}>{d.night ? fmtDur(d.night) : '-'}</td>
                        <td className={tbl.tdNum}>{d.pay ? won(d.pay) : '-'}</td>
                        <td className={tbl.tdNum}>{d.holidayPay ? won(d.holidayPay) : '-'}</td>
                        <td className={tbl.tdNum}>{d.wage ? won(d.wage) : '-'}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </TableCard>
            )}
          </div>

          <div>
            <SectionTitle hint="정산서 내용 그대로 — 확정하기 전에 미리 봅니다">임금명세서 미리보기</SectionTitle>
            <PayslipView ps={data.draftPayslip} phone={data.phone} onMarkSent={() => undefined} />
            {data.canEdit && (
              <div className="mt-2 flex items-center gap-2 flex-wrap">
                <Button variant="primary" disabled={busy || s.blockers.length > 0 || !ended} onClick={confirm}>{current ? '다시 확정(새 판)' : '정산 확정'}</Button>
                {!ended && <span className="text-sm text-slate-700">근무 종료일({data.term.end_date}) 뒤에 확정할 수 있습니다. 그 전에는 미리보기만 됩니다.</span>}
                {ended && s.blockers.length > 0 && <span className="text-sm text-slate-700">위의 남은 것을 처리하면 확정할 수 있습니다.</span>}
              </div>
            )}
          </div>

          {data.versions.length > 0 && (
            <div>
              <SectionTitle hint="확정본은 고치지 않습니다. 새로 확정하면 이전 판은 '대체됨'으로 남습니다.">확정한 정산서</SectionTitle>
              <div className="space-y-3">
                {data.versions.map(v => <VersionBox key={v.id} v={v} phone={data.phone} canEdit={data.canEdit} onChanged={load} />)}
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  )
}

function VersionBox({ v, phone, canEdit, onChanged }: { v: Version; phone: string | null; canEdit: boolean; onChanged: () => void }) {
  const [open, setOpen] = useState(v.status === 'confirmed')
  const [pay, setPay] = useState({ paid_on: v.paid_on ?? kstToday(), paid_amount: String(v.paid_amount ?? v.net), paid_memo: v.paid_memo ?? '' })
  const [editPay, setEditPay] = useState(false)
  const [err, setErr] = useState<string | null>(null)
  const savePay = async () => {
    const r = await postJson(API, { action: 'record_payment', settlement_id: v.id, ...pay, paid_amount: Number(pay.paid_amount.replace(/,/g, '')) })
    if (r.error) setErr(r.error); else { setEditPay(false); onChanged() }
  }
  const markSent = async (undo: boolean) => {
    const r = await postJson(API, { action: 'mark_sent', settlement_id: v.id, undo })
    if (r.error) setErr(r.error); else onChanged()
  }
  return (
    <Card>
      <div className="flex items-center gap-2 flex-wrap">
        <span className="font-bold text-slate-900">{v.version}판</span>
        {v.status === 'confirmed' ? <Badge tone="green">현재</Badge> : <Badge tone="gray">대체됨</Badge>}
        <span className="text-sm text-slate-700">확정 {fmtDateTime(v.confirmed_at)} {v.confirmed_by_name ?? ''} · 지급 {won(v.gross)} · 공제 {won(v.deduction_total)} · 실지급 <b>{won(v.net)}원</b></span>
        {v.paid_on ? <Badge tone="green">지급 {v.paid_on} {won(v.paid_amount ?? 0)}원</Badge> : v.status === 'confirmed' && <Badge tone="amber">지급 전</Badge>}
        <Button size="sm" variant="link" className="ml-auto" onClick={() => setOpen(o => !o)}>{open ? '접기' : '명세서 보기'}</Button>
      </div>
      {v.status === 'confirmed' && canEdit && (
        editPay ? (
          <div className="mt-2 grid grid-cols-1 md:grid-cols-4 gap-2 items-end">
            <Field label="지급일"><Input type="date" fieldSize="sm" value={pay.paid_on} onChange={e => setPay(p => ({ ...p, paid_on: e.target.value }))} /></Field>
            <Field label="지급 금액(원)"><Input fieldSize="sm" inputMode="numeric" value={pay.paid_amount} onChange={e => setPay(p => ({ ...p, paid_amount: e.target.value }))} /></Field>
            <Field label="메모"><Input fieldSize="sm" value={pay.paid_memo} onChange={e => setPay(p => ({ ...p, paid_memo: e.target.value }))} placeholder="예: 기업은행 이체" /></Field>
            <div className="flex gap-1.5"><Button size="sm" onClick={() => setEditPay(false)}>취소</Button><Button size="sm" variant="primary" onClick={savePay}>지급 기록</Button></div>
          </div>
        ) : <Button size="sm" className="mt-2" onClick={() => setEditPay(true)}>{v.paid_on ? '지급 기록 고치기' : '지급 기록'}</Button>
      )}
      {v.paid_memo && <p className="mt-1 text-xs text-slate-600">지급 메모: {v.paid_memo}</p>}
      {err && <p className="mt-1 text-sm text-red-700">{err}</p>}
      {open && <div className="mt-3"><PayslipView ps={v.payslip} phone={phone} sentAt={v.sent_at} onMarkSent={v.status === 'confirmed' && canEdit ? markSent : undefined} /></div>}
    </Card>
  )
}
