'use client'
// 아르바이트 관리 › 모집 · 면접 탭 (211) — 시즌 → 지원자 → 면접 기록 → 결과 → 합격자 계정 만들기.
// 지원자 개인정보는 합격 여부와 관계없이 3년 보관 뒤 지운다(결정 10). 등록할 때 지원자 동의를 확인받는다.
import { useCallback, useEffect, useMemo, useState } from 'react'
import { Badge, Button, Card, Chip, Field, FilterRow, Input, KpiCard, KpiGrid, Select, TableCard, Textarea, chipCls, tbl, type Tone } from '@/components/ui/kit'
import { Modal } from '@/components/ui/modal'
import AttachmentBox from '@/components/attachments/AttachmentBox'
import {
  APPLICANT_RESULTS, APPLICANT_SOURCES, APPLICANT_STATUS_LABEL, AVAIL_LABEL, SCORE_LABEL, nextLoginId, won,
  type ApplicantStatus, type PtPolicy,
} from '@/lib/parttime'
import { kstToday } from '@/lib/attendance'
import { copyText, fmtDateTime, getJson, postJson } from '@/components/parttime/common'
import TermForm, { hm5, termBody, type StaffOpt, type TermDraft } from '@/components/parttime/term-form'

interface Season {
  id: string; name: string; start_date: string; end_date: string; headcount: number; hourly_rate: number
  work_start: string; work_end: string; duties: string | null; supervisor_id: string | null; memo: string | null; closed: boolean
}
interface Interview {
  id: string; interview_at: string | null; interviewer_ids: string[]; availability: string | null; unavailable_note: string | null
  score_experience: string | null; score_computer: string | null; score_attitude: string | null; memo: string | null
}
interface Applicant {
  id: string; season_id: string; name: string; phone: string | null; birth_date: string | null; source: string | null; wish: string | null; memo: string | null
  status: ApplicantStatus; consent_at: string | null; employee_id: string | null; purge_after: string; purged_at: string | null
  age: number | null; interview: Interview | null; account: string | null
  prev: { employee_id: string; name: string; login_id: string | null; seasons: string[] } | null
}
interface RecruitData {
  seasons: Season[]; seasonId: string | null; applicants: Applicant[]; hiredCount: number
  staff: StaffOpt[]; usedLoginIds: string[]; policy: PtPolicy; canEdit: boolean; encryptionReady: boolean
}

const API = '/api/hr/parttime'
const STATUS_TONE: Record<ApplicantStatus, Tone> = { new: 'gray', scheduled: 'blue', pass: 'green', fail: 'red', hold: 'amber', withdrawn: 'gray', no_contact: 'gray' }
type Filter = 'all' | 'new' | 'scheduled' | 'pass' | 'other'
const kstLocal = (iso: string | null) => (iso ? new Date(new Date(iso).getTime() + 9 * 3600e3).toISOString().slice(0, 16) : '')

