'use client'

import { useCallback, useEffect, useMemo, useState } from 'react'
import { Badge, Button, fieldCls, type Tone } from '@/components/ui/kit'
import { Modal } from '@/components/ui/modal'
import { useInvoiceRestDialog } from '@/components/payments/invoice-rest-dialog'
import type { Group, Kind, Link, PInv, Preview, Suggestion } from '@/lib/invoice-bank-match'

// 계산서 · 통장 매칭 미리보기 창 (2026-12-14 사용자 결정 — 시안 docs/mockups/계산서_통장_매칭_신원_분할일부_시안.html)
//   계산서 내역 [매칭 미리보기](기간 · 선택 계산서) · 통장 내역 [계산서 매칭](선택 입금 · 출금)에서 같은 창을 연다.
//   추천만 보여 주고, 사람이 체크한 것만 연결한다. 확실(1:1 · 후보 하나)만 미리 체크.
//   일부 · 넘침은 [나눠 붙이기]로 금액을 바꿀 수 있고, 후보가 여럿이면 하나를 골라야 체크할 수 있다.
//   연결 뒤 계산서 대금이 내역의 일부면 나머지 금액의 계정을 묻는다(1319).

const won = (n: number) => n.toLocaleString('ko-KR')
const KIND: Record<Kind, { label: string; tone: Tone }> = {
  sure: { label: '1:1', tone: 'green' }, same: { label: '같은 금액 여럿', tone: 'blue' }, sum: { label: '합산', tone: 'blue' }, split: { label: '분할', tone: 'blue' },
  partial: { label: '일부', tone: 'amber' }, over: { label: '넘침', tone: 'red' }, pick: { label: '고르기', tone: 'gray' }, guess: { label: '추정', tone: 'gray' },
}
const GROUPS: { id: Group; title: string; desc: string; bg: string }[] = [
  { id: 'sure', title: '확실', desc: '1:1 · 신원 근거 있음 · 후보 하나 — 미리 체크했습니다', bg: 'bg-emerald-50 text-emerald-900' },
  { id: 'combo', title: '합산 · 분할 · 같은 금액 여럿', desc: '합이 맞는 조합이 하나뿐이거나, 같은 금액을 날짜 순으로 짝지은 것 — 확인하고 체크', bg: 'bg-amber-50 text-amber-900' },
  { id: 'partial', title: '일부 · 넘침', desc: '금액이 딱 맞지 않음 — 오래된 계산서부터 채운 안. 붙일 금액을 확인하고 체크', bg: 'bg-amber-50 text-amber-900' },
  { id: 'review', title: '확인 필요', desc: '후보가 여럿이거나 신원이 추정뿐 — 하나를 고르면 체크할 수 있습니다', bg: 'bg-slate-100 text-slate-900' },
]

export interface MatchPreviewProps {
  direction: 'sales' | 'purchase'
  taxType?: string | null
  from?: string | null
  to?: string | null
  invoiceIds?: string[] | null
  txIds?: string[] | null
  onClose: () => void
  onApplied?: () => void
}

