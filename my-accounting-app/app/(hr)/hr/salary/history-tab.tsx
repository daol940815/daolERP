'use client'
// 급여 · 퇴직연금 › 급여 이력 (212) — 직원별 월급(세전) 이력. 1줄 = '이 날부터 월급 얼마'. 고치거나 지우면 옛 줄은 사유와 함께 취소 상태로 남는다.
import { Fragment, useCallback, useEffect, useMemo, useState } from 'react'
import { Badge, Button, Chip, FilterRow, KpiCard, KpiGrid, TableCard, btnCls, fieldBox, tbl } from '@/components/ui/kit'
import { useAskDialog } from '@/components/ui/ask-dialog'
import { won } from '@/lib/dc-pension'
import TermDialog, { type TermEdit } from './term-dialog'
import UploadDialog from './upload-dialog'
import { Modal } from '@/components/ui/modal'

export interface Term { id: string; effective_from: string; monthly_pay: number; base_pay: number | null; nontax_pay: number | null; other_pay: number | null; memo: string | null; source: string; created_at: string; created_by_name: string | null }
export interface Emp {
  id: string; name: string; team: string | null; position: string | null; hire_date: string | null; resign_date: string | null; is_active: boolean
  terms: Term[]; current: Term | null; gap: { from: string; to: string; days: number } | null; state: 'ok' | 'gap' | 'none'
}
type Filter = 'all' | 'ok' | 'gap' | 'none'