export default function RecruitTab() {
  const [data, setData] = useState<RecruitData | null>(null)
  const [err, setErr] = useState<string | null>(null)
  const [season, setSeason] = useState<string | null>(null)
  const [filter, setFilter] = useState<Filter>('all')
  const [q, setQ] = useState('')
  const [seasonEdit, setSeasonEdit] = useState<Season | 'new' | null>(null)
  const [appEdit, setAppEdit] = useState<Applicant | 'new' | null>(null)
  const [ivEdit, setIvEdit] = useState<Applicant | null>(null)
  const [accEdit, setAccEdit] = useState<Applicant | null>(null)
  const [msg, setMsg] = useState<string | null>(null)

  const load = useCallback(async () => {
    const r = await getJson<RecruitData>(`${API}?view=recruit${season ? `&season=${season}` : ''}`)
    if (r.error) { setErr(r.error); return }
    setErr(null); setData(r.data)
    if (!season && r.data?.seasonId) setSeason(r.data.seasonId)
  }, [season])
  useEffect(() => { load() }, [load])
  const flash = (m: string) => { setMsg(m); setTimeout(() => setMsg(null), 5000) }

  const cur = data?.seasons.find(s => s.id === (season ?? data?.seasonId)) ?? null
  const apps = useMemo(() => data?.applicants ?? [], [data])
  const counts = useMemo(() => ({
    all: apps.length,
    new: apps.filter(a => a.status === 'new').length,
    scheduled: apps.filter(a => a.status === 'scheduled').length,
    pass: apps.filter(a => a.status === 'pass').length,
    other: apps.filter(a => !['new', 'scheduled', 'pass'].includes(a.status)).length,
  }), [apps])
  const shown = apps.filter(a => (filter === 'all' || (filter === 'other' ? !['new', 'scheduled', 'pass'].includes(a.status) : a.status === filter))
    && (!q || `${a.name} ${a.phone ?? ''} ${a.memo ?? ''}`.includes(q)))
  const staffName = (id: string) => data?.staff.find(s => s.id === id)?.name ?? ''

  const setStatus = async (a: Applicant, status: string) => {
    const r = await postJson(API, { action: 'applicant_status', id: a.id, status })
    if (r.error) flash(r.error); else load()
  }

  if (err) return <Card><p className="text-sm text-red-700">{err}</p></Card>
  if (!data) return <p className="text-sm text-slate-600">불러오는 중…</p>
  const canEdit = data.canEdit

  return (
    <div>
      <FilterRow className="mb-2">
        <span className="text-xs font-bold text-slate-700">시즌</span>
        {data.seasons.map(s => <Chip key={s.id} on={s.id === cur?.id} onClick={() => setSeason(s.id)}>{s.name}{s.closed ? ' (마감)' : ''}</Chip>)}
        {!data.seasons.length && <span className="text-sm text-slate-600">아직 시즌이 없습니다. 모집할 때마다 시즌을 하나 만드세요(예: 27 설).</span>}
        <span className="ml-auto flex gap-1.5">
          {canEdit && cur && <Button size="sm" onClick={() => setSeasonEdit(cur)}>시즌 고치기</Button>}
          {canEdit && <Button size="sm" onClick={() => setSeasonEdit('new')}>시즌 만들기</Button>}
          {canEdit && cur && <Button size="sm" variant="primary" onClick={() => setAppEdit('new')}>지원자 등록</Button>}
        </span>
      </FilterRow>

      {cur && (
        <p className="text-sm text-slate-700 mb-1">
          {cur.start_date} ~ {cur.end_date} · 기본 시급 {won(cur.hourly_rate)}원 · {hm5(cur.work_start)}~{hm5(cur.work_end)}
          {cur.supervisor_id ? ` · 담당 ${staffName(cur.supervisor_id)}` : ''}{cur.duties ? ` · ${cur.duties}` : ''}
        </p>
      )}

      {cur && (
        <KpiGrid cols={5}>
          <KpiCard label="지원자" value={counts.all} active={filter === 'all'} onClick={() => setFilter('all')} />
          <KpiCard label="면접 전" value={counts.new} active={filter === 'new'} onClick={() => setFilter('new')} />
          <KpiCard label="면접 예정" value={counts.scheduled} tone="blue" active={filter === 'scheduled'} onClick={() => setFilter('scheduled')} />
          <KpiCard label="합격" value={counts.pass} tone="green" active={filter === 'pass'} onClick={() => setFilter('pass')} />
          <KpiCard label="계정 만듦 / 모집 인원" value={`${data.hiredCount} / ${cur.headcount || '-'}`} sub="계정을 만든 합격자" />
        </KpiGrid>
      )}

      {cur && (
        <>
          <FilterRow className="mb-2">
            <Input className="max-w-xs" fieldSize="sm" placeholder="이름 · 연락처 · 메모 검색" value={q} onChange={e => setQ(e.target.value)} />
            {(['all', 'new', 'scheduled', 'pass', 'other'] as Filter[]).map(f => (
              <Chip key={f} on={filter === f} count={counts[f]} onClick={() => setFilter(f)}>
                {f === 'all' ? '전체' : f === 'other' ? '불합격 · 보류 · 기타' : APPLICANT_STATUS_LABEL[f]}
              </Chip>
            ))}
            {msg && <span className="text-xs text-slate-700">{msg}</span>}
          </FilterRow>
          <TableCard>
            <table className={tbl.table}>
              <thead>
                <tr>
                  <th className={tbl.th}>이름</th><th className={tbl.th}>연락처</th><th className={tbl.th}>희망 근무</th>
                  <th className={tbl.th}>면접</th><th className={tbl.th}>평가 (경력 · 컴퓨터 · 태도)</th><th className={tbl.th}>결과</th><th className={tbl.th}>계정</th>
                </tr>
              </thead>
              <tbody>
                {shown.map(a => {
                  const iv = a.interview
                  const purged = !!a.purged_at
                  return (
                    <tr key={a.id} className={tbl.tr}>
                      <td className={tbl.td}>
                        {purged ? <span className="text-slate-600">(보관 기간이 지나 개인정보 삭제)</span> : (
                          <button type="button" className={`${tbl.name} hover:underline`} disabled={!canEdit} onClick={() => setAppEdit(a)}>{a.name}</button>
                        )}
                        {a.age !== null && <span className="ml-1 text-xs text-slate-600">만 {a.age}세</span>}
                        {a.age !== null && a.age < 18 && <Badge tone="red" className="ml-1">미성년</Badge>}
                        <span className={tbl.sub}>{a.source ?? '경로 미기재'}{a.prev ? ` · 이전 근무 ${a.prev.seasons.join(', ') || a.prev.login_id}` : ''}</span>
                      </td>
                      <td className={`${tbl.td} whitespace-nowrap`}>{a.phone ?? '-'}</td>
                      <td className={tbl.td}>{a.wish ?? '-'}</td>
                      <td className={tbl.td}>
                        {iv?.interview_at ? fmtDateTime(iv.interview_at) : <span className="text-slate-500">-</span>}
                        {iv && iv.interviewer_ids.length > 0 && <span className={tbl.sub}>{iv.interviewer_ids.map(staffName).filter(Boolean).join(', ')}</span>}
                        {canEdit && !purged && <Button size="sm" variant="link" onClick={() => setIvEdit(a)}>{iv ? '면접 기록 보기' : '면접 기록'}</Button>}
                      </td>
                      <td className={tbl.td}>
                        {iv && (iv.score_experience || iv.score_computer || iv.score_attitude)
                          ? [iv.score_experience, iv.score_computer, iv.score_attitude].map(s => (s ? SCORE_LABEL[s] : '-')).join(' · ')
                          : <span className="text-slate-500">-</span>}
                        {iv?.availability && <span className={tbl.sub}>근무 가능: {AVAIL_LABEL[iv.availability]}{iv.unavailable_note ? ` (${iv.unavailable_note})` : ''}</span>}
                      </td>
                      <td className={tbl.td}>
                        {canEdit && !a.employee_id && !purged ? (
                          <Select fieldSize="sm" className="w-28" value={a.status} onChange={e => setStatus(a, e.target.value)}>
                            {(Object.keys(APPLICANT_STATUS_LABEL) as ApplicantStatus[]).map(s => <option key={s} value={s}>{APPLICANT_STATUS_LABEL[s]}</option>)}
                          </Select>
                        ) : <Badge tone={STATUS_TONE[a.status]}>{APPLICANT_STATUS_LABEL[a.status]}</Badge>}
                      </td>
                      <td className={`${tbl.td} whitespace-nowrap`}>
                        {a.account ? <Badge tone="green">{a.account}</Badge>
                          : a.status === 'pass' && canEdit && !purged ? <Button size="sm" variant="primary" onClick={() => setAccEdit(a)}>{a.prev ? '계정 다시 열기' : '계정 만들기'}</Button>
                            : <span className="text-slate-500">-</span>}
                      </td>
                    </tr>
                  )
                })}
                {!shown.length && <tr><td colSpan={7} className={tbl.empty}>{apps.length ? '조건에 맞는 지원자가 없습니다.' : '등록한 지원자가 없습니다. 오른쪽 위 [지원자 등록]으로 시작하세요.'}</td></tr>}
              </tbody>
            </table>
          </TableCard>
          <p className="mt-2 text-xs text-slate-600">지원자 정보는 합격 여부와 관계없이 등록일로부터 {data.policy.applicant_keep_years}년 보관한 뒤 이름 · 연락처 · 생년월일 · 메모 · 첨부를 자동으로 지웁니다.</p>
        </>
      )}

      {seasonEdit && <SeasonModal season={seasonEdit === 'new' ? null : seasonEdit} data={data} onClose={() => setSeasonEdit(null)}
        onSaved={id => { setSeasonEdit(null); setSeason(id); load() }} />}
      {appEdit && cur && <ApplicantModal app={appEdit === 'new' ? null : appEdit} seasonId={cur.id} keepYears={data.policy.applicant_keep_years}
        onClose={() => setAppEdit(null)} onSaved={() => { setAppEdit(null); load() }} />}
      {ivEdit && <InterviewModal app={ivEdit} staff={data.staff} onClose={() => setIvEdit(null)} onSaved={() => { setIvEdit(null); load() }} />}
      {accEdit && cur && <AccountModal app={accEdit} season={cur} data={data} onClose={() => { setAccEdit(null); load() }} />}
    </div>
  )
}

