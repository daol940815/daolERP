import { NextRequest, NextResponse } from 'next/server'
import { cleanContactName, cleanContactTitle } from '@/lib/contact-label'
import { createAdminClient } from '@/lib/supabase-server'
import { syncIndividualVendorName } from '@/lib/individual-customer'
import { mergeContactInto } from '@/lib/contact-merge'
import { applyContactMove } from '@/lib/vendor-change'
import { requireStaff } from '@/lib/customer-staff'
import { buildContactManagerBundle } from '@/lib/contact-manager'
import { getCurrentUser } from '@/lib/user-role'
import { can } from '@/lib/permissions'
import { executeContactDelete, previewContactDelete } from '@/lib/contact-delete'

export const dynamic = 'force-dynamic'

// GET /api/contact-manager            — 목록 번들 (담당자·공백 거래처·미확인 큐·KPI)
// GET /api/contact-manager?search_vendor=하나 — 거래처 검색 (이동 처리·후임 지정용)
// GET /api/contact-manager?delete_preview=<고객 id> — 고객 삭제 미리보기(막는 기록 · 함께 지워지는 것, 125)
export async function GET(req: NextRequest) {
  const admin = createAdminClient()
  const delId = req.nextUrl.searchParams.get('delete_preview')
  if (delId !== null) {
    const pv = await previewContactDelete(admin, delId)
    if ('error' in pv) return NextResponse.json({ error: pv.error }, { status: 400 })
    return NextResponse.json(pv)
  }
  const q = req.nextUrl.searchParams.get('search_vendor')?.trim()
  if (q) {
    const { data, error } = await admin
      .from('vendors').select('id, name')
      .in('type', ['customer', 'both']).neq('status', 'merged')
      .ilike('name', `%${q}%`).order('name').limit(20)
    if (error) return NextResponse.json({ error: error.message }, { status: 500 })
    return NextResponse.json({ vendors: data ?? [] })
  }
  const bundle = await buildContactManagerBundle(admin)
  if ('error' in bundle) return NextResponse.json({ error: bundle.error }, { status: 500 })
  // 자동 판별 확인 대기 (110) — 미적용 환경이면 빈 배열
  let reviews: unknown[] = []
  {
    const { data } = await admin.from('contact_review_events')
      .select('id, contact_id, vendor_id, event_type, source, detail, created_at, contacts(name, code, phone), vendors(name)')
      .eq('status', 'pending').order('created_at', { ascending: false }).limit(300)
    reviews = data ?? []
  }
  // can_edit = 거래처 관리 수정 권한 (등록·배정·연결 버튼 노출용 — 차단은 미들웨어)
  const me = await getCurrentUser()
  // me_name = 로그인 직원 이름 — 화면의 '담당직원: 나'(staff=me) 기본값용 (2026-12-03)
  return NextResponse.json({ ...bundle, reviews, can_edit: !!me && can(me, 'customers', 'edit'), me_name: me?.employeeId ? me.employeeName ?? null : null })
}

