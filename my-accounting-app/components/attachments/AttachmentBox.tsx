'use client'

// 공통 첨부 부품 (1200, 2026-11-11) — 업무 요청 등 어느 화면이든 이것 하나로 붙인다.
//  <AttachmentBox ownerType="work_request" ownerId={id} />          — 저장된 건 (권한은 API 가 판정해 can_add · can_delete 로 내려줌)
//  <AttachmentBox ownerType="work_request" draftKey={uuid} />       — 저장 전 작성 화면. 저장 API 에 draft_key 를 넘기면 연결된다.
//  파일 선택 · 끌어놓기 · 붙여넣기(Ctrl+V 화면 캡처) 모두 받는다. 사진은 올리기 전에 긴 변 1600px 로 줄인다.
//  파일은 브라우저 → Storage 로 직접 간다(서버 경유 없음). 6MB 넘는 파일은 이어 올리기(lib/attachments-upload.ts), 진행률 · 취소 표시.

import { useCallback, useEffect, useRef, useState } from 'react'
import { uploadSigned, type UploadHandle } from '@/lib/attachments-upload'
import { btnCls } from '@/components/ui/kit'
import { confirmDialog } from '@/components/ui/confirm-dialog'
import {
  ATTACH_ACCEPT, ATTACH_KINDS_TEXT, ATTACH_MAX_PER_OWNER, ATTACH_IMAGE_LONG_SIDE, attachMaxBytes,
  isAllowedFile, isImageName, extOf, fmtBytes, shrinkImage, type AttachmentItem,
} from '@/lib/attachments'

interface Props {
  ownerType: string
  ownerId?: string | null
  draftKey?: string | null
  title?: string
  pasteAnywhere?: boolean      // 화면 어디서든 Ctrl+V 로 붙인 사진 · 파일을 받는다 (글자 붙여넣기는 그대로)
  onCountChange?: (n: number) => void
  className?: string
}