// ── 시즌 ──
function SeasonModal({ season, data, onClose, onSaved }: { season: Season | null; data: RecruitData; onClose: () => void; onSaved: (id: string) => void }) {
  const [f, setF] = useState({
    name: season?.name ?? '', start_date: season?.start_date ?? '', end_date: season?.end_date ?? '',
    headcount: String(season?.headcount ?? ''), hourly_rate: String(season?.hourly_rate ?? data.policy.min_wage),
    work_start: hm5(season?.work_start) || '09:00', work_end: hm5(season?.work_end) || '18:00',
    duties: season?.duties ?? '', supervisor_id: season?.supervisor_id ?? '', memo: season?.memo ?? '', closed: season?.closed ?? false,
  })
  const [err, setErr] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const set = (p: Partial<typeof f>) => setF(v => ({ ...v, ...p }))
  const save = async () => {
    setBusy(true)
    const r = await postJson<{ id: string }>(API, { action: 'season_save', id: season?.id, ...f, hourly_rate: Number(f.hourly_rate.replace(/,/g, '')), headcount: Number(f.headcount) || 0 })
    setBusy(false)
    if (r.error) setErr(r.error); else onSaved(r.data!.id)
  }
  return (
    <Modal title={season ? '시즌 고치기' : '시즌 만들기'} desc="모집 단위입니다. 여기 적은 기간 · 시급 · 시간은 합격자 근무 조건의 기본값이 됩니다." size="lg" onClose={onClose}
      footer={<><Button onClick={onClose}>취소</Button><Button variant="primary" disabled={busy} onClick={save}>저장</Button></>}>
      <div className="grid grid-cols-2 gap-3">
        <Field label="시즌 이름" required><Input value={f.name} onChange={e => set({ name: e.target.value })} placeholder="예: 27 설" /></Field>
        <Field label="모집 인원"><Input inputMode="numeric" value={f.headcount} onChange={e => set({ headcount: e.target.value })} /></Field>
        <Field label="근무 시작일" required><Input type="date" value={f.start_date} onChange={e => set({ start_date: e.target.value })} /></Field>
        <Field label="근무 종료일" required><Input type="date" value={f.end_date} onChange={e => set({ end_date: e.target.value })} /></Field>
        <Field label="기본 시급(원)" required hint={`최저임금 ${won(data.policy.min_wage)}원`}><Input inputMode="numeric" value={f.hourly_rate} onChange={e => set({ hourly_rate: e.target.value })} /></Field>
        <Field label="기본 담당 직원">
          <Select kind="pick" value={f.supervisor_id} onChange={e => set({ supervisor_id: e.target.value })}>
            <option value="">(정하지 않음)</option>
            {data.staff.map(s => <option key={s.id} value={s.id}>{s.name}{s.position ? ` ${s.position}` : ''}</option>)}
          </Select>
        </Field>
        <Field label="근무 시간"><div className="flex items-center gap-1.5"><Input type="time" value={f.work_start} onChange={e => set({ work_start: e.target.value })} /><span className="text-slate-600">~</span><Input type="time" value={f.work_end} onChange={e => set({ work_end: e.target.value })} /></div></Field>
        <Field label="맡을 일"><Input value={f.duties} onChange={e => set({ duties: e.target.value })} /></Field>
        <Field label="메모" className="col-span-2"><Textarea rows={2} value={f.memo} onChange={e => set({ memo: e.target.value })} /></Field>
        {season && <label className="col-span-2 flex items-center gap-2 text-sm text-slate-900"><input type="checkbox" checked={f.closed} onChange={e => set({ closed: e.target.checked })} /> 모집 마감</label>}
      </div>
      {err && <p className="mt-2 text-sm text-red-700">{err}</p>}
    </Modal>
  )
}

