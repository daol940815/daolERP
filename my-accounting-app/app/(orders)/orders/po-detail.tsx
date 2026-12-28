'use client'

import { Fragment, useEffect, useState } from 'react'
import { SHIP_KINDS, hasShip } from '@/lib/ship-address'
import {
  COMPANY_NAME, PO_COLORS, PO_HEADERS, PO_NUM_COLS, ROSTER_HEADERS, ROSTER_PREVIEW_ROWS,
  poFormInfo, poFormItemRows, poRosterRows, type PoExcelData,
} from '@/lib/po-form'

// 발주서 미리보기 — 엑셀에 찍히는 실제 양식(2026-08-24 개정: 발주서+배송명단
// 2시트)을 그대로 재현. 값·순서·색은 lib/po-form.ts 공용 정의를 써서 엑셀
// 출력과 항상 동일하다. 주문 상세 발주 섹션·발송 페이지·발주서 이력 공용.

interface Data {
  form: PoExcelData
  items: { order_item_id: string | null; order_item_canceled?: boolean }[]
  po: { status: string; email_to: string | null }
}

const won = (n: number) => (n ?? 0).toLocaleString('ko-KR')
const hex = (c: string) => `#${c}`

export default function PoDetail({ poId }: { poId: string }) {
  const [data, setData] = useState<Data | null>(null)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    let alive = true
    fetch(`/api/orders-portal/purchase-orders/${poId}`)
      .then(async res => {
        const json = await res.json()
        if (!alive) return
        if (!res.ok) setError(json.error ?? '조회 실패')
        else setData(json)
      })
      .catch(() => { if (alive) setError('조회 실패') })
    return () => { alive = false }
  }, [poId])

  if (error) return <div className="px-3 py-2 text-xs text-red-600">{error}</div>
  if (!data?.form) return <div className="px-3 py-2 text-xs text-slate-500">발주서 내용을 불러오는 중...</div>

  const form = data.form
  const info = poFormInfo(form)
  const rows = poFormItemRows(form)
  const rosterAll = poRosterRows(form)
  const roster = rosterAll.slice(0, ROSTER_PREVIEW_ROWS)   // 미리보기 20행 + "외 N행" (707) — 엑셀에는 전부
  const rosterLinked = (form.roster_rows ?? []).length
  // 주문 수정으로 바뀌거나 빠진 품목 — 링크 NULL 또는 취소된 품목 행을 가리킴 (유효 발주서만)
  const broken = data.po?.status === 'active'
    ? (data.items ?? []).filter(it => !it.order_item_id || it.order_item_canceled).length
    : 0
  const cellBorder = { border: '1px solid #cbd5e1' }
  const infoRows = [info.slice(0, 3), info.slice(3, 6), info.slice(6, 9)]

  return (
    <div>
      {/* 시트1: 발주서 (명세) */}
      <div className="overflow-x-auto">
        <div className="min-w-[640px] max-w-3xl bg-white border border-slate-400 rounded-lg p-3 shadow-sm">
          <div className="text-center text-lg font-extrabold py-1.5 tracking-tight"
            style={{ color: hex(PO_COLORS.title) }}>
            {COMPANY_NAME} 발주서
          </div>

          {/* 헤더 정보 3행 — 발주번호 맨 위, 출고요청일 라벨 강조 */}
          <table className="w-full border-collapse text-xs">
            <tbody>
              {infoRows.map((cells, ri) => (
                <tr key={ri}>
                  {cells.map(c => (
                    <Fragment key={c.label}>
                      <td className="px-2 py-1.5 text-center font-semibold"
                        style={{
                          ...cellBorder,
                          background: hex(c.accent ? PO_COLORS.accentBg : PO_COLORS.labelBg),
                          color: hex(c.accent ? PO_COLORS.accentInk : PO_COLORS.label),
                          width: '13%',
                        }}>
                        {c.label}
                      </td>
                      <td className={`px-2 py-1.5 text-center ${c.bold ? 'font-semibold' : ''}`}
                        style={{ ...cellBorder, color: hex(PO_COLORS.ink), width: '20.3%' }}>
                        {c.value ?? ''}
                      </td>
                    </Fragment>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>

          {/* 품목 표 6열 (배송구분 열 없음 — 비고 통일), 택배비는 별도 행 */}
          <table className="w-full border-collapse text-xs mt-1.5">
            <thead>
              <tr>
                {PO_HEADERS.map(label => (
                  <th key={label} className="px-1.5 py-1.5 font-semibold whitespace-nowrap"
                    style={{ ...cellBorder, background: hex(PO_COLORS.itemHeadBg), color: hex(PO_COLORS.itemHeadInk) }}>
                    {label}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {rows.map((values, ri) => (
                <tr key={ri}>
                  {values.map((v, ci) => (
                    <td key={ci}
                      className={`px-1.5 py-1.5 text-center align-middle ${PO_NUM_COLS.has(ci) ? 'tabular-nums' : ''}`}
                      style={{
                        ...cellBorder,
                        // 수량 빨강·비고 파랑 (원본 관례)
                        color: hex(ci === 2 ? PO_COLORS.qtyInk : ci === 5 ? PO_COLORS.noteInk : PO_COLORS.ink),
                      }}>
                      {(ci === 3 || ci === 4) && v !== '' ? won(Number(v)) : v}
                    </td>
                  ))}
                </tr>
              ))}
              <tr>
                <td colSpan={5} className="px-2 py-1.5 text-center font-semibold"
                  style={{ ...cellBorder, background: hex(PO_COLORS.labelBg), color: hex(PO_COLORS.label) }}>
                  합계금액(vat포함)
                </td>
                <td className="px-2 py-1.5 text-center font-bold tabular-nums"
                  style={{ ...cellBorder, background: hex(PO_COLORS.totalBg), color: hex(PO_COLORS.totalInk) }}>
                  {won(form.total_amount)}
                </td>
              </tr>
            </tbody>
          </table>
        </div>
      </div>

      {/* 시트2: 배송명단 */}
      <div className="overflow-x-auto mt-2">
        <div className="min-w-[860px] bg-white border border-slate-400 rounded-lg p-3 shadow-sm">
          <div className="text-xs font-bold text-slate-800 mb-1.5">
            배송명단 (시트 2)
            <span className="font-normal text-slate-500 ml-1.5">{rosterAll.length}행{rosterLinked ? ` · 개별 배송 명단 ${rosterLinked}행 연결` : ''}</span>
          </div>
          <table className="w-full border-collapse text-xs">
            <thead>
              <tr>
                {ROSTER_HEADERS.map(label => (
                  <th key={label} className="px-1.5 py-1.5 font-semibold whitespace-nowrap"
                    style={{ ...cellBorder, background: hex(PO_COLORS.labelBg), color: hex(PO_COLORS.label) }}>
                    {label}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {roster.map((values, ri) => (
                <tr key={ri}>
                  {values.map((v, ci) => (
                    <td key={ci}
                      className={`px-1.5 py-1.5 align-middle ${ci === 4 || ci === 8 ? 'text-left' : 'text-center'}`}
                      style={{ ...cellBorder, color: hex(PO_COLORS.ink) }}>
                      {v}
                    </td>
                  ))}
                </tr>
              ))}
              {rosterAll.length > roster.length && (
                <tr>
                  <td colSpan={ROSTER_HEADERS.length} className="px-2 py-1.5 text-center text-slate-500" style={cellBorder}>
                    … 외 {rosterAll.length - roster.length}행 — 엑셀 시트에는 전부 들어갑니다
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </div>

      <div className="mt-1.5 space-y-0.5 text-xs text-slate-500">
        <div>
          엑셀 다운로드·메일 첨부와 동일한 내용입니다. 지점·샘플 품목은 주문 배송지가 자동으로 들어가고,
          개별 배송 품목은 주문의 배송명단(수령인별 행)이 연결되어 있으면 그 행으로 펼쳐집니다 — 없으면 다운로드 후 수기로 보완합니다.
          우편번호는 시트에 넣지 않습니다(주소 + 상세주소만).
        </div>
        {/* 배송비 이중 기재 의심 — 상품 행 매입배송비(택배비 행)와 배송비 성격의 비용 품목이 함께 있음. 막지 않고 안내만 */}
        {form.items.some(it => it.role === 'fee' && /배송|택배/.test(it.item_name ?? ''))
          && form.items.some(it => it.role !== 'fee' && (it.purchase_shipping ?? 0) > 0) && (
          <div className="text-amber-700">
            배송비가 이중으로 잡혔을 수 있습니다 — 상품 행의 매입배송비(택배비 행)와 배송비 품목이 함께 들어 있습니다. 둘 중 하나만 맞으면 주문을 고쳐주세요.
          </div>
        )}
        {form.items.some(it => it.role === 'fee' || it.role === 'addon') && (
          <div>비용 품목(배송비 · 퀵비 등)과 부가상품(쇼핑백 등)은 품목 표에만 있고 배송명단에는 넣지 않습니다.</div>
        )}
        {form.ship && !hasShip(form.ship) && form.items.some(it => SHIP_KINDS.has(it.order_kind ?? '지점')) && (
          <div className="text-amber-700">
            배송지 미입력 — 주문서에 배송지가 없어 배송명단 주소가 비어서 나갑니다. 주문 상세에서 입력(당일 수정 · 익일 취소 · 재등록)하거나 다운로드 후 수기로 채우세요.
          </div>
        )}
        {form.items.some(it => it.role !== 'fee' && it.role !== 'addon' && !SHIP_KINDS.has(it.order_kind ?? '지점')) && !rosterLinked && (
          <div className="text-amber-700">
            개별 배송 품목이 있는데 연결된 배송명단이 없습니다 — 주문 상세의 배송명단에 표준 양식 엑셀을 올리면 수령인별 행이 자동으로 들어갑니다. 지금은 수령인 · 주소를 수기로 채워야 합니다.
          </div>
        )}
        {data.po?.email_to && <div>받는 이메일: <span className="text-slate-700">{data.po.email_to}</span></div>}
        {broken > 0 && (
          <div className="text-red-500">
            발주 뒤 주문에서 바뀌거나 빠진 품목 {broken}건 — 이 발주서는 발주 시점 내용 그대로이고, 바뀐 품목은 주문에서 미발주로 표시됩니다. &lsquo;수정 내용 반영&rsquo;으로 발주서를 고친 내용으로 바꾼 뒤 업체에 다시 보내세요(메일 재발송). 전화 · 카톡으로 이미 알렸으면 반영 뒤 &lsquo;수동 발송 기록&rsquo;을 남기면 됩니다.
          </div>
        )}
      </div>
    </div>
  )
}
