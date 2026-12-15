import { NextRequest, NextResponse } from 'next/server'
import { createAdminClient } from '@/lib/supabase-server'
import { getCurrentUser } from '@/lib/user-role'
import { fetchAllRows } from '@/lib/fetch-all-rows'
import { contactLabel } from '@/lib/contact-label'
import { PROJECT_COLS, canManageProject, canWriteProject, type ProjectRow } from '@/lib/projects'
import { inChunks, systemPost, viewerOf } from '@/lib/projects-server'
import {
  bareContactName, cleanColumns, coerceVal, isRowDone, normName, valText,
  type ListColumn, type ListRowKind, type ListVals,
} from '@/lib/project-lists'

export const dynamic = 'force-dynamic'

// 프로젝트 체크 명단 (1602 — docs/project-track.md, 시안 docs/mockups/프로젝트_유형_명단_시안.html 4절)
// GET                     — 명단 · 줄(매출처 · 담당자 · 지점 담당은 마스터에서 읽음) · 이전 회차 명단 · 내 권한
// GET ?contacts_of=<id>   — 그 매출처의 현재 담당자(줄 추가 · 매출처 고르기용)
// GET ?download=<list_id> — 엑셀 내려받기
// POST action (참여자 · 마스터 — 아르바이트도 참여 인원이면 가능, 2026-12-10 사용자 "제안대로"):
//   list_save · list_delete(만든 사람 · 담당자 · 마스터) · list_import
//   row_add · rows_paste(dry = 미리 보기) · row_set · row_match · row_delete
// 원칙: 매출처 · 담당자를 못 찾은 줄은 원문만 두고 사람이 고른다(임의 연결 금지). 값을 바꿀 때마다 project_list_log.

const UUID_RE = /^[0-9a-f-]{36}$/i
const uuidOrNull = (x: unknown) => (typeof x === 'string' && UUID_RE.test(x) ? x : null)
const HINT_1602 = '1602 마이그레이션(체크 명단)이 아직 적용되지 않았습니다. SQL 편집기에서 1602_project_lists.sql 을 실행하면 명단을 만들 수 있습니다.'
const missing1602 = (m?: string | null) => !!m && /project_list|relation .* does not exist|schema cache/i.test(m)
type Admin = ReturnType<typeof createAdminClient>

interface ListRow { id: string; project_id: string; name: string; row_kind: ListRowKind; columns: ListColumn[]; done_key: string | null; sort: number; created_by: string | null; created_at: string }
interface RowRow { id: string; list_id: string; vendor_id: string | null; contact_id: string | null; label: string | null; contact_text: string | null; vals: ListVals; sort: number; updated_by: string | null; updated_at: string }
const LIST_COLS = 'id, project_id, name, row_kind, columns, done_key, sort, created_by, created_at'
const ROW_COLS = 'id, list_id, vendor_id, contact_id, label, contact_text, vals, sort, updated_by, updated_at'

async function loadProject(admin: Admin, id: string) {
  const { data } = await admin.from('projects').select(PROJECT_COLS).eq('id', id).is('deleted_at', null).maybeSingle()
  return (data as ProjectRow | null) ?? null
}
async function memberIdsOf(admin: Admin, id: string) {
  const { data } = await admin.from('project_members').select('employee_id').eq('project_id', id)
  return (data ?? []).map(m => m.employee_id as string)
}
async function loadRows(admin: Admin, listIds: string[]) {
  if (!listIds.length) return [] as RowRow[]
  const r = await fetchAllRows<RowRow>((from, to) => admin.from('project_list_rows').select(ROW_COLS).in('list_id', listIds).is('deleted_at', null).order('sort').order('created_at').range(from, to))
  if ('error' in r) throw new Error(r.error)
  return r.data
}