export function BankMatchPreview(p: MatchPreviewProps) {
  const [data, setData] = useState<Preview | null>(null)
  const [loading, setLoading] = useState(true)
  const [err, setErr] = useState<string | null>(null)
  const [checked, setChecked] = useState<Set<string>>(new Set())
  const [choice, setChoice] = useState<Record<string, number>>({})
  const [edited, setEdited] = useState<Record<string, Link[]>>({})
  const [splitFor, setSplitFor] = useState<Suggestion | null>(null)
  const [showUnknown, setShowUnknown] = useState(false)
  const [busy, setBusy] = useState(false)
  const [result, setResult] = useState<{ linked: number; amount: number; failed: { error: string }[] } | null>(null)
  const restDlg = useInvoiceRestDialog(() => p.onApplied?.())
  const tx = p.direction === 'sales' ? '입금' : '출금'
  const { direction, taxType, from, to, invoiceIds, txIds } = p
  const idsKey = (invoiceIds ?? []).join(',') + '|' + (txIds ?? []).join(',')

  const load = useCallback(async () => {
    setLoading(true); setErr(null)
    const res = await fetch('/api/tax-invoices/match-preview', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ direction, taxType, from, to, invoiceIds, txIds }),
    })
    const j = await res.json().catch(() => ({}))
    setLoading(false)
    if (!res.ok) { setErr(j.error ?? '미리보기를 불러오지 못했습니다.'); return }
    const d = j as Preview
    setData(d); setEdited({}); setChoice({})
    setChecked(new Set(d.suggestions.filter(s => s.prechecked).map(s => s.key)))
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [direction, taxType, from, to, idsKey])
  useEffect(() => { load() }, [load])

  const optOf = (s: Suggestion) => choice[s.key] ?? s.default_option
  const linksOf = (s: Suggestion): Link[] => edited[s.key] ?? (optOf(s) == null ? [] : s.options[optOf(s)!]?.links ?? [])
  const canCheck = (s: Suggestion) => linksOf(s).length > 0

  const sel = useMemo(() => (data?.suggestions ?? []).filter(s => checked.has(s.key) && canCheck(s)),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [data, checked, choice, edited])
  const selLinks = sel.flatMap(linksOf)
  const selAmount = selLinks.reduce((s, l) => s + l.amount, 0)
  // 같은 계산서 · 같은 내역이 두 줄에서 함께 체크되면 금액이 겹칠 수 있다 — 서버가 다시 검사하지만 미리 알린다
  const dupInv = new Set<string>()
  { const seen = new Set<string>(); for (const l of selLinks) { if (seen.has(l.invoice_id)) dupInv.add(l.invoice_id); seen.add(l.invoice_id) } }

  const toggle = (k: string, on: boolean) => setChecked(prev => { const n = new Set(prev); if (on) n.add(k); else n.delete(k); return n })

  const apply = async () => {
    if (!selLinks.length) return
    setBusy(true); setErr(null)
    const res = await fetch('/api/tax-invoices/match-apply', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ links: selLinks }) })
    const j = await res.json().catch(() => ({}))
    setBusy(false)
    if (!res.ok) { setErr(j.error ?? '연결하지 못했습니다.'); return }
    setResult({ linked: j.linked ?? 0, amount: j.amount ?? 0, failed: j.failed ?? [] })
    restDlg.ask(j.need_rest)
    p.onApplied?.()
    load()
  }

  const invCell = (i: PInv, amount?: number) => (
    <div key={i.id} className="leading-snug">
      <span className="tabular-nums">{i.issue_date}</span> <b className="tabular-nums">{won(i.remaining)}</b>
      {i.remaining !== i.total && <span className="text-xs text-slate-600"> (총 {won(i.total)})</span>}
      {amount != null && amount !== i.remaining && <span className="text-xs text-amber-800"> → {won(amount)} 붙임</span>}
      {i.item && <span className="text-xs text-slate-600"> · {i.item}</span>}
    </div>
  )

  const row = (s: Suggestion) => {
    const links = linksOf(s)
    const amtByInv = new Map(links.map(l => [l.invoice_id, l.amount]))
    const multi = s.options.length > 1 || s.default_option == null
    const shownInv = s.kind === 'pick' || s.kind === 'guess' ? s.invoices : s.invoices.filter(i => s.editable ? amtByInv.has(i.id) : true)
    return (
      <tr key={s.key} className="border-b border-slate-200 align-middle">
        <td className="px-2 py-2"><input type="checkbox" className="h-4 w-4" disabled={!canCheck(s)} checked={checked.has(s.key) && canCheck(s)} onChange={e => toggle(s.key, e.target.checked)} /></td>
        <td className="px-2 py-2 whitespace-nowrap"><Badge tone={KIND[s.kind].tone}>{KIND[s.kind].label}</Badge></td>
        <td className="px-2 py-2">
          <div className="font-semibold text-slate-900">{s.vendor_name}</div>
          {!multi && shownInv.map(i => invCell(i, s.editable ? amtByInv.get(i.id) : undefined))}
          {multi && (
            <div className="mt-1 space-y-1">
              {s.options.map((o, n) => (
                <label key={n} className="flex items-start gap-1.5 text-sm cursor-pointer">
                  <input type="radio" className="mt-1" name={s.key} checked={optOf(s) === n} onChange={() => { setChoice(c => ({ ...c, [s.key]: n })); toggle(s.key, true) }} />
                  <span className="tabular-nums">{o.label}</span>
                </label>
              ))}
            </div>
          )}
        </td>
        <td className="px-1 py-2 text-slate-500">↔</td>
        <td className="px-2 py-2">
          {s.txs.map(t => (
            <div key={t.id} className="leading-snug">
              <span className="tabular-nums">{t.tx_date}</span> {t.account && <span className="text-xs text-slate-600">{t.account}</span>} · {t.who || '(표기 없음)'} <b className="tabular-nums">{won(t.remaining)}</b>
              {t.remaining !== t.amount && <span className="text-xs text-slate-600"> ({tx} {won(t.amount)} 중)</span>}
              {t.branch && <span className="text-xs text-slate-600"> · 처리점 {t.branch}</span>}
            </div>
          ))}
        </td>
        <td className="px-2 py-2 text-xs text-slate-700 leading-relaxed">
          <div>{s.identity}</div>
          <div className="text-slate-600">{s.note}</div>
          {s.editable && <Button size="sm" className="mt-1" onClick={() => setSplitFor(s)}>나눠 붙이기</Button>}
          {s.invoices.some(i => dupInv.has(i.id)) && checked.has(s.key) && <div className="text-red-700">같은 계산서가 다른 줄에서도 체크됨</div>}
        </td>
      </tr>
    )
  }

  const footer = (
    <div className="flex w-full flex-wrap items-center gap-2">
      <span className="text-sm text-slate-900">선택 <b>{sel.length}</b>줄 · 연결 <b className="tabular-nums">{won(selAmount)}원</b></span>
      <span className="text-xs text-slate-600">전액이 계산서 대금인 {tx}은 {p.direction === 'sales' ? '외상매출금' : '미지급금'}으로 계정 확정 · 일부만이면 나머지 계정을 묻습니다</span>
      <span className="flex-1" />
      <Button onClick={p.onClose} disabled={busy}>닫기</Button>
      <Button variant="primary" onClick={apply} disabled={busy || !selLinks.length}>{busy ? '연결 중…' : `선택 ${sel.length}줄 연결`}</Button>
    </div>
  )

  const sug = data?.suggestions ?? []
  return (
    <>
      <Modal size="xl" onClose={busy ? undefined : p.onClose}
        title={`계산서 · 통장 매칭 미리보기 — ${p.direction === 'sales' ? '매출' : '매입'}${p.txIds?.length ? ` · 고른 ${tx} ${p.txIds.length}건` : p.invoiceIds?.length ? ` · 고른 계산서 ${p.invoiceIds.length}장` : ` · ${p.from ?? ''} ~ ${p.to ?? ''}`}`}
        desc="추천만 보여 줍니다. 체크한 것만 연결합니다 — 창을 열 때마다 다시 계산합니다."
        footer={footer}>
        {loading && <div className="py-10 text-center text-sm text-slate-600">계산 중…</div>}
        {err && <div className="mb-2 rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-700">{err}</div>}
        {result && (
          <div className="mb-2 rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-2 text-sm text-emerald-900">
            {result.linked}건 연결 · {won(result.amount)}원
            {result.failed.length > 0 && <div className="text-red-700">{result.failed.length}건 실패 — {Array.from(new Set(result.failed.map(f => f.error))).join(' / ')}</div>}
          </div>
        )}
        {data && !loading && (
          <div className="space-y-3">
            <div className="flex flex-wrap gap-2 text-sm">
              {GROUPS.map(g => <span key={g.id} className="rounded-lg border border-slate-300 px-3 py-1">{g.title} <b>{sug.filter(s => s.group === g.id).length}</b></span>)}
              <span className="rounded-lg border border-slate-300 px-3 py-1">신원 모름 <b>{data.unknown.length}</b></span>
            </div>
            {data.notes.map((n, i) => <div key={i} className="text-xs text-slate-600">{n}</div>)}
            {!sug.length && <div className="rounded-lg border border-slate-300 px-3 py-6 text-center text-sm text-slate-600">추천할 짝이 없습니다.</div>}
            {GROUPS.map(g => {
              const list = sug.filter(s => s.group === g.id)
              if (!list.length) return null
              const checkable = list.filter(canCheck)
              const all = checkable.length > 0 && checkable.every(s => checked.has(s.key))
              return (
                <div key={g.id} className="overflow-hidden rounded-lg border border-slate-300">
                  <div className={`flex items-center gap-2 px-3 py-2 text-sm font-bold ${g.bg}`}>
                    <input type="checkbox" className="h-4 w-4" disabled={!checkable.length} checked={all}
                      onChange={e => setChecked(prev => { const n = new Set(prev); for (const s of checkable) { if (e.target.checked) n.add(s.key); else n.delete(s.key) } return n })} />
                    {g.title} {list.length}줄 <span className="text-xs font-normal">— {g.desc}</span>
                  </div>
                  <table className="w-full text-sm">
                    <thead><tr><th className="w-8 px-2 py-1.5" /><th className="px-2 py-1.5 text-left text-xs">경우</th><th className="px-2 py-1.5 text-left text-xs">계산서 (남은 금액)</th><th /><th className="px-2 py-1.5 text-left text-xs">{tx}</th><th className="px-2 py-1.5 text-left text-xs">근거</th></tr></thead>
                    <tbody>{list.map(row)}</tbody>
                  </table>
                </div>
              )
            })}
            {data.unknown.length > 0 && (
              <div className="rounded-lg border border-slate-300">
                <div className="flex items-center gap-2 bg-slate-50 px-3 py-2 text-sm font-bold text-slate-900">
                  신원 모름 {data.unknown.length}건
                  <span className="text-xs font-normal text-slate-700">— 보낸 거래처를 찾지 못했고 추정 조건(서로 유일)에도 맞지 않는 {tx}. 계산서 내역 [매칭하기]에서 직접 붙이면 입금자 표기를 학습합니다</span>
                  <Button size="sm" className="ml-auto" onClick={() => setShowUnknown(v => !v)}>{showUnknown ? '접기' : '목록 보기'}</Button>
                </div>
                {showUnknown && (
                  <table className="w-full text-sm"><tbody>
                    {data.unknown.map(t => (
                      <tr key={t.id} className="border-t border-slate-200">
                        <td className="px-3 py-1.5 tabular-nums">{t.tx_date}</td><td className="px-3 py-1.5 text-xs text-slate-600">{t.account}</td>
                        <td className="px-3 py-1.5">{t.who || '(표기 없음)'}{t.branch && <span className="text-xs text-slate-600"> · 처리점 {t.branch}</span>}</td>
                        <td className="px-3 py-1.5 text-right tabular-nums">{won(t.remaining)}</td>
                      </tr>
                    ))}
                  </tbody></table>
                )}
              </div>
            )}
          </div>
        )}
      </Modal>
      {splitFor && (
        <SplitDialog s={splitFor} current={linksOf(splitFor)} tx={tx}
          onClose={() => setSplitFor(null)}
          onSave={links => { setEdited(e => ({ ...e, [splitFor.key]: links })); toggle(splitFor.key, links.length > 0); setSplitFor(null) }} />
      )}
      {restDlg.node}
    </>
  )
}

