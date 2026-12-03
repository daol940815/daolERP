// 퇴사 처리 ③ 담당 지점 엑셀 올리기 (2026-12-04 사용자 요청) — 내려받은 엑셀에 "넘겨받을 직원"을 채워 올리면 한 번에 이관.
// 파일은 브라우저에서 읽는다(서버로 보내지 않음). 이 파일은 읽은 행 → 이관 계획 판정만 하는 순수 함수.
// 실제 이관은 기존 /api/employees/resign action=transfer_vendors (퇴사자의 현재 배정만 처리 — 서버가 다시 확인).
//
// 행 찾기: 숨은 "관리 키" 칸(배정 id) → 없으면 "매출처(지점)" 이름이 하나뿐일 때만.
// 직원 찾기: 드롭다운 값 "이름 직함" 그대로 → 이름만(같은 이름이 하나뿐일 때). "(배정만 종료)" · "종료" = 넘기지 않고 배정만 끝냄.

export const END_ONLY_LABEL = '(배정만 종료)'
export const KEY_HEADER = '관리 키'
export const TO_HEADER = '넘겨받을 직원'
export const VENDOR_HEADER = '매출처(지점)'

export interface UploadVendor { assignment_id: string; vendor_name: string; is_primary: boolean }
export interface UploadTarget { id: string; name: string; position: string | null }

export type PlanKind = 'move' | 'end' | 'skip' | 'error'
export interface PlanRow {
  line: number                 // 엑셀 행 번호
  vendor_name: string
  is_primary: boolean | null
  to_text: string              // 엑셀에 적힌 값
  kind: PlanKind
  assignment_id: string | null
  to_employee_id: string | null
  to_name: string | null
  note: string
}

const norm = (v: unknown) => String(v ?? '').replace(/\s+/g, ' ').trim()

export function targetLabel(t: UploadTarget) { return `${t.name}${t.position ? ` ${t.position}` : ''}` }

/** rows = 시트 전체(header:1 배열). 머리줄은 "넘겨받을 직원"이 있는 줄 */
export function planFromSheet(rows: unknown[][], vendors: UploadVendor[], targets: UploadTarget[]): { plan: PlanRow[]; error: string | null } {
  const h = rows.findIndex(r => (r ?? []).some(c => norm(c) === TO_HEADER))
  if (h < 0) return { plan: [], error: `"${TO_HEADER}" 칸이 있는 머리줄을 찾지 못했습니다. 이 창에서 내려받은 엑셀을 채워 올려 주세요.` }
  const head = rows[h].map(norm)
  const cTo = head.indexOf(TO_HEADER)
  const cKey = head.indexOf(KEY_HEADER)
  const cVendor = head.indexOf(VENDOR_HEADER)
  if (cKey < 0 && cVendor < 0) return { plan: [], error: `"${KEY_HEADER}" · "${VENDOR_HEADER}" 칸이 없습니다. 이 창에서 내려받은 엑셀을 써 주세요.` }

  const byId = new Map(vendors.map(v => [v.assignment_id, v]))
  const byName = new Map<string, UploadVendor[]>()
  for (const v of vendors) byName.set(norm(v.vendor_name), [...(byName.get(norm(v.vendor_name)) ?? []), v])
  const byLabel = new Map(targets.map(t => [norm(targetLabel(t)), t]))
  const byTargetName = new Map<string, UploadTarget[]>()
  for (const t of targets) byTargetName.set(norm(t.name), [...(byTargetName.get(norm(t.name)) ?? []), t])

  const plan: PlanRow[] = []
  const seen = new Set<string>()
  for (let i = h + 1; i < rows.length; i++) {
    const r = rows[i] ?? []
    const key = cKey >= 0 ? norm(r[cKey]) : ''
    const vname = cVendor >= 0 ? norm(r[cVendor]) : ''
    const toText = norm(r[cTo])
    if (!key && !vname) continue   // 빈 줄
    const base = { line: i + 1, vendor_name: vname, to_text: toText, is_primary: null as boolean | null, assignment_id: null as string | null, to_employee_id: null as string | null, to_name: null as string | null }

    let v: UploadVendor | undefined = key ? byId.get(key) : undefined
    if (!v && !key && vname) {
      const cand = byName.get(vname) ?? []
      if (cand.length > 1) { plan.push({ ...base, kind: 'error', note: '같은 이름의 담당 지점이 여러 곳 — 관리 키가 있는 엑셀로 올려 주세요' }); continue }
      v = cand[0]
    }
    if (!v) { plan.push({ ...base, kind: 'skip', note: '지금 담당이 아닙니다(이미 넘겼거나 종료됨)' }); continue }
    const row = { ...base, vendor_name: v.vendor_name, is_primary: v.is_primary, assignment_id: v.assignment_id }
    if (seen.has(v.assignment_id)) { plan.push({ ...row, kind: 'error', note: '같은 지점이 두 번 나옵니다' }); continue }
    seen.add(v.assignment_id)

    if (!toText) { plan.push({ ...row, kind: 'skip', note: '넘겨받을 직원이 비어 있음 — 그대로 둠' }); continue }
    if (toText === END_ONLY_LABEL || toText === '종료' || toText === '배정만 종료') {
      plan.push({ ...row, kind: 'end', note: '넘기지 않고 배정만 종료' }); continue
    }
    let t = byLabel.get(toText)
    if (!t) {
      const cand = byTargetName.get(toText) ?? byTargetName.get(toText.split(' ')[0]) ?? []
      if (cand.length > 1) { plan.push({ ...row, kind: 'error', note: `"${toText}" — 같은 이름 직원이 여러 명, 직함까지 적어 주세요` }); continue }
      t = cand[0]
    }
    if (!t) { plan.push({ ...row, kind: 'error', note: `"${toText}" — 재직 · 로그인 직원 중에서 찾지 못함` }); continue }
    plan.push({ ...row, kind: 'move', to_employee_id: t.id, to_name: targetLabel(t), note: '' })
  }
  if (!plan.length) return { plan, error: '읽을 행이 없습니다.' }
  return { plan, error: null }
}
