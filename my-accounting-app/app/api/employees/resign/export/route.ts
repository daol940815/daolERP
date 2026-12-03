import { NextRequest, NextResponse } from 'next/server'
import ExcelJS from 'exceljs'
import { createAdminClient } from '@/lib/supabase-server'
import { getCurrentUser } from '@/lib/user-role'
import { can } from '@/lib/permissions'
import { kstToday } from '@/lib/attendance'
import { fetchAllRows } from '@/lib/fetch-all-rows'
import { addDays } from '@/lib/resign'

export const dynamic = 'force-dynamic'

// 퇴사 처리 ③ 업무 정리 — 담당 지점 엑셀 (2026-12-04 사용자 요청: 실무자끼리 배정을 정할 때 엑셀로 보기)
// GET ?employee_id= → 퇴사자의 현재 담당 지점 목록 + 같은 지점 다른 담당자 + 최근 1년 주문 수 · 마지막 주문일
// + 빈 "넘겨받을 직원"(재직 직원 드롭다운) · "메모" 칸. 실제 이관은 퇴사 처리 창에서 한다(이 파일은 보기 · 협의용).
// API_OWNERS: /api/employees → 인사 · 총무 (GET = 조회 권한)

type PgRes<T> = { data: T[] | null; error: { message: string } | null }
const one = <T,>(v: T | T[] | null | undefined): T | null => (Array.isArray(v) ? v[0] ?? null : v ?? null)
const chunks = <T,>(a: T[], n = 150) => Array.from({ length: Math.ceil(a.length / n) }, (_, i) => a.slice(i * n, i * n + n))

