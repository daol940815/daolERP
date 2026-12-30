'use client'

import {
  STEP_TONE_CLASS, stageList, stageStep, stepCell,
  type ApproverRoster, type LeaveStep,
} from '@/lib/leave-approval'

// 휴가 결재 진행 칸 (204). 휴가 목록 · 내 근태가 같이 쓴다.
// 2026-12-30: 결재자 수만큼만 칸을 보인다(같은 사람 단계는 한 칸, 마지막은 '최종' — stageList). 저장은 1 · 2 · 3차 그대로.
// 이력이 없는 승인 건은 3단계 결재 도입 전 승인(기존 방식)으로 표시한다.

export default function LeaveSteps({ steps, status, myTurn, roster, applicantId, decidedByName, stepsReady, source }: {
  steps: LeaveStep[]
  status: string
  myTurn?: boolean
  roster?: ApproverRoster
  applicantId?: string
  decidedByName?: string | null
  stepsReady: boolean
  source?: string | null      // 207: excel 엑셀 이관 · proxy 인사·총무 대리 등록 — 결재 단계 없이 승인된 건
}) {
  if (source === 'excel' || source === 'proxy') {
    return (
      <span className={`inline-block rounded-md border text-xs px-1.5 py-0.5 ${source === 'excel' ? 'border-amber-200 bg-amber-50 text-amber-800' : 'border-sky-200 bg-sky-50 text-sky-800'}`}>
        {source === 'excel' ? '엑셀 이관' : `대리 등록${decidedByName ? ` · ${decidedByName}` : ''}`}
        {status === 'canceled' ? ' (취소)' : ''}
      </span>
    )
  }
  if (!stepsReady || (!steps.length && status !== 'requested')) {
    if (status === 'requested') return <span className="text-xs text-amber-700">승인 대기</span>
    if (status === 'canceled' && !steps.length) return <span className="text-xs text-slate-500">-</span>
    return (
      <span className="inline-block rounded-md border border-slate-300 bg-slate-50 text-slate-600 text-xs px-1.5 py-0.5">
        {stepsReady ? '기존 방식 ' : ''}{status === 'rejected' ? '반려' : '승인'}{decidedByName ? ` · ${decidedByName}` : ''}
      </span>
    )
  }
  return (
    <div className="flex gap-0.5">
      {stageList(roster, steps).map(g => {
        const c = stepCell(stageStep(g, steps), steps, status, { myTurn, roster, applicantId })
        return (
          <span key={g.steps.join('')} className={`rounded-md border px-1.5 py-0.5 text-xs leading-tight min-w-[64px] max-w-[120px] truncate ${STEP_TONE_CLASS[c.tone]}`}
            title={`${g.label} ${c.text}`}>
            <b className="block text-[0.59375rem] font-bold opacity-70">{g.label}</b>
            {c.text}
          </span>
        )
      })}
    </div>
  )
}
