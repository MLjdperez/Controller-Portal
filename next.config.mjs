/** @type {import('next').NextConfig} */
const nextConfig = {
  reactStrictMode: true,
  poweredByHeader: false,
  // Uploads go through server actions: trial balances (parser caps files at 10 MB) and the ADP exports, which
  // arrive together as one census plus several timecard files of 1–2 MB each.
  experimental: { serverActions: { bodySizeLimit: '30mb' } },
  // The Snowflake driver loads native and optional modules at runtime; bundling it breaks them.
  serverExternalPackages: ['snowflake-sdk'],
  async headers() {
    return [{
      source: '/:path*',
      headers: [
        { key: 'X-Frame-Options', value: 'DENY' },
        { key: 'X-Content-Type-Options', value: 'nosniff' },
        { key: 'Referrer-Policy', value: 'strict-origin-when-cross-origin' },
      ],
    }];
  },
};
export default nextConfig;
