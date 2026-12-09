import { describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";
import type { VerifiedActor } from "@/lib/auth/types";
import { createInstitutionManagementContext } from "@/lib/resources/management-context";

const bearerTestIds = vi.hoisted(() => ({
  actorId: "00000000-0000-4000-8000-000000000601",
  institutionId: "00000000-0000-4000-8000-000000000602",
  connectionId: "00000000-0000-4000-8000-000000000603",
}));

function makeRpc() {
  return vi.fn().mockImplementation(async (name: string) => {
    if (name === "create_mcp_connection" || name === "update_mcp_connection") {
      return { data: crypto.randomUUID(), error: null };
    }
    return { data: null, error: null };
  });
}

const rpc = makeRpc();

vi.mock("@/lib/supabase/admin", () => ({
  createAdminSupabase: () => ({
    from: () => ({
      select: vi.fn().mockReturnThis(),
      eq: vi.fn().mockReturnThis(),
      is: vi.fn().mockReturnThis(),
      insert: vi.fn().mockReturnThis(),
      single: vi.fn().mockResolvedValue({ data: {}, error: null }),
      maybeSingle: vi.fn().mockResolvedValue({ data: null, error: null }),
      order: vi.fn().mockReturnThis(),
      limit: vi.fn().mockReturnThis(),
      ilike: vi.fn().mockReturnThis(),
      or: vi.fn().mockReturnThis(),
    }),
    rpc,
  }),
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
  fromPostgresBytea: vi.fn((value: string) => Buffer.from(value.slice(2), "hex")),
}));

import { saveConnection } from "@/lib/mcp/service";

const membership = {
  institutionId: bearerTestIds.institutionId,
  institutionSlug: "test-institution",
  institutionName: "Dinas Uji",
  institutionLogoUrl: "",
  institutionStatus: "active" as const,
  membershipStatus: "active" as const,
  role: "institution_admin" as const,
};
const actor: VerifiedActor = {
  id: bearerTestIds.actorId,
  email: "admin@example.test",
  displayName: "Admin Uji",
  globalRole: null,
  disabled: false,
  memberships: [membership],
};
const management = createInstitutionManagementContext({ actor, membership }, "test-institution");

describe("remove_skill_mcp_tools migration", () => {
  it("drops skill_mcp_tools table and replace_mcp_tool_mappings function", () => {
    const sql = readFileSync(
      path.resolve("supabase/migrations/20260725224000_remove_skill_mcp_tools.sql"),
      "utf8",
    ).toLowerCase();
    expect(sql).toContain("drop table if exists public.skill_mcp_tools");
    expect(sql).toContain("drop function if exists public.replace_mcp_tool_mappings");
  });
});

describe("saveConnection bearer token validation", () => {
  it("rejects a 31-character bearer token before encryption", async () => {
    await expect(
      saveConnection({
        management,
        name: "Test Adapter",
        endpoint: "https://test.example.test/mcp",
        authType: "bearer_token",
        bearerToken: "a".repeat(31),
        referenceAdapter: false,
      }),
    ).rejects.toThrow(/at least 31|at least 32|min/);
  });

  it("encrypts and saves a 32-character bearer token", async () => {
    const result = await saveConnection({
      management,
      name: "Test Adapter",
      endpoint: "https://test.example.test/mcp",
      authType: "bearer_token",
      bearerToken: "a".repeat(32),
      referenceAdapter: false,
    });
    expect(result.id).toBeDefined();
    expect(result.id).not.toBe("");
  });

  it("derives the create RPC context from the trusted management context", async () => {
    const result = await saveConnection({
      management,
      name: "Scoped Adapter",
      endpoint: "https://test.example.test/mcp",
      authType: "none",
      referenceAdapter: false,
    });
    expect(result.id).toBeDefined();
    expect(rpc).toHaveBeenCalledWith(
      "create_mcp_connection",
      expect.objectContaining({
        p_actor_id: bearerTestIds.actorId,
        p_portal: "workspace",
        p_context_institution_id: bearerTestIds.institutionId,
        p_context_institution_slug: "test-institution",
      }),
    );
  });
});
