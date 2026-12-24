import type { SupabaseClient } from '@supabase/supabase-js'
import { fetchAllRows } from '@/lib/fetch-all-rows'

// ─────────────────────────────────────────────────────────
// 매출처 이름 · 소속 업체 어긋남 판정 (2026-12-17, 시안 docs/mockups/매출처_소속업체_재발방지_시안.html)
//
// 배경(2026-12-16): 매출처 "우리은행 장위지점"이 이름만 우리은행이고 소속 업체(vendors.group_id)는 하나은행이었다.
// 상담일지에 우리은행 › 장위지점으로 맞게 적어도 이름 검사가 이 매출처를 말없이 다시 썼고, 주문에는 소속 업체대로
// "하나은행 / 우리은행 장위지점"이 찍혔다. 화면에서 고칠 방법도 없었다.
//
// 판정 기준: 매출처 이름이 **다른 등록 업체의 이름으로 시작**하는가.
//   - "자기 업체명으로 시작해야 한다"가 아니다 — 하나은행 아래 'EMC실' · 'Club1 PB센터'처럼 업체명 없이 정상인 매출처가 많다.
//   - 자기 업체명으로 시작하면(띄어쓰기 없이 붙어도) 정상. 다른 업체명은 낱말 경계(공백 · 끝)까지 맞아야 하고 가장 긴 이름으로 본다.
//   - 개인 고객 전용 매출처 · 업체 없는 매출처는 대상이 아니다(부르는 쪽에서 뺀다). 개인 고객 업체('개인') 아래의 모임도 대상이 아니다.
// 쓰는 곳: 이름 검사(등록 3곳 · 은행 점포 등록) · 매출처 이름 수정 · 주문 · 상담 저장 · 매출처 목록 표시.
// ─────────────────────────────────────────────────────────

export interface GroupLite { id: string; name: string; is_individual?: boolean | null }

const LEGAL_HEAD = /^\s*(\(주\)|㈜|주식회사)\s*/
const norm = (s: string) => s.replace(LEGAL_HEAD, '').trim().toLowerCase()
const squash = (s: string) => norm(s).replace(/\s+/g, '')

// 이름이 그 업체명으로 "낱말 단위로" 시작하는가 — '우리은행 장위지점' ⊃ '우리은행', '우리은행' = '우리은행'
function startsWithWord(name: string, group: string): boolean {
  const n = norm(name), g = norm(group)
  if (g.length < 2) return false
  return n === g || n.startsWith(g + ' ')
}

/** 매출처 이름이 다른 등록 업체명으로 시작하면 그 업체, 아니면 null */
export function foreignGroupOf(vendorName: string, own: GroupLite | null, groups: GroupLite[]): GroupLite | null {
  if (!own || !vendorName.trim()) return null
  if (own.is_individual) return null   // 개인 고객 업체 아래의 모임('하나은행 OB모임' 등)은 이름이 다른 업체로 시작해도 정상
  // 자기 업체명으로 시작하면 정상(붙여 쓴 이름 포함 — '삼성전자 ○○'가 업체 '삼성' 아래에 있는 경우 등)
  const ownKey = squash(own.name)
  if (ownKey && squash(vendorName).startsWith(ownKey)) return null
  let hit: GroupLite | null = null
  for (const g of groups) {
    if (g.id === own.id) continue
    if (!startsWithWord(vendorName, g.name)) continue
    if (!hit || norm(g.name).length > norm(hit.name).length) hit = g
  }
  return hit
}

/** 업체 이름 앞부분을 다른 업체 이름으로 바꾼 매출처 이름 — '하나은행 강남지점' → '우리은행 강남지점'. 앞부분이 아니면 그대로 */
export function swapGroupPrefix(vendorName: string, from: string, to: string): string {
  const n = vendorName.trim()
  const m = n.match(LEGAL_HEAD)
  const body = m ? n.slice(m[0].length) : n
  if (body.toLowerCase() === from.trim().toLowerCase()) return to.trim()
  if (body.toLowerCase().startsWith(from.trim().toLowerCase() + ' ')) return `${to.trim()} ${body.slice(from.trim().length).trim()}`
  return n
}

export async function loadGroups(admin: SupabaseClient): Promise<GroupLite[]> {
  const r = await fetchAllRows<GroupLite>((f, t) => admin.from('vendor_groups').select('id, name, is_individual').order('id').range(f, t))
  if (!('error' in r)) return r.data
  const p = await fetchAllRows<GroupLite>((f, t) => admin.from('vendor_groups').select('id, name').order('id').range(f, t))   // 115 미적용 환경
  return 'error' in p ? [] : p.data
}

