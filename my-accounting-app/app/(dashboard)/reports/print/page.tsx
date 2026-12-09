import { redirect } from 'next/navigation'

// 옛 주소(보고자료 출력, 2026-12-09) — 보고자료 › 매출정산으로
export default function ReportPrintIndex() {
  redirect('/reports/print/sales')
}
