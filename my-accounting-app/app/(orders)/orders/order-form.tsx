'use client'

import { Fragment, useCallback, useEffect, useRef, useState } from 'react'
import ShipCard, { EMPTY_SHIP } from './ship-card'
import CardPicker, { type CardDefaults } from '@/components/customer-cards/card-picker'
import { hasShip, needsShip, type ShipInput } from '@/lib/ship-address'
import RosterCard, { useRoster, type RosterLine } from './roster-card'
import { normTel } from '@/lib/contact-phone-sync'
import {
  CustomerHitList, FillBanner, PhoneSearchInput, asgPlace, bannerBtn, bannerBtnPri, isPhoneLike, useCustomerSearch,
  type CustomerAsg, type CustomerHit,
} from './customer-search'
import { useMemo } from 'react'
import { useRouter } from 'next/navigation'
import {
  Combo, CustomerShipInput, DiscountInput, NumInput, fmtPurchasePrice, purchaseAmount, toPurchasePrice, SeasonInput, autoGrow, branchLabel, branchText, draftExtrasFromRow, draftFromProduct,
  emptyItem, newLineKey, lineCost, lineTotal, priceRule, purchaseShippingHint, quantityPatch, reshipPatch, toInt, withShipUnit, won,
} from './form-shared'
import { defaultSeason, normalizeSeason, seasonOptions } from '@/lib/order-season'
import type { ContactOpt, Employee, IndividualCustomerOpt, ItemDraft, Product, Vendor, VendorGroup } from './form-shared'
import { cellTableCls, cellBlankTh, cellCls, calcCls, CellBand, CellHead, SummaryPill } from '@/components/ui/cell-grid'
import { btnCls, fieldCls, labelCls } from '@/components/ui/kit'
import { isMoimVendor, orgSubLabel } from './form-shared'
import ProductRegisterDialog, { UnregisteredTag, SalePoFeeHint, isUnregisteredRow, linkPatch } from './product-register-dialog'
import { PurchaseVendorCell, usePurchaseVendors } from './purchase-vendor-cell'
import { vendorExempt, vendorSaveProblem } from '@/lib/purchase-vendor-pick'
import VendorRegisterDialog, { type RegisterInitial, type RegisterResult } from './vendor-register-dialog'
import { InactiveVendorHits, matchInactiveVendors, reactivateVendor, type InactiveVendor } from './inactive-vendor-hits'
import { BankBranchHits, type RegisteredBranch } from './bank-branch-hits'
import { VendorMismatchNote } from '@/components/vendors/vendor-name-hints'
import { groupSearchKeywords } from '@/lib/vendor-group-names'
import { contactLabel } from '@/lib/contact-label'
import { STOCK_ROLE_LABEL, previewFifo } from '@/lib/stock-cost'
import { useStockOnHand, autoShipPatch } from './form-shared'

import { alertDialog } from '@/components/ui/confirm-dialog'
import PayRequestBox from '@/components/orders/pay-request-box'
import { normSender, payPresetProblem, samePayPreset, senderLabel, type PayGroupEntry, type PayRequestPreset } from '@/lib/consult-groups'
import { MISMATCH_SAVE_BLOCK } from '@/lib/vendor-mismatch-policy'
// 선매입 재고 안내 (1400) — /api/stock/available 응답
type StockAvail = Record<string, { qty: number; lots: { date: string; order_no: string | null; remaining: number; unit_cost: number }[] }>
const mmdd = (d: string) => d.slice(5).replace('-', '/')

// 재고 칸 고정값 (서버 validateOrderInput 과 같은 규칙): 입고 = 판매 쪽 0, 출고 = 매입 쪽 0. 품번이 없으면 재고 칸을 쓸 수 없다
function enforceStock(it: ItemDraft): ItemDraft {
  if (it.stock_role && !it.product_id) return { ...it, stock_role: null }
  if (it.stock_role === 'in') {
    return { ...it, sale_price: 0, shipping_fee: 0, ship_unit: null, discount_amount: 0, discount_mode: '정액', discount_unit: 0 }
  }
  if (it.stock_role === 'out') {
    return { ...it, purchase_price: 0, purchase_shipping: 0, purchase_discount: 0, purchase_discount_mode: '정액', purchase_discount_unit: 0 }
  }
  return it
}

// 주문 입력 폼 (신규·수정·재등록 공용) — 시안 "입력은 기존을 닮게" 기준
// 필드 구성·순서는 기존 ERP 업로드 컬럼 순서. 오타의 원천(자유 입력)만
// 마스터 선택으로 바꾼다: 주문처=vendors, 담당자=contacts, 상담자=employees,
// 품번=erp_products. 공용 부품(콤보·가격 규칙)은 form-shared.tsx.
// consultId가 오면 상담일지 내용으로 미리 채워 전환 모드로 동작한다.
// reissueId가 오면 취소·재등록 모드: 원본 내용 프리필(주문일 포함 — 수정 가능),
// 저장 시 원본이 취소 처리되고 새 주문번호로 등록된다 (2026-08-25 확정).

// "권오병 부장님" → 이름 권오병 · 직함 부장 (인물 마스터는 순수 이름만 저장)
function splitManager(text: string): { name: string; title: string } {
  const stripped = text.trim().replace(/님$/, '').trim()
  const parts = stripped.split(/\s+/)
  return parts.length >= 2 ? { name: parts.slice(0, -1).join(' '), title: parts[parts.length - 1] } : { name: stripped, title: '' }
}