// 나눠 붙이기 — 입금 1건을 그 거래처의 계산서(기간 안)에 금액을 나눠 붙인다. 기본 = 오래된 계산서부터
function SplitDialog({ s, current, tx, onClose, onSave }: { s: Suggestion; current: Link[]; tx: string; onClose: () => void; onSave: (links: Link[]) => void }) {
  const t = s.txs[0]
  const pool = s.pool ?? s.invoices
  const init = Object.fromEntries(pool.map(i => [i.id, String(current.find(l => l.invoice_id === i.id)?.amount ?? '')]))
  const [amt, setAmt] = useState<Record<string, string>>(init)
  const num = (v: string) => Math.max(0, Math.round(Number(v.replace(/[^0-9]/g, '')) || 0))
  const sum = pool.reduce((a, i) => a + num(amt[i.id] ?? ''), 0)
  const overInv = pool.filter(i => num(amt[i.id] ?? '') > i.remaining)
  const left = t.remaining - sum
  const oldestFirst = () => {
    let l = t.remaining
    const next: Record<string, string> = {}
    for (const i of pool) { const take = Math.min(l, i.remaining); next[i.id] = take > 0 ? String(take) : ''; l -= take }
    setAmt(next)
  }
  const bad = left < 0 || overInv.length > 0 || sum === 0
  return (
    <Modal size="lg" title={`나눠 붙이기 — ${t.tx_date} ${t.who || ''} ${won(t.remaining)}원`} onClose={onClose}
      desc={`이 ${tx}을 ${s.vendor_name}의 계산서에 나눠 붙입니다. 기본은 오래된 계산서부터 채우기 — 다른 순서로 냈다면 금액을 바꾸세요.`}
      footer={<><Button onClick={onClose}>취소</Button><Button variant="primary" disabled={bad} onClick={() => onSave(pool.filter(i => num(amt[i.id] ?? '') > 0).map(i => ({ invoice_id: i.id, transaction_id: t.id, amount: num(amt[i.id]) })))}>이대로</Button></>}>
      <div className="mb-2 flex gap-2"><Button size="sm" onClick={oldestFirst}>오래된 계산서부터 채우기</Button><Button size="sm" onClick={() => setAmt({})}>비우기</Button></div>
      <table className="w-full text-sm">
        <thead><tr><th className="px-2 py-1.5 text-left text-xs">발행일</th><th className="px-2 py-1.5 text-left text-xs">품목</th><th className="px-2 py-1.5 text-right text-xs">남은 금액</th><th className="px-2 py-1.5 text-right text-xs">붙일 금액</th></tr></thead>
        <tbody>
          {pool.map(i => (
            <tr key={i.id} className="border-b border-slate-200">
              <td className="px-2 py-1.5 tabular-nums">{i.issue_date}</td>
              <td className="px-2 py-1.5 text-xs text-slate-700">{i.item ?? ''}</td>
              <td className="px-2 py-1.5 text-right tabular-nums">{won(i.remaining)}</td>
              <td className="px-2 py-1.5 text-right">
                <input className={fieldCls('free', 'sm', 'w-32 text-right tabular-nums')} inputMode="numeric" value={amt[i.id] ?? ''}
                  onChange={e => setAmt(a => ({ ...a, [i.id]: e.target.value.replace(/[^0-9]/g, '') }))} />
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      <div className="mt-2 text-sm text-slate-900">붙일 금액 합 <b className="tabular-nums">{won(sum)}원</b> · {tx} 남은 금액 <b className="tabular-nums">{won(t.remaining)}원</b>
        {left > 0 && <span className="text-amber-800"> · 남는 {won(left)}원은 연결 뒤 계정을 묻습니다</span>}
        {left < 0 && <span className="text-red-700"> · {tx} 금액을 {won(-left)}원 넘습니다</span>}
        {overInv.length > 0 && <span className="text-red-700"> · 계산서 남은 금액을 넘는 줄이 있습니다</span>}
      </div>
    </Modal>
  )
}
