import { describe, expect, it } from "vitest";
import type { AuthorizedInstitutionAdmin } from "@/lib/auth/access";
import type { VerifiedActor } from "@/lib/auth/types";
import {
  GLOBAL_KNOWLEDGE_SPACE_ID,
  createKnowledgeRouteDescriptor,
  createPlatformKnowledgeContext,
  createWorkspaceKnowledgeContext,
} from "@/lib/knowledge/context";

// @ts-expect-error Knowledge has one compile-time Space key, not caller-selected keys.
const invalidSpaceId: typeof GLOBAL_KNOWLEDGE_SPACE_ID = "workspace-knowledge";
void invalidSpaceId;

const ACTOR_ID = "10000000-0000-4000-8000-000000000001";
const INSTITUTION_ID = "10000000-0000-4000-8000-000000000002";

const platformAdmin: VerifiedActor = {
  id: ACTOR_ID,
  email: "platform@example.go.id",
  displayName: "Platform Admin",
  globalRole: "platform_admin",
  disabled: false,
  memberships: [],
};

const workspaceAdmin: AuthorizedInstitutionAdmin = {
  actor: {
    ...platformAdmin,
    globalRole: null,
  },
  membership: {
    institutionId: INSTITUTION_ID,
    institutionSlug: "dinas-kominfo",
    institutionName: "Dinas Kominfo",
    institutionLogoUrl: "",
    institutionStatus: "active",
    membershipStatus: "active",
    role: "institution_admin",
  },
};

describe("global Knowledge authorization contexts", () => {
  it("derives platform identity, global space, and platform routes from a verified platform admin", () => {
    const context = createPlatformKnowledgeContext(platformAdmin);

    expect(context).toEqual({
      actorId: ACTOR_ID,
      portal: "platform",
      spaceId: GLOBAL_KNOWLEDGE_SPACE_ID,
      contextInstitutionId: null,
      contextInstitutionSlug: null,
    });
    expect(createKnowledgeRouteDescriptor(context)).toEqual({
      portal: "platform",
      basePath: "/platform/knowledge",
      apiBasePath: "/api/platform/knowledge",
      contextInstitutionSlug: null,
    });
  });

  it("derives workspace provenance and routes from the verified membership", () => {
    const context = createWorkspaceKnowledgeContext(workspaceAdmin, "dinas-kominfo");

    expect(context).toEqual({
      actorId: ACTOR_ID,
      portal: "workspace",
      spaceId: GLOBAL_KNOWLEDGE_SPACE_ID,
      contextInstitutionId: INSTITUTION_ID,
      contextInstitutionSlug: "dinas-kominfo",
    });
    expect(createKnowledgeRouteDescriptor(context)).toEqual({
      portal: "workspace",
      basePath: "/workspace/dinas-kominfo/knowledge",
      apiBasePath: "/api/workspaces/dinas-kominfo/knowledge",
      contextInstitutionSlug: "dinas-kominfo",
    });
  });

  it("rejects a browser route slug that differs from the verified membership", () => {
    expect(() => createWorkspaceKnowledgeContext(workspaceAdmin, "attacker-space"))
      .toThrow("institution slug does not match verified membership");
  });
});
