'use client'

import { Fragment, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useRouter } from 'next/navigation'
import {
  Combo, ComboFree, CustomerShipInput, DiscountInput, NumInput, fmtPurchasePrice, purchaseAmount, toPurchasePrice, SeasonInput, autoGrow, branchLabel, branchText as branchShown, NO_BRANCH, draftExtrasFromRow, draftFromProduct, emptyItem, newLineKey,
  lineCost, lineTotal, priceRule, purchaseShippingHint, quantityPatch, reshipPatch, savedBeforeShipColumn, splitByGroupPrefix, toInt, withShipUnit, won,
} from '../form-shared'
import { defaultSeason, normalizeSeason, seasonOptions } from '@/lib/order-season'
import type { ContactOpt, IndividualCustomerOpt, ItemDraft, Product, Vendor, VendorGroup } from '../form-shared'
import { cellTableCls, cellBlankTh, cellCls, calcCls, CellBand, CellHead, SummaryPill } from '@/components/ui/cell-grid'
import { btnCls, fieldBox, fieldCls, labelCls } from '@/components/ui/kit'
import { StaffPickList, RequestHistory, RequestDialog, useWorkload, type HistoryItem } from './request-flow'
import { isMoimVendor, orgSubLabel } from '../form-shared'
import ProductRegisterDialog, { UnregisteredTag, isUnregisteredRow, linkPatch } from '../product-register-dialog'
import IndividualRegister from '../individual-register'
import { BranchStdHint, ExistingVendorNote, GroupStdHint, NamePreview, useVendorNameCheck, VendorMismatchNote } from '@/components/vendors/vendor-name-hints'
import { groupKey, groupSearchKeywords, standardizeGroupName } from '@/lib/vendor-group-names'
import { contactLabel } from '@/lib/contact-label'
import ShipCard, { EMPTY_SHIP } from '../ship-card'
import CardPicker, { type CardDefaults } from '@/components/customer-cards/card-picker'
import { needsShip, type ShipInput } from '@/lib/ship-address'
import RosterCard, { RosterLineChip, useRoster, type RosterLine } from '../roster-card'
import { InactiveVendorHits, matchInactiveVendors, reactivateVendor, type InactiveVendor } from '../inactive-vendor-hits'
import { BankBranchHits, type RegisteredBranch } from '../bank-branch-hits'
import ReasonPicker from '@/components/ui/ReasonPicker'
import { CONSULT_CLOSE_REASONS, CONSULT_DELETE_REASONS, composeReason } from '@/lib/cancel-reasons'
import { normTel } from '@/lib/contact-phone-sync'
import { alertDialog, confirmDialog } from '@/components/ui/confirm-dialog'
import PayRequestBox from '@/components/orders/pay-request-box'
import {
  cleanPayGroups, emptyPayGroup, normSender, payPresetLine, payPresetProblem, senderGroups, senderLabel,
  type PayGroupEntry, type SenderLine,
} from '@/lib/consult-groups'
import {
  CustomerHitList, FillBanner, PhoneSearchInput, SimilarHint, asgPlace, bannerBtn, bannerBtnPri, isPhoneLike, useCustomerSearch,
  type CustomerAsg, type CustomerHit,
} from '../customer-search'

const fmtWhen = (iso: string) =>
  new Date(iso).toLocaleString('ko-KR', { timeZone: 'Asia/Seoul', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false })

// 상담일지 폼 (신규·수정 공용) — 실물 '주문상담' 시트 컬럼 구성.
// 필수는 상담일·구분뿐. 업체·지점·담당자는 마스터 검색 + 자유 입력 겸용
// (상담 단계는 신규 고객 가능 — 주문 전환 시점에 마스터 등록 안내).
// 품목·가격 규칙은 주문 입력과 동일 (form-shared 공용).

const TYPES = ['주문', '문의', '요청', '결제', '기타'] as const

