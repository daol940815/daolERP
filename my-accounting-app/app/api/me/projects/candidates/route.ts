import { notStockDoc } from '@/lib/stock-doc-no'
import { NextRequest, NextResponse } from 'next/server'
import { createAdminClient } from '@/lib/supabase-server'
import { getCurrentUser } from '@/lib/user-role'
import { PROJECT_COLS, SOURCE_LABEL, SOURCE_TYPES, canLinkProject, linkableTypes, type ProjectRow, type SourceType } from '@/lib/projects'
import { HINT_1600, inChunks, isMissing1600, loadMoney, viewerOf } from '@/lib/projects-server'

export const dynamic = 'force-dynamic'

// 원본 연결 후보 (1600 — docs/project-track.md)
// GET ?project=<id>&type=order|tax_invoice|bank|card&from&to&q
//  시스템은 후보만 보여 준다 — 연결은 사람이 누른다. 추천 표시(hint): 메모 · 적요에 프로젝트 이름이 있거나 이미 연결된 업체와 같은 곳.
//  다른 프로젝트에 이미 붙은 원본은 그 프로젝트 이름을 함께 내려준다(연결 버튼 대신).
//  권한: 이 프로젝트에 연결할 수 있는 사람 + 종류별 조회 권한(주문 = 주문 · 발주, 통장 · 카드 · 계산서 = 회계 · 재무).

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/
const UUID_RE = /^[0-9a-f-]{36}$/i
const clean = (s: string) => s.replace(/[%_,()*\\]/g, ' ').trim()
const norm = (s: string | null | undefined) => (s ?? '').replace(/\s+|\(주\)|㈜|주식회사/g, '')

export interface Candidate {
  id: string
  date: string | null
  title: string
  sub: string | null
  amount: number
  direction: 'in' | 'out' | null
  linked_project: { id: string; name: string } | null
  hint: string | null
}

