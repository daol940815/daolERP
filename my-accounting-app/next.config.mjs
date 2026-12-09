/** @type {import('next').NextConfig} */
const nextConfig = {
  experimental: {
    // 거래명세서 PDF 글꼴(assets/fonts) — 서버 함수가 fs로 읽으므로 배포 묶음에 함께 넣는다 (2026-12-07)
    outputFileTracingIncludes: {
      '/api/orders-portal/orders/**': ['./assets/fonts/**'],
    },
  },
};

export default nextConfig;
