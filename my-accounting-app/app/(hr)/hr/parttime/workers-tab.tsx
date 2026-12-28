'use client'
// 아르바이트 관리 › 근무자 탭 (211) — 근무 조건(기간 · 시급 · 시간 · 요일 · 담당) 목록, 근무 요약, 서류 첨부, 계좌 · 주민번호.
// 예상 급여 · 정산 금액은 급여 열람 권한자에게만 보인다(서버가 내려주지 않음).
import Link from 'next/link'
import { useCallback, useEffect, useMemo, useState } from 'react'
import { Badge, Button, Card, Chip, Field, FilterRow, Input, KpiCard, KpiGrid, TableCard, tbl, type Tone } from '@/components/ui/kit'
import { Modal } from '@/components/ui/modal'
import { confirmDialog } from '@/components/ui/confirm-dialog'
import AttachmentBox from '@/components/attachments/AttachmentBox'
import { fmtDur, won } from '@/lib/parttime'
import type { TermRow } from '@/lib/parttime-server'
import { fmtDateTime, getJson, postJson, workDaysLabel } from '@/components/parttime/common'
import TermForm, { hm5, termBody, type StaffOpt, type TermDraft } from '@/components/parttime/term-form'

interface WorkerRow {
  term: TermRow; workedDays: number; confirmedDays: number; confirmedMin: number; pending: number; missing: number
  estimate: number | null; docs: number; state: 'upcoming' | 'working' | 'ended'
  settlement: { id: string; version: number; net: number | null; paid_on: string | null; sent_at: string | null } | null
}
interface WorkersData { rows: WorkerRow[]; seasons: { id: string; name: string }[]; salary: boolean; canEdit: boolean; minWage: number; staff: StaffOpt[] }

const API = '/api/hr/parttime'
const STATE: Record<WorkerRow['state'], { label: string; tone: Tone }> = { upcoming: { label: '시작 전', tone: 'blue' }, working: { label: '근무 중', tone: 'green' }, ended: { label: '끝남', tone: 'gray' } }
type Filter = 'all' | WorkerRow['state'] | 'todo'

