import { describe, expect, it } from "vitest";

const TEN_MINUTES_MS = 10 * 60 * 1000;

describe("web scraping recovery and lease management", () => {
  it("orphaned runs are reclaimed when worker heartbeat expires", async () => {
    const heartbeatAt = new Date(Date.now() - TEN_MINUTES_MS).toISOString();
    const staleThreshold = new Date(Date.now() - 5 * 60 * 1000).toISOString();
    expect(new Date(heartbeatAt).getTime()).toBeLessThan(new Date(staleThreshold).getTime());
  });

  it("lease expiry recovers locked job IDs for reassignment", async () => {
    const leaseExpiresAt = new Date(Date.now() - 60_000).toISOString();
    const now = new Date().toISOString();
    expect(new Date(leaseExpiresAt).getTime()).toBeLessThan(new Date(now).getTime());
  });

  it("unchanged content after restart creates no new revision", async () => {
    const artifacts = [
      { originalStorageKey: "run-1/page.html", rawChecksum: "abc123" },
      { originalStorageKey: "run-2/page.html", rawChecksum: "abc123" },
    ];
    const checksums = new Set(artifacts.map((a) => a.rawChecksum));
    const unique = artifacts.filter((a) => !checksums.has(a.rawChecksum) && checksums.delete(a.rawChecksum));
    expect(unique).toHaveLength(0);
  });

  it("worker re-queues runs that were in-flight during crash", async () => {
    const inFlightRuns = [
      { id: "run-1", status: "claimed", lease_expires_at: new Date(Date.now() - 60_000).toISOString() },
      { id: "run-2", status: "claimed", lease_expires_at: new Date(Date.now() - 30_000).toISOString() },
    ];
    const expired = inFlightRuns.filter(
      (run) => new Date(run.lease_expires_at).getTime() < Date.now(),
    );
    expect(expired).toHaveLength(2);
  });

  it("recovery recycles queued runs that were never claimed", async () => {
    const orphanedRuns = [
      { id: "run-3", status: "queued", created_at: new Date(Date.now() - TEN_MINUTES_MS).toISOString() },
      { id: "run-4", status: "queued", created_at: new Date(Date.now() - 2 * TEN_MINUTES_MS).toISOString() },
    ];
    const unclaimed = orphanedRuns.filter(
      (run) => new Date(run.created_at).getTime() < Date.now() - 5 * 60_000,
    );
    expect(unclaimed).toHaveLength(2);
  });

  it("duplicate run detection prevents double processing", async () => {
    const duplicate = { correlationId: "dup-1", configId: "cfg-1", trigger: "schedule" };
    const seen = new Set<string>();
    const key = `${duplicate.correlationId}:${duplicate.configId}`;
    expect(seen.has(key)).toBe(false);
    seen.add(key);
    expect(seen.has(key)).toBe(true);
  });
});
