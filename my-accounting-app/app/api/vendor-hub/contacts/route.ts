import { NextRequest, NextResponse } from 'next/server'
import { cleanContactName, cleanContactTitle } from '@/lib/contact-label'
import { createAdminClient } from '@/lib/supabase-server'
import { requireStaff } from '@/lib/customer-staff'
import { getCurrentUser } from '@/lib/user-role'

export const dynamic = 'force-dynamic'

// 거래처 담당자(인물 + 배정)
// GET /api/vendor-hub/contacts?q=이름     → 동일 인물 후보 검색(배정 이력 포함)
// POST body.action:
//   assign_new  { vendor_id, name, phone?, email?, title?, role_memo?, is_representative? }
//               인물 신규 등록 + 배정. 같은 이름 인물이 있으면 후보를 반환하고 보류
//               (force=true면 무조건 신규 인물로 진행)
//   assign      { vendor_id, contact_id, title?, role_memo?, is_representative? }
//               기존 인물 배정 (이동 처리: end_previous=true면 그 인물의 다른 활성 배정 종료)
//   set_staff          { assignment_id, staff_employee_id } — 고객별 다올 담당 변경 (112, 매출처는 비울 수 없음)
//   set_representative { assignment_id }
//   assign_new · assign 은 매출처(customer · both)면 staff_employee_id(다올 담당) 필수 (112, 2026-11-05)
//   end_assignment     { assignment_id }
//   update_assignment  { assignment_id, title?, role_memo?, phone?, tel?, email? }
//               배정의 직함 · 역할 메모 수정 + 인물 연락처(핸드폰 · 유선 · 이메일) 수정 (2026-11-13 사용자 요청 —
//               승진 등으로 직함이 바뀌어도 이력을 새로 만들지 않고 그 자리에서 고친다)
export async function GET(req: NextRequest) {
  const admin = createAdminClient()
  const q = new URL(req.url).searchParams.get('q')?.trim()
  if (!q) return NextResponse.json({ candidates: [] })
  const { data: people, error } = await admin
    .from('contacts').select('id, name, phone, email')
    .ilike('name', `%${q}%`).is('merged_into_id', null).limit(10)
  if (error) return NextResponse.json({ error: error.message }, { status: 500 })
  const out = []
  for (const p of people ?? []) {
    const { data: asgn } = await admin
      .from('contact_assignments')
      .select('title, started_at, ended_at, vendors(name)')
      .eq('contact_id', p.id)
      .order('started_at', { ascending: false })
      .limit(5)
    out.push({
      ...p,
      history: (asgn ?? []).map(a => ({
        vendor_name: (a.vendors as { name?: string } | null)?.name ?? '?',
        title: a.title, started_at: a.started_at, ended_at: a.ended_at,
      })),
    })
  }
  return NextResponse.json({ candidates: out })
}

