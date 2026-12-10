// 일일 매출정산 — ERP 이전 월별 실적 고정값 (보고자료 출력 트랙, docs/report-print-track.md — 2026-12-10 사용자 결정)
//
// 현 ERP에는 2026-10 이전 주문이 없다(2026-10-30 전량 삭제 후 새로 시작). 년정산 표의 지난 달은 옛 엑셀
// 「매입매출현황표」(_2026년_12월.xlsx 총괄표)의 월 합계를 그대로 쓴다. 고정값이 있는 달은 ERP 계산 대신 이 값을 쓴다.
// 26년 11월부터는 ERP 계산(사용자 결정 — 11월은 고정하지 않음). 숫자를 고치려면 이 파일만 고치고 배포한다.

export const FIXED_MONTHLY: Record<number, Record<number, { sales: number; cost: number }>> = {
  2025: {
    1: { sales: 924393900, cost: 710184871 },
    2: { sales: 179153695, cost: 153663503 },
    3: { sales: 162623300, cost: 130596359 },
    4: { sales: 202187245, cost: 162452508 },
    5: { sales: 209066838, cost: 164535190 },
    6: { sales: 164075010, cost: 131851857 },
    7: { sales: 171675220, cost: 136304369 },
    8: { sales: 227499460, cost: 181834180 },
    9: { sales: 1051799200, cost: 818652453 },
    10: { sales: 203564344, cost: 170434158 },
    11: { sales: 273913470, cost: 222437554 },
    12: { sales: 383542640, cost: 311973436 },
  },
  2026: {
    1: { sales: 377926161, cost: 281356247 },
    2: { sales: 661326150, cost: 513473113 },
    3: { sales: 234617200, cost: 193418273 },
    4: { sales: 199354220, cost: 163238643 },
    5: { sales: 203727910, cost: 168632301 },
    6: { sales: 219280420, cost: 181940760 },
    7: { sales: 189319200, cost: 152164127 },
    8: { sales: 191747000, cost: 156671017 },
    9: { sales: 1058991370, cost: 844055565 },
    10: { sales: 384591750, cost: 302953489 },
  },
}

export const fixedMonth = (year: number, month: number) => FIXED_MONTHLY[year]?.[month] ?? null
