// 거래명세서 발행 서버 공용 (520) — 작업 중 내용 · 발송 기록 · 파일 응답
import { NextResponse } from 'next/server'
import type { SupabaseClient } from '@supabase/supabase-js'
import { buildStatementExcel, statementFileName } from '@/lib/trade-statement'
import { toStatementData, type StatementBase } from '@/lib/statement-base'
import type { StatementLine } from '@/lib/statement-adjust'

export const STATEMENT_520_HINT = '520 마이그레이션(거래명세서 발행)이 아직 적용되지 않았습니다. SQL 편집기에서 520_trade_statements.sql을 실행해주세요.'
export const isMissing520 = (msg: string | undefined | null) => !!msg && /erp_trade_statement|relation .* does not exist/i.test(msg)

export async function loadDraft(admin: SupabaseClient, orderId: string): Promise<{ lines: StatementLine[] | null; updated_at: string | null; pending: boolean }> {
  const { data, error } = await admin.from('erp_trade_statement_drafts').select('lines, updated_at').eq('order_id', orderId).maybeSingle()
  if (error) return { lines: null, updated_at: null, pending: isMissing520(error.message) }
  return { lines: (data?.lines as StatementLine[] | undefined) ?? null, updated_at: (data?.updated_at as string | undefined) ?? null, pending: false }
}

// 파일 형식 (2026-12-07 사용자 결정 — PDF는 서버에서 직접 그린다, lib/trade-statement-pdf.ts)
export type StatementFormat = 'xlsx' | 'pdf'
export const isStatementFormat = (v: unknown): v is StatementFormat => v === 'xlsx' || v === 'pdf'

export async function statementFile(base: StatementBase, lines: StatementLine[], format: StatementFormat = 'xlsx'): Promise<{ buf: Buffer; filename: string }> {
  const data = toStatementData(base, lines)
  const xlsxName = statementFileName(data)
  if (format === 'pdf') {
    const { buildStatementPdf, statementPdfFileName } = await import('@/lib/trade-statement-pdf')
    return { buf: await buildStatementPdf(data), filename: statementPdfFileName(xlsxName) }
  }
  return { buf: await buildStatementExcel(data), filename: xlsxName }
}

export function fileResponse(buf: Buffer, filename: string) {
  return new NextResponse(new Uint8Array(buf), {
    headers: {
      'Content-Type': /\.pdf$/i.test(filename) ? 'application/pdf' : 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      'Content-Disposition': `attachment; filename*=UTF-8''${encodeURIComponent(filename)}`,
    },
  })
}

/** 주문 그대로인지 — 품명 · 수량 · 단가 · 금액 · 비고가 기본 줄과 모두 같으면 false */
export function isAdjusted(base: StatementLine[], lines: StatementLine[]): boolean {
  if (base.length !== lines.length) return true
  return lines.some((l, i) => {
    const b = base[i]
    return l.item_name !== b.item_name || l.quantity !== b.quantity || Math.abs(l.amount - b.amount) > 0.5
      || Math.abs(l.unit_price - b.unit_price) > 0.001 || (l.memo ?? '') !== (b.memo ?? '')
      || (l.tax === 'exempt') !== (b.tax === 'exempt')
  })
}