export interface VendorGroupMismatch {
  vendor: { id: string; name: string }
  own: GroupLite        // 지금 소속 업체
  foreign: GroupLite    // 이름이 가리키는 업체
}

/** 매출처 하나의 어긋남 (없으면 null). 개인 고객 전용 매출처 · 업체 없는 매출처 · 병합된 매출처는 대상 아님 */
export async function vendorGroupMismatch(admin: SupabaseClient, vendorId: string, groupsCache?: GroupLite[]): Promise<VendorGroupMismatch | null> {
  let { data: v, error } = await admin.from('vendors')
    .select('id, name, group_id, status, individual_contact_id').eq('id', vendorId).maybeSingle()
  if (error && /individual_contact_id/.test(error.message)) {
    ;({ data: v, error } = await admin.from('vendors').select('id, name, group_id, status').eq('id', vendorId).maybeSingle() as never)
  }
  if (error || !v || !v.group_id || v.status === 'merged') return null
  if ((v as { individual_contact_id?: string | null }).individual_contact_id) return null
  const groups = groupsCache ?? await loadGroups(admin)
  const own = groups.find(g => g.id === v!.group_id) ?? null
  const foreign = foreignGroupOf(v.name as string, own, groups)
  return own && foreign ? { vendor: { id: v.id as string, name: v.name as string }, own, foreign } : null
}

/** 주문 · 상담 저장을 막을 때의 문구 */
export function mismatchBlockMessage(m: VendorGroupMismatch, what: '주문' | '상담'): string {
  return `${what}을 저장하지 않았습니다. 주문처 '${m.vendor.name}'은(는) 소속 업체가 '${m.own.name}'인데 이름이 '${m.foreign.name}'(으)로 시작합니다 — `
    + `이대로 저장하면 "${m.own.name} / ${m.vendor.name}"으로 찍힙니다. 매출처 상세 › 소속 업체 변경에서 먼저 고쳐 주세요`
    + `(거래처 관리 수정 권한). 권한이 없으면 영업지원팀 홍창의 부장 또는 ERP 담당에게 요청하세요.`
}

// 같은 이름의 기존 매출처를 다시 쓰려는데 소속 업체가 고른 업체와 다를 때 (등록 3곳 · 은행 점포 등록)
//   vendor_wrong = 그 매출처 자체가 어긋나 있다(이름은 고른 업체로 시작하는데 소속이 다른 업체) — 2026-12-16 사례. 소속 업체를 고쳐야 한다
//   pick_other   = 그 매출처는 멀쩡하고 지금 고른 업체가 다르다 — 업체를 그쪽으로 골라야 한다
//   old_name     = 입력한 이름이 다른 업체 매출처의 옛 이름으로 남아 있다
export type ReuseKind = 'vendor_wrong' | 'pick_other' | 'old_name'
export interface ReuseMismatch {
  kind: ReuseKind
  vendor: { id: string; name: string }
  existing_group: GroupLite
  selected_group: string
  via_alias: string | null
  message: string
}

export function reuseBlockMessage(kind: ReuseKind, existingName: string, existingGroup: string, selectedGroup: string, viaAlias?: string | null): string {
  if (kind === 'old_name') {
    return `입력한 이름 '${viaAlias ?? ''}'은(는) 매출처 '${existingName}'(소속 업체 ${existingGroup})의 옛 이름으로 남아 있어 새로 등록할 수 없습니다. `
      + `그 매출처가 맞으면 업체를 '${existingGroup}'(으)로 골라 주세요. 다른 곳이면 그 매출처의 옛 이름을 지워야 합니다 — ERP 담당에게 요청하세요.`
  }
  if (kind === 'pick_other') {
    return `같은 이름의 매출처 '${existingName}'이(가) 업체 '${existingGroup}' 소속으로 이미 있습니다(지금 고른 업체: ${selectedGroup}). `
      + `업체를 '${existingGroup}'(으)로 골라 그 매출처를 쓰세요.`
  }
  return `같은 이름의 매출처 '${existingName}'이(가) 이미 있는데 소속 업체가 '${existingGroup}'입니다(지금 고른 업체: ${selectedGroup}). `
    + `이대로 쓰면 주문에 "${existingGroup} / ${existingName}"으로 찍힙니다. 매출처 상세 › 소속 업체 변경에서 먼저 고쳐 주세요`
    + `(거래처 관리 수정 권한 — 없으면 영업지원팀 홍창의 부장 또는 ERP 담당에게 요청).`
}
