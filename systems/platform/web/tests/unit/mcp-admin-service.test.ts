import { describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";

const bearerTestIds = vi.hoisted(() => ({
  actorId: "00000000-0000-4000-8000-000000000601",
  institutionId: "00000000-0000-4000-8000-000000000602",
  connectionId: "00000000-0000-4000-8000-000000000603",
}));

function bearerMockSupabase() {
  const supabaseRpc = vi.fn().mockResolvedValue({ data: null, error: null });
  const fromBuilder = {
    select: vi.fn().mockReturnThis(),
    eq: vi.fn().mockReturnThis(),
    insert: vi.fn().mockReturnThis(),
    single: vi.fn().mockResolvedValue({ data: { id: crypto.randomUUID() }, error: null }),
    maybeSingle: vi.fn().mockResolvedValue({
      data: {
        user_id: bearerTestIds.actorId,
        status: "active",
        role: "institution_admin",
        institutions: { status: "active" },
        profiles: { disabled_at: null },
      },
      error: null,
    }),
  };
  return { from: () => fromBuilder, rpc: supabaseRpc };
}

vi.mock("@/lib/supabase/admin", () => ({
  createAdminSupabase: () => bearerMockSupabase(),
}));

vi.mock("@/lib/mcp/endpoint-policy", () => ({
  validateMcpEndpoint: vi.fn(async (endpoint: string) => new URL(endpoint)),
  mcpEndpointOptions: vi.fn(() => ({})),
}));

vi.mock("@/lib/mcp/crypto", () => ({
  encryptCredential: vi.fn((plaintext: string) => ({
    ciphertext: Buffer.from(plaintext),
    iv: Buffer.from("test-iv-16-bytes!"),
    tag: Buffer.from("test-tag-16-bytes!"),
  })),
  credentialKeyFromEnv: vi.fn(() => Buffer.alloc(32)),
  toPostgresBytea: vi.fn((value: Buffer) => `\\x${value.toString("hex")}`),
}));

import { saveConnection } from "@/lib/mcp/service";

describe("remove_skill_mcp_tools migration", () => {
  it("drops skill_mcp_tools table and replace_mcp_tool_mappings function", () => {
    const sql = readFileSync(path.resolve("supabase/migrations/20260725224000_remove_skill_mcp_tools.sql"), "utf8").toLowerCase();
    expect(sql).toContain("drop table if exists public.skill_mcp_tools");
    expect(sql).toContain("drop function if exists public.replace_mcp_tool_mappings");
  });
});

describe("saveConnection bearer token validation", () => {
  it("rejects a 31-character bearer token before encryption", async () => {
    await expect(saveConnection({
      actorId: bearerTestIds.actorId,
      institutionId: bearerTestIds.institutionId,
      name: "Test Adapter",
      endpoint: "https://test.example.test/mcp",
      authType: "bearer_token",
      bearerToken: "a".repeat(31),
      referenceAdapter: false,
    })).rejects.toThrow(/at least 31|at least 32|min/);
  });

  it("encrypts and saves a 32-character bearer token", async () => {
    const result = await saveConnection({
      actorId: bearerTestIds.actorId,
      institutionId: bearerTestIds.institutionId,
      name: "Test Adapter",
      endpoint: "https://test.example.test/mcp",
      authType: "bearer_token",
      bearerToken: "a".repeat(32),
      referenceAdapter: false,
    });
    expect(result.id).toBeDefined();
    expect(result.id).not.toBe("");
  });
});
