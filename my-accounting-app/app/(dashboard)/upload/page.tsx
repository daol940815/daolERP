'use client'

import { useCallback, useEffect, useRef, useState } from 'react'
import { parseFile } from '@/lib/file-parser'
import { detectUploadKind, RETIRED_UPLOAD_MESSAGE, UPLOAD_KIND_LABEL, type UploadKind } from '@/lib/upload-kind'
import type { AccountPreview, ParseResult, ParsedRow, UploadResult } from '@/types/upload'

import { btnCls, fieldBox } from '@/components/ui/kit'
// ── 타입 ────────────────────────────────────────────────────
type ItemStatus = 'parsing' | 'ready' | 'need_input' | 'uploading' | 'success' | 'duplicate' | 'error'

// 원본데이터 업로드 단일 창구 (2026-10-12 사용자 결정):
//   통장·카드매출·법인카드·홈택스 계산서·현금영수증은 모두 여기서만 올린다(ERP 주문 업로드는 2026-11-30 종료).
//   각 화면의 업로드 버튼은 없애고 이 화면으로 링크한다.
// 종류는 파일 헤더로 자동 판별(lib/upload-kind.ts). 탭은 판별이 안 되는 파일의 폴백.
// 은행 명세서만 클라이언트 파싱(→/api/upload), 나머지는 파일 그대로 각 import API로.
type UploadSource = UploadKind
type TabKey = 'auto' | UploadSource

const SOURCE_META: Record<UploadSource, { label: string; hint: string; doneHref: string; doneLabel: string }> = {
  bank:          { label: '은행 명세서',        hint: '은행에서 내려받은 입출금 명세서 (CSV·XLSX·XLS)',            doneHref: '/transactions',  doneLabel: '거래 내역 보기 →' },
  card_sales:    { label: '카드매출',           hint: '카드 매출 상세내역 — 단말기결제·수기결제(PG) 다운로드 파일', doneHref: '/cards',    doneLabel: '카드매출 보기 →' },
  card_expenses: { label: '법인카드 사용내역',  hint: '카드사 이용내역 — 여러 카드사 시트 합본 지원',               doneHref: '/cards?tab=expenses', doneLabel: '법인카드 보기 →' },
  tax_invoices:  { label: '홈택스 계산서',      hint: '전자(세금)계산서 목록조회 파일 — 매출/매입·과세/면세는 파일에서 자동 판별', doneHref: '/tax-invoices', doneLabel: '계산서 내역 보기 →' },
  cash_receipts: { label: '현금영수증',         hint: '홈택스 현금영수증 사용내역(소비자)/매출내역(사업자) 파일 — 발행/수취는 파일에서 자동 판별', doneHref: '/cash-receipts', doneLabel: '현금영수증 보기 →' },
}
const AUTO_HINT = '파일을 올리면 헤더로 종류를 자동 판별합니다. 통장·카드매출·법인카드·홈택스 계산서·현금영수증을 한 번에 섞어 올려도 됩니다.'

interface QueueItem {
  id: string
  file: File
  source: UploadSource | null       // null = 판별 실패, 사용자가 골라야 함
  detected: UploadSource | null     // 파일 헤더로 판별된 종류
  status: ItemStatus
  parseResult: ParseResult | null   // 은행만 사용 (클라이언트 파싱)
  bankName: string                  // 은행만 사용
  accountNumber: string             // 은행만 사용
  error: string | null
  uploadResult: UploadResult | null // 은행 결과
  resultText: string | null         // 카드 결과 요약
  // ── 통합계좌(멀티뱅킹) 파일 전용 ──
  previews: AccountPreview[] | null // 계좌별 DB 등록 여부·기존 마지막 거래일
  skipExisting: boolean             // 기존 마지막 거래일 이후만 올리기 (기본 켬)
  excluded: string[]                // 업로드에서 뺀 계좌 (digits)
}

function uid() { return Math.random().toString(36).slice(2, 10) }

const digitsOf = (v: string | null | undefined) => String(v ?? '').replace(/[^0-9]/g, '')

// 통합계좌 파일에서 실제로 올릴 행만 고른다.
//  · 제외한 계좌는 빼고
//  · '기존 마지막 거래일 이후만'이 켜져 있으면 그 날짜 이후 거래 + **그 이전 구간에서 ERP에 없는 행(빠진 행)**
//    (2026-12-09 — 과거 업로드에서 한 번 빠진 행이 이후에도 계속 제외되던 문제. 빠진 행은 서버가 일자 · 시각 · 금액 · 잔액으로 대조해 알려 준다)
// 단일 계좌 파일은 전체를 그대로 올린다.
function missingSet(item: QueueItem): Set<number> {
  return new Set((item.previews ?? []).flatMap(p => p.missing ?? []))
}
function selectedRows(item: QueueItem): ParsedRow[] {
  const all = item.parseResult?.rows ?? []
  if (!isMultiAccount(item)) return all
  const lastByDigits = new Map<string, string | null>()
  for (const p of item.previews ?? []) lastByDigits.set(p.digits, p.last_tx_date)
  const miss = missingSet(item)
  return all.filter((r, i) => {
    const d = digitsOf(r.account_number)
    if (!d || item.excluded.includes(d)) return false
    if (!item.skipExisting) return true
    const last = lastByDigits.get(d)
    return !last || r.tx_date > last || miss.has(i)
  })
}
// "이후만"으로 보내지 않는 기존 행 중 처리점이 있는 행 — 넣지 않고 처리점만 채운다(/api/upload/fill-branch, 2026-12-15)
function branchFillRows(item: QueueItem): ParsedRow[] {
  if (!isMultiAccount(item) || !item.skipExisting) return []
  const sent = new Set(selectedRows(item))
  return (item.parseResult?.rows ?? []).filter(r => r.handling_branch && !sent.has(r) && !item.excluded.includes(digitsOf(r.account_number)))
}
// 계좌의 빠진 행 건수(기존 기간)
function accountMissing(item: QueueItem, digits: string): number {
  return (item.previews ?? []).find(p => p.digits === digits)?.missing?.length ?? 0
}