export default function HistoryTab({ canEdit }: { canEdit: boolean }) {
  const askDlg = useAskDialog()
  const [emps, setEmps] = useState<Emp[] | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [flash, setFlash] = useState<string | null>(null)
  const [filter, setFilter] = useState<Filter>('all')
  const [showGone, setShowGone] = useState(false)
  const [q, setQ] = useState('')
  const [open, setOpen] = useState<string | null>(null)
  const [edit, setEdit] = useState<TermEdit | null>(null)
  const [upload, setUpload] = useState(false)
  const [tpl, setTpl] = useState(false)

  const load = useCallback(async () => {
    const res = await fetch('/api/hr/salary?view=history')
    const json = await res.json().catch(() => ({}))
    if (!res.ok) { setError(json.error ?? '조회 실패'); return }
    setError(null); setEmps(json.employees)
  }, [])
  useEffect(() => { load() }, [load])

  const base = useMemo(() => (emps ?? []).filter(e => showGone || e.is_active), [emps, showGone])
  const counts = useMemo(() => ({ all: base.length, ok: base.filter(e => e.state === 'ok').length, gap: base.filter(e => e.state === 'gap').length, none: base.filter(e => e.state === 'none').length }), [base])
  const shown = useMemo(() => base.filter(e => (filter === 'all' || e.state === filter) && (!q.trim() || e.name.includes(q.trim()))), [base, filter, q])

  const post = async (body: Record<string, unknown>) => {
    const res = await fetch('/api/hr/salary', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
    const json = await res.json().catch(() => ({}))
    if (!res.ok) { setError(json.error ?? '실패'); return null }
    setError(null); return json
  }
  const cancelTerm = async (e: Emp, t: Term) => {
    const note = await askDlg.ask({ title: '급여 줄 지우기', desc: `${e.name} · ${t.effective_from}부터 월급 ${won(t.monthly_pay)}원\n지운 줄은 사유와 함께 기록으로 남고, 계산에서 빠집니다.`, label: '사유', required: true, multiline: true, danger: true, confirmLabel: '지우기' })
    if (note === null) return
    if (await post({ action: 'cancel_term', id: t.id, note: note.trim() })) { setFlash('지웠습니다.'); load() }
  }

  const stateBadge = (e: Emp) => e.state === 'ok' ? <Badge tone="green">입력됨</Badge>
    : e.state === 'gap' ? <Badge tone="amber">빈 기간 {e.gap!.from.slice(2).replace(/-/g, '/')} ~ {e.gap!.to.slice(2).replace(/-/g, '/')}</Badge>
    : <Badge tone="red">급여 없음</Badge>

  return (
    <div>
      {(
        <div className="flex justify-end gap-1.5 -mt-2 mb-2">
          <Button onClick={() => setTpl(true)}>양식 내려받기</Button>
          {canEdit && <Button onClick={() => setUpload(true)}>급여 표 올리기</Button>}
          {canEdit && <Button variant="primary" onClick={() => setEdit({ mode: 'add' })}>+ 급여 변경 등록</Button>}
        </div>
      )}
      {error && <div className="mb-3 px-4 py-2.5 bg-red-50 text-red-700 text-sm rounded-lg">{error}</div>}
      {flash && <div className="mb-3 px-4 py-2.5 bg-green-50 text-green-800 text-sm rounded-lg">{flash}</div>}
      <KpiGrid cols={4}>
        <KpiCard label={showGone ? '대상 직원 (퇴사자 포함)' : '재직 직원 (아르바이트 제외)'} value={counts.all} active={filter === 'all'} onClick={() => setFilter('all')} />
        <KpiCard label="급여 입력됨" value={counts.ok} tone="green" sub="입사일부터 빈틈 없이" active={filter === 'ok'} onClick={() => setFilter('ok')} />
        <KpiCard label="빈 기간 있음" value={counts.gap} tone="amber" sub="입사일 ~ 첫 급여 사이가 빔" active={filter === 'gap'} onClick={() => setFilter('gap')} />
        <KpiCard label="급여 없음" value={counts.none} tone="red" sub="부담금 계산 불가" active={filter === 'none'} onClick={() => setFilter('none')} />
      </KpiGrid>
      <FilterRow>
        <input value={q} onChange={ev => setQ(ev.target.value)} placeholder="이름 검색" className={fieldBox({ size: 'sm', noWidth: true, extra: 'w-44' })} />
        <Chip on={!showGone} onClick={() => setShowGone(false)}>재직</Chip>
        <Chip on={showGone} onClick={() => setShowGone(true)}>퇴사자 포함</Chip>
      </FilterRow>
      <TableCard className="mt-3">
        {!emps ? <div className={tbl.empty}>불러오는 중...</div> : (
          <table className={tbl.table}>
            <thead><tr>
              <th className={tbl.th}>직원</th><th className={tbl.th}>팀 · 직위</th><th className={tbl.th}>입사일</th>
              <th className={tbl.thNum}>현재 월급</th><th className={tbl.thNum}>연봉 환산</th><th className={tbl.th}>적용 시작</th>
              <th className={tbl.thNum}>이력</th><th className={tbl.th}>상태</th><th className={tbl.th}></th>
            </tr></thead>
            <tbody>
              {shown.map(e => {
                const isOpen = open === e.id
                return (
                  <Fragment key={e.id}>
                    <tr className={`${tbl.tr} cursor-pointer`} onClick={() => setOpen(isOpen ? null : e.id)}>
                      <td className={tbl.td}><span className={tbl.name}>{e.name}</span>
                        {e.resign_date && <Badge tone={e.is_active ? 'amber' : 'gray'} className="ml-1.5">퇴사 {e.resign_date.slice(5).replace('-', '/')}</Badge>}</td>
                      <td className={tbl.td}>{[e.team, e.position].filter(Boolean).join(' · ') || '-'}</td>
                      <td className={tbl.td}>{e.hire_date ?? <span className="text-slate-500">입사일 없음</span>}</td>
                      <td className={tbl.tdNum}><b>{e.current ? won(e.current.monthly_pay) : '-'}</b></td>
                      <td className={tbl.tdNum}>{e.current ? won(e.current.monthly_pay * 12) : '-'}</td>
                      <td className={tbl.td}>{e.current?.effective_from ?? '-'}</td>
                      <td className={tbl.tdNum}>{e.terms.length}건</td>
                      <td className={tbl.td}>{stateBadge(e)}</td>
                      <td className={tbl.td}><span className={btnCls('secondary', 'sm')}>{isOpen ? '접기' : '펼치기'}</span></td>
                    </tr>
                    {isOpen && (
                      <tr className="bg-slate-50 border-b border-slate-200"><td colSpan={9} className="px-6 py-3">
                        {!e.terms.length && <p className="text-sm text-slate-600">급여 기록이 없습니다.</p>}
                        <div className="border-l-2 border-slate-300 pl-4 space-y-1">
                          {[...e.terms].reverse().map(t => (
                            <div key={t.id} className="flex items-center gap-3 text-sm flex-wrap">
                              <span className="w-28 tabular-nums font-semibold">{t.effective_from} ~</span>
                              <span className="w-28 text-right tabular-nums font-bold">{won(t.monthly_pay)}</span>
                              <span className="text-xs text-slate-600">
                                {[t.base_pay != null && `기본급 ${won(t.base_pay)}`, t.nontax_pay != null && `비과세 ${won(t.nontax_pay)}`, t.other_pay != null && `기타 ${won(t.other_pay)}`].filter(Boolean).join(' · ')}
                                {t.memo && <> · {t.memo}</>}
                                {' · '}{t.source === 'upload' ? '급여 표 올림' : '직접 입력'} {t.created_by_name ?? ''} {t.created_at.slice(5, 10).replace('-', '/')}
                              </span>
                              {canEdit && <span className="ml-auto flex gap-1">
                                <Button size="sm" onClick={() => setEdit({ mode: 'edit', employee: e, term: t })}>수정</Button>
                                <Button size="sm" variant="danger" onClick={() => cancelTerm(e, t)}>지우기</Button>
                              </span>}
                            </div>
                          ))}
                        </div>
                        {canEdit && <Button size="sm" className="mt-2" onClick={() => setEdit({ mode: 'add', employee: e })}>+ 이 직원 급여 변경 등록</Button>}
                        <p className="text-xs text-slate-600 mt-2">줄마다 그 날부터 다음 줄 전까지 적용됩니다. 해 중간에 바뀐 월급은 바뀐 날짜로 한 줄 더 등록하세요. 연봉 = 월급 × 12.</p>
                      </td></tr>
                    )}
                  </Fragment>
                )
              })}
              {emps && !shown.length && <tr><td colSpan={9} className={tbl.empty}>조건에 맞는 직원이 없습니다.</td></tr>}
            </tbody>
          </table>
        )}
      </TableCard>
      <p className="text-xs text-slate-600 mt-2">월급은 세전 합계(비과세 포함)입니다 — DC 임금총액에 모두 넣습니다(2026-12-21 결정). 실제 지급액(연장 수당 등)과 다를 수 있으니 납입 전 세무사 급여 자료와 맞춰 보세요.</p>
      {edit && <TermDialog edit={edit} emps={emps ?? []} onClose={() => setEdit(null)} onSaved={msg => { setEdit(null); setFlash(msg); load() }} />}
      {upload && <UploadDialog emps={emps ?? []} onClose={() => setUpload(false)} onDone={msg => { setUpload(false); setFlash(msg); load() }} />}
      {tpl && <TemplateDialog emps={emps ?? []} onClose={() => setTpl(false)} />}
      {askDlg.node}
    </div>
  )
}

// 급여 표 양식 내려받기 — 연도 범위 · 퇴사자 포함을 고르고 받는다. 금액이 들어간 파일(서버가 급여 열람 권한을 본다)
function TemplateDialog({ emps, onClose }: { emps: Emp[]; onClose: () => void }) {
  const thisYear = new Date().getFullYear()
  const firstTerm = emps.flatMap(e => e.terms).reduce((m, t) => Math.min(m, Number(t.effective_from.slice(0, 4))), thisYear)
  const [from, setFrom] = useState(Math.min(firstTerm, thisYear - 2))
  const [to, setTo] = useState(thisYear)
  const [gone, setGone] = useState(false)
  const opts = Array.from({ length: 12 }, (_, i) => thisYear - 10 + i)
  const href = `/api/hr/salary/template?from=${from}&to=${to}${gone ? '&gone=1' : ''}`
  return (
    <Modal size="md" onClose={onClose} title="급여 표 양식 내려받기"
      desc="직원 1줄 × 연도별 월급(세전) 엑셀입니다. ERP에 기록된 월급이 미리 채워져 있습니다 — 새해 인상분 등을 적어 [급여 표 올리기]로 올리면 바뀐 칸만 반영됩니다."
      footer={<>
        <Button onClick={onClose}>닫기</Button>
        <a href={href} onClick={() => setTimeout(onClose, 300)} className={btnCls('primary', 'md')}>내려받기</a>
      </>}>
      <div className="grid grid-cols-2 gap-3">
        <label className="text-sm"><span className="block mb-1 text-xs font-bold text-slate-700">시작 연도</span>
          <select value={from} onChange={ev => setFrom(Math.min(Number(ev.target.value), to))} className={fieldBox({ kind: 'pick' })}>
            {opts.filter(y => y <= to).map(y => <option key={y} value={y}>{y}년</option>)}
          </select></label>
        <label className="text-sm"><span className="block mb-1 text-xs font-bold text-slate-700">끝 연도</span>
          <select value={to} onChange={ev => setTo(Math.max(Number(ev.target.value), from))} className={fieldBox({ kind: 'pick' })}>
            {opts.filter(y => y >= from).map(y => <option key={y} value={y}>{y}년{y === thisYear + 1 ? ' (다음 해 인상분)' : ''}</option>)}
          </select></label>
      </div>
      <label className="mt-3 flex items-center gap-2 text-sm"><input type="checkbox" checked={gone} onChange={ev => setGone(ev.target.checked)} /> 퇴사자 포함 (DC 정산용으로 퇴사자 과거 월급을 채울 때)</label>
      <p className="mt-3 text-xs text-slate-600">해 중간에 바뀐 월급은 양식에 넣지 말고 이 화면의 [+ 급여 변경 등록]으로 날짜를 넣어 등록하세요 — 양식은 연도당 한 칸입니다. 파일에 급여가 들어 있으니 작업 뒤 지워 주세요.</p>
    </Modal>
  )
}
