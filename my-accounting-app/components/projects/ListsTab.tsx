'use client'

// 프로젝트 상세 › 명단 탭 — 체크 명단 (1602, 시안 docs/mockups/프로젝트_유형_명단_시안.html 4절, 2026-12-10 사용자 "제안대로 진행")
// 한 프로젝트에 명단 여러 개. 줄 = 매출처(지점) · 고객 담당자(마스터) 또는 자유 항목, 칸 = 프로젝트마다 정함.
// 줄 넣기: 직접 추가 / 엑셀 붙여 넣기(마스터 대조 — 못 찾은 줄은 노란 줄로 두고 사람이 고른다) / 이전 회차에서 가져오기.
// 값은 칸을 고치는 즉시 저장(누가 · 언제 기록). 쓰기 = 참여자(아르바이트 포함).

import { useCallback, useEffect, useMemo, useState } from 'react'
import { Modal } from '@/components/ui/modal'
import { Badge, Button, Card, Chip, Input, KpiCard, KpiGrid, Select, TableCard, Textarea, btnCls, tbl } from '@/components/ui/kit'
import { confirmDialog } from '@/components/ui/confirm-dialog'
import { useNotifRefresh } from '@/lib/use-notif-refresh'
import {
  LIST_COL_TYPES, LIST_COL_TYPE_LABEL, LIST_PRESETS, LIST_ROW_KIND_LABEL, isRowDone, newColKey,
  type ListColType, type ListColumn, type ListRowKind, type ListVal, type ListVals,
} from '@/lib/project-lists'

interface ListInfo { id: string; name: string; row_kind: ListRowKind; columns: ListColumn[]; done_key: string | null; total: number; done: number; created_by: string | null; created_by_name: string | null }
interface Row {
  id: string; list_id: string; vendor_id: string | null; contact_id: string | null; label: string | null; contact_text: string | null; vals: ListVals; sort: number
  vendor_name: string | null; contact_label: string | null; contact_phone: string | null; staff_names: string[]; mine: boolean; needs_match: boolean
  updated_by_name: string | null; updated_at: string
}
interface Data {
  ready: boolean; hint?: string
  lists: ListInfo[]; rows: Row[]; people: { id: string; name: string }[]
  import_sources: { list_id: string; name: string; project_name: string; round: number; rows: number }[]
  perms: { write: boolean; manage: boolean; myId: string | null }
}
type Filter = 'all' | 'open' | 'nomatch' | 'mine'

const errBox = 'px-3 py-2 bg-red-50 text-red-700 text-sm rounded-lg'

