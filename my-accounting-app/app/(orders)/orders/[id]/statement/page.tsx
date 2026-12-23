'use client'

// 거래명세서 발행 (2026-12-07 사용자 결정 — 시안 docs/mockups/거래명세서_발행_시안.html, 520)
// 1 내용 확인 · 조정(품명 · 수량 · 단가, 줄 추가 · 삭제 · 합치기, 단가 조정) → 2 내려받기 → 3 첨부 → 4 메일 발송.
// 조정은 거래명세서 발행본에만 저장 — 원본 주문 · 매출 · 미수 · 발주서는 그대로. 합계가 주문 금액과 같을 때(차이 0원)만 내려받기 · 발송.
// 권한: 영업 · 주문 수정(1차 결제 기록과 같은 기준), 취소 주문 불가. 원래 품명은 화면에만 표시(파일에는 바뀐 품명만).
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useParams } from 'next/navigation'
import Link from 'next/link'
import { btnCls, fieldBox, fieldCls, labelCls } from '@/components/ui/kit'
import AttachmentBox from '@/components/attachments/AttachmentBox'
import { ComboFree } from '../../form-shared'
import { EXEMPT_SUGGESTIONS, isExempt, lineTotal, planUnitCap, recalc, type CapPart, type StatementLine, type StatementTax } from '@/lib/statement-adjust'
import { Modal } from '@/components/ui/modal'

import { confirmDialog } from '@/components/ui/confirm-dialog'
type Line = StatementLine & { uid: number }
interface SendRow {
  id: string; total_amount: number; adjusted: boolean; to_email: string; cc: string | null; subject: string
  attachment_names: string[]; sent_at: string; sent_by_name: string | null
  file_name?: string | null   // 자동 첨부 파일 이름(여럿이면 쉼표) · NULL = 자동 첨부 없음(첨부 파일만 보냄)
}
interface Data {
  order: { id: string; order_no: string | null; order_date: string | null; bank_name: string | null; branch_name: string | null; manager_name: string | null; contact_phone: string | null; invoice_email: string | null; canceled: boolean }
  base_lines: StatementLine[]
  total: number
  draft_lines: StatementLine[] | null
  sends: SendRow[]
  exempt_names?: { name: string; count: number }[]   // 이전에 면세로 보낸 품명(모든 주문 발송 이력) — 면세 추천 창
  can_edit: boolean
  smtp_ready: boolean
  mail_from?: string | null   // 보내는 주소 — 매출처 메일 계정(daol45)
  me_name: string | null
  migration_pending: boolean
  migration_hint: string | null
}

const won = (n: number) => Math.round(n).toLocaleString('ko-KR')
const price = (n: number) => (Number.isInteger(n) ? n : Math.round(n * 100) / 100).toLocaleString('ko-KR', { maximumFractionDigits: 2 })
const toNum = (s: string) => { const n = Number(String(s).replace(/[^\d.-]/g, '')); return Number.isFinite(n) ? n : 0 }
const kst = (iso: string) => new Date(iso).toLocaleString('sv-SE', { timeZone: 'Asia/Seoul' }).slice(0, 16)

