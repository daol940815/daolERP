'use client'

// 소속 업체 변경 창 (2026-12-17 — 시안 docs/mockups/매출처_소속업체_재발방지_시안.html 3번 탭)
// 처음에 업체를 잘못 골라 등록한 매출처를 고친다. 바꾸기 전에 무엇이 바뀌는지 보여 주고 사유를 받는다.
// 저장: POST /api/vendor-hub/group-change (거래처 관리 수정 권한). 주문 원본은 건드리지 않는다.
import { useCallback, useEffect, useState } from 'react'
import { Modal } from '@/components/ui/modal'
import { Button, Field, fieldBox, tbl } from '@/components/ui/kit'

interface GroupLite { id: string; name: string }
interface Preview {
  vendor: { id: string; name: string }
  relabel?: { available: boolean; to_label: string; orders: number; consultations: number } | null   // 함께 바뀔 주문 · 상담일지 글자 (126)
  from: GroupLite | null; to: GroupLite | null; suggested: GroupLite | null
  new_name: string
  before: { bank: string; branch: string | null }
  after: { bank: string; branch: string | null } | null
  old_names: { name: string; remove_default: boolean; why: string }[]
  aliases: { id: string; erp_name: string; new_name: string | null; orders: number }[]
  consults: number
  clears: string[]
  orders: { total: number; live: string[] }
  blockers: string[]
  child_count: number
  children: { id: string; name: string; new_name: string; blockers: string[] }[]
}
export interface GroupChangeDone { name: string; group: GroupLite; logged: boolean; live_orders: string[]; children_moved?: string[]; children_failed?: string[]; relabel?: { orders: number; consultations: number; to_label: string; skipped: string | null } }

const shown = (d: { bank: string; branch: string | null } | null) => (d ? [d.bank, d.branch ?? '(지점 없음)'].join(' / ') : '-')

