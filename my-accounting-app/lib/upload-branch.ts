import type { SupabaseClient } from '@supabase/supabase-js'
import { fetchAllRows } from '@/lib/fetch-all-rows'

// 통장 내역 처리점 채우기 (428, 2026-12-14 · 12-15)
//  · 업로드(/api/upload)에서 중복으로 건너뛴 행
//  · 통합계좌 파일을 "이미 올라온 마지막 거래일 이후만"으로 올릴 때 보내지 않은 기존 행(/api/upload/fill-branch — 넣지 않고 채우기만)
// 원본 칸(금액 · 적요 …)은 건드리지 않고 비어 있는 처리점만 채운다.
// 처리점이 비어 있는 기존 행을 파일 값으로 채운다 — 계좌 · 일자 · 시각 · 입금 · 출금 · 잔액 · 적요가 모두 같은 행만(중복 판정 키와 같은 칸)
export async function fillHandlingBranch(admin: SupabaseClient, rows: { bank_account_id: string | null; tx_date: string; tx_time?: string | null; amount_in: number; amount_out: number; balance?: number | null; description: string; handling_branch?: string | null }[]): Promise<number> {
  const want = rows.filter(r => r.handling_branch && r.bank_account_id)
  if (!want.length) return 0
  const hms = (t: string | null | undefined) => { const m = String(t ?? '').match(/(\d{1,2}):(\d{2})(?::(\d{2}))?/); return m ? `${m[1].padStart(2, '0')}:${m[2]}:${m[3] ?? '00'}` : '' }
  const keyOf = (x: { bank_account_id: string | null; tx_date: string; tx_time?: string | null; amount_in: number | null; amount_out: number | null; balance?: number | null; description: string | null }) =>
    [x.bank_account_id, String(x.tx_date).slice(0, 10), hms(x.tx_time), Math.round(Number(x.amount_in ?? 0)), Math.round(Number(x.amount_out ?? 0)), x.balance == null ? '' : Math.round(Number(x.balance)), (x.description ?? '').trim()].join('|')
  const fileBranch = new Map<string, string>()
  for (const r of want) fileBranch.set(keyOf(r), r.handling_branch!)
  let n = 0
  const byAcct = new Map<string, string[]>()
  for (const r of want) byAcct.set(r.bank_account_id!, [...(byAcct.get(r.bank_account_id!) ?? []), String(r.tx_date).slice(0, 10)])
  for (const [acct, dates] of Array.from(byAcct)) {
    const from = dates.reduce((m, d) => (d < m ? d : m)), to = dates.reduce((m, d) => (d > m ? d : m))
    // 한 계좌 기간이 1000행을 넘을 수 있다 — 페이지로 읽는다
    type Row = { id: string; bank_account_id: string | null; tx_date: string; tx_time: string | null; amount_in: number | null; amount_out: number | null; balance: number | null; description: string | null }
    const r = await fetchAllRows<Row>((f, t) => admin.from('transactions').select('id, bank_account_id, tx_date, tx_time, amount_in, amount_out, balance, description')
      .eq('bank_account_id', acct).gte('tx_date', from).lte('tx_date', to).is('handling_branch', null).order('id').range(f, t))
    if ('error' in r) continue
    const todo = r.data.map(x => ({ id: x.id, b: fileBranch.get(keyOf(x)) })).filter((x): x is { id: string; b: string } => !!x.b)
    for (let i = 0; i < todo.length; i += 20) {
      const res = await Promise.all(todo.slice(i, i + 20).map(x => admin.from('transactions').update({ handling_branch: x.b }).eq('id', x.id).is('handling_branch', null)))
      n += res.filter(x => !x.error).length
    }
  }
  return n
}

// 통합계좌 파일의 행(계좌번호 포함)을 등록 계좌에 이어 채운다 — 계좌번호는 숫자만 비교. 등록되지 않은 계좌의 행은 건너뛴다
export async function fillBranchFromFileRows(admin: SupabaseClient, rows: { account_number?: string | null; tx_date: string; tx_time?: string | null; amount_in: number; amount_out: number; balance?: number | null; description: string; handling_branch?: string | null }[]): Promise<number> {
  const want = rows.filter(r => r.handling_branch && r.account_number)
  if (!want.length) return 0
  const digits = (v: string | null | undefined) => String(v ?? '').replace(/[^0-9]/g, '')
  const { data: accts } = await admin.from('bank_accounts').select('id, account_number')
  const byDigits = new Map<string, string>()
  for (const a of accts ?? []) { const d = digits(a.account_number as string | null); if (d && !byDigits.has(d)) byDigits.set(d, a.id as string) }
  return fillHandlingBranch(admin, want.map(r => ({ ...r, bank_account_id: byDigits.get(digits(r.account_number)) ?? null })))
}