export default function StatementPage() {
  const { id } = useParams<{ id: string }>()
  const [data, setData] = useState<Data | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const [lines, setLines] = useState<Line[]>([])
  const [sel, setSel] = useState<Set<number>>(new Set())
  const [products, setProducts] = useState<{ id: string; label: string; sub?: string; sale: number; soldout: boolean; fee: boolean }[]>([])
  // 단가 조정 창 — name = 추천 품목에서 고른 품명(품명만 바뀌고 단가 · 수량은 조정 결과 그대로, 2026-12-07)
  const [capFor, setCapFor] = useState<{ uid: number; cap: string; pick: 'one' | 'split'; name?: string | null } | null>(null)
  const [exemptFor, setExemptFor] = useState<number | null>(null)   // 면세로 바꾼 줄 — 면세 품명 추천 창
  const [mail, setMail] = useState({ to: '', cc: '', subject: '', body: '' })
  // 자동 첨부 — PDF(기본) · 엑셀 · 둘 다 · 없음(3단계 첨부 파일만) (2026-12-08 사용자 확인)
  const [attach, setAttach] = useState<'pdf' | 'xlsx' | 'both' | 'none'>('pdf')
  const [busy, setBusy] = useState(false)
  const [saveState, setSaveState] = useState<'idle' | 'saving' | 'saved' | 'error'>('idle')
  const uidRef = useRef(1)
  const loaded = useRef(false)
  const strip = (ls: Line[]): StatementLine[] => ls.map(l => { const o: Partial<Line> = { ...l }; delete o.uid; return o as StatementLine })
  const withUid = (ls: StatementLine[]): Line[] => ls.map(l => ({ ...l, uid: uidRef.current++ }))

  const load = useCallback(async () => {
    const res = await fetch(`/api/orders-portal/orders/${id}/statement/data`, { cache: 'no-store' })
    const json = await res.json().catch(() => ({}))
    if (!res.ok) { setError(json.error ?? '불러오지 못했습니다.'); return }
    const d = json as Data
    setData(d)
    if (!loaded.current) {
      loaded.current = true
      setLines(withUid(d.draft_lines?.length ? d.draft_lines : d.base_lines))
      const place = [d.order.bank_name, d.order.branch_name].filter(Boolean).join(' ')
      setMail({
        to: d.order.invoice_email ?? '',
        cc: '',
        subject: `[다올커머스] 거래명세서 송부 — ${place}${d.order.order_date ? ` (${d.order.order_date})` : ''}`,
        body: `안녕하세요, 다올커머스${d.me_name ? ` ${d.me_name}` : ''}입니다.\n요청하신 거래명세서를 보내드립니다. 첨부 파일을 확인 부탁드립니다.\n감사합니다.`,
      })
    }
  }, [id])
  useEffect(() => { load() }, [load])
  useEffect(() => {
    fetch('/api/orders-portal/products').then(r => r.json()).then(j => {
      setProducts(((j.products ?? []) as { id: string; item_name: string; item_code: string | null; is_active: boolean; sale_price: number | null; is_soldout?: boolean; is_shipping?: boolean }[])
        .filter(p => p.is_active).map(p => ({
          id: p.id, label: p.item_name, sub: p.item_code ?? undefined,
          sale: Number(p.sale_price ?? 0) || 0, soldout: !!p.is_soldout, fee: !!p.is_shipping,
        })))
    }).catch(() => {})
  }, [])

  const canEdit = !!data?.can_edit
  const total = useMemo(() => lineTotal(lines), [lines])
  const diff = data ? Math.round(total) - Math.round(data.total) : 0
  // 부가세 — 과세 줄만(합계 − 합계 ÷ 1.1), 면세 줄은 0 (엑셀과 같은 계산)
  const vatSum = useMemo(() => lines.reduce((s, l) => s + (isExempt(l) ? 0 : l.amount - l.amount / 1.1), 0), [lines])
  const exemptCount = lines.filter(isExempt).length
  const selLines = lines.filter(l => sel.has(l.uid))
  const selMixed = selLines.length > 1 && selLines.some(isExempt) && selLines.some(l => !isExempt(l))
  const ok = !!data && diff === 0 && lines.length > 0 && lines.every(l => l.item_name.trim() && l.quantity > 0)

  // 작업 중 내용 자동 저장 (1초 뒤)
  const firstSave = useRef(true)
  useEffect(() => {
    if (!data || !canEdit || data.migration_pending) return
    if (firstSave.current) { firstSave.current = false; return }
    setSaveState('saving')
    const t = setTimeout(async () => {
      const res = await fetch(`/api/orders-portal/orders/${id}/statement/data`, {
        method: 'PUT', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ lines: strip(lines) }),
      })
      setSaveState(res.ok ? 'saved' : 'error')
    }, 1000)
    return () => clearTimeout(t)
  }, [lines, data, canEdit, id])

  const patch = (uid: number, p: Partial<StatementLine>, reprice = false) =>
    setLines(prev => prev.map(l => (l.uid === uid ? (reprice ? { ...recalc({ ...l, ...p }), uid } : { ...l, ...p }) : l)))
  const addLine = () => setLines(prev => [...prev, { uid: uidRef.current++, item_name: '', orig_name: null, quantity: 1, unit_price: 0, amount: 0, memo: null, tax: 'taxable' }])
  const setAllTax = (tax: StatementTax) => setLines(prev => prev.map(l => ({ ...l, tax })))
  const removeLine = (uid: number) => { setLines(prev => prev.filter(l => l.uid !== uid)); setSel(s => { const n = new Set(s); n.delete(uid); return n }) }
  const toggle = (uid: number) => setSel(s => { const n = new Set(s); if (n.has(uid)) n.delete(uid); else n.add(uid); return n })
  const merge = () => {
    const picked = lines.filter(l => sel.has(l.uid))
    if (picked.length < 2) return
    if (selMixed) return   // 과세 · 면세를 한 줄로 합치면 부가세가 틀어진다 — 같은 구분끼리만
    const amount = picked.reduce((s, l) => s + l.amount, 0)
    const origs = Array.from(new Set(picked.map(l => l.orig_name || l.item_name).filter(Boolean)))
    const merged: Line = {
      uid: uidRef.current++, item_name: picked[0].item_name, orig_name: `${origs.join(' · ')} (합침)`,
      quantity: 1, unit_price: amount, amount, memo: null, tax: picked[0].tax ?? 'taxable',
    }
    const at = lines.findIndex(l => sel.has(l.uid))
    setLines(prev => { const rest = prev.filter(l => !sel.has(l.uid)); rest.splice(at, 0, merged); return rest })
    setSel(new Set())
  }
  const reset = async () => {
    if (!data || !(await confirmDialog('조정한 내용을 지우고 주문 내용으로 되돌릴까요?'))) return
    setLines(withUid(data.base_lines)); setSel(new Set())
    if (canEdit) await fetch(`/api/orders-portal/orders/${id}/statement/data`, { method: 'DELETE' })
  }

  const capLine = capFor ? lines.find(l => l.uid === capFor.uid) ?? null : null
  const plan = capLine && capFor ? planUnitCap(capLine.amount, toNum(capFor.cap)) : null
  // 가까운 판매가 품목(원가표 판매가만, 매입처 없음 — 2026-12-07 사용자 결정): 조정 결과 단가(두 줄이면 큰 쪽)에 가까운 순 5개. 비용 품목 제외
  const capParts: CapPart[] = plan ? (capFor?.pick === 'one' && plan.one ? [plan.one] : plan.split) : []
  const capTarget = capParts.length ? Math.max(...capParts.map(p => p.unit_price)) : 0
  const nearProducts = useMemo(() => {
    if (!capTarget) return []
    const seen = new Set<string>()
    return products.filter(p => p.sale > 0 && !p.fee)
      .map(p => ({ ...p, diff: p.sale - capTarget }))
      .sort((a, b) => Math.abs(a.diff) - Math.abs(b.diff) || a.label.localeCompare(b.label, 'ko'))
      .filter(p => { if (seen.has(p.label)) return false; seen.add(p.label); return true })
      .slice(0, 5)
  }, [products, capTarget])
  const applyCap = () => {
    if (!capLine || !plan || !capFor) return
    const parts: CapPart[] = capParts
    const newName = capFor.name?.trim() || capLine.item_name
    const repl: Line[] = parts.map((p, i) => ({
      uid: uidRef.current++, item_name: newName,
      orig_name: capLine.orig_name ?? (newName !== capLine.item_name ? capLine.item_name : null),
      quantity: p.quantity, unit_price: p.unit_price, amount: p.unit_price * p.quantity, memo: i === 0 ? capLine.memo : null, tax: capLine.tax ?? 'taxable',
    }))
    setLines(prev => prev.flatMap(l => (l.uid === capLine.uid ? repl : [l])))
    setCapFor(null)
  }

  const payload = () => strip(lines)
  const download = async (format: 'xlsx' | 'pdf') => {
    setError(null); setBusy(true)
    const res = await fetch(`/api/orders-portal/orders/${id}/statement/file`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ lines: payload(), format }),
    })
    setBusy(false)
    if (!res.ok) { const j = await res.json().catch(() => ({})); setError(j.error ?? '내려받지 못했습니다.'); return }
    const cd = res.headers.get('Content-Disposition') ?? ''
    const m = /filename\*=UTF-8''([^;]+)/.exec(cd)
    const a = document.createElement('a')
    a.href = URL.createObjectURL(await res.blob())
    a.download = m ? decodeURIComponent(m[1]) : `거래명세서.${format}`
    a.click()
    URL.revokeObjectURL(a.href)
  }
  const send = async () => {
    if (!(await confirmDialog(`${mail.to}(으)로 거래명세서를 보낼까요?${attach === 'none' ? ' (자동 첨부 없이 3단계 첨부 파일만)' : ''}`))) return
    setError(null); setNotice(null); setBusy(true)
    const res = await fetch(`/api/orders-portal/orders/${id}/statement/send`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ lines: payload(), ...mail, attach }),
    })
    const j = await res.json().catch(() => ({}))
    setBusy(false)
    if (!res.ok) { setError(j.error ?? '보내지 못했습니다.'); return }
    setNotice(j.warning ?? '거래명세서를 보냈습니다.')
    load()
  }

  if (error && !data) return <div className="p-6 text-red-700">{error}</div>
  if (!data) return <div className="p-6 text-slate-500">불러오는 중...</div>
  const place = [data.order.bank_name, data.order.branch_name].filter(Boolean).join(' ')
  const step = (no: number, title: string, sub?: string) => (
    <div className="flex items-center gap-2 mb-3">
      <span className="inline-flex w-6 h-6 rounded-full bg-slate-900 text-white text-xs font-bold items-center justify-center">{no}</span>
      <span className="text-sm font-bold text-slate-900">{title}</span>
      {sub && <span className="text-xs text-slate-500">{sub}</span>}
    </div>
  )

  return (
    <div>
      <div className="flex items-center gap-3 flex-wrap">
        <Link href={`/orders/${id}`} className="text-sm text-slate-600 hover:text-slate-900">← 주문 상세{data.order.order_no ? ` (${data.order.order_no})` : ''}</Link>
        <h1 className="text-2xl font-bold text-slate-900">거래명세서 발행</h1>
        <span className="text-sm text-slate-600">{place}{data.order.manager_name ? ` · ${data.order.manager_name}` : ''} · 주문 금액 {won(data.total)}원</span>
        <span className="ml-auto inline-flex items-center gap-1.5">
          <span className="text-xs text-slate-600">주문 그대로 바로 내려받기</span>
          <a href={`/api/orders-portal/orders/${id}/statement?format=pdf`} className={btnCls('secondary', 'md')}>PDF</a>
          <a href={`/api/orders-portal/orders/${id}/statement`} className={btnCls('secondary', 'md')}>엑셀</a>
        </span>
      </div>

      {data.migration_pending && <div className="mt-3 px-4 py-2.5 bg-amber-50 text-amber-800 text-sm rounded-lg">{data.migration_hint} 조정 내용 저장 · 발송 기록은 그 뒤에 됩니다.</div>}
      {data.order.canceled && <div className="mt-3 px-4 py-2.5 bg-red-50 text-red-700 text-sm rounded-lg">취소된 주문입니다 — 거래명세서를 조정 · 발송할 수 없습니다(주문 그대로 내려받기만).</div>}
      {!data.order.canceled && !canEdit && <div className="mt-3 px-4 py-2.5 bg-slate-100 text-slate-700 text-sm rounded-lg">보기 전용 — 조정 · 발송은 영업 · 주문 수정 권한이 필요합니다(마스터 계정에 요청).</div>}
      {error && <div className="mt-3 px-4 py-2.5 bg-red-50 text-red-700 text-sm rounded-lg">{error}</div>}
      {notice && <div className="mt-3 px-4 py-2.5 bg-emerald-50 text-emerald-700 text-sm rounded-lg">{notice}</div>}

      {/* 1. 내용 확인 · 조정 */}
      <div className="bg-white border border-slate-300 rounded-xl p-4 mt-4 overflow-x-auto">
        {step(1, '내용 확인 · 조정', '품명 · 수량 · 단가를 고치고 줄을 추가 · 삭제 · 합칠 수 있습니다')}
        <table className="w-full text-sm min-w-[62rem]">
          <thead>
            <tr className="text-xs">
              <th className="py-2 px-2 w-8" />
              <th className="py-2 px-2 w-10 text-left">NO</th>
              <th className="py-2 px-2 text-left">품명 <span className="font-normal text-slate-500">(품목 관리에서 검색 · 직접 입력)</span></th>
              <th className="py-2 px-2 w-24 text-right">수량</th>
              <th className="py-2 px-2 w-32 text-right">단가 (VAT 포함)</th>
              <th className="py-2 px-2 w-32 text-right">금액</th>
              <th className="py-2 px-2 w-24 text-left">과세 구분</th>
              <th className="py-2 px-2 w-40 text-left">비고</th>
              <th className="py-2 px-2 w-44" />
            </tr>
          </thead>
          <tbody>
            {lines.map((l, i) => (
              <tr key={l.uid} className={`border-b border-slate-200 align-middle ${sel.has(l.uid) ? 'bg-blue-50/50' : ''}`}>
                <td className="py-2 px-2"><input type="checkbox" checked={sel.has(l.uid)} disabled={!canEdit} onChange={() => toggle(l.uid)} className="mt-2" /></td>
                <td className="py-2 px-2 pt-3.5 text-slate-600">{i + 1}</td>
                <td className="py-2 px-2">
                  {canEdit
                    ? <ComboFree text={l.item_name} selectedId={null} options={products} placeholder="품명 — 품목 관리에서 검색 또는 직접 입력" searchSub
                        onChange={p => patch(l.uid, { item_name: p.text })} />
                    : <div className="pt-1.5">{l.item_name}</div>}
                  {l.orig_name && l.orig_name !== l.item_name && (
                    <div className="text-xs text-slate-500 mt-0.5">원래 품명: {l.orig_name} (화면에만 표시)</div>
                  )}
                </td>
                <td className="py-2 px-2">
                  <input value={l.quantity ? l.quantity.toLocaleString('ko-KR') : ''} disabled={!canEdit} inputMode="numeric"
                    onChange={e => patch(l.uid, { quantity: Math.max(0, Math.round(toNum(e.target.value))) }, true)} className={fieldCls('free', 'md', 'text-right tabular-nums')} />
                </td>
                <td className="py-2 px-2">
                  <input value={l.unit_price ? price(l.unit_price) : ''} disabled={!canEdit} inputMode="decimal"
                    onChange={e => patch(l.uid, { unit_price: Math.max(0, toNum(e.target.value)) }, true)} className={fieldCls('free', 'md', 'text-right tabular-nums')} />
                </td>
                <td className="py-2 px-2 pt-3.5 text-right tabular-nums font-semibold">{won(l.amount)}</td>
                <td className="py-2 px-2">
                  <select value={isExempt(l) ? 'exempt' : 'taxable'} disabled={!canEdit}
                    onChange={e => {
                      const tax = e.target.value as StatementTax
                      patch(l.uid, { tax })
                      if (tax === 'exempt') setExemptFor(l.uid)   // 면세로 바꾸면 면세 품명 추천 창 (2026-12-07)
                    }}
                    className={fieldCls('free', 'md', isExempt(l) ? 'font-semibold' : '')}>
                    <option value="taxable">과세</option>
                    <option value="exempt">면세</option>
                  </select>
                </td>
                <td className="py-2 px-2">
                  <input value={l.memo ?? ''} disabled={!canEdit} onChange={e => patch(l.uid, { memo: e.target.value || null })} className={fieldCls()} />
                </td>
                <td className="py-2 px-2 text-right whitespace-nowrap">
                  {canEdit && <>
                    <button type="button" className={btnCls('secondary', 'sm')} disabled={l.amount <= 0}
                      onClick={() => setCapFor({ uid: l.uid, cap: '', pick: 'split' })}>단가 조정</button>{' '}
                    <button type="button" className={btnCls('danger', 'sm')} onClick={() => removeLine(l.uid)}>삭제</button>
                  </>}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        {canEdit && (
          <div className="flex flex-wrap items-center gap-2 mt-3">
            <button type="button" className={btnCls('secondary', 'sm')} onClick={addLine}>+ 줄 추가</button>
            <button type="button" className={btnCls('secondary', 'sm')} disabled={sel.size < 2 || selMixed} onClick={merge}>
              선택한 줄 한 줄로 합치기{sel.size ? ` (${sel.size}줄)` : ''}
            </button>
            {selMixed && <span className="text-xs text-red-700">과세 · 면세 줄은 함께 합칠 수 없습니다(같은 구분끼리만)</span>}
            <button type="button" className={btnCls('secondary', 'sm')} onClick={() => setAllTax('taxable')}>전체 과세</button>
            <button type="button" className={btnCls('secondary', 'sm')} onClick={() => setAllTax('exempt')}>전체 면세</button>
            <button type="button" className={btnCls('secondary', 'sm')} onClick={reset}>주문 내용으로 되돌리기</button>
            <span className="text-xs text-slate-500 ml-1">조정은 이 거래명세서에만 저장 — 원본 주문 · 매출 · 발주서는 그대로</span>
            {saveState !== 'idle' && !data.migration_pending && (
              <span className={`text-xs ml-auto ${saveState === 'error' ? 'text-red-700' : 'text-slate-500'}`}>
                {saveState === 'saving' ? '저장 중…' : saveState === 'saved' ? '작업 내용 저장됨' : '작업 내용 저장 실패'}
              </span>
            )}
          </div>
        )}
        <div className={`mt-3 flex flex-wrap items-center gap-x-6 gap-y-1 px-4 py-2.5 rounded-lg border text-sm ${diff === 0 ? 'bg-emerald-50 border-emerald-300 text-emerald-800' : 'bg-red-50 border-red-300 text-red-800'}`}>
          <span>주문 금액 <b className="tabular-nums">{won(data.total)}원</b></span>
          <span>거래명세서 합계 <b className="tabular-nums">{won(total)}원</b></span>
          <span>부가세 <b className="tabular-nums">{won(vatSum)}원</b>{exemptCount > 0 && ` (면세 ${exemptCount}줄 — 공급가액 = 합계)`}</span>
          <span className="font-semibold">
            {diff === 0 ? '일치 — 내려받기 · 발송할 수 있습니다' : `차이 ${diff > 0 ? '+' : '−'}${won(Math.abs(diff))}원 — 차이가 0원이 될 때까지 내려받기 · 발송이 막힙니다`}
          </span>
        </div>

        {/* 단가 조정 창 */}
        {capFor && capLine && (
          <div className="mt-3 max-w-xl border border-slate-400 rounded-xl shadow-lg bg-white p-4">
            <div className="text-sm font-bold text-slate-900 mb-1">단가 조정 — {lines.findIndex(l => l.uid === capLine.uid) + 1}번 줄 (금액 {won(capLine.amount)}원은 그대로)</div>
            <div className="text-xs text-slate-600 mb-3">단가 상한을 넣으면 100원 단위 단가로 수량을 맞춥니다. 나누어떨어지지 않으면 100원 차이 나는 두 줄로 나눕니다(금액이 100원 단위가 아니면 끝전은 1개에만).</div>
            <label className={labelCls}>단가 상한 (VAT 포함)</label>
            <div className="flex gap-2 items-center">
              <input autoFocus value={capFor.cap} inputMode="numeric"
                onChange={e => { const n = Math.round(toNum(e.target.value)); setCapFor({ ...capFor, cap: n ? n.toLocaleString('ko-KR') : '' }) }}
                className={fieldBox({ noWidth: true, extra: 'w-40 text-right tabular-nums' })} placeholder="예: 30,000" />
              <span className="text-sm text-slate-600">원 이하</span>
            </div>
            {capFor.cap && !plan && <div className="mt-2 text-xs text-red-700">이 상한으로는 나눌 수 없습니다(상한은 100원 이상).</div>}
            {plan && (
              <div className="mt-3 space-y-2 text-sm">
                <label className={`flex items-start gap-2 p-2.5 rounded-lg border ${capFor.pick === 'split' ? 'border-2 border-slate-900 bg-slate-50' : 'border-slate-300'}`}>
                  <input type="radio" checked={capFor.pick === 'split'} onChange={() => setCapFor({ ...capFor, pick: 'split' })} className="mt-1" />
                  <span><b>{plan.split.map(p => `${won(p.unit_price)}원 × ${won(p.quantity)}개`).join(' + ')}</b> = {won(capLine.amount)}원
                    {plan.split.length > 1 && <span className="text-xs text-slate-500"> ({plan.split.length}줄로 나뉩니다 · 모두 상한 이하)</span>}</span>
                </label>
                <label className={`flex items-start gap-2 p-2.5 rounded-lg border ${!plan.one ? 'text-slate-500 border-slate-300' : capFor.pick === 'one' ? 'border-2 border-slate-900 bg-slate-50' : 'border-slate-300'}`}>
                  <input type="radio" disabled={!plan.one} checked={capFor.pick === 'one'} onChange={() => setCapFor({ ...capFor, pick: 'one' })} className="mt-1" />
                  {plan.one
                    ? <span><b>{won(plan.one.unit_price)}원 × {won(plan.one.quantity)}개</b> (한 줄) = {won(capLine.amount)}원</span>
                    : <span>한 줄 결과 없음 — 딱 나누어떨어지는 100원 단위 단가가 상한의 90% 이상인 경우만 나옵니다</span>}
                </label>
              </div>
            )}
            {plan && nearProducts.length > 0 && (
              <div className="mt-3">
                <div className="text-xs font-bold text-slate-700 mb-1">
                  판매가가 가까운 품목 (원가표 · 단가 {won(capTarget)}원 기준) <span className="font-normal text-slate-600">— 고르면 품명만 바뀝니다(단가 · 수량은 위 결과 그대로)</span>
                </div>
                <div className="space-y-1">
                  {nearProducts.map(p => (
                    <label key={p.id} className={`flex items-center gap-2 px-2.5 py-1.5 rounded-lg border text-sm cursor-pointer ${capFor.name === p.label ? 'border-2 border-slate-900 bg-slate-50' : 'border-slate-300'}`}>
                      <input type="radio" checked={capFor.name === p.label} onChange={() => setCapFor({ ...capFor, name: p.label })} />
                      <span className="flex-1">{p.label}{p.soldout && <span className="ml-1.5 text-xs text-red-700">품절</span>}</span>
                      <span className="tabular-nums text-slate-700">판매가 {won(p.sale)}원</span>
                      <span className={`tabular-nums text-xs w-20 text-right ${p.diff === 0 ? 'text-emerald-700' : 'text-slate-600'}`}>
                        {p.diff === 0 ? '같음' : `${p.diff > 0 ? '+' : '−'}${won(Math.abs(p.diff))}원`}
                      </span>
                    </label>
                  ))}
                  <label className={`flex items-center gap-2 px-2.5 py-1.5 rounded-lg border text-sm cursor-pointer ${!capFor.name ? 'border-2 border-slate-900 bg-slate-50' : 'border-slate-300'}`}>
                    <input type="radio" checked={!capFor.name} onChange={() => setCapFor({ ...capFor, name: null })} />
                    <span>품명 그대로 ({capLine.item_name || '-'})</span>
                  </label>
                </div>
              </div>
            )}
            <div className="mt-3 flex justify-end gap-2">
              <button type="button" className={btnCls('secondary', 'md')} onClick={() => setCapFor(null)}>취소</button>
              <button type="button" className={btnCls('primary', 'md')} disabled={!plan} onClick={applyCap}>적용</button>
            </div>
          </div>
        )}
      </div>

      {/* 면세 품명 추천 창 (2026-12-07) — 면세로 바꾼 줄의 품명을 고른다. 고르지 않고 닫으면 품명 그대로(면세 지정은 유지) */}
      {exemptFor != null && (() => {
        const line = lines.find(l => l.uid === exemptFor)
        if (!line) return null
        const pick = (name: string) => {
          patch(line.uid, {
            item_name: name,
            orig_name: line.orig_name ?? (name !== line.item_name ? line.item_name : null),
          })
          setExemptFor(null)
        }
        const used = (data.exempt_names ?? []).filter(n => n.name !== line.item_name)
        const usedSet = new Set(used.map(n => n.name))
        const basics = EXEMPT_SUGGESTIONS.filter(x => !usedSet.has(x.name))
        return (
          <Modal title="면세 품명 추천" size="lg" onClose={() => setExemptFor(null)}
            desc={<>{lines.findIndex(l => l.uid === line.uid) + 1}번 줄 · 지금 품명: <b>{line.item_name || '-'}</b> — 고르면 품명만 바뀝니다(단가 · 수량 · 금액은 그대로).</>}
            footer={<button type="button" className={btnCls('secondary', 'md')} onClick={() => setExemptFor(null)}>품명 그대로 두기</button>}>
            {used.length > 0 && (
              <div className="mb-3">
                <div className="text-xs font-bold text-slate-700 mb-1.5">이전에 면세로 보낸 품명 <span className="font-normal text-slate-600">— 거래명세서 발송 이력, 많이 쓴 순</span></div>
                <div className="flex flex-wrap gap-1.5">
                  {used.map(n => (
                    <button key={n.name} type="button" onClick={() => pick(n.name)} className={btnCls('secondary', 'sm')}>
                      {n.name} <span className="text-slate-500 tabular-nums">{n.count}회</span>
                    </button>
                  ))}
                </div>
              </div>
            )}
            <div className="text-xs font-bold text-slate-700 mb-1.5">대중적인 면세 품목 <span className="font-normal text-slate-600">— 가공하지 않은 농 · 축 · 수산물 등. 조미 · 가공하면 과세이니 실제 품목으로 판단하세요</span></div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-1.5">
              {basics.map(x => (
                <button key={x.name} type="button" onClick={() => pick(x.name)}
                  className="text-left px-2.5 py-1.5 rounded-lg border border-slate-300 hover:bg-slate-50">
                  <span className="text-sm font-medium text-slate-900">{x.name}</span>
                  {x.note && <span className="block text-xs text-slate-600">{x.note}</span>}
                </button>
              ))}
            </div>
          </Modal>
        )
      })()}

      {/* 2. 내려받기 */}
      <div className={`bg-white border border-slate-300 rounded-xl p-4 mt-4 ${ok ? '' : 'opacity-60'}`}>
        {step(2, '내려받기')}
        <div className="flex flex-wrap items-center gap-2">
          <button type="button" className={btnCls('primary', 'md')} disabled={!ok || busy} onClick={() => download('pdf')}>PDF 내려받기</button>
          <button type="button" className={btnCls('secondary', 'md')} disabled={!ok || busy} onClick={() => download('xlsx')}>엑셀 내려받기</button>
          <span className="text-xs text-slate-500">조정한 내용(품명 · 수량 · 단가 · 과세 구분)으로 만들어집니다 — 원래 품명은 파일에 들어가지 않습니다</span>
        </div>
        <div className="mt-2 text-xs text-slate-600">
          파일의 담당자 칸: <b className="text-slate-900">{data.order.manager_name || '(없음)'}</b> · 연락처 칸: <b className="text-slate-900">{data.order.contact_phone || '(없음)'}</b>
          <span className="text-slate-500"> — 주문의 거래처 담당자(핸드폰, 없으면 유선 번호). 바꾸려면 주문을 고치세요</span>
        </div>
      </div>

      {/* 3. 첨부 */}
      <div className="bg-white border border-slate-300 rounded-xl p-4 mt-4">
        {step(3, '첨부', '영수증 · 확인한 거래명세서 파일 등 — 자동 첨부(PDF · 엑셀)는 4단계에서 고릅니다 · 첨부 합계 10MB까지')}
        <AttachmentBox ownerType="trade_statement" ownerId={id} title="함께 보낼 파일" />
      </div>

      {/* 4. 메일 */}
      <div className={`bg-white border border-slate-300 rounded-xl p-4 mt-4 ${ok && canEdit ? '' : 'opacity-60'}`}>
        {step(4, '메일 작성 · 발송')}
        {!data.smtp_ready && <div className="mb-3 px-3 py-2 bg-amber-50 text-amber-800 text-xs rounded-lg">매출처 메일 계정(daol45@naver.com — Vercel 환경변수 NAVER_SALES_SMTP_USER · NAVER_SALES_SMTP_PASS)이 아직 설정되지 않아 보낼 수 없습니다 — 엑셀을 내려받아 따로 보내세요.</div>}
        {data.smtp_ready && data.mail_from && <div className="mb-2 text-xs text-slate-600">보내는 메일: <b className="text-slate-900">{data.mail_from}</b> (매출처용 계정 — 보관용 사본도 이 주소로 갑니다)</div>}
        <div className="grid grid-cols-2 md:grid-cols-6 gap-x-3 gap-y-2.5">
          <div className="col-span-2 md:col-span-3">
            <label className={labelCls}>받는 사람 <em className="not-italic text-red-500">*</em></label>
            <input value={mail.to} disabled={!canEdit} onChange={e => setMail({ ...mail, to: e.target.value })} className={fieldCls('free')} placeholder="여러 명이면 쉼표로" />
            {data.order.invoice_email && mail.to === data.order.invoice_email && <div className="text-xs text-slate-500 mt-0.5">주문의 계산서 이메일 — 자동 입력(고쳐 쓸 수 있음)</div>}
          </div>
          <div className="col-span-2 md:col-span-3">
            <label className={labelCls}>참조</label>
            <input value={mail.cc} disabled={!canEdit} onChange={e => setMail({ ...mail, cc: e.target.value })} className={fieldCls('free')} placeholder="여러 명이면 쉼표로" />
            <div className="text-xs text-slate-500 mt-0.5">보관용 사본은 보내는 계정(daol45)으로 자동으로 함께 갑니다</div>
          </div>
          <div className="col-span-2 md:col-span-6">
            <label className={labelCls}>제목 <em className="not-italic text-red-500">*</em></label>
            <input value={mail.subject} disabled={!canEdit} onChange={e => setMail({ ...mail, subject: e.target.value })} className={fieldCls('free')} />
          </div>
          <div className="col-span-2 md:col-span-6">
            <label className={labelCls}>본문</label>
            <textarea rows={4} value={mail.body} disabled={!canEdit} onChange={e => setMail({ ...mail, body: e.target.value })} className={fieldBox({ area: true })} />
          </div>
        </div>
        <div className="mt-3">
          <div className={labelCls}>거래명세서 자동 첨부</div>
          <div className="flex flex-wrap gap-x-4 gap-y-1.5 text-sm text-slate-900">
            {([['pdf', 'PDF'], ['xlsx', '엑셀'], ['both', 'PDF + 엑셀'], ['none', '없음 — 3단계 첨부 파일만']] as const).map(([v, label]) => (
              <label key={v} className="inline-flex items-center gap-1.5 cursor-pointer">
                <input type="radio" name="attach" checked={attach === v} disabled={!canEdit} onChange={() => setAttach(v)} />{label}
              </label>
            ))}
          </div>
          <div className="text-xs text-slate-600 mt-1">&lsquo;없음&rsquo;은 내려받아 확인한 파일을 3단계 첨부에 올려 보낼 때 — 첨부가 없으면 보낼 수 없습니다.</div>
        </div>
        <div className="mt-3 flex items-center gap-3 flex-wrap">
          <button type="button" className={btnCls('primary', 'md')} disabled={!ok || !canEdit || busy || !data.smtp_ready || !mail.to.trim() || !mail.subject.trim()} onClick={send}>
            {busy ? '처리 중…' : '메일 발송'}
          </button>
          <span className="text-xs text-slate-500">발송하면 이력이 남습니다 (누가 · 언제 · 받는 사람 · 조정 내용 · 첨부)</span>
        </div>
        <div className="mt-4 border-t border-slate-200 pt-3 text-xs text-slate-700">
          <div className="font-bold mb-1">발행 · 발송 이력</div>
          {data.sends.length === 0 && <div className="text-slate-500">아직 보낸 기록이 없습니다.</div>}
          {data.sends.map(s => (
            <div key={s.id} className="py-0.5">
              {kst(s.sent_at)} · {s.sent_by_name ?? '-'} · {s.to_email}{s.cc ? ` (참조 ${s.cc})` : ''} · {won(s.total_amount)}원
              {s.adjusted ? ' · 조정함' : ' · 주문 그대로'}{s.attachment_names.length ? ` · 첨부 ${s.attachment_names.length}(${s.attachment_names.join(', ')})` : ''}
              {s.file_name === null ? ' · 자동 첨부 없음' : s.file_name ? ` · 자동 첨부 ${/\.pdf/i.test(s.file_name) && /\.xlsx/i.test(s.file_name) ? 'PDF + 엑셀' : /\.pdf/i.test(s.file_name) ? 'PDF' : '엑셀'}` : ''}
              {' — 그때 내용으로 받기 '}
              <a href={`/api/orders-portal/orders/${id}/statement/sends/${s.id}?format=pdf`} className="text-blue-700 underline">PDF</a>{' · '}
              <a href={`/api/orders-portal/orders/${id}/statement/sends/${s.id}?format=xlsx`} className="text-blue-700 underline">엑셀</a>
            </div>
          ))}
        </div>
      </div>
    </div>
  )
}
