'use client'
// 예 / 아니오를 묻는 확인 창 (UI 디자인 트랙, 2026-12-07 사용자 지시) — 브라우저 기본 확인 창(window.confirm) 대신 쓴다.
//   if (!(await confirmDialog('이 휴가 신청을 취소할까요?'))) return
// 화면마다 따로 그릴 필요 없이 루트 레이아웃의 <ConfirmHost /> 하나가 창을 그린다(글자 크기 · 색 테마 적용).
// 새 코드에서 window.confirm · window.alert 를 쓰지 말 것(check-ui 가 실패로 낸다). 알림은 alertDialog. 글을 입력받는 창은 ask-dialog.tsx(useAskDialog).
// 주의: await 뒤에는 e.preventDefault() 가 늦는다 — 이벤트를 막아야 하면 confirmDialog 를 부르기 전에 막을 것.
import { useEffect, useRef, useState } from 'react'
import { Modal } from './modal'
import { Button } from './kit'

export interface ConfirmOptions { title?: string; confirmLabel?: string; cancelLabel?: string; danger?: boolean }
interface Pending { message: string; opts: ConfirmOptions; resolve: (ok: boolean) => void; alert?: boolean }

let show: ((p: Pending) => void) | null = null

/** 확인 = true, 취소 · 바깥 클릭 · Esc = false */
export function confirmDialog(message: string, opts: ConfirmOptions = {}): Promise<boolean> {
  // 창을 그릴 곳이 아직 없으면(루트 레이아웃 밖 등) 브라우저 기본 창으로 — 조작이 막히지 않게
  if (!show) return Promise.resolve(typeof window !== 'undefined' ? window['confirm'](message) : false)
  return new Promise<boolean>(resolve => show!({ message, opts, resolve }))
}

/** 안내만 하고 닫는 알림 창 (2026-12-07) — 브라우저 기본 알림 창(window.alert) 대신. 확인 버튼 하나.
 *  async 함수 안에서는 `await alertDialog('…')` 로 닫힐 때까지 기다리고, 아니면 그냥 불러도 된다(뒤 코드는 바로 이어진다). */
export function alertDialog(message: string, opts: Pick<ConfirmOptions, 'title' | 'confirmLabel'> = {}): Promise<void> {
  if (!show) { if (typeof window !== 'undefined') window['alert'](message); return Promise.resolve() }
  return new Promise<void>(resolve => show!({ message, opts, alert: true, resolve: () => resolve() }))
}

// 되돌리기 어려운 조작으로 보이는 문구 — 확인 버튼을 빨강 테두리로
const DANGER = /삭제|되돌릴 수 없|취소할까요|취소합니다|해제|병합|초기화|퇴사|덮어/

export function ConfirmHost() {
  const [queue, setQueue] = useState<Pending[]>([])
  const okRef = useRef<HTMLButtonElement>(null)
  useEffect(() => { show = p => setQueue(q => [...q, p]); return () => { show = null } }, [])
  const cur = queue[0]
  useEffect(() => {
    if (!cur) return
    const t = setTimeout(() => okRef.current?.focus(), 30)
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') { e.preventDefault(); done(false) } }
    window.addEventListener('keydown', onKey)
    return () => { clearTimeout(t); window.removeEventListener('keydown', onKey) }
  }, [cur]) // eslint-disable-line react-hooks/exhaustive-deps
  const done = (ok: boolean) => { cur?.resolve(ok); setQueue(q => q.slice(1)) }
  if (!cur) return null
  const danger = !cur.alert && (cur.opts.danger ?? DANGER.test(cur.message))
  return (
    <div className="relative z-[80]">
      <Modal title={cur.opts.title ?? (cur.alert ? '알림' : '확인')} onClose={() => done(false)} size="md"
        footer={<>
          {!cur.alert && <Button onClick={() => done(false)}>{cur.opts.cancelLabel ?? '취소'}</Button>}
          <button ref={okRef} type="button" onClick={() => done(true)}
            className={`inline-flex items-center justify-center h-9 px-3.5 text-sm rounded-lg font-semibold whitespace-nowrap focus:outline-none focus:ring-2 focus:ring-offset-1 focus:ring-slate-900 ${
              danger ? 'bg-white text-red-700 border border-red-400 hover:bg-red-50' : 'bg-slate-900 text-white hover:bg-slate-700'}`}>
            {cur.opts.confirmLabel ?? '확인'}
          </button>
        </>}>
        <div className="text-sm text-slate-900 whitespace-pre-line break-words">{cur.message}</div>
      </Modal>
    </div>
  )
}
