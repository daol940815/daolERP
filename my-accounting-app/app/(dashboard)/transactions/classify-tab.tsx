'use client'

import { useCallback, useEffect, useMemo, useState } from 'react'

import { btnCls, fieldBox } from '@/components/ui/kit'
import { confirmDialog } from '@/components/ui/confirm-dialog'
const won = (n: number) => `${n.toLocaleString('ko-KR')}원`

interface Account { id: string; code: string; name: string; type: string }
interface Suggestion { account_id: string; code: string; name: string; reason: string; vendor_id?: string | null }
interface Group {
  key: string
  first_date: string | null
  last_date: string | null
  kind: 'internal' | 'settlement' | 'card_payment' | 'invoice' | 'general'
  label: string
  count: number
  in_total: number
  out_total: number
  transaction_ids: string[]
  suggestion: Suggestion | null
  pairable?: number
}
interface Types { transfer: number; classified: number; internal: number; settlement: number; card_payment: number; invoice: number; general: number }

const KIND_BADGE: Record<Group['kind'], { label: string; cls: string }> = {
  internal:     { label: '이체 후보', cls: 'bg-amber-100 text-amber-700' },
  settlement:   { label: '카드 정산', cls: 'bg-blue-100 text-blue-700' },
  card_payment: { label: '카드대금', cls: 'bg-purple-100 text-purple-700' },
  invoice:      { label: '계산서 매칭', cls: 'bg-teal-100 text-teal-700' },   // 계산서(세금계산서·계산서)와 이미 연결된 입금·출금
  general:      { label: '일반', cls: 'bg-slate-100 text-slate-700' },
}

