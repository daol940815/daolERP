// 수정본 메일 자동 문구 (2026-12-24 사용자 승인 — 시안 docs/mockups/발주서_품목추가_수정본_시안.html)
//
// 이미 보낸 발주서를 다시 보낼 때만: 제목 앞 '[수정] ' + 본문 첫머리에 삭제 요청 문구와 [변경 내용] 목록.
//  - 변경 내용은 '수정 내용 반영' 기록(erp_po_revisions.changes)에서 만든다 — 마지막 발송 뒤 반영한 것 모두를 합친다.
//  - 업체용 표현: 발주서 줄 번호 없음, 단가는 숫자 없이 '단가 변경'(판매가로 발주하는 매입처에 매입가가 나가지 않게 — 정확한 금액은 첨부 발주서).
//  - 반영 기록이 없으면(수정본 파일만 올림 · 배송지만 바꿈 등) 삭제 요청 문구만.
//  - 처음 보내는 발주서 · 구매 요청서(자사 메일)에는 넣지 않는다.
// 사람이 보내기 전에 고칠 수 있는 추천 문구일 뿐 — 저장하지 않는다.

type Snap = { item_name?: string | null; quantity?: number | string | null; purchase_price?: number | string | null } | null
export interface RevisionChange { action: string; po_line_no: number; before: Snap; after: Snap }
export interface RevisionRecord { revised_at: string; changes: RevisionChange[] }

/** 변경 목록 줄 — 같은 발주서 줄을 여러 번 고쳤으면 처음 값 → 마지막 값으로 합친다 */
export function resendChangeLines(revisions: RevisionRecord[]): string[] {
  const byLine = new Map<number, { first: Snap; last: Snap; order: number }>()
  let n = 0
  for (const r of [...revisions].sort((a, b) => a.revised_at.localeCompare(b.revised_at))) {
    for (const c of r.changes ?? []) {
      const before = c.action === 'add' ? null : c.before
      const after = c.action === 'remove' ? null : c.after
      const cur = byLine.get(c.po_line_no)
      if (!cur) byLine.set(c.po_line_no, { first: before, last: after, order: n++ })
      else cur.last = after
    }
  }
  const name = (s: Snap) => (s?.item_name ?? '').trim() || '품목'
  const qty = (s: Snap) => Number(s?.quantity ?? 0)
  const out: { order: number; text: string }[] = []
  for (const { first, last, order } of Array.from(byLine.values())) {
    if (!first && !last) continue                                   // 넣었다가 다시 뺌
    if (!first) { out.push({ order, text: `${name(last)} ${qty(last).toLocaleString('ko-KR')}개 추가` }); continue }
    if (!last) { out.push({ order, text: `${name(first)} 빠짐` }); continue }
    const parts: string[] = []
    if (qty(first) !== qty(last)) parts.push(`수량 ${qty(first).toLocaleString('ko-KR')} → ${qty(last).toLocaleString('ko-KR')}`)
    if (Number(first.purchase_price ?? 0) !== Number(last.purchase_price ?? 0)) parts.push('단가 변경')
    const renamed = name(first) !== name(last)
    if (!renamed && !parts.length) continue                         // 업체가 볼 변화 없음(다시 연결만)
    out.push({ order, text: renamed ? `${name(first)} → ${name(last)}${parts.length ? `, ${parts.join(', ')}` : ''}` : `${name(last)} ${parts.join(', ')}` })
  }
  return out.sort((a, b) => a.order - b.order).map(x => x.text)
}

/** 본문 첫머리 — sentAt = 마지막 발송 시각(ISO) */
export function resendNoteText(sentAt: string, poNo: string, lines: string[]): string {
  const d = new Date(sentAt)
  const kst = new Date(d.getTime() + 9 * 3600 * 1000)
  const when = `${kst.getUTCMonth() + 1}월 ${kst.getUTCDate()}일`
  const head = `앞서 ${when} 보내드린 발주서(${poNo})는 삭제해 주시고, 이 수정본으로 진행 부탁드립니다.`
  return lines.length ? `${head}\n[변경 내용]\n${lines.map(l => `- ${l}`).join('\n')}` : head
}

export const RESEND_SUBJECT_PREFIX = '[수정] '

/** 프리셋 · 기본 양식에서 채운 제목 · 본문에 자동 문구를 붙인다 (이미 붙어 있으면 그대로) */
export function wrapResendMail(note: string | null | undefined, subject: string, body: string): { subject: string; body: string } {
  if (!note) return { subject, body }
  return {
    subject: subject.startsWith(RESEND_SUBJECT_PREFIX.trim()) ? subject : RESEND_SUBJECT_PREFIX + subject,
    body: body.startsWith(note.split('\n')[0]) ? body : `${note}\n\n${body}`,
  }
}
