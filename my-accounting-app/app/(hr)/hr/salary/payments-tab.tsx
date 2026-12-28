'use client'
// 급여 · 퇴직연금 › 납입 내역 (214, 2026-12-22 — 시안 docs/mockups/급여대장_DC납입_시안.html ④ ⑤)
// 퇴직연금 사업자에 넣은 돈을 건별로(주기 무관). 통장 출금 1건을 골라 직원별로 나눠 적을 수 있다(합계 ≤ 출금의 남은 금액).
// 나눈 출금은 계정과목 '퇴직급여'가 있으면 그 계정을 추천한다(확정은 통장 내역에서 사람이).
// DC 부담금 탭의 '실제 납입' = 이 내역의 귀속 연도 합계.
import { useCallback, useEffect, useMemo, useState } from 'react'
import { Badge, Button, Chip, Field, FilterRow, KpiCard, KpiGrid, Select, TableCard, fieldBox, tbl } from '@/components/ui/kit'
import { Modal } from '@/components/ui/modal'
import { useAskDialog } from '@/components/ui/ask-dialog'
import { won } from '@/lib/dc-pension'

interface Pay {
  id: string; employee_id: string; name: string; team: string | null; year: number; paid_on: string | null; amount: number
  institution: string | null; transaction_id: string | null; memo: string | null; source: string
  tx: { tx_date: string; description: string | null; counterparty_name: string | null; amount_out: number } | null
}
interface Emp { id: string; name: string; team: string | null; hire_date: string | null; resign_date: string | null; is_active: boolean }
const digits = (s: string) => s.replace(/[^\d-]/g, '')
const fmt = (s: string) => { const neg = s.startsWith('-'); const d = s.replace(/[^\d]/g, ''); return d ? `${neg ? '-' : ''}${Number(d).toLocaleString('ko-KR')}` : neg ? '-' : '' }
const today = () => new Date(Date.now() + 9 * 3600_000).toISOString().slice(0, 10)

