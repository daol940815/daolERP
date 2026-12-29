// 조회 구간별 시간 측정 (2026-12-29 — 주문내역 속도 개선 1단계, docs/order-system-track.md)
// 응답 헤더 Server-Timing 으로만 내보낸다(브라우저 개발자 도구 › 네트워크 › 타이밍). 조회 결과는 바꾸지 않는다.
// 이름은 영문 토큰만 — HTTP 헤더에 한글을 넣으면 응답이 깨진다.

export interface StageMark { name: string; ms: number }

export function stageTimer() {
  const t0 = performance.now()
  const marks: StageMark[] = []
  return {
    marks,
    /** 구간 하나를 재며 실행 — 동시에 도는 구간은 각각의 걸린 시간이 따로 남는다 */
    async run<T>(name: string, fn: () => Promise<T> | PromiseLike<T>): Promise<T> {
      const s = performance.now()
      try { return await fn() } finally { marks.push({ name, ms: performance.now() - s }) }
    },
    total: () => performance.now() - t0,
  }
}

/** Server-Timing 헤더 값 — sum = 구간 시간의 합(차례로 돌았다면 걸렸을 시간), total = 실제 걸린 시간 */
export function serverTimingHeader(marks: StageMark[], totalMs: number): string {
  const r = (n: number) => Math.round(n * 10) / 10
  // po_* 는 po 안쪽의 세부 시간(po 에 이미 들어 있다) — 합계에는 넣지 않는다
  const sum = marks.filter(m => !m.name.startsWith('po_')).reduce((s, m) => s + m.ms, 0)
  return [...marks.map(m => `${m.name};dur=${r(m.ms)}`), `sum;dur=${r(sum)}`, `total;dur=${r(totalMs)}`].join(', ')
}
