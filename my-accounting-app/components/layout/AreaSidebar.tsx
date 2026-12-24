'use client'

// 4영역 공용 사이드바 — 메뉴 목록(lib/menu-registry.ts)에서 그린다.
// 영역·그룹·항목은 서버(AreaShell)가 권한으로 걸러 넘기고, 여기서는 표시만 한다.
// 회계·재무 영역의 통장 내역·카드 내역은 계좌별·카드별 바로가기(편집 포함)를 하위에 둔다.

import Link from 'next/link'
import { Suspense, useEffect, useRef, useState } from 'react'
import { usePathname, useRouter, useSearchParams } from 'next/navigation'
import { createClient } from '@/lib/supabase'
import type { BankAccount } from '@/types/bank-account'
import type { AreaKey } from '@/lib/permissions'
import type { MenuGroup, MenuItem } from '@/lib/menu-registry'
import AddBankModal from './AddBankModal'
import CheckWidget from '@/app/(orders)/orders/check-widget'
import { useNotifications } from '@/lib/use-notifications'
import { NotificationBell, NotificationToasts } from './NotificationCenter'
import PushBanner from './PushBanner'
import { recentChangeMap } from '@/lib/help-registry'
import HelpLauncher, { readSeen, HELP_SEEN_EVENT } from '@/components/help/HelpLauncher'
import type { GroupKey, PermLevel } from '@/lib/permissions'

import { confirmDialog, alertDialog } from '@/components/ui/confirm-dialog'
interface CardAccountItem { id: string; card_company: string; card_number: string; alias: string | null }

// 접기 · 펼치기 화살표 — 글자 화살표(▾ ▸)가 작고 흐려 안 보인다는 의견으로 굵은 선 화살표로 바꿈(2026-12-09)
function Chevron({ open }: { open: boolean }) {
  return (
    <svg viewBox="0 0 20 20" className={`w-4 h-4 transition-transform ${open ? 'rotate-90' : ''}`} fill="none" stroke="currentColor" strokeWidth={2.5} strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      <path d="M7 4l6 6-6 6" />
    </svg>
  )
}

export interface AreaSidebarProps {
  area: AreaKey
  areaLabel: string
  groups: MenuGroup[]
  userName: string
  userSub: string
  showAreaSelect: boolean
  initialBanks?: BankAccount[]
  helpLevels?: Partial<Record<GroupKey, PermLevel>>
}

