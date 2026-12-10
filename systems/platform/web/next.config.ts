import path from "node:path";
import type { NextConfig } from "next";

const repositoryRoot = path.resolve(__dirname, "../../..");

const nextConfig: NextConfig = {
  output: "standalone",
  outputFileTracingRoot: repositoryRoot,
  reactStrictMode: true,
  allowedDevOrigins: ["127.0.0.1"],
  rewrites() {
    const apiInternalUrl =
      process.env.API_INTERNAL_URL ??
      process.env.NEXT_PUBLIC_API_URL ??
      "http://127.0.0.1:4000";
    const target = apiInternalUrl.replace(/\/+$/, "");
    return {
      // Run before filesystem routes so /api/* is served by the NestJS API
      // instead of the legacy Next.js route handlers. Cross-origin proxy
      // preserves cookies, status codes, error bodies and NDJSON streaming.
      beforeFiles: [
        { source: "/api", destination: `${target}/api` },
        { source: "/api/:path*", destination: `${target}/api/:path*` },
      ],
      afterFiles: [],
      fallback: [],
    };
  },
  turbopack: {
    root: repositoryRoot,
  },
  typescript: {
    tsconfigPath: process.env.NODE_ENV === "production" ? "tsconfig.build.json" : "tsconfig.json",
  },
  experimental: {
    optimizePackageImports: ["lucide-react"],
    serverActions: {
      bodySizeLimit: "105mb",
    },
  },
};

export default nextConfig;