/** 매출처의 현재 담당자(배정) — contact_id → { name, title, phone } */
async function currentContacts(admin: Admin, vendorIds: string[]) {
  const asg = await inChunks(vendorIds, async part => ((await admin.from('contact_assignments')
    .select('contact_id, vendor_id, title, is_representative, contacts(name, phone, merged_into_id)').in('vendor_id', part).is('ended_at', null)).data ?? []) as unknown as
    { contact_id: string; vendor_id: string; title: string | null; is_representative: boolean; contacts: { name: string; phone: string | null; merged_into_id: string | null } | null }[])
  return asg.filter(a => a.contacts && !a.contacts.merged_into_id)
}

// ───────── GET ─────────
export async function GET(req: NextRequest, { params }: { params: { id: string } }) {
  const me = await getCurrentUser()
  if (!me) return NextResponse.json({ error: '로그인이 필요합니다.' }, { status: 401 })
  if (!UUID_RE.test(params.id)) return NextResponse.json({ error: '잘못된 주소입니다.' }, { status: 400 })
  const admin = createAdminClient()
  const sp = req.nextUrl.searchParams

  const co = uuidOrNull(sp.get('contacts_of'))
  if (co) {
    const asg = await currentContacts(admin, [co])
    return NextResponse.json({ contacts: asg.map(a => ({ id: a.contact_id, label: contactLabel(a.contacts!.name, a.title), phone: a.contacts!.phone, rep: a.is_representative }))
      .sort((a, b) => Number(b.rep) - Number(a.rep) || a.label.localeCompare(b.label, 'ko')) })
  }

  const p = await loadProject(admin, params.id)
  if (!p) return NextResponse.json({ error: '프로젝트를 찾지 못했습니다.' }, { status: 404 })
  const members = await memberIdsOf(admin, p.id)
  const v = viewerOf(me)

  const listsRes = await admin.from('project_lists').select(LIST_COLS).eq('project_id', p.id).is('deleted_at', null).order('sort').order('created_at')
  if (listsRes.error) {
    if (missing1602(listsRes.error.message)) return NextResponse.json({ ready: false, hint: HINT_1602 })
    return NextResponse.json({ error: listsRes.error.message }, { status: 500 })
  }
  const lists = (listsRes.data ?? []) as ListRow[]
  let rows: RowRow[]
  try { rows = await loadRows(admin, lists.map(l => l.id)) } catch (e) { return NextResponse.json({ error: (e as Error).message }, { status: 500 }) }

  // 마스터에서 읽는 것 — 매출처 이름 · 담당자(직함 · 연락처) · 지점 담당 직원
  const vendorIds = Array.from(new Set(rows.map(r => r.vendor_id).filter((x): x is string => !!x)))
  const [vends, asg, staff, mineRes] = await Promise.all([
    inChunks(vendorIds, async part => ((await admin.from('vendors').select('id, name').in('id', part)).data ?? []) as { id: string; name: string }[]),
    currentContacts(admin, vendorIds),
    inChunks(vendorIds, async part => ((await admin.from('vendor_staff').select('vendor_id, employee_id, is_primary').in('vendor_id', part).is('ended_at', null)).data ?? []) as { vendor_id: string; employee_id: string; is_primary: boolean }[]),
    me.employeeId ? admin.from('vendor_staff').select('vendor_id').eq('employee_id', me.employeeId).is('ended_at', null) : Promise.resolve({ data: [] as { vendor_id: string }[] }),
  ])
  // 배정이 끝난 담당자도 이름은 보이게(마스터 이름만)
  const missingContacts = Array.from(new Set(rows.map(r => r.contact_id).filter((x): x is string => !!x && !asg.some(a => a.contact_id === x))))
  const oldContacts = await inChunks(missingContacts, async part => ((await admin.from('contacts').select('id, name, phone').in('id', part)).data ?? []) as { id: string; name: string; phone: string | null }[])

  const people = Array.from(new Set([p.owner_id, ...members, ...staff.map(s => s.employee_id), ...rows.map(r => r.updated_by),
    ...rows.flatMap(r => lists.find(l => l.id === r.list_id)?.columns.filter(c => c.type === 'employee').map(c => r.vals[c.key]) ?? [])]
    .filter((x): x is string => typeof x === 'string' && UUID_RE.test(x))))
  const emps = await inChunks(people, async part => ((await admin.from('employees').select('id, name, employment_type').in('id', part)).data ?? []) as { id: string; name: string; employment_type: string | null }[])
  const empName = new Map(emps.map(e => [e.id, e.name]))
  const vName = new Map(vends.map(x => [x.id, x.name]))
  const staffOf = new Map<string, string[]>()
  for (const s of staff.sort((a, b) => Number(b.is_primary) - Number(a.is_primary))) staffOf.set(s.vendor_id, [...(staffOf.get(s.vendor_id) ?? []), s.employee_id])
  const myVendors = new Set(((mineRes.data ?? []) as { vendor_id: string }[]).map(x => x.vendor_id))

  const outRows = rows.map(r => {
    const a = r.contact_id ? asg.find(x => x.contact_id === r.contact_id && x.vendor_id === r.vendor_id) ?? asg.find(x => x.contact_id === r.contact_id) : undefined
    const oc = r.contact_id && !a ? oldContacts.find(x => x.id === r.contact_id) : undefined
    return {
      ...r,
      vendor_name: r.vendor_id ? vName.get(r.vendor_id) ?? '(삭제된 매출처)' : null,
      contact_label: a ? contactLabel(a.contacts!.name, a.title) : oc ? contactLabel(oc.name, null) : null,
      contact_phone: a?.contacts?.phone ?? oc?.phone ?? null,
      staff_names: r.vendor_id ? (staffOf.get(r.vendor_id) ?? []).map(id => empName.get(id) ?? '').filter(Boolean) : [],
      mine: !!r.vendor_id && myVendors.has(r.vendor_id),
      needs_match: lists.find(l => l.id === r.list_id)?.row_kind === 'vendor' && !r.vendor_id,
      updated_by_name: r.updated_by ? empName.get(r.updated_by) ?? null : null,
    }
  })

  // 이전 회차 명단(가져오기용)
  let importSources: { list_id: string; name: string; project_name: string; round: number; rows: number }[] = []
  if (p.series_id) {
    const { data: sib } = await admin.from('projects').select('id, name, round').eq('series_id', p.series_id).neq('id', p.id).is('deleted_at', null)
    const sibs = (sib ?? []) as { id: string; name: string; round: number }[]
    if (sibs.length) {
      const { data: sl } = await admin.from('project_lists').select('id, project_id, name').in('project_id', sibs.map(s => s.id)).is('deleted_at', null)
      const sls = (sl ?? []) as { id: string; project_id: string; name: string }[]
      const cnt = await inChunks(sls.map(x => x.id), async part => ((await admin.from('project_list_rows').select('list_id').in('list_id', part).is('deleted_at', null).limit(20000)).data ?? []) as { list_id: string }[])
      importSources = sls.map(x => { const s = sibs.find(y => y.id === x.project_id)!; return { list_id: x.id, name: x.name, project_name: s.name, round: s.round, rows: cnt.filter(c => c.list_id === x.id).length } })
        .sort((a, b) => b.round - a.round)
    }
  }

  // 직원 칸에서 고를 사람 = 참여자(담당 + 참여 인원)
  const pickPeople = Array.from(new Set([p.owner_id, ...members].filter((x): x is string => !!x))).map(id => ({ id, name: empName.get(id) ?? '' }))

  // 엑셀 내려받기
  const dl = uuidOrNull(sp.get('download'))
  if (dl) {
    const l = lists.find(x => x.id === dl)
    if (!l) return NextResponse.json({ error: '명단을 찾지 못했습니다.' }, { status: 404 })
    const { xlsxResponse } = await import('@/lib/xlsx-export')
    const cols = l.columns.filter(c => !c.hidden)
    const data = outRows.filter(r => r.list_id === l.id).map(r => {
      const o: Record<string, unknown> = l.row_kind === 'vendor'
        ? { '매출처(지점)': r.vendor_name ?? `${r.label ?? ''} (매출처 못 찾음)`, '담당자': r.contact_label ?? r.contact_text ?? '', '연락처': r.contact_phone ?? '', '지점 담당': r.staff_names.join(', ') }
        : { '항목': r.label ?? '' }
      for (const c of cols) {
        const x = r.vals[c.key]
        o[c.label] = c.type === 'check' ? (x === true ? 'O' : '') : c.type === 'employee' ? (typeof x === 'string' ? empName.get(x) ?? '' : '') : x ?? ''
      }
      return o
    })
    return xlsxResponse(data, `${p.name}_${l.name}`.replace(/[\\/?*[\]:]/g, ' '), l.row_kind === 'vendor' ? [24, 18, 16, 10, ...cols.map(() => 12)] : [24, ...cols.map(() => 12)])
  }

  return NextResponse.json({
    ready: true,
    lists: lists.map(l => {
      const rs = outRows.filter(r => r.list_id === l.id)
      return { ...l, total: rs.length, done: rs.filter(r => isRowDone(r.vals, l.done_key)).length, created_by_name: l.created_by ? empName.get(l.created_by) ?? null : null }
    }),
    rows: outRows,
    people: pickPeople,
    import_sources: importSources,
    perms: { write: canWriteProject(v, p, members), manage: canManageProject(v, p), myId: me.employeeId },
  })
}

