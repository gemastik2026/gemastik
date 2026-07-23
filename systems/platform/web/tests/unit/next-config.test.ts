import { describe, expect, it } from "vitest";
import nextConfig from "@/next.config";

describe("Next.js development origins", () => {
  it("hydrates the configured 127.0.0.1 application URL", () => {
    expect(nextConfig.allowedDevOrigins).toContain("127.0.0.1");
  });
});