export async function GET(req: NextRequest) {
  const me = await getCurrentUser()
  if (!me) return NextResponse.json({ error: '로그인이 필요합니다.' }, { status: 401 })
  const sp = req.nextUrl.searchParams
  const pid = sp.get('project') ?? ''
  const type = (sp.get('type') ?? '') as SourceType
  if (!UUID_RE.test(pid) || !SOURCE_TYPES.includes(type)) return NextResponse.json({ error: '잘못된 요청입니다.' }, { status: 400 })
  const admin = createAdminClient()
  const v = viewerOf(me)

  const { data: pr, error: pe } = await admin.from('projects').select(PROJECT_COLS).eq('id', pid).is('deleted_at', null).maybeSingle()
  if (pe) return NextResponse.json({ error: isMissing1600(pe.message) ? HINT_1600 : pe.message }, { status: 500 })
  const p = pr as ProjectRow | null
  if (!p) return NextResponse.json({ error: '프로젝트를 찾지 못했습니다.' }, { status: 404 })
  const { data: mem } = await admin.from('project_members').select('employee_id').eq('project_id', p.id)
  if (!canLinkProject(v, p, (mem ?? []).map(m => m.employee_id as string)))
    return NextResponse.json({ error: '원본 연결은 이 프로젝트 참여자 · 회계 · 재무 수정 권한자만 할 수 있습니다.' }, { status: 403 })
  if (!linkableTypes(v).includes(type))
    return NextResponse.json({ error: `${SOURCE_LABEL[type]} 목록은 ${type === 'order' ? '주문 · 발주' : '회계 · 재무'} 조회 권한이 있어야 볼 수 있습니다. 회계 담당에게 연결을 요청해 주세요.` }, { status: 403 })

  const from = DATE_RE.test(sp.get('from') ?? '') ? sp.get('from')! : p.start_date
  const to = DATE_RE.test(sp.get('to') ?? '') ? sp.get('to')! : (p.end_date ?? p.start_date)
  const q = clean(sp.get('q') ?? '')
  const like = `%${q}%`

  let rows: Candidate[] = []
  if (type === 'order') {
    let qq = notStockDoc(admin.from('erp_orders').select('id, order_no, order_date, bank_name, branch_name, staff_name, memo, total_amount'))
      .gte('order_date', from).lte('order_date', to).order('order_date', { ascending: false }).limit(300)
    if (q) qq = qq.or(`order_no.ilike.${like},bank_name.ilike.${like},branch_name.ilike.${like},memo.ilike.${like},staff_name.ilike.${like}`)
    const { data, error } = await qq
    if (error) return NextResponse.json({ error: error.message }, { status: 500 })
    rows = (data ?? []).map(o => ({
      id: o.id as string, date: o.order_date as string, title: `${o.order_no} · ${[o.bank_name, o.branch_name].filter(Boolean).join(' ') || '-'}`,
      sub: [o.staff_name, o.memo].filter(Boolean).join(' · ') || null, amount: Number(o.total_amount) || 0, direction: null, linked_project: null, hint: null,
    }))
  } else if (type === 'tax_invoice') {
    let qq = admin.from('tax_invoices').select('id, issue_date, direction, counterparty_name, item_name, total_amount, note')
      .gte('issue_date', from).lte('issue_date', to).order('issue_date', { ascending: false }).limit(300)
    if (q) qq = qq.or(`counterparty_name.ilike.${like},item_name.ilike.${like},note.ilike.${like}`)
    const { data, error } = await qq
    if (error) return NextResponse.json({ error: error.message }, { status: 500 })
    rows = (data ?? []).map(i => ({
      id: i.id as string, date: i.issue_date as string, title: `${i.direction === 'sales' ? '매출' : '매입'} · ${i.counterparty_name ?? '-'}`,
      sub: [i.item_name, i.note].filter(Boolean).join(' · ') || null, amount: Number(i.total_amount) || 0, direction: i.direction === 'sales' ? 'in' : 'out', linked_project: null, hint: null,
    }))
  } else if (type === 'bank') {
    let qq = admin.from('transactions').select('id, tx_date, description, memo, amount_in, amount_out, account_alias')
      .gte('tx_date', from).lte('tx_date', to).order('tx_date', { ascending: false }).limit(300)
    if (q) qq = qq.or(`description.ilike.${like},memo.ilike.${like}`)
    const { data, error } = await qq
    if (error) return NextResponse.json({ error: error.message }, { status: 500 })
    rows = (data ?? []).map(t => {
      const out = Number(t.amount_out) || 0
      return {
        id: t.id as string, date: t.tx_date as string, title: `${out > 0 ? '출금' : '입금'} · ${t.description ?? '-'}`,
        sub: [t.account_alias, t.memo].filter(Boolean).join(' · ') || null, amount: out > 0 ? out : Number(t.amount_in) || 0, direction: out > 0 ? 'out' : 'in', linked_project: null, hint: null,
      }
    })
  } else {
    let qq = admin.from('card_expenses').select('id, tx_date, merchant_name, merchant_category, user_name, memo, approved_amount, cancel_amount')
      .gte('tx_date', from).lte('tx_date', to).order('tx_date', { ascending: false }).limit(300)
    if (q) qq = qq.or(`merchant_name.ilike.${like},memo.ilike.${like},user_name.ilike.${like}`)
    const { data, error } = await qq
    if (error) return NextResponse.json({ error: error.message }, { status: 500 })
    rows = (data ?? []).map(c => ({
      id: c.id as string, date: c.tx_date as string, title: c.merchant_name ?? '-',
      sub: [c.merchant_category, c.user_name, c.memo].filter(Boolean).join(' · ') || null,
      amount: (Number(c.approved_amount) || 0) - (Number(c.cancel_amount) || 0), direction: 'out', linked_project: null, hint: null,
    }))
  }

  // 이미 붙은 원본 · 추천 표시
  const links = await inChunks(rows.map(r => r.id), async part => ((await admin.from('project_links').select('source_id, project_id').eq('source_type', type).in('source_id', part)).data ?? []) as { source_id: string; project_id: string }[])
  const pids = Array.from(new Set(links.map(l => l.project_id)))
  const names = await inChunks(pids, async part => ((await admin.from('projects').select('id, name').in('id', part)).data ?? []) as { id: string; name: string }[])
  const nameOf = new Map(names.map(n => [n.id, n.name]))
  const linkOf = new Map(links.map(l => [l.source_id, l.project_id]))
  const money = (await loadMoney(admin, [p.id])).get(p.id)!
  const knownVendors = Array.from(new Set(money.lines.map(l => norm(l.counterparty)).filter(x => x.length >= 2)))
  const nameTokens = p.name.split(/\s+/).map(norm).filter(t => t.length >= 2 && !/^\d+$/.test(t))
  for (const r of rows) {
    const lp = linkOf.get(r.id)
    if (lp) { r.linked_project = { id: lp, name: lp === p.id ? '이 프로젝트' : nameOf.get(lp) ?? '다른 프로젝트' }; continue }
    const text = norm(`${r.title} ${r.sub ?? ''}`)
    const tok = nameTokens.find(t => text.includes(t))
    const ven = knownVendors.find(k => text.includes(k))
    r.hint = tok ? `프로젝트명 "${tok}"` : ven ? '이미 연결된 업체' : null
  }
  rows.sort((a, b) => Number(!!a.linked_project) - Number(!!b.linked_project) || Number(!b.hint) - Number(!a.hint) || (b.date ?? '').localeCompare(a.date ?? ''))
  return NextResponse.json({ rows, from, to, truncated: rows.length >= 300 })
}