export default function OrderForm({ orderId, consultId, reissueId, groupSender }: {
  orderId?: string; consultId?: string; reissueId?: string
  groupSender?: string   // 보내는분 그룹(713) — 상담의 이 그룹만 주문서로. undefined = 그룹 지정 없음
}) {
  const router = useRouter()
  const isEdit = !!orderId

  // 마스터
  const [vendors, setVendors] = useState<Vendor[]>([])
  const vendorById = useMemo(() => new Map(vendors.map(v => [v.id, v])), [vendors])   // 하위 조직 경로용(120)
  const [inactiveVendors, setInactiveVendors] = useState<InactiveVendor[]>([])   // 지점 검색 때만 회색으로 (2026-11-19)
  const [reactivating, setReactivating] = useState(false)
  const [groups, setGroups] = useState<VendorGroup[]>([])
  const [employees, setEmployees] = useState<Employee[]>([])
  const stockOnHand = useStockOnHand()   // 품목 검색의 선매입 재고 표시 (2026-12-28)
  const [products, setProducts] = useState<Product[]>([])
  const [salePoVendors, setSalePoVendors] = useState<Set<string>>(new Set())   // 판매가 발주 매입처(요아럽) — 비용 품목 0원 안내용
  const [meName, setMeName] = useState('')
  const [isParttime, setIsParttime] = useState(false)   // 아르바이트 — 신규 담당자 인라인 등록 숨김 ((b) 정책)
  const [contacts, setContacts] = useState<ContactOpt[]>([])

  // 폼 상태 (기존 컬럼 순서)
  const [orderDate, setOrderDate] = useState(() => new Date().toLocaleDateString('sv-SE'))
  const [orderNo, setOrderNo] = useState<string | null>(null)
  const [groupId, setGroupId] = useState<string | null>(null)   // 업체 (vendor_groups)
  const [vendorId, setVendorId] = useState<string | null>(null) // 지점(부서) = vendors
  const [contactId, setContactId] = useState<string | null>(null)
  const [counselorId, setCounselorId] = useState<string | null>(null)
  const [contactTel, setContactTel] = useState('')
  const [phone, setPhone] = useState('')
  const [memo, setMemo] = useState('')
  // 프로젝트 (1600 2단계) — 고르면 프로젝트 주문: 프로젝트 내역에 모인다. 주문 현황 기본 목록에서는 내부 행사 · 홍보 프로젝트 주문만 빠진다(고객 의뢰는 남음, 2026-12-10)
  const [projectId, setProjectId] = useState('')
  // 주문 구분 스위치 (2026-12-04 사용자 결정 나안): 일반 주문 | 프로젝트 주문 — 프로젝트 주문이면 프로젝트 칸이 열린다
  const [projectMode, setProjectMode] = useState(false)
  const [projectOpts, setProjectOpts] = useState<{ id: string; name: string; round: number; start_date: string; kind?: string }[]>([])
  // 결제 카드 · 계산서 이메일 (122) — 카드는 매출처 · 고객에 저장된 것을 연결만(선택 사항, 결제 뒤 결제 기록에서 골라도 됨).
  // 계산서 이메일은 지점 → 청구처 → 고객 이메일 순으로 자동 입력하고 주문마다 저장한다. 사람이 고친 값은 덮어쓰지 않는다.
  const [cardId, setCardId] = useState<string | null>(null)
  const [invoiceEmail, setInvoiceEmail] = useState('')
  const [emailAuto, setEmailAuto] = useState<{ value: string; from: string } | null>(null)
  const [cardDefaults, setCardDefaults] = useState<CardDefaults | null>(null)
  const emailAutoRef = useRef<string | null>(null)
  const emailLive = useRef(invoiceEmail); emailLive.current = invoiceEmail
  useEffect(() => {
    if (!cardDefaults) return
    const e = cardDefaults.invoice_email
    const cur = emailLive.current.trim()
    if (cur && cur !== emailAutoRef.current) return
    const next = e?.value ?? ''
    if (next !== cur) setInvoiceEmail(next)
    emailAutoRef.current = next || null
    setEmailAuto(e ? { value: e.value, from: `${e.source === 'vendor' ? '매출처' : e.source === 'billing' ? '청구처' : '고객'} ${e.source_name}${e.source === 'contact' ? '의 이메일' : '의 계산서 이메일'}` } : null)
  }, [cardDefaults])
  const [ship, setShip] = useState<ShipInput>(EMPTY_SHIP)   // 배송지 (513)
  const [shipFromConsult, setShipFromConsult] = useState(false)   // 상담 배송지 승계 시 자동 채움 끔 (706)
  // 고객 개인 선결제(1320, 2026-12-29) — 선결제 줄이 있을 때 누구 것인지 고른다(기본 = 지점). ownerReady = 마이그레이션 적용 여부(없으면 칸을 숨긴다)
  const [prepayOwner, setPrepayOwner] = useState<'vendor' | 'contact'>('vendor')
  const [ownerReady, setOwnerReady] = useState(false)
  const [personalBalance, setPersonalBalance] = useState(0)
  const [prepayBalance, setPrepayBalance] = useState(0)      // 주문처 선결제 잔액 안내 (514)
  const uidRef = useRef(2)
  const nextUid = () => uidRef.current++
  const [items, setItems] = useState<ItemDraft[]>(() => [emptyItem(1)])
  const [senderName, setSenderName] = useState('')   // 보내는분 명의 (712) — 발주서 발송인. 비면 품목 주문시기로(상시 = 다올커머스, 명절 = 빈칸 — 2026-12-11)
  // 보내는분 그룹 주문서 (713) — 보내는분이 둘 이상인 상담에서 온 주문서: 명의 잠금 · 그 그룹 품목만
  const [groupInfo, setGroupInfo] = useState<{ sender: string; label: string; index: number; count: number } | null>(null)
  const [consultGroup, setConsultGroup] = useState<string | null>(null)   // 서버에 알려 줄 그룹(상담 전환이면 항상)
  // 결제 진행 요청 상자 (713) — 주문을 저장하는 순간 이 값으로 요청이 나간다. 상담에서 정했으면 미리 채워진다
  const [payReq, setPayReq] = useState<PayRequestPreset | null>(null)
  const [payFromConsult, setPayFromConsult] = useState<PayRequestPreset | null>(null)

  // 수정 모드 정보 (당일 직접 수정만 — 익일 이후는 취소·재등록)
  const [canEdit, setCanEdit] = useState(true)
  // 재등록 모드: 원본 주문번호 (배너 표시용)
  const [reissueFromNo, setReissueFromNo] = useState<string | null>(null)

  const [loading, setLoading] = useState(true)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)

  // 매출처 등록 · 변경 창 (2026-12-17, 개편 3단계) — 전에는 카드 아래에 패널 3종(지점 · 담당자 · 개인 고객)이 따로 펼쳐졌다
  const [regDlg, setRegDlg] = useState<RegisterInitial | null>(null)
  const [canEditCustomers, setCanEditCustomers] = useState(false)
  // 상담자 = 고객(지점 × 담당자)의 다올 담당 (112, 2026-11-05). 신규 · 상담 전환은 고객이 정해지면 자동,
  // 직원이 상담자를 직접 고르면 그 뒤로는 덮어쓰지 않는다
  const autoCounselor = useRef(!orderId && !reissueId)

  // 상담 전환: 자유 입력 담당자명 — 담당자 목록 로드 후 자동 매칭/프리필
  const [pendingManager, setPendingManager] = useState<string | null>(null)
  const [contactsLoadedFor, setContactsLoadedFor] = useState<string | null>(null)

  // 개인 고객(115): 업체가 '개인'이면 지점 없이 고객을 고른다 — 고객마다 전용 매출처
  const [indCustomers, setIndCustomers] = useState<IndividualCustomerOpt[]>([])

  // 상담일지 전환 모드 정보
  const [consultInfo, setConsultInfo] = useState<{ label: string; needMaster: boolean } | null>(null)
  const [usedSeasons, setUsedSeasons] = useState<string[]>([])   // 주문시기(708) 드롭다운 — 이미 쓴 값

  // 프로젝트 칸 목록 — 마감 안 된 프로젝트 (1600 미적용이면 빈 목록)
  useEffect(() => {
    fetch('/api/me/projects?pick=1').then(r => r.ok ? r.json() : null).then(j => {
      const list = (j?.projects ?? []) as { id: string; name: string; round: number; start_date: string; kind?: string }[]
      setProjectOpts(prev => [...list, ...prev.filter(x => !list.some(y => y.id === x.id))])
    }).catch(() => {})
  }, [])

  useEffect(() => {
    (async () => {
      try {
        const [mRes, pRes] = await Promise.all([
          fetch('/api/orders-portal/masters'),
          fetch('/api/orders-portal/products'),
        ])
        const m = await mRes.json()
        if (!mRes.ok) throw new Error(m.error ?? '마스터 조회 실패')
        setVendors(m.vendors ?? [])
        setInactiveVendors(m.inactive_vendors ?? [])
        // 목록은 활성 매출처만(2026-11-19) — 저장된 주문 · 상담의 거래처가 비활성 · 매입처라 빠졌으면 이름만 보이게 붙여 둔다
        const keepVendor = (id: string | null | undefined, name: string) => {
          if (!id || ((m.vendors ?? []) as Vendor[]).some(v => v.id === id)) return
          setVendors(prev => prev.some(v => v.id === id) ? prev : [...prev, { id, name: name || '(목록에 없는 거래처)', type: null, group_id: null }])
        }
        setUsedSeasons(m.seasons ?? [])
        setGroups(m.groups ?? [])
        setEmployees(m.employees ?? [])
        setMeName(m.me?.name ?? '')
        setIsParttime(m.me?.is_parttime === true)
        setCanEditCustomers(m.me?.can_edit_customers === true)
        const p = await pRes.json()
        if (pRes.ok) setProducts((p.products ?? []).filter((x: Product) => x.is_active))
        if (pRes.ok) setSalePoVendors(new Set((p.sale_po_vendors ?? []) as string[]))
        setCanRegisterProduct(p.can_edit === true)   // 품목 등록 권한(영업 · 주문 수정) — '품목 등록' 버튼 노출용

        if (orderId || reissueId) {
          const srcId = orderId ?? reissueId
          const oRes = await fetch(`/api/orders-portal/orders/${srcId}`)
          const o = await oRes.json()
          if (!oRes.ok) throw new Error(o.error ?? '주문 조회 실패')
          const ord = o.order
          if (reissueId) {
            // 취소·재등록: 원본 내용 프리필. 주문일도 원본값 프리필 (집계 보전 기본,
            // 오기입 정정 시 화면에서 수정) — 저장 시 원본 취소+링크는 서버가 처리.
            if (ord.source !== 'direct') throw new Error('업로드 주문은 취소·재등록할 수 없습니다.')
            if (ord.canceled_at) throw new Error('이미 취소된 주문입니다. 재등록 주문에서 진행해주세요.')
            setReissueFromNo(ord.order_no ?? srcId)
          } else {
            setOrderNo(ord.order_no)
            setCanEdit(o.can_edit)
          }
          setSenderName(ord.sender_name ?? '')
          setOrderDate(ord.order_date)
          setVendorId(ord.vendor_id)
          keepVendor(ord.vendor_id, [ord.bank_name, ord.branch_name].filter(Boolean).join(' '))
          setGroupId(((m.vendors ?? []) as Vendor[]).find(v => v.id === ord.vendor_id)?.group_id ?? null)
          setContactId(ord.contact_id)
          setCounselorId(ord.counselor_employee_id)
          setContactTel(ord.contact ?? '')
          setPhone(ord.phone ?? '')
          setMemo(ord.memo ?? '')
          if (o.project) {
            setProjectId(o.project.id); setProjectMode(true)
            setProjectOpts(prev => prev.some(x => x.id === o.project.id) ? prev : [...prev, { id: o.project.id, name: o.project.name, round: o.project.round ?? 1, start_date: '', kind: o.project.kind }])
          }
          setCardId(ord.card_id ?? null); setInvoiceEmail(ord.invoice_email ?? '')
          setPrepayOwner(ord.prepay_contact_id ? 'contact' : 'vendor')
          setShip({
            ship_name: ord.ship_name ?? null, ship_phone: ord.ship_phone ?? null, ship_zip: ord.ship_zip ?? null,
            ship_addr1: ord.ship_addr1 ?? null, ship_addr2: ord.ship_addr2 ?? null,
          })
          const prodList: Product[] = pRes.ok ? (p.products ?? []) : []
          // 취소 처리된 품목 행(511)은 폼에 올리지 않는다 — 다시 살아나는 것을 방지
          const activeItems = (o.items as Record<string, unknown>[]).filter(it => !it.is_canceled)
          // line_no → uid 매핑으로 옵션 연결 복원 (품목은 line_no 순으로 로드됨)
          const lineToUid = new Map<number, number>(
            activeItems.map((it, idx) => [it.line_no as number, idx + 1]),
          )
          uidRef.current = activeItems.length + 1
          setItems(activeItems.map((it, idx) => {
            const prod = prodList.find(x => x.id === it.product_id)
            return withShipUnit({
              uid: idx + 1,
              line_key: (it.line_key as string) || newLineKey(),   // 수정 · 재등록도 같은 줄 번호 — 배송명단이 따라온다 (712)
              parent_uid: it.parent_line_no ? (lineToUid.get(it.parent_line_no as number) ?? null) : null,
              product_id: (it.product_id as string) ?? null,
              item_code: (it.item_code as string) ?? '',
              item_name: (it.item_name as string) ?? '',
              order_kind: (it.order_kind as string) ?? '지점',
              purchase_vendor_name: (it.purchase_vendor_name as string) ?? '',
              sale_price: (it.sale_price as number) ?? 0,
              quantity: (it.quantity as number) ?? 1,
              shipping_fee: (it.shipping_fee as number) ?? 0,
              discount_amount: (it.discount_amount as number) ?? 0,
              discount_mode: ((it.discount_mode as string) === '단가' ? '단가' : '정액') as '정액' | '단가',
              discount_unit: (it.discount_unit as number) ?? 0,
              purchase_price: (it.purchase_price as number) ?? 0,
              purchase_shipping: (it.purchase_shipping as number) ?? 0,
              ...draftExtrasFromRow(it),   // 매입할인 · 주문시기 (708)
              stock_role: it.stock_role === 'in' || it.stock_role === 'out' ? it.stock_role : null,   // 재고 칸 (1400)
              stock_cost_saved: it.stock_cost != null ? Number(it.stock_cost) : null,
              memo: (it.memo as string) ?? '',
              status: '', option_note: '',   // 상담일지 전용 필드 — 주문 폼에서는 미사용
              branch_sale_price: prod?.sale_price ?? 0,
              individual_sale_price: prod?.individual_sale_price ?? 0,
              branch_purchase_price: prod?.purchase_price ?? 0,
              carton_unit: prod?.carton_unit ?? 0,
              carton_shipping_fee: prod?.carton_shipping_fee ?? 0,
              loose_shipping_fee: prod?.loose_shipping_fee ?? 0,
            })
          }))
        } else if (consultId) {
          // 상담일지 → 주문 전환: 상담 내용으로 미리 채움
          const cRes = await fetch(`/api/orders-portal/consultations/${consultId}`)
          const c = await cRes.json()
          if (!cRes.ok) throw new Error(c.error ?? '상담일지 조회 실패')
          const consult = c.consult
          // 보내는분 그룹 (713): 둘 이상이면 그룹을 정해서 들어와야 한다 — 아니면 보내는분별 주문서 화면으로
          type G = { sender: string; label: string; index: number; line_nos: number[]; converted: boolean; card_id: string | null; invoice_email: string | null; entry: PayGroupEntry }
          const gState = (c.group_state ?? null) as { multi: boolean; groups: G[] } | null
          let grp: G | null = null
          if (gState?.multi) {
            grp = groupSender === undefined ? null : gState.groups.find(g => g.sender === normSender(groupSender)) ?? null
            if (!grp) { router.replace(`/orders/consultations/${consultId}/split`); return }
            setGroupInfo({ sender: grp.sender, label: grp.label, index: grp.index, count: gState.groups.length })
          } else grp = gState?.groups[0] ?? null
          setConsultGroup(grp ? grp.sender : null)
          // 상담에서 정해 둔 결제 진행 요청 — 아직 나가지 않았고 이 그룹의 첫 주문일 때만 미리 채운다(사람이 나눈 분할 주문은 첫 주문에만)
          const preset = grp && !grp.converted && !grp.entry.sent ? grp.entry.pay_request : null
          setPayReq(preset); setPayFromConsult(preset)
          setVendorId(consult.vendor_id)
          keepVendor(consult.vendor_id, [consult.bank_name, consult.branch_name].filter(Boolean).join(' '))
          setGroupId(consult.vendor_group_id
            ?? ((m.vendors ?? []) as Vendor[]).find(v => v.id === consult.vendor_id)?.group_id ?? null)
          setContactId(consult.contact_id)
          // 상담에 자유 입력된 업체·지점: 마스터에 같은 이름이 있으면 자동 선택,
          // 없으면 신규 매출처 폼에 미리 채워 한 번에 등록되게 한다 (2026-08-25 확정)
          if (!consult.vendor_id && (consult.bank_name || consult.branch_name)) {
            const bank = String(consult.bank_name ?? '').trim()
            const branch = String(consult.branch_name ?? '').trim()
            const full = [bank, branch].filter(Boolean).join(' ')
            const vlist = (m.vendors ?? []) as Vendor[]
            const matched = vlist.find(v => v.name === full)
              ?? (branch && branch !== full ? vlist.find(v => v.name === branch) : undefined)
            if (matched) {
              setVendorId(matched.id)
              setGroupId(matched.group_id ?? null)
            } else {
              // 마스터에 없는 주문처 — 등록 창에 업체 · 지점 · 담당자를 한 번에 채워 연다
              const mgr = splitManager(String(consult.manager_name ?? ''))
              setRegDlg({ task: 'branch', groupId: consult.vendor_group_id ?? null, groupName: bank || branch, branchName: bank ? branch : '', vendorId: null,
                contactName: consult.contact_id ? '' : mgr.name, contactTitle: consult.contact_id ? '' : mgr.title, contactPhone: String(consult.phone ?? '') })
            }
          }
          // 자유 입력 담당자: 담당자 목록 로드 후 자동 매칭/신규 등록 프리필
          if (!consult.contact_id && consult.manager_name) {
            setPendingManager(String(consult.manager_name))
          }
          // 상담자 = 고객의 다올 담당 — 담당자 목록이 로드되면 아래 effect가 채운다 (상담 작성자 아님, 2026-11-05 사용자 확정)
          setPhone(consult.phone ?? '')
          setContactTel(consult.tel ?? '')
          setMemo(consult.memo ?? '')
          setSenderName(gState?.multi && grp ? grp.sender : (consult.sender_name ?? ''))   // 보내는분 명의 승계 (712) — 그룹 주문서는 그룹의 보내는분
          // 상담에서 고른 카드 · 계산서 이메일을 이어받는다(122) — 그룹이 결제 정보를 따로 적었으면 그 값(713)
          setCardId((grp ? grp.card_id : consult.card_id) ?? null); setInvoiceEmail((grp ? grp.invoice_email : consult.invoice_email) ?? '')
          // 배송지 (706): 상담에 입력한 배송지가 주문처 최근 배송지보다 우선 (사용자 확정 2026-11-06)
          // 상담 배송지가 비어 있으면 빈칸 그대로 — 최근 배송지로 다시 채우지 않는다(2026-12-14 사용자 결정: 상담에서 '비우기'한 주소가 전환 때 되살아나던 문제).
          //   새 상담은 작성 때 이미 최근 배송지가 채워지므로 비어 있으면 일부러 비운 것으로 본다. 필요하면 배송지 칸의 '최근 배송지'에서 고른다.
          //   예외: 상담 때 주문처가 마스터에 연결되지 않아 자동 채움이 없었던 상담(vendor_id 없음)은 지금처럼 전환 때 최근 배송지를 채운다.
          if (hasShip(consult)) {
            setShip({
              ship_name: consult.ship_name ?? null, ship_phone: consult.ship_phone ?? null, ship_zip: consult.ship_zip ?? null,
              ship_addr1: consult.ship_addr1 ?? null, ship_addr2: consult.ship_addr2 ?? null,
            })
            setShipFromConsult(true)
          } else if (consult.vendor_id) {
            setShipFromConsult(true)
          }
          const label = [consult.bank_name, consult.branch_name, consult.manager_name].filter(Boolean).join(' ')
          setConsultInfo({
            label: `${consult.consult_date} 상담 (${consult.consult_type})${label ? ` — ${label}` : ''}`,
            needMaster: !consult.vendor_id || !consult.contact_id,
          })
          const prodList: Product[] = pRes.ok ? (p.products ?? []) : []
          const allItems = (c.items ?? []) as Record<string, unknown>[]
          // 그룹 주문서는 그 그룹의 줄만 (713)
          const cItems = gState?.multi && grp ? allItems.filter(s => grp!.line_nos.includes(s.line_no as number)) : allItems
          if (cItems.length) {
            // 상담 품목의 옵션 연결(parent_line_no)도 전환 시 그대로 복원 (701)
            // 배송비 처리 (703 확정): 배송비 "품목"(product_id 있음, 판매 0·매입만)은
            // 일반 품목 행으로 그대로 넘긴다. 702의 이름 고정 의사 행(품목 미연결)만
            // 과거 호환으로 본 상품의 배송비 컬럼에 합산해 접는다.
            const isLegacyShip = (s: Record<string, unknown>) => s.is_shipping === true && !s.product_id
            const shipByParent = new Map<number, number>()   // 키 -1 = 부모 미상 (첫 품목에 합산 — 유실 방지)
            for (const s of cItems) {
              if (isLegacyShip(s)) {
                const fee = ((s.sale_price as number) ?? 0) * ((s.quantity as number) ?? 1)
                const key = (s.parent_line_no as number) || -1
                shipByParent.set(key, (shipByParent.get(key) ?? 0) + fee)
              }
            }
            const realItems = cItems.filter(s => !isLegacyShip(s))
            const realLineToUid = new Map<number, number>(realItems.map((s, idx) => [s.line_no as number, idx + 1]))
            uidRef.current = realItems.length + 1
            setItems(realItems.map((it, idx) => {
              const prod = prodList.find(x => x.id === it.product_id)
              return withShipUnit({
                uid: idx + 1,
                line_key: (it.line_key as string) || newLineKey(),   // 상담 품목 줄 번호 승계 — 상담 명단이 이 줄로 넘어온다 (712)
                parent_uid: it.parent_line_no ? (realLineToUid.get(it.parent_line_no as number) ?? null) : null,
                product_id: (it.product_id as string) ?? null,
                item_code: (it.item_code as string) ?? '',
                item_name: (it.item_name as string) ?? '',
                order_kind: (it.order_kind as string) ?? '지점',
                purchase_vendor_name: (it.purchase_vendor_name as string) ?? '',
                sale_price: (it.sale_price as number) ?? 0,
                quantity: (it.quantity as number) ?? 1,
                shipping_fee: ((it.shipping_fee as number) ?? 0)
                  + (shipByParent.get(it.line_no as number) ?? 0)
                  + (idx === 0 ? (shipByParent.get(-1) ?? 0) : 0),
                discount_amount: (it.discount_amount as number) ?? 0,
                discount_mode: ((it.discount_mode as string) === '단가' ? '단가' : '정액') as '정액' | '단가',
                discount_unit: (it.discount_unit as number) ?? 0,
                purchase_price: (it.purchase_price as number) ?? 0,
                purchase_shipping: (it.purchase_shipping as number) ?? 0,
                ...draftExtrasFromRow(it),   // 매입할인 · 주문시기 — 상담 값 그대로 (708)
                // 상담 품목의 상태·기타사항은 주문 품목 메모로 병합 (전환 시 유실 방지)
                memo: [
                  (it.memo as string) ?? '',
                  (it.status as string) ? `상태 ${it.status}` : '',
                  (it.option_note as string) ?? '',
                ].filter(Boolean).join(' · '),
                status: '', option_note: '',
                branch_sale_price: prod?.sale_price ?? 0,
                individual_sale_price: prod?.individual_sale_price ?? 0,
                branch_purchase_price: prod?.purchase_price ?? 0,
                carton_unit: prod?.carton_unit ?? 0,
                carton_shipping_fee: prod?.carton_shipping_fee ?? 0,
                loose_shipping_fee: prod?.loose_shipping_fee ?? 0,
              })
            }))
          }
        }
      } catch (e) {
        setError(e instanceof Error ? e.message : '조회 실패')
      }
      setLoading(false)
    })()
  }, [orderId, consultId, reissueId, groupSender, router])

  // 개인 고객 모드 판정 — 모임(심통회 등)을 고르면 일반 지점과 같다
  const selGroup = groups.find(g => g.id === groupId)
  const indMode = !!selGroup?.is_individual
  const selVendor = vendors.find(v => v.id === vendorId)
  const moimSelected = indMode && !!selVendor && isMoimVendor(selVendor, selGroup?.name)
  const indPick = indMode && !moimSelected
  const loadIndCustomers = useCallback(async (gid: string) => {
    const res = await fetch(`/api/orders-portal/masters?individual_group=${gid}`)
    const json = await res.json().catch(() => ({}))
    setIndCustomers(res.ok ? (json.customers ?? []) : [])
  }, [])
  useEffect(() => {
    if (indMode && groupId) loadIndCustomers(groupId)
    else setIndCustomers([])
  }, [indMode, groupId, loadIndCustomers])
  const pickIndividual = (c: IndividualCustomerOpt) => {
    setVendorId(c.vendor_id)
    setContactId(c.contact_id)
    if (c.phone) setPhone(c.phone)
    autoCounselor.current = true
    setCounselorId(c.staff_employee_id ?? null)
  }

  // 주문처 선택 → 담당자 목록 + 계산서 발행처(청구처, 114)
  const [billingTo, setBillingTo] = useState<{ name: string; biz_number: string | null } | null>(null)
  const loadContacts = useCallback(async (vid: string) => {
    const res = await fetch(`/api/orders-portal/masters?vendor_id=${vid}`)
    const json = await res.json()
    setContacts(res.ok ? (json.contacts ?? []) : [])
    setBillingTo(res.ok ? (json.billing ?? null) : null)
    setContactsLoadedFor(vid)
  }, [])
  useEffect(() => {
    if (vendorId) loadContacts(vendorId)
    else { setContacts([]); setContactsLoadedFor(null); setBillingTo(null) }
  }, [vendorId, loadContacts])

  // 주문처 선결제 잔액 — 안내만. 사용은 저장 후 주문 상세 › 결제 내역에서 (2026-11-05 확정)
  useEffect(() => {
    setPrepayBalance(0); setPersonalBalance(0)
    if (!vendorId) return
    let alive = true
    fetch(`/api/orders-portal/prepay-balance?vendor_id=${vendorId}${contactId ? `&contact_id=${contactId}` : ''}`)
      .then(r => r.ok ? r.json() : null)
      .then(j => { if (alive && j) { setPrepayBalance(Number(j.balance ?? 0)); setOwnerReady(j.owner_ready === true); setPersonalBalance(Number(j.personal_balance ?? 0)) } })
      .catch(() => {})
    return () => { alive = false }
  }, [vendorId, contactId])
  // 고객을 비우면 '고객 개인'은 고를 수 없다
  useEffect(() => { if (!contactId) setPrepayOwner('vendor') }, [contactId])

  // 상담 전환의 자유 입력 담당자명 처리 — 목록 로드가 끝난 뒤에만 판정한다.
  // "권오병 부장님" → 이름 권오병·직함 부장 (인물 마스터는 순수 이름만 저장)
  useEffect(() => {
    if (!pendingManager) return
    const { name, title } = splitManager(pendingManager)
    // 개인 고객: 같은 이름의 개인 고객이 하나면 선택, 아니면 신규 개인 고객 등록 프리필
    if (indPick && groupId) {
      const same = indCustomers.filter(c => c.name === name)
      if (same.length === 1) pickIndividual(same[0])
      else setRegDlg({ task: 'branch', groupId, groupName: selGroup?.name ?? '', branchName: '', vendorId: null, contactName: name, contactTitle: title, contactPhone: phone })
      setPendingManager(null)
      return
    }
    if (!vendorId || contactsLoadedFor !== vendorId) return
    const found = contacts.find(c => c.name === name)
    if (found) {
      setContactId(found.contact_id)
      if (found.phone) setPhone(found.phone)
    } else {
      setRegDlg({ task: 'contact', groupId, groupName: selGroup?.name ?? '', branchName: '', vendorId, vendorLabel: selVendor?.name ?? '', contactName: name, contactTitle: title, contactPhone: phone })
    }
    setPendingManager(null)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pendingManager, vendorId, contactsLoadedFor, contacts, indPick, indCustomers])

  // 고객이 정해지면 그 고객의 다올 담당을 상담자로 (자동 모드일 때만 — 비어 있으면 상담자도 비움)
  useEffect(() => {
    if (!autoCounselor.current || !contactId || contactsLoadedFor !== vendorId) return
    const c = contacts.find(x => x.contact_id === contactId)
    if (c) setCounselorId(c.staff_employee_id ?? null)
  }, [contactId, contacts, contactsLoadedFor, vendorId])

  const pickContact = (cid: string | null) => {
    setContactId(cid)
    const c = contacts.find(x => x.contact_id === cid)
    if (c?.phone) setPhone(c.phone)
    if (c?.tel) setContactTel(c.tel)          // 유선도 마스터에서 (116)
    // 직원이 고객을 다시 고르면 그 고객의 다올 담당으로 상담자를 맞춘다 (수정 · 재등록 포함)
    autoCounselor.current = true
    setCounselorId(c?.staff_employee_id ?? null)
  }

  // 매출처 등록 · 변경 창에서 등록 · 선택을 마친 뒤 — 지점 · 담당자를 이 주문에 넣는다
  const openRegister = (task: 'branch' | 'contact', extra: Partial<RegisterInitial> = {}) => setRegDlg({
    task, groupId, groupName: selGroup?.name ?? '', branchName: '', vendorId: task === 'contact' ? vendorId : null,
    vendorLabel: task === 'contact' ? (selVendor?.name ?? '') : undefined, contactName: '', contactTitle: '', contactPhone: '',
    // 화면에서 고른 담당자 — 창의 '담당자 이동'이 이 사람을 미리 고른다
    contactId: indPick ? null : contactId, contactLabelName: contacts.find(c => c.contact_id === contactId)?.name, ...extra,
  })
  const onRegistered = async (r: RegisterResult) => {
    setRegDlg(null); setError(null); setPendingManager(null)
    if (r.vendor_created) {
      const mRes = await fetch('/api/orders-portal/masters')
      const m = await mRes.json().catch(() => ({}))
      if (mRes.ok) { setVendors(m.vendors ?? []); setGroups(m.groups ?? []); setInactiveVendors(m.inactive_vendors ?? []) }
    }
    if (r.individual && r.group_id) await loadIndCustomers(r.group_id)
    setGroupId(r.group_id ?? groupId)
    setVendorId(r.vendor_id)
    await loadContacts(r.vendor_id)          // 같은 지점에 담당자만 추가한 경우에도 목록을 다시 읽는다
    const keep = !!r.keep_contact && r.vendor_id === vendorId   // 지점 이름만 바꾼 경우 — 고른 담당자는 그대로
    if (!keep) setContactId(r.contact?.contact_id ?? null)
    if (r.contact?.phone) setPhone(r.contact.phone)
    if (r.contact) { autoCounselor.current = true; setCounselorId(r.contact.staff_employee_id) }   // 새 고객의 다올 담당 = 상담자
    setNotice(r.notice + (r.contact || keep ? '' : ' 담당자를 선택하거나 등록해 주세요.'))
  }

  // 비활성 매출처 다시 사용 (2026-11-19) — 지점 검색의 회색 항목을 고르면 활성화 후 선택
  const pickInactiveVendor = async (v: InactiveVendor) => {
    setReactivating(true); setError(null)
    const r = await reactivateVendor(v.id)
    if ('error' in r) { setError(r.error); setReactivating(false); return }
    const mRes = await fetch('/api/orders-portal/masters')
    const m = await mRes.json()
    if (mRes.ok) { setVendors(m.vendors ?? []); setGroups(m.groups ?? []); setInactiveVendors(m.inactive_vendors ?? []) }
    setVendorId(r.vendor_id)
    setGroupId(r.group_id ?? groupId)
    setContactId(null)
    setNotice(`비활성이던 매출처 '${r.name}'을(를) 다시 사용합니다 — 매출처관리 목록에도 다시 보입니다.`)
    setReactivating(false)
  }

  // 미등록 은행 점포를 골라 매출처로 등록한 뒤 그 지점을 쓴다 (121, 2026-11-23)
  const pickRegisteredBranch = async (r: RegisteredBranch) => {
    const mRes = await fetch('/api/orders-portal/masters')
    const m = await mRes.json()
    if (mRes.ok) { setVendors(m.vendors ?? []); setGroups(m.groups ?? []); setInactiveVendors(m.inactive_vendors ?? []) }
    setVendorId(r.vendor_id)
    setGroupId(r.group_id ?? groupId)
    setContactId(null)
    setNotice(r.existed ? `이미 있던 매출처 '${r.name}'을(를) 선택했습니다.` : `은행연합회 점포 '${r.name}'을(를) 매출처로 등록했습니다 — 담당자를 선택하거나 신규 등록해주세요.`)
  }

  // ── 고객 쌍방향 추천 (2026-11-18 사용자 승인 — 시안 docs/mockups/고객_쌍방향추천_시안.html) ──
  //  담당자 이름 · 핸드폰으로 전체 담당자에서 찾아 업체 · 지점 · 담당자 · 번호 · 상담자를 한 번에 채운다. 고를 때만 채움 · 되돌리기
  const staffName = (id: string | null) => (id ? employees.find(e => e.id === id)?.name ?? null : null)
  const [contactQ, setContactQ] = useState('')
  const [globalOpen, setGlobalOpen] = useState(false)
  useEffect(() => { setGlobalOpen(false) }, [vendorId])
  const nameKey = contactQ.trim().replace(/님$/, '').trim()
  const localNameMatch = !!nameKey && contacts.some(c =>
    contactLabel(c.name, c.title).includes(nameKey) || c.name.includes(nameKey.split(/\s+/)[0]))
  const nameSearch = useCustomerSearch(contactQ,
    !indPick && nameKey.length >= 2 && !isPhoneLike(contactQ) && (!vendorId || globalOpen || !localNameMatch))
  const phoneSearch = useCustomerSearch(phone, !indPick && !contactId && isPhoneLike(phone))
  type CustSnap = { groupId: string | null; vendorId: string | null; contactId: string | null; phone: string; contactTel: string; counselorId: string | null }
  const [fill, setFill] = useState<{ text: string; prev: CustSnap; movedFrom: string | null } | null>(null)
  const [phoneDismissed, setPhoneDismissed] = useState('')
  const placeOfVendor = (vid: string | null) => {
    const v = vendors.find(x => x.id === vid)
    if (!v) return ''
    const g = groups.find(x => x.id === v.group_id)?.name
    return [g, branchLabel(v.name, g)].filter(Boolean).join(' ') || v.name
  }
  const applyCustomer = (h: CustomerHit, a: CustomerAsg) => {
    const prev: CustSnap = { groupId, vendorId, contactId, phone, contactTel, counselorId }
    setGroupId(a.group_id ?? null)
    setVendorId(a.vendor_id)
    setContactId(h.contact_id)
    if (!phone.trim() && h.phone) setPhone(h.phone)
    if (!contactTel.trim() && h.tel) setContactTel(h.tel)
    autoCounselor.current = true
    setCounselorId(a.staff_employee_id ?? null)     // 상담자 = 고객의 다올 담당 (112)
    setGlobalOpen(false)
    const movedFrom = prev.vendorId && prev.vendorId !== a.vendor_id ? placeOfVendor(prev.vendorId) : null
    const staff = staffName(a.staff_employee_id)
    setFill({ text: `${asgPlace(a)} · ${contactLabel(h.name, a.title)}${staff ? ` · 다올담당 ${staff}` : ''}`, prev, movedFrom })
  }
  const undoFill = () => {
    if (!fill) return
    const p = fill.prev
    setGroupId(p.groupId); setVendorId(p.vendorId); setContactId(p.contactId)
    setPhone(p.phone); setContactTel(p.contactTel); setCounselorId(p.counselorId)
    setFill(null)
  }
  // 인사이동: 처음 고른 지점으로 되돌린다 — 주문서는 마스터 담당자만 저장하므로 그 지점에서 담당자를 다시 고르거나 등록
  const keepTypedBranch = () => {
    if (!fill) return
    const p = fill.prev
    setGroupId(p.groupId); setVendorId(p.vendorId); setContactId(null)
    setFill(null)
  }
  const exactPhoneHits = phoneSearch.hits.filter(h => h.exact)
  const exactPhone = exactPhoneHits.length === 1 && normTel(phone) !== phoneDismissed ? exactPhoneHits[0] : null

  // 미등록 상품 → 품목 관리 등록 (2026-11-19, 품목관리 트랙 부품 product-register-dialog)
  const [canRegisterProduct, setCanRegisterProduct] = useState(false)
  const purchaseVendors = usePurchaseVendors()   // 매입처 칸 목록 · 등록 창 (2026-12-28)
  const [registerUid, setRegisterUid] = useState<number | null>(null)
  const registerRow = registerUid === null ? null : items.find(x => x.uid === registerUid) ?? null
  const setItem = (i: number, patch: Partial<ItemDraft>) =>
    setItems(prev => prev.map((it, idx) => idx === i ? enforceStock({ ...it, ...patch }) : it))

  // ── 선매입 재고 (1400) ──
  // 품번이 고른 품목들의 남은 재고를 받아 둔다 — 재고 있음 안내 · 재고 원가 미리보기용(저장 때 서버가 다시 계산)
  const [stockAvail, setStockAvail] = useState<StockAvail>({})
  const stockFetched = useRef(new Set<string>())
  const productKey = useMemo(() => Array.from(new Set(items.map(x => x.product_id).filter(Boolean) as string[])).sort().join(','), [items])
  useEffect(() => {
    const need = productKey.split(',').filter(id => id && !stockFetched.current.has(id))
    if (!need.length) return
    need.forEach(id => stockFetched.current.add(id))
    const ex = orderId ?? reissueId
    fetch(`/api/stock/available?product_ids=${need.join(',')}${ex ? `&exclude=${ex}` : ''}`)
      .then(r => r.ok ? r.json() : null)
      .then(j => { if (j?.products) setStockAvail(prev => ({ ...prev, ...j.products })) })
      .catch(() => { /* 안내용 — 실패해도 저장 검사는 서버가 한다 */ })
  }, [productKey, orderId, reissueId])
  // 재고 출고 행별 예상 재고 원가 (먼저 들어온 입고분부터, 같은 품목 여러 행은 위에서부터 차례로)
  const stockPreview = useMemo(() => {
    const left = new Map<string, { remaining: number; unit_cost: number; date: string }[]>()
    const out = new Map<number, ReturnType<typeof previewFifo>>()
    for (const it of items) {
      if (it.stock_role !== 'out' || !it.product_id) continue
      if (!left.has(it.product_id)) left.set(it.product_id, (stockAvail[it.product_id]?.lots ?? []).map(l => ({ ...l })))
      const lots = left.get(it.product_id)!
      const pv = previewFifo(lots, it.quantity || 0)
      // 가져간 만큼 줄여 다음 행에 넘긴다
      let take = (it.quantity || 0) - pv.short
      for (const l of lots) { if (take <= 0) break; const t = Math.min(take, l.remaining); l.remaining -= t; take -= t }
      out.set(it.uid, pv)
    }
    return out
  }, [items, stockAvail])
  // 재고 칸 변경 — "없음"으로 돌아가면 품목 마스터 가격을 다시 채운다(추천값)
  const setStockRole = (i: number, role: 'in' | 'out' | null) => {
    const it = items[i]
    if (!it) return
    if (role) { setItem(i, { stock_role: role, stock_dismissed: false }); return }
    const restore: Partial<ItemDraft> = it.product_id ? {
      ...priceRule(it, it.quantity),
      ...autoShipPatch(it),
    } : {}
    setItem(i, { stock_role: null, ...restore })
  }

  const pickProduct = (i: number, pid: string | null) => {
    const p = products.find(x => x.id === pid)
    if (!p) return
    const cur = items[i]
    if (!cur) return
    setItem(i, { ...draftFromProduct(p, cur), order_season: seasonFor(i) })
  }
  // 주문시기 기본값 (708): 이미 적혀 있으면 유지 → 윗 행 값 → 상시 (2026-12-10 — 명절 자동 제안 폐지)
  const seasonFor = (i: number) =>
    items[i]?.order_season || items.slice(0, i).reverse().find(x => x.order_season)?.order_season || defaultSeason()

  // 구분 변경 시 마스터 기준으로 판매가·매입가·배송비 재적용 (칸은 수정 가능 — 추천값)
  const setKind = (i: number, kind: string) => {
    const it = items[i]
    if (!it) return
    const patch: Partial<ItemDraft> = { order_kind: kind, ...(it.product_id ? priceRule({ ...it, order_kind: kind }, it.quantity) : {}) }
    setItem(i, { ...patch, ...reshipPatch({ ...it, ...patch }) })
  }

  // 옵션(부가상품) 추가 — 같은 매입처의 부가상품을 본 상품 행 바로 아래에 붙인다
  const addAddon = (parentIdx: number, p: Product) => {
    setItems(prev => {
      const parent = prev[parentIdx]
      if (!parent) return prev
      const base: ItemDraft = { ...emptyItem(nextUid()), parent_uid: parent.uid, order_kind: parent.order_kind, quantity: parent.quantity, order_season: parent.order_season }
      const draft: ItemDraft = { ...base, ...draftFromProduct(p, base) }
      // 본 상품 행의 기존 옵션 묶음 뒤에 삽입
      let at = parentIdx + 1
      while (at < prev.length && prev[at].parent_uid === parent.uid) at++
      return [...prev.slice(0, at), draft, ...prev.slice(at)]
    })
  }

  // 행 삭제 — 본 상품 행을 지우면 딸린 부자재(옵션) 행은 남겨서 본 상품 행으로 돌린다 (2026-12-07 사용자 결정 — 이전엔 함께 삭제)
  const removeRow = (uid: number) =>
    setItems(prev => prev.filter(it => it.uid !== uid).map(it => (it.parent_uid === uid ? { ...it, parent_uid: null } : it)))

  // '부자재' 체크 (2026-12-07 사용자 확정 — 시안 docs/mockups/부자재체크_발주칸머리줄_시안.html)
  // 체크 = 바로 위 본 상품 행의 └ 행으로 붙임(발주서 품목 표엔 들어가고 배송명단에서만 빠짐), 해제 = 본 상품 행으로.
  // 붙일 본 상품이 없거나(맨 위) 자기 아래에 부자재가 딸린 본 상품 행은 체크할 수 없다
  const parentAbove = (list: ItemDraft[], idx: number) => {
    for (let k = idx - 1; k >= 0; k--) if (list[k].parent_uid == null) return list[k]
    return null
  }
  const setAddon = (idx: number, on: boolean) =>
    setItems(prev => {
      const row = prev[idx]
      if (!row) return prev
      if (!on) return prev.map((it, k) => (k === idx ? { ...it, parent_uid: null } : it))
      if (prev.some(it => it.parent_uid === row.uid)) return prev
      const parent = parentAbove(prev, idx)
      if (!parent) return prev
      return prev.map((it, k) => (k === idx ? { ...it, parent_uid: parent.uid } : it))
    })

  // 갯수 변경 → 단가 할인 · 매입배송비 자동 재계산(704) + 고객 택배비 = 박스당 단가 유지 × 새 박스 수.
  // 고객 택배비 자동 채움(카톤 공식)은 2026-11-12 제거 — 기본 0원, '택배비(판매)' 칸에서 입력
  const setQuantity = (i: number, qty: number) => {
    const it = items[i]
    setItem(i, it ? quantityPatch(it, qty) : { quantity: qty })
  }

  // 마진 원가 = 매입합계 + 재고 원가, 선매입 입고 행은 빠진다 (lib/stock-cost.ts marginCostOf 와 같은 식 — 재고 원가는 미리보기)
  const totals = useMemo(() => {
    const filled = items.filter(it => it.item_name.trim())
    const total = filled.reduce((s, it) => s + lineTotal(it), 0)
    const cost = filled.reduce((s, it) => s + lineCost(it), 0)
    const stockIn = filled.filter(it => it.stock_role === 'in').reduce((s, it) => s + lineCost(it), 0)
    const stockCost = filled.filter(it => it.stock_role === 'out').reduce((s, it) => s + (stockPreview.get(it.uid)?.cost ?? 0), 0)
    return { total, cost, stockIn, stockCost, margin: total - (cost - stockIn) - stockCost }
  }, [items, stockPreview])

  // 품목별 배송명단 (712) — 본 상품 줄(부자재 · 배송비 행 제외)에 붙는다. 주문은 메모를 옵션 자리로 쓴다
  const rosterLines = useMemo<RosterLine[]>(() => items
    .filter(it => it.item_name.trim() && !it.is_shipping && !it.parent_uid)
    .map(it => ({
      line_key: it.line_key, item_name: it.item_name.trim(), option: it.memo.trim() || null, order_season: it.order_season || null,
      order_kind: it.order_kind, quantity: it.quantity, product_id: it.product_id, item_code: it.item_code || null,
    })), [items])
  const roster = useRoster({
    orderId: isEdit ? orderId : null,
    previewConsultationId: !isEdit && consultId ? consultId : null,
    previewOrderId: !isEdit && reissueId ? reissueId : null,
    lines: rosterLines, docSender: senderName.trim() || null, disabled: isEdit && !canEdit,
  })

  const submit = async (andContinue?: boolean) => {
    setError(null); setNotice(null)
    const payload = {
      order_date: orderDate,
      vendor_id: vendorId,
      contact_id: contactId,
      counselor_employee_id: counselorId,
      contact: contactTel || null,
      phone: phone || null,
      memo: memo || null,
      project_id: projectId || null,
      card_id: cardId,
      invoice_email: invoiceEmail.trim() || null,
      ...(ownerReady ? { prepay_owner: prepayOwner === 'contact' && contactId && items.some(it => it.item_name.trim() === '선결제') ? 'contact' : 'vendor' } : {}),
      sender_name: senderName.trim() || null,
      ship,
      items: (() => {
        const filled = items.filter(it => it.item_name.trim())
        const posByUid = new Map(filled.map((it, idx) => [it.uid, idx + 1]))
        // 화면 전용 칸(재고 안내 닫음 · 저장된 재고 원가)은 보내지 않는다 — 서버는 재고 원가를 직접 계산 · 승계
        return filled.map(it => {
          const row: Record<string, unknown> = { ...it, parent_line_no: it.parent_uid ? (posByUid.get(it.parent_uid) ?? null) : null }
          delete row.stock_dismissed; delete row.stock_cost_saved
          return row
        })
      })(),
    }
    if (!payload.vendor_id) { setError('주문처를 선택해주세요.'); return }
    if (!payload.contact_id) { setError('거래처 담당자를 선택해주세요. (목록에 없으면 담당자 칸 목록 아래 "+ 담당자 추가 · 교체" 또는 위의 "매출처 등록 · 변경"으로 등록)'); return }
    if (!payload.counselor_employee_id) { setError('다올담당을 선택해주세요.'); return }
    if (projectMode && !projectId) { setError('프로젝트를 고르거나 주문 구분을 일반 주문으로 바꿔주세요.'); return }
    if (!payload.items.length) { setError('품목을 1개 이상 입력해주세요.'); return }
    // 매입처 = 목록에서 고르거나 등록 (2026-12-28 — 서버가 같은 검사를 다시 한다)
    const vendorProblem = vendorSaveProblem(purchaseVendors.picks, items, id => products.find(p => p.id === id) ?? { is_shipping: true }, false)   // 비활성 품목은 화면에 정보가 없어 빈칸 판정을 서버에 맡긴다
    if (vendorProblem) { setError(vendorProblem); return }
    // 재고 출고가 남은 재고보다 많으면 저장 전에 알린다 (서버도 같은 검사로 막는다)
    const shortRow = items.find(it => it.stock_role === 'out' && (stockPreview.get(it.uid)?.short ?? 0) > 0)
    if (shortRow) {
      const pv = stockPreview.get(shortRow.uid)!
      const left = (shortRow.quantity || 0) - pv.short
      setError(`재고 출고 "${shortRow.item_name}" ${won(shortRow.quantity)}개가 남은 선매입 재고 ${won(left)}개보다 많습니다 — 수량을 줄이거나, 초과분 ${won(pv.short)}개는 행을 나눠 재고 칸 "없음"(새로 매입)으로 넣어 주세요.`)
      return
    }

    // 결제 진행 요청 (713) — 신규 · 상담 전환만. 저장 전에 화면에서 한 번 본다(서버가 다시 검사)
    const sendPay = !isEdit && !reissueId ? payReq : null
    if (sendPay) {
      const prob = payPresetProblem(sendPay, { hasCard: !!cardId, total: totals.total })
      if (prob) { setError(prob); return }
    }

    setSaving(true)
    try {
      if (!isEdit) {
        // 신규·상담 전환·취소 재등록 — 재등록이면 서버가 원본 취소+링크+수금·발주 승계까지 처리
        const res = await fetch('/api/orders-portal/orders', {
          method: 'POST', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            ...payload,
            ...(consultId ? { consultation_id: consultId, ...(consultGroup != null ? { consult_group: consultGroup } : {}) } : {}),
            ...(reissueId ? { reissue_of: reissueId } : {}),
            ...(sendPay ? { pay_request: sendPay } : {}),
          }),
        })
        const json = await res.json()
        if (!res.ok) throw new Error(json.error ?? '저장 실패')
        if (json.warning) await alertDialog(json.warning)
        // 저장 전에 잡아 둔 배송명단 — 주문이 생긴 뒤 저장 (712)
        if (json.id) {
          const rErr = await roster.flush({ orderId: json.id })
          if (rErr) await alertDialog(rErr)
        }
        if (consultId && json.consult_multi) {
          // 보내는분 그룹 주문서 (713) — 보내는분별 주문서 화면으로 돌아가 다음 그룹
          if (json.pay_request_id) await alertDialog(`주문 ${json.order_no} 저장 — 결제 진행 요청을 보냈습니다.`)
          router.push(`/orders/consultations/${consultId}/split`)
          return
        }
        if (andContinue && !reissueId) {
          setPayReq(null); setPayFromConsult(null)
          setNotice(`주문 ${json.order_no} 저장 완료${json.pay_request_id ? ' · 결제 진행 요청을 보냈습니다' : ''} — 이어서 입력하세요.`)
          setGroupId(null); setVendorId(null); setContactId(null); setContactTel(''); setPhone(''); setMemo(''); setProjectId(''); setProjectMode(false)
          setCardId(null); setInvoiceEmail(''); emailAutoRef.current = null; setEmailAuto(null); setSenderName('')
          setItems([emptyItem(nextUid())])
        } else {
          router.push(`/orders/${json.id}`)
        }
      } else {
        const res = await fetch(`/api/orders-portal/orders/${orderId}`, {
          method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload),
        })
        const json = await res.json()
        if (!res.ok) throw new Error(json.error ?? '수정 실패')
        if (json.warning) await alertDialog(json.warning)
        router.push(`/orders/${orderId}`)
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : '저장 실패')
    }
    setSaving(false)
  }

  if (loading) return <div className="text-center py-16 text-slate-500">로딩 중...</div>
  if (isEdit && !canEdit) {
    return (
      <div className="px-4 py-3 bg-amber-50 border border-amber-200 text-amber-800 text-sm rounded-lg">
        입력 당일이 지난 주문은 직접 수정할 수 없습니다 — 주문 상세의 <b>취소·재등록</b>으로 진행해주세요.
        (업로드 주문·취소된 주문은 수정 대상이 아닙니다)
      </div>
    )
  }

  // 입력 칸 — 테두리는 한 가지, 종류는 바탕으로(흰 = 직접 입력 · 옅은 파랑 = 마스터에서 선택 · 회색 = 자동) — components/ui/kit.tsx
  const label = labelCls
  const free = fieldCls('free')
  const auto = fieldCls('auto')
  // 금액 칸은 colgroup으로 전부 동일 폭 — 칸 안 요소는 폭을 채운다
  // 주문 상품 표 숫자 칸 — 묶음(판매 · 매입)별 셀 모양 (components/ui/cell-grid.tsx)
  const nSale = cellCls('sale', { num: true }), nBuy = cellCls('buy', { num: true })

  return (
    <div>
      <div className="flex items-center gap-3 flex-wrap">
        <h1 className="text-2xl font-bold text-slate-900">
          {isEdit ? '주문 수정' : reissueFromNo ? '주문 취소·재등록' : '신규 주문'}
        </h1>
        {isEdit && orderNo && <span className="text-sm text-slate-500 tabular-nums">{orderNo}</span>}
        <span className="text-xs text-slate-700 ml-auto">
          <span className="inline-block w-3 h-3 rounded-sm bg-blue-50 border border-slate-400 align-middle mr-1" />마스터 선택
          <span className="inline-block w-3 h-3 rounded-sm bg-slate-100 border border-slate-300 align-middle ml-3 mr-1" />자동
          <span className="inline-block w-3 h-3 rounded-sm bg-white border border-slate-400 align-middle ml-3 mr-1" />직접 입력
        </span>
      </div>

      {reissueFromNo && (
        <div className="mt-3 px-4 py-2.5 bg-amber-50 border border-amber-200 text-amber-800 text-sm rounded-lg">
          주문 <b className="tabular-nums">{reissueFromNo}</b> 취소·재등록 중 —
          저장하면 원본 주문이 취소 처리되고 새 주문번호로 등록됩니다.
          수금·발주 상태는 새 주문으로 승계됩니다.
          {/* 2026-12-31 — 재등록하려고 결제 기록을 '결제 취소'한 사례(D261229-032): 취소 줄이 확정될 수 없어 취소 대기로 남는다 */}
          <span className="block mt-1.5 px-2.5 py-1.5 rounded border border-amber-300 bg-white text-xs text-slate-900">
            <b>결제 기록 · 수금 매칭 · 계산서 연결은 손대지 않아도 됩니다</b> — 저장하면 새 주문으로 그대로 옮겨집니다.
            재등록 전에 결제 기록을 &lsquo;결제 취소&rsquo;하지 마세요(결제 취소는 고객 결제를 실제로 되돌렸을 때만 씁니다).
            금액이 달라져 결제가 모자라거나 남으면 저장한 뒤 새 주문의 결제 내역에서 처리합니다.
          </span>
          <span className="block text-xs mt-0.5 text-amber-700">
            주문일은 원본 값으로 채워져 있습니다 — 집계(월 매출) 기준을 유지하려면 그대로 두고,
            주문일 자체를 잘못 입력했던 경우에만 수정하세요.
          </span>
        </div>
      )}
      {consultInfo && (
        <div className="mt-3 px-4 py-2.5 bg-blue-50 border border-blue-200 text-blue-800 text-sm rounded-lg">
          상담일지에서 전환 중: {consultInfo.label}
          {groupInfo && (
            <span className="block mt-0.5">
              <b>보내는분 그룹 {groupInfo.index + 1}/{groupInfo.count} · {groupInfo.label}</b>
              <span className="text-xs text-blue-700"> — 이 그룹 품목만 들어 있습니다. 보내는분 명의는 그룹 값이라 여기서 바꿀 수 없고(바꾸려면 상담에서), 다른 그룹 품목은 그 그룹의 주문서에 씁니다.
                택배비 · 매입배송비는 이 주문의 박스 수로 다시 계산되니 합계를 확인하세요.</span>
            </span>
          )}
          {consultInfo.needMaster && (
            <span className="block text-xs mt-0.5 text-blue-600">
              상담에 자유 입력된 주문처·담당자가 있습니다 — 마스터에 같은 이름이 있으면 자동
              선택했고, 없으면 &lsquo;매출처 등록 · 변경&rsquo; 창에 미리 채워 열었습니다. 확인하고 등록하면 됩니다.
            </span>
          )}
        </div>
      )}
      {error && <div className="mt-3 px-4 py-2.5 bg-red-50 text-red-700 text-sm rounded-lg">{error}</div>}
      {notice && <div className="mt-3 px-4 py-2.5 bg-emerald-50 text-emerald-700 text-sm rounded-lg">{notice}</div>}

      {/* 주문 정보 — 고객 · 담당 직원만 (2026-12-04 사용자 결정 A안, 시안 docs/mockups/신규주문_주문정보정리_시안.html).
          결제 카드 · 계산서 이메일 · 계산서 발행처 · 선결제 잔액은 주문 상품 아래 '결제 정보'로, 프로젝트는 제목 줄 '주문 구분' 스위치로 연다 */}
      <div className="bg-white border border-slate-300 rounded-xl p-4 mt-4">
        <div className="flex items-center gap-3 mb-3 flex-wrap">
          <div className="text-sm font-bold text-slate-900">
            1. 주문 정보 <span className="text-xs font-normal text-slate-500 ml-1">어디서 주문했는가 — 고객 · 담당 직원</span>
          </div>
          {!isParttime && !(isEdit && !canEdit) && (
            <button type="button" onClick={() => openRegister(vendorId && !indPick ? 'contact' : 'branch')}
              title="마스터에 없는 지점 · 담당자를 등록하거나, 고른 지점에 담당자를 추가 · 교체합니다"
              className={btnCls('secondary', 'sm')}>매출처 등록 · 변경</button>
          )}
          <div className="ml-auto inline-flex items-center gap-2" title="행사 등 프로젝트로 쓰는 주문이면 '프로젝트 주문'을 고르세요. 발주서 · 결제는 평소대로 하고, 주문 현황 기본 목록에서는 빠집니다(칩 '프로젝트 주문').">
            <span className="text-xs font-bold text-slate-700">주문 구분</span>
            <div className="inline-flex rounded-lg border border-slate-400 overflow-hidden text-sm" role="group" aria-label="주문 구분">
              <button type="button" aria-pressed={!projectMode} onClick={() => { setProjectMode(false); setProjectId('') }}
                className={`px-3 h-8 ${!projectMode ? 'bg-slate-900 text-white font-semibold' : 'bg-white text-slate-700 hover:bg-slate-50'}`}>일반 주문</button>
              <button type="button" aria-pressed={projectMode} onClick={() => setProjectMode(true)}
                className={`px-3 h-8 border-l border-slate-400 ${projectMode ? 'bg-violet-700 text-white font-semibold' : 'bg-white text-slate-700 hover:bg-slate-50'}`}>프로젝트 주문</button>
            </div>
          </div>
        </div>
        <div className="grid grid-cols-2 md:grid-cols-6 gap-x-3 gap-y-2.5">
          <div>
            <label className={label}>주문일 <em className="not-italic text-red-500">*</em></label>
            <input type="date" value={orderDate} onChange={e => setOrderDate(e.target.value)}
              className={fieldCls('free')} />
          </div>
          <div className="col-span-2">
            <label className={label}>업체 (은행·그룹)</label>
            <Combo
              value={groupId}
              display={groups.find(g => g.id === groupId)?.name ?? ''}
              options={groups.map(g => ({ id: g.id, label: g.name, keywords: groupSearchKeywords(g.name) }))}
              onSelect={id => {
                setGroupId(id)
                const branches = vendors.filter(v => v.group_id === id)
                // 소속 지점이 1곳이면 자동 선택, 여러 곳이면 지점 칸에서 선택. 개인 고객 업체는 고객을 고른다.
                const individual = !!groups.find(g => g.id === id)?.is_individual
                setVendorId(!individual && branches.length === 1 ? branches[0].id : null)
                setContactId(null)
              }}
              placeholder="업체 검색 (지점에서 바로 검색도 가능)"
              footer={({ q, close }) => {
                // 단독 매출처 이름을 업체 칸에 치는 경우 — 비활성 매출처도 회색으로 (2026-11-19)
                const hits = matchInactiveVendors(q, inactiveVendors, { activeNames: vendors.map(v => v.name), limit: 6 })
                return hits.length ? (
                  <InactiveVendorHits hits={hits} parttime={isParttime} busy={reactivating}
                    onPick={v => { close(); pickInactiveVendor(v) }} />
                ) : null
              }}
            />
            <div className="text-xs text-slate-500 mt-0.5">업체별 통계의 기준 — 단독 업체도 업체로 고르면 지점이 자동 선택됩니다</div>
          </div>
          <div className="col-span-2 md:col-span-3">
            <label className={label}>지점(부서) — 주문처 {!indMode && <em className="not-italic text-red-500">*</em>}</label>
            <Combo
              value={indPick ? null : vendorId}
              display={(() => {
                const v = vendors.find(x => x.id === vendorId)
                if (!v || indPick) return ''
                return branchText(v.name, groups.find(g => g.id === v.group_id)?.name)
              })()}
              options={(groupId ? vendors.filter(v => v.group_id === groupId) : vendors)
                .filter(v => !indMode || isMoimVendor(v, selGroup?.name))
                .filter(v => !v.individual_contact_id)
                .map(v => {
                  const gName = groups.find(g => g.id === v.group_id)?.name
                  // 하위 조직(120)이면 보조 줄에 상위 조직 경로(같은 이름 팀 구분)
                  return { id: v.id, label: branchText(v.name, gName), sub: [v.group_mismatch ? (MISMATCH_SAVE_BLOCK ? '업체 불일치 — 저장 불가' : '업체 불일치 — 확인 필요') : '', orgSubLabel(v, vendorById, gName)].filter(Boolean).join(' · ') }
                })}
              onSelect={id => {
                setVendorId(id)
                setGroupId(vendors.find(v => v.id === id)?.group_id ?? groupId)
                setContactId(null)
              }}
              placeholder={indMode ? '개인 고객은 지점 없음 — 모임 주문만 선택' : groupId ? '소속 지점 선택' : '거래처 마스터 검색 — 자유 입력 불가'}
              required={!indMode}
              footer={({ q, close }) => !indMode && (
                <>
                  <InactiveVendorHits parttime={isParttime} busy={reactivating}
                    hits={matchInactiveVendors(q, inactiveVendors, {
                      activeNames: vendors.map(v => v.name), groupId, groupName: groups.find(g => g.id === groupId)?.name ?? null,
                    })}
                    onPick={v => { close(); pickInactiveVendor(v) }} />
                  <BankBranchHits q={q} groupName={groups.find(g => g.id === groupId)?.name ?? null} parttime={isParttime}
                    onError={setError} onRegistered={r => { close(); pickRegisteredBranch(r) }} />
                  {/* 아르바이트에게는 숨긴다((b) 정책 — 이 화면의 다른 등록 버튼과 같게, 2026-12-24 누락 보완) */}
                  {!isParttime && (
                    <button type="button" onMouseDown={e => e.preventDefault()}
                      onClick={() => { close(); openRegister('branch', { branchName: q.trim() }) }}
                      className="w-full text-left px-3 py-1.5 text-blue-700 font-medium hover:bg-blue-50">
                      + 매출처 등록 · 변경
                    </button>
                  )}
                </>
              )}
            />
          </div>
          <div className="col-span-2">
            <label className={label}>{indPick ? '고객(주문자)' : '담당자(거래처)'} <em className="not-italic text-red-500">*</em></label>
            <Combo
              value={contactId}
              display={(() => {
                const c = contacts.find(x => x.contact_id === contactId)
                  ?? (indPick ? indCustomers.find(x => x.contact_id === contactId) : undefined)
                return c ? contactLabel(c.name, c.title) : ''
              })()}
              options={indPick
                ? indCustomers.map(c => ({
                    id: c.contact_id,
                    label: contactLabel(c.name, c.title),
                    sub: [employees.find(e => e.id === c.staff_employee_id)?.name ? `다올 ${employees.find(e => e.id === c.staff_employee_id)?.name}` : '', c.phone ?? ''].filter(Boolean).join(' · '),
                  }))
                : contacts.map(c => ({
                    id: c.contact_id,
                    label: contactLabel(c.name, c.title),
                    sub: [c.is_representative ? '대표' : '', c.phone ?? ''].filter(Boolean).join(' · '),
                  }))}
              onSelect={id => {
                if (!indPick) { pickContact(id); return }
                const c = indCustomers.find(x => x.contact_id === id)
                if (c) pickIndividual(c)
                else { setContactId(null) }
              }}
              placeholder={indPick ? '개인 고객 검색 (이름 · 전화번호)' : vendorId ? '담당자 선택' : '이름으로 찾기 — 지점을 몰라도 됩니다'}
              required
              onQuery={setContactQ}
              footer={({ close }) => indPick ? (!isParttime && (
                <button type="button" onMouseDown={e => e.preventDefault()}
                  onClick={() => { close(); openRegister('branch', { contactName: contactQ.trim() }) }}
                  className="w-full text-left px-3 py-1.5 text-blue-700 font-medium hover:bg-blue-50">
                  + 신규 개인 고객 등록
                </button>
              )) : (
                <>
                  {/* 고객 쌍방향 추천: 이름으로 전체 담당자에서 찾기 (2026-11-18) */}
                  {nameKey.length >= 2 && !isPhoneLike(contactQ) && (vendorId && localNameMatch && !globalOpen ? (
                    <button type="button" tabIndex={-1} onMouseDown={e => e.preventDefault()} onClick={() => setGlobalOpen(true)}
                      className="w-full text-left px-3 py-1.5 text-xs text-blue-700 hover:bg-blue-50 border-t border-slate-200">
                      다른 지점에서 &ldquo;{nameKey}&rdquo; 찾기
                    </button>
                  ) : (
                    <CustomerHitList hits={nameSearch.hits} loading={nameSearch.loading} staffName={staffName}
                      excludeVendorId={vendorId}
                      heading={vendorId
                        ? (localNameMatch ? '다른 지점에서 찾은 담당자' : `이 지점에 "${nameKey}" 없음 — 다른 지점에서 찾은 결과`)
                        : `"${nameKey}" 담당자 — 고르면 업체 · 지점 · 핸드폰 · 다올담당이 함께 채워집니다`}
                      emptyText={isParttime ? '목록에 없는 담당자입니다 — 담당 직원에게 등록을 요청해주세요' : "목록에 없는 담당자입니다 — 지점을 고른 뒤 '+ 담당자 추가 · 교체'로 등록하세요"}
                      onPick={(h, a) => { applyCustomer(h, a); close() }} />
                  ))}
                  {vendorId && !isParttime && (
                    <button type="button" onMouseDown={e => e.preventDefault()}
                      onClick={() => { close(); openRegister('contact', { contactName: isPhoneLike(contactQ) ? '' : contactQ.trim(), contactPhone: isPhoneLike(contactQ) ? contactQ.trim() : phone }) }}
                      className="w-full text-left px-3 py-1.5 text-blue-700 font-medium hover:bg-blue-50">
                      + 담당자 추가 · 교체
                    </button>
                  )}
                </>
              )}
            />
          </div>

          <div>
            {/* 주문진행 / 다올담당 (2026-12-02 사용자 결정 — 주문내역 '진행 / 요청 / 담당'과 같은 이름. 옛 '다올직원' / '상담자') */}
            <label className={label}>주문진행</label>
            <div className={auto}>{meName || '(로그인 계정)'}</div>
          </div>
          <div>
            <label className={label}>다올담당 <em className="not-italic text-red-500">*</em></label>
            <Combo
              value={counselorId}
              display={employees.find(e => e.id === counselorId)?.name ?? ''}
              options={employees.map(e => ({
                id: e.id, label: e.name,
                sub: [e.team, e.position].filter(Boolean).join(' · '),
              }))}
              onSelect={id => { autoCounselor.current = false; setCounselorId(id) }}
              placeholder="직원 마스터 검색"
              required
            />
            {(() => {
              // 고객 다올 담당 안내 (112): 비어 있으면 고른 상담자가 이 고객의 다올 담당으로 자동 저장
              const c = contacts.find(x => x.contact_id === contactId)
              if (!c) return null
              const staff = c.staff_employee_id ? employees.find(e => e.id === c.staff_employee_id)?.name ?? '등록됨' : null
              if (!staff) return <div className="text-xs text-amber-700 mt-0.5">이 고객의 다올 담당 미기입 — 고른 직원이 이 고객의 다올 담당으로 저장됩니다</div>
              if (counselorId && counselorId !== c.staff_employee_id) return <div className="text-xs text-amber-700 mt-0.5">고객 다올 담당은 {staff} — 이번 주문만 다르게 기록</div>
              return <div className="text-xs text-slate-500 mt-0.5">고객 다올 담당</div>
            })()}
          </div>
          {/* 연락처 → 마스터 반영 (116): 마스터가 비어 있으면 저장 때 채워지고, 다르면 안내만 (덮어쓰지 않음) */}
          {(() => {
            const c = contacts.find(x => x.contact_id === contactId)
            const hint = (mine: string, master: string | null | undefined) => {
              if (!c || !mine.trim()) return null
              if (!master?.trim()) return <div className="text-xs text-slate-500 mt-0.5">저장하면 담당자 마스터에도 기록됩니다</div>
              if (normTel(master) !== normTel(mine)) return <div className="text-xs text-amber-700 mt-0.5">마스터 번호와 다름 ({master}) — 이 주문에만 기록</div>
              return null
            }
            return (
              <>
                <div>
                  <label className={label}>연락처</label>
                  <input value={contactTel} onChange={e => setContactTel(e.target.value)} className={free} placeholder="02-" />
                  {hint(contactTel, c?.tel)}
                </div>
                <div>
                  <label className={label}>핸드폰</label>
                  <PhoneSearchInput value={phone} onChange={setPhone} className={free} placeholder="담당자 선택 시 자동 · 번호로 찾기"
                    hits={phoneSearch.hits} loading={phoneSearch.loading} staffName={staffName}
                    suppress={!!contactId || indPick} onPick={applyCustomer} />
                  {hint(phone, c?.phone)}
                </div>
                {/* 고객 쌍방향 추천 안내 (2026-11-18) */}
                {(exactPhone && !contactId || fill) && (
                  <div className="col-span-2 md:col-span-6 -mt-1">
                    {exactPhone && !contactId && (() => {
                      const a = exactPhone.assignments.find(x => x.current) ?? exactPhone.assignments[0]
                      return a ? (
                        <FillBanner kind="blue" actions={<>
                          <button type="button" className={bannerBtnPri} onClick={() => applyCustomer(exactPhone, a)}>이 고객으로 채우기</button>
                          <button type="button" className={bannerBtn} onClick={() => setPhoneDismissed(normTel(phone))}>아니에요</button>
                        </>}>
                          이 번호는 <b>{contactLabel(exactPhone.name, a.title)} · {asgPlace(a)}</b>입니다.
                        </FillBanner>
                      ) : null
                    })()}
                    {fill && (fill.movedFrom ? (
                      <FillBanner kind="amber" actions={<>
                        <button type="button" className={bannerBtn} onClick={keepTypedBranch}>{fill.movedFrom}(으)로 되돌리기</button>
                        <button type="button" className={bannerBtn} onClick={() => setFill(null)}>닫기</button>
                      </>}>
                        고른 지점({fill.movedFrom})과 현재 소속이 달라 <b>{fill.text}</b>(으)로 바꿨습니다. 되돌리면 그 지점에서 담당자를 다시 고르세요.
                      </FillBanner>
                    ) : (
                      <FillBanner kind="green" actions={<>
                        <button type="button" className={bannerBtn} onClick={undoFill}>되돌리기</button>
                        <button type="button" className={bannerBtn} onClick={() => setFill(null)}>닫기</button>
                      </>}>
                        고객으로 채웠습니다 — {fill.text}
                      </FillBanner>
                    ))}
                  </div>
                )}
              </>
            )
          })()}
          <div className="col-span-2 md:col-span-6">
            <label className={label}>메모</label>
            <input value={memo} onChange={e => setMemo(e.target.value)} className={free} />
          </div>
        </div>
        {projectMode && (
          <div className="mt-3 pt-3 border-t border-slate-200 grid grid-cols-2 md:grid-cols-6 gap-x-3 gap-y-2">
            <div className="col-span-2">
              <label className={label}>프로젝트 <em className="not-italic text-red-500">*</em></label>
              <select value={projectId} onChange={e => setProjectId(e.target.value)} className={fieldCls('pick')}>
                <option value="">프로젝트를 고르세요</option>
                {projectOpts.map(p => <option key={p.id} value={p.id}>{p.name}{p.round > 1 ? ` ${p.round}회차` : ''}</option>)}
              </select>
            </div>
            <div className="col-span-2 md:col-span-4 self-end text-xs px-3 py-2 rounded-lg bg-violet-50 border border-violet-200 text-violet-800">
              {projectOpts.find(x => x.id === projectId)?.kind === 'client'
                ? <>프로젝트 주문(성격 ‘매출’) — 고객 매출이라 주문 현황 기본 목록에 그대로 남고, &lsquo;프로젝트 주문&rsquo; 칩과 프로젝트 내역에도 모입니다. 발주서 · 결제 처리는 평소와 같습니다.</>
                : <>프로젝트 주문 — 성격이 ‘행사’ · ‘홍보’인 프로젝트면 저장 후 주문 현황 기본 목록에서 빠지고 &lsquo;프로젝트 주문&rsquo; 칩과 프로젝트 내역에서 보입니다(성격 ‘매출’ 프로젝트는 기본 목록에 남음). 발주서 · 결제 처리는 평소와 같습니다.</>}
            </div>
          </div>
        )}
        <VendorMismatchNote vendor={selVendor} ownGroup={selGroup?.name ?? groups.find(g => g.id === selVendor?.group_id)?.name} />
        {/* 아르바이트는 매출처 · 담당자를 등록할 수 없다(미들웨어 차단) — 상담 전환 등에서 자동으로 열리던 등록 창 대신 안내 (2026-12-24 교육 트랙 점검 7번) */}
        {regDlg && isParttime && (
          <div className="mt-3 px-4 py-2.5 bg-amber-50 border border-amber-200 text-amber-800 text-sm rounded-lg flex items-center gap-3">
            <span>목록에 없는 지점 · 담당자입니다{[regDlg.groupName, regDlg.branchName, regDlg.contactName].filter(Boolean).length ? ` (${[regDlg.groupName, regDlg.branchName, regDlg.contactName].filter(Boolean).join(' ')})` : ''}. 아르바이트 계정은 등록할 수 없으니 담당 직원에게 등록을 요청해주세요.</span>
            <button type="button" onClick={() => setRegDlg(null)} className={btnCls('secondary', 'sm', 'ml-auto')}>닫기</button>
          </div>
        )}
        {regDlg && !isParttime && (
          <VendorRegisterDialog source="주문서" groups={groups} vendors={vendors} employees={employees} canEditCustomers={canEditCustomers}
            initial={regDlg} onClose={() => setRegDlg(null)} onDone={onRegistered} />
        )}
      </div>

      {/* 주문 상품 — 기존 컬럼 순서 그대로 */}
      <div className="bg-white border border-slate-300 rounded-xl p-4 mt-3 overflow-x-auto">
        <div className="text-sm font-bold text-slate-900 mb-3">
          2. 주문 상품 <span className="text-xs font-normal text-slate-500 ml-1">무엇을 주문하는가 — 품번·품명 검색 시 매입처·가격 자동</span>
        </div>
        {/* 요약 알약 — 표 위 (UI 통일 기준). 마진 = 합계 − 매입합계(선매입 입고 제외) − 재고 원가 */}
        <div className="flex gap-2 flex-wrap items-center mb-2">
          <SummaryPill group="sale" label="총금액">{won(totals.total)}원</SummaryPill>
          <span title="매입처에 줄 돈 — 재고 출고 줄은 0(재고 원가는 따로)"><SummaryPill group="buy" label="매입합계(줄 돈)">{won(totals.cost)}원</SummaryPill></span>
          {totals.stockCost > 0 && (
            <span className="inline-flex items-baseline gap-1.5 px-3.5 py-1 rounded-full text-sm font-bold tabular-nums text-white bg-teal-700" title="재고 출고 행의 예상 재고 원가 — 저장할 때 확정">
              <span className="font-normal opacity-90">재고 원가</span>{won(totals.stockCost)}원
            </span>
          )}
          <span title="합계 − 매입합계(줄 돈) − 재고 원가"><SummaryPill group="result" warn={totals.margin < 0 ? 'red' : null} label="예상 마진">{won(totals.margin)}원</SummaryPill></span>

        </div>
        {/* '크게'(글자 크기 설정)에서만 칸 너비 · 표 최소 너비를 바꾼다 (2026-11-30 사용자 결정 — 시안 docs/mockups/주문서_품명칸_택배비둘째줄_시안.html).
            rem 칸은 글자 크기를 따라 커지는데 최소 너비 1600px는 고정이라 '크게'에서 품명 칸(남는 폭)이 0이 되던 문제.
            '크게': 짧은 칸 7개를 줄이고 표 최소 너비를 102.75rem(다른 칸 합 + 칸 간격 + 품명 최소 12rem)으로 — 화면이 넓으면 남는 폭은 품명이 가져간다.
            '보통' · '작게'는 그대로. 열을 더하거나 너비를 바꿀 때는 두 벌(기본 · [html[data-font=lg]_&]) 과 102.75rem 을 함께 고칠 것 (2026-12-07 부자재 칸 3.5rem 추가 — 1600px → 1656px, 99.25 → 102.75rem) */}
        <table className={`${cellTableCls} text-xs w-full min-w-[1656px] [html[data-font=lg]_&]:min-w-[102.75rem] table-fixed`}>
          {/* 그룹별 동일 폭: 금액 칸 6개는 같은 폭으로 세로 정렬을 맞춘다. 품명이 남는 폭 전부 차지 */}
          <colgroup>
            <col className="w-14" />{/* 부자재 (2026-12-07) */}
            <col className="w-[8.5rem] [html[data-font=lg]_&]:w-[7rem]" />{/* 검색 */}
            <col />{/* 품명 — 남는 폭 전부 */}
            <col className="w-16" />{/* 배송종류 */}
            <col className="w-[6.5rem]" />{/* 재고 (1400) */}
            <col className="w-[5rem] [html[data-font=lg]_&]:w-[4.25rem]" />{/* 주문시기 */}
            <col className="w-28" />{/* 매입처 */}
            <col className="w-[5.75rem] [html[data-font=lg]_&]:w-[5rem]" />{/* 판매가 */}
            <col className="w-14" />{/* 갯수 */}
            <col className="w-[5.75rem]" />{/* 배송비 */}
            <col className="w-[5.75rem] [html[data-font=lg]_&]:w-[5rem]" />{/* 판매할인 */}
            <col className="w-[5.75rem]" />{/* 합계 */}
            <col className="w-[5.75rem] [html[data-font=lg]_&]:w-[5.25rem]" />{/* 매입가 */}
            <col className="w-[5.75rem] [html[data-font=lg]_&]:w-[5rem]" />{/* 매입할인 */}
            <col className="w-[5.75rem] [html[data-font=lg]_&]:w-[5rem]" />{/* 매입배송비 */}
            <col className="w-[5.75rem]" />{/* 매입합계 */}
            <col className="w-24" />{/* 메모 */}
            <col className="w-8" />
          </colgroup>
          <thead>
            {/* 묶음 띠 + 묶음 색 머리줄 (UI 통일 기준 — 엑셀형 입력 표, 2026-11-25). 열 순서는 그대로 — 매입처 칸만 앞쪽에 떨어져 있다. 열을 더하면 colSpan 도 함께 고칠 것 */}
            <tr><CellBand group="item" colSpan={6} /><CellBand group="buy" /><CellBand group="sale" colSpan={5} /><CellBand group="buy" colSpan={4} /><CellBand group="item">메모</CellBand><th className={cellBlankTh} /></tr>
            <tr>
              <CellHead group="item" title="체크하면 바로 위 본 상품의 부자재(└ 줄)로 붙습니다 — 발주서 품목 표에는 들어가고 배송명단에서만 빠집니다">부자재</CellHead>
              <CellHead group="item">품번 · 품명 검색</CellHead>
              <CellHead group="item">품명</CellHead>
              <CellHead group="item">배송종류</CellHead>
              <CellHead group="item" title="없음(기본) / 선매입 입고: 판매가 0, 재고에 쌓임, 발주서 포함 / 재고 출고: 매입가 0, 발주 제외, 재고 원가 자동">재고</CellHead>
              <CellHead group="item" title="상시 · 26설 · 26추석 등 — 목록에서 고르거나 직접 입력">주문시기</CellHead>
              <CellHead group="buy">매입처</CellHead>
              <CellHead group="sale">판매가</CellHead>
              <CellHead group="sale">갯수</CellHead>
              <CellHead group="sale" title="고객에게 받는 택배비 (지점 품목만). 매입배송비가 있으면 박스당 단가, 0이면 받는 금액(합계)을 입력">택배비(판매)</CellHead>
              <CellHead group="sale">판매할인</CellHead>
              <CellHead group="sale">합계금액</CellHead>
              <CellHead group="buy">매입가</CellHead>
              <CellHead group="buy" title="정액(행당 금액) 또는 개당 할인 — 매입합계 · 발주서 금액에 반영">매입할인</CellHead>
              <CellHead group="buy">매입배송비</CellHead>
              <CellHead group="buy" title="매입가 × 갯수 + 매입배송비 − 매입할인">매입합계</CellHead>
              <CellHead group="item">메모</CellHead>
              <th className={cellBlankTh} />
            </tr>
          </thead>
          <tbody>
            {items.map((it, i) => {
              // 옵션 추가 후보: 같은 매입처의 부가상품 + 비용 품목(703) — 본 상품 행에만 노출.
              // 상담일지와 같은 기준 (2026-12-23 점검 — 주문서엔 비용 품목 칩이 빠져 있었음)
              const addonCands = !it.parent_uid && it.purchase_vendor_name
                ? products.filter(p => (p.is_addon || p.is_shipping) && p.purchase_vendor_name === it.purchase_vendor_name)
                : []
              return (
              <Fragment key={it.uid}>
              <tr className="align-top">
                <td className="p-0 text-center align-middle">
                  {(() => {
                    const hasChild = items.some(x => x.parent_uid === it.uid)
                    const noParent = it.parent_uid == null && !parentAbove(items, i)
                    const why = hasChild ? '아래에 부자재가 딸린 본 상품 줄은 체크할 수 없습니다' : noParent ? '위에 붙일 본 상품 줄이 없습니다' : '체크하면 바로 위 본 상품의 부자재로 붙습니다'
                    return (
                      <input type="checkbox" checked={it.parent_uid != null} disabled={it.parent_uid == null && (hasChild || noParent)}
                        onChange={e => setAddon(i, e.target.checked)} title={why} aria-label="부자재" />
                    )
                  })()}
                </td>
                <td className="p-0">
                  <div className="flex items-center gap-1">
                    {it.parent_uid != null && <span className="text-slate-500 text-xs shrink-0" title="부자재 (옵션)">└</span>}
                    <div className="flex-1">
                      <Combo
                        value={it.product_id}
                        display={it.item_code || (it.product_id ? it.item_name : '')}
                        options={products.map(p => ({
                          id: p.id,
                          label: [p.item_code, p.item_name].filter(Boolean).join(' · '),
                          sub: [p.category, p.purchase_vendor_name].filter(Boolean).join(' · '),
                          soldout: !!p.is_soldout,
                          note: p.status_note ?? undefined,
                          stock: stockOnHand[p.id],   // 선매입 재고 표시 · '선매입' 검색 (2026-12-28)
                        }))}
                        onSelect={id => pickProduct(i, id)}
                        placeholder="품번·품명 검색"
                        inputClassName={cellCls('item')}
                      />
                    </div>
                  </div>
                </td>
                <td className="p-0">
                  {/* key에 product_id 포함 — 품번 선택으로 품명이 바뀌면 리마운트되어 높이 재계산 */}
                  <textarea key={`${it.uid}:${it.product_id ?? ''}`} value={it.item_name} rows={1} ref={autoGrow}
                    onChange={e => { setItem(i, { item_name: e.target.value, product_id: null }); autoGrow(e.target) }}
                    placeholder="마스터에 없으면 직접 입력"
                    className={cellCls('item', { auto: true, extra: 'resize-none overflow-hidden leading-snug' })} />
                  {isUnregisteredRow(it) && !(isEdit && !canEdit) && (
                    <UnregisteredTag canRegister={canRegisterProduct} onRegister={() => setRegisterUid(it.uid)} name={it.item_name} />
                  )}
                  {!(isEdit && !canEdit) && it.purchase_vendor_name && salePoVendors.has(it.purchase_vendor_name) && !(it.sale_price > 0) && it.stock_role !== 'in'
                    && (it.is_shipping || products.find(x => x.id === it.product_id)?.is_shipping) && <SalePoFeeHint />}
                  {it.parent_uid != null && (
                    <div className="px-1.5 pb-1 text-xs text-slate-600">
                      → <b>{items.find(x => x.uid === it.parent_uid)?.item_name || '위 본 상품'}</b>의 부자재 · 배송명단 제외
                    </div>
                  )}
                </td>
                <td className="p-0">
                  <select value={it.order_kind} onChange={e => setKind(i, e.target.value)}
                    title="지점: 지점판매가 (택배비(판매)는 기본 0원 — 받을 때 직접 입력, 매입배송비는 카톤 기준 자동) / 개별: 개별판매가(배송비 포함) / 샘플: 판매가·배송비 0, 매입가만 발생"
                    className={cellCls('item', { tight: true })}>
                    <option>지점</option><option>개별</option><option>샘플</option>
                  </select>
                </td>
                <td className="p-0">
                  {/* 재고 칸 (1400) — 없음 / 재고 출고 (2026-12-07: 선매입 입고는 재고 관리 › 선매입 발주로 옮김) */}
                  <select value={it.stock_role ?? ''} disabled={!it.product_id}
                    onChange={e => setStockRole(i, (e.target.value || null) as 'in' | 'out' | null)}
                    title={it.product_id ? '없음(매입처에서 새로 매입) / 재고 출고(사무실 선매입 재고에서 꺼냄)' : '품번(품목 관리)을 고르면 쓸 수 있습니다'}
                    className={it.stock_role
                      ? `block w-full h-8 px-1 rounded-md border-[1.5px] focus:outline-none focus:ring-2 focus:ring-slate-900 ${
                        it.stock_role === 'in' ? 'border-violet-500 bg-violet-50 text-violet-800' : 'border-teal-600 bg-teal-50 text-teal-800'}`
                      : cellCls('item', { tight: true })}>
                    <option value="">없음</option>
                    {it.stock_role === 'in' && <option value="in">{STOCK_ROLE_LABEL.in}</option>}
                    <option value="out">{STOCK_ROLE_LABEL.out}</option>
                  </select>
                  {it.stock_role === 'in' && <div className="text-xs text-violet-600 mt-0.5">예전 방식 — 재고 관리 › 선매입 발주로 넣어 주세요</div>}
                  {it.stock_role === 'out' && <div className="text-xs text-teal-700 mt-0.5">발주 제외 · 사무실 발송</div>}
                  {!it.stock_role && !it.stock_dismissed && (stockAvail[it.product_id ?? '']?.qty ?? 0) > 0 && (
                    <div className="text-xs text-teal-700 mt-0.5 tabular-nums">재고 {won(stockAvail[it.product_id!].qty)}개</div>
                  )}
                  {!it.stock_role && it.stock_dismissed && (stockAvail[it.product_id ?? '']?.qty ?? 0) > 0 && (
                    <div className="text-xs text-amber-700 mt-0.5" title="재고가 있는데 새로 매입 — 매입가가 두 번 잡히지 않았는지 확인">재고 있음 · 새로 매입</div>
                  )}
                </td>
                <td className="p-0">
                  <SeasonInput value={it.order_season} options={seasonOptions(orderDate, [...usedSeasons, ...items.map(x => x.order_season)])}
                    normalize={normalizeSeason} onChange={v => setItem(i, { order_season: v })} className={cellCls('item')} />
                </td>
                <td className="p-0">
                  <PurchaseVendorCell value={it.purchase_vendor_name} onChange={v => setItem(i, { purchase_vendor_name: v })}
                    vendors={purchaseVendors} exempt={vendorExempt(it)} placeholder="품번 선택 시 자동"
                    inputCls={bad => cellCls('buy', { warn: bad ? 'red' : null })} />
                </td>
                <td className="p-0">
                  <NumInput value={it.sale_price ? won(it.sale_price) : ''} onChange={e => setItem(i, { sale_price: toInt(e.target.value) })}
                    disabled={it.stock_role === 'in'} title={it.stock_role === 'in' ? '선매입 입고 — 판매가 0 고정' : undefined}
                    className={nSale} placeholder="0" />
                </td>
                <td className="p-0">
                  <NumInput value={it.quantity || ''} onChange={e => setQuantity(i, toInt(e.target.value))}
                    className={nSale} placeholder="1" />
                </td>
                <td className="p-0">
                  {it.is_shipping && !it.shipping_fee
                    ? <div className="text-xs text-slate-400 text-right">—</div>
                    : <CustomerShipInput it={it} className={nSale} disabled={it.stock_role === 'in'} onChange={patch => setItem(i, patch)} />}
                </td>
                <td className="p-0">
                  {/* 할인 — 정액 / 개당(× 수량 자동) 구분 (704, 상담일지와 동일) */}
                  <select value={it.discount_mode} disabled={it.stock_role === 'in'}
                    onChange={e => {
                      const mode = e.target.value as '정액' | '단가'
                      setItem(i, mode === '단가'
                        ? { discount_mode: mode, discount_amount: (it.discount_unit || 0) * it.quantity }
                        : { discount_mode: mode, discount_unit: 0 })
                    }}
                    className={cellCls('sale', { tight: true, short: true, extra: 'mb-1' })}>
                    <option value="정액">정액</option>
                    <option value="단가">개당</option>
                  </select>
                  <NumInput
                    value={it.discount_mode === '단가'
                      ? (it.discount_unit ? won(it.discount_unit) : '')
                      : (it.discount_amount ? won(it.discount_amount) : '')}
                    onChange={e => {
                      const v = toInt(e.target.value)
                      setItem(i, it.discount_mode === '단가'
                        ? { discount_unit: v, discount_amount: v * it.quantity }
                        : { discount_amount: v })
                    }}
                    disabled={it.stock_role === 'in'}
                    title={it.discount_mode === '단가' ? `개당 할인 — 할인액 ${won(it.discount_amount)}원 자동 계산` : '행당 할인 금액'}
                    className={cellCls('sale', { num: true, warn: it.discount_amount > 0 ? 'red' : null, extra: it.discount_amount > 0 ? 'font-semibold' : '' })}
                    placeholder="0" />
                </td>
                <td className="p-0">
                  <div className={calcCls('sale', { tall: true })}>
                    {won(lineTotal(it))}
                    {it.discount_amount > 0 && (
                      <div className="text-xs font-normal">
                        판매할인 -{won(it.discount_amount)}{it.discount_mode === '단가' ? ` (${won(it.discount_unit)}/개)` : ''}
                      </div>
                    )}
                  </div>
                </td>
                <td className="p-0">
                  {/* 재고 출고 줄: 매입가 칸에 재고 단가를 보여주기만(잠금 · 청록색) — 저장은 매입가 0(매입처에 줄 돈 없음), 2026-12-07 사용자 결정 */}
                  {it.stock_role === 'out' ? (() => {
                    const pv = stockPreview.get(it.uid)
                    const unit = pv && it.quantity > 0 && pv.short === 0 ? Math.round(pv.cost / it.quantity) : null
                    const detail = pv?.parts.map(p => `${mmdd(p.date)} 입고분 ${won(p.qty)}개 × ${won(Math.round(p.unit_cost))}`).join(' + ')
                    return (
                      <div className="h-8 px-2 flex items-center justify-end bg-teal-50 text-teal-800 font-semibold tabular-nums border border-teal-200"
                        title={`재고 단가${pv && pv.parts.length > 1 ? '(두 입고분 평균)' : ''} — ${detail || '재고 없음'} · 매입처에 줄 돈이 아님`}>
                        {unit != null ? won(unit) : '-'}
                      </div>
                    )
                  })() : (
                  <NumInput decimals={2} value={it.purchase_price ? fmtPurchasePrice(it.purchase_price) : ''} onChange={e => setItem(i, { purchase_price: toPurchasePrice(e.target.value) })}
                    className={nBuy} placeholder="0" />
                  )}
                  {/* 품목별 매입가 합계 = 매입가 × 수량 (704 확정) */}
                  {it.purchase_price > 0 && it.quantity > 0 && (
                    <div className="text-xs text-slate-500 mt-0.5 tabular-nums">합계 {won(purchaseAmount(it.purchase_price, it.quantity))}</div>
                  )}
                </td>
                <td className="p-0">
                  {/* 매입할인 (708) — 정액(행당) / 개당. 매입합계 · 발주서 금액에 반영 */}
                  <DiscountInput mode={it.purchase_discount_mode} unit={it.purchase_discount_unit} amount={it.purchase_discount}
                    quantity={it.quantity} className={nBuy} cell="buy" disabled={it.stock_role === 'out'}
                    onChange={d => setItem(i, { purchase_discount_mode: d.mode, purchase_discount_unit: d.unit, purchase_discount: d.amount })} />
                </td>
                <td className="p-0">
                  <NumInput value={it.purchase_shipping ? won(it.purchase_shipping) : ''}
                    onChange={e => { const v = toInt(e.target.value); setItem(i, { purchase_shipping: v, ...reshipPatch({ ...it, purchase_shipping: v }) }) }}
                    title={it.stock_role === 'out' ? '재고 출고 — 매입배송비 0 고정' : (purchaseShippingHint(it) ?? '카톤 정보가 없는 품목 — 직접 입력')}
                    disabled={it.stock_role === 'out'}
                    className={nBuy} placeholder="0" />
                </td>
                <td className="p-0">
                  {/* 재고 출고 줄: 매입합계 칸에 재고 원가(먼저 들어온 입고분부터, 저장할 때 확정) — 매입처에 줄 돈은 0 */}
                  {it.stock_role === 'out' ? (() => {
                    const pv = stockPreview.get(it.uid)
                    const detail = pv?.parts.map(p => `${mmdd(p.date)} 입고분 ${won(p.qty)}개 × ${won(Math.round(p.unit_cost))} = ${won(p.amount)}`).join(' + ')
                    return pv && pv.short > 0
                      ? <div className="h-8 px-2 flex items-center justify-end bg-red-50 text-red-700 text-xs font-semibold border border-red-200">재고 {won(pv.short)}개 부족</div>
                      : <div className="h-8 px-2 flex items-center justify-end gap-1 bg-teal-50 text-teal-800 font-semibold tabular-nums border border-teal-200"
                          title={`재고 원가 — 먼저 들어온 입고분부터: ${detail || '재고 없음'} · 저장할 때 확정 · 매입처에 줄 돈이 아님`}>
                          {won(pv?.cost ?? 0)}<span className="text-xs font-normal">재고</span>
                        </div>
                  })() : <div className={calcCls('buy')}>{won(lineCost(it))}</div>}
                </td>
                <td className="p-0">
                  <input value={it.memo} onChange={e => setItem(i, { memo: e.target.value })} title={it.memo}
                    className={cellCls('item')} />
                </td>
                <td className="p-0 text-center align-middle">
                  {items.length > 1 && (
                    <button type="button" onClick={() => removeRow(it.uid)}
                      className="text-red-400 hover:text-red-600 text-sm"
                      title={it.parent_uid ? '부자재 행 삭제' : '행 삭제 (딸린 부자재 행은 남아 본 상품 행이 됩니다)'}>✕</button>
                  )}
                </td>
              </tr>
              {!it.stock_role && !it.stock_dismissed && it.product_id && (stockAvail[it.product_id]?.qty ?? 0) > 0 && (() => {
                const av = stockAvail[it.product_id!]
                return (
                  <tr>
                    <td colSpan={18} className="pb-2 pt-0 px-0">
                      <div className="flex items-center gap-2 flex-wrap ml-4 px-3 py-1.5 bg-amber-50 border border-amber-200 rounded-lg text-xs text-amber-900">
                        <span>
                          이 품목은 선매입 재고가 <b className="tabular-nums">{won(av.qty)}개</b> 있습니다
                          ({av.lots.slice(0, 3).map(l => mmdd(l.date)).join(' · ')}{av.lots.length > 3 ? ' 외' : ''} 입고). 재고에서 내보내나요?
                        </span>
                        <button type="button" onClick={() => setStockRole(i, 'out')}
                          className={btnCls('primary', 'sm')}>재고 출고로 바꾸기</button>
                        <button type="button" onClick={() => setItem(i, { stock_dismissed: true })}
                          className="px-2.5 py-0.5 border border-amber-300 bg-white rounded-md text-xs">새로 매입 (재고 안 씀)</button>
                      </div>
                    </td>
                  </tr>
                )
              })()}
              {addonCands.length > 0 && (
                <tr>
                  <td colSpan={18} className="pb-2 pt-0 px-0">
                    <div className="flex items-center gap-1.5 flex-wrap pl-4">
                      <span className="text-xs text-slate-500">옵션 추가 ({it.purchase_vendor_name})</span>
                      {addonCands.map(p => (
                        <button key={p.id} type="button" onClick={() => addAddon(i, p)}
                          className={p.is_shipping
                            ? 'px-2 py-0.5 border border-amber-300 bg-amber-50 text-amber-800 rounded-full text-xs hover:bg-amber-100'
                            : 'px-2 py-0.5 border border-violet-200 bg-violet-50/60 text-violet-700 rounded-full text-xs hover:bg-violet-100'}>
                          + {p.item_name}
                          {p.is_shipping
                            ? (p.purchase_price > 0 ? ` (매입 ${won(p.purchase_price)})` : '')
                            : (p.sale_price > 0 ? ` (${won(p.sale_price)})` : '')}
                        </button>
                      ))}
                    </div>
                  </td>
                </tr>
              )}
              </Fragment>
              )
            })}
          </tbody>
        </table>
        <button type="button"
          onClick={() => setItems(prev => [...prev, { ...emptyItem(nextUid()), order_season: [...prev].reverse().find(x => x.order_season)?.order_season ?? '' }])}
          className="mt-2 px-3.5 py-1.5 border border-dashed border-slate-400 rounded-lg text-xs text-slate-600 hover:border-slate-400">
          + 상품 행 추가
        </button>
      </div>

      {/* 발송 · 배송 — 주문 상품 아래 (2026-12-10 카드 순서 통일: 1 주문처 → 2 품목 → 3 발송 · 배송 → 4 결제, 상담일지와 같음) */}
      <div className="bg-white border border-slate-300 rounded-xl p-4 mt-3">
        <div className="text-sm font-bold text-slate-900 mb-3">
          3. 발송 · 배송 <span className="text-xs font-normal text-slate-500 ml-1">어떻게 보내고 어디로 받는가 — 발주서 · 배송명단으로 흘러감</span>
        </div>
        <div className="grid grid-cols-2 md:grid-cols-6 gap-x-3 gap-y-2.5">
          <div className="col-span-2 md:col-span-2">
            <label className={label} title="발주서 · 배송명단의 발송인 — 비우면 품목 주문시기가 상시면 다올커머스 · 031-922-4582, 명절이면 발송인 · 연락처 빈칸. 배송명단 줄에 발송인을 적으면 그 줄은 그 값">보내는분 명의</label>
            <input value={senderName} onChange={e => setSenderName(e.target.value)} disabled={!!groupInfo} className={groupInfo ? auto : free} placeholder="비우면 상시 = 다올커머스 · 명절 = 빈칸"
              title={groupInfo ? `보내는분 그룹 주문서 — ${senderLabel(groupInfo.sender)} (그룹 값, 상담에서만 바꿀 수 있습니다)` : undefined} />
          </div>
        </div>
      {/* 배송지 (513, 2026-11-04) — 지점·샘플 품목용. 신규·상담 전환만 자동 채움, 수정·재등록은 원본 값 */}
      {(() => {
        const c = contacts.find(x => x.contact_id === contactId)
        return (
          <ShipCard
            value={ship} onChange={setShip} vendorId={vendorId} contactId={contactId}
            contactName={c ? contactLabel(c.name, c.title) : null}
            contactPhone={c?.phone ?? (phone || null)}
            autoFill={!orderId && !reissueId && !shipFromConsult}
            applies={needsShip(items.filter(it => it.item_name.trim() && !it.is_shipping && !it.parent_uid).map(it => it.order_kind))}
            disabled={isEdit && !canEdit}
          />
        )
      })()}

      {/* 품목별 배송명단 (712, 2026-12-08) — 상담 전환 · 재등록 주문은 원래 명단을 미리 보여 주고 저장하면 이 주문으로 연결. 저장 전에 고친 명단은 주문 저장 때 함께 저장 */}
      <RosterCard roster={roster} subject={[orderNo, orderDate].filter(Boolean).join(' · ') || undefined} />
      </div>

      {/* 결제 정보 — 발송 · 배송 아래, 상담일지와 같은 자리 (2026-12-04 사용자 결정 A안 · 2026-12-10 카드 순서 통일) */}
      <div className="bg-white border border-slate-300 rounded-xl p-4 mt-3">
        <div className="text-sm font-bold text-slate-900 mb-3">
          4. 결제 정보 <span className="text-xs font-normal text-slate-500 ml-1">어떻게 결제하는가 — 카드는 매출처 · 고객에 저장된 것을 고름 · 계산서 발행용 포함</span>
        </div>
        <div className="grid grid-cols-2 md:grid-cols-6 gap-x-3 gap-y-2.5">
          <div className="col-span-2">
            <label className={label}>결제 카드 <span className="font-normal text-slate-500">저장된 카드에서 선택 · 비워 둬도 됨</span></label>
            <CardPicker vendorId={vendorId} contactId={contactId} value={cardId} onChange={setCardId} from="order" onDefaults={setCardDefaults} />
          </div>
          <div className="col-span-2">
            <label className={label}>계산서 이메일</label>
            <input value={invoiceEmail} onChange={e => setInvoiceEmail(e.target.value)} className={free} placeholder="세금계산서 수신" />
            {emailAuto && invoiceEmail === emailAuto.value && <div className="text-xs text-slate-500 mt-1">{emailAuto.from} — 자동 입력(이번 주문만 고쳐 쓸 수 있음)</div>}
          </div>
          <div className="col-span-2">
            <label className={label}>계산서 발행처 <span className="font-normal text-slate-500">(청구처 · 자동)</span></label>
            <div className={auto} title="매출처 허브에 등록된 청구처 — 바꾸려면 매출처 상세에서">
              {billingTo ? `${billingTo.name}${billingTo.biz_number ? ` (${billingTo.biz_number})` : ''}` : (vendorId ? '주문처와 같음' : '-')}
            </div>
          </div>
        </div>
        {/* 고객 개인 선결제(1320) — 주문 상품에 '선결제' 줄이 있을 때만. 주문 1건에 한 번 고른다(기본 = 지점) */}
        {ownerReady && items.some(it => it.item_name.trim() === '선결제') && (() => {
          const c = contacts.find(x => x.contact_id === contactId)
          const cName = c ? contactLabel(c.name, c.title) : null
          const vName = vendors.find(v => v.id === vendorId)?.name ?? '지점'
          const opt = (key: 'vendor' | 'contact', name: string, chip: string, desc: string, off = false) => (
            <label className={`flex items-center gap-2 rounded-lg border px-2.5 py-2 text-sm ${prepayOwner === key ? 'border-slate-900 bg-slate-50' : 'border-slate-300 bg-white'} ${off ? 'opacity-50' : 'cursor-pointer'}`}>
              <input type="radio" name="prepay-owner" disabled={off || (isEdit && !canEdit)} checked={prepayOwner === key} onChange={() => setPrepayOwner(key)} />
              <b className="text-slate-900">{name}</b>
              <span className={`text-xs px-1.5 py-0.5 rounded ${key === 'contact' ? 'bg-fuchsia-100 text-fuchsia-800' : 'bg-slate-200 text-slate-700'}`}>{chip}</span>
              <span className="ml-auto text-xs text-slate-600 text-right">{desc}</span>
            </label>
          )
          return (
            <div className="mt-3 rounded-lg border border-slate-400 bg-white p-3">
              <div className="text-xs font-semibold text-slate-800 mb-1.5">이 선결제는 누구 것인가요? <span className="text-red-600">*</span></div>
              <div className="space-y-1.5">
                {opt('vendor', vName, '지점 선결제', '지점 잔액으로 쌓입니다 — 이 지점의 어느 고객 주문에서나 사용')}
                {cName
                  ? opt('contact', cName, '고객 개인 선결제', '이 고객의 잔액으로 쌓입니다 — 이 고객의 주문에서만 사용 · 지점을 옮겨도 따라감')
                  : opt('contact', '고객 개인 선결제', '고객 개인', "위 '고객' 칸에서 고객을 먼저 고르세요", true)}
              </div>
              <div className="mt-1.5 text-xs text-slate-500">결제 · 청구 금액 · 미수 · 계산서는 어느 쪽을 골라도 같습니다. 잔액이 쌓이는 곳만 달라집니다. 저장한 뒤에는 그 잔액을 아직 쓰지 않았을 때만 바꿀 수 있습니다.</div>
            </div>
          )
        })()}
        {(prepayBalance > 0 || personalBalance > 0) && (
          <div className="mt-3 text-xs px-3 py-2 rounded-lg bg-fuchsia-50 border border-fuchsia-200 text-fuchsia-800">
            선결제 잔액 — {prepayBalance > 0 && <>이 주문처 <b className="tabular-nums">{prepayBalance.toLocaleString('ko-KR')}원</b></>}
            {prepayBalance > 0 && personalBalance > 0 && ' · '}
            {personalBalance > 0 && <>이 고객 개인 <b className="tabular-nums">{personalBalance.toLocaleString('ko-KR')}원</b></>}
            {' '}— 저장 후 주문 상세 › 결제 내역에서 &lsquo;선결제 사용&rsquo;으로 결제에 쓸 수 있습니다.
          </div>
        )}
        {/* 결제 진행 요청 (713, 2026-12-10) — 주문을 저장하는 순간 이 주문을 가리키는 업무 요청(결제 진행)이 나간다 */}
        {!isEdit && !reissueId && (
          <div className="mt-3 pt-3 border-t border-slate-200">
            <PayRequestBox value={payReq} onChange={setPayReq} staff={employees} hasCard={!!cardId} total={totals.total}
              title="결제 진행 요청 보내기"
              hint="결제를 다른 직원에게 맡길 때 — 주문을 저장하면 이 주문으로 요청이 나갑니다"
              offHint={consultId ? '상담에서 정하지 않았습니다 — 여기서 정하거나, 저장 뒤 주문 상세에서 보낼 수 있습니다' : '저장 뒤 주문 상세의 결제 기록 줄에서도 보낼 수 있습니다'}
              badge={payFromConsult
                ? <span className={`inline-block px-1.5 py-0.5 rounded text-xs font-bold ${payReq && samePayPreset(payFromConsult, payReq) ? 'bg-slate-200 text-slate-700' : 'bg-amber-100 text-amber-800'}`}>
                    {payReq && samePayPreset(payFromConsult, payReq) ? `상담에서 정한 값${payFromConsult.set_by_name ? ` · ${payFromConsult.set_by_name}` : ''}` : '주문서에서 변경'}
                  </span>
                : undefined} />
            {payReq && (
              <div className="mt-2 text-xs text-slate-600">
                카드 · 계산서 이메일은 위 결제 정보 칸의 값을 씁니다. 요청자 = 상담에서 정한 값 그대로면 상담에서 정한 사람, 여기서 고치거나 새로 정하면 이 주문서를 저장하는 사람.
                마감은 오늘 18시(지났으면 다음 날 18시)로 잡히고, 업무 요청 화면에서 바꿀 수 있습니다.
              </div>
            )}
          </div>
        )}
      </div>

      <div className="mt-3">
        <div className="flex items-center justify-between flex-wrap gap-3">
          <span />
          <div className="flex gap-2">
            {!isEdit && !reissueFromNo && (
              <button type="button" disabled={saving} onClick={() => submit(true)}
                className={btnCls('secondary', 'md')}>
                저장 후 계속 입력
              </button>
            )}
            <button type="button" disabled={saving} onClick={() => submit(false)}
              className={btnCls('primary', 'md')}>
              {saving ? '저장 중...' : isEdit ? '수정 저장' : reissueFromNo ? '취소·재등록 저장' : '주문 저장'}
            </button>
          </div>
        </div>
      {registerRow && (
        <ProductRegisterDialog
          seed={{ item_name: registerRow.item_name, purchase_vendor_name: registerRow.purchase_vendor_name,
            order_kind: registerRow.order_kind, sale_price: registerRow.sale_price, purchase_price: registerRow.purchase_price }}
          products={products}
          onClose={() => setRegisterUid(null)}
          onDone={(prod, created) => {
            if (created) setProducts(prev => [...prev, prod])
            setItems(prev => prev.map(x => x.uid === registerRow.uid ? { ...x, ...linkPatch(prod) } : x))
            setRegisterUid(null)
          }} />
      )}
      </div>
    </div>
  )
}