export default function AttachmentBox({ ownerType, ownerId, draftKey, title = '첨부 파일', pasteAnywhere, onCountChange, className = '' }: Props) {
  const [items, setItems] = useState<AttachmentItem[]>([])
  const [canAdd, setCanAdd] = useState(false)
  const [hint, setHint] = useState<string | null>(null)
  const [loaded, setLoaded] = useState(false)
  const [uploading, setUploading] = useState<string[]>([])
  const [msg, setMsg] = useState<string | null>(null)
  const [drag, setDrag] = useState(false)
  const [progress, setProgress] = useState<{ sent: number; total: number } | null>(null)
  const inputRef = useRef<HTMLInputElement>(null)
  const handleRef = useRef<UploadHandle | null>(null)
  const cancelAllRef = useRef(false)
  const maxBytes = attachMaxBytes(ownerType)
  const target = ownerId ? `owner_id=${ownerId}` : draftKey ? `draft_key=${draftKey}` : ''

  const load = useCallback(async () => {
    if (!target) return
    const res = await fetch(`/api/attachments?owner_type=${ownerType}&${target}`, { cache: 'no-store' })
    const j = await res.json().catch(() => ({}))
    setLoaded(true)
    if (!res.ok) { setMsg(j.error ?? '첨부 목록을 불러오지 못했습니다.'); return }
    setItems(j.items ?? []); setCanAdd(!!j.can_add); setHint(j.hint ?? null)
  }, [ownerType, target])
  useEffect(() => { load() }, [load])
  useEffect(() => { onCountChange?.(items.length) }, [items.length, onCountChange])

  const ownerBody = ownerId ? { owner_type: ownerType, owner_id: ownerId } : { owner_type: ownerType, draft_key: draftKey }

  const uploadOne = async (raw: File): Promise<string | null> => {
    const name = raw.name || `붙여넣은_사진_${Date.now()}.png`
    const src = raw.name ? raw : new File([raw], name, { type: raw.type })
    if (!isAllowedFile(name)) return `${name}: 올릴 수 없는 형식입니다. ${ATTACH_KINDS_TEXT} 만 받습니다.`
    const { file, width, height } = isImageName(name) ? await shrinkImage(src) : { file: src, width: null, height: null }
    if (file.size > maxBytes) return `${name}: ${fmtBytes(maxBytes)}를 넘습니다(${fmtBytes(file.size)}). 큰 파일은 회사 서버에 두고 링크로 남겨주세요.`
    const post = (b: Record<string, unknown>) => fetch('/api/attachments', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ...ownerBody, ...b }) })
      .then(async r => ({ ok: r.ok, j: await r.json().catch(() => ({})) }))
    const s = await post({ action: 'sign', file_name: file.name, size: file.size })
    if (!s.ok) return `${name}: ${s.j.error ?? '업로드 준비 실패'}`
    setProgress({ sent: 0, total: file.size })
    const h = uploadSigned(s.j.path, s.j.token, file, p => setProgress(p))
    handleRef.current = h
    try {
      await h.promise
    } catch (e) {
      const m = e instanceof Error ? e.message : String(e)
      if (m === '취소했습니다') return `${name}: 올리기를 취소했습니다.`
      if (/exceeded the maximum allowed size|Payload too large|413/i.test(m)) return `${name}: 저장소의 파일 크기 한도에 걸렸습니다. 관리자에게 Supabase 업로드 한도 설정을 확인해 달라고 해주세요.`
      return `${name}: 업로드 실패 — 네트워크를 확인하고 다시 올려주세요. (${m.slice(0, 160)})`
    } finally {
      handleRef.current = null
      setProgress(null)
    }
    const c = await post({ action: 'confirm', path: s.j.path, file_name: file.name, mime: file.type, width, height })
    if (!c.ok) return `${name}: ${c.j.error ?? '기록 실패'}`
    return null
  }

  const addFiles = async (files: File[]) => {
    if (!files.length) return
    setMsg(null)
    const room = ATTACH_MAX_PER_OWNER - items.length
    if (room <= 0) { setMsg(`한 건에 ${ATTACH_MAX_PER_OWNER}개까지 붙일 수 있습니다.`); return }
    const list = files.slice(0, room)
    const errors: string[] = files.length > room ? [`${files.length - room}개는 개수 상한(${ATTACH_MAX_PER_OWNER}개)을 넘어 빠졌습니다.`] : []
    setUploading(list.map(f => f.name || '붙여넣은 사진'))
    cancelAllRef.current = false
    for (const f of list) {   // 순서대로 — 동시에 올리면 개수 상한 판정이 어긋난다
      if (cancelAllRef.current) { errors.push(`${f.name || '붙여넣은 사진'}: 취소해서 올리지 않았습니다.`); continue }
      const e = await uploadOne(f)
      if (e) errors.push(e)
      setUploading(u => u.slice(1))
    }
    setUploading([])
    if (errors.length) setMsg(errors.join('\n'))
    await load()
  }

  // 화면 어디서든 붙여넣기 — 파일이 들어 있을 때만 가로챈다
  useEffect(() => {
    if (!pasteAnywhere || !canAdd) return
    const onPaste = (e: ClipboardEvent) => {
      const files = Array.from(e.clipboardData?.files ?? [])
      if (!files.length) return
      e.preventDefault()
      addFiles(files)
    }
    window.addEventListener('paste', onPaste)
    return () => window.removeEventListener('paste', onPaste)
  })   // addFiles 가 최신 items 를 보도록 매 렌더 다시 건다

  // 올리는 중에 창을 닫거나 다른 화면으로 가려 하면 브라우저가 한 번 묻는다
  const busyNow = uploading.length > 0
  useEffect(() => {
    if (!busyNow) return
    const onBefore = (e: BeforeUnloadEvent) => { e.preventDefault(); e.returnValue = '' }
    window.addEventListener('beforeunload', onBefore)
    return () => window.removeEventListener('beforeunload', onBefore)
  }, [busyNow])
  const cancelUpload = () => { cancelAllRef.current = true; handleRef.current?.cancel() }

  const download = async (a: AttachmentItem, inline = false) => {
    const res = await fetch(`/api/attachments?download=${a.id}${inline ? '&inline=1' : ''}`, { cache: 'no-store' })
    const j = await res.json().catch(() => ({}))
    if (!res.ok || !j.url) { setMsg(j.error ?? '내려받기 실패'); return }
    if (inline) window.open(j.url, '_blank', 'noopener'); else window.location.href = j.url
  }
  const remove = async (a: AttachmentItem) => {
    if (!(await confirmDialog(`"${a.file_name}" 파일을 지울까요? 지운 파일은 되살릴 수 없습니다.`))) return
    const res = await fetch(`/api/attachments?id=${a.id}`, { method: 'DELETE' })
    const j = await res.json().catch(() => ({}))
    if (!res.ok) { setMsg(j.error ?? '삭제 실패'); return }
    await load()
  }

  if (!target) return null
  if (loaded && hint) return <div className={`text-xs text-amber-700 bg-amber-50 border border-amber-200 rounded-lg px-3 py-2 ${className}`}>{hint}</div>
  if (loaded && !items.length && !canAdd) return null   // 볼 것도 붙일 수도 없으면 자리를 차지하지 않는다

  const images = items.filter(a => isImageName(a.file_name) && a.preview_url)
  const files = items.filter(a => !images.includes(a))
  const busy = uploading.length > 0

  return (
    <div className={className}
      onDragOver={e => { if (canAdd) { e.preventDefault(); setDrag(true) } }}
      onDragLeave={() => setDrag(false)}
      onDrop={e => { if (!canAdd) return; e.preventDefault(); setDrag(false); addFiles(Array.from(e.dataTransfer.files)) }}>
      <div className="flex items-baseline gap-2 flex-wrap">
        <span className="text-xs font-medium text-slate-700">{title}{items.length ? ` ${items.length}개` : ''}</span>
        {canAdd && <span className="text-xs text-slate-500">사진은 긴 변 {ATTACH_IMAGE_LONG_SIDE}px 로 자동 축소 · 그 밖의 파일은 1개 {fmtBytes(maxBytes)}까지 · 최대 {ATTACH_MAX_PER_OWNER}개</span>}
      </div>

      {images.length > 0 && (
        <div className="grid grid-cols-3 sm:grid-cols-4 gap-2 mt-2">
          {images.map(a => (
            <div key={a.id} className="relative group border border-slate-300 rounded-lg overflow-hidden bg-slate-50">
              <button type="button" onClick={() => download(a, true)} className="block w-full aspect-square" title={`${a.file_name} · ${fmtBytes(a.size_bytes)}${a.uploader ? ` · ${a.uploader.name}` : ''}`}>
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img src={a.preview_url!} alt={a.file_name} className="w-full h-full object-cover" loading="lazy" />
              </button>
              <div className="absolute inset-x-0 bottom-0 bg-white/90 px-1.5 py-0.5 flex items-center gap-1 text-xs text-slate-700">
                <span className="truncate flex-1">{a.uploader?.name ?? ''} · {fmtBytes(a.size_bytes)}</span>
                <button type="button" onClick={() => download(a)} className="hover:text-slate-900 underline">받기</button>
                {a.can_delete && <button type="button" onClick={() => remove(a)} className="text-red-600 hover:underline">삭제</button>}
              </div>
            </div>
          ))}
        </div>
      )}

      {files.length > 0 && (
        <ul className="mt-2 divide-y divide-slate-200 border border-slate-300 rounded-lg">
          {files.map(a => (
            <li key={a.id} className="flex items-center gap-2 px-3 py-1.5 text-sm">
              <span className="text-xs font-semibold uppercase px-1.5 py-0.5 rounded bg-slate-100 text-slate-700 shrink-0">{extOf(a.file_name) || '파일'}</span>
              <button type="button" onClick={() => download(a)} className="truncate text-left text-slate-900 hover:underline flex-1" title="내려받기">{a.file_name}</button>
              <span className="text-xs text-slate-500 whitespace-nowrap">{fmtBytes(a.size_bytes)}{a.uploader ? ` · ${a.uploader.name}` : ''}</span>
              {a.can_delete && <button type="button" onClick={() => remove(a)} className="text-xs text-red-600 hover:underline">삭제</button>}
            </li>
          ))}
        </ul>
      )}

      {canAdd && (
        <div className={`mt-2 border border-dashed rounded-lg px-3 py-3 text-center text-xs ${drag ? 'border-slate-900 bg-slate-50' : 'border-slate-400'}`}>
          <input ref={inputRef} type="file" multiple accept={ATTACH_ACCEPT} className="hidden"
            onChange={e => { const f = Array.from(e.target.files ?? []); e.target.value = ''; addFiles(f) }} />
          {busy ? (
            <div className="text-slate-700">
              <div className="flex items-center gap-2 justify-center flex-wrap">
                <span className="truncate max-w-full">올리는 중… {uploading[0]}{uploading.length > 1 ? ` 외 ${uploading.length - 1}개` : ''}</span>
                {progress && progress.total > 0 && (
                  <span className="tabular-nums text-slate-900">{Math.floor((progress.sent / progress.total) * 100)}% ({fmtBytes(progress.sent)} / {fmtBytes(progress.total)})</span>
                )}
                <button type="button" onClick={cancelUpload} className={btnCls('secondary', 'sm')}>취소</button>
              </div>
              {progress && progress.total > 0 && (
                <div className="h-1.5 bg-slate-200 rounded-full mt-2 overflow-hidden">
                  <div className="h-full bg-slate-700 transition-all" style={{ width: `${Math.max(1, (progress.sent / progress.total) * 100)}%` }} />
                </div>
              )}
              {progress && progress.total > 50 * 1024 * 1024 && <p className="mt-1 text-slate-500">큰 파일은 몇 분 걸립니다. 다 올라갈 때까지 이 화면을 닫지 마세요.</p>}
            </div>
          ) : (
            <span className="text-slate-600">
              <button type="button" onClick={() => inputRef.current?.click()} className={btnCls('secondary', 'sm', 'mr-2')}>파일 선택</button>
              여기로 끌어놓거나{pasteAnywhere ? ' 화면 캡처를 Ctrl+V 로 붙여넣으세요' : ' 파일을 선택하세요'}
            </span>
          )}
        </div>
      )}
      {msg && <p className="mt-2 text-xs text-red-600 whitespace-pre-line">{msg}</p>}
    </div>
  )
}
