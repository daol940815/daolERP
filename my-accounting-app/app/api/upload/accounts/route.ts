import { NextRequest, NextResponse } from 'next/server'
import { createAdminClient } from '@/lib/supabase-server'
import type { AccountPreview } from '@/types/upload'
import { fetchAllRows } from '@/lib/fetch-all-rows'
import { gapKey, type GapRow } from '@/lib/upload-gap'

export const dynamic = 'force-dynamic'
export const maxDuration = 60

// POST /api/upload/accounts
// 통합계좌 파일 업로드 전 확인용 — 파일에 들어 있는 계좌번호들을 받아
// bank_accounts 등록 여부와 "이미 들어온 마지막 거래일"을 돌려준다.
// 화면은 이 값으로 계좌별 업로드 범위(기존 마지막 거래일 이후만)를 기본 제안한다.
export async function POST(req: NextRequest) {
  const admin = createAdminClient()
  // rows(선택): 파일 행의 대조 키 — 마지막 거래일 이전 구간에서 DB에 없는 행(missing)을 찾는다 (2026-12-09)
  const body: { digits?: string[]; rows?: GapRow[] } = await req.json().catch(() => ({}))
  const digits = Array.from(new Set((body.digits ?? []).filter(Boolean)))
  if (!digits.length) return NextResponse.json({ accounts: [] })

  // 계좌번호 표기가 DB마다 다르므로(하이픈 유무) 전량 읽어 숫자만 비교한다.
  // bank_accounts는 수십 건 규모라 전량 조회가 안전하고 빠르다.
  const { data: accts, error } = await admin
    .from('bank_accounts')
    .select('id, bank_name, account_number, account_type')
  if (error) return NextResponse.json({ error: error.message }, { status: 500 })

  const byDigits = new Map<string, { id: string; bank_name: string; account_number: string | null; account_type: string | null }>()
  for (const a of accts ?? []) {
    const d = String(a.account_number ?? '').replace(/[^0-9]/g, '')
    if (d && !byDigits.has(d)) byDigits.set(d, a)
  }

  const matchedIds = digits.map(d => byDigits.get(d)?.id).filter(Boolean) as string[]

  // 계좌별 마지막 거래일·건수 — 계좌 수가 적으므로 계좌별 1회 조회(병렬)
  const stats = new Map<string, { last: string | null; count: number }>()
  await Promise.all(matchedIds.map(async id => {
    const [lastRes, cntRes] = await Promise.all([
      admin.from('transactions').select('tx_date')
        .eq('bank_account_id', id).order('tx_date', { ascending: false }).limit(1).maybeSingle(),
      admin.from('transactions').select('id', { count: 'exact', head: true })
        .eq('bank_account_id', id),
    ])
    stats.set(id, { last: lastRes.data?.tx_date ?? null, count: cntRes.count ?? 0 })
  }))

  // 기존 기간에서 빠진 행 — 계좌마다 파일 첫 거래일 ~ DB 마지막 거래일 구간의 DB 행을 읽어 키(일자 · 시각 · 입금 · 출금 · 잔액)로 대조한다.
  //   같은 키가 여러 번이면 건수로 비교(파일에 2건 · DB에 1건이면 1건이 빠진 것). 읽다 실패한 계좌는 빠진 행을 알 수 없으므로 표시하지 않는다(지금까지의 동작).
  const missing = new Map<string, number[]>()
  const fileRows = Array.isArray(body.rows) ? body.rows.filter(r => r && r.digits && r.d) : []
  await Promise.all(digits.map(async d => {
    const db = byDigits.get(d)
    const last = db ? stats.get(db.id)?.last ?? null : null
    if (!db || !last) return
    const old = fileRows.filter(r => r.digits === d && String(r.d).slice(0, 10) <= last)
    if (!old.length) return
    const from = old.reduce((m, r) => (r.d < m ? r.d : m), old[0].d).slice(0, 10)
    const res = await fetchAllRows<{ tx_date: string; tx_time: string | null; amount_in: number | null; amount_out: number | null; balance: number | null }>((f, t) =>
      admin.from('transactions').select('tx_date, tx_time, amount_in, amount_out, balance')
        .eq('bank_account_id', db.id).gte('tx_date', from).lte('tx_date', last).order('id').range(f, t))
    if ('error' in res) return
    const have = new Map<string, number>()
    for (const x of res.data) { const k = gapKey(x.tx_date, x.tx_time, x.amount_in, x.amount_out, x.balance); have.set(k, (have.get(k) ?? 0) + 1) }
    const out: number[] = []
    for (const r of old) {
      const k = gapKey(r.d, r.t, r.in, r.out, r.bal)
      const n = have.get(k) ?? 0
      if (n > 0) have.set(k, n - 1); else out.push(r.i)
    }
    if (out.length) missing.set(d, out)
  }))

  const accounts: AccountPreview[] = digits.map(d => {
    const db = byDigits.get(d)
    const st = db ? stats.get(db.id) : undefined
    return {
      digits: d,
      bank_account_id: db?.id ?? null,
      db_bank_name: db?.bank_name ?? null,
      db_account_number: db?.account_number ?? null,
      db_account_type: db?.account_type ?? null,
      last_tx_date: st?.last ?? null,
      tx_count: st?.count ?? 0,
      ...(missing.has(d) ? { missing: missing.get(d) } : {}),
    }
  })

  return NextResponse.json({ accounts })
}