function isMultiAccount(item: QueueItem): boolean {
  return (item.parseResult?.accounts.length ?? 0) > 1
}

// 계좌별로 올릴 건수 (화면 표에 쓴다)
function accountRowCount(item: QueueItem, digits: string): number {
  const last = (item.previews ?? []).find(p => p.digits === digits)?.last_tx_date ?? null
  const miss = missingSet(item)
  return (item.parseResult?.rows ?? []).filter((r, i) =>
    digitsOf(r.account_number) === digits && (!item.skipExisting || !last || r.tx_date > last || miss.has(i)),
  ).length
}

const won = (n: number) => n.toLocaleString('ko-KR')

// ── 상태 배지 ────────────────────────────────────────────────
function StatusBadge({ item }: { item: QueueItem }) {
  switch (item.status) {
    case 'parsing':    return <span className="text-xs text-slate-500 whitespace-nowrap">분석 중…</span>
    case 'uploading':  return <span className="text-xs text-blue-500 whitespace-nowrap">업로드 중…</span>
    case 'need_input': return <span className="px-2 py-0.5 text-xs bg-orange-100 text-orange-700 rounded-full whitespace-nowrap">{item.source ? '은행명 필요' : '종류 선택 필요'}</span>
    case 'duplicate':  return <span className="px-2 py-0.5 text-xs bg-amber-100 text-amber-700 rounded-full whitespace-nowrap">중복 파일</span>
    case 'error':      return <span className="px-2 py-0.5 text-xs bg-red-100 text-red-700 rounded-full whitespace-nowrap">오류</span>
    case 'success':    return (
      <span className="px-2 py-0.5 text-xs bg-green-100 text-green-700 rounded-full whitespace-nowrap">
        {item.resultText ?? (
          <>완료 신규 {item.uploadResult?.insertedRows.toLocaleString()}건
          {(item.uploadResult?.skippedRows ?? 0) > 0 && ` · 중복 ${item.uploadResult?.skippedRows.toLocaleString()}건 건너뜀`}
          {(item.uploadResult?.branchFilled ?? 0) > 0 && ` · 처리점 ${item.uploadResult?.branchFilled?.toLocaleString()}건 채움`}
          {item.uploadResult?.vendorSuggest && <> · <a href="/transactions?vendorLink=1" className="underline font-semibold" title="통장 내역에서 거래처 자동 연결 창을 엽니다 — 체크한 것만 연결">거래처 추천 {(item.uploadResult.vendorSuggest.sure + item.uploadResult.vendorSuggest.pick).toLocaleString()}건(확실 {item.uploadResult.vendorSuggest.sure} · 고르기 {item.uploadResult.vendorSuggest.pick})</a></>}</>
        )}
      </span>
    )
    case 'ready':      return <span className="px-2 py-0.5 text-xs bg-slate-100 text-slate-600 rounded-full whitespace-nowrap">대기</span>
  }
}

