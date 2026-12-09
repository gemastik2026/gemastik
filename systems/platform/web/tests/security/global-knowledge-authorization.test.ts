import { beforeEach, describe, expect, it, vi } from "vitest";
import { authorizeInstitutionAdmin, type AuthorizedInstitutionAdmin } from "@/lib/auth/access";
import type { VerifiedActor } from "@/lib/auth/types";
import {
  createPlatformKnowledgeContext,
  createWorkspaceKnowledgeContext,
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
const PLATFORM_SPACE_ID = "40000000-0000-4000-8000-000000000001";
const INSTITUTION_SPACE_ID = "40000000-0000-4000-8000-000000000002";
const FOREIGN_SPACE_ID = "40000000-0000-4000-8000-000000000003";
const SOURCE_ID = "40000000-0000-4000-8000-000000000011";

const institutionAdmin: VerifiedActor = {
  id: ACTOR_ID,
  email: "admin@example.go.id",
  displayName: "Institution Admin",
  globalRole: null,
  disabled: false,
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

type TableRow = Record<string, unknown>;

function mockDb(opts: { sources?: TableRow[]; spaces?: TableRow[]; institutions?: TableRow[] }) {
  const sources = opts.sources ?? [];
  const spaces = opts.spaces ?? [];
  const institutions = opts.institutions ?? [];

  function lookup(table: "knowledge_sources" | "knowledge_spaces" | "institutions") {
    const rows =
      table === "knowledge_sources"
        ? sources
        : table === "knowledge_spaces"
          ? spaces
          : institutions;
    const filters: Array<{ column: string; op: "eq" | "is"; value: unknown }> = [];
    const chain = {
      eq(column: string, value: unknown) {
        filters.push({ column, op: "eq" as const, value });
        return chain;
      },
      is(column: string, value: unknown) {
        filters.push({ column, op: "is" as const, value });
        return chain;
      },
      select() {
        return chain;
      },
      maybeSingle: async () => {
        const matched = rows.find((row) =>
          filters.every(({ column, op, value }) =>
            op === "eq" ? row[column] === value : row[column] == null,
          ),
        );
        return { data: matched ?? null, error: null };
      },
    };
    return chain;
  }

  const supabase = { from: vi.fn((table: string) => lookup(table as never)) };
  createAdminSupabaseMock.mockReturnValue(supabase);
  return supabase;
}

describe("owner-scoped Knowledge authorization", () => {
  beforeEach(() => {
    createAdminSupabaseMock.mockReset();
  });

  it.each([
    ["active Platform Admin", () => createPlatformKnowledgeContext(platformAdmin), false],
    [
      "active institution admin",
      () => createWorkspaceKnowledgeContext(authorizedWorkspaceAdmin(), "dinas-kominfo"),
      false,
    ],
    [
      "disabled actor",
      () => createPlatformKnowledgeContext({ ...platformAdmin, disabled: true }),
      true,
    ],
    [
      "non-admin membership",
      () =>
        createWorkspaceKnowledgeContext(
          authorizedWorkspaceAdmin({
            ...institutionAdmin,
            memberships: [{ ...institutionAdmin.memberships[0], role: "member" }],
          }),
          "dinas-kominfo",
        ),
      true,
    ],
    [
      "inactive membership",
      () =>
        createWorkspaceKnowledgeContext(
          authorizedWorkspaceAdmin({
            ...institutionAdmin,
            memberships: [{ ...institutionAdmin.memberships[0], membershipStatus: "inactive" }],
          }),
          "dinas-kominfo",
        ),
      true,
    ],
    [
      "inactive institution",
      () =>
        createWorkspaceKnowledgeContext(
          authorizedWorkspaceAdmin({
            ...institutionAdmin,
            memberships: [{ ...institutionAdmin.memberships[0], institutionStatus: "inactive" }],
          }),
          "dinas-kominfo",
        ),
      true,
    ],
  ] as const)("%s", async (_label, createContext, denied) => {
    const supabase = mockDb({
      sources: [
        {
          id: SOURCE_ID,
          knowledge_space_id: INSTITUTION_SPACE_ID,
          is_active: true,
          kind: "text",
          edit_version: 1,
        },
      ],
      spaces: [
        {
          id: INSTITUTION_SPACE_ID,
          owner_scope: "institution",
          institution_id: INSTITUTION_ID,
        },
      ],
      institutions: [
        {
          id: INSTITUTION_ID,
          slug: "dinas-kominfo",
          name: "Dinas Kominfo",
          status: "active",
        },
      ],
    });

    let context: ReturnType<typeof createPlatformKnowledgeContext>;
    try {
      context = createContext();
    } catch {
      expect(denied).toBe(true);
      expect(supabase.from).not.toHaveBeenCalled();
      return;
    }

    if (denied) {
      await expect(assertKnowledgeAdminAccess({ context, sourceId: SOURCE_ID })).rejects.toThrow(
        "Knowledge authorization context invalid.",
      );
      expect(supabase.from).not.toHaveBeenCalled();
      return;
    }

    const result = await assertKnowledgeAdminAccess({
      context,
      sourceId: SOURCE_ID,
      requireActiveSource: true,
    });

    expect(result.source).toEqual({
      id: SOURCE_ID,
      knowledge_space_id: INSTITUTION_SPACE_ID,
      is_active: true,
      kind: "text",
      edit_version: 1,
    });
    expect(result.space).toEqual({
      id: INSTITUTION_SPACE_ID,
      ownerScope: "institution",
      institutionId: INSTITUTION_ID,
      institutionSlug: "dinas-kominfo",
      institutionName: "Dinas Kominfo",
      institutionStatus: "active",
    });
  });

  it("lets Platform manage sources in an institution-owned Space", async () => {
    const context = createPlatformKnowledgeContext(platformAdmin);
    mockDb({
      sources: [
        {
          id: SOURCE_ID,
          knowledge_space_id: INSTITUTION_SPACE_ID,
          is_active: true,
          kind: "text",
          edit_version: 1,
        },
      ],
      spaces: [
        {
          id: INSTITUTION_SPACE_ID,
          owner_scope: "institution",
          institution_id: INSTITUTION_ID,
        },
      ],
      institutions: [
        {
          id: INSTITUTION_ID,
          slug: "dinas-kominfo",
          name: "Dinas Kominfo",
          status: "active",
        },
      ],
    });

    const result = await assertKnowledgeAdminAccess({ context, sourceId: SOURCE_ID });
    expect(result.space!.ownerScope).toBe("institution");
    expect(result.space!.institutionId).toBe(INSTITUTION_ID);
  });

  it("returns the same denial for absent, inactive, and foreign-Space sources", async () => {
    const context = createWorkspaceKnowledgeContext(authorizedWorkspaceAdmin(), "dinas-kominfo");
    const messages: string[] = [];

    const scenarios = [
      null,
      {
        id: SOURCE_ID,
        knowledge_space_id: PLATFORM_SPACE_ID,
        is_active: true,
        kind: "text",
        edit_version: 1,
      },
      {
        id: SOURCE_ID,
        knowledge_space_id: FOREIGN_SPACE_ID,
        is_active: true,
        kind: "text",
        edit_version: 1,
      },
      {
        id: SOURCE_ID,
        knowledge_space_id: INSTITUTION_SPACE_ID,
        is_active: false,
        kind: "text",
        edit_version: 1,
      },
    ];

    for (const source of scenarios) {
      const supabase = mockDb({
        sources: source === null ? [] : [source],
        spaces: [
          {
            id: PLATFORM_SPACE_ID,
            owner_scope: "platform",
            institution_id: null,
          },
        ],
      });
      const error = await assertKnowledgeAdminAccess({ context, sourceId: SOURCE_ID }).then(
        () => null,
        (caught: unknown) => caught,
      );
      messages.push(error instanceof Error ? error.message : String(error));
      expect(supabase.from).toHaveBeenCalled();
    }

    expect(messages).toEqual([
      "Sumber tidak ditemukan.",
      "Sumber tidak ditemukan.",
      "Sumber tidak ditemukan.",
      "Sumber tidak ditemukan.",
    ]);
  });

  it("never queries a source when the context itself is rejected", async () => {
    const supabase = mockDb({ sources: [] });
    const forged = {
      actorId: ACTOR_ID,
      portal: "workspace",
      contextInstitutionId: INSTITUTION_ID,
      contextInstitutionSlug: "dinas-kominfo",
    };

    await expect(
      assertKnowledgeAdminAccess({ context: forged as never, sourceId: SOURCE_ID }),
    ).rejects.toThrow("Knowledge authorization context invalid.");
    expect(supabase.from).not.toHaveBeenCalled();
  });
});
