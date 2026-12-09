'use client'

import { useCallback, useEffect, useMemo, useState } from 'react'

import { btnCls, fieldBox } from '@/components/ui/kit'
import { confirmDialog } from '@/components/ui/confirm-dialog'
const won = (n: number) => `${n.toLocaleString('ko-KR')}원`

interface Account { id: string; code: string; name: string; type: string }
interface Group {
  key: string
  vendor_id: string | null
  counterparty_name: string
  count: number
  supply_total: number
  invoice_ids: string[]
  date_from: string
  date_to: string
  suggestion: { account_id: string; code: string; name: string; reason: string } | null
}
interface Summary { total: number; classified: number; unclassified: number; groups: number; suggested_groups: number }

// 매입 세금계산서 거래처별 일괄 분류 — "거래처가 곧 계정"인 매입 특성을 이용해
// 그룹 단위로 확정한다. 확정 즉시 분개 자동 생성(멱등), 기본계정 저장 시 다음부터 자동 추천.
// 계산서 내역 화면의 '매입 분류' 탭 (옛 /tax-invoices/classify 화면 본문)
export default function ClassifyTab() {
  const [groups, setGroups] = useState<Group[]>([])
  const [summary, setSummary] = useState<Summary | null>(null)
  const [accounts, setAccounts] = useState<Account[]>([])
  const [loading, setLoading] = useState(true)
  const [busyKey, setBusyKey] = useState<string | null>(null)
  const [msg, setMsg] = useState<string | null>(null)
  const [search, setSearch] = useState('')
  // 계정은 있는데 분개가 없는 건(업로드 자동 분류의 흔적, 422 이전) — 동기화 버튼
  const [missing, setMissing] = useState<{ missing: number; total: number } | null>(null)
  const [syncing, setSyncing] = useState(false)
  const loadMissing = useCallback(() => {
    fetch('/api/tax-invoices/sync-journals', { cache: 'no-store' })
      .then(r => r.json()).then(j => setMissing(j.missing !== undefined ? j : null)).catch(() => null)
  }, [])
  const syncMissing = async () => {
    if (!missing?.missing || syncing) return
    if (!(await confirmDialog(`계정은 지정됐지만 분개가 없는 계산서(매입·매출) ${missing.missing}건(${won(missing.total)})을 지정된 계정으로 전기합니다.`))) return
    setSyncing(true)
    const res = await fetch('/api/tax-invoices/sync-journals', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({}) })
    const json = await res.json()
    setSyncing(false)
    if (!res.ok) { showMsg(`동기화 실패: ${json.error ?? '오류'}`); return }
    showMsg(`분개 동기화: 대상 ${json.targets}건 · 전기 ${json.posted}건${json.failed ? ` · 실패 ${json.failed}건` : ''}`)
    loadMissing(); load()
  }
  // 그룹별 선택 계정(추천으로 초기화) / 기본계정 저장 체크
  const [pick, setPick] = useState<Record<string, string>>({})
  const [saveDefault, setSaveDefault] = useState<Record<string, boolean>>({})

  const showMsg = (m: string) => { setMsg(m); setTimeout(() => setMsg(null), 6000) }

  const load = useCallback(async () => {
    setLoading(true)
    const res = await fetch('/api/tax-invoices/classify-groups?direction=purchase', { cache: 'no-store' })
    const json = await res.json()
    if (Array.isArray(json.data)) {
      setGroups(json.data)
      setSummary(json.summary)
      const initial: Record<string, string> = {}
      const initialDef: Record<string, boolean> = {}
      for (const g of json.data as Group[]) {
        if (g.suggestion) initial[g.key] = g.suggestion.account_id
        initialDef[g.key] = !!g.vendor_id   // 거래처가 연결된 그룹은 기본계정 저장을 기본 on
      }
      setPick(initial)
      setSaveDefault(initialDef)
    } else {
      showMsg(`조회 실패: ${json.error ?? '오류'}`)
    }
    setLoading(false)
  }, [])

  useEffect(() => {
    load()
    loadMissing()
    fetch('/api/accounts').then(r => r.json()).then(j => setAccounts(j.data ?? []))
  }, [load, loadMissing])

  const expenseFirst = useMemo(() => {
    const order = (t: string) => (t === 'expense' ? 0 : t === 'asset' ? 1 : 2)
    return [...accounts].sort((a, b) => order(a.type) - order(b.type) || a.code.localeCompare(b.code))
  }, [accounts])

  const filtered = useMemo(
    () => groups.filter(g => !search.trim() || g.counterparty_name.includes(search.trim())),
    [groups, search],
  )

  const confirmGroup = async (g: Group) => {
    const accountId = pick[g.key]
    if (!accountId) { showMsg('계정과목을 선택하세요.'); return }
    const accName = accounts.find(a => a.id === accountId)?.name ?? ''
    if (!(await confirmDialog(`'${g.counterparty_name}' ${g.count}건(${won(g.supply_total)})을 [${accName}] 으로 확정하고 분개를 생성합니다.`))) return
    setBusyKey(g.key)
    const res = await fetch('/api/tax-invoices/bulk-classify', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        invoiceIds: g.invoice_ids,
        accountId,
        vendorId: g.vendor_id ?? undefined,
        saveAsDefault: !!(saveDefault[g.key] && g.vendor_id),
      }),
    })
    const json = await res.json()
    setBusyKey(null)
    if (!res.ok) { showMsg(`확정 실패: ${json.error ?? '오류'}`); return }
    showMsg(`${g.counterparty_name}: 확정 ${json.classified}건 · 분개 ${json.posted}건${json.skippedConfirmed ? ` · 기확정 건너뜀 ${json.skippedConfirmed}건` : ''}${json.failed ? ` · 실패 ${json.failed}건` : ''}${json.defaultSaved ? ' · 기본계정 저장됨' : ''}`)
    load()
  }

  return (
    <div>
      <div className="mb-1">
        <p className="text-sm text-slate-600">
          미분류 매입 세금계산서를 거래처 단위로 묶어 한 번에 확정합니다. 확정 즉시 분개가 생성되고,
          기본계정을 저장하면 다음 분류부터 자동 추천됩니다.
        </p>
      </div>

      {msg && <div className="mb-3 mt-2 px-4 py-2.5 bg-slate-900 text-white text-sm rounded-lg">{msg}</div>}

      {summary && (
        <div className="flex gap-4 my-3 text-sm">
          <div className="px-3 py-2 bg-slate-50 rounded-lg border border-slate-300">
            미분류 <b>{summary.unclassified.toLocaleString()}</b>건 / 전체 {summary.total.toLocaleString()}건
          </div>
          <div className="px-3 py-2 bg-slate-50 rounded-lg border border-slate-300">
            거래처 그룹 <b>{summary.groups.toLocaleString()}</b>개 (추천 있음 {summary.suggested_groups.toLocaleString()}개)
          </div>
          {missing && missing.missing > 0 && (
            <button onClick={syncMissing} disabled={syncing}
              className="px-3 py-2 rounded-lg border border-amber-300 bg-amber-50 text-amber-800 hover:bg-amber-100 disabled:opacity-50"
              title="업로드 때 자동으로 계정이 채워졌지만 분개가 생기지 않은 건 — 지정된 계정 그대로 전기합니다">
              {syncing ? '전기 중...' : `분개 누락 ${missing.missing.toLocaleString()}건 동기화 — 매입·매출 (${won(missing.total)})`}
            </button>
          )}
        </div>
      )}

      <div className="my-3">
        <input
          value={search}
          onChange={e => setSearch(e.target.value)}
          placeholder="거래처 검색"
          className={fieldBox({ noWidth: true, extra: 'w-56' })}
        />
      </div>

      {loading ? (
        <p className="text-slate-500 text-sm py-10 text-center">불러오는 중...</p>
      ) : filtered.length === 0 ? (
        <p className="text-slate-500 text-sm py-10 text-center">미분류 계산서가 없습니다. </p>
      ) : (
        <div className="overflow-x-auto border border-slate-300 rounded-lg">
          <table className="w-full text-sm">
            <thead className="bg-slate-50 text-slate-600 text-xs">
              <tr>
                <th className="px-3 py-2 text-left">거래처</th>
                <th className="px-3 py-2 text-right">건수</th>
                <th className="px-3 py-2 text-right">공급가 합계</th>
                <th className="px-3 py-2 text-left">기간</th>
                <th className="px-3 py-2 text-left">추천</th>
                <th className="px-3 py-2 text-left">계정과목</th>
                <th className="px-3 py-2 text-center">기본계정</th>
                <th className="px-3 py-2"></th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-200">
              {filtered.map(g => (
                <tr key={g.key} className="hover:bg-slate-50">
                  <td className="px-3 py-2 font-medium text-slate-900">{g.counterparty_name}</td>
                  <td className="px-3 py-2 text-right">{g.count.toLocaleString()}</td>
                  <td className="px-3 py-2 text-right tabular-nums">{won(g.supply_total)}</td>
                  <td className="px-3 py-2 text-xs text-slate-600">{g.date_from.slice(2, 10)} ~ {g.date_to.slice(2, 10)}</td>
                  <td className="px-3 py-2 text-xs">
                    {g.suggestion
                      ? <span className="text-blue-700">{g.suggestion.name} <span className="text-slate-500">({g.suggestion.reason})</span></span>
                      : <span className="text-slate-400">—</span>}
                  </td>
                  <td className="px-3 py-2">
                    <select
                      value={pick[g.key] ?? ''}
                      onChange={e => setPick(p => ({ ...p, [g.key]: e.target.value }))}
                      className="border border-slate-400 rounded px-2 py-1 text-xs w-44"
                    >
                      <option value="">선택...</option>
                      {expenseFirst.map(a => (
                        <option key={a.id} value={a.id}>{a.code} {a.name}</option>
                      ))}
                    </select>
                  </td>
                  <td className="px-3 py-2 text-center">
                    <input
                      type="checkbox"
                      disabled={!g.vendor_id}
                      checked={!!(saveDefault[g.key] && g.vendor_id)}
                      onChange={e => setSaveDefault(s => ({ ...s, [g.key]: e.target.checked }))}
                      title={g.vendor_id ? '이 계정을 거래처 기본계정으로 저장' : '거래처 미연결 — 저장 불가'}
                    />
                  </td>
                  <td className="px-3 py-2 text-right">
                    <button
                      onClick={() => confirmGroup(g)}
                      disabled={busyKey === g.key || !pick[g.key]}
                      className={btnCls('primary', 'sm')}
                    >
                      {busyKey === g.key ? '처리 중...' : `${g.count}건 확정`}
                    </button>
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