// ── 메인 페이지 ──────────────────────────────────────────────
export default function UploadPage() {
  const [queue, setQueue]             = useState<QueueItem[]>([])
  const [isUploading, setIsUploading] = useState(false)
  const [isDragging, setIsDragging]   = useState(false)
  const [tab, setTab]                 = useState<TabKey>('auto')
  const fileInputRef = useRef<HTMLInputElement>(null)
  // 각 화면의 "파일 업로드 →" 링크가 ?source= 로 종류를 미리 고른다
  // (useSearchParams는 빌드 시 Suspense 경계를 요구하므로 마운트 후 주소에서 직접 읽는다)
  useEffect(() => {
    const s = new URLSearchParams(window.location.search).get('source')
    if (s && s in SOURCE_META) setTab(s as UploadSource)
  }, [])

  const patchItem = useCallback((id: string, patch: Partial<QueueItem>) =>
    setQueue(q => q.map(item => item.id === id ? { ...item, ...patch } : item)), [])

  // ── 파싱 (은행 명세서만 — 카드류는 각 import API가 서버에서 파싱) ──
  const parseItem = useCallback(async (id: string, file: File) => {
    try {
      const result = await parseFile(file, 'bank')
      const fmt = result.detectedFormat ?? ''

      // 통합계좌 파일: 계좌가 2개 이상이면 은행명 입력 대신 계좌 확인 표를 쓴다
      if (result.accounts.length > 1) {
        patchItem(id, { status: 'ready', parseResult: result, bankName: '', accountNumber: '' })
        const res = await fetch('/api/upload/accounts', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          // 행의 대조 키도 함께 보낸다 — 마지막 거래일 이전 구간에서 ERP에 없는 행(빠진 행)을 찾아 함께 올린다 (2026-12-09)
          body: JSON.stringify({
            digits: result.accounts.map(a => a.digits),
            rows: result.rows.map((r, i) => ({ i, digits: digitsOf(r.account_number), d: r.tx_date, t: r.tx_time ?? null, in: r.amount_in, out: r.amount_out, bal: r.balance ?? null })),
          }),
        })
        const data = await res.json().catch(() => ({}))
        patchItem(id, { previews: (data.accounts ?? []) as AccountPreview[] })
        return
      }

      const detectedBank = (!fmt.includes('일반') && !fmt.includes('카드') && !fmt.includes('명세서') && fmt.length > 0)
        ? fmt : ''
      patchItem(id, {
        status: detectedBank ? 'ready' : 'need_input',
        parseResult: result,
        bankName: detectedBank,
        accountNumber: result.suggestedAccountNumber ?? '',
      })
    } catch (e) {
      patchItem(id, { status: 'error', error: e instanceof Error ? e.message : '파싱 실패' })
    }
  }, [patchItem])

  // ── 파일 추가 (현재 선택된 출처 탭 기준) ────────────────────
  // 종류가 정해진 뒤의 준비 단계 — 은행은 클라이언트 파싱, 나머지는 바로 대기
  const prepareItem = useCallback((id: string, file: File, source: UploadSource) => {
    if (source === 'bank') { patchItem(id, { source, status: 'parsing' }); parseItem(id, file) }
    else patchItem(id, { source, status: 'ready' })
  }, [parseItem, patchItem])

  const addFiles = useCallback((files: FileList | File[]) => {
    const arr = Array.from(files).filter(f => /\.(csv|xlsx|xls)$/i.test(f.name))
    if (!arr.length) return
    const items: QueueItem[] = arr.map(file => ({
      id: uid(), file,
      source: null, detected: null,
      status: 'parsing' as ItemStatus,
      parseResult: null,
      bankName: '', accountNumber: '',
      error: null, uploadResult: null, resultText: null,
      previews: null, skipExisting: true, excluded: [],
    }))
    setQueue(q => [...q, ...items])
    // 파일 내용이 우선, 탭은 판별 실패 시 폴백. 둘 다 없으면 사용자가 고른다.
    items.forEach(async item => {
      // 파일 내용을 **한 번만** 디스크에서 읽어 메모리 사본으로 바꾼다 (2026-11-09).
      // 브라우저 File은 읽을 때마다 디스크를 다시 읽는데, 판별 → 파싱 → 업로드 사이에 파일이 바뀌면
      // (다운로드 직후 아직 쓰는 중, 엑셀이 열어 둔 채 저장, 클라우드 동기화 폴더의 자리표시자 파일)
      // "The requested file could not be read, typically due to permission problems" 오류가 난다.
      let file = item.file
      try {
        const buf = await item.file.arrayBuffer()
        file = new File([buf], item.file.name, { type: item.file.type, lastModified: item.file.lastModified })
        patchItem(item.id, { file })
      } catch {
        patchItem(item.id, {
          status: 'error',
          error: '파일을 읽을 수 없습니다. 다운로드가 끝났는지, 엑셀에서 열려 있지 않은지 확인하고, 클라우드 동기화 폴더(원드라이브·구글드라이브)의 파일이면 바탕화면 등 로컬로 복사한 뒤 다시 선택하세요.',
        })
        return
      }
      const kind = await detectUploadKind(file)
      if (kind === 'erp_orders_retired') {   // 받지 않는 파일(옛 ERP 주문, 2026-11-30 종료)
        patchItem(item.id, { status: 'error', error: RETIRED_UPLOAD_MESSAGE[kind] })
        return
      }
      const detected = kind
      patchItem(item.id, { detected })
      const source = detected ?? (tab === 'auto' ? null : tab)
      if (source) prepareItem(item.id, file, source)
      else patchItem(item.id, { status: 'need_input' })
    })
  }, [prepareItem, patchItem, tab])

  // ── 드래그 앤 드롭 ──────────────────────────────────────────
  const onDrop = useCallback((e: React.DragEvent) => {
    e.preventDefault(); setIsDragging(false); addFiles(e.dataTransfer.files)
  }, [addFiles])
  const onDragOver  = (e: React.DragEvent) => { e.preventDefault(); setIsDragging(true) }
  const onDragLeave = () => setIsDragging(false)
  const onFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    if (e.target.files) addFiles(e.target.files); e.target.value = ''
  }

  // ── 업로드 ─────────────────────────────────────────────────
  const uploadBank = async (item: QueueItem) => {
    if (!item.parseResult) return
    const rows = selectedRows(item)
    const fillRows = branchFillRows(item)
    const fillBranch = async (): Promise<number> => {
      if (!fillRows.length) return 0
      const r = await fetch('/api/upload/fill-branch', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ rows: fillRows }) })
      const j = await r.json().catch(() => ({}))
      return r.ok ? Number(j.filled ?? 0) : 0
    }
    if (!rows.length) {
      if (!fillRows.length) {
        patchItem(item.id, { status: 'error', error: '올릴 거래가 없습니다 — 계좌 선택이나 기간 조건을 확인하세요.' })
        return
      }
      // 새로 올릴 거래는 없고 기존 행의 처리점만 채운다
      const filled = await fillBranch()
      patchItem(item.id, { status: 'success', uploadResult: { uploadLogId: '', totalRows: 0, insertedRows: 0, skippedRows: 0, errorRows: 0, branchFilled: filled }, resultText: `새로 올릴 거래 없음 · 처리점 ${filled.toLocaleString()}건 채움` })
      return
    }
    const res = await fetch('/api/upload', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        rows,
        fileHash:       item.parseResult.fileHash,
        fileName:       item.parseResult.fileName,
        fileSize:       item.parseResult.fileSize,
        fileType:       item.parseResult.fileType,
        source:         'bank',
        bankName:       item.bankName,
        accountNumber:  item.accountNumber,
        detectedFormat: item.parseResult.detectedFormat,
      }),
    })
    if (res.status === 409) {
      const data = await res.json()
      patchItem(item.id, { status: 'duplicate', error: data.message })
      return
    }
    if (!res.ok) {
      const data = await res.json()
      patchItem(item.id, { status: 'error', error: data.error ?? '업로드 오류' })
      return
    }
    const result: UploadResult & { recheckedExisting?: boolean } = await res.json()
    const filledExtra = await fillBranch()
    if (filledExtra) result.branchFilled = (result.branchFilled ?? 0) + filledExtra
    // 새로 들어온 거래의 거래처 추천 건수 — 추천만 계산한다(연결은 통장 내역에서 체크해서). 실패해도 업로드 결과는 그대로
    if (result.insertedRows > 0 && result.uploadLogId) {
      try {
        const sr = await fetch(`/api/transactions/match-vendors?log=${result.uploadLogId}`, { cache: 'no-store' })
        const sj = await sr.json()
        if (sr.ok && sj.counts && (sj.counts.sure || sj.counts.pick)) result.vendorSuggest = { sure: sj.counts.sure, pick: sj.counts.pick }
      } catch { /* 추천 건수는 없어도 된다 */ }
    }
    patchItem(item.id, {
      status: 'success',
      uploadResult: result,
      // 동일 파일 재업로드(행 단위 재검사)였음을 표시 — 신규분만 추가됨
      resultText: result.recheckedExisting
        ? `기존 파일 재검사 — 신규 ${result.insertedRows.toLocaleString()}건 추가 · 기존 ${result.skippedRows.toLocaleString()}건 유지`
        : undefined,
    })
  }

  // 홈택스 계산서 — 서버가 파일에서 매출/매입·과세/면세를 판별하므로 파일만 보낸다
  const uploadTaxInvoice = async (item: QueueItem) => {
    const fd = new FormData()
    fd.append('file', item.file)
    const res  = await fetch('/api/tax-invoices/import', { method: 'POST', body: fd })
    const data = await res.json().catch(() => ({}))
    if (!res.ok) {
      patchItem(item.id, { status: 'error', error: data.error ?? '업로드 오류' })
      return
    }
    const d = data.detected as { direction: string; taxType: string } | undefined
    const kind = d ? `${d.direction === 'sales' ? '매출' : '매입'} ${d.taxType === 'taxable' ? '세금계산서' : '계산서'}` : '계산서'
    const parts = [`${kind} ${(data.imported ?? 0).toLocaleString()}건 — 신규 ${(data.created ?? 0).toLocaleString()}`]
    if (data.updated)        parts.push(`갱신 ${data.updated.toLocaleString()}`)
    if (data.vendorsCreated) parts.push(`신규 거래처 ${data.vendorsCreated}`)
    // 매출 계산서는 새 매출처를 만들지 않는다(2026-12-31) — 못 찾은 상대처는 계산서 내역 › '거래처 미연결'에서 직접 연결
    if (data.vendor_linked != null) parts.push(`거래처 자동 연결 ${Number(data.vendor_linked).toLocaleString()}`)
    if (data.vendor_unlinked) parts.push(`거래처 미연결 ${Number(data.vendor_unlinked).toLocaleString()}건(계산서 내역 › 거래처 미연결에서 연결)`)
    if (data.skipped)        parts.push(`건너뜀 ${data.skipped}`)
    if (data.mismatched)     parts.push(`사업자번호 위치 어긋남 ${data.mismatched}`)
    if (data.self_rows)      parts.push(`상대방이 우리 회사인 행 제외 ${data.self_rows}`)
    if (data.auto_classified) parts.push(`자동 분류 ${data.auto_classified}건`)
    if (data.posted)          parts.push(`분개 ${data.posted}건`)
    if (data.post_failed)     parts.push(`분개 실패 ${data.post_failed}건`)
    patchItem(item.id, { status: 'success', resultText: parts.join(' · ') })
  }

  const uploadCashReceipts = async (item: QueueItem) => {
    const fd = new FormData()
    fd.append('file', item.file)
    const res  = await fetch('/api/cash-receipts/import', { method: 'POST', body: fd })
    const data = await res.json().catch(() => ({}))
    if (!res.ok) { patchItem(item.id, { status: 'error', error: data.error ?? '업로드 오류' }); return }
    const dir = data.format === 'purchase' ? '수취(매입)' : '발행(매출)'
    const parts = [`${dir} ${(data.imported ?? 0).toLocaleString()}건 — 신규 ${(data.created ?? 0).toLocaleString()}`]
    if (data.updated) parts.push(`갱신 ${data.updated.toLocaleString()}`)
    if (data.skipped) parts.push(`건너뜀 ${data.skipped}`)
    patchItem(item.id, { status: 'success', resultText: parts.join(' · ') })
  }

  const uploadCard = async (item: QueueItem) => {
    const endpoint = item.source === 'card_sales' ? '/api/card-sales/import' : '/api/card-expenses/import'
    const fd = new FormData()
    fd.append('file', item.file)
    // 법인카드 통합양식: 카드사별 기존 마지막 이용일 이후만 올리기(서버 컷오프)
    if (item.source === 'card_expenses') fd.append('skipExisting', item.skipExisting ? '1' : '0')
    const res  = await fetch(endpoint, { method: 'POST', body: fd })
    const data = await res.json().catch(() => ({}))
    if (!res.ok) {
      patchItem(item.id, { status: 'error', error: data.error ?? '업로드 오류' })
      return
    }
    const parts = [`완료 신규 ${(data.created ?? 0).toLocaleString()}건`]
    if (data.updated) parts.push(`갱신 ${data.updated.toLocaleString()}건`)
    if (data.posted)  parts.push(`분개 ${data.posted.toLocaleString()}건`)
    if (data.skipped) parts.push(`제외 ${data.skipped.toLocaleString()}건`)
    if (data.skipped_existing) parts.push(`기존 기간 제외 ${data.skipped_existing.toLocaleString()}건`)
    // 카드매출 수기결제: CPID 면세 판정 결과 (427, 2026-11-17)
    if (data.exempt) parts.push(`면세 CP ${Number(data.exempt).toLocaleString()}건`)
    if (Array.isArray(data.unknown_cpids) && data.unknown_cpids.length) {
      parts.push(`미확인 CPID ${data.unknown_cpids.map((u: { cpid: string; count: number }) => `${u.cpid} ${u.count}건`).join(', ')} — 과세로 처리됨, 면세 CP면 회계 담당에게 알려 규칙 추가`)
    }
    if (data.migration427 === false) parts.push('427 미적용 — CPID · 면세 표시는 저장되지 않음(SQL 편집기에서 427 실행 후 재업로드)')
    if (data.duplicates_other_format) parts.push(`다른 양식과 중복 제외 ${data.duplicates_other_format.toLocaleString()}건`)
    if (data.holds)   parts.push(`가승인 취소 ${data.holds.toLocaleString()}건(금액 0)`)
    if (data.refunds) parts.push(`환불 취소 ${data.refunds.toLocaleString()}건`)
    const newCards = (data.card_map as { card_company: string; file_no: string; how: string }[] | undefined)
      ?.filter(c => c.how === 'new' || c.how === 'ambiguous') ?? []
    if (newCards.length) parts.push(`새 카드 ${newCards.map(c => `${c.card_company} ${c.file_no}`).join(', ')}`)
    patchItem(item.id, { status: 'success', resultText: parts.join(' · ') })
  }

  const handleUploadAll = async () => {
    const targets = queue.filter(i => i.source && (i.status === 'ready' || i.status === 'need_input'))
    if (!targets.length) return
    setIsUploading(true)

    for (const item of targets) {
      patchItem(item.id, { status: 'uploading' })
      try {
        if (item.source === 'bank') await uploadBank(item)
        else if (item.source === 'tax_invoices')  await uploadTaxInvoice(item)
        else if (item.source === 'cash_receipts') await uploadCashReceipts(item)
        else await uploadCard(item)
      } catch (e) {
        patchItem(item.id, { status: 'error', error: e instanceof Error ? e.message : '네트워크 오류' })
      }
    }

    setIsUploading(false)
  }

  // ── 파생 값 ────────────────────────────────────────────────
  const parsingCount    = queue.filter(i => i.status === 'parsing').length
  const uploadableCount = queue.filter(i => i.source && (i.status === 'ready' || i.status === 'need_input')).length
  const needInputCount  = queue.filter(i => i.status === 'need_input').length
  const doneCount       = queue.filter(i => ['success', 'duplicate', 'error'].includes(i.status)).length
  const allDone         = queue.length > 0 && queue.every(i => ['success', 'duplicate', 'error'].includes(i.status))
  const canUpload       = !isUploading && uploadableCount > 0 && parsingCount === 0
  // 완료 후 이동 버튼: 큐의 첫 성공 항목 기준
  const firstSuccess    = queue.find(i => i.status === 'success')
  const doneMeta        = SOURCE_META[firstSuccess?.source ?? 'bank']
  const tabHint         = tab === 'auto' ? AUTO_HINT : SOURCE_META[tab].hint

  return (
    <div className="max-w-5xl mx-auto">
      <h1 className="text-2xl font-bold text-slate-900 mb-1">파일 업로드</h1>
      <p className="text-slate-600 text-sm mb-5">
        업로드할 데이터 종류를 선택한 뒤, 파일을 여러 개 선택하거나 드래그해서 일괄 업로드하세요.
      </p>

      {/* 출처 선택 */}
      <div className="flex flex-wrap items-center gap-2 mb-2">
        {(['auto', ...Object.keys(SOURCE_META)] as TabKey[]).map(t => (
          <button key={t} onClick={() => setTab(t)} disabled={isUploading}
            className={`px-4 py-2 rounded-lg text-sm font-medium border transition-colors ${
              tab === t
                ? 'bg-slate-900 text-white border-slate-900'
                : 'bg-white text-slate-700 border-slate-400 hover:border-slate-500'
            }`}
          >
            {t === 'auto' ? '자동 판별' : SOURCE_META[t].label}
          </button>
        ))}
      </div>
      <p className="text-xs text-slate-500 mb-4">{tabHint}</p>

      {/* 드롭존 */}
      <div
        onDrop={onDrop} onDragOver={onDragOver} onDragLeave={onDragLeave}
        onClick={() => fileInputRef.current?.click()}
        className={`border-2 border-dashed rounded-xl text-center cursor-pointer transition-colors select-none mb-5 ${
          isDragging
            ? 'border-slate-700 bg-slate-50 py-12'
            : queue.length === 0
              ? 'py-20 border-slate-400 hover:border-slate-400 hover:bg-slate-50'
              : 'py-5 border-slate-300 hover:border-slate-400 hover:bg-slate-50'
        }`}
      >
        <div className={`${queue.length > 0 ? 'text-xl' : 'text-4xl'} mb-1.5`}></div>
        <p className="text-slate-800 font-medium text-sm">
          {queue.length === 0 ? '파일을 드래그하거나 클릭해서 선택하세요' : '파일 추가 (드래그 또는 클릭)'}
        </p>
        <p className="text-slate-500 text-xs mt-0.5">
          {tab === 'auto' ? '원본데이터 파일' : SOURCE_META[tab].label} · CSV · XLSX · XLS · 다중 선택 가능
        </p>
      </div>
      <input ref={fileInputRef} type="file" multiple accept=".csv,.xlsx,.xls" onChange={onFileChange} className="hidden" />

      {/* 파일 큐 */}
      {queue.length > 0 && (
        <div className="mb-5">
          <div className="flex items-center justify-between mb-2">
            <p className="text-sm font-medium text-slate-800">
              파일 {queue.length}개
              {parsingCount > 0 && <span className="ml-2 text-slate-500 font-normal text-xs">{parsingCount}개 분석 중…</span>}
            </p>
            {!isUploading && !allDone && (
              <button onClick={() => setQueue([])} className="text-xs text-slate-500 hover:text-slate-800 transition-colors">
                전체 삭제
              </button>
            )}
          </div>

          <div className="border border-slate-300 rounded-xl overflow-hidden divide-y divide-slate-200">
            {queue.map(item => (
              <div key={item.id} className={`px-4 py-3 ${
                item.status === 'error'     ? 'bg-red-50' :
                item.status === 'success'   ? 'bg-green-50' :
                item.status === 'duplicate' ? 'bg-amber-50' : 'bg-white'
              }`}>
                <div className="flex flex-col sm:flex-row sm:items-center gap-2 sm:gap-3">

                {/* 파일명 + 건수 + 종류 */}
                <div className="min-w-0 sm:w-56 shrink-0">
                  <p className="text-sm font-medium text-slate-900 truncate" title={item.file.name}>
                    {item.file.name}
                  </p>
                  <p className="text-xs text-slate-500">
                    {item.source
                      ? <span className="text-slate-600">
                          {SOURCE_META[item.source].label}
                          {item.detected && <span className="ml-1 text-emerald-600" title="파일 헤더로 판별">자동</span>}
                        </span>
                      : <span className="text-orange-600">{item.status === 'parsing' ? '판별 중…' : '종류를 고르세요'}</span>}
                    {' · '}
                    {item.parseResult
                      ? `${item.parseResult.rows.length.toLocaleString()}건`
                      : `${(item.file.size / 1024).toFixed(1)} KB`}
                    {(item.parseResult?.warnings.length ?? 0) > 0 && (
                      <span className="ml-1 text-amber-500" title={item.parseResult!.warnings.join('\n')}>
                        {item.parseResult!.warnings.length}
                      </span>
                    )}
                  </p>
                  {(item.status === 'error' || item.status === 'duplicate') && item.error && (
                    <p className="text-xs text-red-500 mt-0.5 line-clamp-2">{item.error}</p>
                  )}
                </div>

                {/* 판별 실패 — 종류를 직접 고른다 */}
                {!item.source && item.status === 'need_input' && (
                  <div className="flex items-center gap-2 flex-1 min-w-0">
                    <select
                      defaultValue=""
                      disabled={isUploading}
                      onChange={e => { const v = e.target.value as UploadSource; if (v) prepareItem(item.id, item.file, v) }}
                      className="text-sm border border-orange-300 bg-orange-50 rounded-lg px-2.5 py-1.5 focus:outline-none focus:ring-2 focus:ring-slate-500"
                    >
                      <option value="" disabled>파일 종류 선택</option>
                      {(Object.keys(SOURCE_META) as UploadSource[]).map(k => (
                        <option key={k} value={k}>{UPLOAD_KIND_LABEL[k]}</option>
                      ))}
                    </select>
                    <span className="text-xs text-slate-500">헤더로 종류를 판별하지 못했습니다</span>
                  </div>
                )}

                {/* 편집 필드 (단일 계좌 은행 명세서만: 은행명/계좌번호) */}
                {item.source === 'bank' && !isMultiAccount(item) && ['ready', 'need_input', 'uploading'].includes(item.status) && (
                  <div className="flex flex-wrap items-center gap-2 flex-1 min-w-0">
                    <input
                      type="text"
                      value={item.bankName}
                      onChange={e => patchItem(item.id, {
                        bankName: e.target.value,
                        status: e.target.value.trim() ? 'ready' : 'need_input',
                      })}
                      placeholder="은행명 *"
                      disabled={item.status === 'uploading' || isUploading}
                      className={`w-28 text-sm border rounded-lg px-2.5 py-1.5 focus:outline-none focus:ring-2 focus:ring-slate-500 disabled:bg-slate-50 disabled:text-slate-500 ${
                        !item.bankName.trim() ? 'border-orange-300 bg-orange-50' : 'border-slate-400'
                      }`}
                    />
                    <input
                      type="text"
                      value={item.accountNumber}
                      onChange={e => patchItem(item.id, { accountNumber: e.target.value })}
                      placeholder="계좌번호 (선택)"
                      disabled={item.status === 'uploading' || isUploading}
                      className={fieldBox({ noWidth: true, extra: 'w-36' })}
                    />
                  </div>
                )}

                {/* 통합계좌 안내 (표는 아래 줄에) */}
                {item.source === 'bank' && isMultiAccount(item) && (
                  <div className="flex items-center gap-2 flex-1 min-w-0">
                    <span className="px-2 py-0.5 text-xs bg-sky-50 text-sky-700 rounded-full whitespace-nowrap">
                      통합계좌 {item.parseResult!.accounts.length}개
                    </span>
                    <span className="text-xs text-slate-500 truncate">
                      계좌별로 나눠 올립니다 — 아래에서 확인
                    </span>
                  </div>
                )}

                {/* 상태 + 삭제 */}
                <div className="flex items-center gap-2 sm:ml-auto shrink-0">
                  <StatusBadge item={item} />
                  {!isUploading && !['uploading', 'success'].includes(item.status) && (
                    <button
                      onClick={() => setQueue(q => q.filter(i => i.id !== item.id))}
                      className="w-5 h-5 flex items-center justify-center text-slate-400 hover:text-slate-600 transition-colors text-xs"
                      title="삭제"
                    >
                      ✕
                    </button>
                  )}
                </div>
                </div>

                {/* ── 법인카드: 통합양식 컷오프 옵션 ── */}
                {item.source === 'card_expenses' && item.status !== 'success' && (
                  <div className="w-full mt-1 border-t border-slate-200 pt-2 flex flex-wrap items-center gap-3">
                    <label className="flex items-center gap-1.5 text-xs text-slate-700">
                      <input
                        type="checkbox"
                        checked={item.skipExisting}
                        disabled={isUploading || item.status === 'uploading'}
                        onChange={e => patchItem(item.id, { skipExisting: e.target.checked })}
                      />
                      카드사별 이미 올라온 마지막 이용일 이후만 올리기
                    </label>
                    <span className="text-xs text-slate-500">
                      통합양식(전 카드사 한 파일)에만 적용 — 카드사별 파일은 같은 행을 자동으로 건너뜁니다
                    </span>
                  </div>
                )}

                {/* ── 통합계좌: 계좌별 업로드 확인 표 ── */}
                {item.source === 'bank' && isMultiAccount(item) && item.status !== 'success' && (
                  <div className="w-full mt-1 border-t border-slate-200 pt-3">
                    {!item.previews ? (
                      <p className="text-xs text-slate-500">계좌 확인 중…</p>
                    ) : (
                      <>
                        <div className="flex flex-wrap items-center gap-3 mb-2">
                          <label className="flex items-center gap-1.5 text-xs text-slate-700">
                            <input
                              type="checkbox"
                              checked={item.skipExisting}
                              disabled={isUploading || item.status === 'uploading'}
                              onChange={e => patchItem(item.id, { skipExisting: e.target.checked })}
                            />
                            이미 올라온 마지막 거래일 이후만 올리기
                          </label>
                          <span className="text-xs text-slate-500">
                            그 이전 기간에서 ERP에 없는 행(빠진 행)은 함께 올립니다. 체크를 끄면 파일 전체를 올립니다 (중복 키가 같은 행은 자동으로 건너뜁니다)
                          </span>
                          {item.skipExisting && missingSet(item).size > 0 && (
                            <span className="text-xs font-semibold text-amber-800 bg-amber-50 border border-amber-300 rounded px-1.5 py-0.5">
                              기존 기간에서 빠진 행 {won(missingSet(item).size)}건을 함께 올립니다
                            </span>
                          )}
                        </div>
                        <div className="overflow-x-auto">
                          <table className="w-full text-xs">
                            <thead className="text-slate-500 border-b border-slate-300">
                              <tr>
                                <th className="py-1.5 px-2 text-left font-medium">올림</th>
                                <th className="py-1.5 px-2 text-left font-medium">은행</th>
                                <th className="py-1.5 px-2 text-left font-medium">계좌번호</th>
                                <th className="py-1.5 px-2 text-right font-medium">파일</th>
                                <th className="py-1.5 px-2 text-left font-medium">파일 기간</th>
                                <th className="py-1.5 px-2 text-left font-medium">기존 마지막</th>
                                <th className="py-1.5 px-2 text-right font-medium">올릴 건수</th>
                              </tr>
                            </thead>
                            <tbody>
                              {item.parseResult!.accounts.map(a => {
                                const pv = item.previews!.find(p => p.digits === a.digits)
                                const off = item.excluded.includes(a.digits)
                                const cnt = off ? 0 : accountRowCount(item, a.digits)
                                return (
                                  <tr key={a.digits} className={`border-b border-slate-200 ${off ? 'opacity-40' : ''}`}>
                                    <td className="py-1.5 px-2">
                                      <input
                                        type="checkbox"
                                        checked={!off}
                                        disabled={isUploading || item.status === 'uploading'}
                                        onChange={e => patchItem(item.id, {
                                          excluded: e.target.checked
                                            ? item.excluded.filter(d => d !== a.digits)
                                            : [...item.excluded, a.digits],
                                        })}
                                      />
                                    </td>
                                    <td className="py-1.5 px-2 whitespace-nowrap">
                                      {pv?.db_bank_name ?? a.bank_name}
                                      {!pv?.bank_account_id && (
                                        <span className="ml-1 px-1 py-0.5 bg-orange-100 text-orange-700 rounded">신규 계좌</span>
                                      )}
                                      {pv?.db_account_type === 'overdraft' && (
                                        <span className="ml-1 px-1 py-0.5 bg-violet-50 text-violet-600 rounded">한도</span>
                                      )}
                                    </td>
                                    <td className="py-1.5 px-2 font-mono whitespace-nowrap text-slate-600">{a.account_number}</td>
                                    <td className="py-1.5 px-2 text-right text-slate-600">{won(a.rows)}</td>
                                    <td className="py-1.5 px-2 whitespace-nowrap text-slate-500">{a.first_date} ~ {a.last_date}</td>
                                    <td className="py-1.5 px-2 whitespace-nowrap text-slate-500">
                                      {pv?.last_tx_date ?? '-'}
                                      {pv?.tx_count ? <span className="ml-1 text-slate-400">({won(pv.tx_count)}건)</span> : null}
                                    </td>
                                    <td className={`py-1.5 px-2 text-right font-medium ${cnt > 0 ? 'text-slate-900' : 'text-slate-400'}`}>
                                      {won(cnt)}
                                      {!off && item.skipExisting && accountMissing(item, a.digits) > 0 && (
                                        <span className="ml-1 font-normal text-amber-800">(빠진 행 {won(accountMissing(item, a.digits))})</span>
                                      )}
                                    </td>
                                  </tr>
                                )
                              })}
                            </tbody>
                            <tfoot>
                              <tr className="border-t border-slate-300">
                                <td colSpan={6} className="py-1.5 px-2 text-right text-slate-600">올릴 거래 합계</td>
                                <td className="py-1.5 px-2 text-right font-bold text-slate-900">
                                  {won(selectedRows(item).length)}
                                </td>
                              </tr>
                            </tfoot>
                          </table>
                        </div>
                      </>
                    )}
                  </div>
                )}

                {/* 통합계좌 업로드 결과 — 계좌별 */}
                {item.status === 'success' && item.uploadResult?.accountResults?.length ? (
                  <div className="w-full mt-1 border-t border-slate-200 pt-2">
                    <p className="text-xs text-slate-500 mb-1">계좌별 전송 건수</p>
                    <div className="flex flex-wrap gap-x-4 gap-y-1">
                      {item.uploadResult.accountResults.map(r => (
                        <span key={r.account_number} className="text-xs text-slate-700">
                          {r.bank_name} <span className="font-mono text-slate-500">{r.account_number}</span>
                          {' '}{won(r.inserted)}건
                          {r.created && <span className="ml-1 text-orange-600">신규 계좌</span>}
                          {r.skipped > 0 && <span className="ml-1 text-red-500">미매칭 {won(r.skipped)}건</span>}
                        </span>
                      ))}
                    </div>
                  </div>
                ) : null}
              </div>
            ))}
          </div>
        </div>
      )}

      {/* 액션 바 */}
      {queue.length > 0 && (
        <div className="flex items-center justify-between gap-4">
          <div className="text-sm">
            {allDone ? (
              <span className="text-green-600 font-medium">
                업로드 완료 — 성공 {queue.filter(i => i.status === 'success').length}개
                {queue.filter(i => i.status === 'duplicate').length > 0 && ` · 중복 ${queue.filter(i => i.status === 'duplicate').length}개`}
                {queue.filter(i => i.status === 'error').length > 0 && ` · 오류 ${queue.filter(i => i.status === 'error').length}개`}
              </span>
            ) : needInputCount > 0 ? (
              <span className="text-orange-500 text-xs">은행명 미입력 {needInputCount}개 — 입력 후 업로드하거나 그대로 진행 가능</span>
            ) : null}
          </div>

          <div className="flex gap-2 shrink-0">
            {allDone ? (
              <>
                <button
                  onClick={() => setQueue([])}
                  className={btnCls('secondary', 'md')}
                >
                  초기화
                </button>
                <a
                  href={doneMeta.doneHref}
                  className={btnCls('primary', 'md')}
                >
                  {doneMeta.doneLabel}
                </a>
              </>
            ) : (
              <>
                {!isUploading && (
                  <button
                    onClick={() => setQueue([])}
                    className={btnCls('secondary', 'md')}
                  >
                    초기화
                  </button>
                )}
                <button
                  onClick={handleUploadAll}
                  disabled={!canUpload}
                  className={btnCls('primary', 'md')}
                >
                  {isUploading
                    ? `업로드 중… (${doneCount}/${uploadableCount + doneCount})`
                    : `${uploadableCount}개 파일 업로드`}
                </button>
              </>
            )}
          </div>
        </div>
      )}
    </div>
  )
}
