import { NextRequest } from 'next/server'
import { createAdminClient } from '@/lib/supabase-server'
import { listBankBranches } from '@/lib/bank-branches'
import * as XLSX from 'xlsx'

export const dynamic = 'force-dynamic'
export const maxDuration = 120

// 은행 점포 엑셀 (2026-12-31 사용자 요청 — 카드 상태별로 받기). 권한: 거래처 관리(customers) 조회.
// GET ?status=all|unlinked|linked|missing&group=&sido=&sigungu=&q=  — 화면에서 고른 카드 · 은행 · 지역 · 검색 조건 그대로, 줄 수 제한 없이.
// 화면 목록과 같은 함수(listBankBranches)로 읽는다 — 화면에 보이는 것과 엑셀이 다르지 않게.
const STATUS_LABEL = { all: '전체', linked: '매출처있음', unlinked: '미거래', missing: '점포목록에없음' } as const
type Status = keyof typeof STATUS_LABEL

export async function GET(req: NextRequest) {
  const sp = new URL(req.url).searchParams
  const st = sp.get('status')
  const status: Status = st === 'unlinked' || st === 'linked' || st === 'missing' ? st : 'all'
  const admin = createAdminClient()
  const r = await listBankBranches(admin, {
    group: sp.get('group') || null, sido: sp.get('sido') || null, sigungu: sp.get('sigungu') || null, q: sp.get('q') || null,
    status, offset: 0, limit: 100000,
  })

  const wb = XLSX.utils.book_new()
  if (status === 'missing') {
    const out = (r.missing_rows ?? []).map(m => ({ '은행': m.group_name, '매출처': m.name }))
    const ws = XLSX.utils.json_to_sheet(out.length ? out : [{ '은행': '', '매출처': '' }])
    ws['!cols'] = [{ wch: 16 }, { wch: 36 }]
    XLSX.utils.book_append_sheet(wb, ws, '점포 목록에 없음')
  } else {
    const out = r.rows.map(b => ({
      '은행': b.group_name,
      '점포(은행연합회)': b.branch_name,
      '매출처 등록 이름': b.display_name,
      '시도': b.sido ?? '',
      '시군구': b.sigungu ?? '',
      '주소': b.address ?? '',
      '전화': b.phone ?? '',
      '상태': b.vendor_id ? '매출처 있음' : '미거래',
      '매출처': b.vendor_name ?? '',
      '매출처 활성': b.vendor_id ? (b.vendor_active === false ? '비활성' : '활성') : '',
      '담당직원': b.staff ?? '',
      '기준월': r.base_month ?? '',
    }))
    const ws = XLSX.utils.json_to_sheet(out.length ? out : [{ '은행': '' }])
    ws['!cols'] = [{ wch: 14 }, { wch: 22 }, { wch: 22 }, { wch: 8 }, { wch: 10 }, { wch: 44 }, { wch: 15 }, { wch: 11 }, { wch: 28 }, { wch: 10 }, { wch: 10 }, { wch: 9 }]
    XLSX.utils.book_append_sheet(wb, ws, `은행 점포(${STATUS_LABEL[status]})`)
  }
  const buf = XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' }) as Uint8Array
  const parts = ['은행점포', STATUS_LABEL[status], sp.get('group') || '', sp.get('sido') || '', sp.get('sigungu') || ''].filter(Boolean)
  const fname = `${parts.join('_')}_${new Date().toISOString().slice(0, 10)}.xlsx`
  return new Response(buf.buffer as ArrayBuffer, {
    headers: {
      'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      'Content-Disposition': `attachment; filename*=UTF-8''${encodeURIComponent(fname)}`,
    },
  })
}