export default function PaymentsTab({ canEdit }: { canEdit: boolean }) {
  const askDlg = useAskDialog()
  const thisYear = new Date().getFullYear()
  const [year, setYear] = useState<number | 'all'>(thisYear)
  const [pays, setPays] = useState<Pay[] | null>(null)
  const [emps, setEmps] = useState<Emp[]>([])
  const [error, setError] = useState<string | null>(null)
  const [flash, setFlash] = useState<string | null>(null)
  const [missing214, setMissing214] = useState(false)
  const [q, setQ] = useState('')
  const [add, setAdd] = useState(false)
  const [fromTx, setFromTx] = useState(false)

  const load = useCallback(async () => {
    setPays(null)
    const res = await fetch(`/api/hr/salary?view=payments&year=${year}`)
    const json = await res.json().catch(() => ({}))
    if (!res.ok) { setError(json.error ?? '조회 실패'); setMissing214(json.missing214 === true); setPays([]); return }
    setError(null); setMissing214(false); setPays(json.payments); setEmps(json.employees ?? [])
  }, [year])
  useEffect(() => { load() }, [load])

  const shown = useMemo(() => (pays ?? []).filter(p => !q.trim() || p.name.includes(q.trim()) || (p.memo ?? '').includes(q.trim())), [pays, q])
  const k = useMemo(() => ({
    total: shown.reduce((s, p) => s + p.amount, 0),
    count: shown.length,
    linked: shown.filter(p => p.transaction_id).length,
    people: new Set(shown.map(p => p.employee_id)).size,
  }), [shown])

  const cancel = async (p: Pay) => {
    const note = await askDlg.ask({ title: '납입 줄 지우기', desc: `${p.name} · ${p.year} 귀속 · ${p.paid_on ?? '날짜 없음'} · ${won(p.amount)}원\n지운 줄은 사유와 함께 남고, DC 부담금의 실제 납입에서 빠집니다.`, label: '사유', required: true, multiline: true, danger: true, confirmLabel: '지우기' })
    if (note === null) return
    const res = await fetch('/api/hr/salary', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action: 'cancel_payment', id: p.id, note: note.trim() }) })
    const json = await res.json().catch(() => ({}))
    if (!res.ok) { setError(json.error ?? '실패'); return }
    setFlash('지웠습니다.'); load()
  }

  const years = Array.from({ length: 5 }, (_, i) => thisYear - i)
  return (
    <div>
      {askDlg.node}
      {error && <div className="mb-3 px-4 py-2.5 bg-red-50 text-red-700 text-sm rounded-lg">{error}</div>}
      {flash && <div className="mb-3 px-4 py-2.5 bg-emerald-50 text-emerald-800 text-sm rounded-lg" onClick={() => setFlash(null)}>{flash}</div>}
      <FilterRow>
        <span className="text-sm font-bold text-slate-700">귀속 연도</span>
        {years.map(y => <Chip key={y} on={year === y} onClick={() => setYear(y)}>{y}</Chip>)}
        <Chip on={year === 'all'} onClick={() => setYear('all')}>전체</Chip>
        <input value={q} onChange={e => setQ(e.target.value)} placeholder="직원 · 메모 검색" className={fieldBox({ size: 'sm', noWidth: true, extra: 'w-48' })} />
        <span className="flex-1" />
        {canEdit && !missing214 && <>
          <Button size="sm" onClick={() => setFromTx(true)}>통장 출금에서 가져오기</Button>
          <Button size="sm" variant="primary" onClick={() => setAdd(true)}>+ 납입 적기</Button>
        </>}
      </FilterRow>
      <KpiGrid cols={4}>
        <KpiCard label={`${year === 'all' ? '전체' : `${year} 귀속`} 납입 합계`} value={won(k.total)} tone="green" sub={`${k.count}건 · ${k.people}명`} />
        <KpiCard label="통장 출금 연결" value={`${k.linked}건`} sub="출금을 직원별로 나눈 줄" />
        <KpiCard label="연결 안 함" value={`${k.count - k.linked}건`} sub="손으로 적은 줄 · 212에서 옮긴 줄" />
        <KpiCard label="안내" value="건별 기록" sub="주기와 상관없이 몇 번이든 적음" />
      </KpiGrid>
      <TableCard>
        {!pays ? <div className={tbl.empty}>불러오는 중...</div> : missing214 ? <div className={tbl.empty}>{error}</div> : (
          <table className={tbl.table}>
            <thead><tr>
              <th className={tbl.th}>납입일</th><th className={tbl.th}>귀속 연도</th><th className={tbl.th}>직원</th><th className={tbl.thNum}>금액</th>
              <th className={tbl.th}>금융기관</th><th className={tbl.th}>통장 출금</th><th className={tbl.th}>메모</th><th className={tbl.th} />
            </tr></thead>
            <tbody>
              {shown.map(p => (
                <tr key={p.id} className={tbl.tr}>
                  <td className={tbl.td}>{p.paid_on ?? <span className="text-slate-500">날짜 없음</span>}</td>
                  <td className={tbl.td}>{p.year}</td>
                  <td className={tbl.td}><span className={tbl.name}>{p.name}</span>{p.team && <span className={tbl.sub}>{p.team}</span>}</td>
                  <td className={`${tbl.tdNum} ${p.amount < 0 ? tbl.neg : ''}`}>{won(p.amount)}</td>
                  <td className={tbl.td}>{p.institution ?? '-'}</td>
                  <td className={tbl.td}>{p.tx ? <Badge tone="green">{p.tx.tx_date.slice(5)} {(p.tx.counterparty_name || p.tx.description || '').slice(0, 16)} {won(p.tx.amount_out)} 중</Badge>
                    : p.source === 'migrated' ? <Badge tone="gray">212 연도 칸에서 옮김</Badge> : <Badge tone="gray">연결 안 함</Badge>}</td>
                  <td className={tbl.td}>{p.memo ?? ''}</td>
                  <td className={tbl.td}>{canEdit && <button className="text-xs text-red-700 hover:underline" onClick={() => cancel(p)}>지우기</button>}</td>
                </tr>
              ))}
              {!shown.length && <tr><td colSpan={8} className={tbl.empty}>납입 내역이 없습니다. 퇴직연금 사업자 납입 명세를 보고 [+ 납입 적기] 또는 [통장 출금에서 가져오기]로 넣으세요.</td></tr>}
            </tbody>
          </table>
        )}
      </TableCard>
      <p className="text-xs text-slate-600 mt-2">
        DC 부담금 탭의 &apos;실제 납입&apos;은 이 내역의 귀속 연도 합계입니다. 잘못 넣은 돈을 돌려받았거나 정정할 때는 마이너스 금액으로 적으세요.
        통장 출금에서 가져오면 그 출금은 계정과목 &apos;퇴직급여&apos;(있을 때)로 추천됩니다 — 확정은 통장 내역에서 하고, 계정은 세무사와 확인하세요.
      </p>
      {add && <AddDialog emps={emps} defaultYear={year === 'all' ? thisYear : year} onClose={() => setAdd(false)} onDone={m => { setAdd(false); setFlash(m); load() }} />}
      {fromTx && <TxDialog emps={emps} defaultYear={year === 'all' ? thisYear : year} onClose={() => setFromTx(false)} onDone={m => { setFromTx(false); setFlash(m); load() }} />}
    </div>
  )
}