export async function GET(req: NextRequest) {
  const me = await getCurrentUser()
  if (!me) return NextResponse.json({ error: '로그인이 필요합니다.' }, { status: 401 })
  if (!(me.isMaster || can(me, 'hr', 'view'))) {
    return NextResponse.json({ error: '담당 지점 엑셀은 인사 · 총무 조회 권한이 필요합니다. 권한은 마스터 계정에 요청하세요.' }, { status: 403 })
  }
  const employeeId = req.nextUrl.searchParams.get('employee_id') ?? ''
  if (!employeeId) return NextResponse.json({ error: 'employee_id가 필요합니다.' }, { status: 400 })
  const admin = createAdminClient()
  const today = kstToday()

  const { data: emp } = await admin.from('employees').select('*').eq('id', employeeId).maybeSingle()
  if (!emp) return NextResponse.json({ error: '직원을 찾을 수 없습니다.' }, { status: 404 })

  // 1) 퇴사자의 현재 담당
  type VS = { id: string; vendor_id: string; is_primary: boolean; started_at: string | null; vendor: { id: string; name: string; parent_vendor_id?: string | null } | { id: string; name: string; parent_vendor_id?: string | null }[] | null }
  let vsRes = await admin.from('vendor_staff').select('id, vendor_id, is_primary, started_at, vendor:vendors(id, name, parent_vendor_id)')
    .eq('employee_id', employeeId).is('ended_at', null) as unknown as PgRes<VS>
  if (vsRes.error) {   // 120(상위 조직) 미적용 환경
    vsRes = await admin.from('vendor_staff').select('id, vendor_id, is_primary, started_at, vendor:vendors(id, name)')
      .eq('employee_id', employeeId).is('ended_at', null) as unknown as PgRes<VS>
  }
  if (vsRes.error) return NextResponse.json({ error: vsRes.error.message }, { status: 500 })
  const mine = (vsRes.data ?? []).map(v => ({ ...v, vendor: one(v.vendor) }))
  const vendorIds = Array.from(new Set(mine.map(v => v.vendor_id)))

  // 2) 상위 조직 이름 · 같은 지점 다른 담당자 · 별칭(업로드 주문 연결) · 주문
  const parentIds = Array.from(new Set(mine.map(v => v.vendor?.parent_vendor_id).filter((x): x is string => !!x)))
  const parentName = new Map<string, string>()
  const others = new Map<string, string[]>()
  const aliasToVendor = new Map<string, string>()
  for (const ids of chunks(parentIds)) {
    const { data } = await admin.from('vendors').select('id, name').in('id', ids)
    for (const p of data ?? []) parentName.set(p.id as string, p.name as string)
  }
  for (const ids of chunks(vendorIds)) {
    const [st, al] = await Promise.all([
      admin.from('vendor_staff').select('vendor_id, is_primary, employee:employees(name)').in('vendor_id', ids).is('ended_at', null).neq('employee_id', employeeId),
      admin.from('erp_vendor_aliases').select('id, vendor_id').eq('alias_type', 'customer').in('vendor_id', ids),
    ])
    for (const s of (st.data ?? []) as { vendor_id: string; is_primary: boolean; employee: { name: string } | { name: string }[] | null }[]) {
      const n = one(s.employee)?.name
      if (!n) continue
      const arr = others.get(s.vendor_id) ?? []
      arr.push(`${n}${s.is_primary ? '(주)' : ''}`)
      others.set(s.vendor_id, arr)
    }
    for (const a of (al.data ?? []) as { id: string; vendor_id: string }[]) aliasToVendor.set(a.id, a.vendor_id)
  }
  const since = addDays(today, -365)
  const orderStat = new Map<string, { n: number; last: string }>()
  const bump = (vid: string | undefined | null, d: string) => {
    if (!vid) return
    const s = orderStat.get(vid) ?? { n: 0, last: '' }
    s.n++; if (d > s.last) s.last = d
    orderStat.set(vid, s)
  }
  type O = { vendor_id: string | null; customer_alias_id: string | null; order_date: string }
  for (const ids of chunks(vendorIds)) {
    const r = await fetchAllRows<O>((f, t) => admin.from('erp_orders').select('vendor_id, customer_alias_id, order_date')
      .in('vendor_id', ids).is('canceled_at', null).gte('order_date', since).range(f, t) as unknown as PromiseLike<PgRes<O>>)
    if (!('error' in r)) for (const o of r.data) bump(o.vendor_id, o.order_date)
  }
  for (const ids of chunks(Array.from(aliasToVendor.keys()))) {
    const r = await fetchAllRows<O>((f, t) => admin.from('erp_orders').select('vendor_id, customer_alias_id, order_date')
      .in('customer_alias_id', ids).is('vendor_id', null).is('canceled_at', null).gte('order_date', since).range(f, t) as unknown as PromiseLike<PgRes<O>>)
    if (!('error' in r)) for (const o of r.data) bump(aliasToVendor.get(o.customer_alias_id ?? ''), o.order_date)
  }

  // 3) 넘겨받을 직원 후보 (재직 · 로그인 계정 있음)
  const { data: targets } = await admin.from('employees').select('name, position').eq('is_active', true)
    .neq('id', employeeId).not('auth_user_id', 'is', null).order('name')
  const targetNames = (targets ?? []).map(t => `${t.name}${t.position ? ` ${t.position}` : ''}`)

  const rows = mine.map(v => {
    const st = orderStat.get(v.vendor_id)
    return {
      parent: v.vendor?.parent_vendor_id ? parentName.get(v.vendor.parent_vendor_id) ?? '' : '',
      name: v.vendor?.name ?? '(이름 없음)',
      kind: v.is_primary ? '주담당' : '부담당',
      started: v.started_at ?? '',
      others: (others.get(v.vendor_id) ?? []).join(', '),
      orders: st?.n ?? 0,
      last: st?.last ?? '',
    }
  }).sort((a, b) => b.orders - a.orders || a.parent.localeCompare(b.parent, 'ko') || a.name.localeCompare(b.name, 'ko'))

  // ── 엑셀 ──
  const wb = new ExcelJS.Workbook()
  const ws = wb.addWorksheet('담당 지점')
  const font = { name: '맑은 고딕', size: 10 }
  const resignDate = (emp.resign_date as string | null) ?? '미정'
  ws.mergeCells('A1:J1')
  ws.getCell('A1').value = `퇴사자 담당 지점 — ${emp.name}${emp.position ? ` ${emp.position}` : ''} (퇴사일 ${resignDate})`
  ws.getCell('A1').font = { ...font, size: 13, bold: true }
  ws.mergeCells('A2:J2')
  ws.getCell('A2').value = `작성 ${today} · 현재 담당 ${rows.length}곳 · 주문은 최근 1년(${since} ~, 취소 제외) · "넘겨받을 직원" 칸은 목록에서 고르거나 직접 적고, 실제 이관은 ERP 퇴사 처리 ③에서 합니다.`
  ws.getCell('A2').font = { ...font, color: { argb: 'FF475569' } }
  const head = ['번호', '상위 조직', '매출처(지점)', '구분', '담당 시작일', '같은 지점 다른 담당자', '최근 1년 주문', '마지막 주문일', '넘겨받을 직원', '메모']
  const hr = ws.getRow(4)
  head.forEach((h, i) => {
    const c = hr.getCell(i + 1)
    c.value = h; c.font = { ...font, bold: true }
    c.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFE2E8F0' } }
    c.alignment = { horizontal: 'center', vertical: 'middle', wrapText: true }
  })
  hr.height = 22
  const border = { style: 'thin' as const, color: { argb: 'FF94A3B8' } }
  rows.forEach((r, i) => {
    const row = ws.getRow(5 + i)
    const vals = [i + 1, r.parent, r.name, r.kind, r.started, r.others, r.orders, r.last, '', '']
    vals.forEach((v, j) => {
      const c = row.getCell(j + 1)
      c.value = v; c.font = font
      c.alignment = { vertical: 'middle', horizontal: [0, 3, 4, 6, 7].includes(j) ? 'center' : 'left', wrapText: j === 5 || j === 9 }
      if (j >= 8) c.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFFEF9C3' } }   // 실무자 기입 칸
    })
    if (targetNames.length) {
      row.getCell(9).dataValidation = {
        type: 'list', allowBlank: true, showErrorMessage: false,
        formulae: [`'직원 목록'!$A$2:$A$${targetNames.length + 1}`],
      }
    }
  })
  for (let r = 4; r <= 4 + rows.length; r++) for (let c = 1; c <= head.length; c++) ws.getRow(r).getCell(c).border = { top: border, left: border, bottom: border, right: border }
  if (!rows.length) { ws.getCell('A5').value = '현재 담당 지점이 없습니다.'; ws.getCell('A5').font = font }
  ;[6, 18, 26, 8, 12, 28, 11, 12, 18, 30].forEach((w, i) => { ws.getColumn(i + 1).width = w })
  ws.views = [{ state: 'frozen', ySplit: 4 }]
  ws.autoFilter = { from: { row: 4, column: 1 }, to: { row: 4 + Math.max(rows.length, 1), column: head.length } }

  const ls = wb.addWorksheet('직원 목록')
  ls.getCell('A1').value = '넘겨받을 수 있는 직원 (재직 · 로그인 계정 있음)'
  ls.getCell('A1').font = { ...font, bold: true }
  targetNames.forEach((n, i) => { ls.getCell(`A${i + 2}`).value = n; ls.getCell(`A${i + 2}`).font = font })
  ls.getColumn(1).width = 30

  const buf = await wb.xlsx.writeBuffer()
  const fileName = `퇴사자_담당지점_${emp.name}_${today}.xlsx`
  return new NextResponse(Buffer.from(buf as ArrayBuffer), {
    headers: {
      'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      'Content-Disposition': `attachment; filename*=UTF-8''${encodeURIComponent(fileName)}`,
      'Cache-Control': 'no-store',
    },
  })
}