export default function AreaSidebar({ area, areaLabel, groups, userName, userSub, showAreaSelect, initialBanks = [], helpLevels = {} }: AreaSidebarProps) {
  const pathname = usePathname()
  const searchParams = useSearchParams()
  const router = useRouter()

  // 사이드바가 그려질 때마다 현재 영역을 쿠키에 남긴다 — 두 영역이 공유하는 화면(매출처 관리·
  // 휴가 승인 등)으로 이동해도 지금 보고 있던 영역에 머물게 하기 위해서다.
  useEffect(() => {
    try { document.cookie = `daol-area=${area}; path=/; max-age=31536000; samesite=lax` } catch { /* 무시 */ }
  }, [area])

  // ── 그룹 접기 (localStorage 유지 + 현재 화면 그룹 자동 열기) ──
  const [open, setOpen] = useState<Record<string, boolean>>(() =>
    Object.fromEntries(groups.map(g => [g.id ?? g.key, !g.foldDefault])))
  useEffect(() => {
    let saved: Record<string, boolean> = {}
    try { saved = JSON.parse(localStorage.getItem('sidebar-groups-v2') ?? '{}') } catch { /* 무시 */ }
    const activeG = groups.find(g => g.items.some(it => isActive(it)))
    const active = activeG ? (activeG.id ?? activeG.key) : undefined
    setOpen(o => ({ ...o, ...saved, ...(active ? { [active]: true } : {}) }))
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pathname])
  const toggle = (k: string) => setOpen(o => {
    const next = { ...o, [k]: !o[k] }
    try { localStorage.setItem('sidebar-groups-v2', JSON.stringify(next)) } catch { /* 무시 */ }
    return next
  })

  // ── 계좌·카드 동적 목록 (회계·재무 영역만) ──
  const [banks, setBanks] = useState<BankAccount[]>(initialBanks)
  const [cards, setCards] = useState<CardAccountItem[]>([])
  const [banksOpen, setBanksOpen] = useState(true)
  const [cardsOpen, setCardsOpen] = useState(true)
  const [childrenOpen, setChildrenOpen] = useState<Record<string, boolean>>({})
  const [editingBankId, setEditingBankId] = useState<string | null>(null)
  const [editingValue, setEditingValue] = useState('')
  const [editingCardId, setEditingCardId] = useState<string | null>(null)
  const [editingCardAlias, setEditingCardAlias] = useState('')
  const [showAddModal, setShowAddModal] = useState(false)
  const inputRef = useRef<HTMLInputElement>(null)
  // 메뉴 영역 아래에 내용이 더 있는지 — 스크롤 · 창 크기 · 그룹 접기에 따라 다시 잰다
  const navRef = useRef<HTMLElement>(null)
  const navInnerRef = useRef<HTMLDivElement>(null)
  const [navMore, setNavMore] = useState(false)
  useEffect(() => {
    const n = navRef.current
    if (!n) return
    const measure = () => setNavMore(n.scrollTop + n.clientHeight < n.scrollHeight - 4)
    measure()
    n.addEventListener('scroll', measure, { passive: true })
    const ro = new ResizeObserver(measure)
    ro.observe(n)
    if (navInnerRef.current) ro.observe(navInnerRef.current)
    return () => { n.removeEventListener('scroll', measure); ro.disconnect() }
  }, [])
  const cardInputRef = useRef<HTMLInputElement>(null)
  const activeBankId = searchParams.get('bankAccountId')
  // 통장 내역의 분류 작업 탭에서 계좌를 바꾸면 탭을 유지한 채 계좌만 바꾼다 (2026-09-30 통합 5)
  const bankHref = (id: string) => `/transactions?${pathname === '/transactions' && searchParams.get('tab') === 'classify' ? 'tab=classify&' : ''}bankAccountId=${id}`
  const activeCardId = searchParams.get('cardAccountId')
  const hasDynamic = groups.some(g => g.items.some(it => it.dynamic))

  const fetchBanks = () => {
    fetch('/api/bank-accounts', { cache: 'no-store' }).then(r => r.json())
      .then(d => { if (Array.isArray(d.data)) setBanks(d.data) }).catch(() => null)
  }
  const fetchCards = () => {
    fetch('/api/card-accounts', { cache: 'no-store' }).then(r => r.json())
      .then(d => { if (Array.isArray(d.data)) setCards(d.data) }).catch(() => null)
  }
  useEffect(() => { if (hasDynamic) { fetchBanks(); fetchCards() } }, [pathname, hasDynamic])

  // 알림 센터 — 60초 폴링(업무 요청·휴가 승인·주문 수정 승인). 메뉴 배지(업무 요청·휴가 승인·주문 수정 승인)도 이 데이터로.
  const notif = useNotifications(true)
  useEffect(() => { notif.refresh() /* 화면 이동 시 즉시 갱신 */ // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pathname])
  const badgeOf = (href: string) => notif.data?.badges?.[href] ?? null
  // 도움말 "최근 바뀐 것" 점 — 14일 이내 변경이 있고 아직 그 화면을 방문하지 않은 메뉴 (도움말 트랙, 2026-11-03)
  const [helpNew, setHelpNew] = useState<Record<string, string>>({})
  useEffect(() => {
    const calc = () => { const recent = recentChangeMap(); const seen = readSeen(); setHelpNew(Object.fromEntries(Object.entries(recent).filter(([k, d]) => (seen[k] ?? '') < d))) }
    calc()
    window.addEventListener(HELP_SEEN_EVENT, calc)
    return () => window.removeEventListener(HELP_SEEN_EVENT, calc)
  }, [])

  const startEdit = (bankId: string, cur: string | null) => {
    setEditingBankId(bankId); setEditingValue(cur ?? ''); setTimeout(() => inputRef.current?.focus(), 50)
  }
  const startCardEdit = (cardId: string, cur: string | null) => {
    setEditingCardId(cardId); setEditingCardAlias(cur ?? ''); setTimeout(() => cardInputRef.current?.focus(), 50)
  }
  const handleSaveCardAlias = async (cardId: string) => {
    try {
      const res = await fetch(`/api/card-accounts/${cardId}`, {
        method: 'PATCH', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ alias: editingCardAlias.trim() || null }),
      })
      const json = await res.json()
      if (!res.ok) { await alertDialog(`저장 실패: ${json.error ?? '알 수 없는 오류'}`); return }
      setEditingCardId(null); fetchCards()
    } catch { await alertDialog('네트워크 오류가 발생했습니다.') }
  }
  const handleSaveAccountNumber = async (bankId: string) => {
    try {
      const res = await fetch(`/api/bank-accounts/${bankId}`, {
        method: 'PATCH', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ account_number: editingValue.trim() || null }),
      })
      const json = await res.json()
      if (!res.ok) { await alertDialog(`저장 실패: ${json.error ?? '알 수 없는 오류'}`); return }
      setEditingBankId(null); fetchBanks()
    } catch { await alertDialog('네트워크 오류가 발생했습니다.') }
  }
  const handleDeleteBank = async (bankId: string, bankName: string) => {
    if (!(await confirmDialog(`'${bankName}' 계좌를 삭제하시겠습니까?\n거래 내역은 유지되지만 계좌 연결이 해제됩니다.`))) return
    const res = await fetch(`/api/bank-accounts/${bankId}`, { method: 'DELETE' })
    if (res.ok) { fetchBanks(); if (activeBankId === bankId) router.push('/transactions') }
  }

  const handleLogout = async () => {
    const supabase = createClient()
    await supabase.auth.signOut()
    router.push('/login')
    router.refresh()
  }

  // ── 활성 판정: 정확 일치 / 접두 / 쿼리 항목(?mine, ?type=) ──
  function isActive(it: MenuItem): boolean {
    const [base, query] = (it.prefix ?? it.href).split('?')
    if (query) {
      const want = new URLSearchParams(query)
      const okQuery = Array.from(want.entries()).every(([k, v]) => searchParams.get(k) === v)
      return pathname === base && okQuery
    }
    if (it.exact) {
      if (pathname !== base) return false
      // 같은 경로에 쿼리 항목이 따로 있으면(내 고객 ?mine=1) 그쪽이 활성
      return !searchParams.get('mine') && !searchParams.get('type')
    }
    if (it.dynamic === 'banks' && activeBankId) return false
    if (it.dynamic === 'cards' && activeCardId) return false
    return pathname === base || pathname.startsWith(base + '/')
  }

  const linkCls = (on: boolean) =>
    `flex items-center gap-2.5 px-3 py-2 rounded-lg text-sm transition-colors mb-0.5 ${
      on ? 'bg-slate-700 text-white font-medium' : 'text-slate-400 hover:bg-slate-800 hover:text-white'}`
  const subCls = 'ml-3 pl-3 border-l border-slate-700 mb-0.5'
  const dotCls = 'text-xs leading-none text-slate-500 shrink-0'

  const renderBanks = () => (
    <div className={subCls}>
      {banks.length === 0 ? <p className="px-3 py-1.5 text-xs text-slate-600">등록된 계좌가 없습니다</p> : banks.map(bank => (
        <div key={bank.id} className="mb-0.5">
          {editingBankId === bank.id ? (
            <div className="px-2 py-2 rounded-lg bg-slate-800">
              <p className="text-xs text-slate-400 mb-1.5 truncate">{bank.bank_name}</p>
              <div className="flex gap-1">
                <input ref={inputRef} value={editingValue} onChange={e => setEditingValue(e.target.value)}
                  onKeyDown={e => { if (e.key === 'Enter') handleSaveAccountNumber(bank.id); if (e.key === 'Escape') setEditingBankId(null) }}
                  placeholder="계좌번호"
                  className="flex-1 min-w-0 text-xs bg-slate-700 text-white border border-slate-600 rounded px-2 py-1 focus:outline-none focus:border-blue-400 placeholder-slate-500" />
                <button onClick={() => handleSaveAccountNumber(bank.id)} className="shrink-0 text-xs px-2 py-1 bg-blue-600 text-white rounded hover:bg-blue-500">저장</button>
                <button onClick={() => setEditingBankId(null)} className="shrink-0 text-xs px-1.5 py-1 text-slate-400 hover:text-white">취소</button>
              </div>
            </div>
          ) : (
            <div className="group relative">
              <Link href={bankHref(bank.id)} className={linkCls(activeBankId === bank.id)}>
                <span className={dotCls}>·</span>
                <div className="flex flex-col min-w-0 flex-1 pr-5">
                  <span className="truncate flex items-center gap-1.5">
                    {bank.bank_name}
                    {bank.account_type === 'overdraft' && (
                      <span className="shrink-0 px-1 py-0.5 text-[0.625rem] leading-none rounded bg-amber-500/20 text-amber-400">마이너스</span>
                    )}
                  </span>
                  {bank.account_number && <span className="text-xs text-slate-500 font-normal truncate">{bank.account_number}</span>}
                </div>
              </Link>
              <div className="absolute right-1 top-1/2 -translate-y-1/2 hidden group-hover:flex items-center gap-0.5">
                <button onClick={() => startEdit(bank.id, bank.account_number)} title="계좌번호 수정"
                  className="w-5 h-5 rounded text-slate-500 hover:text-slate-300 hover:bg-slate-700 text-xs">✎</button>
                <button onClick={() => handleDeleteBank(bank.id, bank.bank_name)} title="계좌 삭제"
                  className="w-5 h-5 rounded text-slate-500 hover:text-red-400 hover:bg-slate-700 text-xs">✕</button>
              </div>
            </div>
          )}
        </div>
      ))}
      <button onClick={() => setShowAddModal(true)} className="flex items-center gap-2 px-3 py-1.5 text-xs text-slate-500 hover:text-slate-300 mt-0.5 w-full text-left">
        <span>＋</span><span>계좌 직접 등록</span>
      </button>
    </div>
  )

  const renderCards = () => cards.length > 0 && (
    <div className={subCls}>
      {cards.map(card => (
        <div key={card.id} className="mb-0.5">
          {editingCardId === card.id ? (
            <div className="px-2 py-2 rounded-lg bg-slate-800">
              <p className="text-xs text-slate-400 mb-1.5 truncate">{card.card_company} · 끝 {card.card_number.replace(/\D/g, '').slice(-4)}</p>
              <div className="flex gap-1">
                <input ref={cardInputRef} value={editingCardAlias} onChange={e => setEditingCardAlias(e.target.value)}
                  onKeyDown={e => { if (e.key === 'Enter') handleSaveCardAlias(card.id); if (e.key === 'Escape') setEditingCardId(null) }}
                  placeholder="별칭 (예: 대표님 카드)"
                  className="flex-1 min-w-0 text-xs bg-slate-700 text-white border border-slate-600 rounded px-2 py-1 focus:outline-none focus:border-blue-400 placeholder-slate-500" />
                <button onClick={() => handleSaveCardAlias(card.id)} className="shrink-0 text-xs px-2 py-1 bg-blue-600 text-white rounded hover:bg-blue-500">저장</button>
                <button onClick={() => setEditingCardId(null)} className="shrink-0 text-xs px-1.5 py-1 text-slate-400 hover:text-white">취소</button>
              </div>
            </div>
          ) : (
            <div className="group relative">
              <Link href={`/cards?tab=expenses&cardAccountId=${card.id}`} className={linkCls(pathname === '/cards' && searchParams.get('tab') === 'expenses' && activeCardId === card.id)}>
                <span className={dotCls}>·</span>
                <div className="flex flex-col min-w-0 flex-1 pr-5">
                  <span className="truncate">{card.alias?.trim() || card.card_company}</span>
                  <span className="text-xs text-slate-500 font-normal truncate">
                    {card.alias?.trim() ? `${card.card_company} · ` : ''}끝 {card.card_number.replace(/\D/g, '').slice(-4)}
                  </span>
                </div>
              </Link>
              <div className="absolute right-1 top-1/2 -translate-y-1/2 hidden group-hover:flex items-center">
                <button onClick={() => startCardEdit(card.id, card.alias)} title="별칭 수정"
                  className="w-5 h-5 rounded text-slate-500 hover:text-slate-300 hover:bg-slate-700 text-xs">✎</button>
              </div>
            </div>
          )}
        </div>
      ))}
    </div>
  )

  const renderItem = (it: MenuItem) => {
    if (it.wip) {
      return (
        <span key={it.href} title="다음 단계에서 열립니다"
          className="flex items-center gap-2.5 px-3 py-2 rounded-lg text-sm text-slate-600 cursor-not-allowed mb-0.5">
          <span>{it.label}</span>
          <span className="ml-auto text-[0.625rem] text-slate-600 border border-slate-700 rounded px-1">준비 중</span>
        </span>
      )
    }
    if (it.dynamic || it.children) {
      const isOpen = it.dynamic === 'banks' ? banksOpen : it.dynamic === 'cards' ? cardsOpen : (childrenOpen[it.href] ?? isActive(it))
      const setIsOpen = (v: boolean) => it.dynamic === 'banks' ? setBanksOpen(v) : it.dynamic === 'cards' ? setCardsOpen(v) : setChildrenOpen(o => ({ ...o, [it.href]: v }))
      const childActive = it.children?.some(c => pathname === c.href.split('?')[0]) ?? false
      return (
        <div key={it.href}>
          <div className="flex items-center mb-0.5">
            <Link href={it.href} className={`flex-1 min-w-0 ${linkCls(isActive(it) && !childActive)}`}>
              <span className="truncate">{it.label}</span>
            </Link>
            <button onClick={() => setIsOpen(!isOpen)} aria-expanded={isOpen}
              className="shrink-0 ml-1 w-7 h-7 flex items-center justify-center rounded-md text-slate-300 hover:text-white hover:bg-slate-700" title={isOpen ? '접기' : '펼치기'}>
              <Chevron open={isOpen} />
            </button>
          </div>
          {isOpen && it.dynamic === 'banks' && renderBanks()}
          {isOpen && it.dynamic === 'cards' && renderCards()}
          {isOpen && it.children && (
            <div className={subCls}>
              {it.children.map(c => (
                <Link key={c.href} href={c.href} className={linkCls(pathname === c.href.split('?')[0])}>
                  <span className={dotCls}>·</span><span className="truncate">{c.label}</span>
                </Link>
              ))}
            </div>
          )}
        </div>
      )
    }
    const changed = helpNew[it.href.split('?')[0]]
    return (
      <Link key={it.href} href={it.href} className={linkCls(isActive(it))}>
        <span className="flex items-center gap-1.5">{it.label}{changed && <span className="w-1.5 h-1.5 rounded-full bg-emerald-400 shrink-0" title={`${changed} 이후 바뀐 것이 있습니다 — 화면 도움말에서 확인`} />}</span>
        {(() => { const b = badgeOf(it.href); return b ? (
          <span className={`ml-auto text-[0.625rem] font-bold rounded-full px-1.5 py-0.5 leading-none ${b.tone === 'red' ? 'bg-red-500 text-white' : 'bg-amber-400 text-slate-900'}`}>{b.n}</span>
        ) : null })()}
      </Link>
    )
  }

  return (
    <>
    <aside className="w-64 bg-slate-900 flex flex-col shrink-0">
      <div className="px-6 py-5 border-b border-slate-700">
        <h1 className="text-white font-bold text-lg tracking-tight">{areaLabel}</h1>
        {/* 내 이름 → 내 정보 (2026-12-07 — 내 업무 메뉴에서 '내 정보'를 빼고 이리로 옮김.
            2026-12-09 사용자 결정: 옅은 글자 한 줄이라 안 보여서 테두리 버튼으로 — 동그라미 없이 이름 · 팀 + '내 정보 ›') */}
        <Link href="/me/profile" title="내 정보 · 비밀번호 · 알림 · 화면 설정"
          className={`mt-2.5 flex items-center gap-2 rounded-lg border px-3 py-2 transition-colors ${pathname.startsWith('/me/profile')
            ? 'border-slate-200 bg-slate-700' : 'border-slate-600 bg-slate-800 hover:border-slate-400 hover:bg-slate-700'}`}>
          <span className="min-w-0">
            <span className="block text-sm font-semibold text-white truncate">{userName}</span>
            {userSub && <span className="block text-xs text-slate-400 truncate">{userSub}</span>}
          </span>
          <span className="ml-auto shrink-0 text-xs text-slate-300">내 정보 ›</span>
        </Link>
      </div>
      {/* 출근·퇴근 체크 — 어느 영역에서든 같은 자리 (2026-10-01). 비대상 직원에게는 비표시 */}
      <CheckWidget wrap="pt-3 border-b border-slate-800" />
      <div className="pt-2 border-b border-slate-800"><PushBanner /><NotificationBell data={notif.data} seenAt={notif.seenAt} onSeen={notif.markAllSeen} live={notif.live} /></div>

      <div className="relative flex-1 min-h-0">
      <nav ref={navRef} className="h-full px-3 py-4 overflow-y-auto no-scrollbar">
        <div ref={navInnerRef}>
        {groups.map(g => { const gk = g.id ?? g.key; return (
          <div key={gk} className="pt-2.5 pb-2 border-t border-slate-500 first:border-t-0 first:pt-0">
            <button onClick={() => toggle(gk)}
              aria-expanded={!!open[gk]} title={open[gk] ? '접기' : '펼치기'}
              className="group/grp w-full flex items-center justify-between pl-3 mb-0.5 text-sm font-bold text-white">
              <span>{g.label}</span>
              <span className="w-7 h-7 flex items-center justify-center rounded-md text-slate-300 group-hover/grp:text-white group-hover/grp:bg-slate-700"><Chevron open={!!open[gk]} /></span>
            </button>
            {open[gk] && (
              <>
                {g.items.map(renderItem)}
              </>
            )}
          </div>
        ) })}
        </div>
      </nav>
      {/* 아래에 메뉴가 더 있다는 표시 — 스크롤 막대를 숨긴 대신(2026-12-24). 맨 아래에 닿으면 사라진다 */}
      <div aria-hidden className={`pointer-events-none absolute inset-x-0 bottom-0 h-11 bg-gradient-to-b from-transparent to-slate-900 transition-opacity ${navMore ? 'opacity-100' : 'opacity-0'}`} />
      <button type="button" tabIndex={navMore ? 0 : -1} title="아래에 메뉴가 더 있습니다" aria-label="메뉴 아래로 내리기"
        onClick={() => { const n = navRef.current; if (n) n.scrollBy({ top: n.clientHeight * 0.8, behavior: 'smooth' }) }}
        className={`absolute left-1/2 -translate-x-1/2 bottom-2 w-8 h-8 flex items-center justify-center rounded-full bg-slate-700 border border-slate-500 text-white shadow-lg hover:bg-slate-600 transition-opacity ${navMore ? 'opacity-100' : 'opacity-0 pointer-events-none'}`}>
        <span className="rotate-90 flex"><Chevron open={false} /></span>
      </button>
      </div>

      {/* 하단 고정 — 업무 선택(영역 2개 이상)·로그아웃은 메뉴가 길어도 항상 보이도록 */}
      <div className="px-3 py-3 border-t border-slate-700">
        {/* 이 화면 도움말 — 본문 버튼을 가리지 않도록 사이드바 하단에 (2026-11-05) */}
        <Suspense fallback={null}><HelpLauncher levels={helpLevels} /></Suspense>
        {showAreaSelect && (
          <Link href="/portal" className={linkCls(false)}>
            <span>업무 선택</span>
          </Link>
        )}
        <button onClick={handleLogout}
          className="w-full flex items-center gap-2.5 px-3 py-2 rounded-lg text-sm text-slate-400 hover:bg-slate-800 hover:text-white transition-colors">
          <span>로그아웃</span>
        </button>
      </div>
    </aside>
    {showAddModal && <AddBankModal onClose={() => setShowAddModal(false)} onSaved={fetchBanks} />}
    <NotificationToasts toasts={notif.toasts} onDismiss={notif.dismiss} onDismissAll={notif.dismissAll} />
    </>
  )
}