export default function GroupChangeDialog({ vendorId, initialTo, initialName, onClose, onDone }: {
  vendorId: string
  initialTo?: string | null        // 미리 고를 업체(이름 수정에서 넘어온 경우)
  initialName?: string | null      // 바꾼 뒤 이름(이름 수정에서 넘어온 경우)
  onClose: () => void
  onDone: (r: GroupChangeDone) => void
}) {
  const [pv, setPv] = useState<Preview | null>(null)
  const [groups, setGroups] = useState<GroupLite[]>([])
  const [to, setTo] = useState<string>(initialTo ?? '')
  const [name, setName] = useState<string>(initialName ?? '')
  const [nameTouched, setNameTouched] = useState(!!initialName)
  const [remove, setRemove] = useState<Set<string>>(new Set())
  const [reason, setReason] = useState('')
  const [err, setErr] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [withKids, setWithKids] = useState(false)   // 하위 조직도 함께 옮기기

  const load = useCallback(async (toId: string, nm: string | null, kids = false) => {
    const q = new URLSearchParams({ vendor_id: vendorId })
    if (kids) q.set('children', '1')
    if (toId) q.set('to', toId)
    if (nm) q.set('name', nm)
    const res = await fetch(`/api/vendor-hub/group-change?${q}`)
    const json = await res.json().catch(() => ({}))
    if (!res.ok) { setErr(json.error ?? '불러오지 못했습니다.'); return }
    const p = json.preview as Preview
    setPv(p); setGroups(json.groups ?? [])
    setRemove(new Set(p.old_names.filter(o => o.remove_default).map(o => o.name)))
    if (!toId && p.to) setTo(p.to.id)
    if (!nm) setName(p.new_name)
  }, [vendorId])
  useEffect(() => { load(initialTo ?? '', initialName ?? null) }, [load, initialTo, initialName])

  const pickTo = (id: string) => { setTo(id); setErr(null); load(id, nameTouched ? name : null, withKids) }
  const applyName = () => { if (pv && name.trim() && name.trim() !== pv.new_name) { setNameTouched(true); load(to, name.trim(), withKids) } }
  const toggleKids = (on: boolean) => { setWithKids(on); setErr(null); load(to, nameTouched ? name : null, on) }

  const submit = async () => {
    if (!pv) return
    if (!to) { setErr('바꿀 업체를 골라 주세요.'); return }
    if (reason.trim().length < 2) { setErr('변경 사유를 적어 주세요.'); return }
    setBusy(true); setErr(null)
    const res = await fetch('/api/vendor-hub/group-change', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ vendor_id: vendorId, to_group_id: to, reason: reason.trim(), remove_names: Array.from(remove), new_name: nameTouched ? name.trim() : undefined, with_children: withKids }),
    })
    const json = await res.json().catch(() => ({}))
    setBusy(false)
    if (!res.ok) { setErr(json.error ?? '변경하지 못했습니다.'); return }
    onDone(json as GroupChangeDone)
  }

  const blocked = !!pv?.blockers.length
  const renamed = pv?.aliases.find(a => a.new_name)
  return (
    <Modal title={`소속 업체 변경${pv ? ` — ${pv.vendor.name}` : ''}`} size="lg" onClose={busy ? undefined : onClose}
      desc="처음에 업체를 잘못 골라 등록한 매출처를 고칩니다. 주문 · 담당자 · 카드는 이 매출처에 그대로 붙어 있습니다."
      footer={<><Button onClick={onClose} disabled={busy}>취소</Button>
        <Button variant="primary" onClick={submit} disabled={busy || !pv || blocked || !to}>{busy ? '변경 중...' : pv?.to ? `${pv.to.name}(으)로 변경` : '변경'}</Button></>}>
      {!pv ? <div className="text-sm text-slate-600 py-6 text-center">{err ?? '불러오는 중…'}</div> : (
        <>
          <div className="grid grid-cols-2 gap-3">
            <Field label="지금 소속 업체">
              <div className={fieldBox({ kind: 'auto', extra: 'flex items-center' })}>{pv.from?.name ?? '(없음)'}</div>
            </Field>
            <Field label="바꿀 업체" required hint={pv.suggested ? `이름이 가리키는 업체: ${pv.suggested.name}` : undefined}>
              <select value={to} onChange={e => pickTo(e.target.value)} className={fieldBox({ kind: 'pick' })}>
                <option value="">선택</option>
                {groups.filter(g => g.id !== pv.from?.id).map(g => <option key={g.id} value={g.id}>{g.name}</option>)}
              </select>
            </Field>
          </div>
          <Field label="바꾼 뒤 매출처 이름" className="mt-2.5" hint="옛 업체명으로 시작하면 새 업체명으로 바꿔 끼웁니다. 고치면 아래 미리보기가 다시 계산됩니다">
            <input value={name} onChange={e => setName(e.target.value)} onBlur={applyName}
              onKeyDown={e => { if (e.key === 'Enter') { e.preventDefault(); applyName() } }} className={fieldBox()} />
          </Field>

          {pv.child_count > 0 && (
            <div className="mt-2.5 rounded-lg border border-slate-300 px-3 py-2 text-xs text-slate-800 leading-relaxed">
              <label className="flex items-center gap-2 font-semibold">
                <input type="checkbox" checked={withKids} onChange={e => toggleKids(e.target.checked)} disabled={busy} />
                하위 조직 {pv.child_count}곳도 함께 옮기기
              </label>
              {withKids && pv.children.length > 0 && (
                <ul className="mt-1.5 space-y-0.5">
                  {pv.children.map(c => (
                    <li key={c.id} className={c.blockers.length ? 'text-red-700' : ''}>
                      {c.name}{c.new_name !== c.name ? <> → <b>{c.new_name}</b></> : <span className="text-slate-600"> (이름 그대로)</span>}
                      {c.blockers.length > 0 && <> — {c.blockers[0]}</>}
                    </li>
                  ))}
                </ul>
              )}
            </div>
          )}

          {pv.blockers.map((b, i) => (
            <div key={i} className="mt-2.5 rounded-lg border border-red-300 bg-red-50 px-3 py-2 text-xs text-red-800 leading-relaxed">{b}</div>
          ))}

          {pv.to && (
            <div className="mt-3 border border-slate-300 rounded-lg overflow-hidden">
              <table className={tbl.table}>
                <thead><tr><th className={tbl.th}>항목</th><th className={tbl.th}>지금</th><th className={tbl.th}>바뀐 뒤</th></tr></thead>
                <tbody>
                  <tr className={tbl.tr}><td className={tbl.td}>주문 · 발주서 표기</td><td className={`${tbl.td} line-through text-slate-500`}>{shown(pv.before)}</td>
                    <td className={tbl.td}><b>{shown(pv.after)}</b> <span className="text-slate-600">(앞으로 저장하는 주문부터)</span></td></tr>
                  {pv.new_name !== pv.vendor.name && (
                    <tr className={tbl.tr}><td className={tbl.td}>매출처 이름</td><td className={tbl.td}>{pv.vendor.name}</td><td className={tbl.td}><b>{pv.new_name}</b></td></tr>
                  )}
                  {renamed && (
                    <tr className={tbl.tr}><td className={tbl.td}>주문 표기</td><td className={tbl.td}>{renamed.erp_name} (주문 {renamed.orders})</td><td className={tbl.td}>{renamed.new_name}</td></tr>
                  )}
                  {pv.consults > 0 && (
                    <tr className={tbl.tr}><td className={tbl.td}>상담일지의 업체 연결</td><td className={tbl.td}>{pv.from?.name} {pv.consults}건</td><td className={tbl.td}>{pv.to.name}</td></tr>
                  )}
                  {pv.clears.length > 0 && (
                    <tr className={tbl.tr}><td className={tbl.td}>비우는 연결</td><td className={tbl.td}>{pv.clears.join(' · ')}</td><td className={tbl.td}>비움 — 옛 업체 쪽을 가리키고 있어서</td></tr>
                  )}
                  <tr className={tbl.tr}><td className={tbl.td}>담당자 · 지점 담당 · 카드</td><td className={tbl.td} colSpan={2}>그대로</td></tr>
                </tbody>
              </table>
            </div>
          )}

          {pv.old_names.length > 0 && (
            <div className="mt-3">
              <div className="text-xs font-bold text-slate-700 mb-1">함께 뺄 옛 이름</div>
              {pv.old_names.map(o => (
                <label key={o.name} className="flex items-start gap-2 text-xs text-slate-800 py-0.5 leading-relaxed">
                  <input type="checkbox" className="mt-0.5" checked={remove.has(o.name)}
                    onChange={e => setRemove(prev => { const n = new Set(prev); if (e.target.checked) n.add(o.name); else n.delete(o.name); return n })} />
                  <span><b>{o.name}</b> <span className="text-slate-600">— {o.why}</span></span>
                </label>
              ))}
            </div>
          )}

          {/* 2026-12-29 (126): 저장된 주문 · 상담일지의 글자도 새 업체 · 새 이름을 따라간다 — 전에는 "바뀌지 않습니다"였다 */}
          {pv.relabel?.available ? (
            (pv.relabel.orders + pv.relabel.consultations > 0) && (
              <div className="mt-3 rounded-lg border border-slate-300 bg-slate-50 px-3 py-2 text-xs text-slate-800 leading-relaxed">
                <b>저장된 {[pv.relabel.orders ? `주문 ${pv.relabel.orders}건` : '', pv.relabel.consultations ? `상담일지 ${pv.relabel.consultations}건` : ''].filter(Boolean).join(' · ')}의 업체 · 지점 글자도 &lsquo;{pv.relabel.to_label}&rsquo;(으)로 바뀝니다.</b>
                {' '}취소한 주문 · 지운 상담일지는 그대로 두고, 옛 글자는 기록에 남아 그 글자로도 검색됩니다. 지난 기간 보고서를 다시 뽑으면 새 이름으로 나옵니다.
              </div>
            )
          ) : pv.orders.total > 0 && (
            <div className="mt-3 rounded-lg border border-amber-300 bg-amber-50 px-3 py-2 text-xs text-amber-900 leading-relaxed">
              <b>이미 저장된 주문 {pv.orders.total}건의 표기는 바뀌지 않습니다</b>(126 마이그레이션 적용 전 — 적용 뒤부터 함께 바뀝니다).
            </div>
          )}

          <Field label="변경 사유" required className="mt-3">
            <input value={reason} onChange={e => setReason(e.target.value)} placeholder="예: 등록할 때 업체를 잘못 고름" className={fieldBox()} />
          </Field>
          {err && <div className="mt-2 text-xs text-red-700">{err}</div>}
          <div className="mt-2 text-xs text-slate-500">누가 · 언제 · 어디서 어디로 바꿨는지 변경 이력에 남습니다.</div>
        </>
      )}
    </Modal>
  )
}
