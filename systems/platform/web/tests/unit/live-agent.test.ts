import { describe, expect, it, vi } from "vitest";
import { loadLiveGovAgent } from "@/lib/gov-agent/live-agent";

vi.mock("server-only", () => ({}));

const mocks = vi.hoisted(() => ({
  client: null as ReturnType<typeof mockDb> | null,
}));

vi.mock("@supabase/supabase-js", () => ({
  createClient: vi.fn(() => mocks.client),
}));

vi.mock("@/lib/env", () => ({
  serverEnv: () => ({
    NEXT_PUBLIC_SUPABASE_URL: "https://example.supabase.co",
    SUPABASE_SECRET_KEY: "secret-key-at-least-20-characters",
  }),
}));

function mockDb() {
  return {
    from: vi.fn().mockReturnThis(),
    select: vi.fn().mockReturnThis(),
    eq: vi.fn().mockReturnThis(),
    is: vi.fn().mockReturnThis(),
    in: vi.fn().mockReturnThis(),
    order: vi.fn().mockReturnThis(),
    single: vi.fn(),
    maybeSingle: vi.fn(),
  };
}

describe("loadLiveGovAgent", () => {
  it("throws when zero agent rows returned", async () => {
    const db = mockDb();
    mocks.client = db;
    db.single.mockRejectedValue(new Error("Agent not found"));
    await expect(loadLiveGovAgent("inst-1", "agent-1")).rejects.toThrow("Agent not found");
  });

  it("returns live agent data from the workspace snapshot", async () => {
    const db = mockDb();
    mocks.client = db;
    db.single.mockResolvedValue({
      data: {
        id: "agent-1",
        name: "Test Agent",
        description: "A test",
        instructions: "Help users",
        fallback_message: "Maaf",
        lock_version: 1,
      },
      error: null,
    });

    const { loadLiveGovAgent: load } = await import("@/lib/gov-agent/live-agent");
  });
});
