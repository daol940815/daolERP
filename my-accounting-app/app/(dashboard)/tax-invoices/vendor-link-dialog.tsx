'use client'

import { useEffect, useRef, useState } from 'react'
import { Modal } from '@/components/ui/modal'
import { Badge, Button, fieldBox } from '@/components/ui/kit'
import type { LinkCandidate, LinkPreview, LinkResult } from '@/lib/invoice-vendor-link'

// 매출 계산서 거래처 연결 창 (2026-12-31 사용자 승인 시안 "계산서 거래처 연결 시안")
//   계산서 업로드가 찾지 못한 상대처를 매출처에 붙인다. 비슷한 매출처 후보(또는 검색) 가운데 고르면
//   "연결하면 이렇게 됩니다"에 함께 붙을 계산서 수와 기억할 것(사업자번호 저장 · 다른 이름 저장)을 미리 보여 준다.
//   서버: /api/tax-invoices/[id]/vendor-link (lib/invoice-vendor-link.ts)

export interface VendorLinkTarget { id: string; counterparty_name?: string | null; counterparty_biz_number?: string | null }

export default function VendorLinkDialog({ invoice, onClose, onLinked }: {
  invoice: VendorLinkTarget
  onClose: () => void
  onLinked: (r: LinkResult) => void
}) {
  const [pv, setPv] = useState<LinkPreview | null>(null)
  const [q, setQ] = useState('')
  const [pick, setPick] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState<string | null>(null)
  const seq = useRef(0)

  // 후보 · 검색 결과 — 검색어는 잠깐 기다렸다가 묻는다. 늦게 온 답이 새 답을 덮지 않게 순번으로 가린다.
  useEffect(() => {
    const my = ++seq.current
    const t = setTimeout(async () => {
      const res = await fetch(`/api/tax-invoices/${invoice.id}/vendor-link${q.trim() ? `?q=${encodeURIComponent(q.trim())}` : ''}`)
      const json = await res.json().catch(() => ({}))
      if (my !== seq.current) return
      if (!res.ok) { setErr(json.error ?? '후보를 불러오지 못했습니다.'); return }
      const next = json as LinkPreview
      setErr(null); setPv(next)
      // 후보가 한 곳뿐이어도 미리 고르지 않는다 — 고르는 것은 사람(임의 연결 금지). 고른 곳이 목록에서 빠지면 선택을 푼다.
      setPick(p => (p && next.candidates.some(c => c.id === p) ? p : null))
    }, q.trim() ? 250 : 0)
    return () => clearTimeout(t)
  }, [invoice.id, q])

  const chosen = pv?.candidates.find(c => c.id === pick) ?? null
  // 서버가 읽은 계산서 값이 오면 그것을 쓴다(목록의 값은 그 전까지의 자리 표시)
  const name = (pv ? pv.invoice.counterparty_name : invoice.counterparty_name) ?? ''
  const biz = (pv ? pv.invoice.counterparty_biz_number : invoice.counterparty_biz_number) ?? ''

  const submit = async () => {
    if (!chosen || busy) return
    setBusy(true); setErr(null)
    const res = await fetch(`/api/tax-invoices/${invoice.id}/vendor-link`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ vendor_id: chosen.id }),
    })
    const json = await res.json().catch(() => ({}))
    setBusy(false)
    if (!res.ok) { setErr(json.error ?? '연결하지 못했습니다.'); return }
    onLinked(json as LinkResult)
  }

  return (
    <Modal title="거래처 연결" size="lg" onClose={busy ? undefined : onClose}
      footer={<>
        <Button onClick={onClose} disabled={busy}>닫기</Button>
        <Button variant="primary" onClick={submit} disabled={busy || !chosen}>{busy ? '연결하는 중...' : '연결'}</Button>
      </>}>
      <div className="flex flex-wrap gap-x-5 gap-y-1 rounded-lg border border-slate-300 bg-slate-50 px-3 py-2 text-sm">
        <div><span className="text-slate-600 mr-1.5">계산서 상호</span><b>{name || '-'}</b></div>
        <div><span className="text-slate-600 mr-1.5">사업자번호</span><b className="tabular-nums">{biz || '-'}</b></div>
        <div><span className="text-slate-600 mr-1.5">이 상대처의 미연결 계산서</span><b>{pv ? `${pv.same_count}건` : '…'}</b></div>
      </div>

      <div className="mt-3">
        <label htmlFor="vendor-link-q" className="text-xs font-bold text-slate-700">매출처 찾기</label>
        <input id="vendor-link-q" value={q} onChange={e => setQ(e.target.value)} placeholder="매출처 이름 · 사업자번호 — 비워 두면 비슷한 매출처를 보여 줍니다"
          className={fieldBox({ extra: 'mt-1' })} autoComplete="off" />
      </div>

      <div className="mt-3">
        <div className="text-xs font-bold text-slate-700">
          {!pv ? '불러오는 중...' : pv.searched ? `검색 결과 ${pv.candidates.length}곳` : pv.candidates.length ? `비슷한 매출처 ${pv.candidates.length}곳` : '비슷한 매출처가 없습니다'}
        </div>
        <div className="mt-1 flex flex-col gap-1.5">
          {(pv?.candidates ?? []).map(c => (
            <label key={c.id} className={`flex items-start gap-2 rounded-lg border px-3 py-2 cursor-pointer ${pick === c.id ? 'border-blue-600 bg-blue-50' : 'border-slate-300 hover:bg-slate-50'}`}>
              <input type="radio" name="vendor-link-cand" className="mt-1" checked={pick === c.id} onChange={() => setPick(c.id)} />
              <span className="min-w-0">
                <b className="text-slate-900">{c.name}</b>
                <span className="ml-2 inline-flex flex-wrap gap-1 align-middle">
                  {c.biz_number ? <Badge><span className="tabular-nums">사업자번호 {c.biz_number}</span></Badge> : <Badge tone="amber">사업자번호 없음</Badge>}
                  {c.why && <Badge tone="blue">{c.why}</Badge>}
                  {c.upgrade && <Badge tone="amber">매입처로만 등록됨</Badge>}
                </span>
              </span>
            </label>
          ))}
        </div>
        {pv && !pv.candidates.length && (
          <p className="mt-1 text-xs text-slate-600">
            {pv.searched ? '찾는 이름이 없습니다. ' : ''}처음 거래하는 곳이면 매출처 관리에서 먼저 등록한 뒤 다시 연결합니다 — 계산서 업로드는 새 매출처를 만들지 않습니다.
          </p>
        )}
      </div>

      {chosen ? <Effect c={chosen} name={name} biz={biz} count={pv?.same_count ?? 1} />
        : <p className="mt-3 text-xs text-slate-600">연결할 매출처를 고르면 무엇이 저장되는지 여기에 미리 보여 줍니다.</p>}
      {err && <p className="mt-3 text-sm text-red-700">{err}</p>}
    </Modal>
  )
}