// 통장 거래 분류 — 유형(이체·정산·카드대금·계산서매칭)을 갈라낸 뒤 나머지를 유사거래
// 묶음으로 일괄 확정한다. 확정 즉시 은행 분개 생성(멱등). 추천은 추천일 뿐, 확정은 사용자.
// 통장 내역 화면의 '분류 작업' 탭 (옛 /bank-classify 화면 본문) — 기간 없이 미분류 잔여 전체를 묶는다
// (2026-09-30 사용자 승인). 계좌 필터(사이드바 계좌별 바로가기)만 공유한다.
export default function ClassifyTab({ bankAccountId }: { bankAccountId?: string }) {
  const [groups, setGroups] = useState<Group[]>([])
  const [types, setTypes] = useState<Types | null>(null)
  const [total, setTotal] = useState(0)
  const [accounts, setAccounts] = useState<Account[]>([])
  const [loading, setLoading] = useState(true)
  const [busyKey, setBusyKey] = useState<string | null>(null)
  const [pairing, setPairing] = useState(false)
  const [msg, setMsg] = useState<string | null>(null)
  const [search, setSearch] = useState('')
  const [pick, setPick] = useState<Record<string, string>>({})
  // 계좌 필터 표시용 이름 (사이드바 계좌별 바로가기와 공유)
  const [bankName, setBankName] = useState<string | null>(null)
  useEffect(() => {
    if (!bankAccountId) { setBankName(null); return }
    fetch('/api/bank-accounts').then(r => r.json()).then(j => {
      const b = (j.data as { id: string; bank_name: string; account_number?: string | null }[] | undefined)?.find(x => x.id === bankAccountId)
      setBankName(b ? `${b.bank_name}${b.account_number ? ` ${b.account_number}` : ''}` : null)
    }).catch(() => null)
  }, [bankAccountId])

  const showMsg = (m: string) => { setMsg(m); setTimeout(() => setMsg(null), 6000) }

  const load = useCallback(async () => {
    setLoading(true)
    const res = await fetch(`/api/transactions/classify-groups${bankAccountId ? `?bankAccountId=${bankAccountId}` : ''}`, { cache: 'no-store' })
    const json = await res.json()
    if (Array.isArray(json.data)) {
      setGroups(json.data)
      setTypes(json.types)
      setTotal(json.total ?? 0)
      const initial: Record<string, string> = {}
      for (const g of json.data as Group[]) if (g.suggestion) initial[g.key] = g.suggestion.account_id
      setPick(initial)
    } else {
      showMsg(`조회 실패: ${json.error ?? '오류'}`)
    }
    setLoading(false)
  }, [bankAccountId])

  useEffect(() => {
    load()
    fetch('/api/accounts').then(r => r.json()).then(j => setAccounts(j.data ?? []))
  }, [load])

  const sortedAccounts = useMemo(() => {
    const order = (t: string) => (t === 'expense' ? 0 : t === 'income' ? 1 : t === 'asset' ? 2 : 3)
    return [...accounts].sort((a, b) => order(a.type) - order(b.type) || a.code.localeCompare(b.code))
  }, [accounts])

  const filtered = useMemo(
    () => groups.filter(g => !search.trim() || g.label.includes(search.trim())),
    [groups, search],
  )

  const runPairTransfers = async () => {
    if (!(await confirmDialog('자사명(다올) 입출금에서 금액·날짜가 맞는 이체쌍을 찾아 연결합니다. 연결된 쌍은 분개 대상에서 제외됩니다.'))) return
    setPairing(true)
    const res = await fetch('/api/transactions/match-transfers', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({}),
    })
    const json = await res.json()
    setPairing(false)
    if (!res.ok) { showMsg(`이체 연결 실패: ${json.error ?? '오류'}`); return }
    showMsg(`✓ 이체쌍 연결 완료: ${JSON.stringify(json.matched ?? json)}`.slice(0, 120))
    load()
  }

  const confirmGroup = async (g: Group) => {
    const accountId = pick[g.key]
    if (!accountId) { showMsg('계정과목을 선택하세요.'); return }
    const accName = accounts.find(a => a.id === accountId)?.name ?? ''
    if (!(await confirmDialog(`'${g.label}' ${g.count}건 (입금 ${won(g.in_total)} / 출금 ${won(g.out_total)})을 [${accName}] 으로 확정하고 분개를 생성합니다.`))) return
    setBusyKey(g.key)
    const res = await fetch('/api/transactions/bulk-classify', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        transactionIds: g.transaction_ids,
        accountId,
        vendorId: g.suggestion?.vendor_id ?? undefined,
      }),
    })
    const json = await res.json()
    setBusyKey(null)
    if (!res.ok) { showMsg(`확정 실패: ${json.error ?? '오류'}`); return }
    showMsg(`✓ ${g.label}: 확정 ${json.confirmed}건 · 분개 ${json.posted}건${json.failed ? ` · 실패 ${json.failed}` : ''}${json.skippedTransfer ? ` · 이체 제외 ${json.skippedTransfer}` : ''}`)
    load()
  }

  return (
    <div>
      <div className="flex items-start justify-between mb-1">
        <div>
          <p className="text-sm text-slate-600">
            이체·정산·카드대금·계산서매칭을 갈라낸 뒤, 나머지를 유사거래 묶음으로 일괄 확정합니다. 기간과 무관하게 미분류 전체가 대상입니다.
          </p>
        </div>
        <button
          onClick={runPairTransfers}
          disabled={pairing}
          className="px-3 py-1.5 border border-amber-400 text-amber-700 rounded-lg text-sm font-medium hover:bg-amber-50 disabled:opacity-50"
        >
          {pairing ? '연결 중...' : '⇄ 자사명 이체쌍 자동 연결'}
        </button>
      </div>

      {msg && <div className="mb-3 mt-2 px-4 py-2.5 bg-slate-900 text-white text-sm rounded-lg">{msg}</div>}

      {bankAccountId && (
        <div className="mt-2 flex items-center gap-2 px-3 py-1.5 bg-slate-100 text-slate-800 rounded-full text-sm font-medium w-fit">
          <span>{bankName ?? '선택한 계좌'}</span>
          <a href="/transactions?tab=classify" className="ml-1 text-slate-500 hover:text-slate-700 leading-none" title="계좌 필터 해제">✕</a>
        </div>
      )}

      {types && (
        <div className="flex flex-wrap gap-2 my-3 text-xs">
          <span className="px-2.5 py-1.5 bg-slate-50 border border-slate-300 rounded-lg">전체 {total.toLocaleString()}건</span>
          <span className="px-2.5 py-1.5 bg-green-50 border border-green-200 rounded-lg text-green-700">분류완료 {types.classified.toLocaleString()}</span>
          <span className="px-2.5 py-1.5 bg-slate-50 border border-slate-300 rounded-lg">이체 연결됨 {types.transfer.toLocaleString()}</span>
          <span className="px-2.5 py-1.5 bg-amber-50 border border-amber-200 rounded-lg text-amber-700">이체 후보 {types.internal.toLocaleString()}</span>
          <span className="px-2.5 py-1.5 bg-blue-50 border border-blue-200 rounded-lg text-blue-700">카드 정산 {types.settlement.toLocaleString()}</span>
          <span className="px-2.5 py-1.5 bg-purple-50 border border-purple-200 rounded-lg text-purple-700">카드대금 {types.card_payment.toLocaleString()}</span>
          <span className="px-2.5 py-1.5 bg-teal-50 border border-teal-200 rounded-lg text-teal-700" title="계산서와 이미 연결된 입금·출금 — 매출채권·미지급금 상계">계산서 매칭 {types.invoice.toLocaleString()}</span>
          <span className="px-2.5 py-1.5 bg-slate-50 border border-slate-300 rounded-lg">일반 {types.general.toLocaleString()}</span>
        </div>
      )}

      <div className="my-3">
        <input
          value={search}
          onChange={e => setSearch(e.target.value)}
          placeholder="묶음 검색"
          className={fieldBox({ noWidth: true, extra: 'w-56' })}
        />
      </div>

      {loading ? (
        <p className="text-slate-500 text-sm py-10 text-center">불러오는 중...</p>
      ) : filtered.length === 0 ? (
        <p className="text-slate-500 text-sm py-10 text-center">분류할 거래가 없습니다. </p>
      ) : (
        <div className="overflow-x-auto border border-slate-300 rounded-lg">
          <table className="w-full text-sm">
            <thead className="bg-slate-50 text-slate-600 text-xs">
              <tr>
                <th className="px-3 py-2 text-left whitespace-nowrap">유형</th>
                <th className="px-3 py-2 text-left">묶음</th>
                <th className="px-3 py-2 text-left">거래일 범위</th>
                <th className="px-3 py-2 text-right">건수</th>
                <th className="px-3 py-2 text-right">입금 합계</th>
                <th className="px-3 py-2 text-right">출금 합계</th>
                <th className="px-3 py-2 text-left">추천</th>
                <th className="px-3 py-2 text-left">계정과목</th>
                <th className="px-3 py-2"></th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-200">
              {filtered.map(g => (
                <tr key={g.key} className="hover:bg-slate-50">
                  <td className="px-3 py-2 whitespace-nowrap">
                    <span className={`inline-block whitespace-nowrap px-1.5 py-0.5 rounded text-xs font-medium ${KIND_BADGE[g.kind].cls}`}>
                      {KIND_BADGE[g.kind].label}
                    </span>
                  </td>
                  <td className="px-3 py-2 font-medium text-slate-900">
                    {g.label}
                    {g.kind === 'internal' && (
                      <span className="block text-xs font-normal text-amber-600">
                        이체쌍 후보 {g.pairable ?? 0}건 — 위의 &lsquo;이체쌍 자동 연결&rsquo;로 처리, 나머지는 상대계좌 미업로드분(급여통장 등)
                      </span>
                    )}
                  </td>
                  <td className="px-3 py-2 text-xs text-slate-600 whitespace-nowrap tabular-nums">
                    {g.first_date ? (g.first_date === g.last_date ? g.first_date : `${g.first_date} ~ ${g.last_date}`) : '-'}
                  </td>
                  <td className="px-3 py-2 text-right">{g.count.toLocaleString()}</td>
                  <td className="px-3 py-2 text-right tabular-nums">{g.in_total ? won(g.in_total) : '—'}</td>
                  <td className="px-3 py-2 text-right tabular-nums">{g.out_total ? won(g.out_total) : '—'}</td>
                  <td className="px-3 py-2 text-xs">
                    {g.suggestion
                      ? <span className="text-blue-700">{g.suggestion.name} <span className="text-slate-500">({g.suggestion.reason})</span></span>
                      : <span className="text-slate-400">—</span>}
                  </td>
                  <td className="px-3 py-2">
                    {g.kind === 'internal' ? (
                      <span className="text-xs text-slate-500">확정 대상 아님</span>
                    ) : (
                      <select
                        value={pick[g.key] ?? ''}
                        onChange={e => setPick(p => ({ ...p, [g.key]: e.target.value }))}
                        className="border border-slate-400 rounded px-2 py-1 text-xs w-44"
                      >
                        <option value="">선택...</option>
                        {sortedAccounts.map(a => (
                          <option key={a.id} value={a.id}>{a.code} {a.name}</option>
                        ))}
                      </select>
                    )}
                  </td>
                  <td className="px-3 py-2 text-right">
                    {g.kind !== 'internal' && (
                      <button
                        onClick={() => confirmGroup(g)}
                        disabled={busyKey === g.key || !pick[g.key]}
                        className={btnCls('primary', 'sm', 'whitespace-nowrap')}
                      >
                        {busyKey === g.key ? '처리 중...' : '확정'}
                      </button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  )
}
