// 원가표 업로드 확인 창의 매입처 선택 (화면 · 서버 공용 형식, 2026-12-29)
export type ImportVendorChoiceKind = 'partner' | 'retail' | 'use' | 'later'
export interface ImportVendorChoice { k: ImportVendorChoiceKind; t?: string }   // t = 기존 매입처 쓰기에서 고른 이름

export interface ImportNewVendor {
  name: string
  count: number              // 이 이름이 적힌 품목 수
  contact: string | null     // 엑셀에 적힌 담당자 / 연락처 / 이메일
  similar: string[]          // 목록에 있는 비슷한 매입처
  others: string[]           // 이름이 겹치는 다른 거래처(매출처 등) — 참고 표시
  note: string | null        // 이미 있는 거래처에 연결되는 경우
  blocked: string | null     // 등록할 수 없는 이유
}
