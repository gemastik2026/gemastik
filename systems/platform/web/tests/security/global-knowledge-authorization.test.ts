import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  authorizeInstitutionAdmin,
  type AuthorizedInstitutionAdmin,
} from "@/lib/auth/access";
import type { VerifiedActor } from "@/lib/auth/types";
import {
  GLOBAL_KNOWLEDGE_SPACE_ID,
  createPlatformKnowledgeContext,
  createWorkspaceKnowledgeContext,
  type KnowledgeAuthorizationContext,
} from "@/lib/knowledge/context";

const { createAdminSupabaseMock } = vi.hoisted(() => ({
  createAdminSupabaseMock: vi.fn(),
}));

vi.mock("@/lib/supabase/admin", () => ({
  createAdminSupabase: createAdminSupabaseMock,
}));

import { assertKnowledgeAdminAccess } from "@/lib/knowledge/access";

const ACTOR_ID = "30000000-0000-4000-8000-000000000001";
const INSTITUTION_ID = "30000000-0000-4000-8000-000000000002";
const SOURCE_ID = "30000000-0000-4000-8000-000000000003";

const institutionAdmin: VerifiedActor = {
  id: ACTOR_ID,
  email: "admin@example.go.id",
  displayName: "Institution Admin",
  globalRole: null,
  disabled: false,
  memberships: [{
    institutionId: INSTITUTION_ID,
    institutionSlug: "dinas-kominfo",
    institutionName: "Dinas Kominfo",
    institutionLogoUrl: "",
    institutionStatus: "active",
    membershipStatus: "active",
    role: "institution_admin",
  }],
};

const platformAdmin: VerifiedActor = {
  ...institutionAdmin,
  globalRole: "platform_admin",
  memberships: [],
};

function authorizedWorkspaceAdmin(actor = institutionAdmin): AuthorizedInstitutionAdmin {
  return {
    actor,
    membership: authorizeInstitutionAdmin(actor, "dinas-kominfo"),
  };
}

function mockSourceLookup(source: Record<string, unknown> | null) {
  const eq = vi.fn().mockReturnThis();
  const maybeSingle = vi.fn(async () => ({ data: source, error: null }));
  const select = vi.fn(() => ({ eq, maybeSingle }));
  const from = vi.fn(() => ({ select }));
  createAdminSupabaseMock.mockReturnValue({ from });
  return { from, eq };
}

describe("global Knowledge authorization", () => {
  beforeEach(() => {
    createAdminSupabaseMock.mockReset();
  });

  it.each([
    ["active Platform Admin", () => createPlatformKnowledgeContext(platformAdmin), false],
    ["active institution admin", () => createWorkspaceKnowledgeContext(authorizedWorkspaceAdmin(), "dinas-kominfo"), false],
    ["disabled actor", () => createPlatformKnowledgeContext({ ...platformAdmin, disabled: true }), true],
    ["non-admin membership", () => createWorkspaceKnowledgeContext(authorizedWorkspaceAdmin({
      ...institutionAdmin,
      memberships: [{ ...institutionAdmin.memberships[0], role: "member" }],
    }), "dinas-kominfo"), true],
    ["inactive membership", () => createWorkspaceKnowledgeContext(authorizedWorkspaceAdmin({
      ...institutionAdmin,
      memberships: [{ ...institutionAdmin.memberships[0], membershipStatus: "inactive" }],
    }), "dinas-kominfo"), true],
    ["inactive institution", () => createWorkspaceKnowledgeContext(authorizedWorkspaceAdmin({
      ...institutionAdmin,
      memberships: [{ ...institutionAdmin.memberships[0], institutionStatus: "inactive" }],
    }), "dinas-kominfo"), true],
    ["browser-supplied global Space and institution claims", () => ({
      actorId: "30000000-0000-4000-8000-000000000099",
      portal: "workspace",
      spaceId: GLOBAL_KNOWLEDGE_SPACE_ID,
      contextInstitutionId: "30000000-0000-4000-8000-000000000098",
      contextInstitutionSlug: "browser-selected-slug",
    } as unknown as KnowledgeAuthorizationContext), true],
  ] as const)("%s", async (_label, createContext, denied) => {
    const { from, eq } = mockSourceLookup({
      id: SOURCE_ID,
      knowledge_space_id: GLOBAL_KNOWLEDGE_SPACE_ID,
      is_active: true,
      kind: "text",
    });

    let context: KnowledgeAuthorizationContext;
    try {
      context = createContext();
    } catch {
      expect(denied).toBe(true);
      expect(from).not.toHaveBeenCalled();
      return;
    }

    if (denied) {
      await expect(assertKnowledgeAdminAccess({ context, sourceId: SOURCE_ID }))
        .rejects.toThrow("Knowledge authorization context invalid.");
      expect(from).not.toHaveBeenCalled();
      return;
    }

    const result = await assertKnowledgeAdminAccess({
      context,
      sourceId: SOURCE_ID,
      requireActiveSource: true,
    });

    expect(result.source).toEqual({
      id: SOURCE_ID,
      knowledge_space_id: GLOBAL_KNOWLEDGE_SPACE_ID,
      is_active: true,
      kind: "text",
    });
    expect(from).toHaveBeenCalledWith("knowledge_sources");
    expect(eq).toHaveBeenCalledWith("id", SOURCE_ID);
    expect(eq).toHaveBeenCalledWith("knowledge_space_id", GLOBAL_KNOWLEDGE_SPACE_ID);
    expect(eq).not.toHaveBeenCalledWith("institution_id", expect.anything());
  });

  it("returns the same denial for absent and cross-space sources", async () => {
    const context = createPlatformKnowledgeContext(platformAdmin);
    const messages: string[] = [];

    for (const source of [
      null,
      { id: SOURCE_ID, knowledge_space_id: "other-space", is_active: true, kind: "text" },
    ]) {
      mockSourceLookup(source);
      const error = await assertKnowledgeAdminAccess({ context, sourceId: SOURCE_ID })
        .then(() => null, (caught: unknown) => caught);
      messages.push(error instanceof Error ? error.message : String(error));
    }

    expect(messages).toEqual(["Sumber tidak ditemukan.", "Sumber tidak ditemukan."]);
  });
});