// ── 지원자 ──
function ApplicantModal({ app, seasonId, keepYears, onClose, onSaved }: { app: Applicant | null; seasonId: string; keepYears: number; onClose: () => void; onSaved: () => void }) {
  const [f, setF] = useState({
    name: app?.name ?? '', phone: app?.phone ?? '', birth_date: app?.birth_date ?? '', source: app?.source ?? '', wish: app?.wish ?? '', memo: app?.memo ?? '',
    consent: false,
  })
  const [err, setErr] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const set = (p: Partial<typeof f>) => setF(v => ({ ...v, ...p }))
  const save = async () => {
    setBusy(true)
    const r = await postJson(API, { action: 'applicant_save', id: app?.id, season_id: seasonId, ...f })
    setBusy(false)
    if (r.error) setErr(r.error); else onSaved()
  }
  return (
    <Modal title={app ? `지원자 — ${app.name}` : '지원자 등록'} size="lg" onClose={onClose}
      footer={<><Button onClick={onClose}>닫기</Button><Button variant="primary" disabled={busy || (!app && !f.consent)} onClick={save}>저장</Button></>}>
      <div className="grid grid-cols-2 gap-3">
        <Field label="이름" required><Input value={f.name} onChange={e => set({ name: e.target.value })} /></Field>
        <Field label="연락처" hint="임금명세서 · 계정 안내를 보낼 번호"><Input value={f.phone} onChange={e => set({ phone: e.target.value })} placeholder="010-0000-0000" /></Field>
        <Field label="생년월일" hint="만 18세 미만 확인용"><Input type="date" value={f.birth_date} onChange={e => set({ birth_date: e.target.value })} /></Field>
        <Field label="지원 경로">
          <Select kind="pick" value={f.source} onChange={e => set({ source: e.target.value })}>
            <option value="">(고르기)</option>
            {APPLICANT_SOURCES.map(s => <option key={s} value={s}>{s}</option>)}
          </Select>
        </Field>
        <Field label="희망 근무" className="col-span-2"><Input value={f.wish} onChange={e => set({ wish: e.target.value })} placeholder="예: 1/5~1/23 평일 전부" /></Field>
        <Field label="메모" className="col-span-2"><Textarea rows={2} value={f.memo} onChange={e => set({ memo: e.target.value })} /></Field>
      </div>
      {!app && (
        <label className="mt-3 flex items-start gap-2 rounded-lg border border-amber-300 bg-amber-50 p-2.5 text-sm text-slate-900">
          <input type="checkbox" className="mt-1" checked={f.consent} onChange={e => set({ consent: e.target.checked })} />
          <span>지원자에게 개인정보(이름 · 연락처 · 생년월일 · 면접 기록) 수집 · 이용을 알리고 동의를 받았습니다. 목적은 채용 판단이며, 합격 여부와 관계없이 {keepYears}년 보관한 뒤 지웁니다.</span>
        </label>
      )}
      {app && (
        <>
          <p className="mt-2 text-xs text-slate-600">동의 확인 {app.consent_at ? fmtDateTime(app.consent_at) : '기록 없음'} · {app.purge_after} 이후 자동 삭제</p>
          <AttachmentBox className="mt-3" ownerType="parttime_applicant" ownerId={app.id} title="이력서 · 첨부" />
        </>
      )}
      {err && <p className="mt-2 text-sm text-red-700">{err}</p>}
    </Modal>
  )
}

