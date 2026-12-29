'use client'

// 원가표 업로드 확인 창 — 검사 결과(반영 없음)를 보여 주고 확인 후 실제 업로드.
// 목록에 없는 매입처는 곳마다 고른다: 상품 매입처 · 별도 구매처(등록) / 기존 매입처 쓰기 / 나중에 등록
// (2026-12-29 사용자 결정, 시안 docs/mockups/원가표업로드_새매입처등록_시안.html — 서버 규칙 lib/product-import-vendors.ts)
import { useMemo, useState } from 'react'
import { PurchaseVendorCell } from '../purchase-vendor-cell'
import { Modal } from '@/components/ui/modal'
import { Button, fieldBox } from '@/components/ui/kit'
import { findVendorPick, type PurchaseVendorPick } from '@/lib/purchase-vendor-pick'
import type { ImportNewVendor, ImportVendorChoice, ImportVendorChoiceKind } from '@/lib/product-import-choice'

export interface UploadCheck {
  parsed?: number; skipped?: number; created?: number; updated?: number; unchanged?: number
  status_marked?: number; vendor_updated?: number; blank_vendor?: number
  new_vendors?: ImportNewVendor[]; can_register?: boolean; vendor_picks?: PurchaseVendorPick[]
}
export type VendorChoices = Record<string, ImportVendorChoice>

const OPTIONS: [ImportVendorChoiceKind, string][] = [
  ['partner', '상품 매입처'], ['retail', '별도 구매처'], ['use', '기존 매입처 쓰기'], ['later', '나중에 등록'],
]
const isRegister = (k?: ImportVendorChoiceKind) => k === 'partner' || k === 'retail'

