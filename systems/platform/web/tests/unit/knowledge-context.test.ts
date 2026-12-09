import { describe, expect, it } from "vitest";
import type { AuthorizedInstitutionAdmin } from "@/lib/auth/access";
import type { VerifiedActor } from "@/lib/auth/types";
import {
  canManageKnowledgeSpace,
  createKnowledgeRouteDescriptor,
  createPlatformKnowledgeContext,
  createSystemKnowledgeContext,
  createWorkspaceKnowledgeContext,
  ensureKnowledgeSpaceForCreate,
  findKnowledgeSpaceForScope,
  isTrustedKnowledgeAuthorizationContext,
  knowledgeOwnerPrefix,
  knowledgeStoragePath,
  loadKnowledgeSpaceForResource,
  createPlatformKnowledgeContextForTarget,
  type KnowledgeSpace,
} from "@/lib/knowledge/context";

const ACTOR_ID = "10000000-0000-4000-8000-000000000001";
const INSTITUTION_ID = "10000000-0000-4000-8000-000000000002";
const PLATFORM_SPACE_ID = "20000000-0000-4000-8000-000000000001";
const INSTITUTION_SPACE_ID = "20000000-0000-4000-8000-000000000002";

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
    memberships: [
      {
        institutionId: INSTITUTION_ID,
        institutionSlug: "dinas-kominfo",
        institutionName: "Dinas Kominfo",
        institutionLogoUrl: "",
        institutionStatus: "active",
        membershipStatus: "active",
        role: "institution_admin",
      },
    ],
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

type SpaceRow = {
  id: string;
  owner_scope: "platform" | "institution";
  institution_id: string | null;
};

type InstitutionRow = {
  id: string;
  slug: string;
  name: string;
  status: "active" | "inactive";
};

function fakeSupabase(opts: {
  spaces: SpaceRow[];
  institutions?: InstitutionRow[];
  insert?: (row: SpaceRow) => {
    data: SpaceRow | null;
    error: { code?: string; message: string } | null;
  };
  sources?: Array<{ id: string; knowledge_space_id: string }>;
}) {
  const institutions = opts.institutions ?? [];
  const sources = opts.sources ?? [];
  const insert = opts.insert;
  return {
    from(table: string) {
      if (table === "knowledge_spaces") {
        const chain = {
          select: () => chain,
          eq: () => chain,
          is: () => chain,
          maybeSingle: async () => ({ data: opts.spaces[0] ?? null, error: null }),
          single: async () => ({ data: opts.spaces[0] ?? null, error: null }),
          then: (resolve: (value: unknown) => unknown) =>
            Promise.resolve({ data: opts.spaces, error: null }).then(resolve),
          insert(row: SpaceRow) {
            if (insert) {
              const result = insert(row);
              return { select: () => ({ single: async () => result }) };
            }
            opts.spaces.unshift(row);
            return {
              select: () => ({ single: async () => ({ data: opts.spaces[0], error: null }) }),
            };
          },
        };
        return chain;
      }
      if (table === "institutions") {
        return {
          select: () => ({
            eq: () => ({
              maybeSingle: async () => ({ data: institutions[0] ?? null, error: null }),
            }),
          }),
        };
      }
      if (table === "knowledge_sources") {
        return {
          select: () => ({
            eq: () => ({
              maybeSingle: async () => ({ data: sources[0] ?? null, error: null }),
            }),
          }),
        };
      }
      throw new Error(`unexpected table ${table}`);
    },
  } as never;
}

const platformSpace: KnowledgeSpace = {
  id: PLATFORM_SPACE_ID,
  ownerScope: "platform",
  institutionId: null,
  institutionSlug: null,
  institutionName: null,
  institutionStatus: null,
};

const institutionSpace: KnowledgeSpace = {
  id: INSTITUTION_SPACE_ID,
  ownerScope: "institution",
  institutionId: INSTITUTION_ID,
  institutionSlug: "dinas-kominfo",
  institutionName: "Dinas Kominfo",
  institutionStatus: "active",
};

