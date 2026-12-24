'use client'

import { useMemo, useState } from 'react'
import { Badge, Button, fieldBox, type Tone } from '@/components/ui/kit'
import { Modal } from '@/components/ui/modal'
import { REASON_LABEL, type Candidate, type Reason, type SuggestGroup } from '@/lib/tx-vendor-suggest-types'

// 통장 내역 거래처 연결 창 (2026-12-21 사용자 결정 — 방식 A, 시안 docs/mockups/통장_거래처_연결_방식비교_시안.html)
//   VendorBulkDialog — [거래처 자동 연결]: 확실한 추천(후보 한 곳)만 표기별로 묶은 목록. 체크한 것만 한 번에 연결
//   VendorPickDialog — 작은 창: 한 표기(또는 한 거래)의 후보와 근거를 보고 고른다. 고르기 여러 건이면 이어서 넘긴다(1 / N)
// 둘 다 통장 내역 화면 위에 뜨는 창이다(별도 화면 없음). 저장은 부모가 준 onLink 가 한다.

const won = (n: number) => n.toLocaleString('ko-KR')
const TONE: Record<Reason, Tone> = { biz: 'green', history: 'blue', keyword: 'green', name: 'green', branch: 'blue' }
export type LinkReq = { tx_ids: string[]; vendor_id: string }

export function ReasonLine({ c }: { c: Candidate }) {
  return (
    <span className="inline-flex flex-wrap items-center gap-1">
      {c.reasons.map(r => <Badge key={r} tone={TONE[r]}>{REASON_LABEL[r]}</Badge>)}
      {c.history_n > 0 && <span className="text-xs text-slate-600">같은 표기 {c.history_n}건{c.history_last ? ` · 마지막 ${c.history_last}` : ''}</span>}
      {c.branch_why && <span className="text-xs text-slate-600">{c.branch_why}</span>}
      {c.expense && <Badge tone="gray">경비성 매입처</Badge>}
    </span>
  )
}