// POST /api/contact-manager — 담당자 관리 액션 모음
export async function POST(req: NextRequest) {
  const admin = createAdminClient()
  const body = await req.json().catch(() => null) as Record<string, unknown> | null
  if (!body?.action) return NextResponse.json({ error: 'action이 필요합니다.' }, { status: 400 })
  const action = body.action as string
  const today = new Date().toISOString().slice(0, 10)

  try {
    switch (action) {
      // 고객 삭제 (125) — 아무 기록도 없는 고객만, 사유 필수 · 삭제 기록 보관 (lib/contact-delete.ts). 차단은 미들웨어(거래처 관리 수정)
      case 'delete_contact': {
        const { contact_id, reason } = body as { contact_id: string; reason?: string }
        if (!contact_id) return bad('contact_id가 필요합니다.')
        const me = await getCurrentUser()
        if (!me) return NextResponse.json({ error: '로그인이 필요합니다.' }, { status: 401 })
        if (!can(me, 'customers', 'edit')) return NextResponse.json({ error: '고객 삭제는 거래처 관리 수정 권한이 필요합니다.' }, { status: 403 })
        const r = await executeContactDelete(admin, contact_id, reason ?? '', { employeeId: me.employeeId ?? null, name: me.employeeName ?? null })
        if ('error' in r) return NextResponse.json(r, { status: 400 })
        return NextResponse.json(r)
      }

      // 인물 정보 수정
      case 'update_contact': {
        const { contact_id, name, phone, tel, email, note } = body as {
          contact_id: string; name?: string; phone?: string; tel?: string; email?: string; note?: string }
        if (!contact_id) return bad('contact_id가 필요합니다.')
        const patch: Record<string, string | null> = {}
        if (name !== undefined) {
          if (!name.trim()) return bad('이름은 비울 수 없습니다.')
          patch.name = name.trim()
        }
        if (phone !== undefined) patch.phone = phone.trim() || null
        if (tel !== undefined) patch.tel = tel.trim() || null     // 유선 (116)
        if (email !== undefined) patch.email = email.trim() || null
        if (note !== undefined) patch.note = note.trim() || null
        let { error } = await admin.from('contacts').update(patch).eq('id', contact_id)
        if (error && /\btel\b/i.test(error.message) && 'tel' in patch) {   // 116 미적용 — 유선 빼고 저장
          delete patch.tel
          ;({ error } = await admin.from('contacts').update(patch).eq('id', contact_id))
        }
        if (error) throw error
        // 개인 고객(115): 이름이 바뀌면 고객 전용 매출처 이름도 따라간다(옛 이름은 별칭)
        if (patch.name) await syncIndividualVendorName(admin, contact_id)
        return ok()
      }

      // 신규 인물 (+선택 배정) — 미확인 큐 '신규 인물'과 공백 거래처 '담당자 등록' 겸용
      case 'create_contact': {
        const { name, phone, title, vendor_id, raw_name, staff_employee_id } = body as {
          name: string; phone?: string; title?: string; vendor_id?: string; raw_name?: string; staff_employee_id?: string }
        if (!name?.trim()) return bad('이름이 필요합니다.')
        // 매출처 배정이면 다올 담당 필수 (112, 2026-11-05)
        let staff: string | null = null
        if (vendor_id) {
          const st = await requireStaff(admin, vendor_id, staff_employee_id)
          if ('error' in st) return bad(st.error)
          staff = st.staff
        }
        const { data: c, error } = await admin.from('contacts')
          .insert({ name: cleanContactName(name, title).name, phone: phone?.trim() || null }).select('id').single()
        if (error || !c) throw error ?? new Error('생성 실패')
        if (vendor_id) {
          const { error: ae } = await admin.from('contact_assignments')
            .insert({ contact_id: c.id, vendor_id, title: cleanContactName(name, title).title, started_at: today, ...(staff ? { staff_employee_id: staff } : {}) })
          if (ae) throw ae
          // 주문 표기와 함께 온 경우 명시 연결도 기록 (오타 등 포함 관계가 아니어도 귀속되도록)
          if (raw_name?.trim()) {
            await admin.from('contact_name_links')
              .upsert({ vendor_id, raw_name: raw_name.trim(), contact_id: c.id },
                      { onConflict: 'vendor_id,raw_name' })
          }
        }
        return NextResponse.json({ ok: true, contact_id: c.id })
      }

      // 기존 인물을 거래처에 배정 (공백 거래처 후임 지정)
      case 'assign': {
        const { contact_id, vendor_id, title, is_representative, staff_employee_id } = body as {
          contact_id: string; vendor_id: string; title?: string; is_representative?: boolean; staff_employee_id?: string }
        if (!contact_id || !vendor_id) return bad('contact_id, vendor_id가 필요합니다.')
        const st = await requireStaff(admin, vendor_id, staff_employee_id)
        if ('error' in st) return bad(st.error)
        if (is_representative) {
          const { error: ue } = await admin.from('contact_assignments')
            .update({ is_representative: false })
            .eq('vendor_id', vendor_id).eq('is_representative', true).is('ended_at', null)
          if (ue) throw ue
        }
        const { error } = await admin.from('contact_assignments').insert({
          contact_id, vendor_id, title: cleanContactTitle(title),
          is_representative: !!is_representative, started_at: today, ...(st.staff ? { staff_employee_id: st.staff } : {}) })
        if (error) throw error
        return ok()
      }

      // 이동 처리: 현재 배정 전부 종료 + 새 거래처 배정
      // 이동 처리 · 소속 추가(겸임) — 지점 등록 창의 담당자 이동과 같은 처리(lib/vendor-change.ts, 변경 이력 남김). 2026-12-28 겸임 관리:
      // 종전 move 는 현재 소속을 모두 끝냈다. 이제 끝낼 소속(end_ids)을 고르고, add_affiliation 은 지금 소속을 그대로 두고 하나 더 붙인다.
      case 'move':
      case 'add_affiliation': {
        const { contact_id, to_vendor_id, title, staff_employee_id, end_ids, make_representative } = body as {
          contact_id: string; to_vendor_id: string; title?: string; staff_employee_id?: string; end_ids?: string[]; make_representative?: boolean }
        if (!contact_id || !to_vendor_id) return bad('contact_id, to_vendor_id가 필요합니다.')
        const me = await getCurrentUser()
        const r = await applyContactMove(admin, {
          contactId: contact_id, toVendorId: to_vendor_id, mode: action === 'move' ? 'move' : 'add',
          title: title ?? null, staffEmployeeId: staff_employee_id ?? null,
          endIds: action === 'move' && Array.isArray(end_ids) ? end_ids.map(String) : undefined,
          makeRepresentative: make_representative === true,
        }, { id: me?.employeeId ?? null, name: me?.employeeName ?? null })
        if ('error' in r) return bad(r.error)
        return ok()
      }

      // 배정 종료 (퇴직 등 — 새 소속 없음)
      case 'end_assignment': {
        const { assignment_id } = body as { assignment_id: string }
        if (!assignment_id) return bad('assignment_id가 필요합니다.')
        const { error } = await admin.from('contact_assignments')
          .update({ ended_at: today, is_representative: false }).eq('id', assignment_id)
        if (error) throw error
        return ok()
      }

      // 대표 담당자 지정
      case 'set_representative': {
        const { assignment_id, vendor_id } = body as { assignment_id: string; vendor_id: string }
        if (!assignment_id || !vendor_id) return bad('assignment_id, vendor_id가 필요합니다.')
        const { error: ue } = await admin.from('contact_assignments')
          .update({ is_representative: false })
          .eq('vendor_id', vendor_id).eq('is_representative', true).is('ended_at', null)
        if (ue) throw ue
        const { error } = await admin.from('contact_assignments')
          .update({ is_representative: true }).eq('id', assignment_id)
        if (error) throw error
        return ok()
      }

      // 동명이인 병합: source의 배정·일지·연결·주문·상담 참조를 target으로 이전
      case 'merge': {
        const { source_id, target_id } = body as { source_id: string; target_id: string }
        if (!source_id || !target_id || source_id === target_id) return bad('병합 대상이 올바르지 않습니다.')
        const err = await mergeContactInto(admin, source_id, target_id)
        if (err) throw new Error(err)
        return ok()
      }

      // 같은 번호 다른 고객 확인 (2026-12-28 겸임 관리 — 사용자 확정: 기본 = 합치고 이동)
      //   mode move     : 남길 인물(target_id)로 합치고, 남길 소속(keep_assignment_id) 말고 현재 소속은 오늘 날짜로 끝낸다
      //   mode together : 합치고 현재 소속은 모두 그대로(겸임)
      //   mode distinct : 다른 사람 — 쌍을 남겨 다시 묻지 않는다(611)
      case 'phone_dup_resolve': {
        const { mode, contact_ids, target_id, keep_assignment_id } = body as {
          mode: string; contact_ids: string[]; target_id?: string; keep_assignment_id?: string }
        const ids = Array.from(new Set((contact_ids ?? []).map(String))).filter(Boolean)
        if (ids.length < 2) return bad('두 명 이상이 필요합니다.')
        const me = await getCurrentUser()
        if (mode === 'distinct') {
          const rows: { contact_a: string; contact_b: string; decided_by: string | null }[] = []
          for (let i = 0; i < ids.length; i++) for (let j = i + 1; j < ids.length; j++) {
            const [a, b] = [ids[i], ids[j]].sort()
            rows.push({ contact_a: a, contact_b: b, decided_by: me?.employeeName ?? null })
          }
          const { error } = await admin.from('contact_distinct_pairs').upsert(rows, { onConflict: 'contact_a,contact_b' })
          if (error) return bad(/contact_distinct_pairs|does not exist|schema cache/.test(error.message)
            ? "'다른 사람' 기록에는 611 마이그레이션이 필요합니다 — ERP 담당에게 요청해 주세요." : error.message)
          return ok()
        }
        if (mode !== 'move' && mode !== 'together') return bad('처리 방식이 올바르지 않습니다.')
        if (!target_id || !ids.includes(target_id)) return bad('남길 고객을 골라 주세요.')
        for (const src of ids) {
          if (src === target_id) continue
          const err = await mergeContactInto(admin, src, target_id)
          if (err) throw new Error(err)
        }
        let ended = 0
        if (mode === 'move') {
          if (!keep_assignment_id) return bad('남길 소속을 골라 주세요.')
          const { data: cur } = await admin.from('contact_assignments').select('id').eq('contact_id', target_id).is('ended_at', null)
          const ends = (cur ?? []).map(r => r.id as string).filter(id => id !== keep_assignment_id)
          if (ends.length) {
            const { error } = await admin.from('contact_assignments').update({ ended_at: today, is_representative: false }).in('id', ends)
            if (error) return bad(`합치기는 됐지만 이전 소속을 끝내지 못했습니다: ${error.message}`)
            ended = ends.length
          }
        }
        return NextResponse.json({ ok: true, ended })
      }

      // 확인 대기: 확인 처리 (자동 판별 결과 승인)
      case 'resolve_review': {
        const { event_id } = body as { event_id: string }
        if (!event_id) return bad('event_id가 필요합니다.')
        const me = await getCurrentUser()
        const { error } = await admin.from('contact_review_events')
          .update({ status: 'resolved', resolved_at: new Date().toISOString(), resolved_by: me?.employeeName ?? null })
          .eq('id', event_id)
        if (error) throw error
        return ok()
      }

      // 확인 대기: 동명 충돌 → 기존 후보와 동일인으로 병합 + 확인 처리
      case 'merge_review': {
        const { event_id, source_id, target_id } = body as { event_id: string; source_id: string; target_id: string }
        if (!event_id || !source_id || !target_id || source_id === target_id) return bad('병합 대상이 올바르지 않습니다.')
        const err = await mergeContactInto(admin, source_id, target_id)
        if (err) throw new Error(err)
        const me = await getCurrentUser()
        await admin.from('contact_review_events')
          .update({ status: 'resolved', resolved_at: new Date().toISOString(), resolved_by: me?.employeeName ?? null })
          .eq('id', event_id)
        return ok()
      }

      // 미확인 담당자명: 기존 인물에 연결 (배정 없으면 배정도 생성)
      case 'link_name': {
        const { vendor_id, raw_name, contact_id, title } = body as {
          vendor_id: string; raw_name: string; contact_id: string; title?: string }
        if (!vendor_id || !raw_name?.trim() || !contact_id) return bad('vendor_id, raw_name, contact_id가 필요합니다.')
        const { data: exist, error: qe } = await admin.from('contact_assignments')
          .select('id').eq('vendor_id', vendor_id).eq('contact_id', contact_id).is('ended_at', null).limit(1)
        if (qe) throw qe
        if (!exist?.length) {
          const { error: ae } = await admin.from('contact_assignments')
            .insert({ contact_id, vendor_id, title: cleanContactTitle(title), started_at: today })
          if (ae) throw ae
        }
        const { error } = await admin.from('contact_name_links')
          .upsert({ vendor_id, raw_name: raw_name.trim(), contact_id }, { onConflict: 'vendor_id,raw_name' })
        if (error) throw error
        return ok()
      }

      // 미확인 담당자명: 무시 (비인명 표기 공란 처리)
      case 'ignore_name': {
        const { vendor_id, raw_name } = body as { vendor_id: string; raw_name: string }
        if (!vendor_id || !raw_name?.trim()) return bad('vendor_id, raw_name이 필요합니다.')
        const { error } = await admin.from('contact_name_links')
          .upsert({ vendor_id, raw_name: raw_name.trim(), contact_id: null }, { onConflict: 'vendor_id,raw_name' })
        if (error) throw error
        return ok()
      }

      // 영업일지 기록
      case 'add_activity': {
        const { contact_id, vendor_id, employee_id, activity_date, activity_type, content, next_action } = body as {
          contact_id: string; vendor_id?: string; employee_id?: string
          activity_date?: string; activity_type?: string; content: string; next_action?: string }
        if (!contact_id || !content?.trim()) return bad('contact_id, content가 필요합니다.')
        const { error } = await admin.from('contact_activities').insert({
          contact_id,
          vendor_id: vendor_id || null,
          employee_id: employee_id || null,
          activity_date: activity_date || today,
          activity_type: activity_type || '기타',
          content: content.trim(),
          next_action: next_action?.trim() || null,
        })
        if (error) throw error
        return ok()
      }

      default:
        return bad(`알 수 없는 action: ${action}`)
    }
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e)
    if (/contact_activities|contact_name_links/.test(msg)) {
      return NextResponse.json({ error: '마이그레이션 105(contact_manager)가 아직 실행되지 않았습니다. SQL 편집기에서 105_contact_manager.sql을 실행해 주세요.' }, { status: 400 })
    }
    return NextResponse.json({ error: msg }, { status: 500 })
  }
}

const ok = () => NextResponse.json({ ok: true })
const bad = (m: string) => NextResponse.json({ error: m }, { status: 400 })

