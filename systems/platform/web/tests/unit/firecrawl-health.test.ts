import { describe, expect, it, vi } from "vitest";
import { checkFirecrawlHealth } from "@/lib/firecrawl/health";

describe("Firecrawl health", () => {
  it("reports healthy only when the internal Firecrawl endpoint responds successfully", async () => {
    const fetchImpl = vi.fn().mockResolvedValue(new Response(null, { status: 200 }));

    await expect(
      checkFirecrawlHealth({
        baseUrl: "http://127.0.0.1:13002",
        fetchImpl,
      }),
    ).resolves.toMatchObject({ status: "healthy" });

    expect(fetchImpl).toHaveBeenCalledWith(
      "http://127.0.0.1:13002/",
      expect.objectContaining({ signal: expect.any(AbortSignal) as unknown }),
    );
  });

  it("reports unhealthy when Firecrawl cannot be reached", async () => {
    const fetchImpl = vi.fn().mockRejectedValue(new TypeError("network unavailable"));

    await expect(
      checkFirecrawlHealth({
        baseUrl: "http://127.0.0.1:13002",
        fetchImpl,
      }),
    ).resolves.toEqual({ status: "unhealthy" });
  });
});