export default function WorkersTab() {
  const [data, setData] = useState<WorkersData | null>(null)
  const [err, setErr] = useState<string | null>(null)
  const [season, setSeason] = useState('')
  const [filter, setFilter] = useState<Filter>('all')
  const [q, setQ] = useState('')
  const [open, setOpen] = useState<WorkerRow | null>(null)

  const load = useCallback(async () => {
    const r = await getJson<WorkersData>(`${API}?view=workers${season ? `&season=${season}` : ''}`)
    if (r.error) setErr(r.error); else { setErr(null); setData(r.data) }
  }, [season])
  useEffect(() => { load() }, [load])

  const rows = useMemo(() => data?.rows ?? [], [data])
  const counts = useMemo(() => ({
    all: rows.length,
    working: rows.filter(r => r.state === 'working').length,
    upcoming: rows.filter(r => r.state === 'upcoming').length,
    ended: rows.filter(r => r.state === 'ended').length,
    todo: rows.filter(r => r.pending + r.missing > 0).length,
  }), [rows])
  const shown = rows.filter(r => (filter === 'all' || (filter === 'todo' ? r.pending + r.missing > 0 : r.state === filter))
    && (!q || `${r.term.employee.name} ${r.term.employee.login_id ?? ''}`.includes(q)))

  if (err) return <Card><p className="text-sm text-red-700">{err}</p></Card>
  if (!data) return <p className="text-sm text-slate-600">불러오는 중…</p>

  return (
    <div>
      <FilterRow className="mb-1">
        <span className="text-xs font-bold text-slate-700">시즌</span>
        <Chip on={!season} onClick={() => setSeason('')}>전체</Chip>
        {data.seasons.map(s => <Chip key={s.id} on={season === s.id} onClick={() => setSeason(s.id)}>{s.name}</Chip>)}
      </FilterRow>
      <KpiGrid cols={5}>
        <KpiCard label="전체" value={counts.all} active={filter === 'all'} onClick={() => setFilter('all')} />
        <KpiCard label="근무 중" value={counts.working} tone="green" active={filter === 'working'} onClick={() => setFilter('working')} />
        <KpiCard label="시작 전" value={counts.upcoming} tone="blue" active={filter === 'upcoming'} onClick={() => setFilter('upcoming')} />
        <KpiCard label="끝남" value={counts.ended} active={filter === 'ended'} onClick={() => setFilter('ended')} />
        <KpiCard label="확인 대기 · 누락 있음" value={counts.todo} tone={counts.todo ? 'amber' : 'default'} active={filter === 'todo'} onClick={() => setFilter('todo')} />
      </KpiGrid>
      <FilterRow className="mb-2">
        <Input className="max-w-xs" fieldSize="sm" placeholder="이름 · 아이디 검색" value={q} onChange={e => setQ(e.target.value)} />
      </FilterRow>
      <TableCard>
        <table className={tbl.table}>
          <thead>
            <tr>
              <th className={tbl.th}>이름</th><th className={tbl.th}>근무 기간</th><th className={tbl.th}>조건</th><th className={tbl.th}>담당</th>
              <th className={tbl.thNum}>출근 · 확인</th><th className={tbl.thNum}>확인 시간</th><th className={tbl.th}>할 일</th>
              {data.salary && <th className={tbl.thNum}>예상 급여</th>}
              <th className={tbl.th}>정산</th><th className={tbl.th}>서류</th><th className={tbl.th}></th>
            </tr>
          </thead>
          <tbody>
            {shown.map(r => {
              const t = r.term
              return (
                <tr key={t.id} className={tbl.tr}>
                  <td className={tbl.td}>
                    <button type="button" className={`${tbl.name} hover:underline`} onClick={() => setOpen(r)}>{t.employee.name}</button>
                    <Badge tone={STATE[r.state].tone} className="ml-1">{STATE[r.state].label}</Badge>
                    <span className={tbl.sub}>{t.employee.login_id ?? '-'}{t.season_name ? ` · ${t.season_name}` : ''}</span>
                  </td>
                  <td className={`${tbl.td} whitespace-nowrap`}>{t.start_date.slice(5)} ~ {t.end_date.slice(5)}</td>
                  <td className={tbl.td}>{won(t.hourly_rate)}원<span className={tbl.sub}>{hm5(t.work_start)}~{hm5(t.work_end)} · {workDaysLabel(t.work_days)}</span></td>
                  <td className={tbl.td}>{t.supervisor_name ?? <span className="text-slate-500">-</span>}</td>
                  <td className={tbl.tdNum}>{r.workedDays}일 · {r.confirmedDays}일</td>
                  <td className={tbl.tdNum}>{fmtDur(r.confirmedMin)}</td>
                  <td className={tbl.td}>
                    {r.pending > 0 && <Badge tone="amber" className="mr-1">확인 대기 {r.pending}</Badge>}
                    {r.missing > 0 && <Badge tone="red">누락 {r.missing}</Badge>}
                    {!r.pending && !r.missing && <span className="text-slate-500">-</span>}
                  </td>
                  {data.salary && <td className={tbl.tdNum}>{r.estimate !== null ? won(r.estimate) : '-'}</td>}
                  <td className={tbl.td}>
                    {r.settlement ? (
                      <>
                        <Badge tone={r.settlement.paid_on ? 'green' : 'blue'}>{r.settlement.paid_on ? `지급 ${r.settlement.paid_on.slice(5)}` : `확정 ${r.settlement.version}판`}</Badge>
                        <span className={tbl.sub}>{r.settlement.sent_at ? `명세서 보냄 ${fmtDateTime(r.settlement.sent_at)}` : '명세서 안 보냄'}</span>
                      </>
                    ) : <span className="text-slate-500">{r.state === 'ended' ? '정산 전' : '-'}</span>}
                  </td>
                  <td className={tbl.td}>{r.docs ? `${r.docs}개` : <span className="text-slate-500">없음</span>}</td>
                  <td className={`${tbl.td} whitespace-nowrap`}>
                    <Link className="text-sm font-semibold text-blue-700 hover:underline mr-2" href={`/hr/parttime?tab=work&term=${t.id}`}>근무 기록</Link>
                    {data.salary && <Link className="text-sm font-semibold text-blue-700 hover:underline" href={`/hr/parttime?tab=settle&term=${t.id}`}>정산</Link>}
                  </td>
                </tr>
              )
            })}
            {!shown.length && <tr><td colSpan={data.salary ? 11 : 10} className={tbl.empty}>{rows.length ? '조건에 맞는 근무자가 없습니다.' : '아직 근무자가 없습니다. 모집 · 면접 탭에서 합격자 계정을 만들면 여기에 나옵니다.'}</td></tr>}
          </tbody>
        </table>
      </TableCard>
      <p className="mt-2 text-xs text-slate-600">서류(근로계약서 · 보안서약서 · 통장 사본 · 미성년자 동의서)는 이름을 눌러 첨부합니다.</p>
      {open && <WorkerModal row={open} data={data} onClose={() => setOpen(null)} onChanged={() => { setOpen(null); load() }} />}
    </div>
  )
}

