'use client'

import { createContext, useContext } from 'react'
import type { GroupKey, PermLevel } from '@/lib/permissions'

// 화면에서 쓰는 내 권한 수준 (2026-12-29) — AreaShell 이 서버에서 판정해 내려 준다.
// 등록 · 수정 · 삭제 버튼을 수정 권한자에게만 보이게 하는 용도(노출 제어). 실제 차단은 미들웨어가 한다.
type Levels = Partial<Record<GroupKey, PermLevel>>
const PermContext = createContext<Levels>({})

export function PermProvider({ levels, children }: { levels: Levels; children: React.ReactNode }) {
  return <PermContext.Provider value={levels}>{children}</PermContext.Provider>
}

/** 이 그룹의 수정 권한이 있는지 — 없으면 등록 · 수정 버튼을 그리지 않는다 */
export const useCanEdit = (group: GroupKey) => useContext(PermContext)[group] === 'edit'
