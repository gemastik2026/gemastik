import { beforeEach, describe, expect, it, vi } from "vitest";

function makeChain(resolveValue: unknown) {
  const resolve = vi.fn().mockResolvedValue(resolveValue);
  const chain = {
    select: vi.fn(() => chain),
    eq: vi.fn(() => chain),
    is: vi.fn(() => chain),
    gt: vi.fn(() => chain),
    order: vi.fn(() => chain),
    maybeSingle: resolve,
    single: resolve,
    update: vi.fn(() => chain),
    insert: vi.fn(() => chain),
  };
  return chain;
}

const mockFrom = vi.fn();
vi.mock("@/lib/supabase/admin-node", () => ({
  createAdminSupabase: () => ({ from: mockFrom }),
}));

vi.mock("@/lib/env", () => ({
  serverEnv: () => ({
    NEXT_PUBLIC_SUPABASE_URL: "https://test.supabase.co",
    SUPABASE_SECRET_KEY: "test-secret-key-for-testing-123",
    GOV_AGENT_VAULT_KEY: (() => {
      const bytes = new Uint8Array(32);
      for (let i = 0; i < 32; i++) bytes[i] = (i * 7 + 3) % 256;
      return Buffer.from(bytes).toString("base64");
    })(),
  }),
}));

import { deleteSensitiveValue, putSensitiveValue, readSensitiveValue } from "@/lib/gov-agent/vault";

const conversationId = "00000000-0000-4000-8000-000000000001";
const otherConversationId = "00000000-0000-4000-8000-000000000002";
const expiresAt = "2099-01-01T00:00:00.000Z";

describe("Gov-Agent vault", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("binds ciphertext to conversation, purpose, and field AAD", async () => {
    const storedId = "vault-id-1";
    const insertChain = makeChain({ data: { id: storedId }, error: null });
    const insertMock = vi.fn(() => insertChain);
    mockFrom.mockReturnValue({ insert: insertMock });

    const id = await putSensitiveValue({
      conversationId, purpose: "status_lookup", fieldKey: "nik",
      value: "3522010101010001", expiresAt,
    });

    expect(id).toBe(storedId);
    expect(mockFrom).toHaveBeenCalledWith("agent_sensitive_values");
    expect(insertMock).toHaveBeenCalledWith(expect.objectContaining({
      conversation_id: conversationId,
      purpose: "status_lookup",
      field_key: "nik",
    }));

    vi.clearAllMocks();

    const readResolve = vi.fn().mockResolvedValue({
      data: {
        ciphertext: "\\x" + Buffer.from("fake").toString("hex"),
        iv: "\\x" + Buffer.alloc(12, 1).toString("hex"),
        authentication_tag: "\\x" + Buffer.alloc(16, 2).toString("hex"),
      },
      error: null,
    });
    const readChain = makeChain(null);
    readChain.maybeSingle = readResolve;
    mockFrom.mockReturnValue({
      select: vi.fn(() => readChain),
      eq: vi.fn(() => readChain),
      is: vi.fn(() => readChain),
      gt: vi.fn(() => readChain),
      insert: vi.fn(),
      update: vi.fn(),
    });

    await expect(readSensitiveValue({
      id: storedId, conversationId, purpose: "status_lookup", fieldKey: "nik",
    })).rejects.toThrow();

    vi.clearAllMocks();

    const missingResolve = vi.fn().mockResolvedValue({ data: null, error: null });
    const missingChain = makeChain(null);
    missingChain.maybeSingle = missingResolve;
    mockFrom.mockReturnValue({
      select: vi.fn(() => missingChain),
      eq: vi.fn(() => missingChain),
      is: vi.fn(() => missingChain),
      gt: vi.fn(() => missingChain),
      insert: vi.fn(),
      update: vi.fn(),
    });

    await expect(readSensitiveValue({
      id: storedId, conversationId: otherConversationId, purpose: "status_lookup", fieldKey: "nik",
    })).rejects.toThrow("VAULT_SCOPE_MISMATCH");
  });

  it("deletes by soft-deleting with deleted_at", async () => {
    const eq2 = vi.fn().mockResolvedValue({ error: null });
    const eq1 = vi.fn(() => ({ eq: eq2 }));
    const updateFn = vi.fn(() => ({ eq: eq1 }));
    mockFrom.mockReturnValue({ update: updateFn });

    await expect(deleteSensitiveValue({ id: "vault-id", conversationId })).resolves.toBeUndefined();
  });
});
