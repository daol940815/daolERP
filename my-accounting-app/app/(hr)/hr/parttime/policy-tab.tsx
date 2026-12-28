'use client'
// 아르바이트 관리 › 설정 탭 (211) — 최저임금 · 가산율 · 주휴 · 일용직 세금 · 고용보험 요율 · 지원자 보관 기간 · 아르바이트 계정 기본 권한.
// 숫자는 해마다 바뀐다 — 화면에 박지 않고 여기 값으로 계산한다. '확인' 체크는 노무사 · 세무사에게 확인한 기준을 표시(결정 11: 확인 전에는 대기).
import { useEffect, useState } from 'react'
import { Button, Card, Field, Input, SectionTitle, Select } from '@/components/ui/kit'
import { POLICY_CHECK_ITEMS, type PtPolicy } from '@/lib/parttime'
import { GROUP_KEYS, GROUP_LABELS } from '@/lib/permissions'
import { kstToday } from '@/lib/attendance'
import { getJson, postJson } from '@/components/parttime/common'

const API = '/api/hr/parttime'
type NumKey = 'min_wage' | 'min_wage_year' | 'overtime_rate' | 'night_rate' | 'holiday_rate' | 'holiday_over8_rate' | 'weekly_holiday_min_hours'
  | 'daily_deduction' | 'income_tax_rate' | 'tax_credit_rate' | 'local_tax_rate' | 'min_tax' | 'employment_ins_rate' | 'applicant_keep_years'
const FIELDS: { key: NumKey; label: string; hint?: string }[] = [
  { key: 'min_wage', label: '최저임금(시급, 원)' },
  { key: 'min_wage_year', label: '최저임금 적용 연도' },
  { key: 'overtime_rate', label: '연장 가산율', hint: '0.5 = 50%' },
  { key: 'night_rate', label: '야간 가산율', hint: '22~06시' },
  { key: 'holiday_rate', label: '휴일 가산율(8시간까지)' },
  { key: 'holiday_over8_rate', label: '휴일 가산율(8시간 넘게)' },
  { key: 'weekly_holiday_min_hours', label: '주휴 기준 주 소정시간' },
  { key: 'daily_deduction', label: '일용 근로소득 하루 공제(원)' },
  { key: 'income_tax_rate', label: '일용직 소득세율', hint: '0.06 = 6%' },
  { key: 'tax_credit_rate', label: '근로소득 세액공제율', hint: '0.55 = 55%' },
  { key: 'local_tax_rate', label: '지방소득세(소득세의)', hint: '0.1 = 10%' },
  { key: 'min_tax', label: '소액부징수 기준(원)', hint: '이 금액 미만이면 소득세 0' },
  { key: 'employment_ins_rate', label: '고용보험 근로자 요율', hint: '0.009 = 0.9%' },
  { key: 'applicant_keep_years', label: '지원자 정보 보관(년)' },
]

export default function PolicyTab() {
  const [p, setP] = useState<PtPolicy | null>(null)
  const [canEdit, setCanEdit] = useState(false)
  const [nums, setNums] = useState<Record<string, string>>({})
  const [err, setErr] = useState<string | null>(null)
  const [msg, setMsg] = useState<string | null>(null)

  const load = async () => {
    const r = await getJson<{ policy: PtPolicy; canEdit: boolean }>(`${API}?view=policy`)
    if (r.error) { setErr(r.error); return }
    setP(r.data!.policy); setCanEdit(r.data!.canEdit)
    setNums(Object.fromEntries(FIELDS.map(f => [f.key, String(r.data!.policy[f.key])])))
  }
  useEffect(() => { load() }, [])

  if (err) return <Card><p className="text-sm text-red-700">{err}</p></Card>
  if (!p) return <p className="text-sm text-slate-600">불러오는 중…</p>
  const set = (patch: Partial<PtPolicy>) => setP(v => (v ? { ...v, ...patch } : v))
  const save = async () => {
    const policy = { ...p, ...Object.fromEntries(FIELDS.map(f => [f.key, Number(nums[f.key])])) }
    const r = await postJson(API, { action: 'policy_save', policy })
    if (r.error) setErr(r.error); else { setMsg('저장했습니다. 이미 확정한 정산서는 그때 값 그대로입니다.'); setTimeout(() => setMsg(null), 5000); load() }
  }

  return (
    <div className="space-y-4">
      <Card>
        <SectionTitle hint="정산은 확정하는 순간의 값을 정산서에 함께 저장합니다">급여 계산 기준</SectionTitle>
        <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
          {FIELDS.map(f => (
            <Field key={f.key} label={f.label} hint={f.hint}>
              <Input inputMode="decimal" disabled={!canEdit} value={nums[f.key] ?? ''} onChange={e => setNums(v => ({ ...v, [f.key]: e.target.value }))} />
            </Field>
          ))}
          <Field label="근무 마지막 주 주휴" hint="ask = 정산 때 건별로 고름">
            <Select disabled={!canEdit} value={p.last_week_holiday} onChange={e => set({ last_week_holiday: e.target.value as PtPolicy['last_week_holiday'] })}>
              <option value="ask">정산 때 고름(확인 전 대기)</option>
              <option value="pay">지급</option>
              <option value="skip">안 줌</option>
            </Select>
          </Field>
        </div>
        <p className="mt-2 text-xs text-slate-600">국민연금 · 건강보험은 요율이 아니라 정산 때 금액을 손으로 넣습니다(근무 1개월 이상 · 한 달 8일 이상이면 확인 요청).</p>
      </Card>

      <Card>
        <SectionTitle hint="노무사 · 세무사에게 확인한 기준에 체크하세요. 체크 전에는 정산 화면에 '확인하지 않은 기준'으로 표시됩니다">기준 확인</SectionTitle>
        <div className="grid md:grid-cols-2 gap-1.5">
          {POLICY_CHECK_ITEMS.map(i => {
            const v = p.confirmations?.[i.key] ?? ''
            return (
              <label key={i.key} className="flex items-center gap-2 text-sm text-slate-900">
                <input type="checkbox" disabled={!canEdit} checked={!!v}
                  onChange={e => set({ confirmations: { ...p.confirmations, [i.key]: e.target.checked ? `${kstToday()} 확인` : '' } })} />
                {i.label}{v && <span className="text-xs text-slate-600">({v})</span>}
              </label>
            )
          })}
        </div>
      </Card>

      <Card>
        <SectionTitle hint="합격자 계정을 만들 때 이 권한으로 만듭니다. 사람마다 바꾸려면 계정 관리 화면에서">아르바이트 계정 기본 권한</SectionTitle>
        <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
          {GROUP_KEYS.map(g => (
            <Field key={g} label={GROUP_LABELS[g]}>
              <Select disabled={!canEdit} value={p.default_permissions[g] ?? 'none'}
                onChange={e => set({ default_permissions: { ...p.default_permissions, [g]: e.target.value } })}>
                <option value="none">없음</option><option value="view">조회</option><option value="edit">수정</option>
              </Select>
            </Field>
          ))}
        </div>
      </Card>

      {canEdit && (
        <div className="flex items-center gap-2">
          <Button variant="primary" onClick={save}>설정 저장</Button>
          {msg && <span className="text-sm text-slate-700">{msg}</span>}
        </div>
      )}
    </div>
  )
}
