'use client'

// 원본 연결 창 (1600, 시안 4번) — 종류 · 기간 · 검색으로 후보를 보고, 골라서 연결한다.
// 시스템은 추천만(프로젝트명이 적힌 메모 · 이미 연결된 업체), 연결은 사람이 누른다. 다른 프로젝트에 붙은 원본은 고를 수 없다.

import { useCallback, useEffect, useState } from 'react'
import { Modal } from '@/components/ui/modal'
import { Badge, Button, Chip, Input, tbl } from '@/components/ui/kit'
import { SOURCE_LABEL, won, type SourceType } from '@/lib/projects'

interface Candidate {
  id: string; date: string | null; title: string; sub: string | null; amount: number
  direction: 'in' | 'out' | null; linked_project: { id: string; name: string } | null; hint: string | null
}

export default function LinkModal({ projectId, types, defaultFrom, defaultTo, onClose, onLinked }: {
  projectId: string
  types: SourceType[]
  defaultFrom: string
  defaultTo: string
  onClose: () => void
  onLinked: () => void
}) {
  const [type, setType] = useState<SourceType>(types[0])
  const [from, setFrom] = useState(defaultFrom)
  const [to, setTo] = useState(defaultTo)
  const [q, setQ] = useState('')
  const [rows, setRows] = useState<Candidate[]>([])
  const [truncated, setTruncated] = useState(false)
  const [loading, setLoading] = useState(false)
  const [sel, setSel] = useState<Set<string>>(new Set())
  const [err, setErr] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)

  const load = useCallback(async () => {
    setLoading(true); setErr(null)
    const res = await fetch(`/api/me/projects/candidates?project=${projectId}&type=${type}&from=${from}&to=${to}&q=${encodeURIComponent(q.trim())}`)
    const j = await res.json().catch(() => ({}))
    setLoading(false)
    if (!res.ok) { setErr(j.error ?? '조회하지 못했습니다.'); setRows([]); return }
    setRows(j.rows ?? []); setTruncated(!!j.truncated); setSel(new Set())
  // q 는 검색 버튼 · Enter 로만 반영
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [projectId, type, from, to])
  useEffect(() => { load() }, [load])

  const toggle = (id: string) => setSel(s => { const n = new Set(s); if (n.has(id)) n.delete(id); else n.add(id); return n })
  const picked = rows.filter(r => sel.has(r.id))
  const total = picked.reduce((s, r) => s + r.amount, 0)

  const link = async () => {
    if (!picked.length) return
    setSaving(true); setErr(null)
    const label = picked.length === 1 ? picked[0].title : `${picked[0].title} 외 ${picked.length - 1}건`
    const res = await fetch(`/api/me/projects/${projectId}`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'link', source_type: type, source_ids: picked.map(r => r.id), amount_total: total, label }),
    })
    const j = await res.json().catch(() => ({}))
    setSaving(false)
    if (!res.ok) { setErr(j.error ?? '연결하지 못했습니다.'); return }
    onLinked()
  }

  return (
    <Modal size="xl" title="원본 연결" onClose={onClose}
      desc="이 프로젝트에서 생긴 주문 · 계산서 · 통장 · 법인카드를 골라 연결합니다. 원본은 바뀌지 않고, 원본 1건은 프로젝트 하나에만 붙습니다."
      footer={<>
        <span className="mr-auto self-center text-sm text-slate-700">{picked.length ? `${picked.length}건 · ${won(total)}원 선택` : '연결할 줄을 골라 주세요'}</span>
        <Button onClick={onClose}>닫기</Button>
        <Button variant="primary" disabled={!picked.length || saving} onClick={link}>{saving ? '연결 중...' : '선택 연결'}</Button>
      </>}>
      <div className="flex flex-wrap items-center gap-1.5">
        {types.map(t => <Chip key={t} on={type === t} onClick={() => setType(t)}>{SOURCE_LABEL[t]}</Chip>)}
        <span className="w-px h-5 bg-slate-300 mx-1" />
        <Input type="date" fieldSize="sm" className="w-36" value={from} onChange={e => e.target.value && setFrom(e.target.value)} />
        <span className="text-slate-500">~</span>
        <Input type="date" fieldSize="sm" className="w-36" value={to} onChange={e => e.target.value && setTo(e.target.value)} />
        <Input fieldSize="sm" className="w-56" value={q} onChange={e => setQ(e.target.value)} onKeyDown={e => { if (e.key === 'Enter') load() }}
          placeholder={type === 'order' ? '주문번호 · 은행 · 지점 · 메모' : type === 'tax_invoice' ? '거래처 · 품목 · 비고' : type === 'bank' ? '적요 · 메모' : '가맹점 · 사용자 · 메모'} />
        <Button size="sm" onClick={load}>검색</Button>
      </div>
      <p className="mt-1.5 text-xs text-slate-600">기간 기본값은 프로젝트 기간 앞뒤 2주입니다. 계약금처럼 미리 나간 돈은 기간을 넓혀 찾으세요.</p>
      {err && <div className="mt-2 px-3 py-2 bg-red-50 text-red-700 text-sm rounded-lg">{err}</div>}
      <div className="mt-2 border border-slate-300 rounded-lg max-h-[50vh] overflow-y-auto">
        <table className={tbl.table}>
          <thead><tr>
            <th className={tbl.th}></th><th className={tbl.th}>날짜</th><th className={tbl.th}>내용</th><th className={tbl.thNum}>금액</th><th className={tbl.th}></th>
          </tr></thead>
          <tbody>
            {loading && <tr><td colSpan={5} className={tbl.empty}>불러오는 중...</td></tr>}
            {!loading && rows.map(r => {
              const taken = !!r.linked_project
              return (
                <tr key={r.id} className={`${tbl.tr} ${taken ? 'text-slate-500' : 'cursor-pointer'}`} onClick={() => !taken && toggle(r.id)}>
                  <td className={tbl.td}><input type="checkbox" disabled={taken} checked={sel.has(r.id)} onChange={() => toggle(r.id)} onClick={e => e.stopPropagation()} /></td>
                  <td className={`${tbl.td} whitespace-nowrap tabular-nums`}>{r.date ?? '-'}</td>
                  <td className={tbl.td}><span className={taken ? '' : tbl.name}>{r.title}</span>{r.sub && <span className={tbl.sub}>{r.sub}</span>}</td>
                  <td className={`${tbl.tdNum} ${r.direction === 'in' ? 'text-blue-700' : ''}`}>{won(r.amount)}</td>
                  <td className={`${tbl.td} whitespace-nowrap`}>
                    {taken ? <Badge>{r.linked_project!.name}</Badge> : r.hint ? <Badge tone="blue">추천 · {r.hint}</Badge> : null}
                  </td>
                </tr>
              )
            })}
            {!loading && !rows.length && <tr><td colSpan={5} className={tbl.empty}>조건에 맞는 {SOURCE_LABEL[type]}이(가) 없습니다.</td></tr>}
          </tbody>
        </table>
      </div>
      {truncated && <p className="mt-1 text-xs text-amber-800">300건까지만 보입니다. 기간을 줄이거나 검색어를 넣어 주세요.</p>}
    </Modal>
  )
}