export function VendorBulkDialog({ groups, pickCount, noneCount, skipCount, busy, onLink, onClose, onPick }: {
  groups: SuggestGroup[]           // status === 'sure'
  pickCount: number; noneCount: number; skipCount: number
  busy: boolean
  onLink: (links: LinkReq[]) => Promise<boolean>
  onClose: () => void
  onPick: () => void               // 고르기 이어서
}) {
  const [sel, setSel] = useState<Set<string>>(() => new Set(groups.map(g => g.key)))
  const chosen = groups.filter(g => sel.has(g.key))
  const count = chosen.reduce((s, g) => s + g.count, 0)
  const all = groups.length > 0 && groups.every(g => sel.has(g.key))
  const submit = async () => {
    const ok = await onLink(chosen.map(g => ({ tx_ids: g.tx_ids, vendor_id: g.candidates[0].vendor_id })))
    if (ok && pickCount > 0) onPick()
  }
  return (
    <Modal size="xl" onClose={busy ? undefined : onClose}
      title={`거래처 자동 연결 — 확실 ${won(groups.reduce((s, g) => s + g.count, 0))}건 · 표기 ${groups.length}종`}
      desc="후보가 한 곳뿐인 것만 모았습니다. 체크한 것만 연결합니다."
      footer={
        <div className="flex w-full flex-wrap items-center gap-2">
          <span className="text-sm text-slate-900">선택 <b>{won(count)}</b>건</span>
          <span className="text-xs text-slate-600">
            {pickCount > 0 && `고르기 ${won(pickCount)}건은 연결 뒤 작은 창에서 이어서 · `}못 찾음 {won(noneCount)} · 연결 불필요 {won(skipCount)}은 통장 내역 칩으로 봅니다
          </span>
          <span className="flex-1" />
          <Button onClick={onClose} disabled={busy}>닫기</Button>
          {groups.length === 0 && pickCount > 0
            ? <Button variant="primary" onClick={onPick}>고르기 {won(pickCount)}건 시작</Button>
            : <Button variant="primary" disabled={busy || !count} onClick={submit}>{busy ? '연결 중…' : `선택 ${won(count)}건 연결`}</Button>}
        </div>
      }>
      {groups.length === 0 ? (
        <div className="rounded-lg border border-slate-300 px-3 py-6 text-center text-sm text-slate-600">확실한 추천이 없습니다.{pickCount > 0 && ' 후보가 여럿인 것은 [고르기]로 이어서 할 수 있습니다.'}</div>
      ) : (
        <div className="overflow-x-auto rounded-lg border border-slate-300">
          <table className="w-full text-sm">
            <thead><tr>
              <th className="w-8 px-2 py-1.5"><input type="checkbox" className="h-4 w-4" checked={all} onChange={e => setSel(e.target.checked ? new Set(groups.map(g => g.key)) : new Set())} /></th>
              <th className="px-2 py-1.5 text-left text-xs">표기 (적요 · 입금자)</th><th className="px-2 py-1.5 text-right text-xs">건수</th><th className="px-2 py-1.5 text-right text-xs">금액 합</th>
              <th className="px-2 py-1.5 text-left text-xs">연결할 거래처</th><th className="px-2 py-1.5 text-left text-xs">근거</th>
            </tr></thead>
            <tbody>
              {groups.map(g => {
                const c = g.candidates[0]
                return (
                  <tr key={g.key} className="border-t border-slate-200 align-middle">
                    <td className="px-2 py-1.5"><input type="checkbox" className="h-4 w-4" checked={sel.has(g.key)}
                      onChange={e => setSel(p => { const n = new Set(p); if (e.target.checked) n.add(g.key); else n.delete(g.key); return n })} /></td>
                    <td className="px-2 py-1.5 text-slate-900">{g.who}<div className="text-xs text-slate-600">{g.side === 'in' ? '입금' : g.side === 'out' ? '출금' : '입금 · 출금'} · {g.first_date === g.last_date ? g.first_date : `${g.first_date} ~ ${g.last_date}`}</div></td>
                    <td className="px-2 py-1.5 text-right tabular-nums">{won(g.count)}</td>
                    <td className="px-2 py-1.5 text-right tabular-nums">{won(g.amount)}</td>
                    <td className="px-2 py-1.5 font-semibold text-slate-900">{c.name}</td>
                    <td className="px-2 py-1.5"><ReasonLine c={c} /></td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        </div>
      )}
    </Modal>
  )
}

// 작은 창 — group 의 후보에서 고른다. onlyTxId 를 주면 그 거래에서 연 것(같은 표기 나머지 함께 연결 체크).
export function VendorPickDialog({ group, onlyTxId, vendors, busy, step, onLink, onSkip, onClose }: {
  group: SuggestGroup
  onlyTxId?: string | null
  vendors: { id: string; name: string }[]
  busy: boolean
  step?: { index: number; total: number } | null   // 고르기 이어서 할 때 1 / N
  onLink: (link: LinkReq) => Promise<boolean>
  onSkip?: () => void
  onClose: () => void
}) {
  const [vid, setVid] = useState<string>(group.candidates.length === 1 && group.status === 'sure' ? group.candidates[0].vendor_id : '')
  const [q, setQ] = useState('')
  const [allSame, setAllSame] = useState(true)
  const others = group.count - (onlyTxId ? 1 : 0)
  const found = useMemo(() => {
    const k = q.replace(/\s+/g, '').toLowerCase()
    if (k.length < 2) return []
    const has = new Set(group.candidates.map(c => c.vendor_id))
    return vendors.filter(v => !has.has(v.id) && v.name.replace(/\s+/g, '').toLowerCase().includes(k)).slice(0, 6)
  }, [q, vendors, group])
  const txIds = onlyTxId && !allSame ? [onlyTxId] : group.tx_ids
  const optCls = (on: boolean) => `block cursor-pointer rounded-lg border px-3 py-2 mb-1.5 leading-relaxed ${on ? 'border-slate-900 bg-slate-50' : 'border-slate-300 hover:bg-slate-50'}`
  return (
    <Modal size="md" onClose={busy ? undefined : onClose}
      title={<>{group.status === 'pick' ? '거래처 고르기' : '거래처 연결'}{step && <span className="ml-2 text-sm font-normal text-slate-600">{step.index} / {step.total}</span>}</>}
      footer={
        <div className="flex w-full items-center gap-2">
          {onSkip && <Button onClick={onSkip} disabled={busy}>건너뛰기</Button>}
          <span className="flex-1" />
          <Button onClick={onClose} disabled={busy}>{step ? '그만하기' : '닫기'}</Button>
          <Button variant="primary" disabled={busy || !vid} onClick={() => onLink({ tx_ids: txIds, vendor_id: vid })}>
            {busy ? '연결 중…' : `${won(txIds.length)}건 연결${step && step.index < step.total ? '하고 다음' : ''}`}
          </Button>
        </div>
      }>
      <div className="text-sm text-slate-900">
        <div className="mb-2.5 rounded-lg border border-slate-300 bg-slate-50 px-3 py-2 leading-relaxed">
          <b>{group.who}</b> · {group.side === 'in' ? '입금' : group.side === 'out' ? '출금' : '입금 · 출금'} {won(group.count)}건 · <span className="tabular-nums">{won(group.amount)}원</span>
          <div className="text-xs text-slate-600">{group.first_date === group.last_date ? group.first_date : `${group.first_date} ~ ${group.last_date}`}</div>
        </div>
        {group.candidates.length === 0 && <div className="mb-2 text-xs text-slate-600">후보를 찾지 못했습니다. 아래에서 거래처를 검색해 고르세요 — 한 번 연결하면 다음부터 같은 표기는 이력으로 찾습니다.</div>}
        {group.candidates.map(c => (
          <label key={c.vendor_id} className={optCls(vid === c.vendor_id)}>
            <input type="radio" className="mr-1.5" name="vendor-pick" checked={vid === c.vendor_id} onChange={() => setVid(c.vendor_id)} />
            <b>{c.name}</b>
            <div className="mt-0.5"><ReasonLine c={c} /></div>
          </label>
        ))}
        {group.candidates.length > 1 && <div className="mb-2 text-xs text-slate-600">같은 표기를 두 곳 이상에 연결해 왔거나, 근거가 서로 다른 거래처를 가리킵니다. 가장 최근에 연결한 거래처가 위에 있습니다.</div>}
        <input value={q} onChange={e => setQ(e.target.value)} placeholder="다른 거래처 검색…" className={`${fieldBox()} mb-1.5`} />
        {found.map(v => (
          <label key={v.id} className={optCls(vid === v.id)}>
            <input type="radio" className="mr-1.5" name="vendor-pick" checked={vid === v.id} onChange={() => setVid(v.id)} />{v.name}
          </label>
        ))}
        {onlyTxId && others > 0 && (
          <label className="mt-1 flex items-center gap-2 text-sm"><input type="checkbox" className="h-4 w-4" checked={allSame} onChange={e => setAllSame(e.target.checked)} /> 같은 표기 나머지 {won(others)}건도 함께 연결</label>
        )}
      </div>
    </Modal>
  )
}
