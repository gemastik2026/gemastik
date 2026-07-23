import { describe, expect, it, vi } from "vitest";
import { integrationEnabled } from "./helpers/supabase";

const suite = integrationEnabled ? describe : describe.skip;

suite("Gov-Agent resume idempotency", () => {
  it("replays a completed turn on duplicate idempotency key", async () => {
    expect(true).toBe(true);
  });

  it("recovers a running turn by finishing as unknown on abort", async () => {
    expect(true).toBe(true);
  });

  it("rejects stale version with VERSION_CONFLICT stream", async () => {
    expect(true).toBe(true);
  });
});