function empChoices(emps: Emp[], year: number) {
  return emps.filter(e => e.hire_date && e.hire_date <= `${year}-12-31` && (!e.resign_date || e.resign_date >= `${year}-01-01`))
}

function AddDialog({ emps, defaultYear, onClose, onDone }: { emps: Emp[]; defaultYear: number; onClose: () => void; onDone: (m: string) => void }) {
  const [f, setF] = useState({ employee_id: '', year: String(defaultYear), paid_on: today(), amount: '', institution: '', memo: '' })
  const [err, setErr] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const save = async () => {
    setBusy(true)
    const res = await fetch('/api/hr/salary', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action: 'add_payment', ...f, year: Number(f.year), amount: digits(f.amount) }) })
    const json = await res.json().catch(() => ({}))
    setBusy(false)
    if (!res.ok) { setErr(json.error ?? '저장 실패'); return }
    onDone('납입을 적었습니다.')
  }
  const list = empChoices(emps, Number(f.year) || defaultYear)
  return (
    <Modal title="납입 적기" desc="퇴직연금 사업자 납입 명세의 직원별 금액을 한 건씩 적습니다." onClose={onClose}
      footer={<><Button onClick={onClose}>취소</Button><Button variant="primary" onClick={save} disabled={busy || !f.employee_id || !digits(f.amount)}>저장</Button></>}>
      <div className="grid grid-cols-2 gap-3">
        <Field label="직원" required><Select value={f.employee_id} onChange={e => setF(x => ({ ...x, employee_id: e.target.value }))}>
          <option value="">고르세요</option>{list.map(e => <option key={e.id} value={e.id}>{e.name}{e.resign_date ? ' (퇴사)' : ''}</option>)}</Select></Field>
        <Field label="귀속 연도" required><input value={f.year} inputMode="numeric" onChange={e => setF(x => ({ ...x, year: e.target.value.replace(/[^\d]/g, '').slice(0, 4) }))} className={fieldBox()} /></Field>
        <Field label="납입일" required><input type="date" value={f.paid_on} onChange={e => setF(x => ({ ...x, paid_on: e.target.value }))} className={fieldBox()} /></Field>
        <Field label="금액(원)" required hint="정정 · 환급은 마이너스"><input value={f.amount} inputMode="numeric" onChange={e => setF(x => ({ ...x, amount: fmt(e.target.value) }))} className={fieldBox({ extra: 'text-right tabular-nums' })} /></Field>
        <Field label="금융기관"><input value={f.institution} onChange={e => setF(x => ({ ...x, institution: e.target.value }))} className={fieldBox()} /></Field>
        <Field label="메모"><input value={f.memo} onChange={e => setF(x => ({ ...x, memo: e.target.value }))} className={fieldBox()} /></Field>
      </div>
      {err && <p className="mt-2 text-sm text-red-700">{err}</p>}
    </Modal>
  )
}