// ── 면접 기록 ──
function InterviewModal({ app, staff, onClose, onSaved }: { app: Applicant; staff: StaffOpt[]; onClose: () => void; onSaved: () => void }) {
  const iv = app.interview
  const [f, setF] = useState({
    interview_at: kstLocal(iv?.interview_at ?? null), interviewer_ids: iv?.interviewer_ids ?? [],
    availability: iv?.availability ?? '', unavailable_note: iv?.unavailable_note ?? '',
    score_experience: iv?.score_experience ?? '', score_computer: iv?.score_computer ?? '', score_attitude: iv?.score_attitude ?? '',
    memo: iv?.memo ?? '', result: APPLICANT_RESULTS.includes(app.status) ? app.status : '',
  })
  const [err, setErr] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const set = (p: Partial<typeof f>) => setF(v => ({ ...v, ...p }))
  const toggle = (id: string) => set({ interviewer_ids: f.interviewer_ids.includes(id) ? f.interviewer_ids.filter(x => x !== id) : [...f.interviewer_ids, id] })
  const save = async () => {
    setBusy(true)
    const r = await postJson(API, { action: 'interview_save', id: iv?.id, applicant_id: app.id, ...f, result: app.employee_id ? '' : f.result })
    setBusy(false)
    if (r.error) setErr(r.error); else onSaved()
  }
  const score = (k: 'score_experience' | 'score_computer' | 'score_attitude', label: string) => (
    <Field label={label}>
      <Select value={f[k]} onChange={e => set({ [k]: e.target.value } as Partial<typeof f>)}>
        <option value="">-</option>
        {Object.entries(SCORE_LABEL).map(([v, l]) => <option key={v} value={v}>{l}</option>)}
      </Select>
    </Field>
  )
  return (
    <Modal title={`면접 기록 — ${app.name}`} desc="일시만 적으면 '면접 예정', 결과를 고르면 지원자 결과가 바뀝니다." size="lg" onClose={onClose}
      footer={<><Button onClick={onClose}>취소</Button><Button variant="primary" disabled={busy} onClick={save}>저장</Button></>}>
      <div className="grid grid-cols-3 gap-3">
        <Field label="면접 일시" className="col-span-3"><Input type="datetime-local" value={f.interview_at} onChange={e => set({ interview_at: e.target.value })} /></Field>
        <div className="col-span-3">
          <span className="block mb-1 text-xs font-bold text-slate-700">면접관</span>
          <div className="flex flex-wrap gap-1.5 max-h-28 overflow-y-auto">
            {staff.map(s => <button key={s.id} type="button" className={chipCls(f.interviewer_ids.includes(s.id))} onClick={() => toggle(s.id)}>{s.name}</button>)}
          </div>
        </div>
        <Field label="근무 가능 기간">
          <Select value={f.availability} onChange={e => set({ availability: e.target.value })}>
            <option value="">-</option>
            {Object.entries(AVAIL_LABEL).map(([v, l]) => <option key={v} value={v}>{l}</option>)}
          </Select>
        </Field>
        <Field label="안 되는 날" className="col-span-2"><Input value={f.unavailable_note} onChange={e => set({ unavailable_note: e.target.value })} placeholder="예: 1/10 오전" /></Field>
        {score('score_experience', '경력')}
        {score('score_computer', '컴퓨터')}
        {score('score_attitude', '태도')}
        <Field label="메모" className="col-span-3"><Textarea rows={3} value={f.memo} onChange={e => set({ memo: e.target.value })} /></Field>
        {!app.employee_id && (
          <Field label="결과" className="col-span-3">
            <div className="flex flex-wrap gap-1.5">
              <button type="button" className={chipCls(!f.result)} onClick={() => set({ result: '' })}>아직</button>
              {APPLICANT_RESULTS.map(s => <button key={s} type="button" className={chipCls(f.result === s)} onClick={() => set({ result: s })}>{APPLICANT_STATUS_LABEL[s]}</button>)}
            </div>
          </Field>
        )}
      </div>
      {err && <p className="mt-2 text-sm text-red-700">{err}</p>}
    </Modal>
  )
}