function Effect({ c, name, biz, count }: { c: LinkCandidate; name: string; biz: string; count: number }) {
  return (
    <div className="mt-3 rounded-lg border border-dashed border-slate-400 px-3 py-2.5 text-sm">
      <div className="text-xs font-bold text-slate-700">연결하면 이렇게 됩니다</div>
      <ul className="mt-1 list-disc pl-5 space-y-0.5 text-slate-900">
        <li>
          {count > 1 ? <>이 계산서와 같은 상대처의 미연결 계산서 {count - 1}건, 모두 <b>{count}건</b>을</> : <>이 계산서 <b>1건</b>을</>} <b>{c.name}</b>에 연결합니다.
        </li>
        {c.remember === 'biz' && <li><b>{c.name}</b>에 사업자번호 <b className="tabular-nums">{biz}</b>를 저장합니다(지금 비어 있음). 다음 업로드부터 이 번호로 자동 연결됩니다.</li>}
        {c.remember === 'pair' && (
          <li>
            {c.biz_number && c.biz_number !== biz
              ? <><b>{c.name}</b>에는 다른 사업자번호(<span className="tabular-nums">{c.biz_number}</span>)가 있어 번호는 그대로 둡니다. </>
              : <>이 사업자번호를 쓰는 거래처가 또 있어 번호만으로는 가릴 수 없습니다. </>}
            계산서 상호와 사업자번호(<b>{name} [{biz}]</b>)를 이 매출처의 다른 이름으로 저장해 다음 업로드부터 자동 연결됩니다.
          </li>
        )}
        {c.remember === 'alias' && <li>계산서 상호(<b>{name}</b>)를 이 매출처의 다른 이름으로 저장해 다음 업로드부터 자동 연결됩니다.</li>}
        {c.remember === 'none' && <li>이 매출처는 이미 이 사업자번호 · 이름으로 찾아집니다. 따로 저장할 것은 없습니다.</li>}
        {c.upgrade && <li>매입처로만 등록된 곳입니다 — 연결하면 매출 겸용 거래처가 되어 매출처 관리에도 나옵니다.</li>}
        <li>연결된 계산서의 분개는 거래처를 채워 다시 맞춥니다. 금액은 바뀌지 않습니다.</li>
      </ul>
    </div>
  )
}
