'use client'

// 매출처 상세 › 이름 · 연결 (2026-12-17 — 개편 2단계, 기획서 docs/mockups/매출처_담당자_별칭_개편_기획서.html 6장)
// 이 매출처의 지금 이름 · 옛 이름 · 다른 이름 · 주문 표기를 한곳에서 보고, 안전한 조작만 한다:
//   다른 이름 추가 · 지우기 / 주문 표기 지우기(주문 · 선결제 원장이 없을 때만) / 다른 매출처로 옮기기(미리보기 + 사유).
// 해제(어디에도 안 붙임)는 없다. API /api/vendor-hub/names (lib/vendor-names.ts) — 조작은 거래처 관리 수정 권한.
import { useCallback, useEffect, useState } from 'react'
import { Modal } from '@/components/ui/modal'
import { Badge, Button, Card, Field, SectionTitle, btnCls, fieldBox, tbl } from '@/components/ui/kit'
import { confirmDialog } from '@/components/ui/confirm-dialog'
import { useAskDialog } from '@/components/ui/ask-dialog'

interface LabelRow {
  id: string; erp_name: string; is_current: boolean; orders: number; live_orders: number; foreign_orders: number
  ledger_lines: number; prepay_balance: number; created_at: string | null; can_delete: boolean
}
interface StrayLabel { id: string; erp_name: string; linked: { id: string; name: string } | null; orders: number }
interface View {
  vendor: { id: string; name: string; group_name: string | null }
  current_label: string
  other_names: { name: string; origin: string | null }[]
  labels: LabelRow[]
  strays: StrayLabel[]
  history: { field: string; old_name: string | null; new_name: string | null; changed_by_name: string | null; changed_at: string; reason: string | null }[]
  can_edit: boolean
}
export interface MovePreview {
  label: { id: string; erp_name: string }
  from: { id: string; name: string } | null
  to: { id: string; name: string; group_name: string | null }
  orders: { total: number; live: number; of_from: number; of_to: number; of_other: number; unset: number }
  moves_orders: number; ledger_lines: number; prepay_balance: number
  warnings: string[]; blockers: string[]
}

const won = (n: number) => `${n.toLocaleString('ko-KR')}원`
const HIST_LABEL: Record<string, string> = { name: '이름 변경', group: '소속 업체 변경', alias_move: '주문 표기 옮기기', alias_delete: '지우기', alias_add: '다른 이름 추가' }

export function attachedText(l: { orders: number; live_orders?: number; ledger_lines: number; prepay_balance?: number }): string {
  const parts = [
    l.orders ? `주문 ${l.orders}건${l.live_orders !== undefined && l.live_orders !== l.orders ? `(진행 ${l.live_orders})` : ''}` : '',
    l.ledger_lines ? `선결제 원장 ${l.ledger_lines}줄${l.prepay_balance ? ` · 잔액 ${won(l.prepay_balance)}` : ''}` : '',
  ].filter(Boolean)
  return parts.length ? parts.join(' · ') : '없음'
}