// ── 합격 → 계정 만들기 / 다시 열기 ──
function AccountModal({ app, season, data, onClose }: { app: Applicant; season: Season; data: RecruitData; onClose: () => void }) {
  const year = Number((season.start_date || kstToday()).slice(0, 4))
  const [mode, setMode] = useState<'create' | 'reopen'>(app.prev ? 'reopen' : 'create')
  const [loginId, setLoginId] = useState(nextLoginId(year, data.usedLoginIds))
  const [d, setD] = useState<TermDraft>({
    start_date: season.start_date, end_date: season.end_date, hourly_rate: String(season.hourly_rate),
    work_start: hm5(season.work_start) || '09:00', work_end: hm5(season.work_end) || '18:00', break_start: '12:00', break_end: '13:00',
    work_days: [1, 2, 3, 4, 5], supervisor_id: season.supervisor_id ?? '', duties: season.duties ?? '',
  })
  const [pay, setPay] = useState({ bank_name: '', account: '', account_holder: app.name, rrn: '' })
  const [minorDocs, setMinorDocs] = useState(false)
  const [err, setErr] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [done, setDone] = useState<{ login_id: string; password: string; payInfoError: string | null } | null>(null)
  const [copied, setCopied] = useState<string | null>(null)
  const minor = app.age !== null && app.age < 18

  const save = async () => {
    setBusy(true)
    const r = await postJson<{ login_id: string; password: string; payInfoError: string | null }>(API, {
      action: mode === 'create' ? 'create_account' : 'reopen_account', applicant_id: app.id, login_id: loginId,
      employee_id: app.prev?.employee_id, minor_docs: minorDocs, ...termBody(d), ...pay,
    })
    setBusy(false)
    if (r.error) setErr(r.error); else setDone(r.data)
  }

  if (done) {
    const guide = `[다올커머스 ERP 아르바이트 계정]\n${app.name}님, 근무 기간 ${d.start_date} ~ ${d.end_date}\n아이디: ${done.login_id}\n첫 비밀번호: ${done.password}\n로그인 후 이름을 눌러 내 정보에서 비밀번호를 바꿔 주세요.\n출근 · 퇴근 때 화면 왼쪽 위 출근 체크를 눌러 주세요.`
    return (
      <Modal title="계정을 만들었습니다" desc="비밀번호는 지금 한 번만 보입니다. 저장하지 않으니 바로 전달하세요." onClose={onClose}
        footer={<Button variant="primary" onClick={onClose}>닫기</Button>}>
        <div className="rounded-lg bg-slate-100 p-3 text-sm text-slate-900">
          <div>아이디 <b>{done.login_id}</b></div>
          <div>첫 비밀번호 <b className="tabular-nums">{done.password}</b></div>
        </div>
        <div className="mt-3 flex flex-wrap gap-1.5">
          <Button size="sm" variant="primary" onClick={async () => setCopied((await copyText(guide)) ? '계정 안내 글을 복사했습니다.' : '복사하지 못했습니다.')}>계정 안내 글 복사</Button>
          {app.phone && <Button size="sm" onClick={async () => setCopied((await copyText(app.phone!)) ? '연락처를 복사했습니다.' : '복사하지 못했습니다.')}>연락처 복사 {app.phone}</Button>}
        </div>
        {copied && <p className="mt-2 text-xs text-slate-700">{copied}</p>}
        {done.payInfoError && <p className="mt-2 text-sm text-amber-700">계좌 · 주민번호는 저장하지 못했습니다: {done.payInfoError} — 근무자 탭에서 다시 넣으세요.</p>}
      </Modal>
    )
  }

  return (
    <Modal title={`${app.name} — ${mode === 'create' ? '아르바이트 계정 만들기' : '이전 계정 다시 열기'}`} size="lg" onClose={onClose}
      desc="계정 권한은 설정 탭의 아르바이트 기본 권한으로 만들어집니다. 근무 종료일 다음 날부터 로그인이 막힙니다."
      footer={<><Button onClick={onClose}>취소</Button><Button variant="primary" disabled={busy || (minor && !minorDocs)} onClick={save}>{mode === 'create' ? '계정 만들기' : '다시 열기'}</Button></>}>
      {app.prev && (
        <div className="mb-3 flex flex-wrap items-center gap-1.5 text-sm">
          <span className="text-slate-700">연락처가 같은 이전 아르바이트 계정 {app.prev.login_id}({app.prev.seasons.join(', ') || '이전 근무'})이 있습니다.</span>
          <button type="button" className={chipCls(mode === 'reopen')} onClick={() => setMode('reopen')}>그 계정 다시 열기</button>
          <button type="button" className={chipCls(mode === 'create')} onClick={() => setMode('create')}>새 계정</button>
        </div>
      )}
      {mode === 'create' && (
        <Field label="로그인 ID" required hint="pt + 연도 두 자리 + 순번" className="mb-3">
          <Input value={loginId} onChange={e => setLoginId(e.target.value.toLowerCase())} />
        </Field>
      )}
      <TermForm d={d} set={p => setD(v => ({ ...v, ...p }))} staff={data.staff} minWage={data.policy.min_wage} />
      <div className="mt-4 text-xs font-bold text-slate-700">급여 받을 계좌 · 신고용 주민번호 <span className="font-normal text-slate-600">— 암호화해 저장, 인사 · 총무 담당자만 열람(열람 기록)</span></div>
      {data.encryptionReady ? (
        <div className="mt-1 grid grid-cols-2 gap-3">
          <Field label="은행"><Input value={pay.bank_name} onChange={e => setPay(v => ({ ...v, bank_name: e.target.value }))} /></Field>
          <Field label="예금주"><Input value={pay.account_holder} onChange={e => setPay(v => ({ ...v, account_holder: e.target.value }))} /></Field>
          <Field label="계좌번호"><Input value={pay.account} onChange={e => setPay(v => ({ ...v, account: e.target.value }))} autoComplete="off" /></Field>
          <Field label="주민등록번호" hint="일용근로소득 신고용"><Input value={pay.rrn} onChange={e => setPay(v => ({ ...v, rrn: e.target.value }))} autoComplete="off" placeholder="000000-0000000" /></Field>
        </div>
      ) : <p className="mt-1 text-sm text-amber-700">암호화 키가 없어 계좌 · 주민번호를 받을 수 없습니다(관리자 설정 필요). 계정은 만들 수 있습니다.</p>}
      {minor && (
        <label className="mt-3 flex items-start gap-2 rounded-lg border border-red-300 bg-red-50 p-2.5 text-sm text-slate-900">
          <input type="checkbox" className="mt-1" checked={minorDocs} onChange={e => setMinorDocs(e.target.checked)} />
          <span>만 {app.age}세(18세 미만)입니다. 친권자 동의서와 가족관계증명서를 받았습니다. 서류는 근무자 탭 첨부에 올려 두세요.</span>
        </label>
      )}
      {err && <p className="mt-2 text-sm text-red-700">{err}</p>}
    </Modal>
  )
}
