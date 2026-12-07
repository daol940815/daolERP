'use client'
// 한 가지를 묻는 작은 창 (UI 디자인 트랙, 2026-12-07 사용자 지시) — 브라우저 기본 입력 창(window.prompt) 대신 쓴다.
// 글자 크기 · 색 테마를 따르고, 다른 등록 창과 같은 모양(Modal)이다. 새 코드에서 window.prompt 를 쓰지 말 것(check-ui 가 실패로 낸다).
//   const { ask, node } = useAskDialog()
//   const note = await ask({ title: '반려', desc: '홍길동 · 연차 12/10', label: '반려 사유', required: true }); if (note === null) return
//   … 화면 어딘가에 {node} 를 렌더한다. 취소 · 바깥 클릭 = null, 확인 = 입력한 글(앞뒤 공백 제거).
// 결제 · 매칭 해제처럼 정해진 사유 목록에서 고르는 창은 components/payments/ReasonDialog.tsx(useReasonDialog)를 쓴다.
import { useCallback, useEffect, useRef, useState } from 'react'
import { Modal } from './modal'
import { Button, Field, fieldBox } from './kit'

export interface AskOptions {
  title: string
  desc?: string                 // 줄바꿈(\n) 가능 — 대상(누구 · 무엇)과 결과 안내
  label: string                 // 입력 칸 라벨
  defaultValue?: string
  placeholder?: string
  required?: boolean            // true 면 빈 값으로 확인할 수 없다
  type?: 'text' | 'password' | 'number' | 'month'
  multiline?: boolean           // 사유처럼 길게 쓰는 글
  choices?: { value: string; label: string }[]   // 주면 입력 칸 대신 목록에서 하나를 고른다
  confirmLabel?: string
  danger?: boolean              // 삭제 · 취소 · 반려처럼 되돌리기 어려운 조작 — 확인 버튼을 빨강 테두리로
  validate?: (v: string) => string | null        // 틀리면 안내 문구, 맞으면 null
}

export function useAskDialog() {
  const [st, setSt] = useState<(AskOptions & { resolve: (v: string | null) => void }) | null>(null)
  const [value, setValue] = useState('')
  const [err, setErr] = useState('')
  const ref = useRef<HTMLInputElement & HTMLTextAreaElement>(null)
  const ask = useCallback((o: AskOptions) =>
    new Promise<string | null>(resolve => { setValue(o.defaultValue ?? ''); setErr(''); setSt({ ...o, resolve }) }), [])
  useEffect(() => { if (st) { const t = setTimeout(() => { ref.current?.focus(); ref.current?.select?.() }, 30); return () => clearTimeout(t) } }, [st])

  const close = (v: string | null) => { st?.resolve(v); setSt(null) }
  const submit = () => {
    if (!st) return
    const v = value.trim()
    if (st.required && !v) { setErr(st.choices ? '하나를 골라 주세요.' : `${st.label}을(를) 입력해 주세요.`); return }
    const bad = st.validate?.(v)
    if (bad) { setErr(bad); return }
    close(v)
  }

  const node = st ? (
    <Modal title={st.title} desc={st.desc ? <span className="whitespace-pre-line">{st.desc}</span> : undefined} onClose={() => close(null)}
      footer={<><Button onClick={() => close(null)}>취소</Button><Button variant={st.danger ? 'danger' : 'primary'} onClick={submit}>{st.confirmLabel ?? '확인'}</Button></>}>
      {st.choices ? (
        <div>
          <div className="mb-1 text-xs font-bold text-slate-700">{st.label}{st.required && <span className="text-red-600"> *</span>}</div>
          <div className="space-y-1 max-h-64 overflow-y-auto">
            {st.choices.map(c => (
              <label key={c.value} className={`flex items-center gap-2 px-2.5 py-2 rounded-lg border text-sm cursor-pointer ${value === c.value ? 'border-slate-900 ring-1 ring-slate-900' : 'border-slate-300 hover:border-slate-500'}`}>
                <input type="radio" name="ask-choice" checked={value === c.value} onChange={() => { setValue(c.value); setErr('') }} />
                <span>{c.label}</span>
              </label>
            ))}
          </div>
        </div>
      ) : (
        <Field label={st.label} required={st.required}>
          {st.multiline
            ? <textarea ref={ref} rows={3} value={value} placeholder={st.placeholder} onChange={e => { setValue(e.target.value); setErr('') }}
                onKeyDown={e => { if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) submit() }} className={fieldBox({ area: true })} />
            : <input ref={ref} type={st.type === 'number' ? 'text' : (st.type ?? 'text')} inputMode={st.type === 'number' ? 'numeric' : undefined}
                value={value} placeholder={st.placeholder} autoComplete={st.type === 'password' ? 'new-password' : 'off'}
                onChange={e => { setValue(e.target.value); setErr('') }} onKeyDown={e => { if (e.key === 'Enter') submit() }}
                className={fieldBox({ extra: st.type === 'number' ? 'text-right tabular-nums' : undefined })} />}
        </Field>
      )}
      {err && <div className="mt-2 px-2.5 py-1.5 rounded-lg bg-red-50 text-xs text-red-700">{err}</div>}
    </Modal>
  ) : null
  return { ask, node }
}
