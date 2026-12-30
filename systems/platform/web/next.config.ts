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
      process.env["API_INTERNAL_URL"] ??
      process.env["NEXT_PUBLIC_API_URL"] ??
      "http://127.0.0.1:4000";
    const target = apiInternalUrl.replace(/\/+$/, "");
    return {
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
    proxyTimeout: 600_000,
    serverActions: {
      bodySizeLimit: "105mb",
    },
  },
};

export default nextConfig;
