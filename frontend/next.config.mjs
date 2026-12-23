/** @type {import('next').NextConfig} */
const nextConfig = {
  ...(process.env.NEXT_STANDALONE === '1' && { output: 'standalone' }),
  poweredByHeader: false,
  reactStrictMode: true,
};

export default nextConfig;
