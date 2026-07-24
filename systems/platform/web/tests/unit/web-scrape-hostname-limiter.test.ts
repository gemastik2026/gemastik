import { describe, expect, it, vi } from "vitest";
import { createHostnameLimiter } from "@/lib/web-scraping/hostname-limiter";

describe("hostname limiter", () => {
  it("limits concurrency per hostname", async () => {
    const clock = vi.fn().mockReturnValue(0);
    const wait = vi.fn().mockResolvedValue(undefined);
    const limiter = createHostnameLimiter({
      maxActivePerHostname: 2,
      minimumStartIntervalMs: 10,
      now: clock,
      wait,
    });

    let running = 0;
    let max = 0;
    const op = async () => {
      running++;
      max = Math.max(max, running);
      await new Promise((r) => setTimeout(r, 5));
      running--;
    };

    const promises = Array.from({ length: 5 }, () =>
      limiter.withPermit("example.com", op),
    );
    await Promise.all(promises);
    expect(max).toBeLessThanOrEqual(2);
  });

  it("spaces start times by minimumStartIntervalMs", async () => {
    vi.useFakeTimers();
    const limiter = createHostnameLimiter({
      maxActivePerHostname: 1,
      minimumStartIntervalMs: 50,
    });

    const results: number[] = [];
    const op = async () => {
      results.push(Date.now());
    };

    await limiter.withPermit("a.com", op);
    const p2 = limiter.withPermit("a.com", op);
    await vi.advanceTimersByTimeAsync(60);
    await p2;

    expect(results[1] - results[0]).toBeGreaterThanOrEqual(50);
    vi.useRealTimers();
  });

  it("allows different hostnames to run independently", async () => {
    const limiter = createHostnameLimiter({
      maxActivePerHostname: 1,
      minimumStartIntervalMs: 1000,
    });

    let aRunning = false;
    let bRunning = false;
    let overlap = false;

    const aOp = limiter.withPermit("a.com", async () => {
      aRunning = true;
      await new Promise((r) => setTimeout(r, 10));
      if (bRunning) overlap = true;
      aRunning = false;
    });
    const bOp = limiter.withPermit("b.com", async () => {
      bRunning = true;
      await new Promise((r) => setTimeout(r, 10));
      if (aRunning) overlap = true;
      bRunning = false;
    });

    await Promise.all([aOp, bOp]);
    expect(overlap).toBe(true);
  });
});
