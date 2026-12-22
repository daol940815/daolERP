'use client'

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { RosterRowInput } from '@/lib/delivery-roster'
import { ROSTER_COMPANY_TEL, rosterFallbackSender } from '@/lib/roster-sender'
import { SHIP_KINDS } from '@/lib/ship-address'
import { badgeCls, btnCls, type Tone } from '@/components/ui/kit'
import { alertDialog, confirmDialog } from '@/components/ui/confirm-dialog'
import { loadPostcode } from './ship-card'

// 품목별 배송명단 (712, 2026-12-08 사용자 승인 — 시안 docs/mockups/품목별_배송명단_시안.html)
//  - 명단은 품목 줄(line_key)에 붙는다. 품목 줄의 '배송명단' 버튼 → 그 품목의 명단 창(양식 받기 · 파일 올리기 · 직접 추가 · 명단 시트 받기)
//  - 양식 = 발주서 배송명단 시트와 같은 양식. 지점 · 샘플 품목도 명단이 있으면 기본 배송지 대신 명단 주소로 나간다
//  - 저장된 문서: 명단 창의 저장 · 올리기가 바로 반영(문서 저장과 별개). 저장 전 문서: 화면에 잡아 두었다가 문서 저장 때 함께 저장(flush)
//  - 발송인: 명단 줄에 적힌 값 → 보내는분 명의 → 품목 주문시기가 상시면 다올커머스 · 명절이면 빈칸(2026-12-11)
//  - 707 상담 단위 명단(줄 번호 없음)은 상품명이 품목 한 줄(개별 우선)에만 맞으면 그 줄 명단으로 보이고, 아니면 '미연결'로 남아 직접 고른다
//  - 상담 · 주문 · 주문 상세 공용: useRoster(훅) + RosterLineChip(품목 줄 버튼) + RosterCard(요약 카드 · 명단 창)

export interface RosterLine {
  line_key: string
  item_name: string
  option: string | null       // 상담 = 옵션 칸, 주문 = 메모
  order_kind: string | null
  quantity: number
  product_id: string | null
  item_code: string | null
  order_season?: string | null  // 주문시기 (708) — 명의가 없을 때 발송인(상시 = 다올커머스, 명절 = 빈칸)
}
interface RRow extends RosterRowInput { _key: string; _legacy?: boolean }
interface RosterHead { id: string; consultation_id: string | null; order_id: string | null; file_name: string | null; storage_path: string | null; created_at: string; uploader_name: string | null }
interface FileRec { id: string; line_key: string; order_id: string | null; file_name: string; created_at: string; uploader_name: string | null }
interface Pending { rows: RRow[]; file: File | null; replaceIds: string[] }

const t = (v: unknown) => { const s = String(v ?? '').trim(); return s || null }
// lib/delivery-roster 와 같은 규칙 — 그 파일은 엑셀 라이브러리를 불러 화면 묶음이 커지므로 형식만 가져오고 작은 함수는 여기 둔다
const normName = (v: unknown) => String(v ?? '').replace(/\s+/g, '').toLowerCase()
const lineLabel = (c: { item_name: string | null; option?: string | null }) =>
  [c.item_name ?? '', c.option?.trim() ? `(${c.option.trim()})` : ''].filter(Boolean).join(' ')