export default function ListsTab({ projectId, onChanged }: { projectId: string; onChanged?: () => void }) {
  const [d, setD] = useState<Data | null>(null)
  const [err, setErr] = useState<string | null>(null)
  const [msg, setMsg] = useState<string | null>(null)
  const [cur, setCur] = useState<string | null>(null)
  const [q, setQ] = useState('')
  const [f, setF] = useState<Filter>('all')
  const [modal, setModal] = useState<null | { kind: 'cols'; list: ListInfo | null } | { kind: 'paste' } | { kind: 'add' } | { kind: 'match'; row: Row } | { kind: 'import' }>(null)

  const api = `/api/me/projects/${projectId}/lists`
  const load = useCallback(async () => {
    const res = await fetch(api)
    const j = await res.json().catch(() => ({}))
    if (!res.ok) { setErr(j.error ?? '조회 실패'); return }
    setErr(null); setD(j)
  }, [api])
  useEffect(() => { load() }, [load])
  useNotifRefresh(load)

  const post = async (body: Record<string, unknown>) => {
    setMsg(null)
    const res = await fetch(api, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
    const j = await res.json().catch(() => ({}))
    if (!res.ok) { setMsg(j.error ?? '처리하지 못했습니다.'); return null }
    return j as Record<string, unknown>
  }
  const reload = async () => { await load(); onChanged?.() }

  const list = d?.lists.find(l => l.id === cur) ?? d?.lists[0] ?? null
  const rows = useMemo(() => (d && list ? d.rows.filter(r => r.list_id === list.id) : []), [d, list])
  const cols = list?.columns.filter(c => !c.hidden) ?? []
  const firstSelect = cols.find(c => c.type === 'select')
  const doneCol = list?.done_key ? list.columns.find(c => c.key === list.done_key) : undefined

  const shown = useMemo(() => {
    const s = q.trim().toLowerCase()
    return rows.filter(r => {
      if (f === 'open' && isRowDone(r.vals, list?.done_key ?? null)) return false
      if (f === 'nomatch' && !r.needs_match) return false
      if (f === 'mine' && !r.mine) return false
      if (!s) return true
      return [r.vendor_name, r.label, r.contact_label, r.contact_text, ...r.staff_names, ...Object.values(r.vals).map(x => (typeof x === 'string' ? x : ''))]
        .some(x => x && x.toLowerCase().includes(s))
    })
  }, [rows, q, f, list])

  if (err) return <div className={errBox}>{err}</div>
  if (!d) return <div className={tbl.empty}>불러오는 중...</div>
  if (!d.ready) return <div className="px-4 py-3 bg-amber-50 text-amber-900 text-sm rounded-lg">{d.hint}</div>
  const w = d.perms.write
  const empName = new Map(d.people.map(p => [p.id, p.name]))

  // 칸 하나 저장 — 응답의 바뀐 값만 화면에 반영(312줄을 다시 읽지 않는다)
  const setVal = async (r: Row, key: string, value: ListVal) => {
    const j = await post({ action: 'row_set', row_id: r.id, key, value })
    if (!j) return
    const changed = (j.changed ?? []) as { id: string; vals: ListVals }[]
    if (!changed.length) return
    setD(prev => {
      if (!prev) return prev
      const byId = new Map(changed.map(c => [c.id, c.vals]))
      const rows2 = prev.rows.map(x => (byId.has(x.id) ? { ...x, vals: byId.get(x.id)!, updated_at: new Date().toISOString() } : x))
      const lists2 = prev.lists.map(l => (l.id !== r.list_id ? l : { ...l, done: rows2.filter(x => x.list_id === l.id && isRowDone(x.vals, l.done_key)).length }))
      return { ...prev, rows: rows2, lists: lists2 }
    })
    if (key === list?.done_key) onChanged?.()
  }

  const nomatch = rows.filter(r => r.needs_match).length
  const mineCount = rows.filter(r => r.mine).length

  return (
    <div>
      <div className="flex flex-wrap items-center gap-1.5 mb-2">
        {d.lists.map(l => (
          <Chip key={l.id} on={list?.id === l.id} count={l.total} onClick={() => { setCur(l.id); setF('all'); setQ('') }}>{l.name}</Chip>
        ))}
        {w && <Button size="sm" onClick={() => setModal({ kind: 'cols', list: null })}>+ 새 명단</Button>}
        {list && (
          <div className="ml-auto flex flex-wrap gap-1.5">
            {w && <Button onClick={() => setModal({ kind: 'add' })}>+ 줄 추가</Button>}
            {w && <Button onClick={() => setModal({ kind: 'paste' })}>엑셀 붙여 넣기</Button>}
            {w && <Button onClick={() => setModal({ kind: 'cols', list })}>칸 설정</Button>}
            <a href={`${api}?download=${list.id}`} className={btnCls('secondary')}>엑셀 내려받기</a>
          </div>
        )}
      </div>
      {msg && <div className={`${errBox} mb-2`}>{msg}</div>}

      {!d.lists.length && (
        <Card>
          <p className="text-sm text-slate-700">아직 명단이 없습니다. 명절 배송 대상 아웃콜 · 바자회 지점별 발송 · 사무가구 반출 · 회수처럼 <b className="text-slate-900">여러 곳을 하나씩 체크해야 하는 일</b>을 명단으로 만듭니다.</p>
          <p className="mt-1 text-sm text-slate-700">줄은 매출처(지점) · 고객 담당자를 마스터에서 고르거나 자유 항목으로 넣고, 칸(체크 · 선택 · 숫자 · 날짜 · 글 · 직원)은 명단마다 정합니다.</p>
          <div className="mt-2 flex flex-wrap gap-1.5">
            {w && <Button variant="primary" onClick={() => setModal({ kind: 'cols', list: null })}>+ 새 명단</Button>}
            {w && d.import_sources.length > 0 && <Button onClick={() => setModal({ kind: 'import' })}>이전 회차에서 가져오기</Button>}
            {!w && <span className="text-xs text-slate-600">명단은 이 프로젝트 참여자가 만듭니다.</span>}
          </div>
        </Card>
      )}

      {list && <>
        <KpiGrid cols={5}>
          <KpiCard label="전체" value={rows.length} active={f === 'all'} onClick={() => setF('all')} />
          {doneCol
            ? <KpiCard label={`${doneCol.label} 완료`} value={list.done} tone="green" sub={rows.length ? `${Math.round((list.done / rows.length) * 100)}%` : undefined} />
            : <KpiCard label="완료 기준" value="-" sub="칸 설정에서 완료 기준 칸을 정하면 진행이 잡힙니다" />}
          {doneCol && <KpiCard label="남은 줄" value={rows.length - list.done} tone={rows.length - list.done ? 'amber' : 'default'} active={f === 'open'} onClick={() => setF('open')} />}
          {firstSelect && (firstSelect.options ?? []).slice(0, doneCol ? 2 : 3).map(o => (
            <KpiCard key={o} label={`${firstSelect.label} — ${o}`} value={rows.filter(r => r.vals[firstSelect.key] === o).length} />
          ))}
          {nomatch > 0 && <KpiCard label="매출처 못 찾음" value={nomatch} tone="red" active={f === 'nomatch'} onClick={() => setF('nomatch')} sub="노란 줄 — 매출처를 골라 주세요" />}
        </KpiGrid>

        <div className="flex flex-wrap items-center gap-1.5 mb-2">
          <Input className="w-72" value={q} onChange={e => setQ(e.target.value)} placeholder={list.row_kind === 'vendor' ? '매출처 · 담당자 · 메모 검색' : '항목 · 메모 검색'} />
          <Chip on={f === 'all'} onClick={() => setF('all')}>전체</Chip>
          {doneCol && <Chip on={f === 'open'} count={rows.length - list.done} onClick={() => setF('open')}>{doneCol.label} 전</Chip>}
          {nomatch > 0 && <Chip on={f === 'nomatch'} count={nomatch} onClick={() => setF('nomatch')}>매출처 못 찾음</Chip>}
          {list.row_kind === 'vendor' && <Chip on={f === 'mine'} count={mineCount} onClick={() => setF('mine')}>내 담당 지점</Chip>}
          <span className="ml-auto text-xs text-slate-600">
            {list.created_by_name ? `만든 사람 ${list.created_by_name}` : ''}
            {w && d.import_sources.length > 0 && <button type="button" className="ml-2 underline" onClick={() => setModal({ kind: 'import' })}>이전 회차에서 가져오기</button>}
            {(d.perms.manage || list.created_by === d.perms.myId) && (
              <button type="button" className="ml-2 underline hover:text-red-700" onClick={async () => {
                if (!(await confirmDialog(`명단 "${list.name}"을(를) 지울까요? 줄 ${rows.length}개가 함께 숨겨집니다.`, { danger: true, confirmLabel: '지우기' }))) return
                if (await post({ action: 'list_delete', list_id: list.id })) { setCur(null); reload() }
              }}>명단 지우기</button>
            )}
          </span>
        </div>

        <TableCard>
          <table className={`${tbl.table} min-w-[900px]`}>
            <thead><tr>
              {list.row_kind === 'vendor'
                ? <><th className={tbl.th}>매출처(지점)</th><th className={tbl.th}>담당자</th><th className={tbl.th}>지점 담당</th></>
                : <th className={tbl.th}>항목</th>}
              {cols.map(c => <th key={c.key} className={c.type === 'number' ? tbl.thNum : c.type === 'check' ? `${tbl.th} text-center` : tbl.th}>{c.label}{c.key === list.done_key ? ' *' : ''}</th>)}
              <th className={tbl.th}>마지막 수정</th>
              {w && <th className={tbl.th}></th>}
            </tr></thead>
            <tbody>
              {shown.map(r => (
                <tr key={r.id} className={r.needs_match ? 'border-b border-slate-200 bg-amber-50' : tbl.tr}>
                  {list.row_kind === 'vendor' ? <>
                    <td className={tbl.td}>
                      {r.vendor_id
                        ? <a href={`/sales-hub/${r.vendor_id}`} className={`${tbl.name} hover:underline`}>{r.vendor_name}</a>
                        : <span className="text-sm text-amber-900">“{r.label}” — 매출처 못 찾음</span>}
                      {r.needs_match && w && <Button size="sm" className="ml-1.5" onClick={() => setModal({ kind: 'match', row: r })}>매출처 고르기</Button>}
                    </td>
                    <td className={tbl.td}>
                      {r.contact_label ?? (r.contact_text ? <span className="text-amber-900">{r.contact_text} (못 찾음)</span> : <span className="text-slate-400">-</span>)}
                      {r.contact_phone && <span className={tbl.sub}>{r.contact_phone}</span>}
                      {r.vendor_id && w && !r.needs_match && (
                        <button type="button" className="block text-xs text-slate-500 hover:text-slate-900 underline" onClick={() => setModal({ kind: 'match', row: r })}>{r.contact_id ? '바꾸기' : '고르기'}</button>
                      )}
                    </td>
                    <td className={`${tbl.td} whitespace-nowrap`}>{r.staff_names.join(' · ') || <span className="text-slate-400">-</span>}</td>
                  </> : (
                    <td className={tbl.td}>
                      <span className={tbl.name}>{r.label}</span>
                      {w && <button type="button" className="ml-1.5 text-xs text-slate-500 hover:text-slate-900 underline" onClick={() => setModal({ kind: 'match', row: r })}>이름 고치기</button>}
                    </td>
                  )}
                  {cols.map(c => (
                    <td key={c.key} className={c.type === 'number' ? tbl.tdNum : c.type === 'check' ? `${tbl.td} text-center` : tbl.td}>
                      <Cell col={c} value={r.vals[c.key] ?? null} disabled={!w} people={d.people} empName={empName} onSave={v => setVal(r, c.key, v)} />
                    </td>
                  ))}
                  <td className={`${tbl.td} whitespace-nowrap text-xs text-slate-600`}>{r.updated_by_name ? `${r.updated_by_name} · ${r.updated_at.slice(5, 10)}` : ''}</td>
                  {w && (
                    <td className={tbl.td}>
                      <button type="button" className="text-xs text-slate-500 hover:text-red-700" onClick={async () => {
                        if (!(await confirmDialog(`이 줄을 지울까요? (${r.vendor_name ?? r.label ?? ''})`, { danger: true, confirmLabel: '지우기' }))) return
                        if (await post({ action: 'row_delete', row_id: r.id })) reload()
                      }}>지우기</button>
                    </td>
                  )}
                </tr>
              ))}
              {!shown.length && <tr><td colSpan={cols.length + 6} className={tbl.empty}>{rows.length ? '조건에 맞는 줄이 없습니다.' : '줄이 없습니다. "+ 줄 추가" 또는 "엑셀 붙여 넣기"로 넣어 주세요.'}</td></tr>}
            </tbody>
            {cols.some(c => c.type === 'number') && shown.length > 0 && (
              <tfoot><tr className={tbl.foot}>
                <td className={tbl.td} colSpan={list.row_kind === 'vendor' ? 3 : 1}>합계 ({shown.length}줄)</td>
                {cols.map(c => (
                  <td key={c.key} className={c.type === 'number' ? tbl.tdNum : c.type === 'check' ? `${tbl.td} text-center` : tbl.td}>
                    {c.type === 'number' ? shown.reduce((s, r) => s + (typeof r.vals[c.key] === 'number' ? (r.vals[c.key] as number) : 0), 0).toLocaleString('ko-KR')
                      : c.type === 'check' ? `${shown.filter(r => r.vals[c.key] === true).length} / ${shown.length}` : ''}
                  </td>
                ))}
                <td className={tbl.td} colSpan={w ? 2 : 1}></td>
              </tr></tfoot>
            )}
          </table>
        </TableCard>
        {cols.some(c => c.type === 'number') && cols.some(c => c.type === 'text') && <ItemTotals rows={shown} cols={cols} />}
        <p className="mt-2 text-xs text-slate-600">
          칸을 고치면 바로 저장되고 누가 · 언제 고쳤는지 남습니다. {list.row_kind === 'vendor' ? '담당자 연락처 · 지점 담당은 매출처 허브의 정보를 그대로 보여 줍니다(명단에 옮겨 적지 않음). ' : ''}
          {doneCol ? `* = 완료 기준 칸(${doneCol.label}) — 상세 맨 위 '명단 진행'에 잡힙니다.` : ''}
        </p>
      </>}

      {modal?.kind === 'cols' && <ColumnsModal list={modal.list} onClose={() => setModal(null)} post={post}
        onSaved={id => { setModal(null); setCur(id); reload() }} />}
      {modal?.kind === 'paste' && list && <PasteModal list={list} post={post} onClose={() => setModal(null)} onDone={() => { setModal(null); reload() }} />}
      {modal?.kind === 'add' && list && <RowModal projectId={projectId} list={list} post={post} onClose={() => setModal(null)} onDone={() => { setModal(null); reload() }} />}
      {modal?.kind === 'match' && list && <RowModal projectId={projectId} list={list} row={modal.row} post={post} onClose={() => setModal(null)} onDone={() => { setModal(null); reload() }} />}
      {modal?.kind === 'import' && <ImportModal sources={d.import_sources} post={post} onClose={() => setModal(null)} onDone={id => { setModal(null); setCur(id); reload() }} />}
    </div>
  )
}

type Post = (body: Record<string, unknown>) => Promise<Record<string, unknown> | null>

// ───────── 칸 하나 ─────────
function Cell({ col, value, disabled, people, empName, onSave }: {
  col: ListColumn; value: ListVal; disabled: boolean; people: { id: string; name: string }[]; empName: Map<string, string>; onSave: (v: ListVal) => void
}) {
  const [draft, setDraft] = useState(value === null || value === undefined ? '' : String(value))
  useEffect(() => { setDraft(value === null || value === undefined ? '' : String(value)) }, [value])
  if (col.type === 'check') return <input type="checkbox" className="w-4 h-4" checked={value === true} disabled={disabled} onChange={e => onSave(e.target.checked)} />
  if (disabled) {
    const t = col.type === 'employee' ? (typeof value === 'string' ? empName.get(value) ?? '' : '') : col.type === 'number' && typeof value === 'number' ? value.toLocaleString('ko-KR') : value ?? ''
    return <span className="text-sm text-slate-900">{String(t) || <span className="text-slate-400">-</span>}</span>
  }
  if (col.type === 'select' || col.type === 'employee') {
    const opts = col.type === 'select' ? (col.options ?? []).map(o => [o, o] as const) : people.map(p => [p.id, p.name] as const)
    return (
      <Select kind="pick" fieldSize="sm" className="min-w-[6rem]" value={draft} onChange={e => { setDraft(e.target.value); onSave(e.target.value || null) }}>
        <option value="">-</option>
        {opts.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
        {col.type === 'select' && draft && !(col.options ?? []).includes(draft) && <option value={draft}>{draft}</option>}
      </Select>
    )
  }
  const commit = () => { const now = value === null || value === undefined ? '' : String(value); if (draft !== now) onSave(draft.trim() === '' ? null : draft) }
  return (
    <Input fieldSize="sm" type={col.type === 'date' ? 'date' : 'text'} inputMode={col.type === 'number' ? 'numeric' : undefined}
      className={col.type === 'number' ? 'w-24 text-right' : col.type === 'date' ? 'w-36' : 'min-w-[10rem]'}
      value={draft} onChange={e => setDraft(e.target.value)} onBlur={commit} onKeyDown={e => { if (e.key === 'Enter') (e.target as HTMLInputElement).blur() }} />
  )
}

// ───────── 품목별 합계(바자회 지점별 발송 — 같은 품목 수량을 모아 물품 준비 수량으로) ─────────
function ItemTotals({ rows, cols }: { rows: Row[]; cols: ListColumn[] }) {
  const [open, setOpen] = useState(false)
  const textCol = cols.find(c => c.type === 'text')!
  const numCol = cols.find(c => c.type === 'number')!
  const m = new Map<string, number>()
  for (const r of rows) {
    const k = typeof r.vals[textCol.key] === 'string' ? (r.vals[textCol.key] as string).trim() : ''
    if (!k) continue
    m.set(k, (m.get(k) ?? 0) + (typeof r.vals[numCol.key] === 'number' ? (r.vals[numCol.key] as number) : 0))
  }
  if (!m.size) return null
  return (
    <div className="mt-2">
      <button type="button" className="text-sm font-semibold text-slate-900 underline" onClick={() => setOpen(!open)}>{textCol.label}별 {numCol.label} 합계 {open ? '닫기' : '보기'} ({m.size}가지)</button>
      {open && (
        <TableCard className="mt-1.5 max-w-xl">
          <table className={tbl.table}>
            <thead><tr><th className={tbl.th}>{textCol.label}</th><th className={tbl.thNum}>{numCol.label} 합계</th></tr></thead>
            <tbody>
              {Array.from(m.entries()).sort((a, b) => b[1] - a[1]).map(([k, v]) => (
                <tr key={k} className={tbl.tr}><td className={tbl.td}>{k}</td><td className={tbl.tdNum}>{v.toLocaleString('ko-KR')}</td></tr>
              ))}
            </tbody>
          </table>
        </TableCard>
      )}
    </div>
  )
}

// ───────── 새 명단 · 칸 설정 ─────────
function ColumnsModal({ list, onClose, onSaved, post }: { list: ListInfo | null; onClose: () => void; onSaved: (id: string) => void; post: Post }) {
  const [name, setName] = useState(list?.name ?? '')
  const [kind, setKind] = useState<ListRowKind>(list?.row_kind ?? 'vendor')
  const [cols, setCols] = useState<(ListColumn & { optText?: string })[]>(list?.columns.map(c => ({ ...c, optText: (c.options ?? []).join(', ') })) ?? [])
  const [doneKey, setDoneKey] = useState<string | null>(list?.done_key ?? null)
  const [saving, setSaving] = useState(false)
  const existing = new Set(list?.columns.map(c => c.key) ?? [])
  const applyPreset = (id: string) => {
    const p = LIST_PRESETS.find(x => x.id === id)
    if (!p) { setName(''); setKind('vendor'); setCols([]); setDoneKey(null); return }
    setName(p.name); setKind(p.row_kind); setCols(p.columns.map(c => ({ ...c, optText: (c.options ?? []).join(', ') }))); setDoneKey(p.done_key)
  }
  const upd = (i: number, patch: Partial<ListColumn & { optText?: string }>) => setCols(cs => cs.map((c, j) => (j === i ? { ...c, ...patch } : c)))
  const move = (i: number, d: -1 | 1) => setCols(cs => { const n = [...cs]; const t = n[i + d]; if (!t) return cs; n[i + d] = n[i]; n[i] = t; return n })
  const save = async () => {
    setSaving(true)
    const j = await post({
      action: 'list_save', list_id: list?.id, name, row_kind: kind, done_key: doneKey,
      columns: cols.map(c => ({ key: c.key, label: c.label, type: c.type, options: c.type === 'select' ? c.optText ?? '' : undefined, hidden: c.hidden })),
    })
    setSaving(false)
    if (j) onSaved(String(j.id))
  }
  return (
    <Modal size="xl" title={list ? `칸 설정 — ${list.name}` : '새 명단'} onClose={onClose}
      footer={<><Button onClick={onClose}>취소</Button><Button variant="primary" disabled={saving || !name.trim()} onClick={save}>{saving ? '저장 중...' : '저장'}</Button></>}>
      {!list && (
        <div className="mb-3">
          <div className="mb-1 text-xs font-bold text-slate-700">견본에서 시작</div>
          <div className="flex flex-wrap gap-1.5">
            <Chip on={!name && !cols.length} onClick={() => applyPreset('')}>빈 명단</Chip>
            {LIST_PRESETS.map(p => <Chip key={p.id} on={name === p.name} onClick={() => applyPreset(p.id)} title={p.hint}>{p.name}</Chip>)}
          </div>
        </div>
      )}
      <div className="grid gap-2 md:grid-cols-2 mb-3">
        <label className="block"><span className="block mb-1 text-xs font-bold text-slate-700">명단 이름</span><Input value={name} onChange={e => setName(e.target.value)} placeholder="예: 배송 대상 아웃콜" /></label>
        <label className="block"><span className="block mb-1 text-xs font-bold text-slate-700">줄 종류{list ? ' (만든 뒤에는 못 바꿈)' : ''}</span>
          <Select kind="pick" value={kind} disabled={!!list} onChange={e => setKind(e.target.value as ListRowKind)}>
            {(['vendor', 'free'] as ListRowKind[]).map(k => <option key={k} value={k}>{LIST_ROW_KIND_LABEL[k]}</option>)}
          </Select>
        </label>
      </div>
      <table className={tbl.table}>
        <thead><tr><th className={tbl.th}>칸 이름</th><th className={tbl.th}>종류</th><th className={tbl.th}>선택지 (쉼표로 구분)</th><th className={`${tbl.th} text-center`}>완료 기준</th><th className={tbl.th}></th></tr></thead>
        <tbody>
          {cols.map((c, i) => (
            <tr key={c.key} className={`${tbl.tr} ${c.hidden ? 'opacity-60' : ''}`}>
              <td className={tbl.td}><Input fieldSize="sm" value={c.label} onChange={e => upd(i, { label: e.target.value })} /></td>
              <td className={tbl.td}>
                <Select kind="pick" fieldSize="sm" value={c.type} disabled={existing.has(c.key)} onChange={e => upd(i, { type: e.target.value as ListColType })}>
                  {LIST_COL_TYPES.map(t => <option key={t} value={t}>{LIST_COL_TYPE_LABEL[t]}</option>)}
                </Select>
              </td>
              <td className={tbl.td}>{c.type === 'select' ? <Input fieldSize="sm" value={c.optText ?? ''} onChange={e => upd(i, { optText: e.target.value })} placeholder="예, 아니오, 미정" /> : <span className="text-slate-400">-</span>}</td>
              <td className={`${tbl.td} text-center`}>{c.type === 'check' && <input type="radio" name="done" checked={doneKey === c.key} onChange={() => setDoneKey(c.key)} />}</td>
              <td className={`${tbl.td} whitespace-nowrap`}>
                <Button size="sm" onClick={() => move(i, -1)}>위</Button>
                <Button size="sm" className="ml-1" onClick={() => move(i, 1)}>아래</Button>
                <Button size="sm" className="ml-1" onClick={() => upd(i, { hidden: !c.hidden })}>{c.hidden ? '보이기' : '숨김'}</Button>
                {!existing.has(c.key) && <Button size="sm" variant="danger" className="ml-1" onClick={() => setCols(cs => cs.filter((_, j) => j !== i))}>빼기</Button>}
              </td>
            </tr>
          ))}
          {!cols.length && <tr><td colSpan={5} className="px-3 py-4 text-center text-sm text-slate-600">칸이 없습니다. 아래 “+ 칸 추가”로 넣어 주세요.</td></tr>}
        </tbody>
      </table>
      <div className="mt-2 flex items-center gap-2">
        <Button onClick={() => setCols(cs => [...cs, { key: newColKey(), label: '', type: 'check' }])}>+ 칸 추가</Button>
        {doneKey && <button type="button" className="text-xs text-slate-600 underline" onClick={() => setDoneKey(null)}>완료 기준 없애기</button>}
      </div>
      <p className="mt-2 text-xs text-slate-600">
        종류: 체크 · 선택(선택지 중 하나) · 숫자 · 날짜 · 글 · 직원(참여자 중 고르기). 완료 기준은 체크 칸 하나 — 상세 맨 위 ‘명단 진행’에 잡힙니다.
        이미 있던 칸은 종류를 바꾸거나 뺄 수 없고 숨김만 됩니다(적힌 값 보존).
      </p>
    </Modal>
  )
}

// ───────── 엑셀 붙여 넣기 ─────────
function PasteModal({ list, post, onClose, onDone }: { list: ListInfo; post: Post; onClose: () => void; onDone: () => void }) {
  const [text, setText] = useState('')
  const [skipHead, setSkipHead] = useState(false)
  const [pv, setPv] = useState<null | { rows: number; matched: number; no_vendor: number; no_contact: number; errors: string[] }>(null)
  const [busy, setBusy] = useState(false)
  const cols = list.columns.filter(c => !c.hidden)
  const order = [...(list.row_kind === 'vendor' ? ['매출처(지점)', '담당자(없으면 비움)'] : ['항목']), ...cols.map(c => c.label)]
  const parsed = useMemo(() => {
    const lines = text.replace(/\r/g, '').split('\n').filter(l => l.trim())
    return (skipHead ? lines.slice(1) : lines).map(l => l.split('\t'))
  }, [text, skipHead])
  const run = async (dry: boolean) => {
    setBusy(true)
    const j = await post({ action: 'rows_paste', list_id: list.id, rows: parsed, dry })
    setBusy(false)
    if (!j) return
    if (dry) setPv(j as never)
    else onDone()
  }
  return (
    <Modal size="xl" title={`엑셀 붙여 넣기 — ${list.name}`} onClose={onClose}
      desc="엑셀에서 표를 복사(Ctrl+C)해 아래 칸에 붙여 넣으세요(Ctrl+V). 칸 순서를 아래와 같이 맞춰 주세요."
      footer={<>
        <Button onClick={onClose}>취소</Button>
        <Button disabled={busy || !parsed.length} onClick={() => run(true)}>미리 보기</Button>
        <Button variant="primary" disabled={busy || !pv || !parsed.length} onClick={() => run(false)}>{pv ? `${pv.rows}줄 넣기` : '미리 보기 먼저'}</Button>
      </>}>
      <div className="mb-2 flex flex-wrap gap-1">
        {order.map((o, i) => <Badge key={i} tone="gray">{i + 1}. {o}</Badge>)}
      </div>
      <Textarea rows={10} value={text} onChange={e => { setText(e.target.value); setPv(null) }} placeholder={'OO은행 강남지점\t권오병\t예\nOO은행 역삼지점\t\t미정'} />
      <label className="mt-1.5 flex items-center gap-1.5 text-sm text-slate-700">
        <input type="checkbox" checked={skipHead} onChange={e => { setSkipHead(e.target.checked); setPv(null) }} /> 첫 줄은 제목 줄(건너뛰기)
      </label>
      <p className="mt-1 text-xs text-slate-600">
        {list.row_kind === 'vendor'
          ? '매출처는 매출처 허브의 이름 · ERP 별칭과 대조합니다(띄어쓰기 · (주) 무시). 못 찾거나 같은 이름이 둘 이상이면 노란 줄로 넣고 명단에서 직접 고릅니다. 담당자는 그 매출처의 현재 담당자 이름과 대조합니다.'
          : '첫 칸이 항목 이름입니다.'}
        {' '}체크 칸은 O · Y · 예 · 1 · 완료를 체크로 봅니다. 선택 칸은 선택지에 있는 값만 들어갑니다.
      </p>
      {pv && (
        <div className="mt-2 px-3 py-2 rounded-lg bg-slate-100 text-sm text-slate-900">
          <b>{pv.rows}줄</b>
          {list.row_kind === 'vendor' && <> · 매출처 찾음 {pv.matched} · <span className={pv.no_vendor ? 'text-red-700 font-semibold' : ''}>못 찾음 {pv.no_vendor}</span>{pv.no_contact > 0 && <> · 담당자 못 찾음 {pv.no_contact}</>}</>}
          {pv.errors.length > 0 && (
            <ul className="mt-1 list-disc pl-5 text-xs text-amber-900">
              {pv.errors.map((e, i) => <li key={i}>{e} — 이 값은 비워 두고 넣습니다</li>)}
            </ul>
          )}
        </div>
      )}
    </Modal>
  )
}

// ───────── 줄 추가 · 매출처 고르기 · 이름 고치기 ─────────
function RowModal({ projectId, list, row, post, onClose, onDone }: { projectId: string; list: ListInfo; row?: Row; post: Post; onClose: () => void; onDone: () => void }) {
  const [q, setQ] = useState(row?.label ?? '')
  const [hits, setHits] = useState<{ id: string; name: string }[]>([])
  const [vendor, setVendor] = useState<{ id: string; name: string } | null>(row?.vendor_id ? { id: row.vendor_id, name: row.vendor_name ?? '' } : null)
  const [contacts, setContacts] = useState<{ id: string; label: string; phone: string | null }[]>([])
  const [contact, setContact] = useState(row?.contact_id ?? '')
  const [label, setLabel] = useState(row?.label ?? '')
  const [busy, setBusy] = useState(false)
  const isVendor = list.row_kind === 'vendor'

  useEffect(() => {
    if (!isVendor || vendor) return
    const s = q.trim()
    if (s.length < 2) { setHits([]); return }
    const t = setTimeout(() => {
      fetch(`/api/me/projects?vendors=${encodeURIComponent(s)}`).then(r => r.json()).then(j => setHits(j.vendors ?? [])).catch(() => {})
    }, 250)
    return () => clearTimeout(t)
  }, [q, vendor, isVendor])
  useEffect(() => {
    if (!vendor) { setContacts([]); return }
    fetch(`/api/me/projects/${projectId}/lists?contacts_of=${vendor.id}`).then(r => r.json()).then(j => setContacts(j.contacts ?? [])).catch(() => {})
  }, [vendor, projectId])

  const save = async () => {
    setBusy(true)
    const j = row
      ? await post(isVendor ? { action: 'row_match', row_id: row.id, vendor_id: vendor?.id, contact_id: contact || null } : { action: 'row_match', row_id: row.id, label })
      : await post(isVendor ? { action: 'row_add', list_id: list.id, vendor_id: vendor?.id, contact_id: contact || null } : { action: 'row_add', list_id: list.id, label })
    setBusy(false)
    if (j) onDone()
  }
  return (
    <Modal size="lg" title={row ? (isVendor ? '매출처 · 담당자 고르기' : '항목 이름 고치기') : '줄 추가'} onClose={onClose}
      desc={row?.needs_match ? `붙여 넣은 원문: "${row.label ?? ''}"${row.contact_text ? ` / 담당자 "${row.contact_text}"` : ''}` : undefined}
      footer={<><Button onClick={onClose}>취소</Button><Button variant="primary" disabled={busy || (isVendor ? !vendor : !label.trim())} onClick={save}>저장</Button></>}>
      {isVendor ? (
        <div className="space-y-2">
          <div>
            <span className="block mb-1 text-xs font-bold text-slate-700">매출처(지점)</span>
            {vendor
              ? <div className="flex items-center gap-2"><Badge tone="blue">{vendor.name}</Badge><Button size="sm" onClick={() => { setVendor(null); setContact('') }}>다시 고르기</Button></div>
              : <>
                  <Input kind="pick" value={q} onChange={e => setQ(e.target.value)} placeholder="매출처 이름 2자 이상" autoFocus />
                  <div className="mt-1 max-h-56 overflow-y-auto">
                    {hits.map(h => <button key={h.id} type="button" className="block w-full text-left px-2 py-1 text-sm hover:bg-slate-100 rounded" onClick={() => setVendor(h)}>{h.name}</button>)}
                    {q.trim().length >= 2 && !hits.length && <p className="px-2 py-1 text-xs text-slate-600">찾는 매출처가 없습니다. 매출처 허브에 먼저 등록해 주세요.</p>}
                  </div>
                </>}
          </div>
          {vendor && (
            <label className="block">
              <span className="block mb-1 text-xs font-bold text-slate-700">담당자 (선택)</span>
              <Select kind="pick" value={contact} onChange={e => setContact(e.target.value)}>
                <option value="">없음</option>
                {contacts.map(c => <option key={c.id} value={c.id}>{c.label}{c.phone ? ` · ${c.phone}` : ''}</option>)}
              </Select>
              {!contacts.length && <span className="block mt-1 text-xs text-slate-600">이 매출처에 등록된 현재 담당자가 없습니다(매출처 허브에서 등록).</span>}
            </label>
          )}
        </div>
      ) : (
        <label className="block"><span className="block mb-1 text-xs font-bold text-slate-700">항목</span><Input value={label} onChange={e => setLabel(e.target.value)} placeholder="예: 접이식 테이블" autoFocus /></label>
      )}
    </Modal>
  )
}

// ───────── 이전 회차에서 가져오기 ─────────
function ImportModal({ sources, post, onClose, onDone }: { sources: Data['import_sources']; post: Post; onClose: () => void; onDone: (id: string) => void }) {
  const [src, setSrc] = useState(sources[0]?.list_id ?? '')
  const [withRows, setWithRows] = useState(true)
  const [busy, setBusy] = useState(false)
  const run = async () => {
    setBusy(true)
    const j = await post({ action: 'list_import', from_list_id: src, with_rows: withRows })
    setBusy(false)
    if (j) onDone(String(j.id))
  }
  return (
    <Modal title="이전 회차에서 명단 가져오기" onClose={onClose}
      footer={<><Button onClick={onClose}>취소</Button><Button variant="primary" disabled={busy || !src} onClick={run}>가져오기</Button></>}>
      <Select kind="pick" value={src} onChange={e => setSrc(e.target.value)}>
        {sources.map(s => <option key={s.list_id} value={s.list_id}>{s.round}회차 · {s.project_name} — {s.name} ({s.rows}줄)</option>)}
      </Select>
      <label className="mt-2 flex items-center gap-1.5 text-sm text-slate-700">
        <input type="checkbox" checked={withRows} onChange={e => setWithRows(e.target.checked)} /> 줄(매출처 · 담당자 · 항목)도 가져오기
      </label>
      <p className="mt-1 text-xs text-slate-600">칸 구성은 그대로 가져오고, 체크 · 값은 비운 채로 시작합니다(이번 회차에 새로 확인).</p>
    </Modal>
  )
}
