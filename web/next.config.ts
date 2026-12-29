import type { NextConfig } from "next";

const apiInternalUrl = process.env.API_INTERNAL_URL ?? "http://localhost:4000";
const chatInternalUrl = process.env.CHAT_INTERNAL_URL || apiInternalUrl;

const nextConfig: NextConfig = {
  output: "standalone",
  async rewrites() {
    return [
      {
        source: "/api/conversations",
        destination: `${chatInternalUrl}/api/conversations`,
      },
      {
        source: "/api/conversations/:path*",
        destination: `${chatInternalUrl}/api/conversations/:path*`,
      },
      {
        source: "/api/:path*",
        destination: `${apiInternalUrl}/api/:path*`,
      },
    ];
  },
};

export default nextConfig;