// copyId·copyLines: 목록 체크박스 "선택 복사" — 원본 상담의 선택 품목(line_no)으로
// 새 상담을 프리필한다 (고객이 이전 주문 품목을 다시 찾는 경우). 결제정보는 복사 안 함.
export default function ConsultForm({ consultId, copyId, copyLines }: {
  consultId?: string; copyId?: string; copyLines?: number[]
}) {
  const router = useRouter()
  const isEdit = !!consultId

  // 마스터
  const [vendors, setVendors] = useState<Vendor[]>([])
  const vendorById = useMemo(() => new Map(vendors.map(v => [v.id, v])), [vendors])   // 하위 조직 경로용(120)
  const [groups, setGroups] = useState<VendorGroup[]>([])
  const [inactiveVendors, setInactiveVendors] = useState<InactiveVendor[]>([])   // 지점 검색 때만 회색으로 (2026-11-19)
  const [reactivating, setReactivating] = useState(false)
  const [products, setProducts] = useState<Product[]>([])
  const [contacts, setContacts] = useState<ContactOpt[]>([])
  const [usedSeasons, setUsedSeasons] = useState<string[]>([])   // 주문시기(708) 드롭다운 — 이미 쓴 값

  // 상담 본문 (실물 컬럼 순서)
  const [consultDate, setConsultDate] = useState(() => new Date().toLocaleDateString('sv-SE'))
  const [consultType, setConsultType] = useState<string>('문의')
  const [groupId, setGroupId] = useState<string | null>(null)
  const [bankText, setBankText] = useState('')
  const [vendorId, setVendorId] = useState<string | null>(null)
  const [branchText, setBranchText] = useState('')
  const [contactId, setContactId] = useState<string | null>(null)
  const [managerText, setManagerText] = useState('')
  const [phone, setPhone] = useState('')
  const [tel, setTel] = useState('')
  // 상담 단위 상태·기타사항은 품목별로 이동(509, 실무자 요청) — 기존 기록은 읽기 전용 표시·보존
  const [productStatus, setProductStatus] = useState('')
  const [optionNote, setOptionNote] = useState('')
  const payment = ''   // 결제정보 자유 입력은 없앴다(2026-12-04 — 카드는 매출처 · 고객에 저장하고 골라 쓴다). 빈 값 = 이전에 적어 둔 것은 그대로 둔다
  const [paymentMasked, setPaymentMasked] = useState<string | null>(null)
  const [paymentLocked, setPaymentLocked] = useState(false)   // 저장돼 있으나 열람 권한 없음 ((b) 정책)
  const [isParttime, setIsParttime] = useState(false)         // 아르바이트 — 인라인 등록 버튼 숨김
  const [paymentRevealed, setPaymentRevealed] = useState<string | null>(null)
  const [senderName, setSenderName] = useState('')
  const [ship, setShip] = useState<ShipInput>(EMPTY_SHIP)   // 배송지 (706) — 주문서와 같은 구조
  const [deliveryRequest, setDeliveryRequest] = useState('')
  const [greetingCard, setGreetingCard] = useState('')
  const [addressChecked, setAddressChecked] = useState('')
  const [rosterMethod, setRosterMethod] = useState('')
  const [memo, setMemo] = useState('')
  // 결제·발송 정보 확장 (509 — 계산서 발행용)
  const [invoiceEmail, setInvoiceEmail] = useState('')
  // 결제 카드(122) — 매출처 · 고객에 저장된 카드를 연결만 한다(번호를 옮겨 적지 않음). 선택 사항
  const [cardId, setCardId] = useState<string | null>(null)
  // 계산서 이메일 · 사업자등록번호 자동 입력: 마지막으로 자동으로 넣은 값을 기억해, 사람이 고친 값은 덮어쓰지 않는다
  const [emailAuto, setEmailAuto] = useState<{ value: string; from: string } | null>(null)
  const autoRef = useRef<{ email: string | null; biz: string | null }>({ email: null, biz: null })
  const [fax, setFax] = useState('')
  const [bizNumber, setBizNumber] = useState('')
  const [ceoName, setCeoName] = useState('')

  const uidRef = useRef(2)
  const nextUid = () => uidRef.current++
  const [items, setItems] = useState<ItemDraft[]>(() => [emptyItem(1)])

  const [status, setStatus] = useState('진행중')
  const [orders, setOrders] = useState<{ id: string; order_no: string; order_date: string }[]>([])
  const [loading, setLoading] = useState(true)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)

  // 신규 매출처 인라인 등록 (자유 입력분 → 마스터)
  const [regOpen, setRegOpen] = useState(false)
  const [regBusy, setRegBusy] = useState(false)
  const [regGroupName, setRegGroupName] = useState('')
  const [regBranch, setRegBranch] = useState('')
  // 업체명 자동 표준화 (2026-11-19) — 신규 매출처 등록 칸의 표준 업체명 · 지점명 정리 · 이미 있는 매출처
  const regCheck = useVendorNameCheck('/api/orders-portal/masters?name_check=1', regGroupName, regBranch,
    { groupId, groupName: groups.find(g => g.id === groupId)?.name ?? null, enabled: regOpen && !vendorId })
  const [regContactName, setRegContactName] = useState('')
  const [regContactTitle, setRegContactTitle] = useState('')
  const [regContactPhone, setRegContactPhone] = useState('')
  const [regStaff, setRegStaff] = useState('')   // 새 고객의 다올 담당 (112 — 필수)

  // 주문 진행 요청 (705, 2026-11-05): 요청받은 직원은 열람 · 전환만 — canEdit=false면 읽기 전용
  const [canEdit, setCanEdit] = useState(true)
  const [isAssignee, setIsAssignee] = useState(false)
  const [orderRequest, setOrderRequest] = useState<{ assignee_id: string; assignee_name: string | null; requested_by_name: string | null; requested_at: string | null; memo: string | null } | null>(null)
  const [employees, setEmployees] = useState<{ id: string; name: string; team: string | null; position: string | null; employment_type?: string | null }[]>([])
  const [reqAssignee, setReqAssignee] = useState('')
  const [reqMemo, setReqMemo] = useState('')
  // 완료 회신 (515): 요청 진행 상태 (전환 전 처리 불가 회신은 2026-12-08 폐지 — 이전에 되돌아온 요청은 그대로 보인다)
  const [requestStatus, setRequestStatus] = useState<{ state: string; label: string; memo: string | null; by: string | null; at: string | null; requested_by_name: string | null } | null>(null)
  // 요청 흐름 (711, 2026-11-26): 전달 · 재요청 · 요청 취소 + 진행 이력, 상태 · 주문일
  const [canTransfer, setCanTransfer] = useState(false)
  const [canRerequest, setCanRerequest] = useState(false)
  const [requestedByName, setRequestedByName] = useState<string | null>(null)
  const [history, setHistory] = useState<HistoryItem[]>([])
  const [statusInfo, setStatusInfo] = useState<{ label: string; date: string | null; kind: string; order_date: string | null; order_count: number; order_nos: string[] } | null>(null)
  const [reqDialog, setReqDialog] = useState<'transfer' | 'rerequest' | 'cancel' | null>(null)
  const [reqBusy, setReqBusy] = useState(false)

  // 종결 · 삭제 기록 (709, 2026-11-10 사용자 결정 — 사유 필수, 종결 상담 수정 잠금, 숨김 삭제)
  const [closeInfo, setCloseInfo] = useState<{ reason: string | null; by: string | null; at: string | null } | null>(null)
  const [deleteInfo, setDeleteInfo] = useState<{ reason: string | null; by: string | null; at: string | null } | null>(null)
  const [endMode, setEndMode] = useState<'close' | 'delete' | null>(null)
  const [endPick, setEndPick] = useState<string | null>(null)
  const [endText, setEndText] = useState('')
  const [endBusy, setEndBusy] = useState(false)

  // 보내는분 그룹 (713, 2026-12-10) — 품목마다 보내는분 · 그룹별 결제 정보 · 결제 진행 요청 대기. 규칙은 lib/consult-groups.ts
  const [perItemSender, setPerItemSender] = useState(false)
  const [payGroups, setPayGroups] = useState<PayGroupEntry[]>([])
  const [groupState, setGroupState] = useState<{
    multi: boolean; done: number; partial: boolean
    groups: { sender: string; label: string; summary: string; total: number; converted: boolean; orders: { id: string; order_no: string | null }[]; entry: PayGroupEntry }[]
  } | null>(null)
  const [payNames, setPayNames] = useState<Record<string, string>>({})
  const converted = status === '주문전환'
  const partial = groupState?.partial === true   // 일부 그룹만 주문서로 감 — 수정 잠금(남은 그룹은 주문서에서)
  const reqExists = !!orderRequest || requestStatus?.state === 'returned'
  const workload = useWorkload(!!reqDialog || (!reqExists && status === '진행중'))
  // 전달 (진행자) · 재요청 · 요청 취소 (요청자) — 711, 2026-11-26
  const submitReq = async (to: string | null, reason: string) => {
    if (!reqDialog) return
    setReqBusy(true); setError(null)
    try {
      const body = reqDialog === 'transfer'
        ? { action: 'transfer', to, reason }
        : { action: 'request', order_request: reqDialog === 'cancel'
            ? { assignee_id: null, memo: null, reason: reason || null }
            : { assignee_id: to, memo: orderRequest?.memo ?? null, reason } }
      const res = await fetch(`/api/orders-portal/consultations/${consultId}`, {
        method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
      })
      const json = await res.json().catch(() => ({}))
      if (!res.ok) throw new Error(json.error ?? '처리 실패')
      if (reqDialog === 'transfer' && isAssignee) { router.push('/orders/requests'); return }
      window.location.reload()
    } catch (e) {
      setError(e instanceof Error ? e.message : '처리 실패')
      setReqBusy(false); setReqDialog(null)
    }
  }
  const closed = status === '종결'
  const deleted = !!deleteInfo
  // 전환 후 수정 잠금(이력 보존) · 종결 · 삭제된 상담 잠금 · 요청받은 직원 읽기 전용
  const locked = converted || partial || (isEdit && (closed || deleted || !canEdit))

  // 품목별 배송명단 (712) — 본 상품 줄(부자재 · 배송비 행 제외)에 붙는다
  const rosterLines = useMemo<RosterLine[]>(() => items
    .filter(it => it.item_name.trim() && !it.is_shipping && !it.parent_uid)
    .map(it => ({
      line_key: it.line_key, item_name: it.item_name.trim(), option: it.option_note.trim() || null, order_season: it.order_season || null,
      order_kind: it.order_kind, quantity: it.quantity, product_id: it.product_id, item_code: it.item_code || null,
    })), [items])
  const roster = useRoster({ consultationId: isEdit ? consultId : null, lines: rosterLines, docSender: senderName.trim() || null, disabled: locked })

  // 계산서 이메일 · 사업자등록번호 자동 입력(122): 카드 칸이 지점 · 고객의 기본값을 함께 받아 온다.
  // 비어 있거나 직전에 자동으로 넣은 값일 때만 채운다 — 사람이 적은 값은 건드리지 않는다. 열람 전용이면 채우지 않는다.
  const [cardDefaults, setCardDefaults] = useState<CardDefaults | null>(null)
  const liveRef = useRef({ invoiceEmail, bizNumber, locked }); liveRef.current = { invoiceEmail, bizNumber, locked }
  useEffect(() => {
    if (!cardDefaults || liveRef.current.locked) return
    const e = cardDefaults.invoice_email
    const curE = liveRef.current.invoiceEmail.trim()
    if (!curE || curE === autoRef.current.email) {
      const next = e?.value ?? ''
      if (next !== curE) setInvoiceEmail(next)
      autoRef.current.email = next || null
      setEmailAuto(e ? { value: e.value, from: `${e.source === 'vendor' ? '매출처' : e.source === 'billing' ? '청구처' : '고객'} ${e.source_name}${e.source === 'contact' ? '의 이메일' : '의 계산서 이메일'}` } : null)
    }
    const curB = liveRef.current.bizNumber.trim()
    if (!curB || curB === autoRef.current.biz) {
      const next = cardDefaults.biz_number?.value ?? ''
      if (next !== curB) setBizNumber(next)
      autoRef.current.biz = next || null
    }
  }, [cardDefaults])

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
        setEmployees(m.employees ?? [])
        setUsedSeasons(m.seasons ?? [])
        setIsParttime(m.me?.is_parttime === true)
        setGroups(m.groups ?? [])
        const p = await pRes.json()
        if (pRes.ok) setProducts((p.products ?? []).filter((x: Product) => x.is_active))
        setCanRegisterProduct(p.can_edit === true)   // 품목 등록 권한(영업 · 주문 수정) — '품목 등록' 버튼 노출용

        if (consultId) {
          const cRes = await fetch(`/api/orders-portal/consultations/${consultId}`)
          const c = await cRes.json()
          if (!cRes.ok) throw new Error(c.error ?? '상담일지 조회 실패')
          const v = c.consult
          setConsultDate(v.consult_date)
          setConsultType(v.consult_type)
          setGroupId(v.vendor_group_id)
          setVendorId(v.vendor_id)
          setContactId(v.contact_id)
          setBankText(v.bank_name ?? '')
          setBranchText(v.branch_name ?? '')
          setManagerText(v.manager_name ?? '')
          setPhone(v.phone ?? '')
          setTel(v.tel ?? '')
          setProductStatus(v.product_status ?? '')
          setOptionNote(v.option_note ?? '')
          setPaymentMasked(c.payment_masked ?? null)
          setPaymentLocked(c.payment_locked === true)
          setSenderName(v.sender_name ?? '')
          setDeliveryRequest(v.delivery_request ?? '')
          setGreetingCard(v.greeting_card ?? '')
          setAddressChecked(v.address_checked ?? '')
          setRosterMethod(v.roster_method ?? '')
          setMemo(v.memo ?? '')
          setCardId(v.card_id ?? null)
          setPayGroups(cleanPayGroups(v.pay_groups))
          setGroupState(c.group_state ?? null)
          setPayNames(c.pay_names ?? {})
          setPerItemSender(((c.items ?? []) as { sender_name?: string | null }[]).some(x => !!x.sender_name))
          setInvoiceEmail(v.invoice_email ?? '')
          setFax(v.fax ?? '')
          setBizNumber(v.biz_number ?? '')
          setCeoName(v.ceo_name ?? '')
          setShip({
            ship_name: v.ship_name ?? null, ship_phone: v.ship_phone ?? null, ship_zip: v.ship_zip ?? null,
            ship_addr1: v.ship_addr1 ?? null, ship_addr2: v.ship_addr2 ?? null,
          })
          setStatus(v.status)
          setCloseInfo(v.status === '종결' ? { reason: v.close_reason ?? null, by: c.closed_by_name ?? null, at: v.closed_at ?? null } : null)
          setDeleteInfo(v.deleted_at ? { reason: v.delete_reason ?? null, by: c.deleted_by_name ?? null, at: v.deleted_at } : null)
          setOrders(c.orders ?? [])
          setCanEdit(c.can_edit !== false)
          setIsAssignee(c.is_assignee === true)
          setOrderRequest(c.order_request ?? null)
          setRequestStatus(c.request_status ?? null)
          setCanTransfer(c.can_transfer === true)
          setCanRerequest(c.can_rerequest === true)
          setRequestedByName(c.requested_by_name ?? null)
          setHistory(c.request_history ?? [])
          setStatusInfo(c.status_info ?? null)
          setReqAssignee(c.order_request?.assignee_id ?? '')
          setReqMemo(c.order_request?.memo ?? '')
          const prodList: Product[] = pRes.ok ? (p.products ?? []) : []
          const cItems = (c.items ?? []) as Record<string, unknown>[]
          if (cItems.length) {
            // line_no → uid 매핑으로 옵션 연결 복원 (품목은 line_no 순으로 로드됨)
            const lineToUid = new Map<number, number>(cItems.map((it, idx) => [it.line_no as number, idx + 1]))
            const loaded = cItems.map((it, idx) => {
              const prod = prodList.find(x => x.id === it.product_id)
              return {
                ...emptyItem(idx + 1),
                line_key: (it.line_key as string) || newLineKey(),
                sender_name: (it.sender_name as string) ?? '',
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
                discount_mode: (it.discount_mode as '정액' | '단가') ?? '정액',
                discount_unit: (it.discount_unit as number) ?? 0,
                purchase_price: (it.purchase_price as number) ?? 0,
                purchase_shipping: (it.purchase_shipping as number) ?? 0,
                ...draftExtrasFromRow(it),   // 매입할인 · 주문시기 (708)
                memo: (it.memo as string) ?? '',
                status: (it.status as string) ?? '',
                option_note: (it.option_note as string) ?? '',
                is_shipping: it.is_shipping === true,
                branch_sale_price: prod?.sale_price ?? 0,
                individual_sale_price: prod?.individual_sale_price ?? 0,
                branch_purchase_price: prod?.purchase_price ?? 0,
                carton_unit: prod?.carton_unit ?? 0,
                carton_shipping_fee: prod?.carton_shipping_fee ?? 0,
                loose_shipping_fee: prod?.loose_shipping_fee ?? 0,
              }
            })
            // 702 이전 저장분: 품목 배송비 열 값은 배송비(카톤외) 행으로 풀어낸다 (합계 불변).
            // '택배비(판매)' 칸 배포 뒤 저장된 상담일지는 변환하지 않고 그 칸에 보여준다 (2026-11-12, 마지막 저장 시각 기준)
            const legacy = savedBeforeShipColumn(v.updated_at)
            const converted: ItemDraft[] = []
            let nextId = cItems.length + 1
            for (const raw of loaded) {
              const it = withShipUnit(raw)
              if (!legacy || it.is_shipping || it.shipping_fee <= 0) { converted.push(it); continue }
              const fee = it.shipping_fee
              converted.push({ ...it, shipping_fee: 0, ship_unit: null })
              converted.push({
                ...emptyItem(nextId++),
                parent_uid: it.uid,
                is_shipping: true,
                item_name: '배송비(카톤외)',
                order_kind: it.order_kind,
                quantity: 1,
                sale_price: fee,
              })
            }
            uidRef.current = nextId
            setItems(converted)
          }
        } else if (copyId) {
          // 선택 복사 — 원본 상담의 머리 정보 + 선택 품목(딸린 옵션·배송비 포함)으로 새 상담 프리필
          const cRes = await fetch(`/api/orders-portal/consultations/${copyId}`)
          const c = await cRes.json()
          if (!cRes.ok) throw new Error(c.error ?? '복사할 상담일지 조회 실패')
          const v = c.consult
          setConsultType(v.consult_type ?? '문의')     // 상담일은 오늘 유지, 상태·결제정보는 복사 안 함
          setGroupId(v.vendor_group_id)
          setVendorId(v.vendor_id)
          setContactId(v.contact_id)
          setBankText(v.bank_name ?? '')
          setBranchText(v.branch_name ?? '')
          setManagerText(v.manager_name ?? '')
          setPhone(v.phone ?? '')
          setTel(v.tel ?? '')
          setSenderName(v.sender_name ?? '')
          setCardId(v.card_id ?? null)                 // 카드는 번호가 아니라 연결이라 복사한다(필요 없으면 비우면 됨)
          setInvoiceEmail(v.invoice_email ?? '')
          setFax(v.fax ?? '')
          setBizNumber(v.biz_number ?? '')
          setCeoName(v.ceo_name ?? '')
          setShip({
            ship_name: v.ship_name ?? null, ship_phone: v.ship_phone ?? null, ship_zip: v.ship_zip ?? null,
            ship_addr1: v.ship_addr1 ?? null, ship_addr2: v.ship_addr2 ?? null,
          })
          const prodList: Product[] = pRes.ok ? (p.products ?? []) : []
          const src = (c.items ?? []) as Record<string, unknown>[]
          const wantAll = !copyLines?.length
          const wanted = new Set(copyLines ?? [])
          const picked = src.filter(it => {
            const line = it.line_no as number
            const parent = it.parent_line_no as number | null
            return wantAll || wanted.has(line) || (parent != null && wanted.has(parent))
          })
          if (picked.length) {
            const lineToUid = new Map<number, number>(picked.map((it, idx) => [it.line_no as number, idx + 1]))
            uidRef.current = picked.length + 1
            setItems(picked.map((it, idx) => {
              const prod = prodList.find(x => x.id === it.product_id)
              return withShipUnit({
                ...emptyItem(idx + 1),
                parent_uid: it.parent_line_no ? (lineToUid.get(it.parent_line_no as number) ?? null) : null,
                product_id: (it.product_id as string) ?? null,
                item_code: (it.item_code as string) ?? '',
                item_name: (it.item_name as string) ?? '',
                order_kind: (it.order_kind as string) ?? '지점',
                purchase_vendor_name: (it.purchase_vendor_name as string) ?? '',
                sale_price: (it.sale_price as number) ?? 0,
                quantity: (it.quantity as number) ?? 1,
                // 판매 배송비: 칸 배포 뒤 저장된 원본만 복사 (그 이전 값은 옛 배송비 열 — 지금처럼 복사 안 함)
                shipping_fee: savedBeforeShipColumn(v.updated_at) ? 0 : ((it.shipping_fee as number) ?? 0),
                discount_amount: (it.discount_amount as number) ?? 0,
                discount_mode: (it.discount_mode as '정액' | '단가') ?? '정액',
                discount_unit: (it.discount_unit as number) ?? 0,
                purchase_price: (it.purchase_price as number) ?? 0,
                purchase_shipping: (it.purchase_shipping as number) ?? 0,
                ...draftExtrasFromRow(it),
                order_season: defaultSeason(),   // 복사한 상담의 주문시기는 상시로 새로 시작 (2026-12-10 — 명절 자동 제안 폐지)
                memo: (it.memo as string) ?? '',
                status: '',                                  // 상태는 복사 시점 기준 아님 — 새로 판정
                option_note: (it.option_note as string) ?? '',
                is_shipping: it.is_shipping === true,
                branch_sale_price: prod?.sale_price ?? 0,
                individual_sale_price: prod?.individual_sale_price ?? 0,
                branch_purchase_price: prod?.purchase_price ?? 0,
                carton_unit: prod?.carton_unit ?? 0,
                carton_shipping_fee: prod?.carton_shipping_fee ?? 0,
                loose_shipping_fee: prod?.loose_shipping_fee ?? 0,
              })
            }))
          }
          setNotice('이전 상담을 복사했습니다 — 내용 확인 후 저장해주세요. (결제정보는 복사되지 않습니다)')
        }
      } catch (e) {
        setError(e instanceof Error ? e.message : '조회 실패')
      }
      setLoading(false)
    })()
    // copyLines는 URL에서 한 번 파싱되어 바뀌지 않는다 — 의존성에서 제외
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [consultId, copyId])

  // 개인 고객(115): 업체가 '개인'이면 지점 없이 고객을 고른다(모임 선택 시는 일반 지점과 같다)
  const [indCustomers, setIndCustomers] = useState<IndividualCustomerOpt[]>([])
  const [addingIndividual, setAddingIndividual] = useState(false)
  const selGroup = groups.find(g => g.id === groupId)
  const indMode = !!selGroup?.is_individual
  const selVendor = vendors.find(v => v.id === vendorId)
  const indPick = indMode && !(selVendor && isMoimVendor(selVendor, selGroup?.name))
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
    setBranchText('')
    setContactId(c.contact_id)
    setManagerText(contactLabel(c.name, c.title))
    if (c.phone) setPhone(c.phone)
    setAddingIndividual(false)
  }

  // 지점(vendors) 선택 시 담당자 목록
  useEffect(() => {
    if (!vendorId) { setContacts([]); return }
    (async () => {
      const res = await fetch(`/api/orders-portal/masters?vendor_id=${vendorId}`)
      const json = await res.json()
      setContacts(res.ok ? (json.contacts ?? []) : [])
    })()
  }, [vendorId])

  // ── 고객 쌍방향 추천 (2026-11-18 사용자 승인 — 시안 docs/mockups/고객_쌍방향추천_시안.html) ──
  //  담당자 이름 · 핸드폰으로 전체 담당자에서 찾아 업체 · 지점 · 담당자 · 번호를 한 번에 채운다. 고를 때만 채우고 되돌리기 제공.
  const staffName = (id: string | null) => (id ? employees.find(e => e.id === id)?.name ?? null : null)
  const [globalOpen, setGlobalOpen] = useState(false)        // 지점을 고른 뒤 "다른 지점에서 찾기"
  useEffect(() => { setGlobalOpen(false) }, [vendorId])
  const nameQ = !locked && !indPick && !contactId ? managerText.trim() : ''
  const nameKey = nameQ.replace(/님$/, '').trim()
  const localNameMatch = !!nameKey && contacts.some(c =>
    contactLabel(c.name, c.title).includes(nameKey) || c.name.includes(nameKey.split(/\s+/)[0]))
  const nameSearch = useCustomerSearch(nameQ,
    nameKey.length >= 2 && !isPhoneLike(nameQ) && (!vendorId || globalOpen || !localNameMatch))
  const phoneSearch = useCustomerSearch(phone, !locked && !indPick && !contactId && isPhoneLike(phone))
  type CustSnap = { groupId: string | null; bankText: string; vendorId: string | null; branchText: string; contactId: string | null; managerText: string; phone: string; tel: string }
  const [fill, setFill] = useState<{ text: string; prev: CustSnap; movedFrom: string | null } | null>(null)
  const [phoneDismissed, setPhoneDismissed] = useState('')
  const applyCustomer = (h: CustomerHit, a: CustomerAsg) => {
    const prev: CustSnap = { groupId, bankText, vendorId, branchText, contactId, managerText, phone, tel }
    const newBranch = a.individual || !a.group_name ? '' : branchLabel(a.vendor_name, a.group_name)
    setGroupId(a.group_id); setBankText(a.group_name ?? a.vendor_name)
    setVendorId(a.vendor_id); setBranchText(newBranch)
    setContactId(h.contact_id); setManagerText(contactLabel(h.name, a.title))
    if (!phone.trim() && h.phone) setPhone(h.phone)
    if (!tel.trim() && h.tel) setTel(h.tel)
    setGlobalOpen(false)
    // 입력해 둔 지점과 현재 소속이 다르면(인사이동) 알리고 되돌릴 수 있게
    const prevPlace = prev.vendorId
      ? [prev.bankText, prev.branchText].filter(Boolean).join(' ')
      : prev.branchText.trim()
    const moved = !!prevPlace && (prev.vendorId ? prev.vendorId !== a.vendor_id : prev.branchText.replace(/\s/g, '') !== newBranch.replace(/\s/g, ''))
    const staff = staffName(a.staff_employee_id)
    setFill({
      text: `${asgPlace(a)} · ${contactLabel(h.name, a.title)}${staff ? ` · 다올 담당 ${staff}(주문 시 상담자)` : ''}`,
      prev, movedFrom: moved ? prevPlace : null,
    })
  }
  const undoFill = () => {
    if (!fill) return
    const p = fill.prev
    setGroupId(p.groupId); setBankText(p.bankText); setVendorId(p.vendorId); setBranchText(p.branchText)
    setContactId(p.contactId); setManagerText(p.managerText); setPhone(p.phone); setTel(p.tel)
    setFill(null)
  }
  // 인사이동: 입력했던 지점으로 되돌리고 담당자는 이름만 남긴다 — 저장 때 지금처럼 자동 판별(이동 의심 기록)
  const keepTypedBranch = () => {
    if (!fill) return
    const p = fill.prev
    setGroupId(p.groupId); setBankText(p.bankText); setVendorId(p.vendorId); setBranchText(p.branchText)
    setContactId(null)
    setFill(null)
  }
  const exactPhoneHits = phoneSearch.hits.filter(h => h.exact)
  const exactPhone = exactPhoneHits.length === 1 && normTel(phone) !== phoneDismissed ? exactPhoneHits[0] : null

  const onGroupChange = ({ id, text }: { id: string | null; text: string }) => {
    setGroupId(id); setBankText(text)
    if (id) {
      const branches = vendors.filter(v => v.group_id === id)
      const individual = !!groups.find(g => g.id === id)?.is_individual
      if (individual) { setVendorId(null); setBranchText(''); setContactId(null) }
      else if (branches.length === 1) { setVendorId(branches[0].id); setBranchText('') }
    }
  }

  // 미등록 상품 → 품목 관리 등록 (2026-11-19, 품목관리 트랙 부품 product-register-dialog)
  const [canRegisterProduct, setCanRegisterProduct] = useState(false)
  const [registerUid, setRegisterUid] = useState<number | null>(null)
  const registerRow = registerUid === null ? null : items.find(x => x.uid === registerUid) ?? null
  const setItem = (i: number, patch: Partial<ItemDraft>) =>
    setItems(prev => prev.map((it, idx) => idx === i ? { ...it, ...patch } : it))

  // 옵션(부가상품) 추가 — 본 상품 행 아래 붙는다 (주문 입력과 동일 동작)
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

  // 행 삭제 — 본 상품 행을 지우면 딸린 옵션 행도 함께 삭제
  // 본 상품 행을 지우면 딸린 부자재(옵션) 행은 남겨서 본 상품 행으로 돌린다 (2026-12-07 사용자 결정 — 이전엔 함께 삭제)
  const removeRow = (uid: number) =>
    setItems(prev => prev.filter(it => it.uid !== uid).map(it => (it.parent_uid === uid ? { ...it, parent_uid: null } : it)))

  // '부자재' 체크 (2026-12-07 — 주문서와 같은 규칙, 상담 → 주문 전환 때 그대로 넘어감)
  // 체크 = 바로 위 본 상품 행의 └ 행으로 붙임(발주서 품목 표엔 들어가고 배송명단에서만 빠짐), 해제 = 본 상품 행으로
  const parentAbove = (list: typeof items, idx: number) => {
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

  // 고객 택배비는 '택배비(판매)' 칸(지점 품목만)에서 입력 — 품목을 고르면 기본 0원 (2026-11-12, 702의 배송비 행 방식 대체)
  const pickProduct = (i: number, pid: string | null) => {
    const p = products.find(x => x.id === pid)
    const cur = items[i]
    if (!p || !cur) return
    setItem(i, { ...draftFromProduct(p, cur), order_season: seasonFor(i) })
  }
  // 주문시기 기본값 (708): 이미 적혀 있으면 유지 → 윗 행 값 → 상시 (2026-12-10 — 명절 자동 제안 폐지)
  const seasonFor = (i: number) =>
    items[i]?.order_season || items.slice(0, i).reverse().find(x => x.order_season)?.order_season || defaultSeason()
  const setKind = (i: number, kind: string) => {
    const it = items[i]
    if (!it) return
    const patch: Partial<ItemDraft> = { order_kind: kind, ...(it.product_id ? priceRule({ ...it, order_kind: kind }, it.quantity) : {}) }
    setItem(i, { ...patch, ...reshipPatch({ ...it, ...patch }) })
  }
  // 수량 변경 → 단가 할인·매입배송비(카톤단위/카톤외 자동 구분) 재계산 (704)
  const setQuantity = (i: number, qty: number) => {
    const it = items[i]
    setItem(i, it ? quantityPatch(it, qty) : { quantity: qty })
  }

  // 배송비는 703부터 품목 마스터의 배송비 품목(is_shipping)을 옵션 칩으로 추가한다 —
  // 702의 이름 고정 의사 행은 과거 저장분 표시용으로만 남는다.

  const totals = useMemo(() => {
    const filled = items.filter(it => it.item_name.trim())
    const total = filled.reduce((s, it) => s + lineTotal(it), 0)
    const cost = filled.reduce((s, it) => s + lineCost(it), 0)
    const discount = filled.reduce((s, it) => s + (it.discount_amount || 0), 0)
    const purchaseDiscount = filled.reduce((s, it) => s + (it.purchase_discount || 0), 0)
    return { total, cost, margin: total - cost, discount, purchaseDiscount }
  }, [items])

  // 보내는분 그룹 (713) — 본 상품 줄의 보내는분(비면 명의)으로 묶는다. 주문서는 그룹마다 1건
  const groupLines = useMemo<SenderLine[]>(() => {
    const filled = items.filter(it => it.item_name.trim())
    const pos = new Map(filled.map((it, idx) => [it.uid, idx + 1]))
    return filled.map((it, idx) => ({
      line_no: idx + 1, parent_line_no: it.parent_uid ? (pos.get(it.parent_uid) ?? null) : null,
      sender_name: perItemSender ? (it.sender_name ?? null) : null, is_shipping: !!it.is_shipping,
      line_key: it.line_key, item_name: it.item_name, quantity: it.quantity, line_total: lineTotal(it),
    }))
  }, [items, perItemSender])
  const sGroups = useMemo(() => senderGroups(groupLines, senderName), [groupLines, senderName])
  const multiGroup = sGroups.length > 1
  const entryOf = (sender: string) => payGroups.find(e => e.sender === sender) ?? null
  const setEntry = (sender: string, patch: Partial<PayGroupEntry>) => setPayGroups(prev => {
    const cur = prev.find(e => e.sender === sender) ?? emptyPayGroup(sender)
    return [...prev.filter(e => e.sender !== sender), { ...cur, ...patch }]
  })
  // 보내는분 이름을 고쳐 쓰는 동안(그룹 하나가 사라지고 하나가 생김) 적어 둔 결제 설정이 따라가게 한다
  const groupKeys = sGroups.map(g => g.sender).join('\u0001')
  const prevKeys = useRef<string[] | null>(null)
  useEffect(() => {
    const now = groupKeys.split('\u0001')
    const before = prevKeys.current
    prevKeys.current = now
    if (!before) return
    const gone = before.filter(k => !now.includes(k)), born = now.filter(k => !before.includes(k))
    if (gone.length === 1 && born.length === 1) {
      setPayGroups(prev => prev.some(e => e.sender === gone[0])
        ? [...prev.filter(e => e.sender !== gone[0] && e.sender !== born[0]), { ...prev.find(e => e.sender === gone[0])!, sender: born[0] }]
        : prev)
    }
  }, [groupKeys])
  const anyPayRequest = sGroups.some(g => !!entryOf(g.sender)?.pay_request)
  // 그룹이 없어져 쓰이지 않게 된 결제 설정 — 저장 전에 알린다
  const orphanGroups = payGroups.filter(e => (e.own || e.pay_request) && !sGroups.some(g => g.sender === e.sender))
  const togglePerItem = async (on: boolean) => {
    if (!on && items.some(it => normSender(it.sender_name))) {
      if (!(await confirmDialog('품목마다 적어 둔 보내는분을 지우고, 모든 품목이 보내는분 명의를 따르게 할까요?'))) return
      setItems(prev => prev.map(it => ({ ...it, sender_name: '' })))
    }
    setPerItemSender(on)
  }

  // 단가변경 자동 판정 — 입력 판매가가 원가표(구분별 규칙) 자동가와 다르면 표기 (실무자 요청)
  const priceChanged = (it: ItemDraft): boolean => {
    if (!it.product_id) return false
    // 선결제 · VIP는 매번 금액이 다른 품목(원가표 판매가 0) — 단가변경으로 보지 않는다 (2026-12-02 문의 D261201-019)
    if (['선결제', 'VIP'].includes(it.item_name.trim())) return false
    const auto = priceRule(it, it.quantity || 1)
    return auto.sale_price !== undefined && it.sale_price !== auto.sale_price
  }

  // 인라인 등록 대상: 지점 미연결 자유 입력, 또는 지점은 연결됐는데 담당자만 자유 입력
  const needsRegister = indPick
    ? (!contactId && !!managerText.trim())
    : (!vendorId && !!(bankText.trim() || branchText.trim())) ||
      (!!vendorId && !contactId && !!managerText.trim())

  const openRegister = () => {
    setRegGroupName(bankText.trim())
    setRegBranch(vendorId ? '' : branchText.trim())
    setRegContactName(managerText.trim())   // 직함 포함 입력이면 직접 나눠 적도록 안내
    setRegContactTitle('')
    setRegContactPhone(phone.trim())
    setRegOpen(true)
  }

  // 매출처 목록 다시 읽기 (등록 · 다시 사용 뒤)
  const reloadVendorLists = async () => {
    const mRes = await fetch('/api/orders-portal/masters')
    const m = await mRes.json().catch(() => ({}))
    if (!mRes.ok) return null
    setVendors(m.vendors ?? []); setGroups(m.groups ?? []); setInactiveVendors(m.inactive_vendors ?? [])
    return { vendors: (m.vendors ?? []) as Vendor[], groups: (m.groups ?? []) as VendorGroup[] }
  }
  // 비활성 매출처 다시 사용 (2026-11-19) — 지점 검색의 회색 항목을 고르면 활성화 후 지점 선택과 같게 채운다
  const pickInactiveVendor = async (iv: InactiveVendor) => {
    setReactivating(true); setError(null)
    const r = await reactivateVendor(iv.id)
    if ('error' in r) { setError(r.error); setReactivating(false); return }
    const lists = await reloadVendorLists()
    const gs = lists?.groups ?? groups
    const gName = r.group_id ? gs.find(g => g.id === r.group_id)?.name ?? null : null
    const split = !gName ? splitByGroupPrefix(r.name, gs) : null
    setVendorId(r.vendor_id)
    if (r.group_id && gName) { setGroupId(r.group_id); setBankText(gName); setBranchText(branchLabel(r.name, gName)) }
    else if (split) { setGroupId(split.group.id); setBankText(split.group.name); setBranchText(split.branch) }
    else { setBankText(r.name); setBranchText('') }
    setContactId(null)
    setNotice(`비활성이던 매출처 '${r.name}'을(를) 다시 사용합니다 — 매출처관리 목록에도 다시 보입니다.`)
    setReactivating(false)
  }

  // 미등록 은행 점포를 골라 매출처로 등록한 뒤 그 지점을 쓴다 (121, 2026-11-23)
  const pickRegisteredBranch = async (r: RegisteredBranch) => {
    const lists = await reloadVendorLists()
    const gs = lists?.groups ?? groups
    const gName = r.group_id ? gs.find(g => g.id === r.group_id)?.name ?? null : null
    setVendorId(r.vendor_id)
    if (r.group_id && gName) { setGroupId(r.group_id); setBankText(gName); setBranchText(branchLabel(r.name, gName)) }
    else { setBankText(r.name); setBranchText('') }
    setContactId(null)
    setNotice(r.existed ? `이미 있던 매출처 '${r.name}'을(를) 선택했습니다.` : `은행연합회 점포 '${r.name}'을(를) 매출처로 등록했습니다.`)
  }

  const registerVendor = async () => {
    if (!vendorId && !regGroupName.trim()) { await alertDialog('업체명을 입력해주세요.'); return }
    if (regContactName.trim() && !regStaff) { await alertDialog('다올 담당(자사 영업 직원)을 선택해주세요. 은행 · 지점 · 고객마다 담당이 기입되어야 합니다.'); return }
    setRegBusy(true)
    try {
      const res = await fetch('/api/orders-portal/masters', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'create_sales_vendor',
          // 지점이 이미 연결된 경우: 그 지점에 담당자만 등록
          ...(vendorId
            ? { group_id: groupId ?? undefined, group_name: bankText, branch_name: branchText }
            : { group_id: groupId ?? undefined, group_name: regGroupName, branch_name: regBranch }),
          contact_name: regContactName || undefined,
          contact_title: regContactTitle || undefined,
          contact_phone: regContactPhone || undefined,
          staff_employee_id: regStaff || undefined,
        }),
      })
      const json = await res.json()
      if (!res.ok) throw new Error(json.error ?? '등록 실패')
      setGroupId(json.group_id ?? null)
      setVendorId(json.vendor_id)
      setBankText(json.group_name ?? regGroupName)
      setBranchText(branchLabel(json.vendor_name as string, json.group_name as string | null))
      if (json.contact_id) {
        setContactId(json.contact_id)
        setManagerText(contactLabel(regContactName, regContactTitle || null))
      }
      setRegOpen(false)
      // 새로 만들었거나 비활성에서 다시 쓴 매출처가 지점 목록에 보이도록 목록을 다시 읽는다 (2026-11-19)
      if (!json.vendor_reused || json.vendor_reactivated) await reloadVendorLists()
      setNotice([
        json.vendor_reactivated ? '비활성이던 같은 이름의 지점을 다시 사용합니다(새로 만들지 않음)'
          : json.vendor_reused ? '기존 지점에 연결했습니다' : '지점을 매출처 마스터에 등록했습니다',
        json.contact_id ? (json.contact_reused ? '기존 담당자에 연결했습니다' : '담당자를 등록했습니다') : '',
      ].filter(Boolean).join(' · ') + ' — 매출처 목록에 반영됩니다.')
    } catch (e) {
      await alertDialog(e instanceof Error ? e.message : '등록 실패')
    }
    setRegBusy(false)
  }

  const revealPayment = async () => {
    const res = await fetch(`/api/orders-portal/consultations/${consultId}?reveal=1`)
    const json = await res.json()
    if (res.ok) setPaymentRevealed(json.payment ?? '(없음)')
    else setError(json.error)
  }

  // 업체 칸 자유 입력의 표준화 (2026-11-19) — 옛 업체명('국민은행')이면 표준 업체(KB국민은행)로 연결 · 표기
  const bankStd = (() => {
    if (groupId || !bankText.trim()) return null
    const std = standardizeGroupName(bankText)
    if (!std.changed) return null
    const g = groups.find(x => groupKey(x.name) === groupKey(std.name)) ?? null
    return { name: std.name, groupId: g?.id ?? null }
  })()
  const buildPayload = () => ({
    consult_date: consultDate,
    consult_type: consultType,
    vendor_group_id: groupId ?? bankStd?.groupId ?? null,
    vendor_id: vendorId,
    contact_id: contactId,
    bank_name: (bankStd?.name ?? bankText) || null,
    branch_name: branchText || null,
    manager_name: managerText || null,
    phone: phone || null,
    tel: tel || null,
    product_status: productStatus || null,
    option_note: optionNote || null,
    payment_info: payment,             // 빈 값 = 기존 유지
    sender_name: senderName || null,
    delivery_request: deliveryRequest || null,
    greeting_card: greetingCard || null,
    address_checked: addressChecked || null,
    roster_method: rosterMethod || null,
    memo: memo || null,
    invoice_email: invoiceEmail || null,
    card_id: cardId,
    fax: fax || null,
    biz_number: bizNumber || null,
    ceo_name: ceoName || null,
    ship,   // 배송지 (706) — 서버가 ship_* 컬럼으로 저장
    // 보내는분 그룹별 결제 정보 · 결제 진행 요청 대기 (713) — 지금 있는 그룹 것만
    pay_groups: sGroups.map(g => entryOf(g.sender)).filter((e): e is PayGroupEntry => !!e && (e.own || !!e.pay_request)),
    // 주문 진행 요청 (705) — 비우면 요청 취소
    // 이미 요청이 있으면(진행 중 · 처리 불가로 되돌아옴) 저장으로 바꾸지 않는다 — 재요청 · 취소는 버튼으로 (711)
    ...(reqExists ? {} : { order_request: { assignee_id: reqAssignee || null, memo: reqMemo.trim() || null } }),
    items: (() => {
      // 옵션 연결(parent_uid)을 저장용 행 번호(parent_line_no)로 직렬화 — 주문 입력과 동일
      const filled = items.filter(it => it.item_name.trim())
      const posByUid = new Map(filled.map((it, idx) => [it.uid, idx + 1]))
      return filled.map(it => ({
        ...it,
        sender_name: perItemSender && !it.parent_uid ? (normSender(it.sender_name) || null) : null,   // 품목 줄 보내는분 (713) — 부자재는 본 상품을 따른다
        // 단가변경 자동 표기 — 저장 시점에 원가표 대조 결과를 상태에 병기
        status: (() => {
          const parts = it.status.trim() ? [it.status.trim()] : []
          if (priceChanged(it) && !parts.some(p => p.includes('단가변경'))) parts.push('단가변경')
          return parts.join(' · ') || null
        })(),
        parent_line_no: it.parent_uid ? (posByUid.get(it.parent_uid) ?? null) : null,
      }))
    })(),
  })

  const save = async (convertAfter?: boolean): Promise<void> => {
    setError(null); setNotice(null)
    // 결제 진행 요청 (713) — 주문서가 생겨야 나가므로, 정해 두었으면 '저장'만은 할 수 없다(전환하거나 주문 진행 요청으로 맡김)
    if (anyPayRequest && !convertAfter && !reqExists && !reqAssignee) {
      setError('결제 진행 요청을 정해 두었습니다 — \'저장 후 주문서로 전환\'하거나 주문 진행 요청으로 다른 직원에게 맡겨 주세요. 저장만 하려면 결제 진행 요청을 끄세요.')
      return
    }
    for (const g of sGroups) {
      const e = entryOf(g.sender)
      if (!e?.pay_request) continue
      const prob = payPresetProblem(e.pay_request, { hasCard: !!(e.own ? e.card_id : cardId), total: g.total, where: multiGroup ? `${senderLabel(g.sender)} 그룹` : undefined })
      if (prob) { setError(prob); return }
    }
    if (orphanGroups.length && !(await confirmDialog(`보내는분 그룹이 없어져 적어 둔 결제 설정이 지워집니다: ${orphanGroups.map(e => senderLabel(e.sender)).join(', ')}\n계속 저장할까요?`))) return
    setSaving(true)
    try {
      const url = isEdit ? `/api/orders-portal/consultations/${consultId}` : '/api/orders-portal/consultations'
      const res = await fetch(url, {
        method: isEdit ? 'PATCH' : 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(buildPayload()),
      })
      const json = await res.json()
      if (!res.ok) throw new Error(json.error ?? '저장 실패')
      const id = isEdit ? consultId : json.id
      // 저장 전 상담에서 잡아 둔 배송명단 — 상담이 생긴 뒤 저장 (712)
      if (!isEdit && id) {
        const rErr = await roster.flush({ consultationId: id })
        if (rErr) await alertDialog(rErr)
      }
      // 상담은 저장됐지만 주문 진행 요청이 막힌 경우 (아르바이트 · 마스터 미연결 등)
      if (json.request_error) await alertDialog(`상담은 저장됐지만 주문 진행 요청은 하지 못했습니다.\n${json.request_error}`)
      if (convertAfter) {
        // 보내는분이 둘 이상이면 보내는분별 주문서 화면에서 그룹마다 주문서를 쓴다 (713)
        router.push(multiGroup ? `/orders/consultations/${id}/split` : `/orders/new?consult=${id}`)
        return
      }
      if (!isEdit && json.work_logged) setNotice('저장 완료 — 업무일지에 기재되었습니다.')
      router.push('/orders/consultations')
    } catch (e) {
      setError(e instanceof Error ? e.message : '저장 실패')
    }
    setSaving(false)
  }

  // 종결 · 삭제는 사유 창에서 확정, 재개는 바로 (2026-11-10)
  const endReason = composeReason(endPick, endText)
  const openEnd = (mode: 'close' | 'delete') => {
    setEndMode(endMode === mode ? null : mode); setEndPick(null); setEndText(''); setError(null)
  }
  const act = async (action: 'close' | 'reopen' | 'delete') => {
    if (action !== 'reopen' && !endReason) return
    setEndBusy(true); setError(null)
    const res = await fetch(
      action === 'delete'
        ? `/api/orders-portal/consultations/${consultId}?reason=${encodeURIComponent(endReason)}`
        : `/api/orders-portal/consultations/${consultId}`, {
      method: action === 'delete' ? 'DELETE' : 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      ...(action !== 'delete' ? { body: JSON.stringify({ action, ...(action === 'close' ? { reason: endReason } : {}) }) } : {}),
    })
    const json = await res.json().catch(() => ({}))
    setEndBusy(false)
    if (!res.ok) { setError(json.error ?? '처리 실패'); return }
    if (action === 'reopen') { window.location.reload(); return }
    router.push('/orders/consultations')
  }

  if (loading) return <div className="text-center py-16 text-slate-500">로딩 중...</div>

  // 입력 칸 — 테두리는 한 가지, 종류는 바탕으로(흰 = 직접 입력 · 옅은 파랑 = 마스터에서 선택 · 회색 = 자동) — components/ui/kit.tsx
  const label = labelCls
  const free = fieldCls('free')
  // 품목 표 숫자 칸 — 묶음(품목 · 판매 · 매입)별 셀 모양 (components/ui/cell-grid.tsx)
  const nItem = cellCls('item', { num: true }), nSale = cellCls('sale', { num: true }), nBuy = cellCls('buy', { num: true })

  return (
    <div>
      <div className="flex items-center gap-3 flex-wrap">
        <h1 className="text-2xl font-bold text-slate-900">{isEdit ? '상담일지' : '상담 기록'}</h1>
        {isEdit && (
          <span className={`inline-block whitespace-nowrap px-1.5 py-0.5 rounded text-xs font-medium ${
            deleted ? 'bg-red-100 text-red-700'
              : status === '주문전환' ? 'bg-emerald-100 text-emerald-700'
              : status === '종결' ? 'bg-slate-100 text-slate-600' : 'bg-amber-100 text-amber-800'}`}>
            {deleted ? '삭제됨' : statusInfo?.label ?? status}
          </span>
        )}
        {isEdit && !deleted && statusInfo?.date && (
          <span className="text-xs text-slate-600 tabular-nums" title="상태가 바뀐 날">{statusInfo.date.slice(5)}</span>
        )}
        {orders.map(o => (
          <a key={o.id} href={`/orders/${o.id}`} className="text-xs text-blue-700 hover:underline tabular-nums">
            {o.order_no}
          </a>
        ))}
        <span className="ml-auto flex gap-2 items-center flex-wrap">
          {/* 출력용 엑셀 (2026-11-16 사용자 승인 — 시안 docs/mockups/상담일지_출력양식_시안.html): 저장된 상담만 */}
          {isEdit && !deleted && (
            <>
              <a href={`/api/orders-portal/consultations/${consultId}/sheet`}
                className={btnCls('primary', 'md', 'whitespace-nowrap')}
                title="실무 양식 엑셀(A4 가로) — 인쇄하면 상담자용 · 발주자용 2장이 함께 나옵니다">출력용 다운로드</a>
            </>
          )}
          {isEdit && !locked && status === '진행중' && (
            <>
              <button onClick={() => openEnd('close')} className={btnCls('secondary', 'md')}>종결</button>
              <button onClick={() => openEnd('delete')} className={btnCls('danger', 'md')}>삭제</button>
            </>
          )}
          {isEdit && canEdit && closed && !deleted && (
            <button onClick={() => act('reopen')} disabled={endBusy}
              title="다시 진행중으로 돌립니다 — 종결 기록은 업무일지에 남습니다"
              className={btnCls('secondary', 'md')}>재개</button>
          )}
        </span>
      </div>

      {/* 종결 · 삭제 사유 (709, 2026-11-10 — 사유 필수) */}
      {endMode && (
        <div className={`mt-3 p-3 rounded-lg border space-y-2 ${endMode === 'delete' ? 'bg-red-50/60 border-red-200' : 'bg-slate-50 border-slate-300'}`}>
          <div className="text-sm font-bold text-slate-900">{endMode === 'close' ? '종결 사유' : '상담일지 삭제 사유'}</div>
          {orderRequest && (
            <div className="text-[0.8125rem] px-3 py-2 rounded-lg bg-amber-50 border border-amber-200 text-amber-800">
              이 상담은 <b>{orderRequest.assignee_name ?? ''}</b>에게 주문 진행을 요청해 둔 상태입니다. {endMode === 'close' ? '종결' : '삭제'}하면 요청이 끝나고, {orderRequest.assignee_name ?? '요청받은 직원'}에게 사유와 함께 알림이 갑니다.
            </div>
          )}
          <ReasonPicker options={endMode === 'close' ? CONSULT_CLOSE_REASONS : CONSULT_DELETE_REASONS}
            picked={endPick} onPick={setEndPick} text={endText} onText={setEndText} multiline={endMode === 'close'}
            placeholder={endMode === 'close' ? '자세한 사유 (기타를 고르면 필수) — 예: 내년 1월 예산 확정 후 재문의 예정' : undefined} />
          <div className="flex items-center gap-2 flex-wrap">
            <button onClick={() => act(endMode)} disabled={!endReason || endBusy}
              className={`px-3.5 py-1.5 text-white rounded-lg text-sm disabled:opacity-40 disabled:cursor-not-allowed ${endMode === 'delete' ? 'bg-red-600' : 'bg-slate-900'}`}>
              {endBusy ? '처리 중...' : endMode === 'close' ? '종결하기' : '삭제하기'}
            </button>
            <button onClick={() => setEndMode(null)} className={btnCls('secondary', 'md')}>닫기</button>
            <span className="text-xs text-slate-600">
              {endMode === 'close'
                ? '종결하면 주문 전환 · 삭제 · 주문 진행 요청이 막히고 내용 수정이 잠깁니다. "재개"로 되돌릴 수 있습니다.'
                : '실제로 지우지 않고 "삭제됨"으로 숨깁니다. 목록에서 안 보이고, 관리자는 "삭제된 것 보기"로 확인할 수 있습니다.'}
            </span>
          </div>
        </div>
      )}
      {closed && !deleted && (
        <div className="mt-3 px-4 py-2.5 bg-slate-50 border border-slate-300 text-slate-900 text-sm rounded-lg">
          종결된 상담입니다{closeInfo?.reason ? <> — <b>{closeInfo.reason}</b></> : ' (사유 기록 없음)'}
          <div className="text-xs text-slate-600 mt-0.5 tabular-nums">
            {[closeInfo?.by, closeInfo?.at ? fmtWhen(closeInfo.at) : null].filter(Boolean).join(' · ')}{closeInfo?.at ? ' 종결 · ' : ''}내용을 고치려면 &ldquo;재개&rdquo;를 누르세요.
          </div>
        </div>
      )}
      {deleted && (
        <div className="mt-3 px-4 py-2.5 bg-red-50 border border-red-200 text-red-700 text-sm rounded-lg">
          삭제된 상담일지입니다. 목록에서는 숨겨집니다.{deleteInfo?.reason && <> 사유: <b>{deleteInfo.reason}</b></>}
          <div className="text-xs text-red-500 mt-0.5 tabular-nums">
            {[deleteInfo?.by, deleteInfo?.at ? fmtWhen(deleteInfo.at) : null].filter(Boolean).join(' · ')} 삭제
          </div>
        </div>
      )}

      {/* 보내는분 그룹 진행 (713) — 그룹이 둘 이상인 저장된 상담 */}
      {isEdit && groupState?.multi && !deleted && (groupState.done > 0 || locked) && (
        <div className={`mt-3 px-4 py-2.5 text-sm rounded-lg border ${partial ? 'bg-amber-50 border-amber-200 text-amber-900' : 'bg-slate-50 border-slate-300 text-slate-900'}`}>
          <div className="flex items-center gap-2 flex-wrap">
            <b>보내는분별 주문서</b>
            <span className={`inline-block px-1.5 py-0.5 rounded text-xs font-bold ${partial ? 'bg-amber-100 text-amber-800' : 'bg-slate-200 text-slate-700'}`}>
              {partial ? `부분 전환 ${groupState.done}/${groupState.groups.length}` : `${groupState.done}/${groupState.groups.length} 그룹 전환`}
            </span>
            {partial && <span className="text-xs">남은 그룹의 주문서를 써야 &lsquo;주문전환&rsquo;이 됩니다 — 그 전에는 상담을 수정할 수 없고, 남은 그룹은 주문서에서 고칩니다.</span>}
            <button type="button" onClick={() => router.push(`/orders/consultations/${consultId}/split`)} className={btnCls('secondary', 'sm', 'ml-auto')}>보내는분별 주문서 화면</button>
          </div>
          <div className="mt-1.5 flex flex-col gap-0.5 text-xs">
            {groupState.groups.map(g => (
              <div key={g.sender} className="flex items-center gap-2 flex-wrap">
                <span className="font-bold">{g.label}</span>
                <span className="text-slate-700">{g.summary || '-'} · {won(g.total)}원</span>
                {g.converted
                  ? g.orders.map(o => <a key={o.id} href={`/orders/${o.id}`} className="text-blue-700 hover:underline tabular-nums">{o.order_no ?? '주문'}</a>)
                  : <span className="text-amber-700 font-medium">주문서 전</span>}
                {g.entry.sent
                  ? <a href={`/me/requests/${g.entry.sent.request_id}`} className="text-blue-700 hover:underline">결제 진행 요청 보냄</a>
                  : g.entry.pay_request && <span className="text-slate-600">결제 진행 요청 대기 — {payPresetLine(g.entry.pay_request, id => payNames[id])}</span>}
              </div>
            ))}
          </div>
        </div>
      )}

      {converted && (
        <div className="mt-3 px-4 py-2.5 bg-emerald-50 border border-emerald-200 text-emerald-800 text-sm rounded-lg">
          주문으로 전환된 상담입니다 — 이력 보존을 위해 수정할 수 없습니다.
          {orderRequest && <span className="text-emerald-700"> · {orderRequest.requested_by_name ?? ''} 요청 → {orderRequest.assignee_name ?? ''} 진행</span>}
          {/* 완료 회신 상태 (515) — 회신 대기 / 완료 / 변경 있음 / 처리 불가 */}
          {requestStatus && requestStatus.state !== 'converted' && (
            <div className="mt-1 text-[0.8125rem]">
              <span className={`inline-block px-1.5 py-0.5 rounded text-xs font-medium mr-1.5 ${
                requestStatus.state === 'waiting' ? 'bg-orange-100 text-orange-700'
                  : requestStatus.state === 'unable' ? 'bg-red-100 text-red-700'
                  : requestStatus.state === 'changed' ? 'bg-amber-100 text-amber-800' : 'bg-emerald-100 text-emerald-700'}`}>{requestStatus.label}</span>
              {requestStatus.state === 'waiting'
                ? <span className="text-slate-700">주문 입력됨 — 완료 회신을 기다리는 중</span>
                : <span className="text-slate-800">{requestStatus.by ?? ''} 회신{requestStatus.memo ? `: “${requestStatus.memo}”` : ''}</span>}
              {orders[0] && <a href={`/orders/${orders[0].id}`} className="ml-1.5 text-blue-700 hover:underline">주문 보기</a>}
            </div>
          )}
        </div>
      )}
      {/* 처리 불가로 되돌아온 요청 (515) — 요청자 화면 */}
      {!converted && !closed && !deleted && !orderRequest && requestStatus?.state === 'returned' && (
        <div className="mt-3 px-4 py-2.5 bg-red-50 border border-red-200 text-red-900 text-sm rounded-lg">
          <span className="inline-block px-1.5 py-0.5 rounded text-xs font-medium mr-1.5 bg-red-100 text-red-700">처리 불가</span>
          <b>{requestStatus.by ?? ''}</b> 회신{requestStatus.memo ? `: “${requestStatus.memo}”` : ''}
          <div className="mt-1 text-xs text-red-700">아래 &lsquo;다른 직원에게 재요청&rsquo;으로 다시 요청하거나, 직접 주문서로 전환하세요. 요청만 거두려면 &lsquo;요청 취소&rsquo;(상담은 진행중으로 남습니다).</div>
        </div>
      )}
      {/* 주문 진행 요청 (705) — 요청받은 직원에게는 요청 내용, 작성자에게는 진행 상태 */}
      {!converted && !closed && !deleted && orderRequest && isAssignee && (
        <div className="mt-3 px-4 py-2.5 bg-blue-50 border border-blue-200 text-blue-900 text-sm rounded-lg">
          <b>{orderRequest.requested_by_name ?? ''}</b>님이 주문 진행을 요청했습니다
          {orderRequest.requested_at && <span className="text-blue-700"> · {new Date(orderRequest.requested_at).toLocaleString('ko-KR', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' })}</span>}
          {orderRequest.memo && <div className="mt-0.5 text-blue-800">&ldquo;{orderRequest.memo}&rdquo;</div>}
          {history.length > 1 && (
            <div className="mt-2 p-2.5 bg-white rounded-lg border border-blue-200"><RequestHistory items={history} /></div>
          )}
          {!canEdit && <div className="mt-1 text-xs text-blue-700">상담 내용은 수정할 수 없고, 아래 &lsquo;주문서로 전환&rsquo;으로 주문을 입력합니다. 고칠 부분은 주문서에서 바꾸세요. 주문 입력 후 주문 상세에서 &lsquo;완료 회신&rsquo;을 보내야 요청이 완료됩니다.</div>}
          {canTransfer && (
            <div className="mt-2 flex justify-end gap-1.5">
              <button type="button" onClick={() => setReqDialog('transfer')}
                className={btnCls('secondary', 'sm')}>다른 직원에게 전달</button>
            </div>
          )}
        </div>
      )}
      {/* 요청자가 보는 주문 진행 요청 — 진행 이력 + 재요청 · 요청 취소 (711, 2026-11-26) */}
      {!converted && !closed && !deleted && reqExists && !isAssignee && (
        <div className="mt-3 p-4 bg-white border border-slate-300 rounded-xl">
          <div className="flex items-center gap-2 flex-wrap">
            <span className="text-sm font-bold text-slate-900">주문 진행 요청</span>
            {orderRequest
              ? <span className="inline-block px-2 py-px rounded text-xs font-bold bg-amber-100 text-amber-800">진행 대기</span>
              : <span className="inline-block px-2 py-px rounded text-xs font-bold bg-red-100 text-red-700">처리 불가로 돌아옴</span>}
            {orderRequest && (
              <span className="text-sm text-slate-700">지금 진행자 <b className="text-slate-900">{orderRequest.assignee_name ?? ''}</b>
                {requestedByName && <> · 요청 {requestedByName}</>}</span>
            )}
            <span className="flex-1" />
            {canRerequest && (
              <>
                <button type="button" onClick={() => setReqDialog('rerequest')} className={btnCls('secondary', 'sm')}>다른 직원에게 재요청</button>
                {/* 처리 불가로 되돌아온 요청도 거둘 수 있다 (2026-11-30) — 상담은 진행중으로 남는다 */}
                <button type="button" onClick={() => setReqDialog('cancel')} className={btnCls('danger', 'sm')}>요청 취소</button>
              </>
            )}
          </div>
          {history.length > 0 && (
            <div className="mt-3"><RequestHistory items={history} current={orderRequest?.assignee_name ?? null} /></div>
          )}
          <div className="mt-2 text-xs text-slate-600">주문 입력 · 완료 회신이 오면 알림이 옵니다.</div>
        </div>
      )}
      {/* 전환 · 종결된 상담의 요청 이력 (읽기 전용) */}
      {(converted || closed) && !deleted && history.length > 0 && (
        <div className="mt-3 p-4 bg-white border border-slate-300 rounded-xl">
          <div className="text-sm font-bold text-slate-900 mb-2">주문 진행 이력</div>
          <RequestHistory items={history} />
        </div>
      )}
      {reqDialog && (
        <RequestDialog mode={reqDialog} employees={employees} workload={workload}
          exclude={[orderRequest?.assignee_id, reqDialog === 'transfer' ? null : undefined]}
          currentName={orderRequest?.assignee_name ?? null} requesterName={requestedByName}
          busy={reqBusy} onSubmit={submitReq} onClose={() => setReqDialog(null)} />
      )}
      {error && <div className="mt-3 px-4 py-2.5 bg-red-50 text-red-700 text-sm rounded-lg">{error}</div>}
      {notice && <div className="mt-3 px-4 py-2.5 bg-emerald-50 text-emerald-700 text-sm rounded-lg">{notice}</div>}

      {/* 카드 순서 (2026-12-10 사용자 결정 — 상담 흐름대로, 주문서와 같음): 1 주문처 → 2 품목 → 3 발송 · 배송 → 4 결제 → 요청 · 저장 */}
      {/* 상담 정보 — 실물 컬럼 순서 */}
      <div className="bg-white border border-slate-300 rounded-xl p-4 mt-4">
        <div className="text-sm font-bold text-slate-900 mb-3">
          1. 상담 정보 <span className="text-xs font-normal text-slate-500 ml-1">어디서 주문했는가 — 필수는 상담일·상담 종류뿐, 아는 만큼만</span>
        </div>
        <div className="grid grid-cols-2 md:grid-cols-6 gap-x-3 gap-y-2.5">
          <div>
            <label className={label}>상담일 <em className="not-italic text-red-500">*</em></label>
            <input type="date" value={consultDate} disabled={locked}
              onChange={e => setConsultDate(e.target.value)} className={free} />
          </div>
          {/* 주문일 (2026-11-26) — 이 상담으로 만든 주문서의 주문일(취소 제외), 읽기 전용 */}
          {isEdit && (
            <div>
              <label className={label}>주문일</label>
              {statusInfo?.order_date && orders[0] ? (
                <a href={`/orders/${(orders.find(o => o.order_date === statusInfo.order_date) ?? orders[0]).id}`}
                  title={statusInfo.order_nos.join(', ')}
                  className={fieldCls('auto', 'md', 'flex items-center tabular-nums text-blue-700 hover:underline')}>
                  {statusInfo.order_date}{statusInfo.order_count > 1 ? ` 외 ${statusInfo.order_count - 1}` : ''}
                </a>
              ) : (
                <div className={fieldCls('auto', 'md', 'flex items-center text-slate-500')}>전환 전</div>
              )}
            </div>
          )}
          <div>
            <label className={label} title="이 상담이 무슨 내용인지 — 진행 상태는 목록의 주문 진행 · 상태 · 결제 칸이 자동으로 보여 줍니다">상담 종류 <em className="not-italic text-red-500">*</em></label>
            <select value={consultType} disabled={locked} onChange={e => setConsultType(e.target.value)}
              className={fieldCls('pick')}>
              {TYPES.map(t => <option key={t}>{t}</option>)}
            </select>
          </div>
          <div className="col-span-2">
            <label className={label}>업체(은행)</label>
            {locked ? <div className={free}>{bankText || '-'}</div> : (
              <ComboFree text={bankText} selectedId={groupId}
                options={groups.map(g => ({ id: g.id, label: g.name, keywords: groupSearchKeywords(g.name) }))}
                onChange={onGroupChange}
                footer={({ q, close }) => {
                  // 업체 칸에 단독 매출처 이름을 치는 경우 — 비활성 매출처도 회색으로 (2026-11-19)
                  if (indMode) return null
                  const hits = matchInactiveVendors(q, inactiveVendors, { activeNames: vendors.map(v => v.name), limit: 6 })
                  return hits.length ? (
                    <InactiveVendorHits hits={hits} parttime={isParttime} busy={reactivating}
                      onPick={v => { close(); pickInactiveVendor(v) }} />
                  ) : null
                }}
                placeholder="마스터 검색 · 신규명 자유 입력" />
            )}
            {/* 비슷한 업체 안내 (2026-11-18 — 오타 업체 방지, 막지 않음) */}
            {!locked && !groupId && bankStd && (
              <div className="mt-1 rounded-lg px-2.5 py-1.5 text-xs bg-blue-50 border border-blue-200 text-blue-800">
                &lsquo;<b>{bankText.trim()}</b>&rsquo;은(는) 표준 업체명 &lsquo;<b>{bankStd.name}</b>&rsquo;(으)로 저장됩니다.
              </div>
            )}
            {!locked && !groupId && !bankStd && (
              <SimilarHint input={bankText} items={groups} nameOf={g => g.name} what="업체"
                onPick={g => onGroupChange({ id: g.id, text: g.name })} />
            )}
          </div>
          <div className="col-span-2">
            <label className={label}>부서(지점)</label>
            {locked ? <div className={free}>{branchText || (vendorId ? NO_BRANCH : '-')}</div> : (
              <ComboFree text={branchText}
                selectedId={indPick ? null : vendorId}
                options={(groupId ? vendors.filter(v => v.group_id === groupId) : vendors)
                  .filter(v => !v.individual_contact_id && (!indMode || isMoimVendor(v, selGroup?.name)))
                  .map(v => {
                    const gName = groups.find(g => g.id === v.group_id)?.name
                    // 그룹 미연결이어도 업체명 접두가 있으면 지점명만 표시 (은행명 잔존 보정)
                    const split = !gName ? splitByGroupPrefix(v.name, groups) : null
                    return {
                      id: v.id,
                      label: gName ? branchShown(v.name, gName) : (split?.branch ?? v.name),
                      sub: gName ? orgSubLabel(v, vendorById, gName) : (split?.group.name ?? ''),   // 하위 조직(120) 경로
                    }
                  })}
                onChange={({ id, text }) => {
                  setVendorId(id)
                  if (id) {
                    const v = vendors.find(x => x.id === id)
                    const gName = v?.group_id ? groups.find(g => g.id === v.group_id)?.name : null
                    const split = v && !gName ? splitByGroupPrefix(v.name, groups) : null
                    if (v?.group_id && gName) {
                      // 업체 소속 지점: 업체=그룹명, 부서=접두 뗀 지점명
                      setGroupId(v.group_id)
                      setBankText(gName)
                      setBranchText(branchLabel(v.name, gName))
                    } else if (v && split) {
                      // 그룹 미연결이지만 업체명 접두 매칭: 업체/지점으로 분리 저장
                      setGroupId(split.group.id)
                      setBankText(split.group.name)
                      setBranchText(split.branch)
                    } else if (v) {
                      // 단일 업체: 업체=거래처명, 부서 비움
                      setBankText(v.name)
                      setBranchText('')
                    }
                  } else {
                    setBranchText(text)
                  }
                  setContactId(null)
                }}
                footer={({ q, close }) => {
                  if (indMode) return null
                  const hits = matchInactiveVendors(q, inactiveVendors, {
                    activeNames: vendors.map(v => v.name), groupId, groupName: selGroup?.name ?? null,
                  })
                  return (
                    <>
                      {hits.length > 0 && (
                        <InactiveVendorHits hits={hits} parttime={isParttime} busy={reactivating}
                          onPick={v => { close(); pickInactiveVendor(v) }} />
                      )}
                      <BankBranchHits q={q} groupName={selGroup?.name ?? (bankText.trim() || null)} parttime={isParttime}
                        onError={setError} onRegistered={r => { close(); pickRegisteredBranch(r) }} />
                    </>
                  )
                }}
                placeholder={indMode ? '개인 고객은 지점 없음 — 모임만 선택' : vendorId ? `${NO_BRANCH} (업체 직접)` : '지점 검색 · 자유 입력'} />
            )}
            {!locked && !vendorId && !indMode && groupId && (
              <SimilarHint input={branchText} what="지점"
                items={vendors.filter(v => v.group_id === groupId && !v.individual_contact_id)}
                nameOf={v => branchLabel(v.name, selGroup?.name) || v.name}
                onPick={v => {
                  setVendorId(v.id); setBranchText(branchLabel(v.name, selGroup?.name)); setContactId(null)
                }} />
            )}
          </div>

          <div className="col-span-2">
            <label className={label}>{indPick ? '고객(주문자)' : '담당자'}</label>
            {locked ? <div className={free}>{managerText || '-'}</div> : indPick ? (
              <ComboFree text={managerText} selectedId={contactId}
                options={indCustomers.map(c => ({
                  id: c.contact_id,
                  label: contactLabel(c.name, c.title),
                  sub: [employees.find(e => e.id === c.staff_employee_id)?.name ? `다올 ${employees.find(e => e.id === c.staff_employee_id)?.name}` : '', c.phone ?? ''].filter(Boolean).join(' · '),
                }))}
                onChange={({ id, text }) => {
                  const c = id ? indCustomers.find(x => x.contact_id === id) : undefined
                  if (c) { pickIndividual(c); return }
                  // 자유 입력: 저장 때 같은 이름의 개인 고객이 하나면 연결, 없으면 새 고객으로 등록된다
                  setContactId(null); setManagerText(text)
                  if (selVendor?.individual_contact_id) setVendorId(null)
                }}
                placeholder="개인 고객 검색 · 자유 입력" />
            ) : (
              <ComboFree text={managerText} selectedId={contactId}
                options={contacts.map(c => ({
                  id: c.contact_id,
                  label: contactLabel(c.name, c.title),
                  sub: [c.is_representative ? '대표' : '', c.phone ?? ''].filter(Boolean).join(' · '),
                }))}
                onChange={({ id, text }) => {
                  setContactId(id); setManagerText(text)
                  if (id) {
                    const c = contacts.find(x => x.contact_id === id)
                    if (c?.phone) setPhone(c.phone)
                    if (c?.tel) setTel(c.tel)          // 유선도 마스터에서 (116)
                  }
                }}
                footer={({ close }) => {
                  // 고객 쌍방향 추천: 지점을 몰라도 이름으로 전체 담당자에서 찾는다
                  if (nameKey.length < 2 || isPhoneLike(nameQ)) return null
                  if (vendorId && localNameMatch && !globalOpen) {
                    return (
                      <button type="button" tabIndex={-1} onMouseDown={e => e.preventDefault()} onClick={() => setGlobalOpen(true)}
                        className="w-full text-left px-3 py-1.5 text-xs text-blue-700 hover:bg-blue-50 border-t border-slate-200">
                        다른 지점에서 &ldquo;{nameKey}&rdquo; 찾기
                      </button>
                    )
                  }
                  return (
                    <CustomerHitList hits={nameSearch.hits} loading={nameSearch.loading} staffName={staffName}
                      excludeVendorId={vendorId}
                      heading={vendorId
                        ? (localNameMatch ? '다른 지점에서 찾은 담당자' : `이 지점에 "${nameKey}" 없음 — 다른 지점에서 찾은 결과`)
                        : `"${nameKey}" 담당자 — 고르면 업체 · 지점 · 핸드폰 · 유선이 함께 채워집니다`}
                      emptyText="마스터에 없는 담당자입니다 — 그대로 적고 아래에서 등록할 수 있습니다"
                      onPick={(h, a) => { applyCustomer(h, a); close() }} />
                  )
                }}
                placeholder={vendorId ? '담당자 선택 · 자유 입력' : '이름으로 찾기 — 지점을 몰라도 됩니다'} />
            )}
            {/* 고객별 다올 담당 (112) — 주문 전환 시 상담자가 됨 (상담일지 작성자 아님) */}
            {contactId && (() => {
              const c = contacts.find(x => x.contact_id === contactId)
                ?? (indPick ? indCustomers.find(x => x.contact_id === contactId) : undefined)
              if (!c) return null
              const staff = c.staff_employee_id ? employees.find(e => e.id === c.staff_employee_id)?.name ?? '등록됨' : null
              return staff
                ? <div className="text-xs text-slate-600 mt-0.5">이 고객의 다올 담당: <b>{staff}</b> (주문 시 상담자)</div>
                : <div className="text-xs text-amber-700 mt-0.5">이 고객의 다올 담당 미기입 — 주문 입력 때 고른 상담자가 다올 담당으로 저장됩니다</div>
            })()}
          </div>
          {/* 연락처 → 마스터 반영 (116): 마스터가 비어 있으면 저장 때 채워지고, 다르면 안내만 (덮어쓰지 않음) */}
          {(() => {
            const c = contacts.find(x => x.contact_id === contactId)
            const hint = (mine: string, master: string | null | undefined) => {
              if (!c) return null
              if (!mine.trim()) return null
              if (!master?.trim()) return <div className="text-xs text-slate-500 mt-0.5">저장하면 담당자 마스터에도 기록됩니다</div>
              if (normTel(master) !== normTel(mine)) return <div className="text-xs text-amber-700 mt-0.5">마스터 번호와 다름 ({master}) — 이 상담에만 기록</div>
              return null
            }
            return (
              <>
                <div>
                  <label className={label}>핸드폰</label>
                  <PhoneSearchInput value={phone} disabled={locked} onChange={setPhone} className={free} placeholder="010- · 번호로 찾기"
                    hits={phoneSearch.hits} loading={phoneSearch.loading} staffName={staffName}
                    suppress={!!contactId || indPick} onPick={applyCustomer} />
                  {hint(phone, c?.phone)}
                </div>
                <div>
                  <label className={label}>연락처(유선)</label>
                  <input value={tel} disabled={locked} onChange={e => setTel(e.target.value)} className={free} placeholder="02-" />
                  {hint(tel, c?.tel)}
                </div>
                {/* 고객 쌍방향 추천 안내 (2026-11-18) */}
                {!locked && (exactPhone && !contactId || fill) && (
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
                        입력한 지점({fill.movedFrom})과 현재 소속이 달라 <b>{fill.text}</b>(으)로 바꿨습니다.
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
          {/* 상태·기타사항은 품목별 입력으로 이동 (509, 실무자 요청) — 이전 기록만 표시 */}
          {(productStatus || optionNote) && (
            <div className="col-span-2 md:col-span-6 text-xs text-slate-500">
              이전 기록(상담 단위): {[productStatus && `상태 ${productStatus}`, optionNote && `기타 ${optionNote}`].filter(Boolean).join(' · ')}
              <span className="ml-1.5">— 이제 상담 품목의 행별 상태·기타사항 칸에 입력합니다</span>
            </div>
          )}
        </div>

        {/* 신규 매출처 인라인 등록 (2026-08-26 사용자 확정) — 자유 입력분을 그 자리에서
            마스터에 올린다. 정규화 동일명이 있으면 새로 만들지 않고 연결 (중복 방지). */}
        {!locked && !isParttime && indPick && needsRegister && !addingIndividual && (
          <div className="mt-3 px-3.5 py-2.5 bg-amber-50 border border-amber-200 rounded-lg text-xs text-amber-800 flex items-center gap-2 flex-wrap">
            <span>자유 입력한 고객이 개인 고객 목록에 없습니다 — 저장하면 같은 이름의 개인 고객이 하나일 때 그 고객으로, 없으면 새 고객으로 등록됩니다. 직함 · 전화 · 다올 담당까지 지금 넣으려면 등록하세요.</span>
            <button type="button" onClick={() => setAddingIndividual(true)}
              className="ml-auto px-3 py-1 bg-amber-600 text-white rounded-lg font-medium hover:bg-amber-700">
              + 개인 고객 등록
            </button>
          </div>
        )}
        {!locked && !isParttime && indPick && addingIndividual && groupId && (
          <IndividualRegister
            groupId={groupId}
            employees={employees}
            initial={(() => {
              const t = managerText.trim().replace(/님$/, '').trim().split(/\s+/)
              return { name: t[0] ?? '', title: t.slice(1).join(' '), phone: phone.trim() }
            })()}
            onCancel={() => setAddingIndividual(false)}
            onPick={pickIndividual}
            onDone={async r => {
              const mRes = await fetch('/api/orders-portal/masters')
              const m = await mRes.json().catch(() => ({}))
              if (mRes.ok) setVendors(m.vendors ?? [])
              await loadIndCustomers(groupId)
              setVendorId(r.vendor_id); setBranchText(''); setContactId(r.contact_id)
              if (r.phone) setPhone(r.phone)
              setAddingIndividual(false)
              setNotice('개인 고객을 등록했습니다 — 고객 전용 매출처가 함께 만들어졌습니다.')
            }}
          />
        )}
        <VendorMismatchNote vendor={selVendor} ownGroup={groups.find(g => g.id === selVendor?.group_id)?.name ?? selGroup?.name} />
        {!locked && !isParttime && !indPick && needsRegister && !regOpen && (
          <div className="mt-3 px-3.5 py-2.5 bg-amber-50 border border-amber-200 rounded-lg text-xs text-amber-800 flex items-center gap-2 flex-wrap">
            <span>
              {!vendorId
                ? '자유 입력한 업체·지점이 매출처 마스터에 없습니다 — 등록하면 매출처 목록에 반영되고 주문 전환 시 바로 쓸 수 있습니다.'
                : '자유 입력한 담당자가 마스터에 없습니다 — 등록하면 담당자 목록에 반영됩니다.'}
            </span>
            <button type="button" onClick={openRegister}
              className="ml-auto px-3 py-1 bg-amber-600 text-white rounded-lg font-medium hover:bg-amber-700">
              + 매출처 마스터 등록
            </button>
          </div>
        )}
        {!locked && !isParttime && regOpen && (
          <div className="mt-3 p-3.5 bg-slate-50 border border-slate-300 rounded-lg">
            <div className="text-xs font-bold text-slate-800 mb-2">
              신규 매출처 등록 <span className="font-normal text-slate-500 ml-1">이름이 같은 기존 지점·담당자가 있으면 새로 만들지 않고 연결됩니다</span>
            </div>
            <div className="grid grid-cols-2 md:grid-cols-5 gap-x-3 gap-y-2">
              <div>
                <label className={label}>업체명 {groupId && <span className="text-blue-600">(선택됨)</span>}</label>
                <input value={regGroupName} disabled={!!groupId || regBusy}
                  onChange={e => setRegGroupName(e.target.value)}
                  className={free} placeholder="예: 하나은행" />
                {!groupId && (
                  <SimilarHint input={regGroupName} items={groups} nameOf={g => g.name} what="업체"
                    onPick={g => { onGroupChange({ id: g.id, text: g.name }); setRegGroupName(g.name) }} />
                )}
              </div>
              <div>
                <label className={label}>지점명 {vendorId
                  ? <span className="text-blue-600">(선택됨)</span>
                  : <span className="text-slate-500">(없으면 단일 업체)</span>}</label>
                {/* 위에서 기존 지점을 골랐으면 그 지점에 담당자만 등록 — 고른 지점 이름을 보여준다 (2026-12-09, 빈 칸으로 보였음) */}
                <input value={vendorId ? (branchText || NO_BRANCH) : regBranch} disabled={regBusy || !!vendorId}
                  onChange={e => setRegBranch(e.target.value)}
                  className={free} placeholder="예: 오류동지점" />
                {!vendorId && groupId && (
                  <SimilarHint input={regBranch} what="지점"
                    items={vendors.filter(v => v.group_id === groupId && !v.individual_contact_id)}
                    nameOf={v => branchLabel(v.name, selGroup?.name) || v.name}
                    onPick={v => { setVendorId(v.id); setBranchText(branchLabel(v.name, selGroup?.name)); setContactId(null) }} />
                )}
              </div>
              <div>
                <label className={label}>담당자 이름 <span className="text-slate-500">(직함 제외)</span></label>
                <input value={regContactName} disabled={regBusy}
                  onChange={e => setRegContactName(e.target.value)}
                  className={free} placeholder="예: 권오병" />
              </div>
              <div>
                <label className={label}>직함</label>
                <input value={regContactTitle} disabled={regBusy}
                  onChange={e => setRegContactTitle(e.target.value)}
                  className={free} placeholder="예: 부장" />
              </div>
              <div>
                <label className={label}>핸드폰</label>
                <input value={regContactPhone} disabled={regBusy}
                  onChange={e => setRegContactPhone(e.target.value)}
                  className={free} placeholder="010-" />
              </div>
              <div>
                <label className={label}>다올 담당 {regContactName.trim() && <em className="not-italic text-red-500">*</em>}</label>
                <select value={regStaff} disabled={regBusy} onChange={e => setRegStaff(e.target.value)}
                  className={fieldCls('free')}>
                  <option value="">선택</option>
                  {employees.map(e => <option key={e.id} value={e.id}>{e.name}</option>)}
                </select>
              </div>
            </div>
            {!vendorId && (regGroupName.trim() || regBranch.trim()) && (
              <div className="mt-2 space-y-1.5">
                <GroupStdHint c={regCheck} onSuggest={n => setRegGroupName(n)} />
                <BranchStdHint c={regCheck} />
                <NamePreview c={regCheck} label="등록될 지점" />
                <ExistingVendorNote c={regCheck} reuseInactive />
              </div>
            )}
            <div className="flex items-center gap-2 mt-2.5">
              <span className="text-xs text-slate-500">
                인물 마스터에는 이름만 저장됩니다 — 직함은 배정 정보로, 존칭은 표시에서 붙습니다.
              </span>
              <span className="ml-auto flex gap-2">
                <button type="button" disabled={regBusy} onClick={() => setRegOpen(false)}
                  className={btnCls('secondary', 'sm')}>닫기</button>
                <button type="button" disabled={regBusy || (!vendorId && !!regCheck.mismatch)} onClick={registerVendor}
                  title={!vendorId && regCheck.mismatch ? '소속 업체가 다른 매출처라 쓸 수 없습니다 — 위 안내를 확인하세요' : undefined}
                  className={`px-3.5 py-1.5 text-white rounded-lg text-xs font-medium disabled:opacity-50 ${!vendorId && regCheck.existing ? 'bg-blue-600' : 'bg-slate-900'}`}>
                  {regBusy ? '등록 중...' : !vendorId && regCheck.existing
                    ? (regContactName.trim() ? '기존 매출처에 담당자 등록' : '기존 매출처 사용') : '마스터에 등록'}
                </button>
              </span>
            </div>
          </div>
        )}
      </div>

      {/* 상담 품목 — 주문 입력과 동일 규칙 */}
      <div className="bg-white border border-slate-300 rounded-xl p-4 mt-3 overflow-x-auto">
        <div className="text-sm font-bold text-slate-900 mb-3">
          2. 상담 품목 <span className="text-xs font-normal text-slate-500 ml-1">무엇을 주문하는가 — 품번 검색 시 원가표 기준 자동, 수정 가능</span>
        </div>
        {/* 품목마다 보내는분 (713, 2026-12-10) — 켜면 품목 아래 줄에 보내는분 칸. 보내는분별로 주문서가 나뉜다 */}
        <div className="flex items-center gap-x-3 gap-y-1 flex-wrap mb-2 px-3 py-2 rounded-lg border border-slate-300 bg-slate-50">
          <label className="inline-flex items-center gap-2 text-sm font-bold text-slate-900">
            <input type="checkbox" checked={perItemSender} disabled={locked} onChange={e => togglePerItem(e.target.checked)} />
            품목마다 보내는분 다르게
          </label>
          <span className="text-xs text-slate-600">
            {perItemSender
              ? `품목 아래 줄의 보내는분 칸에 적습니다 — 비운 품목은 보내는분 명의(${senderName.trim() || '비어 있음'})를 따릅니다`
              : '보내는분 명의가 품목마다 다를 때 켭니다 — 보내는분별로 주문서를 따로 씁니다'}
          </span>
          {multiGroup && (
            <span className="flex items-center gap-1.5 flex-wrap ml-auto">
              <span className="text-xs font-bold text-slate-700">보내는분 {sGroups.length}그룹</span>
              {sGroups.map(g => (
                <span key={g.sender} className="inline-block px-2 py-0.5 rounded-full border border-slate-400 bg-white text-xs text-slate-900">
                  {senderLabel(g.sender)} · {g.main_count}품목 · {won(g.total)}원
                </span>
              ))}
              <span className="text-xs font-bold text-blue-700">→ 주문서 {sGroups.length}건으로 전환됩니다</span>
            </span>
          )}
        </div>
        {/* 요약 알약 — 표 위 (UI 통일 기준). 매입 합계 = 매입가×수량 + 매입배송비 − 매입할인 (합계 − 매입 = 마진) */}
        <div className="flex gap-2 flex-wrap items-center mb-2">
          <SummaryPill group="sale" label="판매합계">{won(totals.total)}원</SummaryPill>
          {totals.discount > 0 && <SummaryPill group="sale" warn="red" label="판매할인">-{won(totals.discount)}원</SummaryPill>}
          <SummaryPill group="buy" label="매입합계">{won(totals.cost)}원</SummaryPill>
          <SummaryPill group="result" warn={totals.margin < 0 ? 'red' : null} label="마진">
            {won(totals.margin)}원{totals.total > 0 && ` (${Math.round((totals.margin / totals.total) * 1000) / 10}%)`}
          </SummaryPill>
          <span className="text-xs text-slate-600">매입합계는 배송비 포함{totals.purchaseDiscount > 0 ? ` · 매입할인 -${won(totals.purchaseDiscount)}원 반영` : ''}</span>
        </div>
        <table className={`${cellTableCls} text-xs w-full min-w-[1830px] table-fixed`}>
          <colgroup>
            {/* 품번 폭을 상품명과 비슷하게 — 드롭다운 가독 (사용자 피드백 6) */}
            <col className="w-14" />{/* 부자재 (2026-12-07 — 최소 너비 1774 → 1830px) */}
            <col className="w-[13.26%]" /><col className="w-[13.26%]" /><col className="w-16" /><col className="w-[5rem]" /><col className="w-12" />
            <col className="w-[4.25rem]" /><col className="w-[5.5rem]" /><col className="w-[5.5rem]" />
            {/* 택배비(판매) (2026-11-12). 다른 칸이 이전 너비 그대로 보이게 최소 너비 1680 → 1774px, 품번 · 상품명 14% → 13.26%로 맞춤(2026-11-13).
                열을 더할 때는 이 너비 정의와 표 최소 너비 · 비율을 함께 고칠 것 */}
            <col className="w-[5.5rem]" />
            <col className="w-[5.5rem]" /><col className="w-24" />
            <col className="w-[5.5rem]" /><col className="w-[5.5rem]" /><col className="w-[6.75rem]" /><col className="w-[5.5rem]" /><col className="w-[5.5rem]" /><col className="w-8" />
          </colgroup>
          <thead>
            {/* 묶음 띠 + 묶음 색 머리줄 (UI 통일 기준 — 엑셀형 입력 표, 2026-11-25). 열을 더하면 colSpan 도 함께 고칠 것 */}
            <tr><CellBand group="item" colSpan={7} /><CellBand group="sale" colSpan={4} /><CellBand group="buy" colSpan={5} /><CellBand group="result" /><th className={cellBlankTh} /></tr>
            <tr>
              <CellHead group="item" title="체크하면 바로 위 본 상품의 부자재(└ 줄)로 붙습니다 — 발주서 품목 표에는 들어가고 배송명단에서만 빠집니다">부자재</CellHead>
              <CellHead group="item">품번 검색</CellHead>
              <CellHead group="item">상품명</CellHead>
              <CellHead group="item" title="지점 배송 · 개별 배송 · 샘플 — 가격 규칙과 배송지 · 배송명단 적용이 달라집니다">배송종류</CellHead>
              <CellHead group="item" title="상시 · 26설 · 26추석 등 — 목록에서 고르거나 직접 입력">주문시기</CellHead>
              <CellHead group="item">수량</CellHead>
              <CellHead group="item" title="원가표 카톤단위 — 자동 표기">카톤</CellHead>
              <CellHead group="sale">판매가</CellHead>
              <CellHead group="sale" title="정액(행당 금액) 또는 개당 할인">판매할인</CellHead>
              <CellHead group="sale" title="고객에게 받는 택배비 (지점 품목만). 매입배송비가 있으면 박스당 단가, 0이면 받는 금액(합계)을 입력">택배비(판매)</CellHead>
              <CellHead group="sale">판매합계</CellHead>
              <CellHead group="buy">매입처</CellHead>
              <CellHead group="buy">매입가</CellHead>
              <CellHead group="buy" title="정액(행당 금액) 또는 개당 할인 — 매입합계 · 발주서 금액에 반영">매입할인</CellHead>
              <CellHead group="buy" title="수량 기준 카톤단위/카톤외 자동 구분 — 수정 가능">매입배송비</CellHead>
              <CellHead group="buy" title="매입가 × 수량 + 매입배송비 − 매입할인">매입합계</CellHead>
              <CellHead group="result">마진</CellHead>
              <th className={cellBlankTh} />
            </tr>
          </thead>
          <tbody>
            {items.map((it, i) => {
              // 옵션 추가 후보: 같은 매입처의 부가상품 (본 상품 행에만 노출)
              const isMain = !it.parent_uid && !it.is_shipping
              // 부가상품 + 배송비 품목(703) — 같은 매입처만
              const addonCands = !locked && isMain && it.purchase_vendor_name
                ? products.filter(p => (p.is_addon || p.is_shipping) && p.purchase_vendor_name === it.purchase_vendor_name)
                : []

              // 배송비 행 (702) — 이름 고정, 수량·금액만 수정. 주문 전환 시 본 상품 배송비로 합산
              // 702 의사 행(품목 미연결 배송비)만 특수 렌더 — 703 배송비 품목은 일반 행
              if (it.is_shipping && !it.product_id) {
                return (
                <tr key={it.uid} className="align-top">
                  <td className="p-0">
                    <div className="flex items-center gap-1 text-xs text-slate-700 px-1.5 py-1">
                      <span className="text-slate-500 shrink-0">└</span>
                      <span className="font-medium">{it.item_name}</span>
                    </div>
                  </td>
                  <td className="p-0">
                    <div className="text-xs text-slate-500 px-1.5 py-1">
                      {it.item_name === '배송비(카톤단위)' ? '카톤 수 × 카톤택배비 (수정 가능)' : '낱개·택배 등 (금액 직접 입력)'}
                    </div>
                  </td>
                  <td className="p-0 text-center text-slate-400 text-xs align-middle">-</td>
                  <td className="p-0 text-center text-slate-400 text-xs align-middle">-</td>
                  <td className="p-0">
                    <NumInput value={it.quantity || ''} disabled={locked} onChange={e => setQuantity(i, toInt(e.target.value))}
                      className={nItem} placeholder="1" />
                  </td>
                  <td className="p-0 text-center text-slate-400 text-xs align-middle">-</td>
                  <td className="p-0">
                    <NumInput value={it.sale_price ? won(it.sale_price) : ''} disabled={locked}
                      onChange={e => setItem(i, { sale_price: toInt(e.target.value) })} className={nSale} placeholder="0" />
                  </td>
                  <td className="p-0 text-center text-slate-400 text-xs align-middle">-</td>
                  <td className="p-0">
                    <div className={calcCls('sale')}>{won(lineTotal(it))}</div>
                  </td>
                  {/* 매입처 · 매입가 · 매입할인 · 매입배송비 · 매입합계 · 마진 */}
                  {Array.from({ length: 6 }, (_, k) => (
                    <td key={k} className="p-0 text-center text-slate-400 text-xs align-middle">-</td>
                  ))}
                  <td className="p-0 text-center align-middle">
                    {!locked && (
                      <button type="button" onClick={() => removeRow(it.uid)}
                        className="text-red-400 hover:text-red-600 text-sm" title="배송비 행 삭제">✕</button>
                    )}
                  </td>
                </tr>
                )
              }

              return (
              <Fragment key={it.uid}>
              <tr className="align-top">
                <td className="p-0 text-center align-middle">
                  {(() => {
                    const hasChild = items.some(x => x.parent_uid === it.uid)
                    const noParent = it.parent_uid == null && !parentAbove(items, i)
                    const why = hasChild ? '아래에 부자재가 딸린 본 상품 줄은 체크할 수 없습니다' : noParent ? '위에 붙일 본 상품 줄이 없습니다' : '체크하면 바로 위 본 상품의 부자재로 붙습니다'
                    return (
                      <input type="checkbox" checked={it.parent_uid != null} disabled={locked || (it.parent_uid == null && (hasChild || noParent))}
                        onChange={e => setAddon(i, e.target.checked)} title={why} aria-label="부자재" />
                    )
                  })()}
                </td>
                <td className="p-0">
                  <div className="flex items-center gap-1">
                    {it.parent_uid != null && <span className="text-slate-500 text-xs shrink-0" title="부자재 (옵션)">└</span>}
                    <div className="flex-1">
                      <Combo value={it.product_id}
                        display={it.item_code || (it.product_id ? it.item_name : '')}
                        options={products.map(p => ({
                          id: p.id,
                          label: [p.item_code, p.item_name].filter(Boolean).join(' · '),
                          sub: [p.category, p.purchase_vendor_name].filter(Boolean).join(' · '),
                          soldout: !!p.is_soldout,
                          note: p.status_note ?? undefined,
                        }))}
                        onSelect={id => pickProduct(i, id)}
                        placeholder="품번·품명 검색" inputClassName={cellCls('item')} />
                    </div>
                  </div>
                </td>
                <td className="p-0">
                  <textarea key={`${it.uid}:${it.product_id ?? ''}`} value={it.item_name} rows={1} ref={autoGrow}
                    disabled={locked}
                    onChange={e => { setItem(i, { item_name: e.target.value, product_id: null }); autoGrow(e.target) }}
                    placeholder="마스터에 없으면 직접 입력"
                    className={cellCls('item', { auto: true, extra: 'resize-none overflow-hidden leading-snug' })} />
                  {isUnregisteredRow(it) && !locked && (
                    <UnregisteredTag canRegister={canRegisterProduct} onRegister={() => setRegisterUid(it.uid)} />
                  )}
                  {it.parent_uid != null && (
                    <div className="px-1.5 pb-1 text-xs text-slate-600">
                      → <b>{items.find(x => x.uid === it.parent_uid)?.item_name || '위 본 상품'}</b>의 부자재 · 배송명단 제외
                    </div>
                  )}
                </td>
                <td className="p-0">
                  <select value={it.order_kind} disabled={locked} onChange={e => setKind(i, e.target.value)}
                    className={cellCls('item', { tight: true })}>
                    <option>지점</option><option>개별</option><option>샘플</option>
                  </select>
                </td>
                <td className="p-0">
                  <SeasonInput value={it.order_season} disabled={locked} options={seasonOptions(consultDate, [...usedSeasons, ...items.map(x => x.order_season)])}
                    normalize={normalizeSeason} onChange={v => setItem(i, { order_season: v })} className={cellCls('item')} />
                </td>
                <td className="p-0">
                  <NumInput value={it.quantity || ''} disabled={locked} onChange={e => setQuantity(i, toInt(e.target.value))}
                    className={nItem} placeholder="1" />
                </td>
                <td className="p-0">
                  {/* 카톤단위 자동 표기 (원가표) */}
                  <div className={calcCls('item', { extra: 'font-semibold' })}
                    title={it.carton_unit > 0 ? `1카톤 ${it.carton_unit}개 — 지점 배송비 자동 계산에 사용` : '카톤단위 미지정'}>
                    {it.carton_unit > 0 ? `${it.carton_unit}개` : '-'}
                  </div>
                </td>
                <td className="p-0">
                  <NumInput value={it.sale_price ? won(it.sale_price) : ''} disabled={locked}
                    onChange={e => setItem(i, { sale_price: toInt(e.target.value) })} className={nSale} placeholder="0" />
                </td>
                <td className="p-0">
                  {/* 할인 — 정액(행당 금액) / 단가(개당 원 × 수량 자동) 구분 (704) */}
                  <select value={it.discount_mode} disabled={locked}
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
                    disabled={locked}
                    onChange={e => {
                      const v = toInt(e.target.value)
                      setItem(i, it.discount_mode === '단가'
                        ? { discount_unit: v, discount_amount: v * it.quantity }
                        : { discount_amount: v })
                    }}
                    title={it.discount_mode === '단가' ? `개당 할인 — 할인액 ${won(it.discount_amount)}원 자동 계산` : '행당 할인 금액'}
                    className={cellCls('sale', { num: true, warn: it.discount_amount > 0 ? 'red' : null, extra: it.discount_amount > 0 ? 'font-semibold' : '' })}
                    placeholder="0" />
                </td>
                <td className="p-0">
                  {/* 택배비(판매) — 매입배송비 있으면 박스당 단가, 0이면 합계 (2026-11-12) */}
                  {it.is_shipping
                    ? <div className="text-xs text-slate-400 text-right">—</div>
                    : <CustomerShipInput it={it} disabled={locked} className={nSale} onChange={patch => setItem(i, patch)} />}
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
                  <input value={it.purchase_vendor_name} disabled={locked}
                    onChange={e => setItem(i, { purchase_vendor_name: e.target.value })}
                    title={it.purchase_vendor_name}
                    className={cellCls('buy')} />
                </td>
                <td className="p-0">
                  <NumInput decimals={2} value={it.purchase_price ? fmtPurchasePrice(it.purchase_price) : ''} disabled={locked}
                    onChange={e => setItem(i, { purchase_price: toPurchasePrice(e.target.value) })} className={nBuy} placeholder="0" />
                  {/* 품목별 매입가 합계 = 매입가 × 수량 (사용자 확정 2026-10-16) */}
                  {it.purchase_price > 0 && it.quantity > 0 && (
                    <div className="text-xs text-slate-500 mt-0.5 tabular-nums">합계 {won(purchaseAmount(it.purchase_price, it.quantity))}</div>
                  )}
                </td>
                <td className="p-0">
                  {/* 매입할인 (708) — 정액(행당) / 개당. 매입합계 · 발주서 금액에 반영 */}
                  <DiscountInput mode={it.purchase_discount_mode} unit={it.purchase_discount_unit} amount={it.purchase_discount}
                    quantity={it.quantity} disabled={locked} className={nBuy} cell="buy"
                    onChange={d => setItem(i, { purchase_discount_mode: d.mode, purchase_discount_unit: d.unit, purchase_discount: d.amount })} />
                </td>
                <td className="p-0">
                  {/* 매입배송비 — 수량 기준 카톤단위/카톤외 자동 구분 (수정 가능, 704 확정) */}
                  <NumInput value={it.purchase_shipping ? won(it.purchase_shipping) : ''} disabled={locked}
                    onChange={e => { const v = toInt(e.target.value); setItem(i, { purchase_shipping: v, ...reshipPatch({ ...it, purchase_shipping: v }) }) }}
                    title={purchaseShippingHint(it) ?? '카톤 정보가 없는 품목 — 직접 입력'}
                    className={nBuy} placeholder="0" />
                  {purchaseShippingHint(it) && (
                    <div className="text-xs text-slate-500 mt-0.5">{purchaseShippingHint(it)!.replace('자동 계산: ', '').replace(' (수정 가능)', '')}</div>
                  )}
                </td>
                <td className="p-0">
                  <div className={calcCls('buy')}>{won(lineCost(it))}</div>
                </td>
                <td className="p-0">
                  {(() => {
                    const total = lineTotal(it)
                    const margin = total - lineCost(it)
                    const pct = total > 0 ? Math.round((margin / total) * 1000) / 10 : null
                    return (
                      <div className={calcCls('result', { tall: true, warn: margin < 0 ? 'red' : null })}>
                        {won(margin)}
                        {/* 마진율(%) 표기 — 실무자 요청 */}
                        {pct !== null && <div className="text-xs font-normal">{pct}%</div>}
                      </div>
                    )
                  })()}
                </td>
                <td className="p-0 text-center align-middle">
                  {!locked && items.length > 1 && (
                    <button type="button" onClick={() => removeRow(it.uid)}
                      className="text-red-400 hover:text-red-600 text-sm"
                      title={it.parent_uid ? '부자재 행 삭제' : '행 삭제 (딸린 부자재 행은 남아 본 상품 행이 됩니다)'}>✕</button>
                  )}
                </td>
              </tr>
              {/* 품목별 상태·기타사항 (509 — 상담정보에서 이동) */}
              <tr>
                <td colSpan={18} className="pb-2 pt-0 px-0">
                  <div className="flex items-center gap-2 pl-4 flex-wrap">
                    {perItemSender && (it.parent_uid
                      ? <span className="text-xs text-slate-600 shrink-0 mr-2">보내는분 — 본 상품과 같음</span>
                      : (<>
                        <span className="text-xs font-bold text-slate-700 shrink-0">보내는분</span>
                        <input value={it.sender_name ?? ''} disabled={locked} list="consult-sender-names"
                          onChange={e => setItem(i, { sender_name: e.target.value })}
                          placeholder={it.is_shipping ? '비우면 명의 · 첫 그룹' : (senderName.trim() ? `${senderName.trim()} (명의)` : '명의 따름')}
                          className={cellCls('item', { short: true, noWidth: true, extra: 'w-48 mr-2' })} />
                      </>))}
                    <span className="text-xs text-slate-600 shrink-0">상태</span>
                    <input value={it.status} disabled={locked}
                      onChange={e => setItem(i, { status: e.target.value })}
                      placeholder="품절·단가변경 등 (품절 상품 선택 시 자동)"
                      className={cellCls('item', { short: true, noWidth: true, warn: it.status ? 'red' : null, extra: 'w-56' })} />
                    {priceChanged(it) && (
                      <span className="inline-block whitespace-nowrap px-1.5 py-0.5 rounded text-xs font-medium bg-amber-100 text-amber-800"
                        title="입력 판매가가 원가표 자동가와 다릅니다 — 저장 시 상태에 병기">단가변경</span>
                    )}
                    <span className="text-xs text-slate-500 shrink-0 ml-2">색상·옵션 등 기타</span>
                    <input value={it.option_note} disabled={locked}
                      onChange={e => setItem(i, { option_note: e.target.value })}
                      placeholder="색상, 각인 문구 등"
                      className={cellCls('item', { short: true, noWidth: true, extra: 'flex-1 min-w-48' })} />
                    <span className="text-xs text-slate-500 shrink-0 ml-2">비고</span>
                    <input value={it.memo} disabled={locked}
                      onChange={e => setItem(i, { memo: e.target.value })}
                      className={cellCls('item', { short: true, noWidth: true, extra: 'flex-1 min-w-40' })} />
                    {!it.is_shipping && !it.parent_uid && (
                      <span className="ml-2"><RosterLineChip roster={roster} line={rosterLines.find(l => l.line_key === it.line_key) ?? null} /></span>
                    )}
                  </div>
                </td>
              </tr>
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
        {perItemSender && (
          <datalist id="consult-sender-names">
            {Array.from(new Set([senderName, ...items.map(x => x.sender_name ?? '')].map(normSender).filter(Boolean))).map(n => <option key={n} value={n} />)}
          </datalist>
        )}
        {!locked && (
          <button type="button"
            onClick={() => setItems(prev => [...prev, { ...emptyItem(nextUid()), order_season: [...prev].reverse().find(x => x.order_season)?.order_season ?? '' }])}
            className="mt-2 px-3.5 py-1.5 border border-dashed border-slate-400 rounded-lg text-xs text-slate-600 hover:border-slate-400">
            + 품목 행 추가
          </button>
        )}
      </div>

      {/* 발송 정보 */}
      <div className="bg-white border border-slate-300 rounded-xl p-4 mt-3">
        <div className="text-sm font-bold text-slate-900 mb-3">
          3. 발송 · 배송 <span className="text-xs font-normal text-slate-500 ml-1">어떻게 보내고 어디로 받는가 — 발주서 · 배송명단으로 흘러감</span>
        </div>
        <div className="grid grid-cols-2 md:grid-cols-6 gap-x-3 gap-y-2.5">
          {/* 보내는분 명의 — 결제에서 발송으로 이동 (실무자 피드백 3, 선물대행배송 다수) */}
          <div>
            <label className={label}>보내는분 명의</label>
            <input value={senderName} disabled={locked} onChange={e => setSenderName(e.target.value)} className={free} />
          </div>
          <div>
            <label className={label}>배송요청일</label>
            <input value={deliveryRequest} disabled={locked} onChange={e => setDeliveryRequest(e.target.value)} className={free} placeholder="예: 9/16" />
          </div>
          <div>
            <label className={label}>인사장·명함</label>
            <input value={greetingCard} disabled={locked} onChange={e => setGreetingCard(e.target.value)} className={free} />
          </div>
          <div>
            <label className={label} title="명단 주소의 수령인에게 확인 전화를 했는지 — 배송지 기재란이 아님 (개별 주문용)">주소확인여부</label>
            <input value={addressChecked} disabled={locked} onChange={e => setAddressChecked(e.target.value)} className={free}
              placeholder="확인 전화 여부 (개별 주문)" />
          </div>
          <div>
            <label className={label}>고객명단수단</label>
            <input value={rosterMethod} disabled={locked} onChange={e => setRosterMethod(e.target.value)} className={free} placeholder="엑셀/문자 등" />
          </div>
          <div className="col-span-2 md:col-span-2">
            <label className={label}>메모 (감사 문구 등)</label>
            <textarea value={memo} rows={2} disabled={locked} onChange={e => setMemo(e.target.value)}
              className={fieldBox({ area: true, extra: 'resize-y' })} />
          </div>
        </div>

        {/* 배송지 (706, 2026-11-06) — 주문서 ShipCard 그대로. 신규만 자동 채움, 수정·복사는 저장값.
            주문 전환 시 여기 값이 주문처 최근 배송지보다 우선 (사용자 확정) */}
        {(() => {
          const c = contacts.find(x => x.contact_id === contactId)
          return (
            <div className="mt-3">
              <ShipCard
                value={ship} onChange={setShip} vendorId={vendorId} contactId={contactId}
                contactName={c ? contactLabel(c.name, c.title) : (managerText.trim() || null)}
                contactPhone={c?.phone ?? (phone || null)}
                autoFill={!isEdit && !copyId}
                applies={needsShip(items.filter(it => it.item_name.trim() && !it.is_shipping && !it.parent_uid).map(it => it.order_kind))}
                disabled={locked}
              />
            </div>
          )
        })()}

        {/* 품목별 배송명단 (712, 2026-12-08) — 품목 줄의 '배송명단' 버튼으로 연다. 저장 전 상담은 상담 저장 때 함께 저장, 상담 복사 시 명단은 복사되지 않는다 */}
        <RosterCard roster={roster} subject={[bankText, branchText].filter(Boolean).join(' ') + ' 상담' || undefined} />

      </div>

      {/* 결제 정보 — 발송 · 배송 아래(2026-12-10 카드 순서 통일) */}
      <div className="bg-white border border-slate-300 rounded-xl p-4 mt-3">
        <div className="text-sm font-bold text-slate-900 mb-3">
          4. 결제 정보 <span className="text-xs font-normal text-slate-500 ml-1">어떻게 결제하는가 — 카드는 매출처 · 고객에 저장된 것을 고름 · 계산서 발행용 포함</span>
        </div>
        <div className="grid grid-cols-2 md:grid-cols-6 gap-x-3 gap-y-2.5">
          <div className="col-span-2">
            <label className={label}>결제 카드 <span className="font-normal text-slate-500">저장된 카드에서 선택 · 비워 둬도 됨</span></label>
            <CardPicker vendorId={vendorId} contactId={contactId} value={cardId} onChange={setCardId} from="consult" disabled={locked} onDefaults={setCardDefaults} />
            {/* 이전 방식(자유 입력 · 암호화)으로 적어 둔 결제정보 — 열람만. (b) 정책: 본인 작성분 또는 결제정보 열람 권한 계정 */}
            {paymentLocked && <div className="text-xs text-slate-500 mt-1">이전에 적어 둔 결제정보가 있습니다 — 열람 권한이 없습니다(본인 작성분 또는 결제정보 열람 권한 계정만)</div>}
            {paymentMasked && (
              <div className="text-xs text-slate-600 mt-1 tabular-nums">
                이전에 적어 둔 결제정보: {paymentRevealed ?? paymentMasked}
                {!paymentRevealed && <button type="button" onClick={revealPayment} className="ml-1.5 text-blue-600 hover:underline">[열람]</button>}
              </div>
            )}
          </div>
          {/* 계산서 발행용 정보 (509 — 실무자 요청) */}
          <div className="col-span-2 md:col-span-1">
            <label className={label}>계산서 이메일</label>
            <input value={invoiceEmail} disabled={locked} onChange={e => setInvoiceEmail(e.target.value)} className={free} placeholder="세금계산서 수신" />
            {emailAuto && invoiceEmail === emailAuto.value && <div className="text-xs text-slate-500 mt-1">{emailAuto.from} — 자동 입력(이번 건만 고쳐 쓸 수 있음)</div>}
          </div>
          <div>
            <label className={label}>팩스</label>
            <input value={fax} disabled={locked} onChange={e => setFax(e.target.value)} className={free} placeholder="02-" />
          </div>
          <div>
            <label className={label}>사업자등록번호</label>
            <input value={bizNumber} disabled={locked} onChange={e => setBizNumber(e.target.value)} className={free} placeholder="000-00-00000" />
          </div>
          <div>
            <label className={label}>대표자명</label>
            <input value={ceoName} disabled={locked} onChange={e => setCeoName(e.target.value)} className={free} />
          </div>
        </div>
        {/* 보내는분 그룹별 결제 정보 (713) — 기본은 위 공통 값, 그룹만 다를 때 따로 적는다. 주문서에 미리 채워진다 */}
        {multiGroup && (
          <div className="mt-3 pt-3 border-t border-slate-200">
            <div className="text-sm font-bold text-slate-900 mb-2">
              보내는분 그룹별 결제 정보 <span className="text-xs font-normal text-slate-600 ml-1">기본은 위 공통 값 — 결제 카드 · 계산서 이메일이 다른 그룹만 따로 적습니다(사업자등록번호 · 대표자명 · 팩스는 공통)</span>
            </div>
            <div className="flex flex-col gap-2">
              {sGroups.map(g => {
                const e = entryOf(g.sender)
                return (
                  <div key={g.sender} className="px-3 py-2 rounded-lg border border-slate-300">
                    <div className="flex items-center gap-3 flex-wrap">
                      <span className="inline-block px-2 py-0.5 rounded-full border border-slate-400 bg-slate-50 text-xs font-bold text-slate-900">{senderLabel(g.sender)} · {won(g.total)}원</span>
                      <label className="inline-flex items-center gap-2 text-sm text-slate-900">
                        <input type="checkbox" checked={!!e?.own} disabled={locked}
                          onChange={ev => setEntry(g.sender, ev.target.checked ? { own: true, card_id: null, invoice_email: invoiceEmail.trim() || null } : { own: false, card_id: null, invoice_email: null })} />
                        이 그룹은 결제 정보 따로
                      </label>
                      {!e?.own && <span className="text-xs text-slate-600">공통 값 사용 — 계산서 이메일 {invoiceEmail.trim() || '없음'}{cardId ? ' · 위 결제 카드' : ' · 결제 카드 없음'}</span>}
                    </div>
                    {e?.own && (
                      <div className="mt-2 grid grid-cols-1 md:grid-cols-2 gap-3">
                        <div>
                          <label className={label}>결제 카드 <span className="font-normal text-slate-500">이 그룹만 · 비워 둬도 됨</span></label>
                          <CardPicker vendorId={vendorId} contactId={contactId} value={e.card_id} onChange={id => setEntry(g.sender, { card_id: id })} from="consult" disabled={locked} />
                        </div>
                        <div>
                          <label className={label}>계산서 이메일 <span className="font-normal text-slate-500">이 그룹만</span></label>
                          <input value={e.invoice_email ?? ''} disabled={locked} onChange={ev => setEntry(g.sender, { invoice_email: ev.target.value || null })} className={free} placeholder="세금계산서 수신" />
                        </div>
                      </div>
                    )}
                  </div>
                )
              })}
            </div>
          </div>
        )}
      </div>

      {/* 요청 · 저장 — 주문 진행 요청 → 결제 진행 요청 → 버튼 (카드 순서 통일 2026-12-10: 1 주문처 → 2 품목 → 3 발송 · 배송 → 4 결제) */}
      <div className="mt-1">
        {/* 주문 진행 요청 (705, 2026-11-05) — 상담만 하고 주문 입력은 다른 직원에게. 비우면 내가 직접 진행 */}
        {!locked && !reqExists && (() => {
          const picked = employees.find(e => e.id === reqAssignee)
          const ptBlock = !!reqAssignee && (!vendorId || !contactId)   // 마스터 미연결이면 누구에게도 요청 불가 (2026-11-19, 서버 lib/order-request.ts와 같은 규칙)
          return (
            <div className="mt-4 p-3 rounded-lg border border-blue-200 bg-blue-50/40">
              <div className="text-sm font-bold text-slate-900 mb-2">
                주문 진행 요청 <span className="text-xs font-normal text-slate-600 ml-1">상담만 하고 주문 입력은 다른 직원에게 맡길 때 · 비워두면 내가 직접 진행</span>
              </div>
              <div className="flex gap-3 flex-wrap items-start">
                <div className="w-full md:w-[28rem]">
                  <label className={label}>주문 진행 담당 <span className="font-normal text-slate-600">— 요청 대기 · 진행 중 주문(발주 미완료) 수</span></label>
                  <StaffPickList employees={employees} value={reqAssignee} onChange={setReqAssignee}
                    workload={workload} noneLabel="요청 안 함 (내가 진행)" />
                </div>
                <div className="flex-1 min-w-[16rem]">
                  <label className={label}>요청 메모 (선택)</label>
                  <input value={reqMemo} onChange={e => setReqMemo(e.target.value)} disabled={!reqAssignee}
                    placeholder="예: 11/10 출고 맞춰서 발주까지 부탁해요"
                    className={fieldCls('free')} />
                </div>
              </div>
              {ptBlock && (
                <div className="mt-2 text-xs px-3 py-1.5 rounded-lg bg-amber-50 border border-amber-200 text-amber-800">
                  이 상담은 주문처 · 담당자가 마스터에 연결되지 않았습니다. 요청받은 직원은 상담을 고칠 수 없어 주문서로 전환하지 못합니다 —
                  위에서 지점 · 담당자를 마스터에서 고르거나 &lsquo;매출처 마스터 등록&rsquo;으로 등록한 뒤 저장하면 요청됩니다.
                </div>
              )}
              {reqAssignee && !ptBlock && (
                <div className="mt-1.5 text-xs text-slate-600">저장하면 {picked?.name ?? ''}님에게 알림(PC 알림 포함)이 갑니다. 그 직원은 이 상담을 열람 · 주문 전환만 할 수 있습니다.</div>
              )}
            </div>
          )
        })()}

        {/* 결제 진행 요청 (713, 2026-12-10) — 여기서 정해 두면 주문서에 미리 채워지고, 주문서를 저장하는 순간 그 주문으로 나간다 */}
        {!locked && (
          <div className="mt-3 p-3 rounded-lg border border-amber-200 bg-amber-50/40">
            <div className="text-sm font-bold text-slate-900 mb-1">
              결제 진행 요청 <span className="text-xs font-normal text-slate-600 ml-1">결제를 다른 직원에게 맡길 때 — 주문서를 저장하는 순간 그 주문으로 요청이 나갑니다 · 비워 두고 주문서에서 정해도 됩니다</span>
            </div>
            <div className="flex flex-col gap-3 mt-2">
              {sGroups.map(g => {
                const e = entryOf(g.sender)
                return (
                  <div key={g.sender} className={multiGroup ? 'px-3 py-2 rounded-lg border border-slate-300 bg-white' : ''}>
                    <PayRequestBox value={e?.pay_request ?? null} onChange={v => setEntry(g.sender, { pay_request: v })}
                      staff={employees} hasCard={!!(e?.own ? e.card_id : cardId)} total={g.total}
                      title={multiGroup ? `${senderLabel(g.sender)} 그룹 — 결제 진행 요청` : '결제 진행 요청 보내기'}
                      hint={multiGroup ? `${won(g.total)}원` : undefined}
                      offHint="비워 둠 — 주문서에서 정하거나, 주문 상세에서 나중에 보낼 수 있습니다" />
                  </div>
                )
              })}
            </div>
            {anyPayRequest && (
              <div className="mt-2 text-xs text-slate-700">
                카드 · 계산서 이메일은 위 결제 정보 칸의 값을 씁니다. 결제 진행 요청을 정해 두면 &lsquo;저장&rsquo;만은 할 수 없습니다 —
                &lsquo;저장 후 주문서로 전환&rsquo;하거나 주문 진행 요청으로 맡겨 주세요(그 직원이 주문서를 저장할 때 요청이 나갑니다).
              </div>
            )}
          </div>
        )}

        {/* 읽기 전용(요청받은 직원 · 전환 뒤)에서 보는 결제 진행 요청 — 보내는분이 하나인 상담. 둘 이상이면 위 '보내는분별 주문서' 안내에 그룹별로 보인다 */}
        {locked && isEdit && groupState && !groupState.multi && (() => {
          const e = groupState.groups[0]?.entry
          if (!e?.pay_request && !e?.sent) return null
          return (
            <div className="mt-3 px-3 py-2 rounded-lg border border-amber-200 bg-amber-50/40 text-sm text-slate-900">
              <b>결제 진행 요청</b>{' '}
              {e.sent
                ? <a href={`/me/requests/${e.sent.request_id}`} className="text-blue-700 hover:underline">보냄 — 업무 요청 보기</a>
                : e.pay_request && <span>대기 — {payPresetLine(e.pay_request, id => payNames[id])}{e.pay_request.set_by_name ? ` (정한 사람 ${e.pay_request.set_by_name})` : ''}
                    <span className="block text-xs text-slate-600">{converted ? '주문서에서 보내지 않았습니다 — 필요하면 주문 상세에서 보내세요.' : '주문서에 미리 채워지고, 주문서를 저장할 때 나갑니다.'}</span></span>}
            </div>
          )
        })()}

        <div className="flex items-center justify-between mt-4 flex-wrap gap-3">
          <span className="text-xs text-slate-500">
            저장 시 업무일지에 자동 기재됩니다
          </span>
          {!locked && (
            <span className="flex gap-2">
              <button disabled={saving || (anyPayRequest && !reqExists && !reqAssignee)} onClick={() => save(false)}
                title={anyPayRequest && !reqExists && !reqAssignee ? '결제 진행 요청을 정해 두면 저장만은 할 수 없습니다 — 주문서로 전환하거나 주문 진행 요청으로 맡겨 주세요' : undefined}
                className={btnCls('secondary', 'md')}>저장</button>
              {/* (b) 정책: 지점·담당자 마스터 연결이 끝난 상담만 주문 전환 */}
              <button disabled={saving || !vendorId || !contactId} onClick={() => save(true)}
                title={!vendorId || !contactId
                  ? '마스터 미연결 상담은 전환할 수 없습니다 — 위의 매출처 마스터 등록 또는 마스터 선택 후 전환해주세요'
                  : undefined}
                className="px-5 py-2 bg-blue-700 text-white rounded-lg text-sm font-semibold disabled:opacity-50">
                {saving ? '저장 중...' : multiGroup ? `저장 후 주문서로 전환 (${sGroups.length}건)` : '저장 후 주문서로 전환'}
              </button>
            </span>
          )}
          {/* 요청받은 직원 (읽기 전용) — 저장 없이 바로 전환 */}
          {locked && !converted && (
            <span className="flex gap-2">
              {status === '진행중' && !deleted && (
                <button disabled={!vendorId || !contactId} onClick={() => router.push(multiGroup ? `/orders/consultations/${consultId}/split` : `/orders/new?consult=${consultId}`)}
                  title={!vendorId || !contactId ? '마스터 미연결 상담은 전환할 수 없습니다 — 요청한 직원에게 연결을 부탁하세요' : undefined}
                  className="px-5 py-2 bg-blue-700 text-white rounded-lg text-sm font-semibold disabled:opacity-50">{multiGroup ? '보내는분별 주문서 작성' : '주문서로 전환'}</button>
              )}
              <button onClick={() => router.push('/orders/consultations')}
                className={btnCls('secondary', 'md')}>목록으로</button>
            </span>
          )}
          {converted && (
            <span className="flex gap-2">
              <button onClick={() => router.push(multiGroup ? `/orders/consultations/${consultId}/split` : `/orders/new?consult=${consultId}`)}
                className="px-4 py-2 border border-blue-200 text-blue-700 rounded-lg text-sm">{multiGroup ? '보내는분별 주문서 화면' : '주문서로 추가 전환 (분할 주문)'}</button>
              <button onClick={() => router.push('/orders/consultations')}
                className={btnCls('secondary', 'md')}>목록으로</button>
            </span>
          )}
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
