import Link from 'next/link'
import { getCurrentUser } from '@/lib/user-role'
import { can, GROUP_LABELS, type GroupKey } from '@/lib/permissions'
import { PERMISSION_CONTACT } from '@/lib/help-registry'
import { btnCls } from '@/components/ui/kit'

// 작성 전용 화면(신규 주문 · 주문 수정 · 상담 기록 작성)의 문지기 (2026-12-29) — 조회 권한만 있으면 입력 폼 대신 안내를 보여 준다.
// 레이아웃(AreaShell)은 화면 사이를 옮겨 다닐 때 다시 실행되지 않으므로 page.tsx 에서 감싼다.
export default async function RequireEdit({ group, title, backHref, backLabel, children }: {
  group: GroupKey; title: string; backHref: string; backLabel: string; children: React.ReactNode
}) {
  const me = await getCurrentUser()
  if (me && can(me, group, 'edit')) return <>{children}</>
  return (
    <div>
      <h1 className="text-2xl font-bold text-slate-900">{title}</h1>
      <div className="mt-4 px-4 py-3 bg-amber-50 border border-amber-200 text-amber-900 text-sm rounded-lg">
        <b>{GROUP_LABELS[group]} 수정 권한이 필요한 화면입니다.</b>
        <div className="mt-0.5">지금 계정은 조회만 할 수 있습니다. 작성이 필요하면 {PERMISSION_CONTACT[group]}에게 권한을 요청하세요.</div>
      </div>
      <Link href={backHref} className={btnCls('secondary', 'md', 'mt-3 inline-flex items-center')}>{backLabel}</Link>
    </div>
  )
}
