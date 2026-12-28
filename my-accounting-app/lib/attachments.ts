// 공통 첨부 파일 (1200, 2026-11-11) — 화면 · 서버가 함께 쓰는 규칙. 서버 전용 판정은 lib/attachments-server.ts.
//  업로드: 브라우저 → /api/attachments (sign: 올려도 되는지 확인 + 서명 URL) → Storage 직접 업로드 → /api/attachments (confirm: 기록)
//  내려받기: /api/attachments?download=<id> 가 5분짜리 서명 URL 을 주고 브라우저가 Storage 에서 직접 받는다.
//  Vercel 서버는 파일을 만지지 않는다(본문 4.5MB 한도 무관, 서버 부담 없음).

export const ATTACH_BUCKET = 'attachments'
// 파일 1개 상한 — 2026-12-10 10MB → 500MB (일러스트 · 포토샵 시안 파일, Supabase Pro). 버킷 file_size_limit(1201)과 같다.
//  Supabase 대시보드 Storage › Settings 의 전체 업로드 한도(Global file size limit)도 이 값 이상이어야 한다 — 버킷 한도는 전체 한도를 넘지 못한다.
export const ATTACH_MAX_BYTES = 500 * 1024 * 1024
// 쓰는 곳별로 더 낮은 상한 — 메일로 그대로 보내는 첨부는 메일 한도(합계 10MB)에 묶인다.
export const ATTACH_MAX_BYTES_BY_OWNER: Record<string, number> = {
  trade_statement: 10 * 1024 * 1024,
}
export const attachMaxBytes = (ownerType: string) => ATTACH_MAX_BYTES_BY_OWNER[ownerType] ?? ATTACH_MAX_BYTES
export const ATTACH_MAX_PER_OWNER = 10                  // 한 건(업무 요청 1건 등)에 붙일 수 있는 파일 수
export const ATTACH_IMAGE_LONG_SIDE = 1600              // 사진 자동 축소 — 긴 변 px
export const ATTACH_IMAGE_QUALITY = 0.85
export const ATTACH_TUS_CHUNK = 6 * 1024 * 1024         // 큰 파일 이어 올리기(TUS) 조각 크기 — Supabase 는 6MB 고정
export const STORAGE_PLAN_BYTES = 100 * 1024 * 1024 * 1024   // Supabase Pro 플랜 기본 포함 파일 저장 100GB (넘으면 추가 요금 — 마스터 화면 표시용)

// 쓰는 곳 — 새 화면이 첨부를 쓰려면 여기와 lib/attachments-server.ts 의 ATTACHMENT_OWNERS 에 함께 등록한다.
export const ATTACH_OWNER_LABEL: Record<string, string> = {
  work_request: '업무 요청',
  project: '프로젝트',
  trade_statement: '거래명세서',
  parttime_applicant: '아르바이트 지원자',
  parttime_term: '아르바이트 서류',
}
export type AttachOwnerType = keyof typeof ATTACH_OWNER_LABEL

// 받는 형식 — 확장자로 판정(한글 hwp 등은 브라우저가 형식을 비워 보내는 경우가 많다)
export const ATTACH_EXTS = [
  'jpg', 'jpeg', 'png', 'gif', 'webp', 'heic', 'heif', 'bmp',
  'pdf', 'xls', 'xlsx', 'csv', 'doc', 'docx', 'ppt', 'pptx', 'hwp', 'hwpx', 'txt', 'zip',
  // 디자인 시안 (2026-12-10) — 일러스트 · 포토샵 · 인디자인 · EPS · SVG · TIFF, 묶음 7z. 미리보기 없이 파일로만 받는다.
  'ai', 'psd', 'psb', 'eps', 'svg', 'tif', 'tiff', 'indd', '7z',
]
export const ATTACH_KINDS_TEXT = '사진 · PDF · 엑셀 · 워드 · 한글 · 파워포인트 · 일러스트(ai) · 포토샵(psd) · EPS · SVG · TIFF · 인디자인 · zip · 7z · txt'
export const ATTACH_ACCEPT = ATTACH_EXTS.map(e => `.${e}`).join(',')
export const extOf = (name: string) => (name.match(/\.([A-Za-z0-9]+)$/)?.[1] ?? '').toLowerCase()
export const isAllowedFile = (name: string) => ATTACH_EXTS.includes(extOf(name))
export const isImageName = (name: string) => ['jpg', 'jpeg', 'png', 'gif', 'webp', 'bmp', 'heic', 'heif'].includes(extOf(name))

export function fmtBytes(n: number): string {
  if (n < 1024) return `${n}B`
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(0)}KB`
  if (n < 1024 * 1024 * 1024) return `${(n / 1024 / 1024).toFixed(1)}MB`
  return `${(n / 1024 / 1024 / 1024).toFixed(2)}GB`
}

export interface AttachmentItem {
  id: string
  file_name: string
  mime: string | null
  size_bytes: number
  width: number | null
  height: number | null
  created_at: string
  uploader: { id: string; name: string } | null
  can_delete: boolean
  preview_url: string | null      // 사진이면 10분짜리 서명 URL (미리보기)
}

// ── 브라우저 전용: 사진 자동 축소 ──
//  긴 변이 1600px 을 넘거나 1MB 를 넘는 사진(jpg · png · webp · bmp)을 JPEG 로 다시 그린다. gif(움직임) · heic(브라우저가 못 여는 경우)는 그대로.
//  읽기에 실패하면 원본을 그대로 쓴다(그때는 파일 1개 상한이 적용된다).
export async function shrinkImage(file: File): Promise<{ file: File; width: number | null; height: number | null }> {
  const ext = extOf(file.name)
  if (!['jpg', 'jpeg', 'png', 'webp', 'bmp'].includes(ext)) return { file, width: null, height: null }
  try {
    const bmp = await createImageBitmap(file)
    const { width: w0, height: h0 } = bmp
    const scale = Math.min(1, ATTACH_IMAGE_LONG_SIDE / Math.max(w0, h0))
    if (scale === 1 && file.size <= 1024 * 1024) { bmp.close(); return { file, width: w0, height: h0 } }
    const w = Math.round(w0 * scale), h = Math.round(h0 * scale)
    const canvas = document.createElement('canvas')
    canvas.width = w; canvas.height = h
    const ctx = canvas.getContext('2d')
    if (!ctx) { bmp.close(); return { file, width: w0, height: h0 } }
    ctx.fillStyle = '#ffffff'   // 투명 PNG 의 배경 (JPEG 는 투명을 못 담는다)
    ctx.fillRect(0, 0, w, h)
    ctx.drawImage(bmp, 0, 0, w, h)
    bmp.close()
    const blob: Blob | null = await new Promise(res => canvas.toBlob(res, 'image/jpeg', ATTACH_IMAGE_QUALITY))
    if (!blob || blob.size >= file.size) return { file, width: w0, height: h0 }   // 줄여도 커지면 원본
    const base = file.name.replace(/\.[A-Za-z0-9]+$/, '')
    return { file: new File([blob], `${base}.jpg`, { type: 'image/jpeg' }), width: w, height: h }
  } catch {
    return { file, width: null, height: null }
  }
}
