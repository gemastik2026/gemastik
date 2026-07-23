import { describe, expect, it } from "vitest";
import nextConfig from "@/next.config";

describe("Next.js development origins", () => {
  it("hydrates the configured 127.0.0.1 application URL", () => {
    expect(nextConfig.allowedDevOrigins).toContain("127.0.0.1");
  });
});

describe("Next.js server actions body size", () => {
  it("configures a 105 MB body size limit for Skill package uploads", () => {
    expect(nextConfig.experimental?.serverActions).toBeDefined();
    expect(nextConfig.experimental?.serverActions?.bodySizeLimit).toBe("105mb");
  });
});
