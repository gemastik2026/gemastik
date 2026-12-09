import { describe, expect, it, vi } from "vitest";
import { createPlatformKnowledgeContext } from "@/lib/knowledge/context";

const assertKnowledgeAdminAccessMock = vi.hoisted(() => vi.fn());

vi.mock("@/lib/knowledge/access", () => ({
  assertKnowledgeAdminAccess: assertKnowledgeAdminAccessMock,
}));

import { getKnowledgeSourceDetail } from "@/lib/knowledge/detail";

const platformContext = createPlatformKnowledgeContext({
  id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
  email: "platform@example.go.id",
  displayName: "Platform Admin",
  globalRole: "platform_admin",
  disabled: false,
  memberships: [],
});

describe("knowledge source detail", () => {
  it("does not parse null platform provenance as an institution UUID", async () => {
    const chain: Record<string, unknown> = {};
    chain.select = () => chain;
    chain.eq = () => chain;
    chain.in = () => chain;
    chain.order = () => chain;
    chain.limit = () => chain;
    chain.maybeSingle = async () => ({ data: null, error: null });
    const supabase = { from: () => chain };
    assertKnowledgeAdminAccessMock.mockResolvedValue({ supabase });

    await expect(
      getKnowledgeSourceDetail({
        context: platformContext,
        sourceId: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
      }),
    ).rejects.toThrow("Sumber tidak ditemukan di instansi ini.");

    expect(assertKnowledgeAdminAccessMock).toHaveBeenCalledWith({
      context: platformContext,
      sourceId: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
    });
  });
});