// ───────── POST ─────────
export async function POST(req: NextRequest, { params }: { params: { id: string } }) {
  const me = await getCurrentUser()
  if (!me) return NextResponse.json({ error: '로그인이 필요합니다.' }, { status: 401 })
  if (!UUID_RE.test(params.id)) return NextResponse.json({ error: '잘못된 주소입니다.' }, { status: 400 })
  const admin = createAdminClient()
  const p = await loadProject(admin, params.id)
  if (!p) return NextResponse.json({ error: '프로젝트를 찾지 못했습니다.' }, { status: 404 })
  const members = await memberIdsOf(admin, p.id)
  const v = viewerOf(me)
  if (!canWriteProject(v, p, members)) {
    return NextResponse.json({ error: '명단은 이 프로젝트 참여자(담당 · 참여 인원)만 고칠 수 있습니다. 담당자에게 참여 인원 추가를 요청해 주세요.' }, { status: 403 })
  }
  const b = await req.json().catch(() => ({})) as Record<string, unknown>
  const action = String(b.action ?? '')
  const who = me.employeeName ?? ''
  const now = () => new Date().toISOString()
  const bad = (m: string, s = 400) => NextResponse.json({ error: m }, { status: s })
  const log = async (rows: { list_id: string; row_id: string | null; col_key: string | null; old_val: string | null; new_val: string | null }[]) => {
    if (rows.length) await admin.from('project_list_log').insert(rows.map(r => ({ ...r, changed_by: me.employeeId })))
  }
  const getList = async (id: unknown) => {
    const lid = uuidOrNull(id)
    if (!lid) return null
    const { data, error } = await admin.from('project_lists').select(LIST_COLS).eq('id', lid).eq('project_id', p.id).is('deleted_at', null).maybeSingle()
    if (error && missing1602(error.message)) throw new Error(HINT_1602)
    return (data as ListRow | null) ?? null
  }
  const touchList = (id: string) => admin.from('project_lists').update({ updated_at: now(), updated_by: me.employeeId }).eq('id', id)

  try {
    // ── 명단 만들기 · 고치기 ──
    if (action === 'list_save') {
      const name = String(b.name ?? '').trim().slice(0, 60)
      if (!name) return bad('명단 이름을 적어 주세요.')
      const cols = cleanColumns(b.columns)
      const doneKey = typeof b.done_key === 'string' && cols.some(c => c.key === b.done_key && c.type === 'check') ? b.done_key : null
      const existing = b.list_id ? await getList(b.list_id) : null
      if (b.list_id && !existing) return bad('명단을 찾지 못했습니다.', 404)
      if (existing) {
        // 값이 든 칸은 지울 수 없다 — 숨김만(기록 보존)
        const dropped = existing.columns.filter(c => !cols.some(x => x.key === c.key))
        if (dropped.length) {
          const rows = await loadRows(admin, [existing.id])
          const used = dropped.filter(c => rows.some(r => { const x = r.vals[c.key]; return x !== null && x !== undefined && x !== '' && x !== false }))
          if (used.length) return bad(`값이 들어 있는 칸(${used.map(c => c.label).join(', ')})은 지울 수 없습니다. 숨김으로 바꿔 주세요.`)
        }
        const { error } = await admin.from('project_lists').update({ name, columns: cols, done_key: doneKey, updated_at: now(), updated_by: me.employeeId }).eq('id', existing.id)
        if (error) return bad(error.message, 500)
        return NextResponse.json({ ok: true, id: existing.id })
      }
      const kind = (b.row_kind === 'free' ? 'free' : 'vendor') as ListRowKind
      const { data: last } = await admin.from('project_lists').select('sort').eq('project_id', p.id).order('sort', { ascending: false }).limit(1)
      const { data, error } = await admin.from('project_lists').insert({
        project_id: p.id, name, row_kind: kind, columns: cols, done_key: doneKey, sort: Number(last?.[0]?.sort ?? -1) + 1, created_by: me.employeeId, updated_by: me.employeeId,
      }).select('id').single()
      if (error) return bad(missing1602(error.message) ? HINT_1602 : error.message, 500)
      await systemPost(admin, p.id, me.employeeId, `${who} 님이 명단 "${name}"을(를) 만들었습니다.`)
      return NextResponse.json({ ok: true, id: data.id })
    }

    if (action === 'list_delete') {
      const l = await getList(b.list_id)
      if (!l) return bad('명단을 찾지 못했습니다.', 404)
      if (!canManageProject(v, p) && l.created_by !== me.employeeId) return bad('명단 삭제는 명단을 만든 사람 · 프로젝트 담당자만 할 수 있습니다.', 403)
      await admin.from('project_lists').update({ deleted_at: now(), deleted_by: me.employeeId }).eq('id', l.id)
      await systemPost(admin, p.id, me.employeeId, `${who} 님이 명단 "${l.name}"을(를) 지웠습니다.`)
      return NextResponse.json({ ok: true })
    }

    // 이전 회차 명단 가져오기 — 칸 구성 + (선택) 줄. 값은 가져오지 않는다(이번 회차에 새로 체크).
    if (action === 'list_import') {
      const src = uuidOrNull(b.from_list_id)
      const { data: sl } = src ? await admin.from('project_lists').select(LIST_COLS).eq('id', src).is('deleted_at', null).maybeSingle() : { data: null }
      const s = sl as ListRow | null
      if (!s) return bad('가져올 명단을 찾지 못했습니다.', 404)
      const { data: sp2 } = await admin.from('projects').select('series_id').eq('id', s.project_id).maybeSingle()
      if (!p.series_id || sp2?.series_id !== p.series_id) return bad('같은 반복 묶음(이전 회차)의 명단만 가져올 수 있습니다.')
      const { data: last } = await admin.from('project_lists').select('sort').eq('project_id', p.id).order('sort', { ascending: false }).limit(1)
      const { data: nl, error } = await admin.from('project_lists').insert({
        project_id: p.id, name: s.name, row_kind: s.row_kind, columns: s.columns, done_key: s.done_key, sort: Number(last?.[0]?.sort ?? -1) + 1, created_by: me.employeeId, updated_by: me.employeeId,
      }).select('id').single()
      if (error) return bad(error.message, 500)
      let n = 0
      if (b.with_rows) {
        const rows = await loadRows(admin, [s.id])
        for (let i = 0; i < rows.length; i += 500) {
          const part = rows.slice(i, i + 500)
          const { error: e2 } = await admin.from('project_list_rows').insert(part.map((r, j) => ({
            list_id: nl.id, vendor_id: r.vendor_id, contact_id: r.contact_id, label: r.label, contact_text: r.contact_text, vals: {}, sort: i + j, created_by: me.employeeId, updated_by: me.employeeId,
          })))
          if (e2) return bad(e2.message, 500)
          n += part.length
        }
      }
      await systemPost(admin, p.id, me.employeeId, `${who} 님이 이전 회차 명단 "${s.name}"을(를) 가져왔습니다${n ? ` (줄 ${n}개)` : ''}.`)
      return NextResponse.json({ ok: true, id: nl.id, rows: n })
    }

    // ── 줄 ──
    if (action === 'row_add') {
      const l = await getList(b.list_id)
      if (!l) return bad('명단을 찾지 못했습니다.', 404)
      const vendorId = l.row_kind === 'vendor' ? uuidOrNull(b.vendor_id) : null
      const label = String(b.label ?? '').trim().slice(0, 200) || null
      if (l.row_kind === 'vendor' && !vendorId) return bad('매출처를 골라 주세요.')
      if (l.row_kind === 'free' && !label) return bad('항목 이름을 적어 주세요.')
      const { data: last } = await admin.from('project_list_rows').select('sort').eq('list_id', l.id).order('sort', { ascending: false }).limit(1)
      const { data, error } = await admin.from('project_list_rows').insert({
        list_id: l.id, vendor_id: vendorId, contact_id: l.row_kind === 'vendor' ? uuidOrNull(b.contact_id) : null, label: l.row_kind === 'free' ? label : null,
        vals: {}, sort: Number(last?.[0]?.sort ?? -1) + 1, created_by: me.employeeId, updated_by: me.employeeId,
      }).select('id').single()
      if (error) return bad(error.message, 500)
      await log([{ list_id: l.id, row_id: data.id, col_key: null, old_val: null, new_val: '줄 추가' }])
      await touchList(l.id)
      return NextResponse.json({ ok: true, id: data.id })
    }

    // 엑셀 붙여 넣기 — rows: 표 칸 배열. vendor 명단 = [매출처, 담당자, ...보이는 칸 순서], free 명단 = [항목, ...보이는 칸 순서]
    if (action === 'rows_paste') {
      const l = await getList(b.list_id)
      if (!l) return bad('명단을 찾지 못했습니다.', 404)
      const raw = (Array.isArray(b.rows) ? b.rows : []).slice(0, 3000)
        .map(r => (Array.isArray(r) ? r.map(x => String(x ?? '').trim()) : []))
        .filter(r => r.some(Boolean))
      if (!raw.length) return bad('붙여 넣은 내용이 없습니다.')
      const cols = l.columns.filter(c => !c.hidden)
      const lead = l.row_kind === 'vendor' ? 2 : 1

      // 매출처 대조 — 이름 · ERP 별칭, 공백 · 법인 표기 무시. 둘 이상이면 못 찾음(임의 연결 금지).
      const vendorOf = new Map<string, string | null>()
      if (l.row_kind === 'vendor') {
        const vr = await fetchAllRows<{ id: string; name: string }>((f, t) => admin.from('vendors').select('id, name').in('type', ['customer', 'both']).eq('is_active', true).range(f, t))
        const ar = await fetchAllRows<{ erp_name: string; vendor_id: string | null }>((f, t) => admin.from('erp_vendor_aliases').select('erp_name, vendor_id').eq('alias_type', 'customer').not('vendor_id', 'is', null).range(f, t))
        if ('error' in vr) return bad(vr.error, 500)
        const byName = new Map<string, Set<string>>()
        const add = (n: string, id: string) => { const k = normName(n); if (!k) return; byName.set(k, (byName.get(k) ?? new Set()).add(id)) }
        for (const x of vr.data) add(x.name, x.id)
        const activeIds = new Set(vr.data.map(x => x.id))
        if (!('error' in ar)) for (const x of ar.data) if (x.vendor_id && activeIds.has(x.vendor_id)) add(x.erp_name, x.vendor_id)
        for (const r of raw) {
          const k = normName(r[0] ?? '')
          if (vendorOf.has(k)) continue
          const s = byName.get(k)
          vendorOf.set(k, s && s.size === 1 ? Array.from(s)[0] : null)
        }
      }
      const vIds = Array.from(new Set(Array.from(vendorOf.values()).filter((x): x is string => !!x)))
      const asg = l.row_kind === 'vendor' ? await currentContacts(admin, vIds) : []
      const contactOf = (vendorId: string | null, text: string) => {
        if (!vendorId || !text) return null
        const n = normName(bareContactName(text))
        const hits = asg.filter(a => a.vendor_id === vendorId && normName(a.contacts!.name) === n)
        return hits.length === 1 ? hits[0].contact_id : null
      }

      const errors: string[] = []
      let noVendor = 0, noContact = 0
      const ins = raw.map((r, i) => {
        const vals: ListVals = {}
        cols.forEach((c, j) => {
          const cell = r[lead + j]
          if (cell === undefined || cell === '') return
          const cv = coerceVal(c, cell)
          if ('error' in cv) { if (errors.length < 20) errors.push(`${i + 1}번째 줄 — ${cv.error}`) } else vals[c.key] = cv.v
        })
        if (l.row_kind === 'free') return { list_id: l.id, vendor_id: null, contact_id: null, label: (r[0] ?? '').slice(0, 200) || null, contact_text: null, vals }
        const vid = vendorOf.get(normName(r[0] ?? '')) ?? null
        const ctext = (r[1] ?? '').slice(0, 100)
        const cid = contactOf(vid, ctext)
        if (!vid) noVendor++
        if (ctext && !cid) noContact++
        return { list_id: l.id, vendor_id: vid, contact_id: cid, label: vid ? null : (r[0] ?? '').slice(0, 200) || null, contact_text: ctext && !cid ? ctext : null, vals }
      }).filter(x => x.vendor_id || x.label)
      const summary = { rows: ins.length, matched: ins.filter(x => x.vendor_id).length, no_vendor: noVendor, no_contact: noContact, errors }
      if (b.dry) {
        return NextResponse.json({ ok: true, dry: true, ...summary, preview: ins.slice(0, 8).map(x => ({ ...x, vendor_name: null })) })
      }
      const { data: last } = await admin.from('project_list_rows').select('sort').eq('list_id', l.id).order('sort', { ascending: false }).limit(1)
      const base = Number(last?.[0]?.sort ?? -1) + 1
      for (let i = 0; i < ins.length; i += 500) {
        const { error } = await admin.from('project_list_rows').insert(ins.slice(i, i + 500).map((x, j) => ({ ...x, sort: base + i + j, created_by: me.employeeId, updated_by: me.employeeId })))
        if (error) return bad(error.message, 500)
      }
      await log([{ list_id: l.id, row_id: null, col_key: null, old_val: null, new_val: `엑셀 붙여 넣기 ${ins.length}줄` }])
      await touchList(l.id)
      await systemPost(admin, p.id, me.employeeId, `${who} 님이 명단 "${l.name}"에 ${ins.length}줄을 붙여 넣었습니다${noVendor ? ` (매출처 못 찾음 ${noVendor}줄 — 명단에서 골라 주세요)` : ''}.`)
      return NextResponse.json({ ok: true, ...summary })
    }

    // 나머지는 줄 하나 또는 여러 개
    const rowIds = (Array.isArray(b.row_ids) ? b.row_ids : [b.row_id]).map(uuidOrNull).filter((x): x is string => !!x).slice(0, 1000)
    if (!rowIds.length) return bad('줄을 찾지 못했습니다.', 404)
    const found = await inChunks(rowIds, async part => ((await admin.from('project_list_rows').select(ROW_COLS).in('id', part).is('deleted_at', null)).data ?? []) as RowRow[])
    const listIds = Array.from(new Set(found.map(r => r.list_id)))
    const { data: ls } = listIds.length ? await admin.from('project_lists').select(LIST_COLS).in('id', listIds).eq('project_id', p.id).is('deleted_at', null) : { data: [] }
    const listById = new Map(((ls ?? []) as ListRow[]).map(l => [l.id, l]))
    const rows = found.filter(r => listById.has(r.list_id))
    if (!rows.length) return bad('줄을 찾지 못했습니다.', 404)

    if (action === 'row_set') {
      const key = String(b.key ?? '')
      const changed: { id: string; vals: ListVals }[] = []
      const logs: Parameters<typeof log>[0] = []
      for (const r of rows) {
        const col = listById.get(r.list_id)!.columns.find(c => c.key === key)
        if (!col) return bad('칸을 찾지 못했습니다.', 404)
        const cv = coerceVal(col, b.value)
        if ('error' in cv) return bad(cv.error)
        if (valText(r.vals[key]) === valText(cv.v)) continue
        const vals = { ...r.vals, [key]: cv.v }
        const { error } = await admin.from('project_list_rows').update({ vals, updated_by: me.employeeId, updated_at: now() }).eq('id', r.id)
        if (error) return bad(error.message, 500)
        changed.push({ id: r.id, vals })
        logs.push({ list_id: r.list_id, row_id: r.id, col_key: key, old_val: valText(r.vals[key]) || null, new_val: valText(cv.v) || null })
      }
      await log(logs)
      return NextResponse.json({ ok: true, changed })
    }

    if (action === 'row_match') {
      const r = rows[0]
      const l = listById.get(r.list_id)!
      const upd: Record<string, unknown> = { updated_by: me.employeeId, updated_at: now() }
      if (l.row_kind === 'vendor') {
        const vid = b.vendor_id === undefined ? r.vendor_id : uuidOrNull(b.vendor_id)
        if (!vid) return bad('매출처를 골라 주세요.')
        upd.vendor_id = vid
        upd.contact_id = b.contact_id === undefined ? (vid === r.vendor_id ? r.contact_id : null) : uuidOrNull(b.contact_id)
        if (upd.contact_id) upd.contact_text = null
        if (vid !== r.vendor_id) upd.label = null
      } else {
        const label = String(b.label ?? '').trim().slice(0, 200)
        if (!label) return bad('항목 이름을 적어 주세요.')
        upd.label = label
      }
      const { error } = await admin.from('project_list_rows').update(upd).eq('id', r.id)
      if (error) return bad(error.message, 500)
      await log([{ list_id: l.id, row_id: r.id, col_key: null, old_val: r.vendor_id ?? r.label, new_val: String(upd.vendor_id ?? upd.label ?? '') }])
      return NextResponse.json({ ok: true })
    }

    if (action === 'row_delete') {
      await admin.from('project_list_rows').update({ deleted_at: now(), updated_by: me.employeeId }).in('id', rows.map(r => r.id))
      await log(rows.map(r => ({ list_id: r.list_id, row_id: r.id, col_key: null, old_val: '줄', new_val: '삭제' })))
      return NextResponse.json({ ok: true, deleted: rows.length })
    }
  } catch (e) {
    return bad((e as Error).message, 500)
  }
  return bad('알 수 없는 작업입니다.')
}