export async function POST(req: NextRequest) {
  const admin = createAdminClient()
  const body = await req.json().catch(() => ({})) as Record<string, string | boolean | undefined>
  const action = body.action as string
  const todayStr = new Date().toISOString().slice(0, 10)

  const clearRep = async (vendorId: string) => {
    await admin.from('contact_assignments').update({ is_representative: false })
      .eq('vendor_id', vendorId).is('ended_at', null).eq('is_representative', true)
  }

  const doAssign = async (vendorId: string, contactId: string, staffId: string | null) => {
    const { data: dup } = await admin.from('contact_assignments').select('id')
      .eq('vendor_id', vendorId).eq('contact_id', contactId).is('ended_at', null).maybeSingle()
    if (dup) return { error: '이미 배정된 담당자입니다.' }
    if (body.is_representative === true) await clearRep(vendorId)
    const { error } = await admin.from('contact_assignments').insert({
      vendor_id: vendorId, contact_id: contactId,
      ...(staffId ? { staff_employee_id: staffId } : {}),
      title: cleanContactTitle(String(body.title ?? '')),
      role_memo: String(body.role_memo ?? '').trim() || null,
      is_representative: body.is_representative === true,
      started_at: todayStr,
    })
    return error ? { error: error.message } : { ok: true as const }
  }

  if (action === 'assign_new') {
    const vendorId = String(body.vendor_id ?? '')
    const name = cleanContactName(String(body.name ?? '')).name
    if (!vendorId || !name) return NextResponse.json({ error: '거래처와 이름이 필요합니다.' }, { status: 400 })
    const phone = String(body.phone ?? '').trim() || null
    const st = await requireStaff(admin, vendorId, body.staff_employee_id)
    if ('error' in st) return NextResponse.json({ error: st.error }, { status: 400 })

    // 동일 인물 후보: 같은 번호(강한 근거) 또는 같은 이름 — 자동 병합하지 않고 사용자에게 확인
    if (body.force !== true) {
      let cand = phone
        ? (await admin.from('contacts').select('id, name, phone').eq('phone', phone).is('merged_into_id', null)).data ?? []
        : []
      if (!cand.length) {
        cand = (await admin.from('contacts').select('id, name, phone').eq('name', name).is('merged_into_id', null)).data ?? []
      }
      if (cand.length) {
        return NextResponse.json({ needs_confirm: true, candidates: cand })
      }
    }

    const { data: person, error: pErr } = await admin.from('contacts')
      .insert({ name, phone, email: String(body.email ?? '').trim() || null }).select('id').single()
    if (pErr) return NextResponse.json({ error: pErr.message }, { status: 500 })
    const r = await doAssign(vendorId, person.id, st.staff)
    if ('error' in r) return NextResponse.json({ error: r.error }, { status: 400 })
    return NextResponse.json({ ok: true, contact_id: person.id })
  }

  if (action === 'assign') {
    const vendorId = String(body.vendor_id ?? '')
    const contactId = String(body.contact_id ?? '')
    if (!vendorId || !contactId) return NextResponse.json({ error: '거래처와 인물이 필요합니다.' }, { status: 400 })
    const st = await requireStaff(admin, vendorId, body.staff_employee_id)
    if ('error' in st) return NextResponse.json({ error: st.error }, { status: 400 })
    if (body.end_previous === true) {
      // 이동 처리 — 이 인물의 다른 활성 배정을 종료
      await admin.from('contact_assignments')
        .update({ ended_at: todayStr, is_representative: false })
        .eq('contact_id', contactId).is('ended_at', null).neq('vendor_id', vendorId)
    }
    const r = await doAssign(vendorId, contactId, st.staff)
    if ('error' in r) return NextResponse.json({ error: r.error }, { status: 400 })
    return NextResponse.json({ ok: true })
  }

  if (action === 'set_staff') {
    const id = String(body.assignment_id ?? '')
    const { data: row, error: e1 } = await admin.from('contact_assignments').select('vendor_id').eq('id', id).single()
    if (e1) return NextResponse.json({ error: e1.message }, { status: 500 })
    const st = await requireStaff(admin, row.vendor_id as string, body.staff_employee_id)
    if ('error' in st) return NextResponse.json({ error: st.error }, { status: 400 })
    const { error } = await admin.from('contact_assignments').update({ staff_employee_id: st.staff }).eq('id', id)
    if (error) return NextResponse.json({ error: error.message }, { status: 500 })
    return NextResponse.json({ ok: true })
  }

  if (action === 'set_representative') {
    const id = String(body.assignment_id ?? '')
    const { data: row, error: e1 } = await admin.from('contact_assignments')
      .select('vendor_id').eq('id', id).single()
    if (e1) return NextResponse.json({ error: e1.message }, { status: 500 })
    await clearRep(row.vendor_id)
    const { error } = await admin.from('contact_assignments').update({ is_representative: true }).eq('id', id)
    if (error) return NextResponse.json({ error: error.message }, { status: 500 })
    return NextResponse.json({ ok: true })
  }

  if (action === 'update_assignment') {
    const id = String(body.assignment_id ?? '')
    const { data: row, error: e1 } = await admin.from('contact_assignments')
      .select('contact_id, vendor_id, title, role_memo').eq('id', id).single()
    if (e1) return NextResponse.json({ error: e1.message }, { status: 500 })
    const str = (k: string) => (typeof body[k] === 'string' ? (body[k] as string).trim() || null : undefined)
    const aPatch: Record<string, string | null> = {}
    for (const k of ['title', 'role_memo']) { const v = str(k); if (v !== undefined) aPatch[k] = v }
    if (aPatch.title) aPatch.title = aPatch.title.replace(/님$/, '').trim() || null   // 존칭은 표시에서 붙는다
    // 실제로 바뀐 칸만 (같은 값으로 저장하면 이력을 남기지 않는다)
    for (const k of Object.keys(aPatch)) if ((row as Record<string, unknown>)[k] === aPatch[k]) delete aPatch[k]
    if (Object.keys(aPatch).length) {
      const { error } = await admin.from('contact_assignments').update(aPatch).eq('id', id)
      if (error) return NextResponse.json({ error: error.message }, { status: 500 })
      // 변경 이력 (117) — 미적용 환경이면 조용히 건너뛴다(수정 자체는 유지)
      const me = await getCurrentUser()
      await admin.from('contact_assignment_changes').insert(Object.entries(aPatch).map(([field, value]) => ({
        assignment_id: id, contact_id: row.contact_id, vendor_id: row.vendor_id, field,
        old_value: ((row as Record<string, unknown>)[field] as string | null) ?? null, new_value: value,
        changed_by: me?.employeeId ?? null, changed_by_name: me?.employeeName ?? null,
      })))
    }
    const cPatch: Record<string, string | null> = {}
    for (const k of ['phone', 'tel', 'email']) { const v = str(k); if (v !== undefined) cPatch[k] = v }
    if (Object.keys(cPatch).length) {
      let { error } = await admin.from('contacts').update(cPatch).eq('id', row.contact_id)
      if (error && /\btel\b/.test(error.message) && 'tel' in cPatch) {   // 116 미적용 — 유선 빼고 저장
        delete cPatch.tel
        ;({ error } = await admin.from('contacts').update(cPatch).eq('id', row.contact_id))
      }
      if (error) return NextResponse.json({ error: error.message }, { status: 500 })
    }
    return NextResponse.json({ ok: true })
  }

  // 끝난 소속을 다시 배정 (2026-12-29 — 매출처 상세의 이전 담당자 줄 [다시 배정]).
  // 끝난 줄을 되살린다(종료일을 지움) — 새 줄을 만들면 같은 사람이 '지금 1줄 + 이전 1줄'로 남아 사용자가 "동일인이라 깔끔하지 않다"고 했다.
  // 시작일 · 직함 · 역할 메모는 그 줄 그대로, 다올 담당만 고른 값으로. 종료했다가 되살렸다는 사실은 매출처 변경 이력(123)에 남긴다.
  if (action === 'reassign') {
    const id = String(body.assignment_id ?? '')
    const { data: row, error: e1 } = await admin.from('contact_assignments')
      .select('*, contacts(name, merged_into_id)').eq('id', id).maybeSingle()
    if (e1) return NextResponse.json({ error: e1.message }, { status: 500 })
    if (!row) return NextResponse.json({ error: '소속 기록을 찾을 수 없습니다.' }, { status: 404 })
    if (!row.ended_at) return NextResponse.json({ error: '이미 지금 소속입니다.' }, { status: 400 })
    const person = row.contacts as { name?: string; merged_into_id?: string | null } | null
    if (person?.merged_into_id) {
      return NextResponse.json({ error: '다른 고객에 합쳐진 기록입니다 — 합쳐진 고객으로 [담당자 추가]를 해 주세요.' }, { status: 400 })
    }
    const st = await requireStaff(admin, row.vendor_id as string, body.staff_employee_id ?? (row.staff_employee_id as string | null) ?? undefined)
    if ('error' in st) return NextResponse.json({ error: st.error }, { status: 400 })
    const { data: dup } = await admin.from('contact_assignments').select('id')
      .eq('vendor_id', row.vendor_id).eq('contact_id', row.contact_id).is('ended_at', null).maybeSingle()
    if (dup) return NextResponse.json({ error: '이미 배정된 담당자입니다.' }, { status: 400 })
    const { error } = await admin.from('contact_assignments')
      .update({ ended_at: null, ...(st.staff ? { staff_employee_id: st.staff } : {}) }).eq('id', id)
    if (error) return NextResponse.json({ error: error.message }, { status: 500 })
    // 이력 (123 미적용이면 남지 않는다 — 조작은 유지)
    const me = await getCurrentUser()
    await admin.from('vendor_org_changes').insert({
      vendor_id: row.vendor_id, field: 'contact_move',
      old_name: `${person?.name ?? ''} 종료 ${row.ended_at}`, new_name: `${person?.name ?? ''} 다시 배정`,
      reason: '다시 배정', detail: { kind: 'reassign', contact_id: row.contact_id, assignment_id: id, ended_at_was: row.ended_at },
      changed_by: me?.employeeId ?? null, changed_by_name: me?.employeeName ?? null,
    }).then(() => null, () => null)
    return NextResponse.json({ ok: true })
  }

  if (action === 'end_assignment') {
    const id = String(body.assignment_id ?? '')
    const { error } = await admin.from('contact_assignments')
      .update({ ended_at: todayStr, is_representative: false }).eq('id', id)
    if (error) return NextResponse.json({ error: error.message }, { status: 500 })
    return NextResponse.json({ ok: true })
  }

  return NextResponse.json({ error: '알 수 없는 action' }, { status: 400 })
}
