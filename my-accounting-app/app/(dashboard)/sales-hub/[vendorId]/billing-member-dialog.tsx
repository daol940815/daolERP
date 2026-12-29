'use client'

// 소속 부서 추가 (2026-12-29) — 청구처 법인 화면에서 "이 법인으로 계산서를 받는 매출처"를 찾아 붙인다.
// 전에는 부서 쪽 상세(청구처 지정)나 매출처 관리 › 청구처 지정 화면에서만 할 수 있었다.
// 하는 일은 부서의 청구처를 이 법인으로 지정하는 것 하나(연결 정보) — 부서는 매출처로 그대로 남고 주문 · 계산서 원본은 바뀌지 않는다.

import { useEffect, useRef, useState } from 'react'

import { Modal } from '@/components/ui/modal'
import { btnCls, fieldBox } from '@/components/ui/kit'
import { confirmDialog } from '@/components/ui/confirm-dialog'
import type { MemberCandidate } from '@/lib/billing'

export default function BillingMemberDialog({ entity, onClose, onChanged }: {
  entity: { id: string; name: string; biz_number: string | null }
  onClose: () => void
  onChanged: () => void          // 하나라도 추가되면 부른다(상세 다시 불러오기)
}) {
  const [q, setQ] = useState('')
  const [rows, setRows] = useState<MemberCandidate[]>([])
  const [searching, setSearching] = useState(false)
  const [busy, setBusy] = useState<string | null>(null)
  const [added, setAdded] = useState<{ id: string; name: string }[]>([])
  const [err, setErr] = useState<string | null>(null)
  const seq = useRef(0)

  useEffect(() => {
    const term = q.trim()
    if (term.replace(/\s+/g, '').length < 2) { setRows([]); setSearching(false); return }
    const my = ++seq.current
    setSearching(true)
    const t = setTimeout(async () => {
      const r = await fetch(`/api/vendor-hub/billing?members_for=${entity.id}&q=${encodeURIComponent(term)}`).then(x => x.json()).catch(() => null)
      if (my !== seq.current) return
      setRows((r?.candidates ?? []) as MemberCandidate[]); setSearching(false)
    }, 250)
    return () => clearTimeout(t)
  }, [q, entity.id])

  const add = async (c: MemberCandidate) => {
    const notes: string[] = []
    if (c.billing) notes.push(`지금 청구처는 ${c.billing.name}입니다 — ${entity.name}(으)로 바뀝니다.`)
    if (c.biz_number) notes.push(`이 매출처는 자기 사업자번호(${c.biz_number})가 있습니다 — 계산서를 직접 받는 곳이 아닌지 확인해 주세요.`)
    if (!c.is_active) notes.push('비활성(숨김) 매출처입니다.')
    if (notes.length && !(await confirmDialog(`${c.name}을(를) ${entity.name}의 소속 부서로 추가할까요?\n\n${notes.join('\n')}`))) return
    setBusy(c.id); setErr(null)
    const res = await fetch('/api/vendor-hub/billing', { method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'set', vendor_ids: [c.id], billing_vendor_id: entity.id }) })
    const j = await res.json().catch(() => ({}))
    setBusy(null)
    if (!res.ok) { setErr(j.error ?? '추가하지 못했습니다.'); return }
    setAdded(a => [...a, { id: c.id, name: c.name }])
    setRows(rs => rs.map(r => (r.id === c.id ? { ...r, billing: null, block: '이미 소속 부서입니다' } : r)))
    onChanged()
  }

  return (
    <Modal size="lg" onClose={onClose}
      title="소속 부서 추가"
      desc={<>계산서를 <b>{entity.name}</b>{entity.biz_number ? ` (${entity.biz_number})` : ''} 이름으로 받는 매출처를 찾아 추가합니다.</>}
      footer={<button onClick={onClose} className={btnCls('secondary', 'md')}>닫기</button>}>
      <input autoFocus value={q} onChange={e => setQ(e.target.value)} placeholder="매출처 이름 검색 (두 글자 이상 — 예: 봄내지점)"
        className={fieldBox()} />
      <p className="mt-1.5 text-xs text-slate-600">
        추가해도 부서는 매출처로 그대로 남습니다. 그 부서 주문의 계산서 연결 · 미수 대사만 이 법인 기준으로 묶입니다. 빼려면 그 부서의 상세 화면 › 청구처 [변경] › 해제.
      </p>
      {err && <p className="mt-2 text-sm text-red-600">{err}</p>}

      <div className="mt-3 border border-slate-300 rounded-lg max-h-80 overflow-y-auto">
        {q.trim().replace(/\s+/g, '').length < 2 ? (
          <p className="px-3 py-6 text-center text-sm text-slate-500">매출처 이름을 두 글자 이상 적어 주세요.</p>
        ) : searching && !rows.length ? (
          <p className="px-3 py-6 text-center text-sm text-slate-500">찾는 중…</p>
        ) : !rows.length ? (
          <p className="px-3 py-6 text-center text-sm text-slate-500">찾는 매출처가 없습니다. 아직 등록되지 않은 부서면 매출처를 먼저 등록해 주세요.</p>
        ) : (
          <ul>
            {rows.map(c => (
              <li key={c.id} className="flex items-center gap-2 px-3 py-2 border-b border-slate-200 last:border-b-0">
                <div className="min-w-0 flex-1">
                  <div className="text-sm text-slate-900 truncate">
                    {c.name}
                    {!c.is_active && <span className="ml-1.5 text-xs text-slate-500">비활성</span>}
                  </div>
                  <div className="text-xs text-slate-600">
                    {c.block ? c.block
                      : c.billing ? `지금 청구처: ${c.billing.name}`
                      : c.biz_number ? `자기 사업자번호 ${c.biz_number}`
                      : '청구처 미지정'}
                  </div>
                </div>
                {c.block
                  ? <span className="text-xs text-slate-500 whitespace-nowrap">{added.some(a => a.id === c.id) ? '추가됨' : '추가 불가'}</span>
                  : <button disabled={!!busy} onClick={() => add(c)} className={btnCls('primary', 'sm', 'whitespace-nowrap')}>
                      {busy === c.id ? '추가 중…' : c.billing ? '이 법인으로 변경' : '추가'}
                    </button>}
              </li>
            ))}
          </ul>
        )}
      </div>
      {added.length > 0 && (
        <p className="mt-2 text-sm text-green-700">추가됨 {added.length}곳: {added.map(a => a.name).join(', ')}</p>
      )}
    </Modal>
  )
}