const rosterAddr = (r: { addr1: string | null; addr2: string | null }) => [r.addr1, r.addr2].filter(Boolean).join(' ')
let keySeq = 0
const nextKey = () => `k${Date.now()}_${++keySeq}`
const fmtTime = (iso: string) => {
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return ''
  const p = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`
}
const blankRow = (): RRow => ({
  _key: nextKey(), id: null, seq: 0, recipient_name: null, phone: null, zip: null, addr1: null, addr2: null,
  item_name_raw: null, product_id: null, item_code: null, item_name: null, quantity: 1, memo: null, sender_name: null, sender_phone: null,
})

// ── 훅: 명단 상태 (문서 한 건) ─────────────────────────────
export function useRoster(opts: {
  consultationId?: string | null      // 저장된 상담
  orderId?: string | null             // 저장된 주문
  previewConsultationId?: string | null   // 저장 전 주문(상담 전환) — 상담 명단을 미리 보여 준다(저장하면 서버가 연결)
  previewOrderId?: string | null          // 저장 전 주문(취소 · 재등록) — 원 주문 명단을 미리 보여 준다(저장하면 서버가 새 주문으로 옮김)
  lines: RosterLine[]
  docSender: string | null            // 보내는분 명의 (화면 값)
  disabled?: boolean
}) {
  const saved = !!(opts.consultationId || opts.orderId)
  const loadKey = opts.consultationId ? `consultation_id=${opts.consultationId}`
    : opts.orderId ? `order_id=${opts.orderId}`
    : opts.previewConsultationId ? `consultation_id=${opts.previewConsultationId}`
    : opts.previewOrderId ? `order_id=${opts.previewOrderId}` : null
  const [roster, setRoster] = useState<RosterHead | null>(null)
  const [rows, setRows] = useState<RRow[]>([])
  const [files, setFiles] = useState<FileRec[]>([])
  const [hint, setHint] = useState<string | null>(null)
  const [loading, setLoading] = useState(false)
  const [pending, setPending] = useState<Record<string, Pending>>({})
  const [openKey, setOpenKey] = useState<string | null>(null)
  const [openUnlinked, setOpenUnlinked] = useState(false)

  const load = useCallback(async () => {
    if (!loadKey) return
    setLoading(true)
    try {
      const res = await fetch(`/api/orders-portal/rosters?${loadKey}`)
      const json = await res.json().catch(() => ({}))
      if (!res.ok) { setHint(json.error ?? '명단 조회 실패'); return }
      setHint(json.hint ?? null)
      setRoster(saved ? json.roster ?? null : null)
      // 저장 전 주문: 상담 명단 중 아직 주문에 넘어가지 않은 줄만
      const all = ((json.rows ?? []) as RosterRowInput[]).map(r => ({ ...r, _key: r.id ?? nextKey() }))
      setRows(saved || opts.previewOrderId ? all : all.filter(r => !r.order_id))
      setFiles(saved ? json.files ?? [] : [])
    } finally { setLoading(false) }
  }, [loadKey, saved, opts.previewOrderId])
  useEffect(() => { load() }, [load])

  // 같은 상품명이 두 줄 이상이면 옵션까지 표시
  const dupNames = useMemo(() => {
    const seen = new Set<string>(), dup = new Set<string>()
    for (const l of opts.lines) { const k = normName(l.item_name); if (seen.has(k)) dup.add(k); seen.add(k) }
    return dup
  }, [opts.lines])
  const labelOf = useCallback((l: RosterLine) => dupNames.has(normName(l.item_name)) ? lineLabel(l) : l.item_name, [dupNames])

  // 상담 화면에서 주문으로 넘어간 줄은 그 주문 것 — 상담 쪽 명단에서는 '넘어감'으로만 센다
  const isMoved = useCallback((r: RRow) => !!opts.consultationId && !!r.order_id, [opts.consultationId])
  const lineKeys = useMemo(() => new Set(opts.lines.map(l => l.line_key)), [opts.lines])
  // 옛 명단(줄 번호 없음) → 상품명이 품목 한 줄에만 맞으면(개별 우선) 그 줄
  const legacyLineOf = useCallback((r: RRow): string | null => {
    if (r.line_key || !r.item_name) return null
    const hits = opts.lines.filter(l => normName(l.item_name) === normName(r.item_name))
    if (hits.length === 1) return hits[0].line_key
    const ind = hits.filter(l => l.order_kind === '개별')
    return ind.length === 1 ? ind[0].line_key : null
  }, [opts.lines])
  const lineOfRow = useCallback((r: RRow) => (r.line_key && lineKeys.has(r.line_key) ? r.line_key : legacyLineOf(r)), [lineKeys, legacyLineOf])

  const rowsFor = useCallback((lineKey: string): RRow[] => {
    if (pending[lineKey]) return pending[lineKey].rows
    return rows.filter(r => !isMoved(r) && lineOfRow(r) === lineKey)
      .map(r => (r.line_key ? r : { ...r, _legacy: true }))
  }, [pending, rows, isMoved, lineOfRow])
  const movedFor = useCallback((lineKey: string) => rows.filter(r => isMoved(r) && lineOfRow(r) === lineKey).length, [rows, isMoved, lineOfRow])
  const unlinked = useMemo(() => rows.filter(r => !isMoved(r) && !lineOfRow(r)), [rows, isMoved, lineOfRow])
  const fileFor = useCallback((lineKey: string) => files.filter(f => f.line_key === lineKey).slice(-1)[0] ?? null, [files])

  const lineInfo = (l: RosterLine) => JSON.stringify({
    line_key: l.line_key, item_name: l.item_name, option: l.option, order_kind: l.order_kind, quantity: l.quantity,
    product_id: l.product_id, item_code: l.item_code,
  })
  const ctxFields = (fd: FormData, ids?: { consultationId?: string | null; orderId?: string | null }) => {
    const c = ids?.consultationId ?? opts.consultationId, o = ids?.orderId ?? opts.orderId
    if (c) fd.append('consultation_id', c)
    else if (o) fd.append('order_id', o)
    fd.append('doc_sender', opts.docSender ?? '')   // 양식에 미리 채운 발송인(= 지금 명의)은 명단 줄에 따로 저장하지 않는다
  }
  const rowsPayload = (rs: RRow[]) => JSON.stringify(rs.map(r => ({
    recipient_name: r.recipient_name, phone: r.phone, zip: r.zip, addr1: r.addr1, addr2: r.addr2, quantity: r.quantity,
    memo: r.memo, sender_name: r.sender_name, sender_phone: r.sender_phone ?? null, item_name_raw: r.item_name_raw,
  })))

  // 품목 줄 명단 저장 — 저장된 문서는 바로, 저장 전 문서는 화면에 잡아 둔다
  const saveLine = async (l: RosterLine, rs: RRow[], file: File | null = null): Promise<string | null> => {
    const legacyIds = rowsFor(l.line_key).filter(r => r._legacy && r.id).map(r => String(r.id))
    if (!saved) {
      setPending(p => ({ ...p, [l.line_key]: { rows: rs, file: file ?? p[l.line_key]?.file ?? null, replaceIds: legacyIds } }))
      return null
    }
    const fd = new FormData()
    ctxFields(fd)
    fd.append('line', lineInfo(l))
    fd.append('rows_json', rowsPayload(rs))
    fd.append('replace_ids', JSON.stringify(legacyIds))
    if (file) fd.append('file', file)
    const res = await fetch('/api/orders-portal/rosters', { method: 'POST', body: fd })
    const json = await res.json().catch(() => ({}))
    if (!res.ok) return json.error ?? '저장 실패'
    await load()
    return json.warning ?? null
  }

  // 파일 읽기 — 저장 없이 줄만 돌려준다(창에서 확인 후 저장)
  const parseFile = async (l: RosterLine, file: File): Promise<{ rows: RRow[]; note: string } | { error: string }> => {
    const fd = new FormData()
    fd.append('parse_only', '1')
    fd.append('doc_sender', opts.docSender ?? '')
    fd.append('line', lineInfo(l))
    fd.append('file', file)
    const res = await fetch('/api/orders-portal/rosters', { method: 'POST', body: fd })
    const json = await res.json().catch(() => ({}))
    if (!res.ok) return { error: json.error ?? '파일을 읽지 못했습니다.' }
    const parts = [`${(json.rows ?? []).length}줄 읽음`]
    if (json.skipped) parts.push(`${json.skipped}줄 건너뜀(수령인 · 주소 없음)`)
    if (json.name_mismatch?.length) parts.push(`명단의 제품명 '${json.name_mismatch.join("', '")}'이(가) 품목명과 다릅니다 — 이 품목으로 연결했습니다`)
    return { rows: ((json.rows ?? []) as RosterRowInput[]).map(r => ({ ...r, _key: nextKey() })), note: parts.join(' · ') }
  }

  // 저장 전 문서 → 문서 저장 직후 잡아 둔 명단을 저장한다. 지금 품목에 없는 줄(지운 품목)은 버린다.
  const flush = async (ids: { consultationId?: string | null; orderId?: string | null }): Promise<string | null> => {
    const errs: string[] = []
    for (const l of opts.lines) {
      const p = pending[l.line_key]
      if (!p) continue
      const fd = new FormData()
      ctxFields(fd, ids)
      fd.append('line', lineInfo(l))
      fd.append('rows_json', rowsPayload(p.rows))
      if (p.replaceIds.length) fd.append('replace_ids', JSON.stringify(p.replaceIds))
      // 저장 전 주문(상담 전환)이면 상담 명단 줄은 주문 저장 때 이미 주문으로 넘어왔다 — 주문 쪽 그 줄을 이 내용으로 바꾼다
      if (p.file) fd.append('file', p.file)
      const res = await fetch('/api/orders-portal/rosters', { method: 'POST', body: fd })
      if (!res.ok) { const j = await res.json().catch(() => ({})); errs.push(`${labelOf(l)}: ${j.error ?? '저장 실패'}`) }
    }
    setPending({})
    return errs.length ? `배송명단 일부를 저장하지 못했습니다 — ${errs.join(' / ')}` : null
  }

  // 여러 품목 한 번에 올리기 (저장된 문서만) — 제품명으로 품목 줄 연결, 이 화면의 명단 전체 교체
  const uploadBulk = async (file: File): Promise<string> => {
    const fd = new FormData()
    ctxFields(fd)
    fd.append('file', file)
    const res = await fetch('/api/orders-portal/rosters', { method: 'POST', body: fd })
    const json = await res.json().catch(() => ({}))
    if (!res.ok) return json.error ?? '업로드 실패'
    await load()
    const parts = [`${json.row_count}줄 저장`]
    if (json.skipped) parts.push(`${json.skipped}줄 건너뜀`)
    if (json.unlinked) parts.push(`품목을 찾지 못한 줄 ${json.unlinked}개 — '미연결'에서 품목을 골라 주세요`)
    return `업로드 완료 — ${parts.join(' · ')}`
  }

  return {
    saved, loadKey, roster, rows, files, hint, loading, pending, load,
    openKey, setOpenKey, openUnlinked, setOpenUnlinked,
    lines: opts.lines, docSender: opts.docSender, disabled: !!opts.disabled,
    consultationId: opts.consultationId ?? null, orderId: opts.orderId ?? null,
    labelOf, rowsFor, movedFor, unlinked, fileFor, saveLine, parseFile, flush, uploadBulk,
  }
}
export type RosterState = ReturnType<typeof useRoster>

// 품목 줄 상태 — 칸 표시 · 요약 카드 공용
function lineStatus(r: RosterState, l: RosterLine): { tone: Tone | null; text: string; qty: number; count: number } {
  const rs = r.rowsFor(l.line_key)
  const qty = rs.reduce((s, x) => s + (x.quantity || 0), 0)
  if (rs.length) {
    const ship = SHIP_KINDS.has(l.order_kind ?? '지점')
    if (qty === l.quantity) return { tone: 'green', text: ship ? `배송지 ${rs.length}곳 · ${qty}개` : `명단 ${rs.length}명 · ${qty}개`, qty, count: rs.length }
    return { tone: 'amber', text: `명단 ${qty}개 / ${l.quantity}개`, qty, count: rs.length }
  }
  if (l.order_kind === '개별') return { tone: 'red', text: '명단 없음', qty: 0, count: 0 }
  return { tone: null, text: '기본 배송지', qty: 0, count: 0 }
}

// ── 품목 줄 버튼 (품목 표 안) ──────────────────────────────
export function RosterLineChip({ roster, line }: { roster: RosterState; line: RosterLine | null }) {
  if (!line || !line.item_name.trim()) return null
  const st = lineStatus(roster, line)
  const pend = !!roster.pending[line.line_key]
  return (
    <span className="inline-flex items-center gap-1.5 shrink-0">
      <span className="text-xs text-slate-600">배송명단</span>
      {st.tone ? <span className={badgeCls(st.tone)}>{st.text}</span> : <span className="text-xs text-slate-600">{st.text}</span>}
      {pend && <span className={badgeCls('blue')} title="문서를 저장할 때 함께 저장됩니다">저장 대기</span>}
      <button type="button" className={btnCls('secondary', 'sm')} onClick={() => roster.setOpenKey(line.line_key)}>
        {st.count ? '열기' : roster.disabled ? '보기' : '+ 명단'}
      </button>
    </span>
  )
}

// ── 요약 카드 + 명단 창 ───────────────────────────────────
export default function RosterCard({ roster, subject }: { roster: RosterState; subject?: string }) {
  const bulkRef = useRef<HTMLInputElement>(null)
  const [notice, setNotice] = useState<{ kind: 'ok' | 'err'; text: string } | null>(null)
  const [busy, setBusy] = useState(false)
  const lines = roster.lines
  const openLine = lines.find(l => l.line_key === roster.openKey) ?? null

  if (!roster.loadKey && !lines.length) return null
  if (!lines.length && !roster.rows.length) return null

  const btn = btnCls('secondary', 'sm')
  const onBulk = async (f: File) => {
    if (roster.rows.length && !(await confirmDialog(`이 화면의 배송명단(${roster.rows.length}줄)을 이 파일로 모두 바꿉니다. 품목별로 올린 명단도 사라집니다. 계속할까요?`))) return
    setBusy(true); setNotice(null)
    try {
      const msg = await roster.uploadBulk(f)
      setNotice({ kind: msg.startsWith('업로드 완료') ? 'ok' : 'err', text: msg })
    } finally { setBusy(false); if (bulkRef.current) bulkRef.current.value = '' }
  }
  const downloadAll = () => { if (roster.roster) window.open(`/api/orders-portal/rosters/${roster.roster.id}/download?kind=excel${roster.orderId ? `&order_id=${roster.orderId}` : ''}`, '_blank') }
  const totalRows = lines.reduce((s, l) => s + roster.rowsFor(l.line_key).length, 0)

  return (
    <div className="bg-white border border-slate-300 rounded-xl p-4 mt-3">
      <div className="flex items-center gap-2 flex-wrap mb-2">
        <div className="text-sm font-bold text-slate-900">
          배송명단 <span className="text-xs font-normal text-slate-600 ml-1">품목별 · 발주서 배송명단 시트와 같은 양식 · 품목 줄의 &lsquo;배송명단&rsquo; 버튼으로도 엽니다</span>
        </div>
        <div className="ml-auto flex gap-1.5 flex-wrap">
          <a href={`/api/orders-portal/rosters/template${roster.docSender ? `?sender=${encodeURIComponent(roster.docSender)}` : ''}`} className={btn}>양식 받기</a>
          {roster.roster && totalRows > 0 && <button type="button" className={btn} onClick={downloadAll}>명단 시트 받기 (전체)</button>}
          {roster.roster?.storage_path && (
            <button type="button" className={btn} title="여러 품목 한 번에 올린 원본"
              onClick={() => window.open(`/api/orders-portal/rosters/${roster.roster!.id}/download?kind=original`, '_blank')}>원본 받기</button>
          )}
          {roster.saved && !roster.disabled && (
            <>
              <input ref={bulkRef} type="file" accept=".xlsx,.xls,.csv" className="hidden"
                onChange={e => { const f = e.target.files?.[0]; if (f) onBulk(f) }} />
              <button type="button" className={btn} disabled={busy || !!roster.hint} onClick={() => bulkRef.current?.click()}
                title="제품명으로 품목을 찾아 연결합니다 — 이 화면의 명단을 모두 바꿉니다">여러 품목 한 번에 올리기</button>
            </>
          )}
        </div>
      </div>

      {roster.hint && <div className="mb-2 text-xs px-3 py-1.5 rounded-lg bg-amber-50 text-amber-800 border border-amber-200">{roster.hint}</div>}
      {notice && (
        <div className={`mb-2 text-xs px-3 py-1.5 rounded-lg border ${notice.kind === 'ok'
          ? 'bg-emerald-50 text-emerald-800 border-emerald-200' : 'bg-red-50 text-red-700 border-red-200'}`}>{notice.text}</div>
      )}
      {!roster.saved && Object.keys(roster.pending).length > 0 && (
        <div className="mb-2 text-xs px-3 py-1.5 rounded-lg bg-blue-50 text-blue-900 border border-blue-200">
          명단 {Object.keys(roster.pending).length}개 품목 — 문서를 저장할 때 함께 저장됩니다.
        </div>
      )}

      <table className="w-full text-xs">
        <thead>
          <tr>
            <th className="px-2 py-1 text-left">품목</th>
            <th className="px-2 py-1 text-left w-20">배송종류</th>
            <th className="px-2 py-1 text-left">배송지</th>
            <th className="px-2 py-1 text-right w-36">명단 수량 / 품목 수량</th>
            <th className="px-2 py-1 text-left">확인할 것</th>
            <th className="px-2 py-1 w-20" />
          </tr>
        </thead>
        <tbody>
          {lines.map(l => {
            const st = lineStatus(roster, l)
            const rs = roster.rowsFor(l.line_key)
            const noPhone = rs.filter(r => !r.phone).length
            const moved = roster.movedFor(l.line_key)
            return (
              <tr key={l.line_key} className="border-t border-slate-200">
                <td className="px-2 py-1.5 text-slate-900">{roster.labelOf(l)}</td>
                <td className="px-2 py-1.5 text-slate-700">{l.order_kind ?? '지점'}</td>
                <td className="px-2 py-1.5 text-slate-800">
                  {st.count ? (SHIP_KINDS.has(l.order_kind ?? '지점') ? `${st.count}곳` : `명단 ${st.count}명`) : st.text === '기본 배송지' ? '기본 배송지' : '-'}
                  {roster.pending[l.line_key] && <span className={`${badgeCls('blue')} ml-1`}>저장 대기</span>}
                </td>
                <td className="px-2 py-1.5 text-right tabular-nums text-slate-800">{st.count ? `${st.qty} / ${l.quantity}` : l.order_kind === '개별' ? `0 / ${l.quantity}` : '-'}</td>
                <td className="px-2 py-1.5">
                  <span className="inline-flex gap-1 flex-wrap">
                    {st.count > 0 && st.qty !== l.quantity && (
                      <span className={badgeCls('amber')}>{st.qty < l.quantity ? `${l.quantity - st.qty}개 모자람` : `${st.qty - l.quantity}개 넘침`}</span>
                    )}
                    {st.tone === 'red' && <span className={badgeCls('red')}>명단 없음</span>}
                    {noPhone > 0 && <span className={badgeCls('amber')}>연락처 없음 {noPhone}</span>}
                    {moved > 0 && <span className={badgeCls('gray')} title="상담에서 주문으로 넘어간 명단 줄 — 주문 상세에서 고칩니다">주문으로 넘어감 {moved}</span>}
                  </span>
                </td>
                <td className="px-2 py-1.5 text-right">
                  <button type="button" className={btn} onClick={() => roster.setOpenKey(l.line_key)}>
                    {st.count ? '열기' : roster.disabled ? '보기' : '+ 명단'}
                  </button>
                </td>
              </tr>
            )
          })}
          {roster.unlinked.length > 0 && (
            <tr className="border-t border-slate-200 bg-red-50/40">
              <td className="px-2 py-1.5 text-red-700 font-semibold" colSpan={5}>
                품목을 찾지 못한 명단 {roster.unlinked.length}줄 — 제품명이 품목과 다르거나 같은 상품이 여러 줄입니다. 품목을 골라 주세요.
              </td>
              <td className="px-2 py-1.5 text-right">
                <button type="button" className={btn} onClick={() => roster.setOpenUnlinked(true)}>미연결 보기</button>
              </td>
            </tr>
          )}
        </tbody>
      </table>
      <div className="mt-1.5 text-xs text-slate-600">
        명단이 있는 품목은 발주서 배송명단 시트에 명단 줄마다 한 행씩 들어갑니다. 명단이 없으면 지점 · 샘플은 기본 배송지, 개별은 빈 행(수기)입니다.
        발송인은 명단에 적힌 값 → 보내는분 명의 순서이고, 둘 다 없으면 주문시기가 상시인 품목은 다올커머스, 명절(27설 · 27추석 등) 품목은 빈칸으로 나갑니다.
      </div>

      {openLine && <LinePanel roster={roster} line={openLine} subject={subject} onClose={() => roster.setOpenKey(null)} />}
      {roster.openUnlinked && <UnlinkedPanel roster={roster} onClose={() => roster.setOpenUnlinked(false)} />}
    </div>
  )
}

// ── 품목 줄 명단 창 ───────────────────────────────────────
const PAGE = 50
function LinePanel({ roster, line, subject, onClose }: { roster: RosterState; line: RosterLine; subject?: string; onClose: () => void }) {
  const base = roster.rowsFor(line.line_key)
  const [rows, setRows] = useState<RRow[]>(() => base.map(r => ({ ...r })))
  const [dirty, setDirty] = useState(false)
  const [file, setFile] = useState<File | null>(null)
  const [busy, setBusy] = useState(false)
  const [notice, setNotice] = useState<{ kind: 'ok' | 'err'; text: string } | null>(null)
  const [search, setSearch] = useState('')
  const [noPhoneOnly, setNoPhoneOnly] = useState(false)
  const [page, setPage] = useState(0)
  const fileRef = useRef<HTMLInputElement>(null)
  const disabled = roster.disabled
  const ship = SHIP_KINDS.has(line.order_kind ?? '지점')
  const label = roster.labelOf(line)
  const moved = roster.movedFor(line.line_key)
  const savedFile = roster.fileFor(line.line_key)

  useEffect(() => { loadPostcode().catch(() => {}) }, [])

  const qty = rows.reduce((s, r) => s + (r.quantity || 0), 0)
  const noPhone = rows.filter(r => !r.phone).length
  const filtered = useMemo(() => {
    const q = normName(search)
    return rows.filter(r => (!noPhoneOnly || !r.phone)
      && (!q || normName([r.recipient_name, r.phone, r.addr1, r.addr2, r.memo, r.sender_name, r.sender_phone].join(' ')).includes(q)))
  }, [rows, search, noPhoneOnly])
  const pageCount = Math.max(1, Math.ceil(filtered.length / PAGE))
  const pageRows = filtered.slice(page * PAGE, page * PAGE + PAGE)
  useEffect(() => { setPage(0) }, [search, noPhoneOnly])

  const patch = (k: string, p: Partial<RRow>) => { setRows(rs => rs.map(r => (r._key === k ? { ...r, ...p } : r))); setDirty(true) }
  const addRow = () => {
    setRows(rs => [...rs, { ...blankRow(), quantity: rs.length ? 1 : Math.max(1, line.quantity) }])
    setDirty(true); setSearch(''); setNoPhoneOnly(false)
    setPage(Math.floor(rows.length / PAGE))
  }
  const removeRow = (k: string) => { setRows(rs => rs.filter(r => r._key !== k)); setDirty(true) }
  const searchAddr = (k: string) => {
    if (!window.daum?.Postcode) {
      loadPostcode().then(() => setNotice({ kind: 'ok', text: '주소 검색 준비가 끝났습니다. 다시 눌러주세요.' }))
        .catch(e => setNotice({ kind: 'err', text: e instanceof Error ? e.message : String(e) }))
      return
    }
    new window.daum.Postcode({
      oncomplete: d => {
        const extra = d.buildingName && d.apartment === 'Y' ? ` (${d.buildingName})` : ''
        patch(k, { zip: d.zonecode, addr1: (d.roadAddress || d.address) + extra })
      },
    }).open()
  }

  const close = async () => {
    if (dirty && !(await confirmDialog('저장하지 않은 수정이 있습니다. 닫으면 사라집니다. 닫을까요?'))) return
    onClose()
  }
  const save = async () => {
    const keep = rows.filter(r => t(r.recipient_name) || t(r.addr1) || t(r.phone))
    setBusy(true); setNotice(null)
    try {
      const err = await roster.saveLine(line, keep, file)
      if (err && !roster.saved) { setNotice({ kind: 'err', text: err }); return }
      if (err) { setNotice({ kind: err.includes('실패') ? 'err' : 'ok', text: err }); if (err.includes('실패')) return }
      setDirty(false); setFile(null)
      if (!roster.saved) { await alertDialog('명단을 잡아 두었습니다. 문서를 저장할 때 함께 저장됩니다.'); onClose(); return }
      onClose()
    } finally { setBusy(false) }
  }
  const upload = async (f: File) => {
    if (rows.length && !(await confirmDialog(`지금 명단(${rows.length}줄)을 이 파일로 바꿉니다. 직접 고친 내용도 사라집니다. 계속할까요?`))) {
      if (fileRef.current) fileRef.current.value = ''
      return
    }
    setBusy(true); setNotice(null)
    try {
      const r = await roster.parseFile(line, f)
      if ('error' in r) { setNotice({ kind: 'err', text: r.error }); return }
      setRows(r.rows); setFile(f); setDirty(true); setPage(0)
      setNotice({ kind: 'ok', text: `${r.note} — 확인 후 [저장]을 누르세요.` })
    } finally { setBusy(false); if (fileRef.current) fileRef.current.value = '' }
  }
  const tplHref = `/api/orders-portal/rosters/template?item=${encodeURIComponent(label)}&qty=${line.quantity}&kind=${encodeURIComponent(line.order_kind ?? '지점')}${roster.docSender ? `&sender=${encodeURIComponent(roster.docSender)}` : ''}${line.order_season ? `&season=${encodeURIComponent(line.order_season)}` : ''}`
  const senderDefault = roster.docSender || rosterFallbackSender(line.order_season)   // 명의가 없으면 주문시기로 — 상시 = 다올커머스, 명절 = 빈칸 (2026-12-11)
  const cell = `w-full border rounded-md px-1.5 py-1 text-xs ${disabled ? 'border-slate-300 bg-slate-100' : 'border-slate-400 bg-white'}`

  return (
    <div className="fixed inset-0 z-50 flex justify-end" onMouseDown={e => { if (e.target === e.currentTarget) close() }}>
      <div className="absolute inset-0 bg-slate-900/30" />
      <div className="relative h-full w-full md:w-[min(100vw-2rem,80rem)] bg-white shadow-2xl flex flex-col border-l-4 border-slate-900">
        <div className="px-4 py-3 border-b border-slate-300 flex items-center gap-2 flex-wrap">
          <div className="text-sm font-bold text-slate-900">
            배송명단 — {label}
            <span className="text-xs font-normal text-slate-600 ml-2">{line.order_kind ?? '지점'} · 품목 수량 {line.quantity}{subject ? ` · ${subject}` : ''}</span>
          </div>
          <div className="ml-auto flex gap-1.5 flex-wrap">
            <a href={tplHref} className={btnCls('secondary', 'sm')}>양식 받기</a>
            {!disabled && (
              <>
                <input ref={fileRef} type="file" accept=".xlsx,.xls,.csv" className="hidden"
                  onChange={e => { const f = e.target.files?.[0]; if (f) upload(f) }} />
                <button type="button" className={btnCls('secondary', 'sm')} disabled={busy} onClick={() => fileRef.current?.click()}>파일 올리기</button>
                <button type="button" className={btnCls('secondary', 'sm')} onClick={addRow}>+ 직접 추가</button>
              </>
            )}
            {roster.roster && roster.saved && base.length > 0 && !dirty && (
              <button type="button" className={btnCls('secondary', 'sm')}
                onClick={() => window.open(`/api/orders-portal/rosters/${roster.roster!.id}/download?kind=excel&line_key=${line.line_key}${roster.orderId ? `&order_id=${roster.orderId}` : ''}`, '_blank')}>
                명단 시트 받기</button>
            )}
            {!disabled && <button type="button" className={btnCls('primary', 'sm')} onClick={save} disabled={busy || !dirty}>저장</button>}
            <button type="button" className={btnCls('secondary', 'sm')} onClick={close}>닫기</button>
          </div>
        </div>

        {savedFile && !file && (
          <div className="px-4 py-1.5 bg-emerald-50 border-b border-emerald-100 text-xs text-emerald-800 flex items-center gap-2 flex-wrap">
            올린 파일 — <b>{savedFile.file_name}</b> ({fmtTime(savedFile.created_at)}{savedFile.uploader_name ? `, ${savedFile.uploader_name}` : ''}) · 원본 보관
            <button type="button" className={`${btnCls('secondary', 'sm')} ml-auto`}
              onClick={() => window.open(`/api/orders-portal/rosters/${roster.roster!.id}/download?kind=original&file_id=${savedFile.id}`, '_blank')}>원본 받기</button>
          </div>
        )}
        {ship && (
          <div className="px-4 py-1.5 bg-blue-50 border-b border-blue-100 text-xs text-blue-900">
            {line.order_kind ?? '지점'} 품목 — 명단이 있으면 발송 정보의 기본 배송지 대신 이 주소로 나갑니다. 줄을 모두 지우고 저장하면 다시 기본 배송지로 돌아갑니다. 판매가는 그대로입니다.
          </div>
        )}
        {moved > 0 && (
          <div className="px-4 py-1.5 bg-slate-50 border-b border-slate-200 text-xs text-slate-700">
            이 품목의 명단 {moved}줄은 이미 주문으로 넘어갔습니다 — 주문 상세에서 고칩니다. 여기서는 아직 넘어가지 않은 줄만 보입니다.
          </div>
        )}
        {notice && (
          <div className={`px-4 py-1.5 text-xs border-b ${notice.kind === 'ok' ? 'bg-emerald-50 text-emerald-800 border-emerald-100' : 'bg-red-50 text-red-700 border-red-100'}`}>{notice.text}</div>
        )}

        <div className="px-4 py-2 border-b border-slate-200 bg-slate-50 flex items-center gap-2 flex-wrap text-xs text-slate-700">
          <span>{ship ? '배송지' : '수령인'} <b className="text-slate-900 text-sm">{rows.length}</b>{ship ? '곳' : '명'}</span>
          <span>명단 수량 <b className="text-slate-900 text-sm">{qty}</b> / 품목 수량 <b className="text-slate-900 text-sm">{line.quantity}</b>
            {rows.length > 0 && (qty === line.quantity
              ? <span className={`${badgeCls('green')} ml-1.5`}>맞음</span>
              : <span className={`${badgeCls('amber')} ml-1.5`}>{qty < line.quantity ? `${line.quantity - qty}개 모자람` : `${qty - line.quantity}개 넘침`}</span>)}
          </span>
          <button type="button" onClick={() => setNoPhoneOnly(v => !v)}
            className={`${badgeCls(noPhone ? 'amber' : 'gray')} ${noPhoneOnly ? 'ring-2 ring-slate-900' : ''}`}>연락처 없음 {noPhone}</button>
          <input value={search} onChange={e => setSearch(e.target.value)} placeholder="수령인 · 연락처 · 주소 검색"
            className="ml-auto w-64 border border-slate-400 rounded-md px-2 py-1 text-xs bg-white" />
        </div>

        <div className="flex-1 overflow-auto">
          <table className="w-full text-xs min-w-[70rem]">
            <thead className="sticky top-0 z-10">
              <tr>
                <th className="px-1.5 py-1.5 text-center w-10">NO.</th>
                <th className="px-1.5 py-1.5 text-left w-36" title="비우면 보내는분 명의 — 그것도 없으면 주문시기 상시 = 다올커머스, 명절 = 빈칸">발송인</th>
                <th className="px-1.5 py-1.5 text-left w-32" title="비우면 발송인이 있을 때 회사 대표번호(031-922-4582), 발송인이 없으면 빈칸">발송인 연락처</th>
                <th className="px-1.5 py-1.5 text-left w-40">수령인</th>
                <th className="px-1.5 py-1.5 text-left">주소</th>
                <th className="px-1.5 py-1.5 text-left w-40">상세주소</th>
                <th className="px-1.5 py-1.5 text-left w-32">연락처</th>
                <th className="px-1.5 py-1.5 text-right w-16">수량</th>
                <th className="px-1.5 py-1.5 text-left w-40">배송메모</th>
                <th className="w-10" />
              </tr>
            </thead>
            <tbody>
              {pageRows.map(r => {
                const idx = rows.indexOf(r) + 1
                return (
                  <tr key={r._key} className="border-t border-slate-200">
                    <td className="px-1.5 py-1 text-center text-slate-600">{idx}</td>
                    <td className="px-1.5 py-1">
                      <input className={cell} disabled={disabled} value={r.sender_name ?? ''} placeholder={senderDefault}
                        onChange={e => patch(r._key, { sender_name: t(e.target.value) })} />
                    </td>
                    {/* 발송인 연락처 (714, 2026-12-22) — 비우면 발송인이 있을 때 회사 대표번호 */}
                    <td className="px-1.5 py-1">
                      <input className={cell} disabled={disabled} value={r.sender_phone ?? ''}
                        placeholder={(r.sender_name ?? senderDefault) ? ROSTER_COMPANY_TEL : ''}
                        onChange={e => patch(r._key, { sender_phone: t(e.target.value) })} />
                    </td>
                    <td className="px-1.5 py-1"><input className={cell} disabled={disabled} value={r.recipient_name ?? ''} onChange={e => patch(r._key, { recipient_name: t(e.target.value) })} /></td>
                    <td className="px-1.5 py-1">
                      <div className="flex gap-1">
                        <input className={cell} disabled={disabled} value={r.addr1 ?? ''} onChange={e => patch(r._key, { addr1: t(e.target.value) })} />
                        {!disabled && <button type="button" className={btnCls('secondary', 'sm')} onClick={() => searchAddr(r._key)}>주소 검색</button>}
                      </div>
                    </td>
                    <td className="px-1.5 py-1"><input className={cell} disabled={disabled} value={r.addr2 ?? ''} onChange={e => patch(r._key, { addr2: t(e.target.value) })} /></td>
                    <td className="px-1.5 py-1"><input className={cell} disabled={disabled} value={r.phone ?? ''} placeholder="010-" onChange={e => patch(r._key, { phone: t(e.target.value) })} /></td>
                    <td className="px-1.5 py-1"><input type="number" min={1} className={`${cell} text-right`} disabled={disabled} value={r.quantity}
                      onChange={e => patch(r._key, { quantity: Math.max(1, Math.round(Number(e.target.value) || 1)) })} /></td>
                    <td className="px-1.5 py-1"><input className={cell} disabled={disabled} value={r.memo ?? ''} onChange={e => patch(r._key, { memo: t(e.target.value) })} /></td>
                    <td className="px-1 py-1 text-center">
                      {!disabled && <button type="button" className="text-red-700 hover:text-red-900 text-xs" onClick={() => removeRow(r._key)}>삭제</button>}
                    </td>
                  </tr>
                )
              })}
              {!pageRows.length && (
                <tr><td colSpan={10} className="px-3 py-8 text-center text-xs text-slate-600">
                  {search || noPhoneOnly ? '조건에 맞는 줄이 없습니다.'
                    : disabled ? '명단이 없습니다.'
                    : <>명단이 없습니다. <b>양식 받기</b>로 받은 파일에 적어 <b>파일 올리기</b> 하거나, 주소가 몇 곳뿐이면 <b>+ 직접 추가</b>로 적으세요.</>}
                </td></tr>
              )}
            </tbody>
          </table>
        </div>

        <div className="px-4 py-2 border-t border-slate-300 flex items-center gap-2 text-xs text-slate-600 flex-wrap">
          <span>{search || noPhoneOnly ? `걸러 보는 중 — ${filtered.length}줄` : `${rows.length}줄`}</span>
          {pageCount > 1 && (
            <span className="flex items-center gap-1.5">
              <button type="button" className={btnCls('secondary', 'sm')} disabled={page === 0} onClick={() => setPage(p => p - 1)}>이전</button>
              <span>{page * PAGE + 1}~{Math.min(filtered.length, (page + 1) * PAGE)} / {filtered.length}</span>
              <button type="button" className={btnCls('secondary', 'sm')} disabled={page >= pageCount - 1} onClick={() => setPage(p => p + 1)}>다음</button>
            </span>
          )}
          <span className="ml-auto">
            {roster.saved ? '저장은 이 창의 [저장]으로 바로 반영됩니다(문서 저장과 별개).' : '저장 전 문서 — [저장]하면 잡아 두었다가 문서를 저장할 때 함께 저장됩니다.'}
            {' '}발송인을 비우면 {senderDefault ? `${senderDefault}(으)로` : '빈칸으로'} 나갑니다. 우편번호는 주소 앞에 붙이지 않습니다.
          </span>
        </div>
      </div>
    </div>
  )
}

// ── 미연결 줄 창 — 품목을 골라 붙이거나 지운다 (저장된 문서만) ─────────────
function UnlinkedPanel({ roster, onClose }: { roster: RosterState; onClose: () => void }) {
  const [pick, setPick] = useState<Record<string, string>>({})
  const [del, setDel] = useState<Set<string>>(new Set())
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState<string | null>(null)
  const rows = roster.unlinked
  const dirty = Object.keys(pick).length + del.size

  const save = async () => {
    if (!roster.roster) return
    setBusy(true); setErr(null)
    try {
      const upd = rows.filter(r => r.id && pick[r._key] && !del.has(r._key)).map(r => {
        const l = roster.lines.find(x => x.line_key === pick[r._key])!
        return {
          id: r.id, seq: r.seq, recipient_name: r.recipient_name, phone: r.phone, zip: r.zip, addr1: r.addr1, addr2: r.addr2,
          item_name_raw: r.item_name_raw, line_key: l.line_key, item_name: l.item_name, product_id: l.product_id, item_code: l.item_code,
          quantity: r.quantity, memo: r.memo, sender_name: r.sender_name ?? null, sender_phone: r.sender_phone ?? null,
        }
      })
      const res = await fetch(`/api/orders-portal/rosters/${roster.roster.id}`, {
        method: 'PATCH', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ rows: upd, deleted: rows.filter(r => r.id && del.has(r._key)).map(r => r.id), order_id: roster.orderId }),
      })
      const json = await res.json().catch(() => ({}))
      if (!res.ok) { setErr(json.error ?? '저장 실패'); return }
      await roster.load()
      onClose()
    } finally { setBusy(false) }
  }

  return (
    <div className="fixed inset-0 z-50 flex justify-end" onMouseDown={e => { if (e.target === e.currentTarget) onClose() }}>
      <div className="absolute inset-0 bg-slate-900/30" />
      <div className="relative h-full w-full md:w-[min(100vw-2rem,64rem)] bg-white shadow-2xl flex flex-col border-l-4 border-slate-900">
        <div className="px-4 py-3 border-b border-slate-300 flex items-center gap-2 flex-wrap">
          <div className="text-sm font-bold text-slate-900">품목을 찾지 못한 명단 <span className="text-xs font-normal text-slate-600 ml-1">{rows.length}줄</span></div>
          <div className="ml-auto flex gap-1.5">
            {!roster.disabled && <button type="button" className={btnCls('primary', 'sm')} onClick={save} disabled={busy || !dirty}>저장</button>}
            <button type="button" className={btnCls('secondary', 'sm')} onClick={onClose}>닫기</button>
          </div>
        </div>
        {err && <div className="px-4 py-1.5 text-xs bg-red-50 text-red-700 border-b border-red-100">{err}</div>}
        <div className="flex-1 overflow-auto">
          <table className="w-full text-xs">
            <thead className="sticky top-0 z-10">
              <tr>
                <th className="px-2 py-1.5 text-left">수령인</th>
                <th className="px-2 py-1.5 text-left">주소</th>
                <th className="px-2 py-1.5 text-left">명단의 제품명</th>
                <th className="px-2 py-1.5 text-right w-14">수량</th>
                <th className="px-2 py-1.5 text-left w-64">붙일 품목</th>
                <th className="w-14" />
              </tr>
            </thead>
            <tbody>
              {rows.map(r => (
                <tr key={r._key} className={`border-t border-slate-200 ${del.has(r._key) ? 'opacity-50 line-through' : ''}`}>
                  <td className="px-2 py-1 text-slate-900">{r.recipient_name ?? '(수령인 없음)'}</td>
                  <td className="px-2 py-1 text-slate-800">{rosterAddr(r)}</td>
                  <td className="px-2 py-1 text-red-700">{r.item_name_raw ?? r.item_name ?? '(빈칸)'}</td>
                  <td className="px-2 py-1 text-right tabular-nums">{r.quantity}</td>
                  <td className="px-2 py-1">
                    <select className="w-full border border-slate-400 rounded-md px-1.5 py-1 text-xs bg-blue-50" disabled={roster.disabled}
                      value={pick[r._key] ?? ''} onChange={e => setPick(p => { const n = { ...p }; if (e.target.value) n[r._key] = e.target.value; else delete n[r._key]; return n })}>
                      <option value="">품목 선택</option>
                      {roster.lines.map(l => <option key={l.line_key} value={l.line_key}>{roster.labelOf(l)} ({l.order_kind ?? '지점'})</option>)}
                    </select>
                  </td>
                  <td className="px-2 py-1 text-center">
                    {!roster.disabled && (
                      <button type="button" className="text-red-700 text-xs" onClick={() => setDel(s => { const n = new Set(s); if (n.has(r._key)) n.delete(r._key); else n.add(r._key); return n })}>
                        {del.has(r._key) ? '되살리기' : '삭제'}
                      </button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  )
}