export default function UploadConfirmDialog({ fileName, stats, choices, setChoices, errors, busy, onClose, onUpload }: {
  fileName: string
  stats: UploadCheck
  choices: VendorChoices
  setChoices: (c: VendorChoices) => void
  errors: Record<string, string>          // 서버가 처리하지 못한 매입처
  busy: boolean
  onClose: () => void
  onUpload: () => void
}) {
  const [tried, setTried] = useState(false)
  const list = stats.new_vendors ?? []
  const picks = useMemo(() => stats.vendor_picks ?? [], [stats.vendor_picks])
  const pickOnly = useMemo(() => ({ picks, canRegister: false, add: () => {} }), [picks])
  const canRegister = stats.can_register === true

  const target = (c?: ImportVendorChoice) => (c?.k === 'use' ? findVendorPick(picks, c.t) : null)
  const ready = (v: ImportNewVendor) => {
    const c = choices[v.name]
    if (!c) return false
    if (c.k === 'use') return !!target(c)
    return !isRegister(c.k) || (canRegister && !v.blocked)
  }
  const left = list.filter(v => !ready(v)).length
  const set = (name: string, c: ImportVendorChoice) => setChoices({ ...choices, [name]: c })
  // 이미 고른 곳은 그대로. 등록 쪽은 비슷한 이름이 있거나 등록할 수 없는 곳을 빼고 고른다
  const fillAll = (k: 'partner' | 'later') => {
    const next = { ...choices }
    for (const v of list) {
      if (next[v.name] || (k === 'partner' && (v.blocked || v.similar.length || v.others.length))) continue
      next[v.name] = { k }
    }
    setChoices(next)
  }
  const effect = (v: ImportNewVendor) => {
    const c = choices[v.name]
    if (!c) return ''
    if (c.k === 'later') return `품목 ${v.count}개만 저장합니다. 매입처를 등록하기 전에는 이 품목이 든 주문을 저장할 수 없습니다.`
    if (c.k === 'use') {
      const t = target(c)
      return t ? `품목 ${v.count}개의 매입처를 '${t.name}'(으)로 저장합니다. 엑셀의 담당자 · 연락처 · 이메일은 넣지 않습니다.` : '쓸 매입처를 골라 주세요.'
    }
    return `매입처로 등록하고 품목 ${v.count}개에 연결합니다.${v.contact ? ' 담당자 · 연락처 · 이메일도 저장합니다.' : ''}`
  }

  return (
    <Modal size={list.length ? 'xl' : 'md'} title="업로드 하시겠습니까?" desc={<span className="break-all">{fileName}</span>}
      onClose={busy ? undefined : onClose}
      footer={<>
        {tried && left > 0 && <span role="alert" className="mr-auto self-center text-sm text-red-700">아직 고르지 않은 매입처가 {left}곳 있습니다.</span>}
        <Button type="button" onClick={onClose} disabled={busy}>취소</Button>
        <Button type="button" variant="primary" disabled={busy}
          onClick={() => { if (left) setTried(true); else onUpload() }}>{busy ? '업로드 중...' : '업로드'}</Button>
      </>}>
      <div className="p-3 bg-slate-50 rounded-lg text-sm text-slate-800 space-y-1">
        <div>인식 <b className="tabular-nums">{stats.parsed ?? 0}</b>건
          {stats.skipped ? <span className="text-slate-500"> (건너뜀 {stats.skipped}건)</span> : null}
        </div>
        <div>
          신규 <b className="tabular-nums">{stats.created ?? 0}</b>건 ·
          갱신 <b className="tabular-nums">{stats.updated ?? 0}</b>건 ·
          변경 없음 <b className="tabular-nums">{stats.unchanged ?? 0}</b>건
        </div>
        {(stats.status_marked ?? 0) > 0 && <div>상태 표기(품절·단종 등) {stats.status_marked}건</div>}
        {(stats.vendor_updated ?? 0) > 0 && <div>매입처 연락 정보 갱신 예정 {stats.vendor_updated}곳</div>}
        {(stats.blank_vendor ?? 0) > 0 && <div>매입처가 빈 품목 {stats.blank_vendor}건 (빈칸 그대로 저장)</div>}
      </div>
      {(stats.created ?? 0) > (stats.updated ?? 0) + (stats.unchanged ?? 0) && (
        <div className="mt-2 text-xs text-amber-700">
          신규가 기존 갱신보다 많습니다 — 다른 양식이나 옛 파일일 수 있으니 파일을 한 번 더 확인하세요.
        </div>
      )}
      {list.length > 0 && (
        <section className="mt-4">
          <div className="flex items-end justify-between gap-2 flex-wrap">
            <div>
              <div className="text-sm font-bold text-slate-900">목록에 없는 매입처 {list.length}곳</div>
              <div className="text-sm text-slate-700">
                {canRegister ? '곳마다 어떻게 할지 골라 주세요.' : '아르바이트 계정은 등록할 수 없습니다. 목록에서 고르거나 나중에 등록으로 두세요.'}
              </div>
            </div>
            <div className="flex gap-1.5">
              {canRegister && <Button type="button" size="sm" disabled={busy} onClick={() => fillAll('partner')}>모두 상품 매입처</Button>}
              <Button type="button" size="sm" disabled={busy} onClick={() => fillAll('later')}>나머지 나중에 등록</Button>
            </div>
          </div>
          <ul className="mt-2 space-y-2">
            {list.map(v => {
              const c = choices[v.name]
              const err = errors[v.name]
              return (
                <li key={v.name} className={`rounded-lg border px-3 py-2.5 ${err || (tried && !ready(v)) ? 'border-red-500 bg-red-50' : 'border-slate-300'}`}>
                  <div className="flex items-baseline justify-between gap-x-3 flex-wrap">
                    <span className="text-sm font-bold text-slate-900 break-all">{v.name}<span className="ml-1.5 text-xs font-normal text-slate-600">품목 {v.count}개</span></span>
                    <span className="text-xs text-slate-600 break-all">{v.contact ?? '연락 정보 없음'}</span>
                  </div>
                  {v.similar.length > 0 && c?.k !== 'use' && (
                    <div className="mt-1.5 flex items-center gap-1.5 flex-wrap rounded border border-amber-300 bg-amber-50 px-2.5 py-1.5 text-sm text-amber-900">
                      <span>목록에 비슷한 이름이 있습니다. 같은 곳이면 눌러 쓰세요:</span>
                      {v.similar.map(s => <Button key={s} type="button" size="sm" disabled={busy} onClick={() => set(v.name, { k: 'use', t: s })}>{s}</Button>)}
                    </div>
                  )}
                  {v.others.length > 0 && <div className="mt-1.5 text-xs text-amber-800">이름이 겹치는 거래처: {v.others.join(', ')}</div>}
                  {(v.blocked || v.note) && <div className={`mt-1.5 text-xs ${v.blocked ? 'text-red-700' : 'text-slate-700'}`}>{v.blocked ?? v.note}</div>}
                  <div className="mt-2 flex gap-1.5 flex-wrap" role="group" aria-label={`${v.name} 처리 방법`}>
                    {OPTIONS.filter(([k]) => !isRegister(k) || (canRegister && !v.blocked)).map(([k, label]) => (
                      <Button key={k} type="button" size="sm" variant={c?.k === k ? 'primary' : 'secondary'} aria-pressed={c?.k === k} disabled={busy}
                        onClick={() => { if (c?.k !== k) set(v.name, { k }) }}>{label}</Button>
                    ))}
                  </div>
                  {c?.k === 'use' && (
                    <div className="mt-2 max-w-xs">
                      <PurchaseVendorCell value={c.t ?? ''} onChange={t => set(v.name, { k: 'use', t })} vendors={pickOnly} pickOnly disabled={busy}
                        placeholder="매입처 이름으로 찾기" inputCls={bad => `${fieldBox()} ${bad ? 'text-red-700' : ''}`} />
                    </div>
                  )}
                  {c && <div className="mt-1.5 text-xs text-slate-700">{effect(v)}</div>}
                  {err && <div role="alert" className="mt-1.5 text-xs text-red-700">{err}</div>}
                </li>
              )
            })}
          </ul>
        </section>
      )}
    </Modal>
  )
}