function WorkerModal({ row, data, onClose, onChanged }: { row: WorkerRow; data: WorkersData; onClose: () => void; onChanged: () => void }) {
  const t = row.term
  const [edit, setEdit] = useState(false)
  const [d, setD] = useState<TermDraft>({
    start_date: t.start_date, end_date: t.end_date, hourly_rate: String(t.hourly_rate), work_start: hm5(t.work_start), work_end: hm5(t.work_end),
    break_start: hm5(t.break_start), break_end: hm5(t.break_end), work_days: t.work_days, supervisor_id: t.supervisor_id ?? '', duties: t.duties ?? '',
  })
  const [err, setErr] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  const save = async () => {
    setBusy(true)
    const r = await postJson(API, { action: 'term_update', term_id: t.id, ...termBody(d) })
    setBusy(false)
    if (r.error) setErr(r.error); else onChanged()
  }
  const cancel = async () => {
    if (!(await confirmDialog(`${t.employee.name}의 이 근무 조건을 취소할까요? 확인한 근무 기록도 지워지고, 다른 근무가 없으면 내일부터 로그인이 막힙니다. 출퇴근 원본 기록은 남습니다.`, { danger: true, confirmLabel: '근무 조건 취소' }))) return
    const r = await postJson(API, { action: 'term_cancel', term_id: t.id })
    if (r.error) setErr(r.error); else onChanged()
  }

  return (
    <Modal title={`${t.employee.name} (${t.employee.login_id ?? '-'})`} desc={`${t.season_name ?? '시즌 없음'} · ${t.start_date} ~ ${t.end_date}`} size="xl" onClose={onClose}
      footer={edit
        ? <><Button onClick={() => setEdit(false)}>취소</Button><Button variant="primary" disabled={busy} onClick={save}>근무 조건 저장</Button></>
        : <Button onClick={onClose}>닫기</Button>}>
      {edit ? (
        <TermForm d={d} set={p => setD(v => ({ ...v, ...p }))} staff={data.staff} minWage={data.minWage} />
      ) : (
        <div className="grid md:grid-cols-2 gap-4">
          <div>
            <div className="text-xs font-bold text-slate-700 mb-1">근무 조건</div>
            <dl className="grid grid-cols-[6rem_1fr] gap-y-1 text-sm">
              <dt className="text-slate-600">시급</dt><dd className="text-slate-900">{won(t.hourly_rate)}원</dd>
              <dt className="text-slate-600">근무 시간</dt><dd className="text-slate-900">{hm5(t.work_start)}~{hm5(t.work_end)} (휴게 {hm5(t.break_start) || '-'}~{hm5(t.break_end) || '-'})</dd>
              <dt className="text-slate-600">근무 요일</dt><dd className="text-slate-900">{workDaysLabel(t.work_days)}</dd>
              <dt className="text-slate-600">담당 직원</dt><dd className="text-slate-900">{t.supervisor_name ?? '-'}</dd>
              <dt className="text-slate-600">맡을 일</dt><dd className="text-slate-900">{t.duties ?? '-'}</dd>
              <dt className="text-slate-600">연락처</dt><dd className="text-slate-900">{t.employee.phone ?? '-'}</dd>
            </dl>
            {data.canEdit && (
              <div className="mt-3 flex gap-1.5">
                <Button size="sm" onClick={() => setEdit(true)}>근무 조건 고치기</Button>
                {!row.settlement && <Button size="sm" variant="danger" onClick={cancel}>근무 조건 취소</Button>}
              </div>
            )}
            <PayInfoBox employeeId={t.employee_id} canEdit={data.canEdit} holder={t.employee.name} />
          </div>
          <AttachmentBox ownerType="parttime_term" ownerId={t.id} title="서류 (근로계약서 · 보안서약서 · 통장 사본 등)" />
        </div>
      )}
      {err && <p className="mt-2 text-sm text-red-700">{err}</p>}
    </Modal>
  )
}

interface PayInfo { bank_name: string | null; account_masked: string | null; account_holder: string | null; rrn_masked: string | null; updated_at: string }

