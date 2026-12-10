'use client'

// 결제 진행 요청 상자 (713, 2026-12-10) — 상담일지(보내는분 그룹마다) · 주문서가 같은 상자를 쓴다.
//  여기서는 "누구에게 · 어떤 방식 · 과세 구분 · 얼마"만 정한다. 카드 · 계산서 이메일은 그 화면의 결제 정보 칸을 쓴다.
//  실제 요청(업무 요청 › 결제 진행)은 주문서를 저장하는 순간 그 주문을 가리켜 만들어진다 — lib/consult-groups-server.ts sendOrderPayRequest
import { NumInput } from '@/app/(orders)/orders/form-shared'
import { fieldBox, labelCls } from '@/components/ui/kit'
import { emptyPayPreset, payPresetProblem, type PayRequestPreset } from '@/lib/consult-groups'
import { PAY_REQ_METHODS, PAY_REQ_METHOD_LABEL, PAY_REQ_VAT_LABEL, payReqNeedsVat, type PayReqMethod, type PayReqVat } from '@/lib/work-requests'

export interface PayStaff { id: string; name: string; team?: string | null; position?: string | null }
const won = (n: number) => n.toLocaleString('ko-KR')

export default function PayRequestBox({ value, onChange, staff, disabled, hasCard, total, title = '결제 진행 요청', hint, offHint, badge }: {
  value: PayRequestPreset | null
  onChange: (v: PayRequestPreset | null) => void
  staff: PayStaff[]
  disabled?: boolean
  hasCard: boolean                 // 이 상자가 쓸 결제 카드가 골라져 있는지(카드 수기 검사)
  total?: number | null            // 합계 — 전액 안내 · 일부 금액 상한
  title?: string
  hint?: string                    // 제목 옆 설명
  offHint?: string                 // 꺼져 있을 때 안내
  badge?: React.ReactNode
}) {
  const on = !!value
  const v = value ?? emptyPayPreset()
  const set = (patch: Partial<PayRequestPreset>) => onChange({ ...v, ...patch })
  const problem = on ? payPresetProblem(v, { hasCard, total }) : null
  const radio = 'inline-flex items-center gap-1.5 text-sm text-slate-900 whitespace-nowrap'
  return (
    <div>
      <div className="flex items-center gap-3 flex-wrap">
        <label className="inline-flex items-center gap-2 text-sm font-bold text-slate-900">
          <input type="checkbox" checked={on} disabled={disabled} onChange={e => onChange(e.target.checked ? emptyPayPreset() : null)} />
          {title}
        </label>
        {hint && <span className="text-xs text-slate-600">{hint}</span>}
        {badge}
      </div>
      {!on && offHint && <div className="mt-1 text-xs text-slate-600">{offHint}</div>}
      {on && (
        <div className="mt-2 grid gap-3 sm:grid-cols-[minmax(0,14rem)_minmax(0,1fr)]">
          <div>
            <span className={labelCls}>결제 진행 담당 <span className="text-red-500">*</span></span>
            <select value={v.assignee_ids[0] ?? ''} disabled={disabled} className={fieldBox({ kind: 'pick' })}
              onChange={e => set({ assignee_ids: e.target.value ? [e.target.value] : [] })}>
              <option value="">— 고르세요 —</option>
              {staff.map(s => <option key={s.id} value={s.id}>{s.name}{s.position ? ` ${s.position}` : ''}{s.team ? ` · ${s.team}` : ''}</option>)}
            </select>
          </div>
          <div>
            <span className={labelCls}>결제 방식 <span className="text-red-500">*</span></span>
            <div className="flex items-center gap-x-4 gap-y-1 flex-wrap min-h-[2.25rem]">
              {PAY_REQ_METHODS.map(m => (
                <label key={m} className={radio}>
                  <input type="radio" checked={v.method === m} disabled={disabled}
                    onChange={() => set({ method: m as PayReqMethod, ...(payReqNeedsVat(m) ? {} : { vat_kind: null }) })} />
                  {PAY_REQ_METHOD_LABEL[m]}
                </label>
              ))}
            </div>
          </div>
          {payReqNeedsVat(v.method) && (
            <div>
              <span className={labelCls}>과세 구분 <span className="text-red-500">*</span></span>
              <div className="flex items-center gap-4 min-h-[2.25rem]">
                {(['taxable', 'exempt'] as PayReqVat[]).map(k => (
                  <label key={k} className={radio}>
                    <input type="radio" checked={v.vat_kind === k} disabled={disabled} onChange={() => set({ vat_kind: k })} />
                    {PAY_REQ_VAT_LABEL[k]}
                  </label>
                ))}
              </div>
            </div>
          )}
          <div className={payReqNeedsVat(v.method) ? '' : 'sm:col-span-2'}>
            <span className={labelCls}>요청 금액</span>
            <div className="flex items-center gap-x-4 gap-y-1 flex-wrap min-h-[2.25rem]">
              <label className={radio}>
                <input type="radio" checked={v.amount_mode === 'full'} disabled={disabled} onChange={() => set({ amount_mode: 'full', amount: 0 })} />
                전액<span className="text-xs text-slate-600">— 주문 저장 시점의 미결제 금액{total != null ? ` (지금 합계 ${won(total)}원)` : ''}</span>
              </label>
              <label className={radio}>
                <input type="radio" checked={v.amount_mode === 'part'} disabled={disabled} onChange={() => set({ amount_mode: 'part' })} />
                일부
              </label>
              {v.amount_mode === 'part' && (
                <span className="inline-flex items-center gap-1">
                  <NumInput value={v.amount ? won(v.amount) : ''} disabled={disabled} className={fieldBox({ noWidth: true, extra: 'w-32 text-right tabular-nums' })}
                    onChange={e => set({ amount: Number(String(e.target.value).replace(/[^\d]/g, '')) || 0 })} />
                  <span className="text-sm text-slate-700">원</span>
                </span>
              )}
            </div>
          </div>
          <div className="sm:col-span-2">
            <span className={labelCls}>요청 메모 <span className="font-normal text-slate-600">(선택 — 카드번호는 적지 않습니다)</span></span>
            <input value={v.memo ?? ''} disabled={disabled} className={fieldBox()} placeholder="예: 오후 3시 이후 결제 요청"
              onChange={e => set({ memo: e.target.value || null })} />
          </div>
          {problem && !disabled && <div className="sm:col-span-2 text-xs font-medium text-red-600">{problem}</div>}
        </div>
      )}
    </div>
  )
}
