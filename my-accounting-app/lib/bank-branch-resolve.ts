import type { SupabaseClient } from '@supabase/supabase-js'
import { loadCurrentBranches, branchKey, type BankBranch } from '@/lib/bank-branches'

// 통장 거래 → 은행 지점 매출처 찾기 (2026-12-14 계산서 · 통장 매칭 미리보기에서 만든 것을 2026-12-21 거래처 자동 연결과 함께 쓰도록 분리)
//  ① 처리점(428) + 우리 계좌의 은행 → 은행 점포 목록(121)  ② 입금자 표기 '은행 약칭 + 점포명'(KB연희동 · 하나은행계동) 또는 '점포명 + 은행'(계동하나은행)
//  점포가 한 매출처로 정해질 때만 돌려준다(같은 이름 점포가 여러 매출처면 쓰지 않는다). 매출처가 연결되지 않은 점포는 대상이 아니다.
//  처리점이 한 계좌 거래의 20% 이상(10건 이상)을 차지하면 우리 거래 지점 · 본부 처리로 보고 단서로 쓰지 않는다.
export interface BranchTx { bank_account_id: string | null; handling_branch?: string | null; counterparty_name: string | null; description: string | null }
export interface BranchHit { vendorId: string; why: string }

// 은행 이름 핵심어 — 'KB국민은행' · '국민은행' · 'KB국민' → '국민'
const bankCore = (s: string) => s.replace(/\s+/g, '').replace(/^(KB|NH|IBK|SC|Sh|BNK|DGB|iM)/i, '').replace(/은행$/, '')
const PREFIX_CORE: [RegExp, string][] = [
  [/^KB(국민)?(은행)?/i, '국민'], [/^국민(은행)?/, '국민'],
  [/^NH(농협)?(은행)?/i, '농협'], [/^농협(은행)?/, '농협'],
  [/^IBK(기업)?(은행)?/i, '기업'], [/^기업(은행)?/, '기업'],
  [/^SC(제일)?(은행)?/i, '제일'], [/^하나(은행)?/, '하나'], [/^신한(은행)?/, '신한'], [/^우리(은행)?/, '우리'],
]
// 뒤에 은행명이 붙는 표기 — '계동하나은행' · '연희동KB'
const SUFFIX_CORE: [RegExp, string][] = [
  [/(KB)?국민은행$/i, '국민'], [/KB$/i, '국민'], [/(NH)?농협은행$/i, '농협'], [/(IBK)?기업은행$/i, '기업'], [/IBK$/i, '기업'],
  [/(SC)?제일은행$/i, '제일'], [/하나은행$/, '하나'], [/신한은행$/, '신한'], [/우리은행$/, '우리'],
]

export async function loadBranchResolver(admin: SupabaseClient, txsForFreq: BranchTx[]): Promise<{ ready: boolean; resolve: (t: BranchTx) => BranchHit | null }> {
  const branches = ((await loadCurrentBranches(admin)) ?? []).filter(b => b.vendor_id)
  if (!branches.length) return { ready: false, resolve: () => null }
  const bankOfAccount = new Map<string, string>()
  const { data: accts } = await admin.from('bank_accounts').select('id, bank_name')
  for (const a of accts ?? []) bankOfAccount.set(a.id as string, (a.bank_name as string) ?? '')

  const findBranch = (core: string, name: string): BankBranch | null => {
    const k = branchKey(name)
    if (k.length < 2) return null
    const hit = branches.filter(b => bankCore(b.group_name) === core && (branchKey(b.branch_name) === k || branchKey(b.display_name) === k))
    return new Set(hit.map(b => b.vendor_id)).size === 1 ? hit[0] : null
  }
  const branchFreq = new Map<string, number>(), acctCount = new Map<string, number>()
  for (const t of txsForFreq) {
    if (!t.bank_account_id) continue
    acctCount.set(t.bank_account_id, (acctCount.get(t.bank_account_id) ?? 0) + 1)
    if (t.handling_branch) { const k = `${t.bank_account_id}|${branchKey(t.handling_branch)}`; branchFreq.set(k, (branchFreq.get(k) ?? 0) + 1) }
  }
  const branchSignal = (t: BranchTx) => {
    if (!t.handling_branch || !t.bank_account_id) return false
    const n = branchFreq.get(`${t.bank_account_id}|${branchKey(t.handling_branch)}`) ?? 0
    return !(n >= 10 && n / Math.max(1, acctCount.get(t.bank_account_id) ?? 0) >= 0.2)
  }
  const tryName = (core: string, rest: string) => findBranch(core, rest) ?? (rest.endsWith('점') ? findBranch(core, rest.slice(0, -1)) : null)

  const resolve = (t: BranchTx): BranchHit | null => {
    const myBank = t.bank_account_id ? bankOfAccount.get(t.bank_account_id) ?? '' : ''
    if (myBank && branchSignal(t)) {
      const b = findBranch(bankCore(myBank), t.handling_branch!)
      if (b?.vendor_id) return { vendorId: b.vendor_id, why: `처리점 "${t.handling_branch}" → 점포 목록 ${b.group_name} ${b.display_name}` }
    }
    const raw = (t.counterparty_name ?? t.description ?? '').trim()
    const who = raw.replace(/\s+/g, '')
    for (const [re, core] of PREFIX_CORE) {
      const m = who.match(re)
      if (!m) continue
      const b = tryName(core, who.slice(m[0].length))
      if (b?.vendor_id) return { vendorId: b.vendor_id, why: `표기 "${raw}" → 점포 목록 ${b.group_name} ${b.display_name}` }
      break
    }
    for (const [re, core] of SUFFIX_CORE) {
      const m = who.match(re)
      if (!m || m.index == null || m.index < 2) continue
      const b = tryName(core, who.slice(0, m.index))
      if (b?.vendor_id) return { vendorId: b.vendor_id, why: `표기 "${raw}" → 점포 목록 ${b.group_name} ${b.display_name}` }
      break
    }
    return null
  }
  return { ready: true, resolve }
}