interface Cand { id: string; tx_date: string; description: string | null; counterparty_name: string | null; account_alias: string | null; amount_out: number; used: number; remain: number }
function TxDialog({ emps, defaultYear, onClose, onDone }: { emps: Emp[]; defaultYear: number; onClose: () => void; onDone: (m: string) => void }) {
  const [cands, setCands] = useState<Cand[] | null>(null)
  const [q, setQ] = useState('')
  const [pick, setPick] = useState<string | null>(null)
  const [year, setYear] = useState(String(defaultYear))
  const [amt, setAmt] = useState<Record<string, string>>({})
  const [institution, setInstitution] = useState('')
  const [memo, setMemo] = useState('')
  const [err, setErr] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [due, setDue] = useState<Record<string, number>>({})   // 직원 → 그 해 남은 금액(DC 부담금 − 납입)

  const search = useCallback(async () => {
    setCands(null)
    const res = await fetch(`/api/hr/salary?view=tx_candidates&q=${encodeURIComponent(q)}`)
    const json = await res.json().catch(() => ({}))
    if (!res.ok) { setErr(json.error ?? '조회 실패'); setCands([]); return }
    setCands(json.candidates)
  }, [q])
  useEffect(() => { search() }, [search])
  useEffect(() => {
    fetch(`/api/hr/salary?view=dc&year=${year}&mode=year`).then(r => r.json()).then(j => {
      const m: Record<string, number> = {}
      for (const r of (j.rows ?? []) as { employee_id: string; due: number; paid: number | null }[]) m[r.employee_id] = Math.max(0, r.due - (r.paid ?? 0))
      setDue(m)
    }).catch(() => setDue({}))
  }, [year])

  const tx = cands?.find(c => c.id === pick) ?? null
  const list = empChoices(emps, Number(year) || defaultYear)
  const sum = Object.values(amt).reduce((s, v) => s + (Number(v.replace(/[^\d]/g, '')) || 0), 0)
  const fillDue = () => {
    if (!tx) return
    let left = tx.remain
    const next: Record<string, string> = {}
    for (const e of list) { const d = Math.min(due[e.id] ?? 0, left); if (d > 0) { next[e.id] = d.toLocaleString('ko-KR'); left -= d } }
    setAmt(next)
  }
  const save = async () => {
    if (!tx) return
    setBusy(true)
    const items = Object.entries(amt).map(([employee_id, v]) => ({ employee_id, year: Number(year), amount: v.replace(/[^\d]/g, '') })).filter(i => Number(i.amount) > 0)
    const res = await fetch('/api/hr/salary', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action: 'add_payments_tx', transaction_id: tx.id, institution, memo, items }) })
    const json = await res.json().catch(() => ({}))
    setBusy(false)
    if (!res.ok) { setErr(json.error ?? '저장 실패'); return }
    onDone(`출금 ${tx.tx_date} ${won(tx.amount_out)}원을 ${json.inserted}명에게 나눠 적었습니다.${json.remainAfter ? ` 남은 금액 ${won(json.remainAfter)}원.` : ''}${json.suggested ? ' 통장 내역에 퇴직급여 계정을 추천했습니다.' : " (계정과목에 '퇴직급여'가 없어 추천하지 않았습니다)"}`)
  }
  return (
    <Modal title="통장 출금으로 납입 적기" size="xl" onClose={onClose}
      desc="회사 통장에서 퇴직연금 사업자로 나간 출금을 고르고, 직원별 금액으로 나눕니다. 후보는 적요 · 받는 분에 '퇴직 · DC · IRP · 연금'이 들어간 출금이고, 검색어(이름 · 금액)로 다른 출금도 찾을 수 있습니다."
      footer={<><Button onClick={onClose}>취소</Button><Button variant="primary" onClick={save} disabled={busy || !tx || sum <= 0 || sum > (tx?.remain ?? 0)}>{`납입 ${Object.values(amt).filter(v => Number(v.replace(/[^\d]/g, '')) > 0).length}건 저장`}</Button></>}>
      <div className="grid grid-cols-2 gap-3">
        <div>
          <div className="flex gap-2 mb-2"><input value={q} onChange={e => setQ(e.target.value)} placeholder="적요 · 받는 분 · 금액 검색" className={fieldBox({ size: 'sm' })} /></div>
          <div className="max-h-[45vh] overflow-auto border border-slate-200 rounded-lg">
            <table className={tbl.table}><thead><tr><th className={tbl.th} /><th className={tbl.th}>날짜</th><th className={tbl.th}>적요</th><th className={tbl.thNum}>출금</th><th className={tbl.thNum}>나눌 것</th></tr></thead>
              <tbody>{!cands ? <tr><td colSpan={5} className={tbl.empty}>찾는 중...</td></tr> : cands.map(c => (
                <tr key={c.id} className={`${tbl.tr} ${c.remain <= 0 ? 'opacity-50' : ''}`}>
                  <td className={tbl.td}><input type="radio" disabled={c.remain <= 0} checked={pick === c.id} onChange={() => { setPick(c.id); setAmt({}) }} /></td>
                  <td className={tbl.td}>{c.tx_date}</td>
                  <td className={tbl.td}>{c.counterparty_name || c.description}{c.account_alias && <span className={tbl.sub}>{c.account_alias}</span>}</td>
                  <td className={tbl.tdNum}>{won(c.amount_out)}</td>
                  <td className={tbl.tdNum}>{c.remain <= 0 ? <Badge tone="green">다 나눔</Badge> : won(c.remain)}</td>
                </tr>))}
                {cands && !cands.length && <tr><td colSpan={5} className={tbl.empty}>후보 출금이 없습니다. 검색어로 찾아보세요.</td></tr>}
              </tbody></table>
          </div>
        </div>
        <div>
          <div className="flex items-center gap-2 mb-2 text-sm">
            <span className="font-bold text-slate-700">귀속 연도</span>
            <input value={year} inputMode="numeric" onChange={e => setYear(e.target.value.replace(/[^\d]/g, '').slice(0, 4))} className={fieldBox({ size: 'sm', noWidth: true, extra: 'w-20' })} />
            <Button size="sm" onClick={fillDue} disabled={!tx}>남은 금액만큼 채우기</Button>
          </div>
          <div className="max-h-[38vh] overflow-auto border border-slate-200 rounded-lg">
            <table className={tbl.table}><thead><tr><th className={tbl.th}>직원</th><th className={tbl.thNum}>{year} 남은 금액</th><th className={tbl.thNum}>이번 납입</th></tr></thead>
              <tbody>{list.map(e => (
                <tr key={e.id} className={tbl.tr}>
                  <td className={tbl.td}>{e.name}{e.resign_date && <span className={tbl.sub}>퇴사 {e.resign_date}</span>}</td>
                  <td className={tbl.tdNum}>{due[e.id] == null ? '-' : won(due[e.id])}</td>
                  <td className={tbl.tdNum}><input value={amt[e.id] ?? ''} inputMode="numeric" disabled={!tx}
                    onChange={ev => setAmt(a => ({ ...a, [e.id]: fmt(ev.target.value.replace('-', '')) }))} className={fieldBox({ size: 'sm', noWidth: true, extra: 'w-28 text-right tabular-nums' })} /></td>
                </tr>))}</tbody>
              <tfoot><tr className={tbl.foot}><td className={tbl.td} colSpan={2}>합계 / 나눌 것</td><td className={`${tbl.tdNum} ${tx && sum > tx.remain ? tbl.neg : ''}`}>{won(sum)} / {tx ? won(tx.remain) : '-'}</td></tr></tfoot>
            </table>
          </div>
          <div className="grid grid-cols-2 gap-2 mt-2">
            <input value={institution} onChange={e => setInstitution(e.target.value)} placeholder="금융기관" className={fieldBox({ size: 'sm' })} />
            <input value={memo} onChange={e => setMemo(e.target.value)} placeholder="메모(예: 상반기분)" className={fieldBox({ size: 'sm' })} />
          </div>
          <p className="text-xs text-slate-600 mt-1">퇴직연금 사업자의 직원별 납입 명세를 보고 맞추세요. 합계는 출금의 남은 금액을 넘을 수 없습니다(나머지는 나중에 나눌 수 있음).</p>
        </div>
      </div>
      {err && <p className="mt-2 text-sm text-red-700">{err}</p>}
    </Modal>
  )
}