export default function NamesPanel({ vendorId, onChanged, onRename, flash }: {
  vendorId: string
  onChanged: () => void              // 상세 다시 불러오기
  onRename?: () => void              // "이름 변경" — 상세의 기본 정보 수정 칸을 연다
  flash: (m: string) => void
}) {
  const [view, setView] = useState<View | null>(null)
  const [err, setErr] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [move, setMove] = useState<{ label: { id: string; erp_name: string }; fixedTo?: { id: string; name: string } } | null>(null)
  const [histOpen, setHistOpen] = useState(false)
  const { ask, node: askNode } = useAskDialog()

  const load = useCallback(async () => {
    const res = await fetch(`/api/vendor-hub/names?vendor_id=${vendorId}`)
    const json = await res.json().catch(() => ({}))
    if (!res.ok) { setErr(json.error ?? '불러오지 못했습니다.'); return }
    setErr(null); setView(json as View)
  }, [vendorId])
  useEffect(() => { load() }, [load])

  const post = async (body: Record<string, unknown>, okMsg: string) => {
    setBusy(true)
    const res = await fetch('/api/vendor-hub/names', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
    const json = await res.json().catch(() => ({}))
    setBusy(false)
    if (!res.ok) { flash(json.error ?? '처리하지 못했습니다.'); return false }
    flash(okMsg + (json.logged === false ? ' (변경 이력은 123 마이그레이션 적용 뒤부터 남습니다)' : ''))
    await load(); onChanged()
    return true
  }
  const addName = async () => {
    const name = await ask({
      title: '옛 이름 · 다른 이름 추가', label: '이름', required: true, placeholder: '예: (주)가람은행 봄내 — 계산서에 찍히는 상호, 고객이 부르는 다른 이름',
      desc: `${view?.vendor.name ?? ''}\n추가한 이름으로 매출처를 등록하려 하면 새로 만들지 않고 이 매출처로 이어집니다. 계산서 자동 연결에도 쓰입니다.`,
      validate: v => (v.length < 2 ? '2글자 이상 적어 주세요.' : null),
    })
    if (name === null) return
    await post({ action: 'add_name', vendor_id: vendorId, name }, `'${name}'을(를) 추가했습니다.`)
  }
  const removeName = async (name: string) => {
    if (!(await confirmDialog(`'${name}'을(를) 지울까요?\n지우면 이 이름으로는 이 매출처가 찾아지지 않습니다(이름 검사 · 계산서 자동 연결).`))) return
    await post({ action: 'remove_name', vendor_id: vendorId, name }, `'${name}'을(를) 지웠습니다.`)
  }
  const removeLabel = async (l: LabelRow) => {
    if (!(await confirmDialog(`주문 표기 '${l.erp_name}'을(를) 지울까요?\n주문 · 선결제 원장이 하나도 달려 있지 않은 표기입니다.`))) return
    await post({ action: 'delete_label', alias_id: l.id }, `주문 표기 '${l.erp_name}'을(를) 지웠습니다.`)
  }

  if (err) return <Card className="mt-4"><SectionTitle>이름 · 연결</SectionTitle><div className="text-sm text-red-700">{err}</div></Card>
  if (!view) return <Card className="mt-4"><SectionTitle>이름 · 연결</SectionTitle><div className="text-sm text-slate-600">불러오는 중…</div></Card>
  const canEdit = view.can_edit

  return (
    <Card className="mt-4" pad={false}>
      <div id="names" className="flex items-center justify-between gap-2 flex-wrap px-4 pt-3.5 pb-2">
        <SectionTitle className="mb-0" hint="이 매출처를 가리키는 이름과, 주문에 찍힌 표기의 연결">이름 · 연결</SectionTitle>
        {canEdit && (
          <div className="flex gap-1.5">
            <Button size="sm" onClick={addName} disabled={busy}>옛 이름 · 다른 이름 추가</Button>
            {onRename && <Button size="sm" onClick={onRename} disabled={busy}>이름 변경</Button>}
          </div>
        )}
      </div>
      <div className="overflow-x-auto">
        <table className={tbl.table}>
          <thead><tr>
            <th className={tbl.th}>구분</th><th className={tbl.th}>이름</th><th className={tbl.th}>달려 있는 것</th><th className={tbl.th}>언제 · 누가</th><th className={tbl.th}></th>
          </tr></thead>
          <tbody>
            <tr className={tbl.tr}>
              <td className={tbl.td}><Badge tone="blue">지금 이름</Badge></td>
              <td className={tbl.td}><b>{view.vendor.name}</b></td>
              <td className={tbl.td}>새 주문에 찍히는 표기: <b>{view.current_label}</b>{view.vendor.group_name ? <span className="text-slate-600"> (소속 업체 {view.vendor.group_name})</span> : null}</td>
              <td className={tbl.td}></td><td className={tbl.td}></td>
            </tr>
            {view.other_names.map(o => (
              <tr key={`n-${o.name}`} className={tbl.tr}>
                <td className={tbl.td}><Badge>옛 이름 · 다른 이름</Badge></td>
                <td className={tbl.td}>{o.name}</td>
                <td className={`${tbl.td} text-slate-700`}>이름 검사 · 계산서 자동 연결에 사용</td>
                <td className={`${tbl.td} text-slate-600`}>{o.origin ?? ''}</td>
                <td className={`${tbl.td} text-right whitespace-nowrap`}>
                  {canEdit && <button onClick={() => removeName(o.name)} disabled={busy} className={btnCls('secondary', 'sm')}>지우기</button>}
                </td>
              </tr>
            ))}
            {view.labels.map(l => (
              <tr key={l.id} className={tbl.tr}>
                <td className={tbl.td}><Badge tone={l.is_current ? 'green' : 'gray'}>{l.is_current ? '주문 표기(지금)' : '주문 표기'}</Badge></td>
                <td className={tbl.td}>{l.erp_name}</td>
                <td className={tbl.td}>
                  {attachedText(l)}
                  {l.foreign_orders > 0 && <div className="text-amber-800">이 중 {l.foreign_orders}건은 주문처가 다른 매출처로 적혀 있습니다</div>}
                </td>
                <td className={`${tbl.td} text-slate-600`}>{l.created_at ? l.created_at.slice(0, 10) : ''}</td>
                <td className={`${tbl.td} text-right whitespace-nowrap`}>
                  {canEdit && !l.is_current && (l.can_delete
                    ? <button onClick={() => removeLabel(l)} disabled={busy} className={btnCls('secondary', 'sm')}>지우기</button>
                    : <button onClick={() => setMove({ label: { id: l.id, erp_name: l.erp_name } })} disabled={busy} className={btnCls('secondary', 'sm')}>다른 매출처로 옮기기</button>)}
                </td>
              </tr>
            ))}
            {view.strays.map(s => (
              <tr key={`s-${s.id}`} className={`${tbl.tr} bg-amber-50`}>
                <td className={tbl.td}><Badge tone="amber">다른 곳에 붙은 표기</Badge></td>
                <td className={tbl.td}>{s.erp_name}</td>
                <td className={tbl.td}>
                  이 매출처의 주문 {s.orders}건이 쓰는데 {s.linked ? <>매출처 <a href={`/sales-hub/${s.linked.id}`} className="underline font-semibold">{s.linked.name}</a>에 붙어 있습니다</> : '어느 매출처에도 붙어 있지 않습니다'}
                  <div className="text-amber-900">그 주문의 매출 · 미수가 이 매출처에 잡히지 않습니다</div>
                </td>
                <td className={tbl.td}></td>
                <td className={`${tbl.td} text-right whitespace-nowrap`}>
                  {canEdit && <button onClick={() => setMove({ label: { id: s.id, erp_name: s.erp_name }, fixedTo: { id: view.vendor.id, name: view.vendor.name } })} disabled={busy} className={btnCls('primary', 'sm')}>이 매출처로 옮기기</button>}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <div className="px-4 py-2.5 text-xs text-slate-600 leading-relaxed">
        주문 표기는 주문을 저장할 때 자동으로 생깁니다 — 글자는 주문에 찍힌 것과 같아야 해서 고치지 않습니다. 잘못 붙은 표기는 &ldquo;옮기기&rdquo;로, 쓰지 않는 표기는 &ldquo;지우기&rdquo;로 정리합니다.
        통장 키워드 · 카드번호는 아래 &lsquo;결제 · 계산서 정보&rsquo;에 있습니다.
        {view.history.length > 0 && (
          <> <button onClick={() => setHistOpen(o => !o)} className="underline text-slate-800">{histOpen ? '변경 이력 접기' : `변경 이력 ${view.history.length}건 보기`}</button></>
        )}
      </div>
      {histOpen && (
        <div className="px-4 pb-3">
          <ul className="text-xs text-slate-800 space-y-1">
            {view.history.map((h, i) => (
              <li key={i} className="leading-relaxed">
                <span className="text-slate-600">{h.changed_at.slice(0, 10)}</span> <b>{HIST_LABEL[h.field] ?? h.field}</b>{' '}
                {[h.old_name, h.new_name].filter(Boolean).join(' → ')}
                {h.changed_by_name ? <span className="text-slate-600"> · {h.changed_by_name}</span> : null}
                {h.reason ? <span className="text-slate-600"> · 사유: {h.reason}</span> : null}
              </li>
            ))}
          </ul>
        </div>
      )}
      {askNode}
      {move && (
        <LabelMoveDialog label={move.label} fixedTo={move.fixedTo} excludeVendorId={move.fixedTo ? undefined : vendorId}
          onClose={() => setMove(null)}
          onDone={async msg => { setMove(null); flash(msg); await load(); onChanged() }} />
      )}
    </Card>
  )
}

// ── 주문 표기 옮기기 창 — 옮길 매출처를 고르면 넘어가는 주문 · 선결제 잔액을 보여 주고 사유를 받는다 ──
interface Target { id: string; name: string; is_active: boolean; group_name: string | null }

export function LabelMoveDialog({ label, fixedTo, excludeVendorId, onClose, onDone }: {
  label: { id: string; erp_name: string }
  fixedTo?: { id: string; name: string }     // 옮길 곳이 정해진 경우(이 매출처로 옮기기)
  excludeVendorId?: string
  onClose: () => void
  onDone: (msg: string) => void
}) {
  const [q, setQ] = useState('')
  const [list, setList] = useState<Target[]>([])
  const [to, setTo] = useState<{ id: string; name: string } | null>(fixedTo ?? null)
  const [pv, setPv] = useState<MovePreview | null>(null)
  const [reason, setReason] = useState('')
  const [err, setErr] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    if (fixedTo || to || !q.trim()) { setList([]); return }
    const t = setTimeout(() => {
      fetch(`/api/vendor-hub/merge?q=${encodeURIComponent(q.trim())}&exclude=${excludeVendorId ?? ''}`)
        .then(r => r.json()).then(j => setList(j.vendors ?? [])).catch(() => setList([]))
    }, 250)
    return () => clearTimeout(t)
  }, [q, to, fixedTo, excludeVendorId])

  useEffect(() => {
    if (!to) { setPv(null); return }
    let dead = false
    setErr(null)
    fetch(`/api/vendor-hub/names?move=${label.id}&to=${to.id}`).then(async r => {
      const j = await r.json().catch(() => ({}))
      if (dead) return
      if (!r.ok) { setErr(j.error ?? '미리보기를 불러오지 못했습니다.'); setPv(null); return }
      setPv(j.preview as MovePreview)
    })
    return () => { dead = true }
  }, [to, label.id])

  const submit = async () => {
    if (!to || !pv) return
    if (reason.trim().length < 2) { setErr('옮기는 사유를 적어 주세요.'); return }
    setBusy(true); setErr(null)
    const res = await fetch('/api/vendor-hub/names', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'move_label', alias_id: label.id, to_vendor_id: to.id, reason: reason.trim() }),
    })
    const json = await res.json().catch(() => ({}))
    setBusy(false)
    if (!res.ok) { setErr(json.error ?? '옮기지 못했습니다.'); return }
    onDone(`주문 표기 '${label.erp_name}'을(를) ${to.name}${pv.from ? '(으)로 옮겼습니다' : '에 연결했습니다'}${json.moved_orders ? ` — 주문 ${json.moved_orders}건의 주문처도 함께 바뀌었습니다` : ''}${json.relabel && !json.relabel.skipped && (json.relabel.orders || json.relabel.consultations) ? ` · 주문 ${json.relabel.orders}건의 업체 · 지점 글자도 '${json.relabel.to_label}'(으)로 바꿨습니다` : ''}${json.logged === false ? ' (변경 이력은 123 마이그레이션 적용 뒤부터 남습니다)' : ''}`)
  }

  const blocked = !!pv?.blockers.length
  return (
    <Modal title={`${pv && !pv.from ? '주문 표기 연결' : '주문 표기 옮기기'} — ${label.erp_name}`} size="lg" onClose={busy ? undefined : onClose}
      desc="이 표기를 쓰는 주문의 매출 · 미수와 표기에 달린 선결제 잔액이 옮긴 매출처로 넘어갑니다. 주문에 찍힌 업체 · 지점 글자와 금액은 바뀌지 않습니다."
      footer={<><Button onClick={onClose} disabled={busy}>취소</Button>
        <Button variant="primary" onClick={submit} disabled={busy || !pv || blocked}>{busy ? '옮기는 중...' : to ? `${to.name}(으)로 옮기기` : '옮기기'}</Button></>}>
      <Field label="옮길 매출처" required>
        {to ? (
          <div className="flex items-center gap-2">
            <div className={fieldBox({ kind: 'auto', extra: 'flex items-center' })}>{to.name}{pv?.to.group_name ? ` · ${pv.to.group_name}` : ''}</div>
            {!fixedTo && <Button size="sm" onClick={() => { setTo(null); setPv(null); setErr(null) }} disabled={busy}>다시 고르기</Button>}
          </div>
        ) : (
          <>
            <input autoFocus value={q} onChange={e => setQ(e.target.value)} placeholder="매출처 이름으로 찾기" className={fieldBox()} />
            {list.length > 0 && (
              <div className="mt-1 border border-slate-300 rounded-lg max-h-52 overflow-y-auto divide-y divide-slate-200">
                {list.map(v => (
                  <button key={v.id} onClick={() => setTo({ id: v.id, name: v.name })} className="w-full text-left px-3 py-1.5 text-sm hover:bg-slate-100">
                    {v.name} <span className="text-xs text-slate-600">{v.group_name ?? ''}{v.is_active ? '' : ' · 비활성'}</span>
                  </button>
                ))}
              </div>
            )}
            {q.trim() && !list.length && <div className="mt-1 text-xs text-slate-600">찾는 매출처가 없습니다.</div>}
          </>
        )}
      </Field>

      {pv && (
        <>
          {pv.blockers.map((b, i) => <div key={`b${i}`} className="mt-2.5 rounded-lg border border-red-300 bg-red-50 px-3 py-2 text-xs text-red-800 leading-relaxed">{b}</div>)}
          {pv.warnings.map((w, i) => <div key={`w${i}`} className="mt-2.5 rounded-lg border border-amber-300 bg-amber-50 px-3 py-2 text-xs text-amber-900 leading-relaxed">{w}</div>)}
          <div className="mt-3 border border-slate-300 rounded-lg overflow-hidden">
            <table className={tbl.table}>
              <thead><tr><th className={tbl.th}>항목</th><th className={tbl.th}>지금</th><th className={tbl.th}>옮긴 뒤</th></tr></thead>
              <tbody>
                <tr className={tbl.tr}><td className={tbl.td}>표기가 붙은 매출처</td><td className={tbl.td}>{pv.from?.name ?? '(어디에도 안 붙음)'}</td><td className={tbl.td}><b>{pv.to.name}</b></td></tr>
                <tr className={tbl.tr}><td className={tbl.td}>이 표기를 쓰는 주문</td>
                  <td className={tbl.td}>{pv.orders.total}건{pv.orders.total !== pv.orders.live ? ` (진행 ${pv.orders.live})` : ''}</td>
                  <td className={tbl.td}>매출 · 미수가 <b>{pv.to.name}</b>에 잡힘{pv.moves_orders > 0 ? <> · 주문처 칸 {pv.moves_orders}건 함께 변경</> : null}</td></tr>
                <tr className={tbl.tr}><td className={tbl.td}>선결제 원장</td>
                  <td className={tbl.td}>{pv.ledger_lines ? `${pv.ledger_lines}줄 · 잔액 ${won(pv.prepay_balance)}` : '없음'}</td>
                  <td className={tbl.td}>{pv.ledger_lines ? <>잔액 <b>{won(pv.prepay_balance)}</b>이 {pv.to.name}(으)로 넘어감</> : '-'}</td></tr>
                <tr className={tbl.tr}><td className={tbl.td}>주문의 업체 · 지점 글자</td><td className={tbl.td} colSpan={2}>옮겨 가는 주문은 <b>{pv.to.name}</b>의 이름으로 바뀜(직접 입력 · 취소 안 된 주문 — 옛 글자는 기록에 남음)</td></tr>
                <tr className={tbl.tr}><td className={tbl.td}>담당자 · 금액</td><td className={tbl.td} colSpan={2}>그대로</td></tr>
              </tbody>
            </table>
          </div>
          <Field label="옮기는 사유" required className="mt-3">
            <input value={reason} onChange={e => setReason(e.target.value)} placeholder="예: 다른 지점의 표기가 잘못 붙어 있었음" className={fieldBox()} />
          </Field>
          <div className="mt-2 text-xs text-slate-500">누가 · 언제 · 어디서 어디로 옮겼는지 양쪽 매출처의 변경 이력에 남습니다.</div>
        </>
      )}
      {err && <div className="mt-2 text-xs text-red-700">{err}</div>}
    </Modal>
  )
}