function PayInfoBox({ employeeId, canEdit, holder }: { employeeId: string; canEdit: boolean; holder: string }) {
  const [info, setInfo] = useState<PayInfo | null>(null)
  const [ready, setReady] = useState(true)
  const [shown, setShown] = useState<{ account?: string; rrn?: string }>({})
  const [edit, setEdit] = useState(false)
  const [f, setF] = useState({ bank_name: '', account: '', account_holder: holder, rrn: '' })
  const [err, setErr] = useState<string | null>(null)

  const load = useCallback(async () => {
    const r = await getJson<{ info: PayInfo | null; encryptionReady: boolean }>(`${API}?view=payinfo&employee=${employeeId}`)
    if (r.error) { setErr(r.error); return }
    setInfo(r.data!.info); setReady(r.data!.encryptionReady)
    if (r.data!.info) setF(v => ({ ...v, bank_name: r.data!.info!.bank_name ?? '', account_holder: r.data!.info!.account_holder ?? holder }))
  }, [employeeId, holder])
  useEffect(() => { load() }, [load])

  const reveal = async (field: 'account' | 'rrn') => {
    const r = await postJson<{ value: string }>(API, { action: 'payinfo_view', employee_id: employeeId, field })
    if (r.error) setErr(r.error); else setShown(v => ({ ...v, [field]: r.data!.value }))
  }
  const save = async () => {
    const r = await postJson(API, { action: 'payinfo_save', employee_id: employeeId, ...f })
    if (r.error) { setErr(r.error); return }
    setEdit(false); setShown({}); setF(v => ({ ...v, account: '', rrn: '' })); load()
  }

  return (
    <div className="mt-4 rounded-lg border border-slate-300 p-3">
      <div className="flex items-center gap-2 mb-1">
        <span className="text-xs font-bold text-slate-700 mr-auto">급여 계좌 · 주민번호</span>
        {canEdit && !edit && <Button size="sm" variant="link" onClick={() => setEdit(true)}>{info ? '고치기' : '넣기'}</Button>}
      </div>
      {edit ? (
        ready ? (
          <div className="grid grid-cols-2 gap-2">
            <Field label="은행"><Input fieldSize="sm" value={f.bank_name} onChange={e => setF(v => ({ ...v, bank_name: e.target.value }))} /></Field>
            <Field label="예금주"><Input fieldSize="sm" value={f.account_holder} onChange={e => setF(v => ({ ...v, account_holder: e.target.value }))} /></Field>
            <Field label="계좌번호" hint="비우면 그대로"><Input fieldSize="sm" autoComplete="off" value={f.account} onChange={e => setF(v => ({ ...v, account: e.target.value }))} /></Field>
            <Field label="주민등록번호" hint="비우면 그대로"><Input fieldSize="sm" autoComplete="off" value={f.rrn} onChange={e => setF(v => ({ ...v, rrn: e.target.value }))} /></Field>
            <div className="col-span-2 flex gap-1.5 justify-end"><Button size="sm" onClick={() => setEdit(false)}>취소</Button><Button size="sm" variant="primary" onClick={save}>저장</Button></div>
          </div>
        ) : <p className="text-sm text-amber-700">암호화 키가 없어 저장할 수 없습니다.</p>
      ) : info ? (
        <dl className="grid grid-cols-[6rem_1fr] gap-y-1 text-sm">
          <dt className="text-slate-600">계좌</dt>
          <dd className="text-slate-900">{info.bank_name ?? ''} {shown.account ?? info.account_masked ?? '-'} {info.account_holder ? `(${info.account_holder})` : ''}
            {canEdit && info.account_masked && !shown.account && <Button size="sm" variant="link" onClick={() => reveal('account')}>전체 보기</Button>}</dd>
          <dt className="text-slate-600">주민번호</dt>
          <dd className="text-slate-900">{shown.rrn ?? info.rrn_masked ?? '-'}
            {canEdit && info.rrn_masked && !shown.rrn && <Button size="sm" variant="link" onClick={() => reveal('rrn')}>전체 보기</Button>}</dd>
        </dl>
      ) : <p className="text-sm text-slate-600">아직 넣지 않았습니다.</p>}
      <p className="mt-1 text-xs text-slate-600">암호화해 저장합니다. 전체 보기는 누가 언제 봤는지 기록이 남습니다.</p>
      {err && <p className="mt-1 text-sm text-red-700">{err}</p>}
    </div>
  )
}
