'use client'
// 임금명세서 미리보기 · 복사 (211, 2026-12-17 사용자 요청 — 명세서는 미리 볼 수 있게, 아르바이트 연락처로 보내도록 복사).
// 명세서는 정산서(확정본 또는 작성 중)에서 그때마다 만든다 — 따로 저장하지 않는다(lib/parttime.ts payslipFrom · payslipText).
// 보내기는 이 화면이 하지 않는다: [명세서 글 복사] → 문자 · 메신저에 붙여 넣기 → [보냄 표시].
import { useState } from 'react'
import { Badge, Button, tbl } from '@/components/ui/kit'
import { fmtDur, payslipText, won, type Payslip } from '@/lib/parttime'
import { copyText, fmtDateTime } from './common'

export default function PayslipView({ ps, phone, sentAt, onMarkSent, compact }: {
  ps: Payslip
  phone?: string | null
  sentAt?: string | null
  onMarkSent?: (undo: boolean) => void   // 확정본만
  compact?: boolean
}) {
  const [msg, setMsg] = useState<string | null>(null)
  const [showText, setShowText] = useState(false)
  const flash = (m: string) => { setMsg(m); setTimeout(() => setMsg(null), 4000) }
  const copy = async (text: string, what: string) => flash((await copyText(text)) ? `${what}을(를) 복사했습니다.` : '복사하지 못했습니다. 아래 글을 직접 골라 복사하세요.')
  const extra = [ps.overtimeMin ? `연장 ${fmtDur(ps.overtimeMin)}` : '', ps.nightMin ? `야간 ${fmtDur(ps.nightMin)}` : '', ps.restMin ? `휴일 ${fmtDur(ps.restMin)}` : ''].filter(Boolean)

  return (
    <div className="rounded-xl border border-slate-300 bg-white">
      <div className="flex items-center gap-2 flex-wrap px-4 py-3 border-b border-slate-200">
        <div className="mr-auto">
          <div className="text-base font-bold text-slate-900">{ps.company} 임금명세서</div>
          <div className="text-xs text-slate-600">{ps.draft ? '확정 전 미리보기 — 정산을 확정하면 이 내용으로 굳습니다' : `정산서 ${ps.version ?? 1}판`}</div>
        </div>
        {ps.draft ? <Badge tone="amber">미리보기</Badge> : sentAt ? <Badge tone="green">보냄 {fmtDateTime(sentAt)}</Badge> : <Badge tone="gray">아직 안 보냄</Badge>}
      </div>

      <div className="px-4 py-3 grid grid-cols-2 md:grid-cols-4 gap-x-4 gap-y-1.5 text-sm">
        <Info label="성명" value={ps.name} />
        <Info label="근무 기간" value={`${ps.period.start} ~ ${ps.period.end}`} />
        <Info label="지급일" value={ps.paidOn ?? '미정'} />
        <Info label="시급" value={`${won(ps.rate)}원`} />
        <Info label="근로일수" value={`${ps.workDays}일`} />
        <Info label="총 근로시간" value={`${fmtDur(ps.totalMin)}시간`} />
        {extra.length > 0 && <Info label="그중" value={extra.join(' · ')} />}
      </div>

      <div className="px-4 pb-3 grid md:grid-cols-2 gap-3">
        <div>
          <div className="text-xs font-bold text-slate-700 mb-1">지급</div>
          <table className={tbl.table}>
            <thead><tr><th className={tbl.th}>항목</th>{!compact && <th className={tbl.th}>계산 방법</th>}<th className={tbl.thNum}>금액</th></tr></thead>
            <tbody>
              {ps.items.map(i => (
                <tr key={i.key} className="border-b border-slate-200">
                  <td className={tbl.td}>{i.label}{compact && <span className={tbl.sub}>{i.formula}</span>}</td>
                  {!compact && <td className={`${tbl.td} text-xs text-slate-700`}>{i.formula}</td>}
                  <td className={tbl.tdNum}>{won(i.amount)}</td>
                </tr>
              ))}
            </tbody>
            <tfoot><tr className={tbl.foot}><td className={tbl.td} colSpan={compact ? 1 : 2}>지급 합계</td><td className={tbl.tdNum}>{won(ps.gross)}</td></tr></tfoot>
          </table>
        </div>
        <div>
          <div className="text-xs font-bold text-slate-700 mb-1">공제</div>
          <table className={tbl.table}>
            <thead><tr><th className={tbl.th}>항목</th>{!compact && <th className={tbl.th}>계산 방법</th>}<th className={tbl.thNum}>금액</th></tr></thead>
            <tbody>
              {ps.deductions.map(d => (
                <tr key={d.key} className="border-b border-slate-200">
                  <td className={tbl.td}>{d.label}{compact && d.formula && <span className={tbl.sub}>{d.formula}</span>}</td>
                  {!compact && <td className={`${tbl.td} text-xs text-slate-700`}>{d.formula}</td>}
                  <td className={tbl.tdNum}>{won(d.amount)}</td>
                </tr>
              ))}
            </tbody>
            <tfoot><tr className={tbl.foot}><td className={tbl.td} colSpan={compact ? 1 : 2}>공제 합계</td><td className={tbl.tdNum}>{won(ps.deductionTotal)}</td></tr></tfoot>
          </table>
          <div className="mt-3 flex items-baseline justify-between rounded-lg bg-slate-100 px-3 py-2">
            <span className="text-sm font-bold text-slate-900">실지급액</span>
            <span className="text-xl font-extrabold tabular-nums text-slate-900">{won(ps.net)}원</span>
          </div>
        </div>
      </div>

      <div className="flex items-center gap-1.5 flex-wrap px-4 py-3 border-t border-slate-200">
        <Button size="sm" variant={ps.draft ? 'secondary' : 'primary'} onClick={() => copy(payslipText(ps), '명세서 글')}>명세서 글 복사</Button>
        {phone && <Button size="sm" onClick={() => copy(phone, '연락처')}>연락처 복사 {phone}</Button>}
        <Button size="sm" variant="link" onClick={() => setShowText(v => !v)}>{showText ? '보낼 글 닫기' : '보낼 글 보기'}</Button>
        {onMarkSent && !ps.draft && (sentAt
          ? <Button size="sm" variant="link" onClick={() => onMarkSent(true)}>보냄 표시 지우기</Button>
          : <Button size="sm" onClick={() => onMarkSent(false)}>보냄 표시</Button>)}
        {msg && <span className="text-xs text-slate-700">{msg}</span>}
      </div>
      {ps.draft && onMarkSent !== undefined && (
        <p className="px-4 pb-3 text-xs text-amber-700">미리보기는 확인용입니다. 아르바이트에게는 정산을 확정한 뒤 보내세요.</p>
      )}
      {showText && <pre className="mx-4 mb-4 whitespace-pre-wrap rounded-lg border border-slate-300 bg-slate-50 p-3 text-xs text-slate-900">{payslipText(ps)}</pre>}
    </div>
  )
}

function Info({ label, value }: { label: string; value: string }) {
  return (
    <div className="min-w-0">
      <div className="text-xs text-slate-600">{label}</div>
      <div className="font-semibold text-slate-900 truncate">{value}</div>
    </div>
  )
}