describe("owner-scoped Knowledge authorization contexts", () => {
  it("derives platform identity, trusted management, and platform routes from a verified platform admin", () => {
    const context = createPlatformKnowledgeContext(platformAdmin);

    expect(context).toEqual({
      actorId: ACTOR_ID,
      portal: "platform",
      management: {
        kind: "platform_admin",
        actorId: ACTOR_ID,
        createScope: { kind: "platform" },
      },
      contextInstitutionId: null,
      contextInstitutionSlug: null,
    });
    expect(isTrustedKnowledgeAuthorizationContext(context)).toBe(true);
    expect(createKnowledgeRouteDescriptor(context)).toEqual({
      portal: "platform",
      basePath: "/platform/knowledge",
      apiBasePath: "/api/platform/knowledge",
      contextInstitutionSlug: null,
    });
  });

  it("derives workspace provenance, trusted institution management, and routes from the verified membership", () => {
    const context = createWorkspaceKnowledgeContext(workspaceAdmin, "dinas-kominfo");

    expect(context).toEqual({
      actorId: ACTOR_ID,
      portal: "workspace",
      management: {
        kind: "institution_admin",
        actorId: ACTOR_ID,
        scope: {
          kind: "institution",
          institutionId: INSTITUTION_ID,
          institutionSlug: "dinas-kominfo",
        },
      },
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

  it("derives a trusted bootstrap context from verified service-side identities", () => {
    const context = createSystemKnowledgeContext({
      actorId: ACTOR_ID,
      institutionId: INSTITUTION_ID,
      institutionSlug: "dinas-kominfo",
    });
    const management = context.management;
    if (management.kind !== "institution_admin") throw new Error("expected institution admin");

    expect(context.portal).toBe("workspace");
    expect(management.scope.institutionId).toBe(INSTITUTION_ID);
    expect(context.contextInstitutionId).toBe(INSTITUTION_ID);
    expect(context.contextInstitutionSlug).toBe("dinas-kominfo");
    expect(isTrustedKnowledgeAuthorizationContext(context)).toBe(true);
  });

  it("rejects a browser route slug that differs from the verified membership", () => {
    expect(() => createWorkspaceKnowledgeContext(workspaceAdmin, "attacker-space")).toThrow(
      "institution slug does not match verified membership",
    );
  });
});

describe("knowledgeOwnerPrefix and knowledgeStoragePath", () => {
  it("uses platform and institutionId prefixes with no global fallback", () => {
    expect(knowledgeOwnerPrefix(platformSpace)).toBe("platform");
    expect(knowledgeOwnerPrefix(institutionSpace)).toBe(INSTITUTION_ID);
  });

  it("rejects an institution Space without an institution id", () => {
    expect(() => knowledgeOwnerPrefix({ ...institutionSpace, institutionId: null })).toThrow(
      "KNOWLEDGE_SPACE_OWNER_MISSING",
    );
  });

  it("builds owner-derived storage paths below the source", () => {
    expect(knowledgeStoragePath(platformSpace, "src-1", "original/a.pdf")).toBe(
      "platform/src-1/original/a.pdf",
    );
    expect(knowledgeStoragePath(institutionSpace, "src-2", "revisions/r/abc.md")).toBe(
      `${INSTITUTION_ID}/src-2/revisions/r/abc.md`,
    );
  });
});

describe("canManageKnowledgeSpace", () => {
  it("lets Platform manage either owner and an institution admin only its own", () => {
    const platformContext = createPlatformKnowledgeContext(platformAdmin);
    const workspaceContext = createWorkspaceKnowledgeContext(workspaceAdmin, "dinas-kominfo");

    expect(canManageKnowledgeSpace(platformContext, platformSpace)).toBe(true);
    expect(canManageKnowledgeSpace(platformContext, institutionSpace)).toBe(true);
    expect(canManageKnowledgeSpace(workspaceContext, institutionSpace)).toBe(true);
    expect(canManageKnowledgeSpace(workspaceContext, platformSpace)).toBe(false);

    const otherSpace: KnowledgeSpace = {
      ...institutionSpace,
      institutionId: "30000000-0000-4000-8000-000000000001",
    };
    expect(canManageKnowledgeSpace(workspaceContext, otherSpace)).toBe(false);
  });

  it("rejects a forged browser context", () => {
    const forged = { actorId: ACTOR_ID, portal: "workspace", contextInstitutionId: INSTITUTION_ID };
    expect(canManageKnowledgeSpace(forged as never, institutionSpace)).toBe(false);
    expect(isTrustedKnowledgeAuthorizationContext(forged)).toBe(false);
  });
});

describe("findKnowledgeSpaceForScope", () => {
  it("loads the seeded Platform Space for a platform context", async () => {
    const context = createPlatformKnowledgeContext(platformAdmin);
    const space = await findKnowledgeSpaceForScope(
      context,
      fakeSupabase({
        spaces: [{ id: PLATFORM_SPACE_ID, owner_scope: "platform", institution_id: null }],
      }),
    );
    expect(space).toEqual(platformSpace);
  });

  it("loads the exact institution Space for a workspace context", async () => {
    const context = createWorkspaceKnowledgeContext(workspaceAdmin, "dinas-kominfo");
    const space = await findKnowledgeSpaceForScope(
      context,
      fakeSupabase({
        spaces: [
          { id: INSTITUTION_SPACE_ID, owner_scope: "institution", institution_id: INSTITUTION_ID },
        ],
        institutions: [
          {
            id: INSTITUTION_ID,
            slug: "dinas-kominfo",
            name: "Dinas Kominfo",
            status: "active",
          },
        ],
      }),
    );
    expect(space).toEqual(institutionSpace);
  });

  it("returns null before the first institution create", async () => {
    const context = createWorkspaceKnowledgeContext(workspaceAdmin, "dinas-kominfo");
    const space = await findKnowledgeSpaceForScope(context, fakeSupabase({ spaces: [] }));
    expect(space).toBeNull();
  });
});

describe("ensureKnowledgeSpaceForCreate", () => {
  it("returns the Platform Space for a platform create", async () => {
    const context = createPlatformKnowledgeContext(platformAdmin);
    const space = await ensureKnowledgeSpaceForCreate(
      context,
      fakeSupabase({
        spaces: [{ id: PLATFORM_SPACE_ID, owner_scope: "platform", institution_id: null }],
      }),
    );
    expect(space.ownerScope).toBe("platform");
    expect(space.id).toBe(PLATFORM_SPACE_ID);
  });

  it("carries a trusted Platform institution target into create context", async () => {
    const context = createPlatformKnowledgeContextForTarget(platformAdmin, {
      kind: "institution",
      institutionId: INSTITUTION_ID,
      institutionSlug: "dinas-kominfo",
    });

    expect(context).toMatchObject({
      portal: "platform",
      contextInstitutionId: INSTITUTION_ID,
      contextInstitutionSlug: "dinas-kominfo",
    });
    const space = await ensureKnowledgeSpaceForCreate(
      context,
      fakeSupabase({
        spaces: [
          { id: INSTITUTION_SPACE_ID, owner_scope: "institution", institution_id: INSTITUTION_ID },
        ],
        institutions: [
          {
            id: INSTITUTION_ID,
            slug: "dinas-kominfo",
            name: "Dinas Kominfo",
            status: "active",
          },
        ],
      }),
    );
    expect(space).toEqual(institutionSpace);
  });

  it("creates an institution Space once and reuses it", async () => {
    const context = createWorkspaceKnowledgeContext(workspaceAdmin, "dinas-kominfo");
    const db = fakeSupabase({
      spaces: [],
      institutions: [
        {
          id: INSTITUTION_ID,
          slug: "dinas-kominfo",
          name: "Dinas Kominfo",
          status: "active",
        },
      ],
    });
    const first = await ensureKnowledgeSpaceForCreate(context, db);
    const second = await ensureKnowledgeSpaceForCreate(context, db);
    expect(first.id).toBe(second.id);
    expect(first.ownerScope).toBe("institution");
    expect(first.institutionId).toBe(INSTITUTION_ID);
  });

  it("handles the one-institution unique conflict by loading the existing Space", async () => {
    const context = createWorkspaceKnowledgeContext(workspaceAdmin, "dinas-kominfo");
    const winner: SpaceRow = {
      id: INSTITUTION_SPACE_ID,
      owner_scope: "institution",
      institution_id: INSTITUTION_ID,
    };
    const spaces: SpaceRow[] = [];
    const db = fakeSupabase({
      spaces,
      institutions: [
        {
          id: INSTITUTION_ID,
          slug: "dinas-kominfo",
          name: "Dinas Kominfo",
          status: "active",
        },
      ],
      insert: (_row: SpaceRow) => {
        spaces.unshift(winner);
        return { data: null, error: { code: "23505", message: "duplicate key" } };
      },
    });
    const space = await ensureKnowledgeSpaceForCreate(context, db);
    expect(space.id).toBe(INSTITUTION_SPACE_ID);
    expect(space.ownerScope).toBe("institution");
  });
});

describe("loadKnowledgeSpaceForResource", () => {
  it("loads and authorizes the source's Space for a workspace admin", async () => {
    const context = createWorkspaceKnowledgeContext(workspaceAdmin, "dinas-kominfo");
    const space = await loadKnowledgeSpaceForResource(
      {
        context,
        sourceId: "30000000-0000-4000-8000-000000000001",
      },
      fakeSupabase({
        spaces: [
          { id: INSTITUTION_SPACE_ID, owner_scope: "institution", institution_id: INSTITUTION_ID },
        ],
        institutions: [
          {
            id: INSTITUTION_ID,
            slug: "dinas-kominfo",
            name: "Dinas Kominfo",
            status: "active",
          },
        ],
        sources: [
          { id: "30000000-0000-4000-8000-000000000001", knowledge_space_id: INSTITUTION_SPACE_ID },
        ],
      }),
    );
    expect(space).toEqual(institutionSpace);
  });

  it("returns not-found for a missing source", async () => {
    const context = createWorkspaceKnowledgeContext(workspaceAdmin, "dinas-kominfo");
    await expect(
      loadKnowledgeSpaceForResource(
        {
          context,
          sourceId: "30000000-0000-4000-8000-000000000001",
        },
        fakeSupabase({ spaces: [], sources: [] }),
      ),
    ).rejects.toThrow("Sumber tidak ditemukan.");
  });

  it("returns not-found for a source in a foreign Space", async () => {
    const context = createWorkspaceKnowledgeContext(workspaceAdmin, "dinas-kominfo");
    await expect(
      loadKnowledgeSpaceForResource(
        {
          context,
          sourceId: "30000000-0000-4000-8000-000000000001",
        },
        fakeSupabase({
          spaces: [{ id: PLATFORM_SPACE_ID, owner_scope: "platform", institution_id: null }],
          sources: [
            { id: "30000000-0000-4000-8000-000000000001", knowledge_space_id: PLATFORM_SPACE_ID },
          ],
        }),
      ),
    ).rejects.toThrow("Sumber tidak ditemukan.");
  });
});
