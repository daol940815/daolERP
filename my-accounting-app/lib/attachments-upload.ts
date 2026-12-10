'use client'

// 공통 첨부 — 브라우저 → Storage 직접 업로드 (2026-12-10, 파일 1개 500MB 로 올리면서 분리)
//  /api/attachments 의 sign 이 준 서명 토큰(createSignedUploadUrl, 2시간 유효)으로 올린다. Vercel 서버는 파일을 만지지 않는다.
//  · 6MB 이하: 한 번에 올리기(PUT /object/upload/sign) — 진행률을 보려고 XMLHttpRequest 로 직접 보낸다.
//  · 6MB 초과: 이어 올리기(TUS, /upload/resumable/sign + x-signature) — 6MB 조각으로 보내고, 네트워크가 끊기면 끊긴 조각부터 다시 보낸다.
//    이어 올리기를 시작조차 못 하면(첫 조각 전 실패) 한 번에 올리기로 한 번 더 시도한다(5GB 까지 받는 방식).
//  페이지를 닫았다 열면 처음부터 다시 올린다 — sign 이 매번 새 경로를 주므로 이전 조각을 잇지 않는다.

import { Upload } from 'tus-js-client'
import { ATTACH_BUCKET, ATTACH_TUS_CHUNK } from '@/lib/attachments'

export interface UploadProgress { sent: number; total: number }
export interface UploadHandle { promise: Promise<void>; cancel: () => void }

const SUPABASE_URL = process.env.NEXT_PUBLIC_SUPABASE_URL ?? ''
const ANON_KEY = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY ?? ''

// Supabase 권고: 큰 파일은 Storage 전용 주소(<ref>.storage.supabase.co)로 보내면 더 빠르다. 사용자 지정 주소면 그대로.
function storageBase(): string {
  try {
    const u = new URL(SUPABASE_URL)
    const m = u.hostname.match(/^([a-z0-9]+)\.supabase\.co$/i)
    if (m) return `${u.protocol}//${m[1]}.storage.supabase.co`
    return u.origin
  } catch {
    return SUPABASE_URL.replace(/\/$/, '')
  }
}

const encPath = (p: string) => p.split('/').map(encodeURIComponent).join('/')

// 한 번에 올리기 — storage-js uploadToSignedUrl 과 같은 요청(FormData: cacheControl + 파일)을 XHR 로 보내 진행률을 받는다.
function putSigned(path: string, token: string, file: File, onProgress: (p: UploadProgress) => void): UploadHandle {
  const xhr = new XMLHttpRequest()
  const promise = new Promise<void>((resolve, reject) => {
    const url = `${SUPABASE_URL.replace(/\/$/, '')}/storage/v1/object/upload/sign/${ATTACH_BUCKET}/${encPath(path)}?token=${encodeURIComponent(token)}`
    xhr.open('PUT', url)
    xhr.setRequestHeader('apikey', ANON_KEY)
    xhr.setRequestHeader('Authorization', `Bearer ${ANON_KEY}`)
    xhr.setRequestHeader('x-upsert', 'false')
    xhr.upload.onprogress = e => { if (e.lengthComputable) onProgress({ sent: e.loaded, total: e.total }) }
    xhr.onload = () => {
      if (xhr.status >= 200 && xhr.status < 300) { onProgress({ sent: file.size, total: file.size }); resolve(); return }
      let m = `HTTP ${xhr.status}`
      try { const j = JSON.parse(xhr.responseText); m = j.message ?? j.error ?? m } catch { /* 본문이 JSON 이 아니면 상태 코드만 */ }
      reject(new Error(m))
    }
    xhr.onerror = () => reject(new Error('네트워크 오류'))
    xhr.onabort = () => reject(new Error('취소했습니다'))
    const fd = new FormData()
    fd.append('cacheControl', '3600')
    fd.append('', file)
    xhr.send(fd)
  })
  return { promise, cancel: () => xhr.abort() }
}

// 이어 올리기(TUS)
function tusSigned(path: string, token: string, file: File, onProgress: (p: UploadProgress) => void): UploadHandle & { started: () => boolean } {
  let sentAny = false
  let canceled = false
  let upload: Upload | null = null
  const promise = new Promise<void>((resolve, reject) => {
    upload = new Upload(file, {
      endpoint: `${storageBase()}/storage/v1/upload/resumable/sign`,
      retryDelays: [0, 1000, 3000, 5000, 10000, 20000],   // 끊기면 이 간격으로 다시 시도(조각 단위로 이어서)
      headers: { 'x-signature': token, apikey: ANON_KEY, 'x-upsert': 'false' },
      removeFingerprintOnSuccess: true,
      storeFingerprintForResuming: false,                  // 새로 고침 뒤 이전 경로로 이어 붙이지 않는다(경로가 매번 새로 발급됨)
      metadata: { bucketName: ATTACH_BUCKET, objectName: path, contentType: file.type || 'application/octet-stream', cacheControl: '3600' },
      chunkSize: ATTACH_TUS_CHUNK,                         // Supabase 는 6MB 조각만 받는다
      onProgress: (sent, total) => { if (sent > 0) sentAny = true; onProgress({ sent, total }) },
      onSuccess: () => { onProgress({ sent: file.size, total: file.size }); resolve() },
      onError: e => reject(canceled ? new Error('취소했습니다') : e),
    })
    upload.start()
  })
  return {
    promise,
    cancel: () => { canceled = true; void upload?.abort(true) },
    started: () => sentAny,
  }
}

// 올리기 — 취소하려면 handle.cancel(). 오류 메시지는 사람이 읽을 글로 바꿔 던진다.
export function uploadSigned(path: string, token: string, file: File, onProgress: (p: UploadProgress) => void): UploadHandle {
  if (file.size <= ATTACH_TUS_CHUNK) return putSigned(path, token, file, onProgress)
  let current: UploadHandle = { promise: Promise.resolve(), cancel: () => {} }
  let canceled = false
  const promise = (async () => {
    const t = tusSigned(path, token, file, onProgress)
    current = t
    try {
      await t.promise
    } catch (e) {
      if (canceled) throw new Error('취소했습니다')
      if (t.started()) throw e instanceof Error ? e : new Error(String(e))
      // 이어 올리기를 시작하지 못함 → 한 번에 올리기로 다시 시도
      const p = putSigned(path, token, file, onProgress)
      current = p
      await p.promise
    }
  })()
  return { promise, cancel: () => { canceled = true; current.cancel() } }
}
